/**
 * Fence for repairMessageFlowLabels (coordinates.js, `layout.messageFlowLabelRepair`, #88): a
 * message-flow label that overlaps another label, a route, a shape, a node label, a participant
 * header or a lane separator moves beside one of its own segments, after routeMessageFlows. Two parts:
 *  - the pass on hand-built geometry: what moves, where to, and what never moves;
 *  - the pass in the pipeline: realistic-collaboration's mf2/mf5 ("Assessment request" /
 *    "Assessment report") no longer overlap, and every fixture is a fixed point of the pass.
 * And its second phase (`layout.messageFlowLabelForeignClearancePx`): a clear label that a foreign
 * message flow is as near to as its own flow moves to a stretch only its own flow has — on
 * hand-built geometry, and over every fixture with a pinned list of the labels that stay.
 * The renderers' agreement with a moved box is fenced in pipeline.test.js ("geometry contract — the
 * two renderers agree": every edge label in the DI is coordMap's, the SVG draws its lines there).
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { repairMessageFlowLabels, growParticipantGapsForLabels, unclearMessageFlowLabels, routeMessageFlows, placeEdgeLabel, edgeLabelBox, labelHitsRoute, participantHeaders, participantOutlines, messageFlowKey } from './coordinates.js';
import { runPipeline } from './pipeline.js';
import { CFG } from '../shared/utils.js';
import { clipStraight } from '../shared/geometry.js';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tests', 'fixtures');
const FIXTURES = readdirSync(fixturesDir).filter((f) => f.endsWith('.json')).sort();
const load = (name) => JSON.parse(readFileSync(join(fixturesDir, name), 'utf8'));
const P = (x, y) => ({ x, y });
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const gap = CFG.layout.edgeLabelGap;

// Two participants, 100 px apart, and two message flows fanned 14 px apart in the corridor between
// them — the realistic-collaboration mf2/mf5 shape. Both labels sit above their corridor leg at its
// midpoint: two lines high, the lower one reaches over the upper flow's line and into its label.
const fanned = () => {
  const lc = {
    pools: [
      { id: 'A', name: 'A', nodes: [{ id: 'a1', type: 'task', name: 'Send' }, { id: 'a2', type: 'task', name: 'Receive' }], edges: [] },
      { id: 'B', name: 'B', nodes: [{ id: 'b1', type: 'task', name: 'Receive' }, { id: 'b2', type: 'task', name: 'Send' }], edges: [] },
    ],
    messageFlows: [
      { id: 'req', source: 'a1', target: 'b1', name: 'Assessment request' },
      { id: 'rep', source: 'b2', target: 'a2', name: 'Assessment report' },
    ],
  };
  const edgeCoords = {
    req: [P(600, 80), P(600, 143), P(100, 143), P(100, 220)],
    rep: [P(630, 220), P(630, 157), P(130, 157), P(130, 80)],
  };
  const label = (k, text) => placeEdgeLabel(text, edgeCoords[k], { preferred: [edgeCoords[k][1], edgeCoords[k][2]] });
  const cm = {
    coords: { a1: { x: 550, y: 0, w: 100, h: 80 }, a2: { x: 80, y: 0, w: 100, h: 80 },
      b1: { x: 50, y: 220, w: 100, h: 80 }, b2: { x: 580, y: 220, w: 100, h: 80 } },
    poolCoords: { A: { x: 0, y: -20, w: 800, h: 120, laneHeaderWidth: 30 }, B: { x: 0, y: 200, w: 800, h: 120, laneHeaderWidth: 30 } },
    laneCoords: {},
    edgeCoords,
    edgeLabels: { req: label('req', 'Assessment request'), rep: label('rep', 'Assessment report') },
    nodeLabels: {},
  };
  return { lc, cm };
};

describe('repairMessageFlowLabels on hand-built geometry', () => {
  test('the premise: two fanned message-flow labels overlap, and the lower one lies on the upper flow', () => {
    const { cm } = fanned();
    const req = edgeLabelBox(cm.edgeLabels.req), rep = edgeLabelBox(cm.edgeLabels.rep);
    expect(overlap(req, rep)).toBe(true);
    expect(labelHitsRoute(rep, cm.edgeCoords.req)).toBe(true);
  });

  test('the label on the other flow moves below its own leg, the gap clear; the other one stays', () => {
    const { lc, cm } = fanned();
    const out = repairMessageFlowLabels(cm, lc);
    expect(out).not.toBe(cm.edgeLabels);
    expect(out.req).toBe(cm.edgeLabels.req);
    const rep = edgeLabelBox(out.rep);
    expect(out.rep.side).toBe('below');
    expect(rep.y).toBe(157 + gap);                       // beside its own corridor leg, layout.edgeLabelGap below
    expect(out.rep.x).toBe(cm.edgeLabels.rep.x);         // at the same point along it
    expect(overlap(rep, edgeLabelBox(out.req))).toBe(false);
    for (const pts of Object.values(cm.edgeCoords)) expect(labelHitsRoute(rep, pts)).toBe(false);
    expect({ text: out.rep.text, lines: out.rep.lines, w: out.rep.w, h: out.rep.h })
      .toEqual({ text: cm.edgeLabels.rep.text, lines: cm.edgeLabels.rep.lines, w: cm.edgeLabels.rep.w, h: cm.edgeLabels.rep.h });
  });

  test('idempotent: a second run moves nothing and hands back the same object', () => {
    const { lc, cm } = fanned();
    const once = repairMessageFlowLabels(cm, lc);
    expect(repairMessageFlowLabels({ ...cm, edgeLabels: once }, lc)).toBe(once);
  });

  test('deterministic: the same input gives the same boxes', () => {
    const a = fanned(), b = fanned();
    expect(repairMessageFlowLabels(a.cm, a.lc)).toEqual(repairMessageFlowLabels(b.cm, b.lc));
  });

  test('pure: the coordMap it reads is not changed', () => {
    const { lc, cm } = fanned();
    const before = JSON.stringify(cm);
    repairMessageFlowLabels(cm, lc);
    expect(JSON.stringify(cm)).toBe(before);
  });

  test('a node label and a sequence-flow label are obstacles, never moved', () => {
    const { lc, cm } = fanned();
    // A sequence-flow label and a node label where "below" would put the repaired label.
    lc.pools[1].edges = [{ id: 'sf', source: 'b1', target: 'b2', label: 'x' }];
    cm.edgeLabels.sf = { text: 'x', x: 380, y: 175, w: 40, h: 14, side: 'above' };
    cm.nodeLabels = { e1: { x: 330, y: 162, w: 30, h: 14, lines: ['e'] } };
    const out = repairMessageFlowLabels(cm, lc);
    expect(out.sf).toBe(cm.edgeLabels.sf);
    const rep = edgeLabelBox(out.rep);
    expect(overlap(rep, edgeLabelBox(cm.edgeLabels.sf))).toBe(false);
    expect(overlap(rep, cm.nodeLabels.e1)).toBe(false);
    expect(overlap(rep, edgeLabelBox(out.req))).toBe(false);
    for (const pts of Object.values(cm.edgeCoords)) expect(labelHitsRoute(rep, pts)).toBe(false);
  });

  test('participant headers are obstacles: a pool header strip, a lane header, a black box whole', () => {
    const lc = { pools: [{ id: 'A', lanes: [{ id: 'L1' }, { id: 'L2' }], nodes: [] }], collapsedPools: [{ id: 'X' }] };
    const cm = { poolCoords: { A: { x: 0, y: 0, w: 500, h: 200, laneHeaderWidth: 30 }, X: { x: 0, y: 300, w: 600, h: 60 } },
      laneCoords: { L1: { x: 30, y: 0, w: 470, h: 100 }, L2: { x: 30, y: 100, w: 470, h: 100 } } };
    expect(participantHeaders(cm, lc)).toEqual([
      { x: 0, y: 0, w: 30, h: 200 }, { x: 30, y: 0, w: 30, h: 100 }, { x: 30, y: 100, w: 30, h: 100 },
      { x: 0, y: 300, w: 600, h: 60 },
    ]);
  });

  test('a label with no clear candidate stays where it is', () => {
    const { lc, cm } = fanned();
    // Shapes over every spot beside both of rep's legs: nothing is clear, so nothing moves.
    cm.coords.wall = { x: -100, y: 60, w: 900, h: 200 };
    const out = repairMessageFlowLabels(cm, lc);
    expect(out.rep).toBe(cm.edgeLabels.rep);
    expect(out.req).toBe(cm.edgeLabels.req);
  });

  test('without message flows, or without labels, it hands back edgeLabels itself', () => {
    const { lc, cm } = fanned();
    expect(repairMessageFlowLabels(cm, { ...lc, messageFlows: [] })).toBe(cm.edgeLabels);
    const unnamed = { ...lc, messageFlows: lc.messageFlows.map(({ name, ...mf }) => mf) };
    expect(repairMessageFlowLabels({ ...cm, edgeLabels: {} }, unnamed)).toEqual({});
  });
});

describe('participant outlines and the move bound', () => {
  test('participantOutlines: top and bottom edge of every drawn participant box', () => {
    const lc = { pools: [{ id: 'A', lanes: [{ id: 'L1' }], nodes: [] }, { id: 'B', nodes: [] }], collapsedPools: [{ id: 'X' }] };
    const cm = { poolCoords: { A: { x: 0, y: 0, w: 500, h: 100, laneHeaderWidth: 30 }, B: { x: 0, y: 160, w: 500, h: 80 }, X: { x: 0, y: 300, w: 600, h: 60 } },
      laneCoords: { L1: { x: 30, y: 0, w: 470, h: 100 } } };
    expect(participantOutlines(cm, lc)).toEqual([
      { y: 0, x0: 0, x1: 500 }, { y: 100, x0: 0, x1: 500 },
      { y: 160, x0: 0, x1: 500 }, { y: 240, x0: 0, x1: 500 },
      { y: 300, x0: 0, x1: 600 }, { y: 360, x0: 0, x1: 600 }]);
  });

  test('a label across a participant outline moves off it, beside its own leg', () => {
    const lc = { pools: [{ id: 'A', nodes: [{ id: 'a', type: 'task' }] }, { id: 'B', nodes: [{ id: 'b', type: 'task' }] }],
      messageFlows: [{ id: 'm', source: 'a', target: 'b', name: 'Assessment request' }] };
    const route = [P(300, 100), P(300, 150), P(100, 150), P(100, 200)];
    const cm = {
      coords: { a: { x: 250, y: 20, w: 100, h: 80 }, b: { x: 50, y: 200, w: 100, h: 80 } },
      // A's bottom edge at 130 runs through the label above the corridor leg at 150.
      poolCoords: { A: { x: 0, y: 0, w: 500, h: 130 }, B: { x: 0, y: 190, w: 500, h: 110 } },
      laneCoords: {}, nodeLabels: {}, edgeCoords: { m: route },
      edgeLabels: { m: placeEdgeLabel('Assessment request', route, { preferred: [route[1], route[2]] }) },
    };
    expect(unclearMessageFlowLabels(cm, lc)).toEqual(['m']);
    const out = repairMessageFlowLabels(cm, lc);
    const m = edgeLabelBox(out.m);
    expect(out.m.side).toBe('below');
    expect(m.y).toBe(150 + gap);
    for (const L of participantOutlines(cm, lc)) expect(m.y < L.y && L.y < m.y + m.h && m.x < L.x1 && L.x0 < m.x + m.w).toBe(false);
  });

  describe(`clearance: lines and shapes keep layout.messageFlowLabelClearancePx (${CFG.layout.messageFlowLabelClearancePx} px) off a label`, () => {
    const clr = CFG.layout.messageFlowLabelClearancePx;
    // One message flow between two participants 100 px apart; its label above the corridor leg at 150.
    const setup = (otherY) => {
      const lc = { pools: [{ id: 'A', nodes: [{ id: 'a', type: 'task' }] }, { id: 'B', nodes: [{ id: 'b', type: 'task' }] }],
        messageFlows: [{ id: 'm', source: 'a', target: 'b', name: 'Assessment request' }] };
      const route = [P(300, 100), P(300, 150), P(100, 150), P(100, 200)];
      const L = placeEdgeLabel('Assessment request', route, { preferred: [route[1], route[2]] });
      const top = edgeLabelBox(L).y;
      const cm = {
        coords: { a: { x: 250, y: 20, w: 100, h: 80 }, b: { x: 50, y: 200, w: 100, h: 80 } },
        poolCoords: { A: { x: 0, y: 0, w: 500, h: 100 }, B: { x: 0, y: 200, w: 500, h: 100 } },
        laneCoords: {}, nodeLabels: {},
        // A foreign line `otherY` px above the label's top edge, across it.
        edgeCoords: { m: route, other: [P(150, top - otherY), P(260, top - otherY)] },
        edgeLabels: { m: L },
      };
      return { lc, cm };
    };
    test('a foreign line closer than the clearance (but not touching) makes the label move', () => {
      const { lc, cm } = setup(clr / 2);
      expect(unclearMessageFlowLabels(cm, lc)).toEqual(['m']);
      const out = repairMessageFlowLabels(cm, lc);
      expect(out.m).not.toBe(cm.edgeLabels.m);
      expect(unclearMessageFlowLabels({ ...cm, edgeLabels: out }, lc)).toEqual([]);
    });
    test('a foreign line exactly the clearance away is fine; the own leg at layout.edgeLabelGap is too', () => {
      const { lc, cm } = setup(clr);
      expect(unclearMessageFlowLabels(cm, lc)).toEqual([]);
      expect(repairMessageFlowLabels(cm, lc)).toBe(cm.edgeLabels);
    });
    test('a shape closer than the clearance counts as in the way', () => {
      const { lc, cm } = setup(50);
      const b = edgeLabelBox(cm.edgeLabels.m);
      cm.coords.near = { x: b.x + b.w + clr / 2, y: b.y, w: 40, h: b.h };
      expect(unclearMessageFlowLabels(cm, lc)).toEqual(['m']);
      cm.coords.near = { ...cm.coords.near, x: b.x + b.w + clr };
      expect(unclearMessageFlowLabels(cm, lc)).toEqual([]);
    });
  });

  test(`no candidate farther than layout.messageFlowLabelMaxMovePx (${CFG.layout.messageFlowLabelMaxMovePx} px): the label stays`, () => {
    const { lc, cm } = fanned();
    // A wall over everything within reach of rep's label; the far end of its legs is free but out of range.
    const reach = CFG.layout.messageFlowLabelMaxMovePx;
    cm.coords.wall = { x: cm.edgeLabels.rep.x - reach - 60, y: 60, w: 2 * reach + 120, h: 200 };
    const out = repairMessageFlowLabels(cm, lc);
    expect(out.rep).toBe(cm.edgeLabels.rep);
  });
});

// Two participants only 30 px apart and two fanned message flows with two-line labels: neither
// side of either corridor leg has room, and every vertical leg is inside a participant.
const narrow = () => {
  const lc = {
    pools: [
      { id: 'A', name: 'A', nodes: [{ id: 'a1', type: 'task', name: 'Send' }, { id: 'a2', type: 'task', name: 'Receive' }], edges: [] },
      { id: 'B', name: 'B', nodes: [{ id: 'b1', type: 'task', name: 'Receive' }, { id: 'b2', type: 'task', name: 'Send' },
        { id: 'b3', type: 'task', name: 'Next' }], edges: [{ id: 'bf', source: 'b1', target: 'b3' }] },
    ],
    messageFlows: [
      { id: 'req', source: 'a1', target: 'b1', name: 'Assessment request' },
      { id: 'rep', source: 'b2', target: 'a2', name: 'Assessment report' },
    ],
  };
  const cm = {
    coords: { a1: { x: 550, y: 20, w: 100, h: 60 }, a2: { x: 80, y: 20, w: 100, h: 60 },
      b1: { x: 50, y: 150, w: 100, h: 60 }, b2: { x: 580, y: 150, w: 100, h: 60 }, b3: { x: 300, y: 150, w: 100, h: 60 } },
    poolCoords: { A: { x: 0, y: 0, w: 800, h: 100, laneHeaderWidth: 30 }, B: { x: 0, y: 130, w: 800, h: 100, laneHeaderWidth: 30 } },
    laneCoords: {},
    edgeCoords: { bf: [P(150, 180), P(300, 180)] },
    edgeLabels: {},
    nodeLabels: {},
  };
  routeMessageFlows(cm, lc);
  cm.edgeLabels = repairMessageFlowLabels(cm, lc);
  return { lc, cm };
};

describe('growParticipantGapsForLabels', () => {
  test('the premise: in a 30 px gap the repaired labels are still not clear', () => {
    const { lc, cm } = narrow();
    expect(unclearMessageFlowLabels(cm, lc).length).toBeGreaterThan(0);
  });

  test('grows the gap, moves the participant below rigidly, routes and repairs again: every label clear', () => {
    const { lc, cm } = narrow();
    const before = JSON.parse(JSON.stringify(cm));
    const grown = growParticipantGapsForLabels(cm, lc);
    expect(grown.length).toBeGreaterThan(0);
    expect(unclearMessageFlowLabels(cm, lc)).toEqual([]);
    const d = cm.poolCoords.B.y - before.poolCoords.B.y;
    expect(d).toBe(grown.reduce((t, g) => t + g.px, 0));
    expect(d).toBeLessThanOrEqual(CFG.layout.messageFlowLabelMaxGapGrowthPx);
    expect(cm.poolCoords.A).toEqual(before.poolCoords.A);
    for (const id of ['b1', 'b2', 'b3']) expect(cm.coords[id]).toEqual({ ...before.coords[id], y: before.coords[id].y + d });
    for (const id of ['a1', 'a2']) expect(cm.coords[id]).toEqual(before.coords[id]);
    expect(cm.edgeCoords.bf).toEqual(before.edgeCoords.bf.map(p => ({ ...p, y: p.y + d })));
    // Message flows were routed again: they end on the moved participant.
    expect(cm.edgeCoords.req.at(-1).y).toBe(cm.coords.b1.y);
  });

  test('idempotent: on its own result it grows nothing and moves nothing', () => {
    const { lc, cm } = narrow();
    growParticipantGapsForLabels(cm, lc);
    const once = JSON.stringify(cm);
    expect(growParticipantGapsForLabels(cm, lc)).toEqual([]);
    expect(JSON.stringify(cm)).toBe(once);
    expect(repairMessageFlowLabels(cm, lc)).toBe(cm.edgeLabels);
  });

  test('an association across the grown gap is re-derived from both shapes; one inside a moved participant moves whole', () => {
    const { lc, cm } = narrow();
    // An annotation in A on b1 in B (crosses the gap), and one in B on b3 (stays inside B).
    lc.pools[0].nodes.push({ id: 'noteA', type: 'textAnnotation', name: 'n' });
    lc.pools[1].nodes.push({ id: 'noteB', type: 'textAnnotation', name: 'm' });
    lc.associations = [{ id: 'across', source: 'noteA', target: 'b1' }, { id: 'inside', source: 'noteB', target: 'b3' }];
    cm.coords.noteA = { x: 190, y: 20, w: 50, h: 30 };
    cm.coords.noteB = { x: 450, y: 165, w: 60, h: 30 };
    cm.edgeCoords.across = clipStraight(cm.coords.noteA, cm.coords.b1);
    cm.edgeCoords.inside = clipStraight(cm.coords.noteB, cm.coords.b3);
    const before = JSON.parse(JSON.stringify(cm));
    const grown = growParticipantGapsForLabels(cm, lc);
    expect(grown.length).toBeGreaterThan(0);
    const d = cm.poolCoords.B.y - before.poolCoords.B.y;
    expect(d).toBeGreaterThan(0);
    // Across: starts where it started (noteA did not move), ends on the moved b1 — no loose end.
    expect(cm.edgeCoords.across).toEqual(clipStraight(cm.coords.noteA, cm.coords.b1));
    const onOutline = (pt, c) => pt.x >= c.x - 1e-6 && pt.x <= c.x + c.w + 1e-6 && pt.y >= c.y - 1e-6 && pt.y <= c.y + c.h + 1e-6
      && [pt.x - c.x, c.x + c.w - pt.x, pt.y - c.y, c.y + c.h - pt.y].some(v => Math.abs(v) < 1e-6);
    expect(onOutline(cm.edgeCoords.across[0], cm.coords.noteA)).toBe(true);
    expect(onOutline(cm.edgeCoords.across.at(-1), cm.coords.b1)).toBe(true);
    // Shifted whole instead, its end would hang d px off noteA.
    expect(onOutline({ ...before.edgeCoords.across[0], y: before.edgeCoords.across[0].y + d }, cm.coords.noteA)).toBe(false);
    // Inside: shifted once, rigidly, with both its ends.
    expect(cm.edgeCoords.inside).toEqual(before.edgeCoords.inside.map(p => ({ ...p, y: p.y + d })));
  });

  test('a single process has no gap: nothing happens', () => {
    const lc = { id: 'P', nodes: [], edges: [], messageFlows: [] };
    const cm = { coords: {}, poolCoords: {}, laneCoords: {}, edgeCoords: {}, edgeLabels: {}, nodeLabels: {} };
    expect(growParticipantGapsForLabels(cm, lc)).toEqual([]);
  });
});

describe('repairMessageFlowLabels in the pipeline', () => {
  const MODES = { default: {}, off: { visualRefinement: false }, on: { visualRefinement: true, elkWrapping: 'auto' } };
  for (const [mode, opts] of Object.entries(MODES)) {
    test(`realistic-collaboration ${mode}: mf2 "Assessment request" and mf5 "Assessment report" no longer overlap`, async () => {
      const r = await runPipeline(load('realistic-collaboration.json'), opts);
      const { mf2, mf5 } = r.coordMap.edgeLabels;
      expect(overlap(edgeLabelBox(mf2), edgeLabelBox(mf5))).toBe(false);
      expect(labelHitsRoute(edgeLabelBox(mf5), r.coordMap.edgeCoords.mf2)).toBe(false);
      expect(labelHitsRoute(edgeLabelBox(mf2), r.coordMap.edgeCoords.mf5)).toBe(false);
      // Switched off, the overlap #88 reported is back: the pass is what removes it.
      const without = await runPipeline(load('realistic-collaboration.json'), { ...opts, messageFlowLabelRepair: false });
      expect(overlap(edgeLabelBox(without.coordMap.edgeLabels.mf2), edgeLabelBox(without.coordMap.edgeLabels.mf5))).toBe(true);
    }, 30000);
  }

  test('switched off, only message-flow labels differ from the default output', async () => {
    const lc = load('realistic-collaboration.json');
    const on = await runPipeline(lc, {});
    const off = await runPipeline(lc, { messageFlowLabelRepair: false });
    const mf = new Set(lc.messageFlows.map(m => m.id));
    for (const [id, L] of Object.entries(on.coordMap.edgeLabels)) if (!mf.has(id)) expect(off.coordMap.edgeLabels[id]).toEqual(L);
    expect(off.coordMap.edgeCoords).toEqual(on.coordMap.edgeCoords);
    expect(off.coordMap.coords).toEqual(on.coordMap.coords);
  }, 30000);

  // Every top-level fixture is a fixed point: the pipeline's labels are what a second run returns.
  // And no node label sits on a message-flow label afterwards — node-label avoidance runs after the
  // repair and treats every edge label as an obstacle, so it cannot undo it.
  // Both dockings on a participant: the default (layout.alignParticipantPorts on) and the docking at
  // the middle of the band (off). With the middle docking no message-flow label is left unclear
  // (#88). With the default one is, pinned here: the label of example-schadenmeldung mf321 lies
  // beside its flow, and the port of mf324 on the same black-box pool is 28 px away, closer than the
  // label is wide, so mf324 runs through it (hint H18).
  const DOCKINGS = { default: {}, 'centred ports': { alignParticipantPorts: false } };
  const UNCLEAR = { default: { 'example-schadenmeldung.json': ['mf321'] }, 'centred ports': {} };
  for (const [docking, opts] of Object.entries(DOCKINGS)) {
    for (const name of FIXTURES) {
      test(`${name} (${docking}): a fixed point of the pass, every message-flow label clear but the pinned ones, no node label on one`, async () => {
        const lc = load(name);
        const r = await runPipeline(lc, opts);
        if (!r.coordMap) return;      // blocked on purpose (deadlock-process)
        expect(repairMessageFlowLabels(r.coordMap, lc)).toBe(r.coordMap.edgeLabels);
        expect(unclearMessageFlowLabels(r.coordMap, lc)).toEqual(UNCLEAR[docking][name] ?? []);
        for (const mf of lc.messageFlows || []) {
          const L = r.coordMap.edgeLabels[mf.id];
          if (!L) continue;
          const hits = Object.entries(r.coordMap.nodeLabels).filter(([, b]) => overlap(edgeLabelBox(L), b)).map(([id]) => id);
          expect(`${mf.id}: ${hits.join(',')}`).toBe(`${mf.id}: `);
        }
      }, 30000);
    }
  }
});

// ── Second phase: a label must be attributable to its own flow ───────────────────────────────────
// The smallest distance from a label box to a route (axis-parallel segments), measured here on its
// own rather than with the pass's helper, so the fence does not share the code it fences.
const routeDistance = (box, pts) => {
  let d = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [a, b] = [pts[i], pts[i + 1]];
    const dx = Math.max(0, Math.min(a.x, b.x) - (box.x + box.w), box.x - Math.max(a.x, b.x));
    const dy = Math.max(0, Math.min(a.y, b.y) - (box.y + box.h), box.y - Math.max(a.y, b.y));
    d = Math.min(d, Math.hypot(dx, dy));
  }
  return d;
};
/** Distance from the label of message flow `k` to the nearest route of any other message flow. */
const foreignDistance = (cm, lc, k, labels = cm.edgeLabels) => Math.min(Infinity, ...(lc.messageFlows || [])
  .map(messageFlowKey).filter(o => o !== k && cm.edgeCoords[o]?.length >= 2)
  .map(o => routeDistance(edgeLabelBox(labels[k]), cm.edgeCoords[o])));
