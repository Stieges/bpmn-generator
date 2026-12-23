/**
 * `layout.reserveAttachedSpace`: what hangs off a node outside ELK's graph (its notes, the lower half of
 * its boundary events) gets room in the layout. Four parts, each with its own tests: the larger ELK box
 * (layout.js reserveAttachedSpace), the shape at the top of that box (coordinates.js), the flows ELK docks
 * at a corner of the shape moved along its side (edge-simplify.js centreCornerDocks) and the late re-route
 * of a boundary flow that runs along its host (repairRemainingFlowDefects). Without the key nothing changes.
 */
import { describe, test, expect } from '@jest/globals';
import { runPipeline } from './pipeline.js';
import { logicCoreToElk, runElkLayout } from './layout.js';
import { buildCoordinateMap, artifactSize, flattenProcessNodes, flattenProcessEdges } from './coordinates.js';
import { centreCornerDocks, repairRemainingFlowDefects } from './edge-simplify.js';
import { checkDiagramIntegrity } from './di-check.js';
import { SHAPE, ARTIFACT_GAP } from './constants.js';
import { buildStage } from '../../tests/support/stage-builder.mjs';
import { shapeOf } from '../bench/stage-matrix.mjs';

const VIEW = { view: 'probe', version: '1.0', layout: { reserveAttachedSpace: true } };
const CORNER_PX = 15; // config.json -> layout.bendRuleLimits.portCornerMarginPx

// Not structuredClone: its objects come from outside Jest's realm, and the view gate wants plain ones.
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const processesOf = (lc) => lc.pools ?? [lc];
const nodesOf = (lc) => processesOf(lc).flatMap((p) => flattenProcessNodes(p.nodes));
const edgesOf = (lc) => processesOf(lc).flatMap((p) => flattenProcessEdges(p));
const segs = (pts) => pts.slice(1).map((b, i) => [pts[i], b]);
const grown = (b, px) => ({ x: b.x - px, y: b.y - px, w: b.w + 2 * px, h: b.h + 2 * px });
const boxesMeet = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const segmentMeets = ([a, z], b) => Math.max(a.x, z.x) > b.x && Math.min(a.x, z.x) < b.x + b.w
  && Math.max(a.y, z.y) > b.y && Math.min(a.y, z.y) < b.y + b.h;

async function stage(row, variant, view) {
  const st = buildStage({ ...(typeof row === 'string' ? shapeOf(row) : row), variant });
  const r = await runPipeline(clone(st.model), { ...(st.catalog ? { catalog: st.catalog } : {}), ...(view ? { view: clone(view) } : {}) });
  return { lc: st.model, r, coords: r.coordMap.coords, routes: r.coordMap.edgeCoords, acceptanceView: st.acceptanceView };
}

/** `note>node` for every note closer than `px` to a flow node that is not its anchor (nor an event on it). */
function notesNearForeignNodes(lc, coords, px) {
  const nodes = nodesOf(lc);
  const anchorOf = new Map((lc.associations ?? []).map((a) => [a.source, a.target]));
  const out = [];
  for (const note of nodes.filter((n) => n.type === 'textAnnotation')) {
    for (const n of nodes) {
      if (n.type === 'textAnnotation' || n.isExpanded || !coords[n.id]) continue;
      if (n.id === anchorOf.get(note.id) || n.attachedTo === anchorOf.get(note.id)) continue;
      if (boxesMeet(coords[note.id], grown(coords[n.id], px))) out.push(`${note.id}>${n.id}`);
    }
  }
  return out;
}

/** Ends of sequence flows on a task that lie closer than CORNER_PX to one of its corners. */
function cornerDocks(lc, coords, routes) {
  const typeOf = new Map(nodesOf(lc).map((n) => [n.id, n]));
  const isBox = (id) => /task|activity|subprocess/i.test(typeOf.get(id)?.type ?? '');
  const out = [];
  for (const e of edgesOf(lc)) {
    for (const [id, p] of [[e.source, routes[e.id][0]], [e.target, routes[e.id].at(-1)]]) {
      if (!isBox(id)) continue;
      const b = coords[id];
      const onSide = Math.abs(p.x - b.x) < 0.6 || Math.abs(p.x - b.x - b.w) < 0.6;
      const d = onSide ? Math.min(p.y - b.y, b.y + b.h - p.y) : Math.min(p.x - b.x, b.x + b.w - p.x);
      if (d < CORNER_PX) out.push(`${e.id}@${id}`);
    }
  }
  return out;
}

