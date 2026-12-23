/**
 * The alignment of the branches behind an exclusive gateway (coordinates.js §5.0d) with branches of
 * different lengths: their first steps, or the steps behind them, are in different layers. The
 * alignment must not put a step on another one, outside its pool, or past a step it has a flow with.
 * Default output, no view.
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runPipeline } from './pipeline.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), 'utf8'));
const layout = async (lc) => {
  const { coordMap, diagnostics, validation } = await runPipeline(lc);
  return {
    coords: coordMap.coords,
    findings: diagnostics.issues.map((i) => `${i.code}:${i.elements.join('>')}`),
    labelHints: validation.hints.filter((h) => h.code === 'H18'),
  };
};
const centre = (box) => box.x + box.w / 2;
const leftward = (lc, coords) => lc.edges
  .filter((e) => centre(coords[e.target]) < centre(coords[e.source])).map((e) => `${e.source}>${e.target}`);

/**
 * After the first decision the clerk may start again, stop, or hand the book out: the second split
 * leads back to `check`, far to its left. `more` adds a step between `check` and the join.
 */
const checkAgain = ({ pools = false, more = false } = {}) => {
  const flows = [
    ['start', 'split'], ['split', 'check', 'returned'], ['split', 'fetch', 'on shelf'], ['fetch', 'join'],
    ...(more ? [['check', 'repair'], ['repair', 'join']] : [['check', 'join']]),
    ['join', 'again'], ['again', 'check', 'check again'], ['again', 'dropped', 'no longer wanted'],
    ['again', 'hand', 'ready'], ['hand', 'done'],
  ];
  const process = {
    id: 'loan', name: 'Loan request',
    nodes: [
      { id: 'start', type: 'startEvent', name: 'Request received' },
      { id: 'split', type: 'exclusiveGateway', name: 'Where is the book?' },
      { id: 'check', type: 'userTask', name: 'Check book' },
      { id: 'fetch', type: 'userTask', name: 'Fetch book' },
      ...(more ? [{ id: 'repair', type: 'userTask', name: 'Repair book' }] : []),
      { id: 'join', type: 'exclusiveGateway' },
      { id: 'again', type: 'exclusiveGateway', name: 'Book ready?' },
      { id: 'hand', type: 'userTask', name: 'Hand out book' },
      { id: 'dropped', type: 'endEvent', name: 'Request dropped' },
      { id: 'done', type: 'endEvent', name: 'Book lent' },
    ],
    edges: flows.map(([source, target, label]) => ({ id: `${source}-${target}`, source, target, ...(label ? { label } : {}) })),
  };
  return pools ? { pools: [process], collapsedPools: [{ id: 'member', name: 'Member' }], messageFlows: [{ id: 'm1', source: 'member', target: 'start' }] } : process;
};

/** A process from its flows alone; the nodes used in the two smallest models below. */
const small = (flows) => {
  const all = {
    start: ['startEvent', 'Book returned'], look: ['userTask', 'Inspect book'], g: ['exclusiveGateway', 'Condition of the book?'],
    a: ['userTask', 'Repair book'], b: ['userTask', 'Ask reader'], c: ['userTask', 'Record answer'], j: ['exclusiveGateway'],
    end: ['endEvent', 'Return completed'], gone: ['endEvent', 'Book repaired'],
  };
  return {
    id: 'return', name: 'Book return',
    nodes: [...new Set(flows.flatMap(([source, target]) => [source, target]))].map((id) => ({ id, type: all[id][0], ...(all[id][1] ? { name: all[id][1] } : {}) })),
    edges: flows.map(([source, target, label]) => ({ id: `${source}-${target}`, source, target, ...(label ? { label } : {}) })),
  };
};

describe('a split with branches of different lengths, default output', () => {
  test('three branches of three, one and one steps: no step on another, every flow to the right', async () => {
    const lc = fixture('rueckgabe-drei-wege.json');
    const { coords, findings, labelHints } = await layout(lc);
    expect(findings).toEqual([]);
    expect(labelHints).toEqual([]);
    expect(leftward(lc, coords)).toEqual([]);
  });

  test('a step stays inside its pool', async () => {
    const { findings } = await layout(checkAgain({ pools: true, more: true }));
    expect(findings).toEqual([]);
  });

  test('a step is not moved past the step it leads to', async () => {
    const lc = checkAgain();
    const { coords } = await layout(lc);
    expect(leftward(lc, coords)).toEqual(['again>check']); // the loop back, drawn that way on purpose
  });

  // The next two models each trip only one of the checks: without it the other checks let the alignment through.
  test('only an overlap: a branch of two steps beside one of one step and a direct flow', async () => {
    const lc = small([['start', 'g'], ['g', 'a', 'damaged'], ['g', 'b', 'lost'], ['b', 'c'], ['a', 'j'], ['g', 'j', 'fine'], ['c', 'j'], ['j', 'end']]);
    const { coords, findings } = await layout(lc);
    expect(findings).toEqual([]);
    expect(leftward(lc, coords)).toEqual([]);
  });

  test('only a flow turned round: a branch leads back to the step before the split', async () => {
    const lc = small([['start', 'look'], ['look', 'g'], ['g', 'a', 'damaged'], ['g', 'b', 'unclear'], ['b', 'look'], ['g', 'c', 'fine'], ['c', 'end'], ['a', 'gone']]);
    const { coords, findings } = await layout(lc);
    expect(findings).toEqual([]);
    expect(leftward(lc, coords)).toEqual(['b>look']); // the loop back, drawn that way on purpose
  });

  test('steps of different layers are still aligned where that does no harm', async () => {
    const { coords, findings } = await layout(fixture('overlap/branches-of-different-lengths.json'));
    expect(findings).toEqual([]);
    expect(coords.decline.x).toBeCloseTo(coords.clean.x, 6);
  });
});
