/**
 * Fence for placeNodeLabelsAvoidingFlows (coordinates.js, `layout.nodeLabelsAvoidFlows`): an event's
 * or a gateway's label leaves the bottom when a flow leaves or enters the node there. Two parts:
 *  - the pass on hand-built geometry: when it moves a label, where to, and when it must not;
 *  - the pass in the pipeline: off changes nothing, on (alone and with the bend rule) moves labels
 *    only onto free candidates.
 * The renderers' agreement with a moved box is fenced in pipeline.test.js ("the two renderers agree
 * on node labels"), with the switch both off and on.
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { placeNodeLabels, placeNodeLabelsAvoidingFlows, nodeLabelCandidates, edgeLabelBox, labelHitsRoute } from './coordinates.js';
import { runPipeline } from './pipeline.js';
import { CFG } from '../shared/utils.js';
import { generateSvg } from './svg.js';
import { loadNamedView } from '../shared/view.js';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tests', 'fixtures');
const FIXTURES = readdirSync(fixturesDir).filter((f) => f.endsWith('.json')).sort();
const load = (name) => JSON.parse(readFileSync(join(fixturesDir, name), 'utf8'));
const P = (x, y) => ({ x, y });

/** A coordMap with default label boxes, like the pipeline hands it over. */
const withLabels = (cm, lc) => ({ edgeLabels: {}, laneCoords: {}, poolCoords: {}, ...cm, nodeLabels: placeNodeLabels(cm.coords, lc) });
const sideOf = (lc, cm, id, box) => {
  const node = (lc.pools || [lc]).flatMap(p => p.nodes).flatMap(n => [n, ...(n.nodes || [])]).find(n => n.id === id);
  return nodeLabelCandidates(node, cm.coords[id]).find(k => JSON.stringify(k.box) === JSON.stringify(box))?.side;
};

// The sf3 shape (multi-pool-collaboration): a gateway whose "Yes" flow leaves straight down and
// whose "No" flow leaves to the right. The default label sits right where "Yes" runs.
const sf3 = () => {
  const lc = { id: 'P', nodes: [{ id: 'g', type: 'exclusiveGateway', name: 'Valid?' },
    { id: 't', type: 'task', name: 'Ship' }, { id: 'u', type: 'task', name: 'Reject' }],
  edges: [{ id: 'yes', source: 'g', target: 't' }, { id: 'no', source: 'g', target: 'u' }] };
  const cm = withLabels({
    coords: { g: { x: 0, y: 100, w: 50, h: 50 }, t: { x: 100, y: 250, w: 100, h: 80 }, u: { x: 200, y: 85, w: 100, h: 80 } },
    edgeCoords: { yes: [P(25, 150), P(25, 290), P(100, 290)], no: [P(50, 125), P(200, 125)] },
  }, lc);
  return { lc, cm };
};

describe('nodeLabelCandidates', () => {
  test('below (the default box), above, right-below, left-below — same size and lines', () => {
    const node = { id: 'g', type: 'exclusiveGateway', name: 'Valid?' };
    const c = { x: 0, y: 100, w: 50, h: 50 };
    const [below, above, right, left] = nodeLabelCandidates(node, c);
    expect(below).toEqual({ side: 'below', box: placeNodeLabels({ g: c }, { nodes: [node] }).g });
    const d = CFG.layout.labelDistance;
    const { w, h } = below.box;
    expect(above.box.y + h).toBe(c.y - d);
    expect(above.box.x).toBe(below.box.x);
    expect(right.box).toMatchObject({ x: 25 + d, y: below.box.y, w, h });
    expect(left.box).toMatchObject({ x: 25 - d - w, y: below.box.y, w, h });
    expect(new Set([below, above, right, left].map(k => k.box.lines))).toEqual(new Set([below.box.lines]));
  });
  test('a boundary event on the bottom edge has two more, beside it right under the host', () => {
    const node = { id: 'b', type: 'boundaryEvent', attachedTo: 'h', name: 'Late' };
    const host = { x: 0, y: 0, w: 100, h: 80 };
    const c = { x: 32, y: 62, w: 36, h: 36 };
    const all = nodeLabelCandidates(node, c, host);
    expect(all.map(k => k.side)).toEqual(['below', 'above', 'right-below', 'left-below', 'left', 'right']);
    const [left, right] = all.slice(4);
    expect(left.box.x + left.box.w).toBeLessThan(c.x);
    expect(right.box.x).toBeGreaterThan(c.x + c.w);
    for (const { box } of [left, right]) expect(box.y).toBeGreaterThan(host.y + host.h);
    // On the top edge nothing is added.
    expect(nodeLabelCandidates(node, { ...c, y: -18 }, host).map(k => k.side)).toEqual(['above', 'right-above', 'left-above']);
  });
  test('a task, a nameless gateway and a data object have none', () => {
    const c = { x: 0, y: 0, w: 50, h: 50 };
    expect(nodeLabelCandidates({ type: 'task', name: 'A' }, c)).toEqual([]);
    expect(nodeLabelCandidates({ type: 'exclusiveGateway' }, c)).toEqual([]);
    expect(nodeLabelCandidates({ type: 'dataObjectReference', name: 'D' }, c)).toEqual([]);
  });
});

