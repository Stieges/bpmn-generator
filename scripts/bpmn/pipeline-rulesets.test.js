/** Rule sets through the library: runPipeline, validateModel, runDmnPipeline and the orchestrator. */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { runPipeline, generateDiagramSet, resolveRuleSet, resolvedSetOf } from './pipeline.js';
import { validateModel } from './validate.js';
import { profileForMode, resolveRuleProfile } from './rules.js';
import { runDmnPipeline } from '../dmn/pipeline.js';
import { orchestrate } from '../orchestrator.js';
import { runScenarioPipeline } from '../scenarios/pipeline.js';
import { RuleSetRejectedError } from '../shared/rule-sets.js';
import { writeSetTree, kx, changedRegister } from '../../tests/support/ruleset-tree.mjs';
import { APPROVAL_BY_NAME, approvalByName } from '../../tests/support/approval-hint.mjs';

const read = (path) => JSON.parse(readFileSync(new URL(`../../tests/fixtures/${path}`, import.meta.url), 'utf8'));
const model = () => read('simple-approval.json');
const dir = writeSetTree({ 'kunde-x/set.json': kx({ severity: { M01: 'ERROR' } }) });
const byName = { rules: 'kunde-x', rulesDirs: [dir] };
const fingerprint = resolvedSetOf(resolveRuleSet('kunde-x', { rulesDirs: [dir] })).fingerprint;
const lastKey = (o) => Object.keys(o).at(-1);
const BOTH = 'give either ruleProfile or rules, not both';

/** simple-approval with a task name M01 objects to. */
const badName = () => {
  const lc = model();
  const process = lc.pools ? lc.pools[0] : lc;
  process.nodes.find((n) => /task$/i.test(n.type)).name = 'Antrag';
  return lc;
};
/** simple-approval with an edge to nowhere, which the soundness layer refuses. */
const broken = () => {
  const lc = model();
  const process = lc.pools ? lc.pools[0] : lc;
  process.edges[0].target = 'nowhere';
  return lc;
};

afterEach(() => jest.restoreAllMocks());
const quiet = () => jest.spyOn(console, 'warn').mockImplementation(() => {});

describe('runPipeline', () => {
  test('without rules there is no fingerprint', async () => {
    expect((await runPipeline(model(), {})).validation).not.toHaveProperty('rulesFingerprint');
    expect((await runPipeline(model(), { rules: null, rulesDirs: [dir] })).validation).not.toHaveProperty('rulesFingerprint');
  });

  test('with rules the fingerprint is the last key of validation, on a blocked result as well', async () => {
    const { validation } = await runPipeline(model(), byName);
    expect(lastKey(validation)).toBe('rulesFingerprint');
    expect(validation.rulesFingerprint).toBe(fingerprint);
    const blocked = await runPipeline(broken(), byName);
    expect(blocked.bpmnXml).toBeNull();
    expect(lastKey(blocked.validation)).toBe('rulesFingerprint');
  });

  test('the set judges the model', async () => {
    expect((await runPipeline(badName(), {})).validation.errors).toEqual([]);
    expect((await runPipeline(badName(), byName)).validation.errors.join()).toContain('Antrag');
  });

  test('ruleProfile and rules together are an error', async () => {
    await expect(runPipeline(model(), { ...byName, ruleProfile: {} })).rejects.toThrow(BOTH);
  });

  test('a set is refused before any other check of the model', async () => {
    const v2Mode = { $schemaVersion: '2.0', mode: 'optimize' };
    await expect(runPipeline(v2Mode, { mode: 'optimize', rules: 'nope' })).rejects.toThrow('rule set "nope" not found');
  });

  test('the hints of the set follow those of the run', async () => {
    const rules = resolveRuleSet(kx({ off: ['M03'] }), { register: changedRegister() });
    const english = () => ({ ...model(), language: 'en' }); // without one, the set would check in its own language
    const plain = (await runPipeline(english(), {})).validation.hints;
    const { hints } = (await runPipeline(english(), { rules })).validation;
    expect(hints.slice(0, plain.length)).toEqual(plain);
    expect(hints.slice(plain.length).map((h) => h.code)).toEqual(['H26']);
  });

  test('the H34 of the rules comes after the hints of the set', async () => {
    const rules = resolveRuleSet(kx({ off: ['M03'] }), { register: changedRegister() });
    const { hints } = (await runPipeline(approvalByName(), { rules })).validation;
    expect(hints).toEqual([expect.objectContaining({ code: 'H26' }), APPROVAL_BY_NAME]);
  });

  test('rulesChannel decides what may be handed over', async () => {
    await expect(runPipeline(model(), { ...byName, rulesChannel: 'http' })).rejects.toThrow('over HTTP, a rule set is an inline object');
    await expect(runPipeline(model(), { rules: kx(), rulesChannel: 'mcp' })).rejects.toThrow('is a rule set name, not a path');
  });

  test('the drill-down set carries the fingerprint in every diagram, and in its refusal of a 2.x model', async () => {
    const set = await generateDiagramSet(read('example-onboarding.json'), byName);
    for (const r of [set.parent, ...Object.values(set.subProcesses)]) expect(r.validation.rulesFingerprint).toBe(fingerprint);
    const refused = await generateDiagramSet({ $schemaVersion: '2.0' }, byName);
    expect(refused.parent.validation.rulesFingerprint).toBe(fingerprint);
  });

  test('the refusal of a 2.x model reads the options like every other way', async () => {
    const v2 = { $schemaVersion: '2.0' };
    const resolved = resolveRuleSet('kunde-x', { rulesDirs: [dir] });
    await expect(generateDiagramSet(v2, { ...byName, ruleProfile: {} })).rejects.toThrow(BOTH);
    const asProfile = await generateDiagramSet(v2, { ruleProfile: resolved });
    expect(asProfile.parent.validation.rulesFingerprint).toBe(fingerprint);
    for (const opts of [undefined, {}, { ruleProfile: {} }]) {
      expect((await generateDiagramSet(v2, opts)).parent.validation).not.toHaveProperty('rulesFingerprint');
    }
  });

  test('an unknown key of the model decides nothing about bg:rules', async () => {
    const { bpmnXml } = await runPipeline({ ...model(), _rulesFingerprint: 'sha256:forged' }, {});
    expect(bpmnXml).not.toContain('sha256:forged');
  });
});

