import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { repairRemainingFlowDefects, reclipOptionsFor } from './edge-simplify.js';
import { checkDiagramIntegrity, sequenceFlowDefects } from './di-check.js';
import { runPipeline } from './pipeline.js';
import { FIXTURES, MODES, OFF } from '../bench/output-hashes.mjs';
import { SHIPPED_SNAPSHOT_PATH } from '../bench/shipped-output-hashes.mjs';
import { buildStage } from '../../tests/support/stage-builder.mjs';

// The repair pass at the end of the routing chain (repairRemainingFlowDefects, edge-simplify.js):
// only a sequence flow that still has a DI08, DI09 or DI11 finding there gets a second search, with
// artifacts as a cost instead of an obstacle, and only a route with fewer findings replaces it.

const FLOW_CODES = ['DI08', 'DI09', 'DI11'];
const flowFindings = (diagnostics) => diagnostics.issues.filter((i) => FLOW_CODES.includes(i.code)).map((i) => `${i.code}:${i.elements.join('>')}`);
const fixture = (name) => JSON.parse(readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), 'utf8'));
const sha = (s) => createHash('sha256').update(s).digest('hex');

/** A single stage, then a fallback pair beside an automatic step, with a note on the service task. */
function fallbackPairWithNote() {
  const { model, catalog, baselineView } = buildStage({ autos: 1, fallbacks: 1, neighbours: true, variant: 'S' });
  model.nodes.push({ id: 'note-binding-item-f0', type: 'textAnnotation', name: 'binding pending' });
  model.associations = [{ id: 'assoc-note-binding-item-f0', source: 'note-binding-item-f0', target: 'item-f0' }];
  return [model, { catalog, view: baselineView }];
}

describe('remaining flow defects in the pipeline', () => {
  test('a note right under a boundary event does not force its flow along the outline (DI08)', async () => {
    const { diagnostics, coordMap } = await runPipeline(...fallbackPairWithNote());
    // the shape under test: the note lies on the event's stub
    const ev = coordMap.coords['ev-fail-f0'], note = coordMap.coords['note-binding-item-f0'];
    expect(note.y - (ev.y + ev.h)).toBeLessThan(15);
    expect(flowFindings(diagnostics)).toEqual([]);
  });

  test('switched off with foreignShapeRepair', async () => {
    const [model, opts] = fallbackPairWithNote();
    const { diagnostics } = await runPipeline(model, { ...opts, foreignShapeRepair: false });
    expect(flowFindings(diagnostics)).toEqual(['DI08:flow-ev-fail-f0-item-f0-manual>ev-fail-f0']);
  });

  test('the same input gives the same output', async () => {
    const a = await runPipeline(...fallbackPairWithNote());
    const b = await runPipeline(...fallbackPairWithNote());
    expect(b.bpmnXml).toBe(a.bpmnXml);
    expect(b.svg).toBe(a.svg);
  });

  // One of its flows is still stuck after reclipStuckEnds and clean in the finished diagram: a second
  // search in the middle of the chain would touch it, this one must not.
  test.each(Object.keys(MODES))('example-rechnungspruefung, mode %s: output unchanged', async (mode) => {
    const name = 'example-rechnungspruefung.json';
    const pinned = JSON.parse(readFileSync(SHIPPED_SNAPSHOT_PATH, 'utf8'))[`${name} × ${mode}`];
    const r = await runPipeline(fixture(name), { ...MODES[mode] });
    expect({ xml: sha(r.bpmnXml), svg: sha(r.svg) }).toEqual(pinned);
  });
});