/** Boundary flows with a segment on the top or bottom edge of their host for more than 5 px. */
function flowsAlongHost(lc, coords, routes) {
  const hostOf = new Map(nodesOf(lc).filter((n) => n.attachedTo).map((n) => [n.id, n.attachedTo]));
  return edgesOf(lc).filter((e) => {
    const h = coords[hostOf.get(e.source)];
    return h && segs(routes[e.id]).some(([a, b]) => Math.abs(a.y - b.y) <= 1
      && Math.min(Math.abs(a.y - h.y), Math.abs(a.y - h.y - h.h)) <= 1
      && Math.min(Math.max(a.x, b.x), h.x + h.w) - Math.max(Math.min(a.x, b.x), h.x) > 5);
  }).map((e) => e.id);
}

const note = (id, name) => ({ id, type: 'textAnnotation', name });
const LONG_NOTE = 'Bei Vormerkung zuerst die Reihenfolge der Anfragen prüfen';
/** Medium ausleihen: one task with two notes and a boundary event; `extra` nodes and edges on top. */
function lending({ nodes = [], edges = [], notes = [], associations = [] } = {}) {
  return {
    id: 'ausleihe', name: 'Ausleihe',
    nodes: [
      { id: 's', type: 'startEvent', name: 'Anfrage eingegangen' },
      { id: 't', type: 'userTask', name: 'Medium buchen' },
      { id: 'e', type: 'endEvent', name: 'Medium ausgeliehen' },
      ...nodes, ...notes,
    ],
    edges: [{ id: 'f1', source: 's', target: 't' }, { id: 'f2', source: 't', target: 'e' }, ...edges],
    associations,
  };
}
const elkNode = (g, id) => (g.id === id ? g : (g.children ?? []).map((c) => elkNode(c, id)).find(Boolean));