describe('H29', () => {
  const register = changedRegister({ M10: (e) => ({ ...e, since: '4.10.0' }), M11: (e) => ({ ...e, since: '4.1.0' }) });
  const hintsOf = (over) => resolvedSetOf(resolveRuleSet(kx(over), { register })).hints;

  test('lists rules newer than generatorVersion, number by number', () => {
    expect(hintsOf({ generatorVersion: '4.0.0' }))
      .toEqual([{ code: 'H29', message: 'Rules new since generator version 4.0.0: K01, M10, M11.', elements: [] }]);
    expect(hintsOf({ generatorVersion: '4.9' })[0].message).toBe('Rules new since generator version 4.9: M10.');
  });

  test('is absent without generatorVersion and when nothing is newer', () => {
    expect(hintsOf({})).toEqual([]);
    expect(hintsOf({ generatorVersion: '4.10' })).toEqual([]);
  });
});

describe('hints of a rule set on a result with errors', () => {
  const codes = ({ validation }) => validation.hints.map((h) => h.code);
  const twoLanguages = { rules: kx({ off: ['M03'], languages: ['de', 'en'] }) };
  const silent = (lc) => { delete lc.language; return lc; };

  test('an error of the rules: the hints of the set, then those of the run; without a set none', async () => {
    const set = { rules: resolveRuleSet(twoLanguages.rules, { register: changedRegister() }) };
    const result = await runPipeline(silent(broken()), set);
    expect(result.bpmnXml).toBeNull();
    expect(codes(result)).toEqual(['H26', 'H30', 'H30']);
    expect(lastKey(result.validation)).toBe('rulesFingerprint');
    expect(codes(await runPipeline(silent(broken()), {}))).toEqual([]);
  });

  test('an error before the rules run: the hints of the set', async () => {
    const lc = read('../fixtures-v2/bestellung.json');
    const set = { rules: resolveRuleSet(kx({ off: ['M03'] }), { register: changedRegister() }) };
    const result = await runPipeline(lc, { ...set, catalog: {} });
    expect(result.validation.errors.length).toBeGreaterThan(0);
    expect(codes(result)).toEqual(['H26']);
  });
});