describe('repairRemainingFlowDefects', () => {
  const P = (x, y) => ({ x, y });
  // A boundary event on the lower edge of its host, a note 12 px below it, the target to the lower right.
  const NODES = [
    { id: 'host', type: 'serviceTask' }, { id: 'ev', type: 'boundaryEvent', attachedTo: 'host' },
    { id: 'note', type: 'textAnnotation' }, { id: 'manual', type: 'userTask' }, { id: 'next', type: 'userTask' },
  ];
  const COORDS = {
    host: { x: 546, y: 123, w: 100, h: 80 }, ev: { x: 578, y: 185, w: 36, h: 36 },
    note: { x: 545.5, y: 233, w: 101, h: 30 }, manual: { x: 726, y: 343, w: 100, h: 80 },
    next: { x: 906, y: 343, w: 100, h: 80 },
  };
  const EDGES = [{ id: 'stuck', source: 'ev', target: 'manual' }, { id: 'clean', source: 'manual', target: 'next' }];
  const routes = () => ({
    stuck: [P(596, 221), P(776, 221), P(776, 343)],
    clean: [P(826, 383), P(906, 383)],
  });
  const LC = { nodes: NODES, edges: EDGES };
  const repair = (edgeCoords, coords = COORDS, defects = sequenceFlowDefects(LC, { coords, edgeCoords })) =>
    repairRemainingFlowDefects(edgeCoords, coords, EDGES, new Set(), { ...reclipOptionsFor(NODES), defects });
  const defectsOf = (edgeCoords, coords = COORDS) => sequenceFlowDefects(LC, { coords, edgeCoords });

  test('repairs the flow with the finding and leaves the other route array alone', () => {
    const before = routes();
    expect(defectsOf(before)).toEqual(new Map([['stuck', new Set(['DI08'])]]));
    const after = repair(before);
    expect(defectsOf(after)).toEqual(new Map());
    expect(after.stuck[0]).toEqual(P(596, 221));
    expect(after.clean).toBe(before.clean);
    expect(before).toEqual(routes());
  });

  test('a flow without a finding is never touched, whatever its route', () => {
    const before = { ...routes(), stuck: [P(596, 221), P(596, 300), P(700, 300), P(700, 383), P(726, 383)] };
    expect(repair(before)).toBe(before);
    // the pass goes by the findings it is given, not by a judgement of its own
    const stuck = routes();
    expect(repair(stuck, COORDS, new Map())).toBe(stuck);
  });

  test('a flow node under the event stays an obstacle: without a better route the old one stays', () => {
    const nodes = NODES.map((n) => (n.id === 'note' ? { ...n, type: 'task' } : n));
    const before = routes();
    const defects = sequenceFlowDefects({ nodes, edges: EDGES }, { coords: COORDS, edgeCoords: before });
    expect(defects.has('stuck')).toBe(true);
    expect(repairRemainingFlowDefects(before, COORDS, EDGES, new Set(), { ...reclipOptionsFor(nodes), defects })).toBe(before);
  });

  test('a flow that lies on another one is ranked, not refused: the only way out is taken', () => {
    // Another flow runs down right under the event, so every route from its lower port lies on it.
    const edges = [...EDGES, { id: 'down', source: 'above', target: 'below' }];
    const nodes = [...NODES, { id: 'above', type: 'task' }, { id: 'below', type: 'task' }];
    const before = { ...routes(), down: [P(596, 225), P(596, 600)] };
    const defects = sequenceFlowDefects({ nodes, edges }, { coords: COORDS, edgeCoords: before });
    const after = repairRemainingFlowDefects(before, COORDS, edges, new Set(), { ...reclipOptionsFor(nodes), defects });
    expect(sequenceFlowDefects({ nodes, edges }, { coords: COORDS, edgeCoords: after })).toEqual(new Map());
  });
});

