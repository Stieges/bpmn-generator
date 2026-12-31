/** Rule sets over MCP: the argument `rules`, the folders and the default set of the start arguments. */
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { TOOLS, handleToolCall, parseServerArgs, configureRuleSets } from './mcp-bpmn-server.js';
import { resolveRuleSet, resolvedSetOf } from './bpmn/pipeline.js';
import { viewsDirPath } from './shared/resource-paths.js';
import { writeSetTree, kx } from '../tests/support/ruleset-tree.mjs';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../tests/fixtures/${name}`, import.meta.url), 'utf8'));
const call = (name, args) => handleToolCall({ params: { name, arguments: args } });
const body = (r) => JSON.parse(r.content[0].text);
const model = fixture('simple-approval.json');
const dir = writeSetTree({
  'kunde-x/set.json': kx({}),
  'kunde-y/set.json': kx({ set: 'kunde-y', severity: { M01: 'ERROR' } }),
  'wk/set.json': kx({ set: 'wk' }),
  'texte/set.json': kx({ set: 'texte', idPrefix: 'KX', rules: ['rules/KX-1.json'] }),
  'texte/rules/KX-1.json': { id: 'KX-1', title: { de: 'L' }, category: 'wording', notation: 'BPMN', layer: 'style', runsIn: 'main', severity: 'WARNING', description: { de: 'x' },
    check: { nameLength: { max: 1 } }, messages: { default: { de: '{id} zu lang', en: '{id} too long' } },
    tests: [{ element: { type: 'task', name: 'ab' }, expect: 'hit' }, { element: { type: 'task', name: 'a' }, expect: 'ok' }] },
  'states/set.json': kx({ set: 'states', params: { WF03: { maxStates: 5000 } } }),
});
const fingerprint = (name) => resolvedSetOf(resolveRuleSet(name, { rulesDirs: [dir] })).fingerprint;
const JUDGING = ['generate_bpmn', 'validate_bpmn', 'orchestrate_bpmn'];
/** The fingerprint of an answer of any of the three tools. */
const judgedBy = async (name, args) => {
  const answer = body(await call(name, { logicCore: model, ...args }));
  return (name === 'validate_bpmn' ? answer : answer.validation).rulesFingerprint;
};

beforeEach(() => configureRuleSets({ rulesDirs: [dir], defaultRules: null }));
afterEach(() => {
  configureRuleSets({ rulesDirs: [], defaultRules: null });
  jest.restoreAllMocks();
});

describe('start arguments', () => {
  test('parseServerArgs reads the flags and BPMN_RULESETS, and drops empty parts', () => {
    const env = { BPMN_RULESETS: ['/b', '', '/c'].join(delimiter) };
    expect(parseServerArgs(['--rules-dir=/a', '--rules-dir=/a2', '--default-rules=wk'], env))
      .toEqual({ rulesDirs: ['/a', '/a2', '/b', '/c'], defaultRules: 'wk' });
    expect(parseServerArgs([], {})).toEqual({ rulesDirs: [], defaultRules: null });
    expect(parseServerArgs(['--rules-dir='], { BPMN_RULESETS: '' })).toEqual({ rulesDirs: [], defaultRules: null });
  });

  test('a broken default set fails at start, and leaves the settings as they were', async () => {
    configureRuleSets({ rulesDirs: [dir], defaultRules: 'wk' });
    expect(() => configureRuleSets({ rulesDirs: [], defaultRules: 'nope' })).toThrow(/rule set "nope" not found/);
    expect(() => configureRuleSets({ rulesDirs: [dir], defaultRules: join(dir, 'wk', 'set.json') })).toThrow('is a rule set name, not a path');
    expect(await judgedBy('validate_bpmn', {})).toBe(fingerprint('wk'));
  });

  test('the server process ends with exit 1 and the reason on stderr', () => {
    const start = (args, env = {}) => spawnSync(process.execPath, [fileURLToPath(new URL('./mcp-bpmn-server.js', import.meta.url)), ...args],
      { encoding: 'utf8', input: '', env: { ...process.env, ...env } });
    const broken = start(['--default-rules=nope']);
    expect([broken.status, broken.stderr, broken.stdout]).toEqual([1, expect.stringMatching(/^✗ rule set "nope" not found \(searched: \//), '']); // the operator sees the folders
    expect(start(['--default-rules=wk'], { BPMN_RULESETS: dir }).status).toBe(0);
    // A misspelt flag would otherwise drop the default set without a word.
    expect(start([`--default-rule=wk`]).stderr).toContain('unknown flag --default-rule=wk; did you mean --default-rules=?');
  });
});

describe('the argument rules', () => {
  test.each(JUDGING)('%s declares it as a name', (name) => {
    const { rules } = TOOLS.find((t) => t.name === name).inputSchema.properties;
    expect(rules).toMatchObject({ type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$' });
  });

  test.each(JUDGING)('%s judges by the set', async (name) => {
    expect(await judgedBy(name, {})).toBeUndefined();
    expect(await judgedBy(name, { rules: 'kunde-x' })).toBe(fingerprint('kunde-x'));
  });

  test.each(JUDGING)('%s takes a name only, whatever else the call carries', async (name) => {
    const refused = (args, message) => expect(call(name, { logicCore: model, ...args })).rejects.toThrow(message);
    await refused({ rules: join(dir, 'kunde-x', 'set.json') }, 'is a rule set name, not a path');
    await refused({ rules: '../kunde-x' }, 'is a rule set name, not a path');
    await refused({ rules: '' }, 'is a rule set name, not a path');
    await refused({ rules: kx({}) }, 'is a rule set name, not a path');
    await refused({ rules: kx({}), rulesChannel: 'library' }, 'is a rule set name, not a path');
    await refused({ rules: 'kunde-x', ruleProfile: 'strict' }, 'give either ruleProfile or rules, not both');
    // The folders are those the server was started with, never those of a call.
    configureRuleSets({ rulesDirs: [], defaultRules: null });
    await refused({ rules: 'kunde-x', rulesDirs: [dir] }, 'rule set "kunde-x" not found');
  });

  test.each(JUDGING)('%s: no refusal names a path of the server, also through a view', async (name) => {
    const twin = writeSetTree({ 'kunde-x/set.json': kx({}), 'controls/set.json': kx({ set: 'controls' }), 'strict/set.json': kx({ set: 'strict' }),
      'heir/set.json': kx({ set: 'heir', extends: ['nope'] }), 'shadow/set.json': kx({ set: 'shadow', extends: ['controls'] }) });
    const outside = writeSetTree({ 'out/set.json': kx({ set: 'out' }) });
    symlinkSync(join(outside, 'out'), join(twin, 'out'));
    configureRuleSets({ rulesDirs: [dir, twin], defaultRules: null });
    const refusal = async (args) => {
      const err = await call(name, { logicCore: model, ...args }).then(() => null, (e) => e);
      expect(err?.message).toMatch(/^(view "[^"]+": )?rule (set|profile)/);
      expect(err.message).not.toMatch(/\/|\\\\|searched/);
      return err.message;
    };
    expect(await refusal({ rules: 'nope' })).toBe('rule set "nope" not found');
    expect(await refusal({ rules: 'heir' })).toBe('rule set "nope" not found');
    expect(await refusal({ rules: 'kunde-x' })).toBe('rule set "kunde-x" is found in two places');
    expect(await refusal({ rules: 'out' })).toBe('rule set "out" points outside its folder');
    for (const rules of ['controls', 'shadow']) expect(await refusal({ rules })).toBe('rule set name "controls" is reserved for a shipped set; no other folder can shadow it');
    // A shipped set takes a way of its own: it is found, but a folder of the operator has its name too.
    configureRuleSets({ rulesDirs: [writeSetTree({ 'generator-dmn/set.json': kx({ set: 'generator-dmn' }) })], defaultRules: null });
    expect(await refusal({ rules: 'generator-dmn' })).toBe('rule set name "generator-dmn" is reserved for a shipped set; no other folder can shadow it');
    configureRuleSets({ rulesDirs: [dir, twin], defaultRules: null });

    const view = `rulesets-paths-${process.pid}`;
    const file = join(viewsDirPath(), `${view}-view.json`);
    try {
      for (const [ruleProfile, text] of [['nope', 'not found'], ['strict', 'is found in two places'], ['out', 'points outside its folder'], ['controls', 'no other folder can shadow it']]) {
        writeFileSync(file, JSON.stringify({ view, version: '1.0', ruleProfile }));
        expect(await refusal({ view })).toContain(text);
      }
    } finally { rmSync(file, { force: true }); }
  });

  test.each(JUDGING)('%s takes messageLanguage, a language tag', async (name) => {
    const { messageLanguage } = TOOLS.find((t) => t.name === name).inputSchema.properties;
    expect(messageLanguage).toMatchObject({ type: 'string', maxLength: 35, pattern: '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$' });
    const said = async (language) => {
      const answer = body(await call(name, { logicCore: model, rules: 'texte', messageLanguage: language }));
      return (name === 'validate_bpmn' ? answer : answer.validation).warnings.filter((w) => /zu lang|too long/.test(w))[0];
    };
    expect([await said('en'), await said(undefined), await said(null)]).toEqual([expect.stringMatching(/too long$/), expect.stringMatching(/zu lang$/), expect.stringMatching(/zu lang$/)]);
    for (const bad of ['English', `de${'-abcdefgh'.repeat(4)}`]) {
      const refused = body(await call(name, { logicCore: model, messageLanguage: bad }));
      expect([refused.status, refused.errors.map((e) => e.path)]).toEqual(['schema_error', ['/messageLanguage']]);
    }
  });

  test('orchestrate_bpmn: reviewer and compliance judge by the set as well', async () => {
    const lc = structuredClone(model);
    lc.pools[0].nodes.find((n) => n.id === 'task1').name = 'Document';
    const answer = body(await call('orchestrate_bpmn', { logicCore: lc, rules: 'kunde-y' }));
    expect(answer.history.find((h) => h.agent === 'reviewer').isValid).toBe(false);
    expect(answer.compliance.isCompliant).toBe(false);
  });

  test('validate_bpmn gives the hints of a set, and has no such key without one', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const logicCore = { ...fixture('simple-approval.json'), language: 'fr' };
    expect(body(await call('validate_bpmn', { logicCore, rules: 'kunde-x' })).hints.map((h) => h.code)).toEqual(['H31', 'H31']);
    expect(body(await call('validate_bpmn', { logicCore }))).not.toHaveProperty('hints');
  });

  test('validate_bpmn with a set and mode optimize keeps the advisories', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const logicCore = fixture('example-urlaubsantrag.json');
    const plain = body(await call('validate_bpmn', { logicCore, mode: 'optimize' })).advisories;
    expect(plain.length).toBeGreaterThan(0);
    expect(body(await call('validate_bpmn', { logicCore, mode: 'optimize', rules: 'kunde-x' })).advisories).toEqual(plain);
  });

  test('a set of the operator may set maxStates (only HTTP refuses it)', async () => {
    expect(await judgedBy('validate_bpmn', { rules: 'states' })).toBe(fingerprint('states'));
  });
});

describe('call over view over default set', () => {
  const name = `rulesets-mcp-${process.pid}`;
  const file = join(viewsDirPath(), `${name}-view.json`);
  const withView = async (ruleProfile, run) => {
    writeFileSync(file, JSON.stringify({ view: name, version: '1.0', ...(ruleProfile ? { ruleProfile } : {}) }));
    try { return await run(); } finally { rmSync(file); }
  };
  beforeEach(() => configureRuleSets({ rulesDirs: [dir], defaultRules: 'wk' }));

  test.each(JUDGING)('%s', async (tool) => {
    expect(await judgedBy(tool, {})).toBe(fingerprint('wk'));
    expect(await judgedBy(tool, { rules: 'kunde-x' })).toBe(fingerprint('kunde-x'));
    // A profile in the call replaces the default set, it does not collide with it.
    expect(await judgedBy(tool, { ruleProfile: 'strict' })).toBeUndefined();
    // The view, naming a set, a profile or nothing.
    await withView('kunde-y', async () => {
      expect(await judgedBy(tool, { view: name })).toBe(fingerprint('kunde-y'));
      expect(await judgedBy(tool, { view: name, rules: 'kunde-x' })).toBe(fingerprint('kunde-x'));
      expect(await judgedBy(tool, { view: name, ruleProfile: 'strict' })).toBeUndefined();
    });
    await withView('strict', async () => {
      expect(await judgedBy(tool, { view: name })).toBeUndefined();
      expect(await judgedBy(tool, { view: name, rules: 'kunde-x' })).toBe(fingerprint('kunde-x'));
    });
    await withView(null, async () => {
      expect(await judgedBy(tool, { view: name })).toBe(fingerprint('wk'));
    });
  });
});
