import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { runPipeline } from '../bpmn/pipeline.js';
import { loadNamedView } from '../shared/view.js';
import { normalizeEdgeIds } from '../bpmn/topology.js';
import { sideMetrics, sideRest } from './flow-metrics.mjs';
import { measureView, V4_FIXTURES } from './view-metrics.mjs';

const sha = (x) => createHash('sha256').update(x).digest('hex');

describe('sideMetrics and sideRest', () => {
  const P = (x, y) => ({ x, y });
  const node = (id, type, extra) => ({ id, type, ...extra });
  const lc = { id: 'P', nodes: [node('s', 'startEvent'), node('a', 'task'), node('g', 'exclusiveGateway'), node('b', 'task'), node('x', 'boundaryEvent', { attachedTo: 'a' })],
    edges: [{ id: 'f1', source: 's', target: 'a' }, { source: 'a', target: 'g' }, { id: 'f3', source: 'g', target: 'b' },
      { id: 'back', source: 'b', target: 'a' }, { id: 'f5', source: 'x', target: 'b' }] };
  const idless = normalizeEdgeIds(lc).edges[1].id;
  const box = (x, y) => ({ x, y, w: 100, h: 80 });
  const cm = { coords: { s: box(0, 0), a: box(200, 0), g: box(400, 0), b: box(600, 200), x: box(240, 60) },
    edgeCoords: {
      f1: [P(100, 40), P(200, 40)],                                             // right, left
      [idless]: [P(250, 0), P(250, -40), P(450, -40), P(450, 0)],               // out of the top, into a gateway
      f3: [P(450, 80), P(450, 150), P(650, 150), P(650, 200)],                  // out of a gateway, in from the top
      back: [P(650, 280), P(650, 400), P(150, 400), P(150, 100), P(220, 100), P(220, 80)], // four bends
      f5: [P(290, 140), P(290, 240), P(600, 240)] } };                          // out of a boundary event, left
  test('count forward flows by structure; a gateway and the start at a boundary event have no side', () => {
    expect(sideMetrics(cm, lc)).toEqual({ fwdSrcN: 2, fwdSrcRight: 1, fwdTgtN: 3, fwdTgtLeft: 2, backN: 1, back4: 1 });
    expect(sideRest(cm, lc)).toEqual([{ edge: idless, side: 'out' }, { edge: 'f3', side: 'in' }]);
  });
  test('a back edge with three bends is no turn of four', () => {
    const edgeCoords = { ...cm.edgeCoords, back: [P(650, 280), P(650, 400), P(180, 400), P(180, 40), P(200, 40)] };
    expect(sideMetrics({ ...cm, edgeCoords }, lc)).toMatchObject({ backN: 1, back4: 0 });
  });
});