describe('the ELK box of an anchor', () => {
  const twoNotes = [note('n1', LONG_NOTE), note('n2', 'Gebühr erfassen')];
  const links = [{ id: 'a1', source: 'n1', target: 't' }, { id: 'a2', source: 't', target: 'n2' }];
  const stack = twoNotes.reduce((s, n) => s + artifactSize(n).h + ARTIFACT_GAP, 0);
  const failure = { id: 'b', type: 'boundaryEvent', marker: 'error', attachedTo: 't', name: 'Buchung fehlgeschlagen' };
  const box = (lc, opts = { reserveAttachedSpace: true }) => {
    const t = elkNode(logicCoreToElk(clone(lc), opts), 't');
    return { w: t.width, h: t.height };
  };

  test('is as wide as the widest note and longer by the whole note stack, whichever way the link points', () => {
    const lc = lending({ notes: twoNotes, associations: links });
    expect(box(lc, {})).toEqual({ w: SHAPE.userTask.w, h: SHAPE.userTask.h });
    expect(box(lc)).toEqual({ w: artifactSize(twoNotes[0]).w, h: SHAPE.userTask.h + stack });
  });

  test('takes the lower half of a boundary event, or the note stack when that is longer', () => {
    expect(box(lending({ nodes: [failure] }))).toEqual({ w: SHAPE.userTask.w, h: SHAPE.userTask.h + SHAPE.boundaryEvent.h / 2 });
    expect(box(lending({ nodes: [failure], notes: twoNotes, associations: links })).h).toBe(SHAPE.userTask.h + stack);
  });

  test('a note on the boundary event itself hangs below that event and is reserved at the host', () => {
    const lc = lending({ nodes: [failure], notes: [twoNotes[1]], associations: [{ id: 'a', source: 'n2', target: 'b' }] });
    expect(box(lc).h).toBe(SHAPE.userTask.h + SHAPE.boundaryEvent.h / 2 + artifactSize(twoNotes[1]).h + ARTIFACT_GAP);
  });

  test('beside another event on the host, that note sits off the middle and needs the wider box', () => {
    const wide = note('n', LONG_NOTE);
    const lc = lending({ nodes: [failure, { ...failure, id: 'b2' }], notes: [wide], associations: [{ id: 'a', source: 'n', target: 'b' }] });
    // two events: slots at one and two thirds of the edge, so the note's centre is a sixth of the width off
    expect(box(lc).w).toBeCloseTo(artifactSize(wide).w + SHAPE.userTask.w / 3, 6);
  });

  test('an artifact linked to another artifact counts for the step that one hangs below', () => {
    const lc = lending({ notes: twoNotes, associations: [links[0], { id: 'a', source: 'n2', target: 'n1' }] });
    expect(box(lc).h).toBe(SHAPE.userTask.h + stack);
  });

  test('a gateway keeps the label height it already has', () => {
    const lc = lending({ nodes: [{ id: 'g', type: 'exclusiveGateway', name: 'Vorgemerkt?' }], notes: [twoNotes[1]],
      associations: [{ id: 'a', source: 'n2', target: 'g' }] });
    const h = (opts) => elkNode(logicCoreToElk(clone(lc), opts), 'g');
    // half of the label height already lies below the diamond
    const labelBelow = (h({}).height - SHAPE.exclusiveGateway.h) / 2;
    expect(h({ reserveAttachedSpace: true }).height).toBe(h({}).height + artifactSize(twoNotes[1]).h + ARTIFACT_GAP - labelBelow);
  });

  test('without the key, or with false, the ELK graph is the same object tree', () => {
    const lc = lending({ nodes: [failure], notes: twoNotes, associations: links });
    const graph = (opts) => JSON.stringify(logicCoreToElk(clone(lc), opts));
    expect(graph({ reserveAttachedSpace: false })).toBe(graph({}));
    expect(graph({ reserveAttachedSpace: true })).not.toBe(graph({}));
  });

  test('the shape stays at the top of its box, its own size, centred over the note', async () => {
    const lc = lending({ notes: [twoNotes[0]], associations: [links[0]] });
    const { coords } = (await runPipeline(lc, { view: VIEW })).coordMap;
    expect(coords.t).toMatchObject({ w: SHAPE.userTask.w, h: SHAPE.userTask.h });
    expect(coords.n1.y).toBe(coords.t.y + coords.t.h + ARTIFACT_GAP);
    expect(coords.n1.x + coords.n1.w / 2).toBeCloseTo(coords.t.x + coords.t.w / 2, 6);
  });
});

describe('room for notes', () => {
  // In M10 and M21 two tasks of different ELK layers end up above each other. ELK's distance between nodes
  // holds within a layer only: 21 px are left there between the note and the task below it.
  test.each([['Z', 30], ['M21', 20], ['M10', 20]])('%s pooled: no note within %i px of a foreign flow node, no DI finding', async (row, px) => {
    const { lc, coords, r } = await stage(row, 'P', VIEW);
    expect(notesNearForeignNodes(lc, coords, px)).toEqual([]);
    expect(r.diagnostics.issues.map((i) => i.code)).toEqual([]);
  }, 60000);

  test('M21 without the key: notes do lie there', async () => {
    const { lc, coords, r } = await stage('M21', 'P');
    expect(notesNearForeignNodes(lc, coords, 30).length).toBeGreaterThan(0);
    expect(r.diagnostics.issues.some((i) => i.code === 'DI10')).toBe(true);
  }, 60000);
});

describe('room for boundary events, on the geometry before any repair pass', () => {
  // The E variant of M14 (format 1.x), ELK and buildCoordinateMap only.
  const hits = async (opts) => {
    const lc = clone(buildStage({ ...shapeOf('M14'), variant: 'E' }).model);
    const { coords, edgeCoords } = buildCoordinateMap(await runElkLayout(logicCoreToElk(lc, opts)), lc);
    return nodesOf(lc).filter((n) => n.attachedTo).flatMap((ev) => edgesOf(lc)
      .filter((e) => e.source !== ev.id && segs(edgeCoords[e.id]).some((s) => segmentMeets(s, grown(coords[ev.id], 4))))
      .map((e) => `${e.id}>${ev.id}`));
  };
  test('no foreign flow runs through a boundary event; without the key one does', async () => {
    expect(await hits({})).toContain('flow-gw-route-r2-gw-route-r2-merge>ev-fail-r1');
    expect(await hits({ reserveAttachedSpace: true })).toEqual([]);
  });
});