describe('repairRemainingFlowDefects — what decides between the clean routes', () => {
  const P = (x, y) => ({ x, y });
  const run = (nodes, coords, edges, edgeCoords) => {
    const defects = sequenceFlowDefects({ nodes, edges }, { coords, edgeCoords });
    expect([...defects.keys()]).toEqual(['stuck']);
    const after = repairRemainingFlowDefects(edgeCoords, coords, edges, new Set(), { ...reclipOptionsFor(nodes), defects });
    expect(sequenceFlowDefects({ nodes, edges }, { coords, edgeCoords: after })).toEqual(new Map());
    return after.stuck;
  };

  test('a route clear of artifacts wins over a shorter one through them', () => {
    const nodes = [{ id: 'a', type: 'task' }, { id: 'b', type: 'task' }, { id: 'note', type: 'textAnnotation' }];
    const coords = { a: { x: 0, y: 0, w: 100, h: 80 }, b: { x: 400, y: 0, w: 100, h: 80 }, note: { x: 200, y: 20, w: 60, h: 40 } };
    const edges = [{ id: 'stuck', source: 'a', target: 'b' }];
    const along = { stuck: [P(50, 0), P(450, 0)] };
    const direct = [P(100, 40), P(400, 40)];
    // without the note the straight line wins; with it the route goes round
    expect(run(nodes.slice(0, 2), { a: coords.a, b: coords.b }, edges, along)).toEqual(direct);
    const pts = run(nodes, coords, edges, along);
    const n = coords.note;
    expect(pts.slice(1).some((p, i) => Math.max(p.x, pts[i].x) > n.x && Math.min(p.x, pts[i].x) < n.x + n.w
      && Math.max(p.y, pts[i].y) > n.y && Math.min(p.y, pts[i].y) < n.y + n.h)).toBe(false);
  });

  // A gateway whose left tip is the only one with a way out that crosses nothing: `fence` runs round
  // the other three. Something else already docks on the left tip. The stuck route lies on `beside`
  // for a long way, so overlap alone does not rule the left tip out.
  const NODES = [{ id: 'gw', type: 'exclusiveGateway' }, ...['other', 'target', 'f1', 'f2', 's1', 's2'].map((id) => ({ id, type: 'task' }))];
  const COORDS = {
    gw: { x: 100, y: 100, w: 50, h: 50 }, other: { x: -300, y: 85, w: 100, h: 80 }, target: { x: -10, y: 500, w: 100, h: 80 },
    f1: { x: 900, y: 0, w: 100, h: 80 }, f2: { x: 900, y: 200, w: 100, h: 80 },
    s1: { x: 900, y: 400, w: 100, h: 80 }, s2: { x: 900, y: 600, w: 100, h: 80 },
  };
  const FLOWS = [{ id: 'stuck', source: 'gw', target: 'target' }, { id: 'fence', source: 'f1', target: 'f2' }, { id: 'beside', source: 's1', target: 's2' }];
  const ROUTES = {
    stuck: [P(125, 100), P(40, 100), P(40, 500)],
    fence: [P(112, 92), P(170, 92), P(170, 158), P(112, 158)],
    beside: [P(40, 180), P(40, 480)],
  };
  const LEFT_TIP = P(100, 125);

  test('with the left tip free it is the way out', () => {
    expect(run(NODES, COORDS, FLOWS, ROUTES)[0]).toEqual(LEFT_TIP);
  });

  test('a flow does not leave where another one arrives, even at the price of a crossing', () => {
    const pts = run(NODES, COORDS, [...FLOWS, { id: 'in', source: 'other', target: 'gw' }], { ...ROUTES, in: [P(-200, 125), LEFT_TIP] });
    expect(pts[0]).not.toEqual(LEFT_TIP);
  });

  test('two flows of one gateway do not leave at the same tip, even at the price of a crossing', () => {
    const pts = run(NODES, COORDS, [...FLOWS, { id: 'yes', source: 'gw', target: 'other' }], { ...ROUTES, yes: [LEFT_TIP, P(-200, 125)] });
    expect(pts[0]).not.toEqual(LEFT_TIP);
  });

  test('two flows arriving at one tip are no reason for a crossing', () => {
    // the same picture with the stuck flow and the other one both coming in
    const back = (pts) => [...pts].reverse();
    const edges = [{ id: 'stuck', source: 'target', target: 'gw' }, ...FLOWS.slice(1), { id: 'in', source: 'other', target: 'gw' }];
    const pts = run(NODES, COORDS, edges, { ...ROUTES, stuck: back(ROUTES.stuck), in: [P(-200, 125), LEFT_TIP] });
    expect(pts[pts.length - 1]).toEqual(LEFT_TIP);
  });

  // Another flow already runs on the straight line from a to b, which counts as one crossing; every
  // way round crosses two, `up1` and `up2` or `down1` and `down2`.
  const lineNodes = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, type: 'task' }));
  const lineCoords = {
    a: { x: 0, y: 0, w: 100, h: 80 }, b: { x: 400, y: 0, w: 100, h: 80 }, c: { x: 1000, y: 0, w: 100, h: 80 },
    d: { x: 1000, y: 200, w: 100, h: 80 }, e: { x: 1000, y: 400, w: 100, h: 80 },
  };
  const lineRoutes = {
    stuck: [P(50, 0), P(450, 0)], line: [P(150, 40), P(350, 40)],
    up1: [P(220, -900), P(220, 34)], down1: [P(220, 46), P(220, 900)],
    up2: [P(280, -900), P(280, 34)], down2: [P(280, 46), P(280, 900)],
  };
  const lineEdges = (source, target) => [
    { id: 'stuck', source: 'a', target: 'b' }, { id: 'line', source, target },
    { id: 'up1', source: 'c', target: 'd' }, { id: 'down1', source: 'd', target: 'e' },
    { id: 'up2', source: 'c', target: 'd' }, { id: 'down2', source: 'd', target: 'e' },
  ];
  const onLine = (pts) => pts.slice(1).some((p, i) => p.y === 40 && pts[i].y === 40 && Math.max(p.x, pts[i].x) > 150 && Math.min(p.x, pts[i].x) < 350);

  test('a flow crosses another one rather than follow a flow between other nodes', () => {
    expect(onLine(run(lineNodes, lineCoords, lineEdges('c', 'e'), lineRoutes))).toBe(false);
  });

  test('it may follow a flow to the same target: the two join', () => {
    expect(onLine(run(lineNodes, lineCoords, lineEdges('c', 'b'), lineRoutes))).toBe(true);
  });
});

