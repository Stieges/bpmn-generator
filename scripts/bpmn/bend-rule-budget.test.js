/**
 * bend-rule-budget.test.js — layout.bendRuleLimits.sideBendBudget: a forward flow may take up to that
 * many bends more than it had before the bend rule, to leave its source to the right and enter its
 * target from the left. Back edges (backEdgeIdsOf) never do; with 0 the rule is what it was.
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runPipeline } from './pipeline.js';
import { applyBendRule, bendCount, bendMetrics, bendRuleLimits, entrySide, exitSide, sequenceFlowsOf } from './bend-rule.js';
import { backEdgeIdsOf, normalizeEdgeIds } from './topology.js';
import { loadNamedView } from '../shared/view.js';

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

  // y lies across every route that leaves right and enters left, and far from every route with one bend:
  // only the wider search of the budget looked there, so only its footprint can tell that y has gone.
  test('a flow that moves away from the wider search only makes the memo search again', () => {
    const { lc, cm } = make();
    for (const id of ['c', 'd']) lc.nodes.push({ id, type: 'task' });
    lc.edges.push({ id: 'y', source: 'c', target: 'd' });
    Object.assign(cm.coords, { c: { x: 120, y: 120, w: 30, h: 40 }, d: { x: 250, y: 120, w: 30, h: 40 } });
    cm.edgeCoords.y = [P(150, 140), P(250, 140)];
    const memo = {}, opts = { baseBends: new Map([['e', 1], ['y', 0]]) };
    expect(run(cm, lc, 1, { ...opts, memo })).toBe(cm.edgeCoords);
    const gone = { ...cm, edgeCoords: { ...cm.edgeCoords, y: [P(700, 700), P(900, 700)] } };
    const again = run(gone, lc, 1, { ...opts, memo });
    expect(again).toEqual(run(gone, lc, 1, opts));
    expect(bendCount(again.e)).toBe(2);
  });

  test('a memo filled under other base bends or back edges is not reused', () => {
    const { lc, cm } = make(), memo = {};
    expect(run(cm, lc, 1, { memo, baseBends: new Map([['e', 0]]) })).toBe(cm.edgeCoords);
    expect(run(cm, lc, 1, { memo, backEdgeIds: new Set(['e']) })).toBe(cm.edgeCoords);
    expect(bendCount(run(cm, lc, 1, { memo }).e)).toBe(2);
  });
});

describe('bendMetrics under a budget', () => {
  const { lc, cm } = { lc: { id: 'P', nodes: [{ id: 's', type: 'task' }, { id: 't', type: 'task' }], edges: [{ id: 'e', source: 's', target: 't' }] },
    cm: { coords: { s: { x: 0, y: 0, w: 100, h: 80 }, t: { x: 300, y: 200, w: 100, h: 80 } },
      edgeCoords: { e: [P(100, 40), P(200, 40), P(200, 240), P(300, 240)] } } };
  const avoidable = (opts, route = cm.edgeCoords.e) => bendMetrics({ ...cm, edgeCoords: { e: route } }, lc, opts).avoidableBends;

  test('a bend spent on the side is not avoidable, one beyond the budget is', () => {
    expect(avoidable({})).toBe(1);
    expect(avoidable({ limits: { sideBendBudget: 1 } })).toBe(0);
    const stairs = [P(100, 40), P(150, 40), P(150, 100), P(200, 100), P(200, 240), P(300, 240)]; // four bends
    expect(avoidable({ limits: { sideBendBudget: 1 } }, stairs)).toBe(2);
  });

  test('on a back edge, and where the route with fewer bends keeps the sides, every bend counts as before', () => {
    expect(avoidable({ limits: { sideBendBudget: 1 }, backEdgeIds: new Set(['e']) })).toBe(1);
    // bottom → left again, but with a detour of two bends: the route with one bend has the same sides
    const detour = [P(50, 80), P(50, 150), P(200, 150), P(200, 240), P(300, 240)];
    expect(avoidable({ limits: { sideBendBudget: 1 } }, detour)).toBe(avoidable({}, detour));
  });
});

describe('sideBendBudget through the pipeline', () => {
  const view = (layout) => ({ view: 's', version: '1.0', layout });

  // RF5
  test.each(['wrapping-back-edge.json', 'wide-pipeline.json'])('with elkWrapping auto on %s: back edges, second run, no new ERROR', async (n) => {
    const v = view({ sideBendBudget: 1, elkWrapping: 'auto' }), v0 = view({ elkWrapping: 'auto' });
    const lc = fx(n), a = await runPipeline(fx(n), { view: v }), b = await runPipeline(fx(n), { view: v }), z = await runPipeline(fx(n), { view: v0 });
    for (const id of backEdgeIdsOf(lc)) expect(bendCount(a.coordMap.edgeCoords[id])).toBeLessThanOrEqual(bendCount(z.coordMap.edgeCoords[id]));
    expect(b.bpmnXml).toBe(a.bpmnXml);
    const err = (r) => r.diagnostics.issues.filter((i) => i.severity === 'ERROR').map((i) => i.code).sort();
    expect(err(a).filter((c) => !err(z).includes(c))).toEqual([]);
  }, 60000);

  test('fernleihe-schleife: the flow that closes the loop keeps its one bend, with any budget', async () => {
    const n = 'fernleihe-schleife.json', f11 = async (opts) => (await runPipeline(fx(n), opts)).coordMap.edgeCoords.f11;
    expect([...backEdgeIdsOf(fx(n))]).toEqual(['f11']);
    const plain = await f11({});
    expect(bendCount(plain)).toBe(1);
    for (const sideBendBudget of [1, 4]) expect(await f11({ sideBendBudget })).toEqual(plain);
  }, 60000);

  test('0 gives the output without the option; the library refuses what the view schema refuses', async () => {
    const plain = await runPipeline(fx('example-urlaubsantrag.json'));
    const zero = await runPipeline(fx('example-urlaubsantrag.json'), { sideBendBudget: 0 });
    expect([zero.bpmnXml, zero.svg]).toEqual([plain.bpmnXml, plain.svg]);
    for (const sideBendBudget of ['1', 1.5, -1, 5, null]) {
      await expect(runPipeline(fx('simple-approval.json'), { sideBendBudget })).rejects.toThrow(/sideBendBudget must be an integer from 0 to 4/);
    }
    // The message names the value as given: JSON has no word for these two.
    await expect(runPipeline(fx('simple-approval.json'), { sideBendBudget: NaN })).rejects.toThrow('(got NaN)');
    await expect(runPipeline(fx('simple-approval.json'), { sideBendBudget: Infinity })).rejects.toThrow('(got Infinity)');
    await expect(runPipeline(fx('simple-approval.json'), { sideBendBudget: '1' })).rejects.toThrow('(got "1")');
  }, 60000);

  // c_f7 of this fixture lies in an expanded subprocess and enters its task from the top without a budget.
  // Drawn collapsed, the same content is a sub-plane, laid out with the options of the main diagram.
  test('the budget reaches an expanded subprocess and a sub-plane', async () => {
    const lc = (isExpanded) => {
      const model = fx('subprocess-child-fidelity.json');
      const walk = (nodes) => { for (const n of nodes ?? []) { if (n.nodes?.length) n.isExpanded = isExpanded; walk(n.nodes); } };
      for (const p of model.pools ?? [model]) walk(p.nodes);
      return model;
    };
    const drawn = (xml) => {
      const [, body] = xml.match(/<bpmndi:BPMNEdge [^>]*bpmnElement="c_f7"[^>]*>([\s\S]*?)<\/bpmndi:BPMNEdge>/);
      return [...body.matchAll(/<di:waypoint x="([^"]+)" y="([^"]+)"/g)].map(([, x, y]) => P(+x, +y));
    };
    for (const isExpanded of [true, false]) {
      const [r0, r1] = [0, 1].map((sideBendBudget) => runPipeline(lc(isExpanded), { collapsedSubPlanes: true, sideBendBudget }));
      const before = drawn((await r0).bpmnXml), after = drawn((await r1).bpmnXml);
      expect(entrySide(before)).not.toBe('left');
      expect([entrySide(after), exitSide(after), bendCount(after)]).toEqual(['left', exitSide(before), bendCount(before) + 1]);
    }
  }, 60000);
});

describe('the view seitenregel', () => {
  const routes = async (n, view) => (await runPipeline(fx(n), view ? { view: loadNamedView(view) } : {})).coordMap.edgeCoords;

  test('urlaubsantrag f202 is a 3-bend staircase entering left; bestellung-versand f115 enters left', async () => {
    const { f202 } = await routes('example-urlaubsantrag.json', 'seitenregel');
    expect([bendCount(f202), entrySide(f202)]).toEqual([3, 'left']);
    expect(entrySide((await routes('example-bestellung-versand.json', 'seitenregel')).f115)).toBe('left');
  }, 60000);

  // A flow of a boundary event may change its entry, never its start: that is the event's place on the host.
  test('raumbuchung-randereignis: f3 enters left with and without the view, and leaves the event below', async () => {
    const n = 'sichten/raumbuchung-randereignis.json';
    const plain = await routes(n), on = await routes(n, 'seitenregel');
    expect([exitSide(on.f3), entrySide(on.f3), bendCount(on.f3)]).toEqual(['bottom', 'left', 1]);
    expect(on).toEqual(plain);
  }, 60000);
});