describe('docks', () => {
  test.each([['Z', 'P'], ['M21', 'P'], ['M10', 'P'], ['M14', 'E']])('%s %s: no flow ends within 15 px of a corner of a task', async (row, variant) => {
    const { lc, coords, routes } = await stage(row, variant, VIEW);
    expect(cornerDocks(lc, coords, routes)).toEqual([]);
  }, 60000);

  test('M21 without the correction would have some: the pass is what moves them', async () => {
    // ELK and the clip alone: the split's flows end on the lower corners of the annotated steps.
    const lc = clone(buildStage({ ...shapeOf('M21'), variant: 'P' }).model);
    const { coords, edgeCoords } = buildCoordinateMap(await runElkLayout(logicCoreToElk(lc, { reserveAttachedSpace: true })), lc);
    expect(cornerDocks(lc, coords, edgeCoords).length).toBeGreaterThan(0);
  });
});

describe('centreCornerDocks', () => {
  const task = (x, y) => ({ x, y, w: 100, h: 80 });
  const flow = (id, source, target) => ({ id, source, target });
  const run = (coords, routes, edges, opts) => centreCornerDocks(routes, coords, edges, new Set(), opts);
  const pts = (...xy) => xy.map(([x, y]) => ({ x, y }));
  const circle = { shapeOf: (id) => (id === 's' ? 'circle' : 'rect') };

  test('slides the end segment of a route that turns after it, without another bend', () => {
    const out = run({ a: task(0, 0), b: task(300, 200) }, { f: pts([100, 40], [200, 40], [200, 275], [300, 275]) }, [flow('f', 'a', 'b')]);
    expect(out.f).toEqual(pts([100, 40], [200, 40], [200, 240], [300, 240]));
  });

  test('slides a straight flow between two rectangles as a whole', () => {
    const out = run({ a: task(0, 0), b: task(300, 30) }, { f: pts([100, 72], [300, 72]) }, [flow('f', 'a', 'b')]);
    // both ends at least 15 px from a corner, as near to the middle of the source as the target allows
    expect(out.f).toEqual(pts([100, 45], [300, 45]));
  });

  test('steps in the segment when the other end is no rectangle, elsewhere than in the middle when that is blocked', () => {
    const coords = { s: { x: 0, y: 57, w: 36, h: 36 }, t: task(300, 0) };
    const routes = { f: pts([36, 75], [300, 75]) };
    expect(run(coords, routes, [flow('f', 's', 't')], circle).f).toEqual(pts([36, 75], [168, 75], [168, 40], [300, 40]));
    const blocked = { ...coords, x: { x: 130, y: -20, w: 80, h: 80 } };
    expect(run(blocked, routes, [flow('f', 's', 't')], circle).f).toEqual(pts([36, 75], [270, 75], [270, 40], [300, 40]));
  });

  test('replaces the leg the clip adds up to the corner itself', () => {
    const out = run({ s: { x: 0, y: 92, w: 36, h: 36 }, t: task(100, 0) }, { f: pts([36, 110], [100, 110], [100, 80]) }, [flow('f', 's', 't')], circle);
    expect(out.f).toEqual(pts([36, 110], [68, 110], [68, 40], [100, 40]));
  });

  test('keeps 10 px to another dock on that side', () => {
    const coords = { a: task(0, 0), b: task(300, 200), c: task(0, 300) };
    const routes = { g: pts([100, 340], [150, 340], [150, 240], [300, 240]), f: pts([100, 40], [200, 40], [200, 275], [300, 275]) };
    const out = run(coords, routes, [flow('g', 'c', 'b'), flow('f', 'a', 'b')]);
    expect(out.g).toBe(routes.g);
    expect(out.f.at(-1)).toEqual({ x: 300, y: 230 });
  });

  test('leaves a flow alone rather than cross another, run through a shape or an artifact, or lie on a flow', () => {
    const coords = { a: task(0, 0), b: task(300, 200) };
    const routes = { f: pts([100, 40], [200, 40], [200, 275], [300, 275]) };
    const edges = [flow('f', 'a', 'b')];
    expect(run(coords, routes, edges)).not.toBe(routes);
    // no crossing at the middle, but 50 px of it 1 px beside another flow: the next height is taken
    const on = { ...routes, g: pts([230, 241], [280, 241]) };
    const beside = run({ ...coords, c: task(1000, 0), d: task(1000, 1000) }, on, [...edges, flow('g', 'c', 'd')]);
    expect(beside.f.at(-1)).toEqual({ x: 300, y: 235 });
    const wall = { x: 220, y: 100, w: 75, h: 168 };
    expect(run({ ...coords, wall }, routes, edges)).toBe(routes);
    expect(run({ ...coords, wall }, routes, edges, { isFlowNode: (id) => id !== 'wall' })).toBe(routes);
    const across = { ...routes, g: pts([285, 0], [285, 268]) };
    expect(run({ ...coords, c: task(200, -80), d: task(1000, 1000) }, across, [...edges, flow('g', 'c', 'd')])).toBe(across);
  });

  test('a dock 15 px from the corner stays, and the map with it', () => {
    const routes = { f: pts([100, 40], [200, 40], [200, 265], [300, 265]) };
    expect(run({ a: task(0, 0), b: task(300, 200) }, routes, [flow('f', 'a', 'b')])).toBe(routes);
  });
});