describe('validateModel', () => {
  test('with a set it gives the hints back, before the fingerprint; without one the key is absent', () => {
    quiet();
    const lc = broken();
    delete lc.language;
    const judged = validateModel(lc, null, { rules: kx({ off: ['M03'], languages: ['de', 'en'] }), register: changedRegister() });
    expect(judged.errors.length).toBeGreaterThan(0);
    expect(judged.hints.map((h) => h.code)).toEqual(['H26', 'H30', 'H30']);
    expect(Object.keys(judged).slice(-2)).toEqual(['hints', 'rulesFingerprint']);
    expect(validateModel(model(), null, { rules: kx({}) }).hints).toEqual([]);
    expect(validateModel(model(), null)).not.toHaveProperty('hints');
  });

  test('with a set and mode optimize it still reports the advisories', () => {
    quiet();
    const lc = read('example-urlaubsantrag.json');
    const plain = validateModel(lc, profileForMode(null, 'optimize')).advisories;
    expect(plain.length).toBeGreaterThan(0);
    expect(validateModel(lc, null, { rules: kx({}), mode: 'optimize' }).advisories).toEqual(plain);
    expect(validateModel(lc, null, { rules: kx({}) }).advisories).toEqual([]);
  });

  test('prints the hints of a rule set to stderr', () => {
    const warn = quiet();
    validateModel(model(), null, { rules: kx({ off: ['M03'] }), register: changedRegister() });
    expect(warn).toHaveBeenCalledWith('⚠ [H26] Rule set "kunde-x" names the former id M03; it now applies to M14.');
  });

  test('the fingerprint is the last key, of both formats and of a catalogue error', () => {
    const v2 = read('../fixtures-v2/bestellung.json');
    const catalog = read('../fixtures-v2/bestellung-catalog.json');
    for (const [m, options] of [[model(), {}], [v2, { catalog }], [v2, {}]]) {
      const result = validateModel(m, null, { ...byName, ...options });
      expect(lastKey(result)).toBe('rulesFingerprint');
      expect(result.rulesFingerprint).toBe(fingerprint);
    }
    expect(validateModel(model())).not.toHaveProperty('rulesFingerprint');
  });

  test('a profile and a set together are an error; the channel is honoured', () => {
    expect(() => validateModel(model(), {}, byName)).toThrow(BOTH);
    expect(() => validateModel(model(), null, { ...byName, channel: 'http' })).toThrow('over HTTP');
  });
});

describe('resolveRuleProfile', () => {
  test('gives the set the mode, and keeps what it resolved to', () => {
    const profile = resolveRuleProfile(null, 'optimize', byName);
    expect(profile.layers.optimization.enabled).toBe(true);
    expect(resolvedSetOf(profile).fingerprint).toBe(fingerprint);
  });
});

describe('runDmnPipeline', () => {
  const dmn = () => read('dmn/claim-approval.json');

  test('takes a set; the fingerprint is the last key, also where the schema blocks', async () => {
    const plain = await runDmnPipeline(dmn());
    const judged = await runDmnPipeline(dmn(), byName);
    expect(plain.validation).not.toHaveProperty('rulesFingerprint');
    expect(judged.validation).toEqual({ ...plain.validation, rulesFingerprint: fingerprint });
    expect(lastKey(judged.validation)).toBe('rulesFingerprint');
    expect(judged.xml).toBe(plain.xml);
    expect(lastKey((await runDmnPipeline({}, byName)).validation)).toBe('rulesFingerprint');
  });

  test('prints the hints of the set to stderr, refuses a profile beside it and honours the channel', async () => {
    const warn = quiet();
    await runDmnPipeline(dmn(), { rules: resolveRuleSet(kx({ off: ['M03'] }), { register: changedRegister() }) });
    expect(warn).toHaveBeenCalledWith('⚠ [H26] Rule set "kunde-x" names the former id M03; it now applies to M14.');
    await expect(runDmnPipeline(dmn(), { ...byName, ruleProfile: {} })).rejects.toThrow(BOTH);
    await expect(runDmnPipeline(dmn(), { ...byName, rulesChannel: 'http' })).rejects.toThrow('over HTTP');
  });
});

describe('orchestrate', () => {
  test('reviewer, layout and compliance judge by the set', async () => {
    const result = await orchestrate(badName(), byName);
    expect(result.history.find((h) => h.agent === 'reviewer').isValid).toBe(false);
    expect(result.validation.rulesFingerprint).toBe(fingerprint);
    expect(result.compliance.isCompliant).toBe(false);
    expect((await orchestrate(badName(), {})).compliance.isCompliant).toBe(true);
  });

  test('a refused set stops the run before the Modeler is asked, and keeps its type', async () => {
    const llmProvider = jest.fn();
    await expect(orchestrate('A clerk checks an order.', { llmProvider, rules: 'nope' })).rejects.toThrow(RuleSetRejectedError);
    await expect(orchestrate('A clerk checks an order.', { llmProvider, ...byName, rulesChannel: 'http' })).rejects.toThrow('over HTTP');
    await expect(orchestrate(model(), { ...byName, ruleProfile: {} })).rejects.toThrow(BOTH);
    expect(llmProvider).not.toHaveBeenCalled();
  });
});

test('an empty name is an unknown set on every way, not "no set"', async () => {
  const message = 'rule set "" not found';
  await expect(runPipeline(model(), { rules: '' })).rejects.toThrow(message);
  await expect(runDmnPipeline(read('dmn/claim-approval.json'), { rules: '' })).rejects.toThrow(message);
  expect(() => validateModel(model(), null, { rules: '' })).toThrow(message);
  expect(() => runScenarioPipeline(model(), [], { rules: '' })).toThrow(message);
});