describe('placeNodeLabelsAvoidingFlows — on hand-built geometry', () => {
  test('sf3: "Yes" leaves straight down through "Valid?" — the label goes above', () => {
    const { lc, cm } = sf3();
    expect(labelHitsRoute(cm.nodeLabels.g, cm.edgeCoords.yes)).toBe(true);   // the defect
    const out = placeNodeLabelsAvoidingFlows(cm, lc);
    expect(sideOf(lc, cm, 'g', out.g)).toBe('above');
    expect(Object.values(cm.edgeCoords).some(pts => labelHitsRoute(out.g, pts))).toBe(false);
    expect(cm.nodeLabels.g.y).toBeGreaterThan(cm.coords.g.y);                   // input untouched
  });

  test('a flow leaving through the lower-right facet and turning down through the label counts too', () => {
    // How ELK docks a gateway's second outgoing flow: on the diamond's lower-right edge, not at its
    // bottom vertex — then straight down through the default label.
    const { lc, cm } = sf3();
    cm.edgeCoords.yes = [P(37.5, 137.5), P(37.5, 290), P(100, 290)];
    expect(labelHitsRoute(cm.nodeLabels.g, cm.edgeCoords.yes)).toBe(true);
    expect(sideOf(lc, cm, 'g', placeNodeLabelsAvoidingFlows(cm, lc).g)).toBe('above');
  });

  test('above taken by a flow entering from the top — right-below', () => {
    const { lc, cm } = sf3();
    lc.nodes.push({ id: 'v', type: 'task' });
    lc.edges.push({ id: 'in', source: 'v', target: 'g' });
    cm.coords.v = { x: -25, y: -100, w: 100, h: 80 };
    cm.edgeCoords.in = [P(25, -20), P(25, 100)];
    expect(sideOf(lc, cm, 'g', placeNodeLabelsAvoidingFlows(cm, lc).g)).toBe('right-below');
  });

  test('right-below taken by an edge label — left-below; another node label counts the same', () => {
    const { lc, cm } = sf3();
    lc.nodes.push({ id: 'v', type: 'task' });
    lc.edges.push({ id: 'in', source: 'v', target: 'g' });
    cm.coords.v = { x: -25, y: -100, w: 100, h: 80 };
    cm.edgeCoords.in = [P(25, -20), P(25, 100)];
    cm.edgeLabels = { no: { x: 60, y: 167, w: 30, h: 14, text: 'No', lines: ['No'] } };
    expect(sideOf(lc, cm, 'g', placeNodeLabelsAvoidingFlows(cm, lc).g)).toBe('left-below');

    cm.edgeLabels = {};
    cm.nodeLabels = { ...cm.nodeLabels, other: { x: 50, y: 160, w: 30, h: 14, lines: ['x'] } };
    expect(sideOf(lc, cm, 'g', placeNodeLabelsAvoidingFlows(cm, lc).g)).toBe('left-below');
  });

  test('no free candidate: the default box stays and the same object comes back', () => {
    const { lc, cm } = sf3();
    lc.nodes.push({ id: 'v', type: 'task' }, { id: 'z', type: 'task' });
    lc.edges.push({ id: 'in', source: 'v', target: 'g' });
    cm.coords.v = { x: -25, y: -100, w: 100, h: 80 };
    cm.coords.z = { x: -60, y: 155, w: 50, h: 30 };                             // left-below
    cm.edgeCoords.in = [P(25, -20), P(25, 100)];                                // above
    cm.edgeLabels = { no: { x: 60, y: 167, w: 30, h: 14, text: 'No', lines: ['No'] } }; // right-below
    expect(placeNodeLabelsAvoidingFlows(cm, lc)).toBe(cm.nodeLabels);
  });

  test('no flow at the bottom, but a foreign route crosses the label: it moves; a route grazing it does not', () => {
    const { lc, cm } = sf3();
    cm.edgeCoords.yes = [P(50, 125), P(75, 125), P(75, 290), P(100, 290)];
    const L = cm.nodeLabels.g;
    lc.edges.push({ id: 'other', source: 'u', target: 't' });                // a flow of two other nodes
    cm.edgeCoords.other = [P(-50, L.y + L.h / 2), P(80, L.y + L.h / 2)];
    expect(sideOf(lc, cm, 'g', placeNodeLabelsAvoidingFlows(cm, lc).g)).toBe('above');
    cm.edgeCoords.other = [P(-50, L.y + 1), P(80, L.y + 1)];                  // 1 px inside: no crossing
    expect(placeNodeLabelsAvoidingFlows(cm, lc)).toBe(cm.nodeLabels);
  });

  test('a message flow at the bottom of an event moves its label; without it nothing moves', () => {
    const lc = { pools: [
      { id: 'A', name: 'A', nodes: [{ id: 'e', type: 'intermediateThrowEvent', name: 'Order sent' }], edges: [] },
      { id: 'B', name: 'B', nodes: [{ id: 'r', type: 'task', name: 'Receive' }], edges: [] },
    ], messageFlows: [{ id: 'm', source: 'e', target: 'r' }] };
    const cm = withLabels({
      coords: { e: { x: 100, y: 80, w: 36, h: 36 }, r: { x: 68, y: 300, w: 100, h: 80 } },
      poolCoords: { A: { x: 0, y: 0, w: 600, h: 200, laneHeaderWidth: 30 }, B: { x: 0, y: 260, w: 600, h: 200, laneHeaderWidth: 30 } },
      edgeCoords: { m: [P(118, 116), P(118, 300)] },
    }, lc);
    expect(sideOf(lc, cm, 'e', placeNodeLabelsAvoidingFlows(cm, lc).e)).toBe('above');
    // Without the message flow and its route (a route left behind would cross the label).
    expect(placeNodeLabelsAvoidingFlows({ ...cm, edgeCoords: {} }, { ...lc, messageFlows: [] })).toBe(cm.nodeLabels);
  });

  // A lending process: the end event "Medium ausgeliehen" with its own flow entering from the left,
  // and a route of two other steps running past it. No own flow docks at its bottom.
  const lending = () => {
    const lc = { id: 'P', nodes: [
      { id: 'lend', type: 'task', name: 'Medium ausleihen' }, { id: 'done', type: 'endEvent', name: 'Medium ausgeliehen' },
      { id: 'a', type: 'task', name: 'Medium vormerken' }, { id: 'b', type: 'task', name: 'Vormerkung melden' }],
    edges: [{ id: 'in', source: 'lend', target: 'done' }, { id: 'ab', source: 'a', target: 'b' }] };
    const cm = withLabels({
      coords: { lend: { x: 100, y: 78, w: 100, h: 80 }, done: { x: 300, y: 100, w: 36, h: 36 },
        a: { x: 100, y: 300, w: 100, h: 80 }, b: { x: 500, y: 300, w: 100, h: 80 } },
      edgeCoords: { in: [P(200, 118), P(300, 118)] },
    }, lc);
    return { lc, cm };
  };
  const through = (L, dy) => [P(150, 300), P(150, L.y + dy), P(550, L.y + dy), P(550, 300)];

  test('a foreign sequence flow through the label of an end event moves it above', () => {
    const { lc, cm } = lending();
    const L = cm.nodeLabels.done;
    cm.edgeCoords.ab = through(L, L.h / 2);
    const out = placeNodeLabelsAvoidingFlows(cm, lc);
    expect(sideOf(lc, cm, 'done', out.done)).toBe('above');
    expect(Object.values(cm.edgeCoords).some(pts => labelHitsRoute(out.done, pts))).toBe(false);
  });

  test('the same flow only 1 px (or exactly 2 px) inside the label: nothing moves', () => {
    const { lc, cm } = lending();
    const L = cm.nodeLabels.done;
    cm.edgeCoords.ab = through(L, 1);
    expect(placeNodeLabelsAvoidingFlows(cm, lc)).toBe(cm.nodeLabels);
    cm.edgeCoords.ab = through(L, 2);
    expect(placeNodeLabelsAvoidingFlows(cm, lc)).toBe(cm.nodeLabels);
    cm.edgeCoords.ab = through(L, 2.5);
    expect(placeNodeLabelsAvoidingFlows(cm, lc)).not.toBe(cm.nodeLabels);
  });

  test('a foreign task lying 5 x 5 px on a gateway label moves it; 2 px deep on one axis does not', () => {
    const lc = { id: 'P', nodes: [
      { id: 'avail', type: 'exclusiveGateway', name: 'Medium verfügbar?' }, { id: 'reserve', type: 'task', name: 'Medium vormerken' }],
    edges: [] };
    const cm = withLabels({ coords: { avail: { x: 300, y: 100, w: 50, h: 50 } }, edgeCoords: {} }, lc);
    const L = cm.nodeLabels.avail;
    cm.coords.reserve = { x: L.x + L.w - 5, y: L.y + L.h - 5, w: 100, h: 80 };
    const out = placeNodeLabelsAvoidingFlows(cm, lc);
    expect(sideOf(lc, cm, 'avail', out.avail)).toBe('above');
    cm.coords.reserve = { x: L.x + L.w - 2, y: L.y + L.h - 20, w: 100, h: 80 };
    expect(placeNodeLabelsAvoidingFlows(cm, lc)).toBe(cm.nodeLabels);
  });

  test('a label crossed by a foreign flow with every candidate blocked: the default box stays', () => {
    const { lc, cm } = lending();
    const L = cm.nodeLabels.done;
    const c = cm.coords.done, d = CFG.layout.labelDistance;
    cm.edgeCoords.ab = through(L, L.h / 2);                                                    // below
    cm.edgeCoords.up = [P(c.x + c.w / 2 - 5, -50), P(c.x + c.w / 2 - 5, c.y - 1)];             // above
    cm.coords.z = { x: c.x + c.w / 2 + d + 5, y: L.y - 5, w: 40, h: 20 };                    // right-below
    cm.edgeLabels = { ab: { x: c.x + c.w / 2 - d - 30, y: L.y + 2, w: 20, h: 14, text: 'x', lines: ['x'] } }; // left-below
    expect(placeNodeLabelsAvoidingFlows(cm, lc)).toBe(cm.nodeLabels);
    // The trigger did fire: free above and the label goes there.
    delete cm.edgeCoords.up;
    expect(sideOf(lc, cm, 'done', placeNodeLabelsAvoidingFlows(cm, lc).done)).toBe('above');
  });

  test('an association through the label is no trigger (H18 does not count associations either)', () => {
    const { lc, cm } = lending();
    lc.nodes.push({ id: 'note', type: 'textAnnotation', text: 'Leihfrist vier Wochen' });
    lc.associations = [{ id: 'as', source: 'note', target: 'done' }];
    const L = cm.nodeLabels.done;
    cm.edgeCoords.as = [P(L.x - 40, L.y + L.h / 2), P(L.x + L.w / 2, L.y + L.h / 2)];
    expect(placeNodeLabelsAvoidingFlows(cm, lc)).toBe(cm.nodeLabels);
  });

  test('a candidate outside the participant\'s content area or across a lane separator is not free', () => {
    const lc = { pools: [{ id: 'A', name: 'A', lanes: [{ id: 'L1', nodeIds: ['e'] }, { id: 'L2', nodeIds: ['t'] }],
      nodes: [{ id: 'e', type: 'startEvent', name: 'Go', lane: 'L1' }, { id: 't', type: 'task', lane: 'L2' }],
      edges: [{ id: 'f', source: 'e', target: 't' }] }] };
    const cm = withLabels({
      coords: { e: { x: 100, y: 8, w: 36, h: 36 }, t: { x: 68, y: 130, w: 100, h: 80 } },
      poolCoords: { A: { x: 0, y: 0, w: 600, h: 240, laneHeaderWidth: 30 } },
      laneCoords: { L1: { x: 30, y: 0, w: 570, h: 120 }, L2: { x: 30, y: 120, w: 570, h: 120 } },
      edgeCoords: { f: [P(118, 44), P(118, 130)] },
    }, lc);
    // above leaves the pool (y < 0): right-below it is.
    expect(sideOf(lc, cm, 'e', placeNodeLabelsAvoidingFlows(cm, lc).e)).toBe('right-below');
    // Push the event down until its below-candidates straddle the lane separator at y = 120 and
    // above is inside the pool: above it is.
    cm.coords.e = { x: 100, y: 70, w: 36, h: 36 };
    cm.edgeCoords.f = [P(118, 106), P(118, 130)];
    cm.nodeLabels = placeNodeLabels(cm.coords, lc);
    expect(sideOf(lc, cm, 'e', placeNodeLabelsAvoidingFlows(cm, lc).e)).toBe('above');
    // ... and with above blocked too, nothing is free: the default stays.
    cm.coords.x = { x: 90, y: 40, w: 60, h: 30 };
    expect(placeNodeLabelsAvoidingFlows(cm, lc)).toBe(cm.nodeLabels);
  });

  test("a boundary event's host is in the way (above would sit inside it): right-below", () => {
    const lc = { id: 'P', nodes: [{ id: 'h', type: 'task', name: 'Work' }, { id: 'b', type: 'boundaryEvent', attachedTo: 'h', name: 'Late' },
      { id: 't', type: 'task' }], edges: [{ id: 'e', source: 'b', target: 't' }] };
    const cm = withLabels({
      coords: { h: { x: 0, y: 0, w: 100, h: 80 }, b: { x: 32, y: 62, w: 36, h: 36 }, t: { x: 200, y: 110, w: 100, h: 80 } },
      edgeCoords: { e: [P(50, 98), P(50, 150), P(200, 150)] },
    }, lc);
    expect(sideOf(lc, cm, 'b', placeNodeLabelsAvoidingFlows(cm, lc).b)).toBe('right-below');
  });

  test('a boundary event with a lane border close below its host: the label goes beside it instead of on the border', () => {
    const lc = { id: 'P', lanes: [{ id: 'A', name: 'A' }, { id: 'B', name: 'B' }],
      nodes: [{ id: 'h', type: 'task', name: 'Work', lane: 'A' }, { id: 'b', type: 'boundaryEvent', attachedTo: 'h', name: 'Late', lane: 'A' },
        { id: 't', type: 'task', lane: 'B' }], edges: [{ id: 'e', source: 'b', target: 't' }] };
    const cm = withLabels({
      coords: { h: { x: 100, y: 20, w: 100, h: 80 }, b: { x: 132, y: 82, w: 36, h: 36 }, t: { x: 300, y: 160, w: 100, h: 80 } },
      edgeCoords: { e: [P(150, 118), P(150, 200), P(300, 200)] },
      laneCoords: { A: { x: 30, y: 0, w: 500, h: 131 }, B: { x: 30, y: 131, w: 500, h: 144 } },
      poolCoords: { _singlePool: { x: 0, y: 0, w: 530, h: 275 } },
    }, lc);
    const node = lc.nodes[1];
    const box = placeNodeLabelsAvoidingFlows(cm, lc).b;
    expect(nodeLabelCandidates(node, cm.coords.b, cm.coords.h).find(k => JSON.stringify(k.box) === JSON.stringify(box))?.side).toBe('left');
  });

  test('the place beside a boundary event is a last resort: a later label keeps the place it has among the others', () => {
    // Every other place of "Late" is taken, so it may go beside its event. The place left of it is
    // where the label of the reminder below, placed after it, belongs (above its event).
    const lc = { id: 'P', nodes: [{ id: 'h', type: 'task', name: 'Fetch book' }, { id: 'b', type: 'boundaryEvent', attachedTo: 'h', name: 'Late' },
      { id: 'r', type: 'intermediateCatchEvent', name: 'Reminder due' }, { id: 't', type: 'task' }, { id: 'u', type: 'task' }],
    edges: [{ id: 'e', source: 'b', target: 't' }, { id: 'f', source: 'r', target: 'u' }] };
    const cm = withLabels({
      coords: { h: { x: 0, y: 0, w: 100, h: 80 }, b: { x: 32, y: 62, w: 36, h: 36 }, r: { x: -28, y: 105, w: 36, h: 36 },
        t: { x: 200, y: 70, w: 100, h: 80 }, u: { x: 60, y: 200, w: 100, h: 80 } },
      edgeCoords: { e: [P(50, 98), P(50, 115), P(200, 115)], other: [P(2, 115), P(50, 115)], f: [P(-10, 141), P(-10, 240), P(60, 240)] },
    }, lc);
    const labels = placeNodeLabelsAvoidingFlows(cm, lc);
    const side = (id) => nodeLabelCandidates(lc.nodes.find(n => n.id === id), cm.coords[id], id === 'b' ? cm.coords.h : null)
      .find(k => JSON.stringify(k.box) === JSON.stringify(labels[id]))?.side;
    expect([side('r'), side('b')]).toEqual(['above', 'right']);
  });

  test('an expanded subprocess wrapping the node and the candidate is no obstacle', () => {
    const { lc: inner, cm } = sf3();
    const lc = { id: 'P', nodes: [{ id: 'sp', type: 'subProcess', isExpanded: true, nodes: inner.nodes, edges: inner.edges }], edges: [] };
    cm.coords.sp = { x: -100, y: 0, w: 500, h: 400 };
    cm.nodeLabels = placeNodeLabels(cm.coords, lc);
    expect(sideOf(lc, cm, 'g', placeNodeLabelsAvoidingFlows(cm, lc).g)).toBe('above');
  });

  test("a child near the top of an expanded subprocess: above would cover the title band, so it is rejected", () => {
    const { lc: inner, cm } = sf3();
    const lc = { id: 'P', nodes: [{ id: 'sp', type: 'subProcess', isExpanded: true, nodes: inner.nodes, edges: inner.edges }], edges: [] };
    cm.coords.sp = { x: -100, y: 0, w: 500, h: 400 };
    cm.coords.g.y = 60;
    cm.edgeCoords.yes[0] = P(25, 110); cm.edgeCoords.no[0] = P(50, 85);
    cm.nodeLabels = placeNodeLabels(cm.coords, lc);
    const moved = placeNodeLabelsAvoidingFlows(cm, lc).g;
    expect(sideOf(lc, cm, 'g', moved)).not.toBe('above');
    expect(moved.y).toBeGreaterThanOrEqual(cm.coords.sp.y + CFG.layout.subProcessTitleBand);
    // The same node lower down still takes "above".
    cm.coords.g.y = 100; cm.edgeCoords.yes[0] = P(25, 150); cm.edgeCoords.no[0] = P(50, 125);
    cm.nodeLabels = placeNodeLabels(cm.coords, lc);
    expect(sideOf(lc, cm, 'g', placeNodeLabelsAvoidingFlows(cm, lc).g)).toBe('above');
  });

  test('a left-below label of a leftmost event in a lane-less process lies inside the SVG canvas', () => {
    const lc = { id: 'P', nodes: [{ id: 's', type: 'startEvent', name: 'Order received by the warehouse' }, { id: 't', type: 'task', name: 'Ship' }],
      edges: [{ id: 'e', source: 's', target: 't' }] };
    const coords = { s: { x: 100, y: 100, w: 36, h: 36 }, t: { x: 200, y: 78, w: 100, h: 80 } };
    const box = { x: 100 + 18 - 10 - 90, y: 146, w: 90, h: 42, lines: ['Order received by', 'the warehouse'] };
    const svg = generateSvg(lc, { coords, laneCoords: {}, poolCoords: {}, edgeCoords: { e: [P(136, 118), P(200, 118)] }, edgeLabels: {}, nodeLabels: { s: box } });
    const [, , vw] = svg.match(/viewBox="([\d.\s-]+)"/)[1].split(/\s+/).map(Number);
    // Shapes alone span x 100..300; the label starts 72 px left of the leftmost shape, beyond the
    // 50 px padding — the canvas has to grow to hold it, to the box's left edge plus padding.
    expect(vw).toBeGreaterThanOrEqual(300 - box.x + 50);
  });

  test('a data object\'s label never moves', () => {
    const lc = { id: 'P', nodes: [{ id: 'd', type: 'dataObjectReference', name: 'Order' }, { id: 't', type: 'task' }],
      edges: [], associations: [{ id: 'a', source: 'd', target: 't' }] };
    const cm = withLabels({ coords: { d: { x: 0, y: 0, w: 36, h: 50 }, t: { x: -32, y: 150, w: 100, h: 80 } },
      edgeCoords: { a: [P(18, 50), P(18, 150)] } }, lc);
    expect(placeNodeLabelsAvoidingFlows(cm, lc)).toBe(cm.nodeLabels);
  });

  test('idempotent: a second run over the first run\'s labels changes nothing', () => {
    const { lc, cm } = sf3();
    const once = placeNodeLabelsAvoidingFlows(cm, lc);
    expect(once).not.toBe(cm.nodeLabels);
    // The second run starts from the moved box: the trigger still fires, the first free candidate
    // is still the one already taken.
    expect(placeNodeLabelsAvoidingFlows({ ...cm, nodeLabels: once }, lc)).toEqual(once);
  });
});