const foreignClearance = CFG.layout.messageFlowLabelForeignClearancePx;
/** Run `fn` with the second phase's threshold set to `px`, and put the configured value back. */
const withForeignClearance = async (px, fn) => {
  const configured = CFG.layout.messageFlowLabelForeignClearancePx;
  CFG.layout.messageFlowLabelForeignClearancePx = px;
  try { return await fn(); } finally { CFG.layout.messageFlowLabelForeignClearancePx = configured; }
};

const withForeignClearanceSync = (px, fn) => {
  const configured = CFG.layout.messageFlowLabelForeignClearancePx;
  CFG.layout.messageFlowLabelForeignClearancePx = px;
  try { return fn(); } finally { CFG.layout.messageFlowLabelForeignClearancePx = configured; }
};

// "Room booking" asks "Calendar service" for free slots and gets them back at the same task: the
// request leaves and the reply enters at the task's bottom centre, so both run on the vertical
// x = 600 down to the corridor, where their legs are fanned 14 px apart (193 and 207). Both labels
// sit right of the shared vertical, one above the other.
const requestReply = () => {
  const lc = {
    pools: [
      { id: 'booking', name: 'Room booking', nodes: [{ id: 'ask', type: 'task', name: 'Check availability' }], edges: [] },
      { id: 'calendar', name: 'Calendar service', nodes: [{ id: 'look', type: 'task', name: 'Look up calendar' }, { id: 'answer', type: 'task', name: 'Return slots' }], edges: [] },
    ],
    messageFlows: [
      { id: 'query', source: 'ask', target: 'look', name: 'Availability query' },
      { id: 'slots', source: 'answer', target: 'ask', name: 'Free time slots' },
    ],
  };
  const edgeCoords = {
    query: [P(600, 80), P(600, 193), P(100, 193), P(100, 320)],
    slots: [P(350, 320), P(350, 207), P(600, 207), P(600, 80)],
  };
  const shared = [P(600, 80), P(600, 193)];
  const rightOfShared = (k, text, y) => ({ ...placeEdgeLabel(text, edgeCoords[k], { preferred: shared }), y });
  const cm = {
    coords: { ask: { x: 550, y: 0, w: 100, h: 80 }, look: { x: 50, y: 320, w: 100, h: 80 }, answer: { x: 300, y: 320, w: 100, h: 80 } },
    poolCoords: { booking: { x: 0, y: -20, w: 800, h: 120, laneHeaderWidth: 30 }, calendar: { x: 0, y: 300, w: 800, h: 120, laneHeaderWidth: 30 } },
    laneCoords: {},
    edgeCoords,
    edgeLabels: { query: rightOfShared('query', 'Availability query', 125), slots: rightOfShared('slots', 'Free time slots', 160) },
    nodeLabels: {},
  };
  return { lc, cm };
};

