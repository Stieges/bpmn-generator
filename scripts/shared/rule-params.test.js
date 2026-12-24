import { jest } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// The heap guard of the net search looks at the heap of the whole Jest worker, so the search of WF03 below
// sees a fixed reading; the guard itself is tested in bpmn/workflow-net-limit.test.js.
const v8 = await import('node:v8');
jest.unstable_mockModule('node:v8', () => ({ ...v8, getHeapStatistics: () => ({ ...v8.getHeapStatistics(), used_heap_size: 1 }) }));
const { paramsFor, optimizationParams, dmnRuleConfig, resolveRuleSet, CONFIG_PARAMS } = await import('./rule-sets.js');
const { runRules } = await import('../bpmn/rules.js');
const { runDmnRules } = await import('../dmn/rules.js');
const { runOptimizationAnalysis } = await import('../bpmn/optimize.js');
const { registerRule } = await import('./rule-register.js');
const { CFG } = await import('./utils.js');
const { DEFAULT_MAX_STATES, MAX_STATES_RANGE } = await import('../bpmn/workflow-net.js');
const { writeSetTree, kx } = await import('../../tests/support/ruleset-tree.mjs');

const big = { id: 'p', nodes: Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, type: 'task', name: `Medium ${i} prüfen` })), edges: [] };
const withSet = (params, over = {}) => resolveRuleSet(kx({ params, ...over }));