describe('boundary flows along their host', () => {
  test.each([['Z', 'P'], ['Z', 'S'], ['M10', 'P']])('%s %s: none left with the key, some without', async (row, variant) => {
    const { mergeLaneView } = buildStage({ ...shapeOf(row), variant });
    const off = await stage(row, variant, mergeLaneView);
    expect(flowsAlongHost(off.lc, off.coords, off.routes).length).toBeGreaterThan(0);
    const on = await stage(row, variant, off.acceptanceView);
    expect(flowsAlongHost(on.lc, on.coords, on.routes)).toEqual([]);
    expect(on.r.diagnostics.issues).toEqual([]);
  }, 120000);

  test.each([['Z', 'P'], ['M21', 'P'], ['M10', 'P']])('%s %s: the new route does not run along its target either, and ends with a full leg', async (row, variant) => {
    const { lc, coords, routes } = await stage(row, variant, VIEW);
    const events = new Set(nodesOf(lc).filter((n) => n.attachedTo).map((n) => n.id));
    const flows = edgesOf(lc).filter((e) => events.has(e.source));
    expect(flows.length).toBeGreaterThan(0);
    for (const e of flows) {
      const t = coords[e.target], [a, b] = segs(routes[e.id]).at(-1);
      expect(Math.abs(a.x - b.x) + Math.abs(a.y - b.y)).toBeGreaterThanOrEqual(CORNER_PX);
      for (const [p, q] of segs(routes[e.id])) {
        const along = p.y === q.y && Math.min(Math.abs(p.y - t.y), Math.abs(p.y - t.y - t.h)) <= 1
          && Math.min(Math.max(p.x, q.x), t.x + t.w) - Math.max(Math.min(p.x, q.x), t.x) > 5;
        expect([e.id, along]).toEqual([e.id, false]);
      }
    }
  }, 60000);

  test('Z P: the new route does not cross the other flow into the same merge gateway', async () => {
    const { routes } = await stage('Z', 'P', VIEW);
    const other = segs(routes['flow-gw-route-r1-gw-route-r1-merge']);
    const within = (v, a, b) => v > Math.min(a, b) && v < Math.max(a, b);
    const crossed = segs(routes['flow-ev-fail-r1-gw-route-r1-merge']).filter(([a, b]) => other.some(([c, d]) => (a.x === b.x
      ? c.y === d.y && within(a.x, c.x, d.x) && within(c.y, a.y, b.y)
      : c.x === d.x && within(c.x, a.x, b.x) && within(a.y, c.y, d.y))));
    expect(crossed).toEqual([]);
  }, 60000);

  test('inside a container a re-route that would leave it is refused', () => {
    const repair = (h) => {
      const coords = { sub: { x: 0, y: 0, w: 450, h }, c1: { x: 100, y: 100, w: 100, h: 80 }, ev: { x: 132, y: 162, w: 36, h: 36 }, c2: { x: 300, y: 60, w: 100, h: 80 } };
      const routes = { f: [{ x: 168, y: 180 }, { x: 250, y: 180 }, { x: 250, y: 100 }, { x: 300, y: 100 }] };
      const out = repairRemainingFlowDefects(routes, coords, [{ id: 'f', source: 'ev', target: 'c2' }], new Set(), {
        shapeOf: (id) => (id === 'ev' ? 'circle' : 'rect'), fixedEndpoints: new Set(['ev']), hostOf: new Map([['ev', 'c1']]), hostRuns: true });
      return out === routes ? null : out.f;
    };
    expect(repair(203)).toBeNull();
    expect(repair(300)[0]).toEqual({ x: 150, y: 198 });
  });

  test('M14 E: the new leg below the event does not lie on the flow that passes there', async () => {
    const { lc, routes } = await stage('M14', 'E', VIEW);
    const legs = segs(routes['flow-ev-fail-r2-gw-route-r2-merge']).filter(([a, b]) => a.y === b.y);
    const others = edgesOf(lc).filter((e) => !/r2/.test(e.id)).flatMap((e) => segs(routes[e.id])).filter(([a, b]) => a.y === b.y);
    const close = legs.flatMap(([a, b]) => others.filter(([c, d]) => Math.abs(a.y - c.y) < 4
      && Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) > Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x))));
    expect(close).toEqual([]);
  }, 60000);
});