// One labelled message flow with its label above the corridor leg at y = 150, and a second line
// `off` px above the label's top edge: a message flow without a name when `foreign` is
// 'messageFlow', a sequence flow of "Room booking" otherwise.
const lineAboveLabel = (foreign, off = 10) => {
  const lc = {
    pools: [
      { id: 'booking', name: 'Room booking', nodes: [{ id: 'ask', type: 'task' }, { id: 'p', type: 'task' }, { id: 'q', type: 'task' }],
        edges: foreign === 'messageFlow' ? [] : [{ id: 'other', source: 'p', target: 'q' }] },
      { id: 'calendar', name: 'Calendar service', nodes: [{ id: 'look', type: 'task' }], edges: [] },
    ],
    messageFlows: [{ id: 'query', source: 'ask', target: 'look', name: 'Availability query' },
      ...(foreign === 'messageFlow' ? [{ id: 'other', source: 'p', target: 'q' }] : [])],
  };
  const route = [P(300, 100), P(300, 150), P(100, 150), P(100, 200)];
  const L = placeEdgeLabel('Availability query', route, { preferred: [route[1], route[2]] });
  const top = edgeLabelBox(L).y;
  const cm = {
    coords: { ask: { x: 250, y: 20, w: 100, h: 80 }, look: { x: 50, y: 200, w: 100, h: 80 } },
    poolCoords: { booking: { x: 0, y: 0, w: 500, h: 100 }, calendar: { x: 0, y: 200, w: 500, h: 100 } },
    laneCoords: {}, nodeLabels: {},
    edgeCoords: { query: route, other: [P(150, top - off), P(260, top - off)] },
    edgeLabels: { query: L },
  };
  return { lc, cm };
};