describe('sequenceFlowDefects', () => {
  /** The DI08/DI09/DI11 pairs flow → codes, from the issues of checkDiagramIntegrity. */
  const fromIssues = (issues) => {
    const map = new Map();
    for (const i of issues) {
      if (!FLOW_CODES.includes(i.code)) continue;
      if (!map.has(i.elements[0])) map.set(i.elements[0], new Set());
      map.get(i.elements[0]).add(i.code);
    }
    return map;
  };

  test('gives the pairs checkDiagramIntegrity reports, for every fixture', async () => {
    const seen = new Set();
    for (const name of FIXTURES) {
      // With the switches off as well: with them on no fixture has such a finding.
      for (const opts of [{}, OFF]) {
        const lc = fixture(name);
        const { coordMap } = await runPipeline(structuredClone(lc), opts);
        if (!coordMap) continue; // blocked on purpose (deadlock-process)
        const expected = fromIssues(checkDiagramIntegrity(coordMap, lc).issues);
        expect([name, sequenceFlowDefects(lc, coordMap)]).toEqual([name, expected]);
        for (const codes of expected.values()) for (const c of codes) seen.add(c);
      }
    }
    expect(seen.size).toBeGreaterThan(0);
  }, 120000);

  test('names each of the three codes, several on one flow', () => {
    const lc = {
      nodes: [{ id: 'a', type: 'task' }, { id: 'b', type: 'task' }, { id: 'c', type: 'task' }],
      edges: [{ id: 'along', source: 'a', target: 'c' }, { id: 'through', source: 'a', target: 'c' }, { id: 'ok', source: 'b', target: 'c' }],
    };
    const coordMap = {
      coords: { a: { x: 0, y: 0, w: 100, h: 80 }, b: { x: 200, y: 0, w: 100, h: 80 }, c: { x: 400, y: 0, w: 100, h: 80 } },
      edgeCoords: {
        along: [{ x: 50, y: 0 }, { x: 150, y: 0 }, { x: 150, y: 120 }, { x: 450, y: 120 }, { x: 450, y: 80 }],
        through: [{ x: 0, y: 40 }, { x: 400, y: 40 }],
        ok: [{ x: 300, y: 40 }, { x: 400, y: 40 }],
      },
    };
    expect(sequenceFlowDefects(lc, coordMap)).toEqual(new Map([['along', new Set(['DI08'])], ['through', new Set(['DI09', 'DI11'])]]));
    expect(sequenceFlowDefects(lc, coordMap)).toEqual(fromIssues(checkDiagramIntegrity(coordMap, lc).issues));
  });
});
