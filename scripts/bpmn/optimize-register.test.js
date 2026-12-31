import { runOptimizationAnalysis } from './optimize.js';
import { RULE_REGISTER } from './rules.js';
import { registerFindings } from '../shared/rule-catalog.js';

const lc = { id: 'p', lanes: [{ id: 'L1', name: 'Ausleihe' }, { id: 'L2', name: 'Magazin' }],
  nodes: [
    { id: 's', type: 'startEvent', lane: 'L1' }, { id: 'a', type: 'task', name: 'Medium prüfen', lane: 'L1' },
    { id: 'g', type: 'exclusiveGateway', name: 'Verfügbar?', lane: 'L1' }, { id: 'e1', type: 'endEvent', name: 'Abbruch', lane: 'L1' },
    { id: 'b', type: 'task', name: 'Medium holen', lane: 'L2' }, { id: 'e2', type: 'endEvent', lane: 'L2' } ],
  edges: [ { id: 'f1', source: 's', target: 'a' }, { id: 'f2', source: 'a', target: 'g' }, { id: 'f3', source: 'g', target: 'e1' },
    { id: 'f4', source: 'g', target: 'b' }, { id: 'f5', source: 'b', target: 'e2' } ] };
const cfg = { minExceptionEnds: 1, minKnockoutChain: 1, maxHandoffs: 0, minParallelChain: 1 };

test('advisories keep tradeoff and ref of 4.0.0, now read from the register', () => {
  const byId = Object.fromEntries(runOptimizationAnalysis(lc, cfg).advisories.map((a) => [a.id, a]));
  expect(Object.keys(byId).sort()).toEqual(['O01', 'O02', 'O03', 'O04']);
  expect([byId.O01.tradeoff, byId.O01.ref]).toEqual([{ quality: '+' }, { reijers: 'exception' }]);
  expect([byId.O02.tradeoff, byId.O02.ref]).toEqual([{ cost: '−' }, { reijers: 'knock-out' }]);
  expect([byId.O03.tradeoff, byId.O03.ref]).toEqual([{ time: '−' }, { reijers: 'task-composition', babok: '§10.34' }]);
  expect([byId.O04.tradeoff, byId.O04.ref]).toEqual([{ time: '−' }, { reijers: 'parallelism' }]);
  for (const a of Object.values(byId)) expect(Object.keys(a).slice(0, 7)).toEqual(['id', 'transform', 'targets', 'message', 'tradeoff', 'ref', 'judgment']);
});

test('a code entry with a ref literal is refused', () => {
  const reg = { ...RULE_REGISTER, entries: [...RULE_REGISTER.entries.slice(1), { ...RULE_REGISTER.entries[0], ref: { omg: 'x' } }] };
  expect(registerFindings(reg)).toContain('S01: carries its own ref literal — that belongs to references/rulesets');
});

test('an advisory is the caller\'s own copy: changing it changes neither the register nor the next run', () => {
  const run = () => runOptimizationAnalysis(lc, cfg).advisories;
  const first = run();
  const before = structuredClone(first);
  for (const a of first) { a.tradeoff.time = 'x'; a.ref.reijers = 'x'; }
  expect(run()).toEqual(before);
});

test('O04 names no chain with a step marked as an approval, which parallelize refuses', () => {
  const steps = (marked) => ({ id: 'p', lanes: [{ id: 'L', name: 'Ausleihe' }],
    nodes: [{ id: 's', type: 'startEvent', lane: 'L' }, ...['a', 'b', 'c', 'd'].map((id) => ({ id, type: 'userTask', name: id, lane: 'L', ...(id === marked && { control: { type: 'approval' } }) })), { id: 'e', type: 'endEvent', lane: 'L' }],
    edges: ['s', 'a', 'b', 'c', 'd'].map((source, i) => ({ id: `f${i}`, source, target: ['a', 'b', 'c', 'd', 'e'][i] })) });
  const targets = (marked) => runOptimizationAnalysis(steps(marked), { minParallelChain: 2 }).advisories.filter((a) => a.id === 'O04').map((a) => a.targets);
  expect(targets(null)).toEqual([['a', 'b', 'c', 'd']]);
  expect(targets('d')).toEqual([['a', 'b', 'c']]);
  expect(targets('a')).toEqual([['b', 'c', 'd']]);
});