describe(`repairMessageFlowLabels, second phase: a foreign message flow keeps layout.messageFlowLabelForeignClearancePx (${foreignClearance} px) off a label`, () => {
  test('the threshold is on, and wider than the gap a label keeps from its own line', () => {
    expect(foreignClearance).toBeGreaterThan(gap);
  });

  test('the premise: a request and its reply share a vertical; both labels are clear, and the foreign flow is as near as the own', () => {
    const { lc, cm } = requestReply();
    expect(unclearMessageFlowLabels(cm, lc)).toEqual([]);
    for (const k of ['query', 'slots']) {
      expect(routeDistance(edgeLabelBox(cm.edgeLabels[k]), cm.edgeCoords[k])).toBe(gap);
      expect(foreignDistance(cm, lc, k)).toBe(gap);
    }
  });

  test('each label moves beside the fanned corridor leg only its own flow has', () => {
    const { lc, cm } = requestReply();
    const out = repairMessageFlowLabels(cm, lc);
    expect(out).not.toBe(cm.edgeLabels);
    for (const k of ['query', 'slots']) {
      const box = edgeLabelBox(out[k]);
      expect(foreignDistance(cm, lc, k, out)).toBeGreaterThanOrEqual(foreignClearance);
      expect(routeDistance(box, cm.edgeCoords[k])).toBe(gap);     // still beside its own line
      expect({ text: out[k].text, lines: out[k].lines, w: out[k].w, h: out[k].h })
        .toEqual({ text: cm.edgeLabels[k].text, lines: cm.edgeLabels[k].lines, w: cm.edgeLabels[k].w, h: cm.edgeLabels[k].h });
    }
    const query = edgeLabelBox(out.query), slots = edgeLabelBox(out.slots);
    expect(out.query.side).toBe('above');
    expect(query.y + query.h).toBe(193 - gap);                    // above the request's corridor leg
    expect(out.slots.side).toBe('below');
    expect(slots.y).toBe(207 + gap);                              // below the reply's corridor leg
    expect(overlap(query, slots)).toBe(false);
    expect(unclearMessageFlowLabels({ ...cm, edgeLabels: out }, lc)).toEqual([]);
  });

  test('a one-line label between its own leg and a foreign leg 10 px off moves to the free side', () => {
    const { lc, cm } = lineAboveLabel('messageFlow');
    expect(unclearMessageFlowLabels(cm, lc)).toEqual([]);
    expect(cm.edgeLabels.query.lines).toHaveLength(1);
    expect(foreignDistance(cm, lc, 'query')).toBe(10);
    const out = repairMessageFlowLabels(cm, lc);
    const box = edgeLabelBox(out.query);
    expect(out.query.side).toBe('below');
    expect(box.y).toBe(150 + gap);
    expect(foreignDistance(cm, lc, 'query', out)).toBeGreaterThanOrEqual(foreignClearance);
    expect(Math.hypot(out.query.x - cm.edgeLabels.query.x, out.query.y - cm.edgeLabels.query.y))
      .toBeLessThanOrEqual(CFG.layout.messageFlowLabelMaxMovePx);
    expect(unclearMessageFlowLabels({ ...cm, edgeLabels: out }, lc)).toEqual([]);
  });

  test('a foreign message flow exactly the threshold away is fine', () => {
    const { lc, cm } = lineAboveLabel('messageFlow', foreignClearance);
    expect(repairMessageFlowLabels(cm, lc)).toBe(cm.edgeLabels);
  });

  test('a message flow without a name counts as foreign; a sequence flow at the same distance does not', () => {
    const mf = lineAboveLabel('messageFlow');
    expect(repairMessageFlowLabels(mf.cm, mf.lc).query).not.toBe(mf.cm.edgeLabels.query);
    const sf = lineAboveLabel('sequenceFlow');
    expect(sf.cm.edgeCoords).toEqual(mf.cm.edgeCoords);
    expect(repairMessageFlowLabels(sf.cm, sf.lc)).toBe(sf.cm.edgeLabels);
  });

  test('no attributable spot — the own route lies wholly on a foreign one: nothing moves', () => {
    // Request and reply between the same two tasks, straight down one line.
    const lc = {
      pools: [{ id: 'booking', name: 'Room booking', nodes: [{ id: 'ask', type: 'task' }], edges: [] },
        { id: 'calendar', name: 'Calendar service', nodes: [{ id: 'look', type: 'task' }], edges: [] }],
      messageFlows: [{ id: 'query', source: 'ask', target: 'look', name: 'Availability query' },
        { id: 'slots', source: 'look', target: 'ask', name: 'Free time slots' }],
    };
    const edgeCoords = { query: [P(300, 100), P(300, 300)], slots: [P(300, 300), P(300, 100)] };
    const right = placeEdgeLabel('Availability query', edgeCoords.query);
    const left = placeEdgeLabel('Free time slots', edgeCoords.slots);
    const cm = {
      coords: { ask: { x: 250, y: 20, w: 100, h: 80 }, look: { x: 250, y: 300, w: 100, h: 80 } },
      poolCoords: { booking: { x: 0, y: 0, w: 600, h: 110 }, calendar: { x: 0, y: 290, w: 600, h: 110 } },
      laneCoords: {}, nodeLabels: {}, edgeCoords,
      edgeLabels: { query: right, slots: { ...left, x: 300 - gap - left.w / 2, side: 'left' } },
    };
    expect(right.side).toBe('right');
    expect(unclearMessageFlowLabels(cm, lc)).toEqual([]);
    expect(foreignDistance(cm, lc, 'query')).toBe(gap);
    expect(foreignDistance(cm, lc, 'slots')).toBe(gap);
    expect(repairMessageFlowLabels(cm, lc)).toBe(cm.edgeLabels);
  });

  test('the two phases take turns: a label that moves for attribution frees the spot an unclear one was waiting for', () => {
    // "Free time slots" sits below its leg (y = 128), 4 px above the short leg of "Availability
    // query" (y = 150) — clear, but the other flow is as near as its own. The query's label lies
    // on a shape below its leg; every spot above the leg is under the other label.
    const lc = {
      pools: [{ id: 'booking', name: 'Room booking', nodes: [{ id: 'ask', type: 'task' }], edges: [] },
        { id: 'calendar', name: 'Calendar service', nodes: [{ id: 'look', type: 'task' }], edges: [] }],
      messageFlows: [{ id: 'query', source: 'ask', target: 'look', name: 'Availability query' },
        { id: 'slots', source: 'look', target: 'ask', name: 'Free time slots' }],
    };
    const edgeCoords = { query: [P(100, 150), P(140, 150)], slots: [P(60, 128), P(400, 128)] };
    const query = placeEdgeLabel('Availability query', edgeCoords.query);
    const slots = placeEdgeLabel('Free time slots', edgeCoords.slots);
    const cm = {
      coords: { wall: { x: 0, y: 152, w: 300, h: 100 } },
      poolCoords: { booking: { x: 0, y: 0, w: 600, h: 60 }, calendar: { x: 0, y: 300, w: 600, h: 60 } },
      laneCoords: {}, nodeLabels: {}, edgeCoords,
      edgeLabels: { query: { ...query, x: 120, y: 150 + gap + query.h / 2, side: 'below' },
        slots: { ...slots, x: 120, y: 128 + gap + slots.h / 2, side: 'below' } },
    };
    expect(unclearMessageFlowLabels(cm, lc)).toEqual(['query']);
    // Without the second phase the query's label has nowhere to go.
    expect(withForeignClearanceSync(0, () => repairMessageFlowLabels(cm, lc))).toBe(cm.edgeLabels);
    const out = repairMessageFlowLabels(cm, lc);
    expect(out.slots.side).toBe('above');
    expect(foreignDistance(cm, lc, 'slots', out)).toBeGreaterThanOrEqual(foreignClearance);
    expect(out.query.side).toBe('above');
    expect(unclearMessageFlowLabels({ ...cm, edgeLabels: out }, lc)).toEqual([]);
    expect(repairMessageFlowLabels({ ...cm, edgeLabels: out }, lc)).toBe(out);
  });

  test('threshold 0 switches the phase off: the input comes back', async () => {
    const { lc, cm } = requestReply();
    expect(await withForeignClearance(0, () => repairMessageFlowLabels(cm, lc))).toBe(cm.edgeLabels);
    const line = lineAboveLabel('messageFlow');
    expect(await withForeignClearance(0, () => repairMessageFlowLabels(line.cm, line.lc))).toBe(line.cm.edgeLabels);
  });

  test('idempotent, deterministic and pure', () => {
    const { lc, cm } = requestReply();
    const before = JSON.stringify(cm);
    const once = repairMessageFlowLabels(cm, lc);
    expect(JSON.stringify(cm)).toBe(before);
    expect(repairMessageFlowLabels({ ...cm, edgeLabels: once }, lc)).toBe(once);
    const again = requestReply();
    expect(repairMessageFlowLabels(again.cm, again.lc)).toEqual(once);
  });
});