describe('placeNodeLabelsAvoidingFlows — in the pipeline', () => {
  test('the switch defaults to on in config.json', () => {
    expect(CFG.layout.nodeLabelsAvoidFlows).toBe(true);
  });

  test('off: every label is the default box below its node', async () => {
    const lc = load('multi-pool-collaboration.json');
    const r = await runPipeline(lc, { nodeLabelsAvoidFlows: false });
    expect(r.coordMap.nodeLabels).toEqual(placeNodeLabels(r.coordMap.coords, lc));
  });

  test('multi-pool-collaboration: a gateway label a flow ran through moves off it', async () => {
    const lc = load('multi-pool-collaboration.json');
    const off = await runPipeline(load('multi-pool-collaboration.json'), { nodeLabelsAvoidFlows: false });
    const on = await runPipeline(lc, { nodeLabelsAvoidFlows: true });
    const hit = (cm, id) => Object.values(cm.edgeCoords).some(pts => labelHitsRoute(cm.nodeLabels[id], pts));
    const movedIds = Object.keys(on.coordMap.nodeLabels)
      .filter(id => JSON.stringify(on.coordMap.nodeLabels[id]) !== JSON.stringify(off.coordMap.nodeLabels[id]));
    expect(movedIds.some(id => hit(off.coordMap, id) && !hit(on.coordMap, id))).toBe(true);
  });

  // Never worse: the H18 findings of every top-level fixture with the shipped settings, as measured
  // before the pass also moved labels a foreign flow crosses — per fixture the number of H18 hints
  // and the labels a flow crossed. Absent: none. A fixture may only improve: no more H18 hints, and
  // no label crossed that was not crossed before.
  // One row was raised, and not by this pass: example-schadenmeldung from [1, ['sc_start']] to
  // [2, ['mf321', 'sc_start']] in both settings when layout.alignParticipantPorts became the default.
  // mf321 and mf324 now dock on the black-box pool level with their other ends, 28 px apart, and
  // mf324 crosses the label of mf321 beside it; with `alignParticipantPorts: false` the row is the old one.
  const BEFORE = {
    default: {
      'bpmn-generator-pipeline.json': [4, ['fo3', 'fo9', 'gw_maxiter', 'gw_ok']],
      'example-bestellung-versand.json': [2, ['b_end2']],
      'example-onboarding.json': [1, ['o_timer']],
      'example-rechnungspruefung.json': [2, ['r_gw3', 'r_timer']],
      'example-schadenmeldung.json': [2, ['mf321', 'sc_start']],
      'example-urlaubsantrag.json': [1, ['u_timer']],
    },
    'explicit-joins': {
      'example-bestellung-versand.json': [2, ['b_end2']],
      'example-onboarding.json': [1, ['o_timer']],
      'example-rechnungspruefung.json': [2, ['f413', 'r_gw2']],
      'example-schadenmeldung.json': [2, ['mf321', 'sc_start']],
      'example-urlaubsantrag.json': [1, ['u_timer']],
    },
  };
  test('example-bestellung-versand: the end event label two flows crossed is free now', async () => {
    const r = await runPipeline(load('example-bestellung-versand.json'));
    const h18 = (r.validation.hints || []).filter(h => h.code === 'H18');
    expect(h18.filter(h => h.elements.includes('b_end2'))).toEqual([]);
    expect(r.coordMap.nodeLabels.b_end2).not.toEqual(placeNodeLabels(r.coordMap.coords, load('example-bestellung-versand.json')).b_end2);
  });

  test('example-schadenmeldung with alignParticipantPorts: false: one H18 hint, the label of sc_start, as before the default changed', async () => {
    const r = await runPipeline(load('example-schadenmeldung.json'), { alignParticipantPorts: false });
    const h18 = (r.validation.hints || []).filter(h => h.code === 'H18');
    expect(h18.map(h => h.elements)).toEqual([['mf324', 'sc_start']]);
  });

  for (const setting of Object.keys(BEFORE)) {
    test(`every fixture (${setting}): no more H18 hints and no newly crossed label`, async () => {
      const opts = setting === 'default' ? {} : { view: loadNamedView(setting) };
      const seen = [];
      for (const f of FIXTURES) {
        const r = await runPipeline(load(f), { ...opts });
        if (!r.coordMap) continue;
        const h18 = (r.validation.hints || []).filter(h => h.code === 'H18');
        const crossed = [...new Set(h18.filter(h => / crosses the label /.test(h.message)).map(h => h.elements[1]))].sort();
        const [count, before] = BEFORE[setting][f] ?? [0, []];
        seen.push(f);
        expect(`${f}: ${h18.length <= count ? 'not more' : `${h18.length} > ${count}`}`).toBe(`${f}: not more`);
        expect(`${f}: ${crossed.filter(id => !before.includes(id))}`).toBe(`${f}: `);
        // Before, every H18 hint was a crossing: a moved label must not turn into a crowded one.
        expect(`${f}: ${h18.filter(h => !/ crosses the label /.test(h.message)).map(h => h.message)}`).toBe(`${f}: `);
      }
      expect(seen.length).toBeGreaterThanOrEqual(27);
    }, 120000);
  }

  // Every top-level fixture, switch on alone (bend rule explicitly off — it is on by default) and
  // with the bend rule: a moved label is one of its candidates and free — no route through it, no
  // shape, no other label under it. A label left at its default is no worse than without the pass,
  // by construction.
  for (const extra of [{ bendRule: false }, { bendRule: true }]) {
    test(`every fixture (nodeLabelsAvoidFlows${extra.bendRule ? ' + bendRule' : ' alone'}): moved labels land on free candidates`, async () => {
      for (const f of FIXTURES) {
        const lc = load(f);
        const r = await runPipeline(lc, { nodeLabelsAvoidFlows: true, ...extra });
        if (!r.coordMap) continue;
        const cm = r.coordMap;
        const defaults = placeNodeLabels(cm.coords, lc);
        const nodes = (lc.pools || [lc]).flatMap(p => p.nodes || []).flatMap(function all(n) { return [n, ...(n.nodes || []).flatMap(all)]; });
        for (const [id, L] of Object.entries(cm.nodeLabels)) {
          if (JSON.stringify(L) === JSON.stringify(defaults[id])) continue;
          const node = nodes.find(n => n.id === id);
          // A boundary event on its host's top edge has its own candidate list, `above` first.
          const cands = nodeLabelCandidates(node, cm.coords[id], node.attachedTo ? cm.coords[node.attachedTo] : null);
          const side = cands.find(k => JSON.stringify(k.box) === JSON.stringify(L))?.side;
          expect(`${f} ${id}: ${side}`).toMatch(/: (above|right-below|left-below|right-above|left-above|left|right)$/);
          expect(side).not.toBe(cands[0].side);
          expect(`${f} ${id}: ${Object.entries(cm.edgeCoords).filter(([, pts]) => labelHitsRoute(L, pts)).map(([k]) => k)}`).toBe(`${f} ${id}: `);
          const over = (b) => L.x < b.x + b.w && b.x < L.x + L.w && L.y < b.y + b.h && b.y < L.y + L.h;
          const labels = [...Object.entries(cm.nodeLabels).filter(([k]) => k !== id).map(([k, b]) => [k, b]),
            ...Object.entries(cm.edgeLabels).map(([k, b]) => [k, edgeLabelBox(b)])];
          expect(`${f} ${id}: ${labels.filter(([, b]) => over(b)).map(([k]) => k)}`).toBe(`${f} ${id}: `);
        }
      }
    }, 120000);
  }
});
