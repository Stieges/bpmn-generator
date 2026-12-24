/**
 * bend-rule-budget.test.js — layout.bendRuleLimits.sideBendBudget: a forward flow may take up to that
 * many bends more than it had before the bend rule, to leave its source to the right and enter its
 * target from the left. Back edges (backEdgeIdsOf) never do; with 0 the rule is what it was.
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runPipeline } from './pipeline.js';
import { applyBendRule, bendCount, bendRuleLimits, entrySide, exitSide, sequenceFlowsOf } from './bend-rule.js';
import { backEdgeIdsOf, normalizeEdgeIds } from './topology.js';

const fx = (n) => normalizeEdgeIds(JSON.parse(readFileSync(new URL(`../../tests/fixtures/${n}`, import.meta.url), 'utf8')));
const base = (cm) => new Map(Object.entries(cm.edgeCoords).map(([id, p]) => [id, bendCount(p)]));
const run = (cm, lc, budget, extra = {}) => applyBendRule(cm, lc,
  { limits: { sideBendBudget: budget }, baseBends: base(cm), backEdgeIds: backEdgeIdsOf(lc), memo: false, ...extra });
const unruled = async (n) => { const lc = fx(n); return { lc, cm: (await runPipeline(lc, { bendRule: false })).coordMap }; };
const P = (x, y) => ({ x, y });
const TWO = ['example-urlaubsantrag.json', 'example-bestellung-versand.json'];

describe('sideBendBudget', () => {
  test('the default limit is 0', () => {
    expect(bendRuleLimits().sideBendBudget).toBe(0);
  });

  // New code against new code: the budget options at 0 are inert. That the pass equals what it was
  // before the option existed is what bench/view-output-hashes and bench/shipped-output-hashes show.
  test('budget 0 equals the pass without budget options', async () => {
    for (const n of TWO) {
      const { lc, cm } = await unruled(n);
      expect(run(cm, lc, 0)).toEqual(applyBendRule(cm, lc, { memo: false }));
    }
  }, 60000);

  test('budget 1 turns more forward flows to enter left and leave right, never fewer', async () => {
    let gained = 0;
    for (const n of TWO) {
      const { lc, cm } = await unruled(n), back = backEdgeIdsOf(lc);
      const good = (ec) => Object.entries(ec).filter(([id, p]) => !back.has(id) && entrySide(p) === 'left' && exitSide(p) === 'right').length;
      const g0 = good(run(cm, lc, 0)), g1 = good(run(cm, lc, 1));
      expect(g1).toBeGreaterThanOrEqual(g0);
      gained += g1 - g0;
    }
    expect(gained).toBeGreaterThan(0);
  }, 60000);

  test('a back edge is never given budget: no 4-bend turn', async () => {
    for (const n of ['example-schadenmeldung.json', 'loop-with-join.json', 'fernleihe-schleife.json']) {
      const { lc, cm } = await unruled(n);
      const with0 = run(cm, lc, 0), with1 = run(cm, lc, 1);
      expect(backEdgeIdsOf(lc).size).toBeGreaterThan(0);
      for (const id of backEdgeIdsOf(lc)) expect(`${n} ${id} ${bendCount(with1[id])}`).toBe(`${n} ${id} ${bendCount(with0[id])}`);
    }
  }, 60000);

  test('never more than base + budget bends on a forward flow; a second pass changes nothing', async () => {
    for (const budget of [1, 2, 4]) for (const n of TWO) {
      const { lc, cm } = await unruled(n), back = backEdgeIdsOf(lc);
      const b = base(cm), once = run(cm, lc, budget);
      for (const [id, pts] of Object.entries(once)) if (!back.has(id)) expect(bendCount(pts)).toBeLessThanOrEqual(b.get(id) + budget);
      expect(run({ ...cm, edgeCoords: once }, lc, budget, { baseBends: b })).toBe(once);
    }
  }, 120000);

  // The pipeline runs the rule, moves gateway flows onto vertices and runs it again with one memo.
  test.each([...TWO, 'example-rechnungspruefung.json', 'sparse-lanes.json'])('%s: the memo skips no search of the budget whose answer can change', async (n) => {
    const lc = fx(n), edges = sequenceFlowsOf(lc);
    const off = await runPipeline(structuredClone(lc), { bendRule: false, gatewayTips: false });
    const on = await runPipeline(structuredClone(lc), { bendRule: false });
    const b = base(off.coordMap), memo = {};
    const moved = { ...off.coordMap, edgeCoords: on.coordMap.edgeCoords };
    for (const budget of [1, 4]) {
      const opts = { edges, baseBends: b };
      expect(run(off.coordMap, lc, budget, { ...opts, memo })).toEqual(run(off.coordMap, lc, budget, opts));
      expect(run(moved, lc, budget, { ...opts, memo })).toEqual(run(moved, lc, budget, opts));
    }
  }, 60000);
});

describe('sideBendBudget on hand-made routes', () => {
  // s → t, t to the lower right: out of the bottom and in from the left with one bend; to the right
  // and in from the left takes two.
  const make = () => ({
    lc: { id: 'P', nodes: [{ id: 's', type: 'task' }, { id: 't', type: 'task' }], edges: [{ id: 'e', source: 's', target: 't' }] },
    cm: { coords: { s: { x: 0, y: 0, w: 100, h: 80 }, t: { x: 300, y: 200, w: 100, h: 80 } },
      edgeCoords: { e: [P(50, 80), P(50, 240), P(300, 240)] } },
  });

  test('one bend more buys the right side; without budget the route stays', () => {
    const { lc, cm } = make();
    expect(run(cm, lc, 0)).toBe(cm.edgeCoords);
    const e = run(cm, lc, 1).e;
    expect([bendCount(e), exitSide(e), entrySide(e)]).toEqual([2, 'right', 'left']);
  });

  test('the same flow as a back edge keeps its route', () => {
    const { lc, cm } = make();
    expect(run(cm, lc, 1, { backEdgeIds: new Set(['e']) })).toBe(cm.edgeCoords);
  });

  test('the budget branch also runs for a forward flow with no admissible route at its own bend count', () => {
    const { lc, cm } = make();
    // o1 stands 3 px beside the current route, o2 in the way of the other route with one bend
    lc.nodes.push({ id: 'o1', type: 'task' }, { id: 'o2', type: 'task' });
    Object.assign(cm.coords, { o1: { x: 53, y: 120, w: 100, h: 60 }, o2: { x: 310, y: 80, w: 80, h: 60 } });
    const events = [];
    const e = run(cm, lc, 1, { trace: (x) => events.push(x) }).e;
    expect(events[0]).toEqual({ id: 'e', hadBase: false, replaced: true });
    expect([bendCount(e), exitSide(e), entrySide(e)]).toEqual([2, 'right', 'left']);
  });

  test('the budget counts from the bends before the rule, not from the current ones', () => {
    const { lc, cm } = make();
    const baseBends = new Map([['e', 0]]);
    expect(run(cm, lc, 1, { baseBends })).toBe(cm.edgeCoords);
    expect(bendCount(run(cm, lc, 2, { baseBends }).e)).toBe(2);
  });

  test('a flow that leaves right and enters left does not give that up for fewer bends', () => {
    const { lc, cm } = make();
    cm.edgeCoords.e = [P(100, 40), P(200, 40), P(200, 240), P(300, 240)];
    expect(bendCount(run(cm, lc, 0).e)).toBe(1);
    expect(run(cm, lc, 1)).toBe(cm.edgeCoords);
  });

  test('a memo filled under other base bends or back edges is not reused', () => {
    const { lc, cm } = make(), memo = {};
    expect(run(cm, lc, 1, { memo, baseBends: new Map([['e', 0]]) })).toBe(cm.edgeCoords);
    expect(run(cm, lc, 1, { memo, backEdgeIds: new Set(['e']) })).toBe(cm.edgeCoords);
    expect(bendCount(run(cm, lc, 1, { memo }).e)).toBe(2);
  });
});