describe('repairMessageFlowLabels in the pipeline, second phase', () => {
  // The first two cases need the docking at the middle of a participant's band (layout.
  // alignParticipantPorts off), where a request and its reply share a route; the last two run with
  // the default docking, level with the other end.
  const CENTRED = { alignParticipantPorts: false };
  const cases = [
    ['realistic-collaboration.json', CENTRED, ['mf3', 'mf4']],
    ['bpmn-generator-pipeline.json', CENTRED, ['mf7']],
    ['messageflow-to-subprocess.json', {}, ['mf_container']],
    ['bpmn-generator-pipeline.json', {}, ['mf3', 'mf4']],
  ];
  for (const [name, opts, ids] of cases) {
    test(`${name}${opts === CENTRED ? ' with centred ports' : ''}: ${ids.join(', ')} keep every other message flow ${foreignClearance} px off`, async () => {
      const lc = load(name);
      const r = await runPipeline(lc, opts);
      for (const id of ids) expect(foreignDistance(r.coordMap, lc, id)).toBeGreaterThanOrEqual(foreignClearance);
      // With the phase off the other flow is as near as the own one: the phase is what moves them.
      const off = await withForeignClearance(0, () => runPipeline(lc, opts));
      expect(ids.filter(id => foreignDistance(off.coordMap, lc, id) < foreignClearance)).toEqual(ids);
    }, 30000);
  }

  // The labels the phase cannot help, pinned: a foreign message flow is still nearer than the
  // threshold. With the default docking (aligned ports) example-schadenmeldung mf321 lies between
  // verticals closer together than it is wide (#113); with centred ports mf324 has no spot beside
  // its own flow that far from the next one.
  const LEFT = {
    default: { 'example-schadenmeldung.json': ['mf321'] },
    centred: { 'example-schadenmeldung.json': ['mf324'] },
  };
  const MODES = { default: {}, centred: { alignParticipantPorts: false } };
  for (const [mode, opts] of Object.entries(MODES)) {
    for (const name of FIXTURES) {
      test(`${name} ${mode}: labels with a foreign message flow nearer than ${foreignClearance} px are the pinned ones; the phase moves labels of message flows only`, async () => {
        const lc = load(name);
        const r = await runPipeline(lc, opts);
        if (!r.coordMap) return;      // blocked on purpose (deadlock-process)
        const mfIds = (lc.messageFlows || []).map(messageFlowKey);
        const near = mfIds.filter(id => r.coordMap.edgeLabels[id] && foreignDistance(r.coordMap, lc, id) < foreignClearance);
        expect(near).toEqual(LEFT[mode][name] ?? []);
        expect(repairMessageFlowLabels(r.coordMap, lc)).toBe(r.coordMap.edgeLabels);
        // Phase off: every route, shape, participant, lane and every other label is the same, and
        // the phase leaves no label unclear that was clear without it.
        const off = await withForeignClearance(0, () => runPipeline(lc, opts));
        expect(unclearMessageFlowLabels(r.coordMap, lc)).toEqual(unclearMessageFlowLabels(off.coordMap, lc));
        expect(off.coordMap.edgeCoords).toEqual(r.coordMap.edgeCoords);
        expect(off.coordMap.coords).toEqual(r.coordMap.coords);
        expect(off.coordMap.poolCoords).toEqual(r.coordMap.poolCoords);
        expect(off.coordMap.laneCoords).toEqual(r.coordMap.laneCoords);
        expect(off.coordMap.nodeLabels).toEqual(r.coordMap.nodeLabels);
        const mf = new Set(mfIds);
        for (const [id, L] of Object.entries(r.coordMap.edgeLabels)) if (!mf.has(id)) expect(off.coordMap.edgeLabels[id]).toEqual(L);
      }, 30000);
    }
  }
});
