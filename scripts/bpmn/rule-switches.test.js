import { runRules, profileForMode } from './rules.js';
import { resolveRuleSet, RuleSetRejectedError } from '../shared/rule-sets.js';
import { runScenarioPipeline } from '../scenarios/pipeline.js';
import { writeSetTree, kx } from '../../tests/support/ruleset-tree.mjs';
import { readFileSync } from 'node:fs';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), 'utf8'));
const lc = fixture('example-urlaubsantrag.json');            // O04 advisories in mode optimize
const scenarioLc = fixture('nested-lanes-role-system.json'); // SC01 twice in the scenario pipeline
const set = (s) => resolveRuleSet(kx(s));

test('off on O04 drops its advisories, in a set and in an old profile; the metrics stay', () => {
  const run = (p) => runRules(lc, profileForMode(p, 'optimize'));
  const ids = (p) => run(p).advisories.map((a) => a.id);
  const all = ids(null);
  expect(all).toContain('O04');
  const rest = all.filter((id) => id !== 'O04');
  expect(ids(set({ off: ['O04'] }))).toEqual(rest);
  expect(ids({ overrides: { O04: { severity: 'OFF' } } })).toEqual(rest);
  expect(ids({ overrides: { O01: { severity: 'OFF' } } })).toEqual(all.filter((id) => id !== 'O01'));
  expect(run(set({ off: ['O04'] })).metrics).toEqual(run(null).metrics);
});
test('a set switches SC rules in the scenario pipeline and sets their severity', () => {
  const issues = (opts) => runScenarioPipeline(scenarioLc, [], opts).issues.map((i) => [i.rule, i.severity]);
  expect(issues({})).toEqual([['SC01', 'WARNING'], ['SC01', 'WARNING']]);
  expect(issues({ rules: set({}) })).toEqual(issues({}));
  expect(issues({ rules: set({ off: ['SC01'] }) })).toEqual([]);
  expect(issues({ rules: set({ severity: { SC01: 'ERROR' } }) })).toEqual([['SC01', 'ERROR'], ['SC01', 'ERROR']]);
  expect(issues({ rules: set({ layers: { workflow_net: { enabled: false } } }) })).toEqual([]);
});
test('the scenario pipeline takes a set as object, or by name with rulesDirs; a wrong one fails before the run', () => {
  const count = (opts) => runScenarioPipeline(scenarioLc, [], opts).issues.length;
  const rulesDirs = [writeSetTree({ 'kunde-x/set.json': kx({ off: ['SC01'] }) })];
  expect([count({ rules: kx({ off: ['SC01'] }) }), count({ rules: 'kunde-x', rulesDirs })]).toEqual([0, 0]);
  expect(() => count({ rules: 'kunde-x' })).toThrow(RuleSetRejectedError);
  expect(() => runScenarioPipeline(null, [], { rules: kx({ off: ['S01'] }) })).toThrow(/soundness layer cannot be weakened/);
});
test('only the findings change with a set, not the rest of the scenario result', () => {
  const [plain, off] = [undefined, set({ off: ['SC01'] })].map((rules) => runScenarioPipeline(scenarioLc, [], { rules }));
  expect(off.formatted).toEqual(plain.formatted);
  expect(off.skippedTableAnalyses).toBe(plain.skippedTableAnalyses);
});

const wide = { id: 'w', nodes: [{ id: 's', type: 'startEvent' }, { id: 'f', type: 'inclusiveGateway' }, { id: 'j', type: 'parallelGateway' }, { id: 'e', type: 'endEvent' }],
  edges: [{ source: 's', target: 'f' }, { source: 'j', target: 'e' }] };
for (let i = 0; i < 10; i++) {
  wide.nodes.push({ id: `a${i}`, type: 'task', name: `Medium ${i} prüfen` }, { id: `b${i}`, type: 'task', name: `Medium ${i} ausleihen` });
  wide.edges.push({ source: 'f', target: `a${i}` }, { source: `a${i}`, target: `b${i}` }, { source: `b${i}`, target: 'j' });
}
const layers = { workflow_net: { enabled: true } };
const runWide = (p) => runRules(wide, p, undefined, { withFindings: true, workflowNet: { maxStates: 1000 } });
const wf = (p) => runWide(p).findings.filter((f) => f.code.startsWith('WF_')).map((f) => [f.code, f.severity]);

test('a set switches WF_OR and WF_LIMIT; without a setting both stay INFO', () => {
  expect(wf(set({ layers }))).toEqual([['WF_LIMIT', 'INFO'], ['WF_OR', 'INFO']]);
  expect(wf(set({ layers, off: ['WF_OR'], severity: { WF_LIMIT: 'WARNING' } }))).toEqual([['WF_LIMIT', 'WARNING']]);
  expect(wf(set({ layers, off: ['WF_OR', 'WF_LIMIT'] }))).toEqual([]);
  expect(runWide(set({ layers, off: ['WF_LIMIT'] })).metrics.workflowNet.w.truncated).toBe(true);
});
test('an old profile still cannot switch WF_OR: a warning, and the finding stays INFO', () => {
  const warn = console.warn; const lines = []; console.warn = (l) => lines.push(l);
  try {
    expect(wf({ layers, overrides: { WF_OR: { severity: 'OFF' } } })).toEqual([['WF_LIMIT', 'INFO'], ['WF_OR', 'INFO']]);
  } finally { console.warn = warn; }
  expect(lines).toEqual([expect.stringContaining('names rule "WF_OR", which the BPMN rule set does not have — ignored')]);
});