describe('view-metrics on the v4.0.0 fixture list', () => {
  test('the list is the 27 fixtures of v4.0.0 that lay out', () => {
    expect(V4_FIXTURES).toHaveLength(27);
    expect(V4_FIXTURES).not.toContain('deadlock-process.json');
  });
  test('without a view the totals are the pinned figures of v4.0.0', async () => {
    const { total } = await measureView();
    // toMatchObject: columns added later are pinned by their own assertions.
    expect(total).toMatchObject({ crossings: 5, bends: 149, len: 69697, areaK: 23250, labelHits: 0, di05: 4, overlapLen: 326, n: 27 });
    expect(total.fwdLeft).toBe(1); // example-schadenmeldung f306
    // The prototype of the side bend budget counted 229 of 245 and 260 of 277: "forward" by position, and
    // without the six flows that have no id. By structure and with those six it is four more of each.
    expect(total).toMatchObject({ fwdSrcRight: 231, fwdSrcN: 249, fwdTgtLeft: 263, fwdTgtN: 281, back4: 1 });
  }, 120000);
  test('under explicit-joins the derived flows are measured; only the pinned fixture without edge ids is not', async () => {
    const { perFixture, total } = await measureView({ view: 'explicit-joins' });
    const unmeasured = Object.entries(perFixture).filter(([, row]) => row.unmeasured > 0).map(([name, row]) => [name, row.unmeasured]);
    // the six flows the author of this fixture gave no id
    expect(unmeasured).toEqual([['nested-lanes-role-system.json', 6]]);
    expect(total.unmeasured).toBe(6);
  }, 120000);
  test('a view that hides steps is measured on the reduced model', async () => {
    const fixtures = ['../fixtures-v2/automatic-steps.json'];
    const reduced = await measureView({ view: 'ueberblick', fixtures });
    const full = await measureView({ view: 'rollen', fixtures });
    expect(reduced.total.unmeasured).toBe(0);
    expect(reduced.total.len).toBeGreaterThan(0);
    expect(reduced.total.len).not.toBe(full.total.len);
  }, 60000);
  test('a fixture named twice is measured once', async () => {
    const one = await measureView({ fixtures: ['simple-approval.json'] });
    expect((await measureView({ fixtures: ['simple-approval.json', 'simple-approval.json'] })).total).toEqual(one.total);
  }, 60000);
  test('fernleihe outside the list: one leftward flow without a view', async () => {
    const r = await measureView({ fixtures: ['fernleihe-schleife.json'] });
    expect(r.perFixture['fernleihe-schleife.json'].fwdLeft).toBe(1);
  }, 60000);
  test('schleifen-vorwaerts: no leftward forward flow; of the pinned list only example-schadenmeldung changes', async () => {
    const view = loadNamedView('schleifen-vorwaerts');
    const off = await measureView(), on = await measureView({ view: 'schleifen-vorwaerts' });
    expect(on.total.fwdLeft).toBe(0);
    const changed = V4_FIXTURES.filter((f) => JSON.stringify(on.perFixture[f]) !== JSON.stringify(off.perFixture[f]));
    expect(changed).toEqual(['example-schadenmeldung.json']);
    // the other 26 are byte-equal to the output without a view, not only equal in their figures
    for (const f of V4_FIXTURES.filter((x) => x !== 'example-schadenmeldung.json')) {
      const lc = () => JSON.parse(readFileSync(new URL(`../../tests/fixtures/${f}`, import.meta.url), 'utf8'));
      const a = await runPipeline(lc()), b = await runPipeline(lc(), { view });
      expect([f, sha(b.bpmnXml), sha(b.svg)]).toEqual([f, sha(a.bpmnXml), sha(a.svg)]);
    }
    const [before, after] = [off, on].map((r) => r.perFixture['example-schadenmeldung.json']);
    expect(before).toMatchObject({ crossings: 0, bends: 13, len: 6477 });
    expect(after).toMatchObject({ crossings: 1, bends: 9, len: 5707 });
    expect(after.areaK / before.areaK).toBeCloseTo(1.008, 2);
    const fl = await measureView({ view: 'schleifen-vorwaerts', fixtures: ['fernleihe-schleife.json'] });
    expect(fl.perFixture['fernleihe-schleife.json'].fwdLeft).toBe(0);
  }, 480000);
  // An inventory of what the view costs, not a threshold (spec 5.4).
  const LINT_SAUBER_TOTAL = { crossings: 5, bends: 146, len: 71602, areaK: 24437, labelHits: 0, di05: 4, overlapLen: 331, fwdLeft: 1, unmeasured: 6, n: 27,
    fwdSrcRight: 232, fwdSrcN: 247, fwdTgtLeft: 261, fwdTgtN: 272, back4: 0 };
  test('lint-sauber: costs against no view over the v4.0.0 list are recorded', async () => {
    const r = await measureView({ view: 'lint-sauber' });
    expect(r.total).toEqual(LINT_SAUBER_TOTAL);
  }, 240000);
  // seitenregel (spec 5.7). The diagrams of the list it changes, and the forward ends that still do not
  // leave right or enter left: the better routes are longer than allowed, cross more flows, or need a
  // side another flow or a message flow uses.
  const SEITENREGEL_CHANGED = ['bpmn-generator-pipeline.json', 'example-bestellung-versand.json', 'example-kreditantrag.json',
    'example-onboarding.json', 'example-rechnungspruefung.json', 'example-schadenmeldung.json', 'example-urlaubsantrag.json',
    'long-lane-names.json', 'multi-pool-collaboration.json', 'nested-lanes-role-system.json', 'realistic-collaboration.json',
    'simple-approval.json', 'sparse-lanes.json', 'subprocess-child-fidelity.json'];
  const SEITENREGEL_REST = ['boundary-event-shapes.json f8 in', 'bpmn-generator-pipeline.json fo9 in', 'example-kreditantrag.json f8 in',
    'example-rechnungspruefung.json f410 in', 'example-rechnungspruefung.json f412 in', 'example-schadenmeldung.json f306 out',
    'example-urlaubsantrag.json f202 out', 'example-urlaubsantrag.json f207 in', 'example-urlaubsantrag.json f210 in',
    'nested-lanes-role-system.json flow_freigeben_end in'];
  test('seitenregel: sides, bends, overlap and the changed diagrams over the v4.0.0 list', async () => {
    const off = await measureView(), on = await measureView({ view: 'seitenregel' });
    expect(on.total.fwdSrcRight / on.total.fwdSrcN).toBeGreaterThanOrEqual(0.99);
    expect(on.total.fwdTgtLeft / on.total.fwdTgtN).toBeGreaterThanOrEqual(0.97);
    expect(on.total.bends).toBeLessThanOrEqual(174); // 149 + 17 %
    expect([on.total.crossings, on.total.di05, on.total.labelHits]).toEqual([5, 4, 0]);
    expect(on.total.back4).toBe(off.total.back4);
    expect([off.total.overlapLen, on.total.overlapLen]).toEqual([326, 123]);
    const changed = V4_FIXTURES.filter((f) => JSON.stringify(on.perFixture[f]) !== JSON.stringify(off.perFixture[f]));
    expect(changed).toEqual(SEITENREGEL_CHANGED);
    expect(SEITENREGEL_CHANGED).toHaveLength(14);
  }, 480000);
  test('seitenregel: the forward ends left over', async () => {
    const view = loadNamedView('seitenregel'), rest = [];
    for (const f of V4_FIXTURES) {
      const lc = () => JSON.parse(readFileSync(new URL(`../../tests/fixtures/${f}`, import.meta.url), 'utf8'));
      const r = await runPipeline(lc(), { view });
      rest.push(...sideRest(r.coordMap, lc()).map((x) => `${f} ${x.edge} ${x.side}`));
    }
    expect(rest).toEqual(SEITENREGEL_REST);
  }, 240000);
  // The spec counted 7: entries only (so without f202 out), "forward" by position (so without f306, which
  // runs leftward) and without flows that have no id (nested-lanes-role-system).
  test('seitenregel: 10 forward ends are left over, 7 by the narrower count of spec 5.7', () => {
    expect(SEITENREGEL_REST).toHaveLength(10);
    expect(SEITENREGEL_REST.filter((x) => x.endsWith(' in') && !x.startsWith('nested-lanes'))).toHaveLength(7);
  });
  const spaced = { view: 'probe', version: '1.0', layout: { layerSpacing: 110 } };
  test('layerSpacing 110 on a neutral library model: a crossing at 80 px is gone', async () => {
    const fixtures = ['sichten/bibliothek-uebergaben.json'];
    const off = await measureView({ fixtures });
    const on = await measureView({ fixtures, view: spaced });
    expect(off.total.crossings).toBeGreaterThanOrEqual(1);
    expect(on.total.crossings).toBe(0);
  }, 60000);
  test('layerSpacing 110 over the v4.0.0 list', async () => {
    const off = await measureView();
    const r = await measureView({ view: spaced });
    expect(r.total.crossings).toBe(3);
    expect(r.total.bends).toBe(147);
    expect(r.perFixture['example-kreditantrag.json'].crossings).toBe(0);
    expect(r.perFixture['example-rechnungspruefung.json'].crossings).toBe(0);
    expect(r.total.len / off.total.len).toBeCloseTo(1.183, 2);
    expect(r.total.areaK / off.total.areaK).toBeCloseTo(1.187, 2);
    // the price the docs name: the rerouted flow of this fixture lies on a message flow
    expect(off.perFixture['example-kreditantrag.json'].overlapLen).toBe(0);
    expect(r.perFixture['example-kreditantrag.json'].overlapLen).toBe(343);
    expect([off.total.overlapLen, r.total.overlapLen]).toEqual([326, 466]);
  }, 240000);
});