describe('inside an expanded subprocess', () => {
  const model = () => lending({
    nodes: [{
      id: 'sub', type: 'subProcess', name: 'Fernleihe abwickeln', isExpanded: true,
      nodes: [
        { id: 'cs', type: 'startEvent', name: 'Bestellt' },
        { id: 'cg', type: 'exclusiveGateway', name: 'Lieferbar?' },
        { id: 'c1', type: 'serviceTask', name: 'Medium anfordern' },
        { id: 'c2', type: 'userTask', name: 'Medium anmahnen' },
        { id: 'cb', type: 'boundaryEvent', marker: 'error', attachedTo: 'c1', name: 'Anforderung fehlgeschlagen' },
        { id: 'cm', type: 'exclusiveGateway' },
        { id: 'ce', type: 'endEvent', name: 'Geliefert' },
        note('cn1', LONG_NOTE), note('cn2', LONG_NOTE), note('cn3', 'Frist beachten'), note('free', 'Ohne Bezug'),
      ],
      edges: [
        { id: 'c-f1', source: 'cs', target: 'cg' }, { id: 'c-f2', source: 'cg', target: 'c1', label: 'ja' },
        { id: 'c-f3', source: 'cg', target: 'c2', label: 'nein' }, { id: 'c-f4', source: 'cb', target: 'c2' },
        { id: 'c-f5', source: 'c1', target: 'cm' }, { id: 'c-f6', source: 'c2', target: 'cm' }, { id: 'c-f7', source: 'cm', target: 'ce' },
      ],
    }],
    edges: [{ id: 'f3', source: 't', target: 'sub' }, { id: 'f4', source: 'sub', target: 'e' }],
    notes: [note('out', 'Nur für Mitglieder')],
    associations: [
      { id: 'a1', source: 'cn1', target: 'c2' }, { id: 'a2', source: 'cn2', target: 'c2' },
      { id: 'a3', source: 'cn3', target: 'cb' }, { id: 'a4', source: 'out', target: 'sub' },
    ],
  });

  test('children, their notes and their flows stay inside the container: no DI finding', async () => {
    const lc = model();
    const r = await runPipeline(clone(lc), { view: VIEW });
    expect(r.diagnostics.issues).toEqual([]);
    const { coords, edgeCoords } = r.coordMap;
    const { x, y, w, h } = coords.sub;
    for (const e of lc.nodes.find((n) => n.id === 'sub').edges) {
      for (const p of edgeCoords[e.id]) expect(p.x >= x && p.x <= x + w && p.y >= y && p.y <= y + h).toBe(true);
    }
    // the note on the container itself hangs below it, in the room reserved there
    expect(coords.out.y).toBe(y + h + ARTIFACT_GAP);
    expect(cornerDocks(lc, coords, edgeCoords)).toEqual([]);
  });

  test('the container grows by what hangs below it, and keeps its band for the artifacts nothing else reserves', async () => {
    const lc = model();
    const without = model();
    without.associations.pop();
    without.nodes = without.nodes.filter((n) => n.id !== 'out');
    const laid = async (m) => {
      const copy = clone(m);
      const elk = await runElkLayout(logicCoreToElk(copy, { reserveAttachedSpace: true }));
      return { elk: elkNode(elk, 'sub'), shape: buildCoordinateMap(elk, copy).coords.sub };
    };
    const a = await laid(lc), b = await laid(without);
    const stack = artifactSize(lc.nodes.find((n) => n.id === 'out')).h + ARTIFACT_GAP;
    expect(a.elk.height).toBe(b.elk.height + stack);
    expect(a.shape.h).toBe(b.shape.h);
    // cn1, cn2 (at c2) and cn3 (at the boundary event) are reserved there; only `free` is left for the band
    expect(a.elk._artifactReserve).toBe(artifactSize(note('free', 'Ohne Bezug')).h + ARTIFACT_GAP);
  });

  test('flows of a child end on its shape, not on the edge of the longer box', async () => {
    const akte = (id) => ({ id, type: 'dataObjectReference', name: 'Akte' });
    const lc = lending({
      nodes: [{
        id: 'sub', type: 'subProcess', name: 'Fernleihe abwickeln', isExpanded: true,
        nodes: [
          { id: 'cg', type: 'parallelGateway' }, { id: 'c1', type: 'task', name: 'Medium suchen' }, { id: 'c2', type: 'task', name: 'Frist setzen' },
          { id: 'c3', type: 'task', name: 'Medium anfordern' }, akte('d1'), akte('d2'), akte('d3'),
        ],
        edges: [{ id: 'k1', source: 'cg', target: 'c1' }, { id: 'k2', source: 'cg', target: 'c2' }, { id: 'k3', source: 'c1', target: 'c3' }, { id: 'k4', source: 'c2', target: 'c3' }],
      }],
      associations: ['d1', 'd2', 'd3'].map((d) => ({ id: `a-${d}`, source: d, target: 'c3' })),
    });
    const { coords, edgeCoords } = buildCoordinateMap(await runElkLayout(logicCoreToElk(lc, { reserveAttachedSpace: true })), lc);
    for (const id of ['k3', 'k4']) {
      const end = edgeCoords[id].at(-1);
      expect(end.y).toBeGreaterThanOrEqual(coords.c3.y);
      expect(end.y).toBeLessThanOrEqual(coords.c3.y + coords.c3.h);
    }
  });

  test('the late repair reaches a boundary flow of a child', async () => {
    const lc = model();
    const off = (await runPipeline(clone(lc))).coordMap;
    expect(flowsAlongHost(lc, off.coords, off.edgeCoords)).toEqual(['c-f4']);
    const on = (await runPipeline(clone(lc), { view: VIEW })).coordMap;
    expect(flowsAlongHost(lc, on.coords, on.edgeCoords)).toEqual([]);
    expect(checkDiagramIntegrity(lc, on).issues).toEqual([]);
  });
});

describe('the switch', () => {
  test('false is the output without a view, true changes it, an option of the call wins, two runs agree', async () => {
    const { model } = buildStage({ ...shapeOf('M14'), variant: 'E' });
    const xml = async (opts) => (await runPipeline(clone(model), opts)).bpmnXml;
    const plain = await xml();
    const on = await xml({ view: VIEW });
    expect(on).not.toBe(plain);
    expect(await xml({ view: VIEW })).toBe(on);
    expect(await xml({ view: { ...VIEW, layout: { reserveAttachedSpace: false } } })).toBe(plain);
    expect(await xml({ view: VIEW, reserveAttachedSpace: false })).toBe(plain);
    expect(await xml({ reserveAttachedSpace: true })).toBe(on);
  }, 60000);
});
