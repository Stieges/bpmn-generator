/** `bg:rules` in the XML, and a view whose `ruleProfile` names a rule set. */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { runPipeline, resolveRuleSet, resolvedSetOf } from './pipeline.js';
import { bpmnToLogicCore, bpmnToLogicCoreLegacy } from './import.js';
import { orchestrate } from '../orchestrator.js';
import { ViewRejectedError, resolveViewOptions } from '../shared/view.js';
import { loadNamedRuleProfile } from '../shared/rule-profile.js';
import { rulesDirPath } from '../shared/resource-paths.js';
import { writeSetTree, kx } from '../../tests/support/ruleset-tree.mjs';

const read = (path) => JSON.parse(readFileSync(new URL(`../../tests/${path}`, import.meta.url), 'utf8'));
const model = () => read('fixtures/simple-approval.json');
const dir = writeSetTree({ 'kunde-x/set.json': kx({}), 'strict/set.json': kx({ set: 'strict' }), 'broken/set.json': kx({ set: 'broken', off: ['S01'] }) });
const own = writeSetTree({ 'kunde-x/set.json': kx({}) });
const byName = { rules: 'kunde-x', rulesDirs: [own] };
const view = (ruleProfile) => ({ view: 'v', version: '1.0', ruleProfile });

afterEach(() => jest.restoreAllMocks());

describe('bg:rules', () => {
  test('is written and read back without effect', async () => {
    const plain = await runPipeline(model(), {});
    const { bpmnXml, validation } = await runPipeline(model(), byName);
    expect(bpmnXml).toMatch(/<bpmn:definitions [^>]*bg:rules="sha256:[0-9a-f]{64}"/);
    expect(bpmnXml).toContain(`bg:rules="${validation.rulesFingerprint}"`);
    expect(validation.xmlWarnings).toEqual([]);
    for (const read of [bpmnToLogicCore, bpmnToLogicCoreLegacy]) expect(await read(bpmnXml)).toEqual(await read(plain.bpmnXml));
    // Nothing else in the file differs.
    expect(bpmnXml.replace(/ xmlns:bg="[^"]*"/, '').replace(/ bg:rules="[^"]*"/, '')).toBe(plain.bpmnXml.replace(/ xmlns:bg="[^"]*"/, ''));
  });

  test('stands beside the attributes of a 2.x model and its language', async () => {
    const lc = { ...read('fixtures-v2/bestellung.json'), language: 'de' };
    const catalog = read('fixtures-v2/bestellung-catalog.json');
    const { bpmnXml } = await runPipeline(lc, { ...byName, catalog });
    expect(bpmnXml).toMatch(/bg:modelVersion="2\.0"[^>]* bg:language="de" bg:rules="sha256:/);
    expect(bpmnXml.match(/xmlns:bg=/g)).toHaveLength(1);
  });

  test('a model without a rule set gets none, whatever keys it carries', async () => {
    const { bpmnXml } = await runPipeline({ ...model(), _rulesFingerprint: 'sha256:forged' }, {});
    expect(bpmnXml).not.toContain('bg:rules');
  });
});

describe('a view\'s ruleProfile', () => {
  test('may name a set; an explicit rules or ruleProfile wins', () => {
    const v = view('kunde-x');
    expect(resolveViewOptions(v, { rulesDirs: [dir] })).toMatchObject({ rules: 'kunde-x' });
    expect(resolveViewOptions(v, { rulesDirs: [dir], rules: null })).toMatchObject({ rules: 'kunde-x' });
    expect(resolveViewOptions(v, { rulesDirs: [dir], rules: 'other' }).rules).toBe('other');
    const explicit = resolveViewOptions(v, { rulesDirs: [dir], ruleProfile: {} });
    expect(explicit.ruleProfile).toEqual({});
    expect(explicit.rules).toBeUndefined();
  });

  test('explicit rules displace the profile a view names, without an error', () => {
    const resolved = resolveViewOptions(view('strict'), { rulesDirs: [own], rules: 'kunde-x' });
    expect(resolved.ruleProfile).toBeUndefined();
    expect(resolved.rules).toBe('kunde-x');
  });

  test('existing views keep their profile: strict and custom/<name> resolve to a profile', () => {
    const strict = resolveViewOptions(view('strict'), {});
    expect(strict.rules).toBeUndefined();
    expect(strict.ruleProfile).toEqual(loadNamedRuleProfile('strict', rulesDirPath()));

    const name = `rulesets-view-${process.pid}`;
    const file = join(rulesDirPath(), 'custom', `${name}.json`);
    writeFileSync(file, JSON.stringify({ profile: name, version: '1.0', overrides: { M01: { severity: 'ERROR' } } }));
    try {
      expect(resolveViewOptions(view(`custom/${name}`), {}).ruleProfile.overrides).toEqual({ M01: { severity: 'ERROR' } });
    } finally {
      rmSync(file);
    }
  });

  test('a name in rules/ and among the sets, and one found nowhere, reject the view', () => {
    expect(() => resolveViewOptions(view('strict'), { rulesDirs: [dir] })).toThrow(/view "v": rule profile or rule set "strict" is found in two places/);
    expect(() => resolveViewOptions(view('nope'), {})).toThrow(ViewRejectedError);
    expect(() => resolveViewOptions(view('nope'), {})).toThrow(/^view "v": rule profile or rule set "nope" not found \(searched: [^()]*\)$/);
    expect(() => resolveViewOptions(view('nope'), { rulesChannel: 'mcp' })).toThrow(/^view "v": rule profile or rule set "nope" not found$/);
  });

  test('the pipeline judges by the set of the view, and refuses a set that weakens soundness', async () => {
    const { validation } = await runPipeline(model(), { view: view('kunde-x'), rulesDirs: [own] });
    expect(validation.rulesFingerprint).toBe(resolvedSetOf(resolveRuleSet('kunde-x', { rulesDirs: [own] })).fingerprint);
    await expect(runPipeline(model(), { view: view('broken'), rulesDirs: [dir] })).rejects.toThrow('cannot be weakened');
  });

  test('over HTTP a view cannot reach a set by name', async () => {
    await expect(runPipeline(model(), { view: view('kunde-x'), rulesDirs: [own], rulesChannel: 'http' })).rejects.toThrow('over HTTP, a rule set is an inline object');
  });

  test('the orchestrator gives the set of the view to reviewer and compliance too', async () => {
    const strictNames = writeSetTree({ 'kunde-y/set.json': kx({ set: 'kunde-y', severity: { M01: 'ERROR' } }) });
    const lc = model();
    lc.pools[0].nodes.find((n) => n.id === 'task1').name = 'Document';
    const result = await orchestrate(lc, { view: view('kunde-y'), rulesDirs: [strictNames] });
    expect(result.history.find((h) => h.agent === 'reviewer').isValid).toBe(false);
    expect(result.compliance.isCompliant).toBe(false);
    expect(result.validation.rulesFingerprint).toMatch(/^sha256:/);
  });
});