test('defaults come from the register; BPMN_CONFIG still overrides them', () => {
  expect(optimizationParams(null, {})).toEqual({ minExceptionEnds: 2, minKnockoutChain: 2, maxHandoffs: 6, minParallelChain: 3 });
  expect(paramsFor('O03', null, { optimization: { maxHandoffs: 9 } })).toEqual({ maxHandoffs: 9 });
  expect(dmnRuleConfig(null, { dmn: { maxDrgDepth: 7 } })).toEqual({ maxRulesPerTable: 20, maxDrgDepth: 7 });
  expect(paramsFor('S01')).toEqual({});
});
test('the shipped config.json repeats none of them, and every configurable one is declared', () => {
  expect(CFG.optimization).toBeUndefined();
  for (const [id, params] of Object.entries(CONFIG_PARAMS)) for (const [name, [block, key]] of Object.entries(params)) {
    expect(registerRule(id).params).toHaveProperty(name);
    expect(CFG[block]?.[key]).toBeUndefined();
  }
});
test('BPMN_CONFIG reaches the runners', () => {
  const dir = writeSetTree({ 'c.json': { optimization: { maxHandoffs: 0 }, dmn: { maxDrgDepth: 1 } } });
  const code = `const { optimizationParams, dmnRuleConfig } = await import('./shared/rule-sets.js'); console.log(JSON.stringify([optimizationParams().maxHandoffs, dmnRuleConfig()]))`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: join(fileURLToPath(import.meta.url), '..', '..'), encoding: 'utf8', env: { ...process.env, BPMN_CONFIG: join(dir, 'c.json') } });
  expect(JSON.parse(r.stdout)).toEqual([0, { maxRulesPerTable: 20, maxDrgDepth: 1 }]);
});
test('a set parameter wins over BPMN_CONFIG; 0 is a value', () => {
  expect(paramsFor('O03', withSet({ O03: { maxHandoffs: 1 } }), { optimization: { maxHandoffs: 9 } })).toEqual({ maxHandoffs: 1 });
  expect(paramsFor('P02', withSet({ P02: { threshold: 0 } }))).toEqual({ threshold: 0 });
});
test('P01 follows the set threshold', () => {
  const p01 = (p) => runRules(big, p).infos.filter((i) => i.startsWith('Process has 12 elements'));
  expect(p01(null)).toEqual([]);
  expect(p01(withSet({ P01: { threshold: 10 } }))).toEqual(['Process has 12 elements (threshold: 10). Consider splitting into sub-processes.']);
});
test('P02 and P03 read a threshold of 0 as a value, not as "use the default"', () => {
  const gw = { id: 'g', nodes: [{ id: 's', type: 'startEvent', name: 'Start' }, { id: 'x', type: 'exclusiveGateway', name: 'Medium verfügbar?' }, { id: 'e', type: 'endEvent', name: 'Ende' }, { id: 'f', type: 'endEvent', name: 'Abgelehnt' }],
    edges: [{ source: 's', target: 'x' }, { source: 'x', target: 'e' }, { source: 'x', target: 'f' }] };
  const infos = (p) => runRules(gw, p).infos.filter((m) => /^(Gateway nesting|Control-Flow)/.test(m));
  expect(infos(null)).toEqual([]);
  expect(infos(withSet({ P02: { threshold: 0 }, P03: { threshold: 0 } }))).toEqual([
    'Gateway nesting depth is 1 (threshold: 0). Consider simplifying with sub-processes.',
    'Control-Flow Complexity (CFC) is 2 (threshold: 0). Consider splitting into sub-processes.',
  ]);
});
test('the optimization advisories follow the set; a caller of the analysis that names one limit keeps the other defaults', () => {
  const chain = { id: 'p', nodes: ['s', 'a', 'b', 'e'].map((id) => ({ id, type: id === 's' ? 'startEvent' : id === 'e' ? 'endEvent' : 'task', name: `Medium ${id}` })),
    edges: [{ source: 's', target: 'a' }, { source: 'a', target: 'b' }, { source: 'b', target: 'e' }] };
  const layers = { optimization: { enabled: true } };
  const o04 = (p) => runRules(chain, p).advisories.filter((a) => a.id === 'O04').length;
  expect([o04({ layers }), o04(withSet({ O04: { minParallelChain: 2 } }, { layers }))]).toEqual([0, 1]);
  expect(runOptimizationAnalysis(chain, { maxHandoffs: 1 }).advisories).toEqual([]);
});
test('the DMN runner: the set applies, config of the call wins, a limit the call leaves out is not lost', () => {
  const decision = { id: 'd', type: 'decision', name: 'Leihfrist', question: 'Wie lange?', decisionTable: { hitPolicy: 'UNIQUE', inputs: [], outputs: [{ id: 'o', name: 'Frist' }],
    rules: Array.from({ length: 21 }, (_, i) => ({ id: `r${i}`, when: [], then: ['"x"'] })) } };
  const b02 = (opts) => runDmnRules({ id: 'm', name: 'Leihe', nodes: [decision], requirements: [] }, { mode: 'best-practice', ...opts }).warnings.filter((m) => m.startsWith('[B02]')).length;
  const p = withSet({ B02: { maxRulesPerTable: 30 } });
  expect([b02({}), b02({ profile: p }), b02({ profile: p, config: { maxRulesPerTable: 5 } })]).toEqual([1, 0, 1]);
  expect([b02({ config: { maxDrgDepth: 3 } }), b02({ profile: p, config: { maxDrgDepth: 3 } })]).toEqual([1, 0]);
});
test('maxStates of WF03: register equals workflow-net.js; the set applies, the call wins, HTTP refuses it', () => {
  expect(registerRule('WF03').params.maxStates).toMatchObject({ type: 'integer', default: DEFAULT_MAX_STATES, ...MAX_STATES_RANGE });
  const wide = { id: 'w', nodes: [{ id: 's', type: 'startEvent' }, { id: 'f', type: 'parallelGateway' }, { id: 'j', type: 'parallelGateway' }, { id: 'e', type: 'endEvent' }],
    edges: [{ source: 's', target: 'f' }, { source: 'j', target: 'e' }] };
  for (let i = 0; i < 10; i++) {
    wide.nodes.push({ id: `a${i}`, type: 'task', name: `Medium ${i} prüfen` }, { id: `b${i}`, type: 'task', name: `Medium ${i} ausleihen` });
    wide.edges.push({ source: 'f', target: `a${i}` }, { source: `a${i}`, target: `b${i}` }, { source: `b${i}`, target: 'j' });
  }
  const layers = { workflow_net: { enabled: true } };
  const params = { WF03: { maxStates: 2000 } };
  const states = (p, opts) => runRules(wide, p, undefined, opts).metrics.workflowNet.w.statesExplored;
  const p = withSet(params, { layers });
  expect([states({ layers }), states(p), states(p, { workflowNet: { maxStates: 1500 } })]).toEqual([10000, 2000, 1500]);
  expect(states(withSet(params, { layers, off: ['WF03'] }))).toBe(2000);
  expect(() => resolveRuleSet(kx({ params }), { channel: 'http' })).toThrow('over HTTP, parameter maxStates of WF03 cannot be set');
  const rulesDirs = [writeSetTree({ 'kunde-x/set.json': kx({ params }) })];
  expect(paramsFor('WF03', resolveRuleSet('kunde-x', { rulesDirs, channel: 'mcp' }))).toEqual({ maxStates: 2000 });
});
test('a wrong parameter is refused, a prototype key included', () => {
  expect(() => withSet({ P01: { limit: 10 } })).toThrow('rule set "kunde-x" sets the unknown parameter "limit" of P01');
  expect(() => withSet({ S05: { limit: 10 } })).toThrow('rule set "kunde-x" sets the unknown parameter "limit" of S05');
  for (const key of ['constructor', '__proto__']) {
    expect(() => withSet(JSON.parse(`{"P01": {"${key}": 1}}`))).toThrow(`sets the unknown parameter "${key}" of P01`);
  }
  for (const value of [-1, 1.5, '40', null, true, [1]]) expect(() => withSet({ P01: { threshold: value } })).toThrow('rule set "kunde-x": parameter threshold of P01 must be an integer of at least 0');
  for (const value of [999, 2000001]) expect(() => withSet({ WF03: { maxStates: value } })).toThrow('parameter maxStates of WF03 must be an integer from 1000 to 2000000');
});
