/** Rule sets over HTTP: an inline object only, judged on the channel `http` on every endpoint. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { server, clientRuleSet, _resetRateLimit } from './http-server.js';
import { resolveRuleSet, resolvedSetOf } from './bpmn/pipeline.js';
import { RULESET_LIMITS } from './shared/rule-sets.js';
import { writeSetTree, kx } from '../tests/support/ruleset-tree.mjs';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../tests/fixtures/${name}`, import.meta.url), 'utf8'));
const model = fixture('simple-approval.json');
const M10 = JSON.parse(readFileSync(new URL('../references/rulesets/generator-bpmn/rules/M10.json', import.meta.url), 'utf8'));
const set = kx({ severity: { M01: 'ERROR', M02: 'INFO' } });
const dir = writeSetTree({ 'kunde-x/set.json': set });
const fingerprint = resolvedSetOf(resolveRuleSet('kunde-x', { rulesDirs: [dir] })).fingerprint;
const ENDPOINTS = ['/api/v1/generate', '/api/v1/validate', '/api/v1/orchestrate'];

const realFetch = global.fetch;
let baseUrl;
const saved = {};
const ENV = ['BPMN_API_KEY', 'OPENAI_API_KEY', 'BPMN_RULESETS'];
beforeAll(async () => {
  for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k]; }
  process.env.BPMN_RULESETS = dir; // read by the MCP server only
  server.keepAliveTimeout = 120_000;
  await new Promise((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  await new Promise((resolve) => server.close(resolve));
});
beforeEach(() => _resetRateLimit());
afterEach(() => { global.fetch = realFetch; jest.restoreAllMocks(); });

const post = async (path, body) => {
  const res = await realFetch(`${baseUrl}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
};
const refusal = async (path, body) => {
  const { status, data } = await post(path, { logicCore: model, ...body });
  expect([status, data.status]).toEqual([400, 'profile_error']);
  expect(Object.keys(data)).toEqual(['correlationId', 'status', 'error']);
  return data.error;
};

describe.each(ENDPOINTS)('POST %s', (path) => {
  test('judges by an inline set and answers with its fingerprint, the one the set has by name', async () => {
    const reordered = Object.fromEntries(Object.entries(set).reverse());
    reordered.severity = { M02: 'INFO', M01: 'ERROR' };
    for (const rules of [set, reordered]) {
      const { status, data } = await post(path, { logicCore: model, rules });
      expect(status).toBe(200);
      expect(Object.keys(data.validation).at(-1)).toBe('rulesFingerprint');
      expect(data.validation.rulesFingerprint).toBe(fingerprint);
    }
    for (const body of [{}, { rules: null }]) {
      const { data } = await post(path, { logicCore: model, ...body });
      expect(data.validation).not.toHaveProperty('rulesFingerprint');
    }
  });

  test('refuses a name, a path, a value that is no object, and a profile beside the set', async () => {
    expect(await refusal(path, { rules: 'kunde-x' })).toBe('over HTTP, a rule set is an inline object; "kunde-x" is a name');
    expect(await refusal(path, { rules: join(dir, 'kunde-x', 'set.json') })).toContain('over HTTP, a rule set is an inline object');
    for (const rules of [[], 7, '', true, false]) await refusal(path, { rules });
    expect(await refusal(path, { rules: [] })).toBe('over HTTP, a rule set is an inline object, not an array');
    expect(await refusal(path, { rules: set, ruleProfile: {} })).toBe('give either ruleProfile or rules, not both');
  });

  test('refuses what weakens the soundness layer, and every way to a file', async () => {
    expect(await refusal(path, { rules: kx({ off: ['S01'] }) })).toContain('the soundness layer cannot be weakened');
    expect(await refusal(path, { rules: kx({ extends: ['kunde-x'], set: 'other' }) })).toContain('over HTTP, extends may name shipped rule sets only');
    expect(await refusal(path, { rules: kx({ idPrefix: 'KX', rules: ['rules/KX-W01.json'] }) })).toContain('is given inline and has no folder');
  });

  test('what a rule sent along says about itself can neither swell the answer nor forge a line', async () => {
    const rule = (i, over) => ({ ...M10, id: `KX-${i}`, check: { elementsForbidden: { taskTypes: ['sendTask'] } }, title: { de: 'L' }, description: { de: 'x' }, source: undefined,
      messages: { default: { de: 'x' } }, tests: [{ element: { type: 'sendTask' }, expect: 'hit' }, { element: { type: 'task' }, expect: 'ok' }], ...over });
    const written = [];
    for (const m of ['log', 'warn', 'error']) jest.spyOn(console, m).mockImplementation((...a) => { written.push(a.join(' ')); });
    jest.spyOn(process.stderr, 'write').mockImplementation((text) => { written.push(String(text).replace(/\n$/, '')); return true; });
    const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202e]/;

    const evil = `9\n\u001b[2J✗ FATAL\u0085\u202e${'x'.repeat(100000)}`;
    for (const over of [{ previousIds: [evil] }, { deprecated: { since: '1', removedIn: evil } }, { deprecated: { since: '1', replacedBy: [evil] } }]) {
      const error = await refusal(path, { rules: kx({ idPrefix: 'KX', rules: [rule(1, over)], off: ['KX-1'] }) });
      expect(error).not.toMatch(CONTROL);
      expect(error.length).toBeLessThan(1000);
    }

    const long = 'v'.repeat(40);
    const rules = [0, 1, 2].map((g) => Array.from({ length: 130 }, (_, i) => rule(`${g}X${i}`, {
      previousIds: [`A${g}X${i}`], ...(g > 0 && { deprecated: { since: '1', ...(g > 1 ? { removedIn: long } : { replacedBy: Array(20).fill('KX-ABCDEFGHIJKLMNOP') }) } }),
    }))).flat();
    const plain = JSON.stringify((await post(path, { logicCore: model })).data).length;
    written.length = 0;
    const { status, data } = await post(path, { logicCore: model, rules: kx({ idPrefix: 'KX', rules, off: rules.flatMap((r) => r.previousIds) }) });
    expect(status).toBe(200);
    expect((data.validation.hints ?? []).filter((h) => /^H2[6-9]$/.test(h.code)).length).toBeLessThanOrEqual(63);
    expect(JSON.stringify(data).length - plain).toBeLessThan(64 * 1024);
    expect(written.filter((line) => /\[H2[6-9]\]/.test(line)).length).toBeLessThanOrEqual(63 * 3); // orchestrate judges more than once
    expect(written.filter((line) => CONTROL.test(line))).toEqual([]);
    expect(written.join('').length).toBeLessThan(128 * 1024);
  });

  test('the findings of its rules can neither swell the answer nor forge a line, and none is lost', async () => {
    const written = [];
    for (const m of ['log', 'warn', 'error']) jest.spyOn(console, m).mockImplementation((...a) => { written.push(a.join(' ')); });
    const evil = '\n\u001b[2J✗ FATAL\u0085\u202e';
    const rules = Array.from({ length: 300 }, (_, i) => ({ id: `KX-${i}`, title: { de: 'L' }, category: 'wording', notation: 'BPMN', layer: 'style', runsIn: 'main', severity: 'WARNING',
      description: { de: 'x' }, check: { nameLength: { max: 1 } }, messages: { default: { de: `${evil}{name}${'x'.repeat(200)}` } },
      tests: [{ element: { type: 'task', name: 'ab' }, expect: 'hit' }, { element: { type: 'task', name: 'a' }, expect: 'ok' }] }));
    const big = structuredClone(model);
    for (const n of big.pools[0].nodes) if (n.name) n.name = `${n.name} ${evil}`;
    const plain = JSON.stringify((await post(path, { logicCore: big })).data).length;
    const { status, data } = await post(path, { logicCore: big, rules: kx({ idPrefix: 'KX', rules }) });
    expect(status).toBe(200);
    const found = data.validation.warnings.filter((w) => w.includes('x'.repeat(50)) || /^Rule KX-/.test(w));
    expect(found.length).toBeGreaterThan(300);
    expect(found.filter((w) => /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202e]/.test(w))).toEqual([]);
    expect(data.validation.warnings.at(-1)).toMatch(/^Rule KX-299: \d+ more findings are not listed\.$/);
    expect(JSON.stringify(data).length - plain).toBeLessThan(3 * 160 * 1024); // orchestrate says each one three times
    expect(written.join('').length).toBeLessThan(16 * 1024);
  });

  test('messageLanguage picks the language of the messages; anything but a language tag is a schema_error', async () => {
    const rule = { id: 'KX-1', title: { de: 'L' }, category: 'wording', notation: 'BPMN', layer: 'style', runsIn: 'main', severity: 'WARNING', description: { de: 'x' },
      check: { nameLength: { max: 1 } }, messages: { default: { de: '{id} zu lang', en: '{id} too long' } },
      tests: [{ element: { type: 'task', name: 'ab' }, expect: 'hit' }, { element: { type: 'task', name: 'a' }, expect: 'ok' }] };
    const said = async (messageLanguage) => (await post(path, { logicCore: model, rules: kx({ idPrefix: 'KX', rules: [rule] }), messageLanguage })).data.validation.warnings.filter((w) => /zu lang|too long/.test(w));
    expect((await said('en'))[0]).toMatch(/too long$/);
    expect((await said(null))[0]).toMatch(/zu lang$/);
    for (const bad of ['EN', '', 7, ['en'], 'x'.repeat(100000), `de${'-abcdefgh'.repeat(4)}`, `fr${'-aa'.repeat(100000)}`]) {
      const { status, data } = await post(path, { logicCore: model, messageLanguage: bad });
      expect([status, data.status, [...new Set(data.errors.map((e) => e.path))]]).toEqual([400, 'schema_error', ['/messageLanguage']]);
      expect(JSON.stringify(data).length).toBeLessThan(1000);
    }
  });

  test('a pack may name a list as it likes: none is mistaken for an entry of the lexicon', async () => {
    for (const list of ['shippedOrder', 'constructor', 'toString']) {
      for (const change of ['add', 'replace']) {
        const rules = kx({ lang: { de: { language: 'de', version: '1.0', [change]: { [list]: ['x'] } } } });
        const { status, data } = await post(path, { logicCore: { ...model, language: 'de' }, rules });
        expect([list, change, status, data.error]).toEqual([list, change, 200, undefined]);
      }
    }
  });

  test('refuses maxStates in a set, whatever its value', async () => {
    expect(await refusal(path, { rules: kx({ params: { WF03: { maxStates: 1000 } } }) })).toBe('over HTTP, parameter maxStates of WF03 cannot be set');
  });

  test('options of the library in the body do not reach the resolution', async () => {
    const options = { rulesDirs: [dir], rulesChannel: 'library', channel: 'library', register: {}, options: { rules: 'kunde-x', rulesDirs: [dir] } };
    expect(await refusal(path, { rules: 'kunde-x', ...options })).toContain('over HTTP, a rule set is an inline object');
    expect(await refusal(path, { rules: kx({ set: 'other', extends: ['kunde-x'] }), ...options })).toContain('over HTTP, extends');
    expect(await refusal(path, { rules: kx({ params: { WF03: { maxStates: 1000 } } }), ...options })).toContain('maxStates');
    // Inside the set they are unknown keys.
    for (const key of ['rulesDirs', 'rulesChannel', 'channel']) {
      expect(await refusal(path, { rules: { ...set, [key]: options[key] } })).toContain(`unknown key "${key}"`);
    }
    // Without `rules` they are as unknown as any other field; workflowNet with this value would throw.
    const { status, data } = await post(path, { logicCore: model, ...options, workflowNet: { maxStates: 7 } });
    expect(status).toBe(200);
    expect(data.validation).not.toHaveProperty('rulesFingerprint');
  });

  test('a view cannot bring a set, by name or inline', async () => {
    for (const extra of [{ ruleProfile: 'kunde-x' }, { rules: set }, { rulesDirs: [dir] }]) {
      const { status, data } = await post(path, { logicCore: model, view: { view: 'v', version: '1.0', ...extra } });
      expect([status, data.status]).toEqual([400, 'view_error']);
    }
    const { data } = await post(path, { logicCore: model, view: { view: 'v', version: '1.0' }, rules: set });
    expect(data.validation.rulesFingerprint).toBe(fingerprint);
  });
});

test('answers with a set match $defs/Validation of references/api-schema.json', async () => {
  const api = JSON.parse(readFileSync(new URL('../references/api-schema.json', import.meta.url), 'utf8'));
  const valid = new Ajv2020({ strict: false }).compile({ $ref: '#/$defs/Validation', $defs: api.$defs });
  for (const path of ENDPOINTS) {
    const { validation } = (await post(path, { logicCore: model, rules: { ...set, generatorVersion: '3.0' } })).data;
    expect(validation.rulesFingerprint).toMatch(/^sha256:/);
    expect([path, valid(validation), valid.errors]).toEqual([path, true, null]);
  }
});

test('a set gives its hints on every endpoint, also beside errors; /validate has the key only then', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const logicCore = { id: 'p', nodes: [{ id: 's', type: 'startEvent', name: 'Antrag da' }, { id: 't', type: 'task', name: 'Antrag prüfen' }], edges: [{ source: 's', target: 'nowhere' }] };
  const rules = kx({ languages: ['de', 'en'] });
  for (const path of ENDPOINTS) {
    const { validation } = (await post(path, { logicCore, rules })).data;
    expect([path, validation.errors.length > 0]).toEqual([path, true]);
    expect([path, (validation.hints ?? []).map((h) => h.code)]).toEqual([path, ['H30', 'H30']]);
  }
  expect((await post('/api/v1/validate', { logicCore })).data.validation).not.toHaveProperty('hints');
});

test('/validate with a set and mode optimize keeps the advisories', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const logicCore = fixture('example-urlaubsantrag.json');
  const plain = (await post('/api/v1/validate', { logicCore, mode: 'optimize' })).data.validation.advisories;
  expect(plain.length).toBeGreaterThan(0);
  expect((await post('/api/v1/validate', { logicCore, mode: 'optimize', rules: kx() })).data.validation.advisories).toEqual(plain);
});

test('/orchestrate: reviewer and compliance judge by the set; a refused one costs no LLM call', async () => {
  const logicCore = structuredClone(model);
  logicCore.pools[0].nodes.find((n) => n.id === 'task1').name = 'Document';
  const { data } = await post('/api/v1/orchestrate', { logicCore, rules: set });
  expect(data.history.find((h) => h.agent === 'reviewer').isValid).toBe(false);
  expect(data.compliance.isCompliant).toBe(false);

  global.fetch = jest.fn();
  const refused = await post('/api/v1/orchestrate', { userText: 'A clerk checks an order.', llmConfig: { apiKey: 'k', model: 'm' }, rules: 'kunde-x' });
  expect([refused.status, refused.data.status]).toEqual([400, 'profile_error']);
  expect(global.fetch).not.toHaveBeenCalled();
});

test('clientRuleSet: null without a set, the size is bounded, and a rule with a namePattern is refused', () => {
  expect(clientRuleSet({})).toBeNull();
  expect(clientRuleSet({ rules: null, ruleProfile: {} })).toBeNull();
  const large = kx({ title: { de: 'x'.repeat(RULESET_LIMITS.inlineBytes) } });
  expect(() => clientRuleSet({ rules: large })).toThrow('is larger than 256 KiB');
  const rule = { ...M10, id: 'KX-W01', check: { namePattern: { pattern: '^(a+)+$' } } };
  expect(() => clientRuleSet({ rules: kx({ idPrefix: 'KX', rules: [rule] }) })).toThrow('over HTTP, a rule cannot use namePattern (rule KX-W01)');
});
