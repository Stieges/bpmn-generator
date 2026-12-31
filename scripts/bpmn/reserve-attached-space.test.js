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
import { buildCoordinateMap, artifactSize, flattenProcessNodes, flattenProcessEdges, edgeLabelBox, labelHitsRoute } from './coordinates.js';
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

  test('two artifacts linked only to each other hang on no step: nothing is reserved, and the walk ends', () => {
    const ring = lending({ notes: twoNotes, associations: [{ id: 'a', source: 'n1', target: 'n2' }, { id: 'b', source: 'n2', target: 'n1' }] });
    expect(box(ring)).toEqual({ w: SHAPE.userTask.w, h: SHAPE.userTask.h });
  });

  test('derived data references keep their own row: no height for them, and a wider note widens the box around it', () => {
    const refs = ['d1', 'd2', 'd3'].map((id) => ({ id, type: 'dataObjectReference', name: 'Akte', _dataRef: true }));
    const toStep = refs.map((d) => ({ id: `a-${d.id}`, source: 't', target: d.id, _access: 'write' }));
    const node = (lc, opts = { reserveAttachedSpace: true }) => elkNode(logicCoreToElk(clone(lc), opts), 't');
    const row = lending({ notes: refs, associations: toStep });
    const plain = node(row, {});
    expect(plain._dataPadX).toBeGreaterThan(0);
    expect(node(row)).toMatchObject({ width: plain.width, height: plain.height, _dataPadX: plain._dataPadX });
    // a note wider than that row: the shape stays in the middle of the box
    const both = node(lending({ notes: [...refs.slice(0, 2), note('n', LONG_NOTE)], associations: [...toStep.slice(0, 2), { id: 'a', source: 'n', target: 't' }] }));
    expect(both.width).toBe(artifactSize(note('n', LONG_NOTE)).w);
    expect(both._dataPadX).toBeCloseTo((both.width - SHAPE.userTask.w) / 2, 6);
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

describe('fan-out of an exclusive gateway', () => {
  // The first branch carries a wide note, so its shape sits further right in its box than the others.
  const fan = (head, extra = {}) => ({
    id: 'ausleihe', name: 'Ausleihe',
    nodes: [
      { id: 's', type: 'startEvent', name: 'Anfrage' }, { id: 'g', type: 'exclusiveGateway', name: 'Welcher Fall?' },
      { id: 'a', type: 'userTask', name: 'Medium buchen' }, { id: 'b', type: 'userTask', name: 'Gebühr erfassen' }, head,
      { id: 'j', type: 'exclusiveGateway' }, { id: 'e', type: 'endEvent', name: 'Fertig' }, note('n', LONG_NOTE), ...(extra.nodes ?? []),
    ],
    edges: [
      { id: 'f0', source: 's', target: 'g' }, ...['a', 'b', 'c'].flatMap((id) => [
        { id: `g-${id}`, source: 'g', target: id, label: id }, { id: `${id}-j`, source: id, target: 'j' }]),
      { id: 'f7', source: 'j', target: 'e' }, ...(extra.edges ?? []),
    ],
    associations: [{ id: 'as', source: 'n', target: 'a' }, ...(extra.associations ?? [])],
  });
  const task = { id: 'c', type: 'userTask', name: 'Fernleihe' };
  const centre = (b) => b.x + b.w / 2;
  const laid = async (lc) => {
    const r = await runPipeline(clone(lc), { view: VIEW });
    expect(r.diagnostics.issues).toEqual([]);
    return r.coordMap;
  };

  test('an expanded subprocess keeps its children', async () => {
    const { coords, edgeCoords } = await laid(fan({
      id: 'c', type: 'subProcess', name: 'Fernleihe', isExpanded: true,
      nodes: [{ id: 'cs', type: 'startEvent', name: 'Los' }, { id: 'ct', type: 'task', name: 'Bestellen' }, { id: 'ce', type: 'endEvent', name: 'Da' }],
      edges: [{ id: 'k1', source: 'cs', target: 'ct' }, { id: 'k2', source: 'ct', target: 'ce' }],
    }));
    for (const id of ['cs', 'ct', 'ce']) {
      expect(coords[id].x).toBeGreaterThan(coords.c.x);
      expect(coords[id].x + coords[id].w).toBeLessThan(coords.c.x + coords.c.w);
    }
    expect(edgeCoords['g-c'].at(-1).x).toBeCloseTo(coords.c.x, 6);
    expect(edgeCoords['c-j'][0].x).toBeCloseTo(coords.c.x + coords.c.w, 6);
  });

  test('a branch keeps its boundary event and its note', async () => {
    const ev = await laid(fan(task, { nodes: [{ id: 'ev', type: 'boundaryEvent', marker: 'error', attachedTo: 'c', name: 'Fehler' }, { id: 'x', type: 'endEvent', name: 'Abbruch' }],
      edges: [{ id: 'f8', source: 'ev', target: 'x' }] }));
    expect(centre(ev.coords.ev)).toBeCloseTo(centre(ev.coords.c), 6);
    const second = await laid(fan(task, { nodes: [note('n2', 'Frist')], associations: [{ id: 'as2', source: 'n2', target: 'c' }] }));
    expect(centre(second.coords.n2)).toBeCloseTo(centre(second.coords.c), 6);
    expect(centre(second.coords.n)).toBeCloseTo(centre(second.coords.a), 6);
  });

  // No wide note here: two branches of different length, whose second one ELK puts 20 px further left.
  const uneven = ({ b = { id: 'b', type: 'userTask', name: 'Absagen' }, nodes = [], edges = [] } = {}) => ({
    id: 'ausleihe', name: 'Ausleihe',
    nodes: [
      { id: 's', type: 'startEvent', name: 'Anfrage' }, { id: 'g', type: 'exclusiveGateway', name: 'Welcher Fall?' },
      { id: 'a', type: 'userTask', name: 'Buchen' }, { id: 'j', type: 'exclusiveGateway' }, { id: 'k', type: 'userTask', name: 'Ausgeben' }, b,
      { id: 'e', type: 'endEvent', name: 'Fertig' }, { id: 'x', type: 'endEvent', name: 'Abgesagt' }, ...nodes,
    ],
    edges: [...[['s', 'g'], ['g', 'j', 'sofort'], ['g', 'a', 'buchen'], ['a', 'j'], ['g', 'b', 'nein'], ['j', 'k'], ['k', 'e'], ['b', 'x']], ...edges]
      .map(([source, target, label]) => ({ id: `${source}-${target}`, source, target, ...(label ? { label } : {}) })),
  });
  const event = (attachedTo) => ({ nodes: [{ id: 'ev', type: 'boundaryEvent', marker: 'error', attachedTo, name: 'Fehler' }, { id: 'ex', type: 'endEvent', name: 'Abbruch' }], edges: [['ev', 'ex']] });

  test('where nothing is attached the branches are aligned as without the key', async () => {
    const { coords } = await laid(uneven());
    expect(coords).toEqual((await runPipeline(uneven())).coordMap.coords);
    expect(coords.b.x).toBeCloseTo(coords.a.x, 6);
  });

  test('children or a boundary event alone are enough to keep the places', async () => {
    const sub = await laid(uneven({ b: { id: 'b', type: 'subProcess', name: 'Fernleihe', isExpanded: true,
      nodes: [{ id: 'cs', type: 'startEvent', name: 'Los' }, { id: 'ce', type: 'endEvent', name: 'Da' }], edges: [{ id: 'k1', source: 'cs', target: 'ce' }] } }));
    expect((sub.coords.cs.x + sub.coords.ce.x + sub.coords.ce.w) / 2).toBeCloseTo(centre(sub.coords.b), 6);
    const ev = await laid(uneven(event('b')));
    expect(centre(ev.coords.ev)).toBeCloseTo(centre(ev.coords.b), 6);
  });

  test('a boundary event on a node behind the branches counts too', async () => {
    const lc = uneven(event('u'));
    const task = (id, name) => ({ id, type: 'userTask', name });
    lc.nodes = [...lc.nodes.filter((n) => !['j', 'k', 'x'].includes(n.id)), ...[['c', 'Verlängern'], ['u', 'Ausgeben'], ['v', 'Mahnen'], ['w', 'Melden'], ['z', 'Ablegen']].map(([id, name]) => task(id, name))];
    lc.edges = [['s', 'g'], ['g', 'a', '1'], ['g', 'b', '2'], ['g', 'c', '3'], ['a', 'u'], ['b', 'v'], ['c', 'w'], ['u', 'z'], ['z', 'w'], ['v', 'w'], ['w', 'e'], ['ev', 'ex']]
      .map(([source, target, label]) => ({ id: `${source}-${target}`, source, target, ...(label ? { label } : {}) }));
    const { coords } = await laid(lc);
    expect(centre(coords.ev)).toBeCloseTo(centre(coords.u), 6);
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

  test('does not cross a flow of its own nodes, nor dock beside another one at the far end', () => {
    // g comes from the same task and ends just above f: at the middle of b the two would cross
    const coords = { a: task(0, 0), b: task(300, 200), c: { x: 240, y: 258, w: 20, h: 10 } };
    const routes = { f: pts([100, 40], [200, 40], [200, 275], [300, 275]), g: pts([50, 0], [50, -30], [250, -30], [250, 258]) };
    const out = run(coords, routes, [flow('f', 'a', 'b'), flow('g', 'a', 'c')]);
    // so it only steps up behind g
    expect(out.f).toEqual(pts([100, 40], [200, 40], [200, 275], [270, 275], [270, 240], [300, 240]));
    // a straight flow that slides as a whole: 45 is taken at b
    const straight = { f: pts([100, 72], [300, 72]), h: pts([200, 300], [250, 300], [250, 47], [300, 47]) };
    const both = run({ a: task(0, 0), b: task(300, 30), c: task(100, 260) }, straight, [flow('f', 'a', 'b'), flow('h', 'c', 'b')]);
    expect(Math.abs(both.f.at(-1).y - both.h.at(-1).y)).toBeGreaterThanOrEqual(10);
  });

  test('a flow blocked by one that moves later gets its turn in the next pass', () => {
    // f1 may not lie on f2 (y 240); f2 leaves that height only after f1 was looked at
    const coords = { a: task(0, 0), b: task(300, 200), c: task(0, 400) };
    const routes = {
      f1: pts([100, 40], [200, 40], [200, 275], [300, 275]),
      f2: pts([100, 440], [240, 440], [240, 278], [300, 278]),
    };
    const out = run(coords, routes, [flow('f1', 'a', 'b'), flow('f2', 'c', 'b')]);
    for (const id of ['f1', 'f2']) expect(280 - out[id].at(-1).y).toBeGreaterThanOrEqual(CORNER_PX);
  });

  test('a loop whose flows make room for each other only one after the other leaves no corner dock', async () => {
    const lc = {
      id: 'p', name: 'Ausleihe',
      nodes: [
        { id: 's', type: 'startEvent', name: 'Anfrage' }, { id: 'j', type: 'exclusiveGateway' }, { id: 't', type: 'subProcess', name: 'Fernleihe' },
        { id: 'l', type: 'exclusiveGateway', name: 'Nochmal?' }, { id: 'e', type: 'endEvent', name: 'Fertig' },
        { id: 'ev', type: 'boundaryEvent', marker: 'error', attachedTo: 't', name: 'Buchung fehlgeschlagen' }, { id: 'h', type: 'userTask', name: 'Nacharbeit' },
        note('n', 'Sehr lange Anmerkung zur Ausleihe, die über mehrere Zeilen läuft und am Ende noch einmal alle Bedingungen nennt, die gelten müssen'),
      ],
      edges: [{ id: 'f1', source: 't', target: 'j' }, { id: 'f2', source: 'j', target: 'l' }, { id: 'f3', source: 'l', target: 't', label: 'ja' },
        { id: 'f4', source: 'h', target: 'j' }, { id: 'f5', source: 'ev', target: 'h' }],
      associations: [{ id: 'a', source: 'ev', target: 'n' }],
    };
    const { coords, edgeCoords } = (await runPipeline(clone(lc), { view: VIEW })).coordMap;
    expect(cornerDocks(lc, coords, edgeCoords)).toEqual([]);
  });

  test('a flow in and a flow out on one point part, on a side and on the top edge', () => {
    const coords = { m: task(0, 0), t: task(300, 300), z: task(600, 0) };
    const edges = [flow('in', 'm', 't'), flow('out', 't', 'z')];
    const right = run(coords, { in: pts([100, 40], [450, 40], [450, 340], [400, 340]), out: pts([400, 340], [640, 340], [640, 80]) }, edges);
    expect(Math.abs(right.in.at(-1).y - right.out[0].y)).toBeGreaterThanOrEqual(10);
    const top = run(coords, { in: pts([100, 40], [350, 40], [350, 300]), out: pts([350, 300], [350, 60], [600, 60]) }, edges);
    expect(Math.abs(top.in.at(-1).x - top.out[0].x)).toBeGreaterThanOrEqual(10);
    expect(top.in.at(-1).y).toBe(300);
    // two flows into one point read as a merge and stay
    const merge = { in: pts([100, 40], [350, 40], [350, 300]), two: pts([600, 40], [350, 40], [350, 300]) };
    expect(run(coords, merge, [flow('in', 'm', 't'), flow('two', 'z', 't')])).toBe(merge);
  });

  test('of a flow in and a flow out on one point, the one with room moves', () => {
    // two shapes close above and below the flow out: neither a slide nor a step fits between them
    const coords = { m: task(0, 0), t: task(300, 300), e: { x: 700, y: 322, w: 36, h: 36 }, above: { x: 420, y: 255, w: 250, h: 80 }, below: { x: 420, y: 345, w: 250, h: 80 } };
    const routes = { in: pts([100, 40], [415, 40], [415, 340], [400, 340]), out: pts([400, 340], [700, 340]) };
    const out = run(coords, routes, [flow('in', 'm', 't'), flow('out', 't', 'e')], { shapeOf: (id) => (id === 'e' ? 'circle' : 'rect') });
    expect(out.out).toBe(routes.out);
    expect(Math.abs(out.in.at(-1).y - 340)).toBeGreaterThanOrEqual(10);
    // and the other way round
    const back = { in: [...routes.out].reverse(), out: [...routes.in].reverse() };
    const turned = run(coords, back, [flow('in', 'e', 't'), flow('out', 't', 'm')], { shapeOf: (id) => (id === 'e' ? 'circle' : 'rect') });
    expect(turned.in).toBe(back.in);
    expect(Math.abs(turned.out[0].y - 340)).toBeGreaterThanOrEqual(10);
  });

  test('Z in system view: no task is entered where it is left', async () => {
    const { lc, routes } = await stage('Z', 'S', buildStage({ ...shapeOf('Z'), variant: 'S' }).acceptanceView);
    const gateways = new Set(nodesOf(lc).filter((n) => /Gateway/.test(n.type)).map((n) => n.id));
    const shared = edgesOf(lc).flatMap((i) => edgesOf(lc).filter((o) => o.source === i.target && !gateways.has(i.target)
      && Math.hypot(routes[i.id].at(-1).x - routes[o.id][0].x, routes[i.id].at(-1).y - routes[o.id][0].y) < 1).map((o) => `${i.id}|${o.id}`));
    expect(shared).toEqual([]);
  }, 60000);

  test('the label of another flow leaves the line of a flow that moved', async () => {
    const lc = {
      pools: [
        {
          id: 'ausleihe', name: 'Ausleihe',
          nodes: [
            { id: 's', type: 'startEvent', name: 'Anfrage eingegangen' }, { id: 'g', type: 'exclusiveGateway', name: 'Medium vorhanden?' },
            { id: 'c', type: 'subProcess', name: 'Fernleihe' }, { id: 't1', type: 'manualTask', name: 'Medium buchen' },
            { id: 't2', type: 'manualTask', name: 'Prüfen' }, { id: 'j', type: 'exclusiveGateway' }, { id: 'e', type: 'endEvent', name: 'Fertig' },
            note('n', 'Gebühr erfassen'), { id: 'd', type: 'dataObjectReference', name: 'A' },
          ],
          edges: [
            { id: 'f1', source: 's', target: 'g' }, { id: 'f2', source: 'g', target: 'c', label: 'Fall 0' }, { id: 'f3', source: 'c', target: 't1' },
            { id: 'f4', source: 't1', target: 'j' }, { id: 'f5', source: 'g', target: 't2', label: 'Fall 1' }, { id: 'f6', source: 't2', target: 'j' },
          ],
        },
        { id: 'magazin', name: 'Magazin', lanes: [{ id: 'm', name: 'Ausgabe' }], nodes: [{ id: 'ms', type: 'startEvent', lane: 'm' }, { id: 'me', type: 'endEvent', lane: 'm' }], edges: [] },
      ],
      associations: [{ id: 'a1', source: 't2', target: 'n' }, { id: 'a2', source: 'd', target: 'g' }],
    };
    const { edgeLabels, edgeCoords } = (await runPipeline(clone(lc), { view: VIEW })).coordMap;
    for (const id of ['f2', 'f5']) {
      const crossed = lc.pools[0].edges.filter((e) => labelHitsRoute(edgeLabelBox(edgeLabels[id]), edgeCoords[e.id]));
      expect([id, crossed.map((e) => e.id)]).toEqual([id, []]);
    }
  });

  test('a label the moved flow would leave under a line gets another place, inside a subprocess too', async () => {
    const long = 'Bei Vormerkung zuerst die Reihenfolge der Anfragen prüfen';
    const lc = {
      id: 'p', name: 'Ausleihe',
      nodes: [{ id: 's', type: 'startEvent', name: 'Anfrage' }, { id: 'e', type: 'endEvent', name: 'Fertig' }, {
        id: 'sub', type: 'subProcess', name: 'Fernleihe', isExpanded: true,
        nodes: [
          { id: 'd1', type: 'dataObjectReference', name: long }, { id: 'd2', type: 'dataStoreReference', name: long }, { id: 'cs', type: 'startEvent', name: 'Start eingegangen' },
          { id: 'g', type: 'exclusiveGateway', name: 'Medium vorhanden?' }, { id: 'j', type: 'exclusiveGateway' }, { id: 't1', type: 'userTask', name: 'Gebühr erfassen und Beleg an die Ausleihe geben' },
          { id: 't2', type: 'subProcess', name: 'Zugeklappt' }, { id: 't3', type: 'manualTask', name: 'Medium buchen' }, { id: 'ce', type: 'endEvent', name: 'Fertig' },
        ],
        edges: [{ id: 'k1', source: 'cs', target: 'g' }, { id: 'k2', source: 'g', target: 't1', label: 'Fall 0' }, { id: 'k3', source: 't1', target: 't2' },
          { id: 'k4', source: 't2', target: 'j' }, { id: 'k5', source: 'g', target: 't3', label: 'Fall 1' }, { id: 'k6', source: 't3', target: 'j' }],
      }],
      edges: [], associations: [{ id: 'a1', source: 'd1', target: 't3' }, { id: 'a2', source: 'd2', target: 'g' }],
    };
    const { edgeLabels, edgeCoords } = (await runPipeline(clone(lc), { view: VIEW })).coordMap;
    for (const id of ['k2', 'k5']) {
      const crossed = edgesOf(lc).filter((e) => labelHitsRoute(edgeLabelBox(edgeLabels[id]), edgeCoords[e.id]));
      expect([id, crossed.map((e) => e.id)]).toEqual([id, []]);
    }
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

  test('no re-route through a note: another way is taken, and without one the flow stays along the host', () => {
    const repair = (box) => {
      const coords = { h: { x: 0, y: 0, w: 100, h: 80 }, ev: { x: 32, y: 62, w: 36, h: 36 }, t: { x: 300, y: 200, w: 100, h: 80 }, n: box };
      const routes = { f: [{ x: 68, y: 80 }, { x: 350, y: 80 }, { x: 350, y: 200 }] };
      const out = repairRemainingFlowDefects(routes, coords, [{ id: 'f', source: 'ev', target: 't' }], new Set(), {
        shapeOf: (id) => (id === 'ev' ? 'circle' : 'rect'), isFlowNode: (id) => id !== 'n', fixedEndpoints: new Set(['ev']), hostOf: new Map([['ev', 'h']]), hostRuns: true });
      return out === routes ? null : out.f;
    };
    const through = (pts, b) => segs(pts).some((sg) => segmentMeets(sg, b));
    // right below the event: every way out leads through it
    expect(repair({ x: -40, y: 95, w: 180, h: 60 })).toBeNull();
    // further down, across the straight way to the target: around it
    const note2 = { x: 20, y: 130, w: 120, h: 130 };
    const out = repair(note2);
    expect(out[0]).toEqual({ x: 50, y: 98 });
    expect(through(out, note2)).toBe(false);
  });

  const laidOut = async (nodes, edges, associations) => {
    const lc = { id: 'p', name: 'Ausleihe', nodes: [{ id: 's', type: 'startEvent', name: 'Start eingegangen' }, ...nodes], edges, associations };
    return { lc, ...(await runPipeline(clone(lc), { view: VIEW })).coordMap };
  };
  const event = (id, attachedTo, name, marker = 'error') => ({ id, type: 'boundaryEvent', marker, attachedTo, name });

  test('a way around the note is searched for when the usual search finds only ways through it', async () => {
    const { lc, coords, edgeCoords } = await laidOut(
      [{ id: 't', type: 'sendTask', name: 'Medium buchen' }, event('ev', 't', 'Fehler', 'message'), { id: 'x', type: 'endEvent', name: 'Abbruch' }, note('n', LONG_NOTE)],
      [{ id: 'f', source: 'ev', target: 'x' }], [{ id: 'a', source: 'n', target: 'x' }]);
    expect(flowsAlongHost(lc, coords, edgeCoords)).toEqual([]);
    expect(segs(edgeCoords.f).some((sg) => segmentMeets(sg, coords.n))).toBe(false);
  });

  test('a flow with a DI finding does not go through an artifact either where a way around it exists', async () => {
    const { coords, edgeCoords } = await laidOut(
      [{ id: 'j', type: 'exclusiveGateway' }, { id: 't', type: 'userTask', name: 'Gebühr erfassen und Beleg an die Ausleihe geben' }, { id: 'e', type: 'endEvent', name: 'Fertig' },
        event('b1', 't', 'Buchung fehlgeschlagen', 'timer'), event('b2', 't', 'Fehler', 'timer'), { id: 'd', type: 'dataStoreReference', name: 'Gebühr erfassen' }],
      [{ id: 'f1', source: 'b1', target: 'j' }, { id: 'f2', source: 'b2', target: 'j' }], [{ id: 'a', source: 't', target: 'd' }]);
    for (const id of ['f1', 'f2']) expect([id, segs(edgeCoords[id]).some((sg) => segmentMeets(sg, coords.d))]).toEqual([id, false]);
  });

  test('of two ways the one that does not cross another flow into the same gateway is taken', async () => {
    const { edgeCoords } = await laidOut(
      [{ id: 'j', type: 'exclusiveGateway' }, { id: 't', type: 'sendTask', name: 'Medium buchen' }, { id: 'u', type: 'serviceTask', name: 'Prüfen' },
        event('ev', 't', 'Fehler', 'message'), { id: 'x', type: 'endEvent', name: 'Abbruch' }],
      [{ id: 'f1', source: 'u', target: 'j' }, { id: 'f2', source: 'ev', target: 'j' }, { id: 'f3', source: 't', target: 'j' }], []);
    const within = (v, a, b) => v > Math.min(a, b) && v < Math.max(a, b);
    const cross = (p, q) => segs(p).some(([a, b]) => segs(q).some(([c, d]) => (a.x === b.x ? c.y === d.y && within(a.x, c.x, d.x) && within(c.y, a.y, b.y)
      : c.x === d.x && within(c.x, a.x, b.x) && within(a.y, c.y, d.y))));
    for (const id of ['f1', 'f3']) expect([id, cross(edgeCoords.f2, edgeCoords[id])]).toEqual([id, false]);
  });

  test('a flow through a foreign shape is led through the note when no other way out of the event exists', () => {
    const coords = { h: { x: 0, y: 0, w: 100, h: 80 }, ev: { x: 32, y: 62, w: 36, h: 36 }, x: { x: 150, y: 40, w: 100, h: 80 }, t: { x: 300, y: 200, w: 100, h: 80 }, n: { x: -40, y: 95, w: 180, h: 60 } };
    const routes = { f: [{ x: 68, y: 80 }, { x: 350, y: 80 }, { x: 350, y: 200 }] };
    const out = repairRemainingFlowDefects(routes, coords, [{ id: 'f', source: 'ev', target: 't' }], new Set(), {
      shapeOf: (id) => (id === 'ev' ? 'circle' : 'rect'), isFlowNode: (id) => id !== 'n', fixedEndpoints: new Set(['ev']), hostOf: new Map([['ev', 'h']]), hostRuns: true });
    expect(segs(out.f).some((sg) => segmentMeets(sg, coords.x))).toBe(false);
    expect(segs(out.f).some((sg) => segmentMeets(sg, coords.n))).toBe(true);
  });

  test('no re-route leaves the pool, or runs through its header', async () => {
    const lc = {
      id: 'p', name: 'Ausleihe', lanes: [{ id: 'l0', name: 'Theke' }, { id: 'l1', name: 'Magazin' }, { id: 'l2', name: 'Kasse' }],
      nodes: [{ id: 's', type: 'startEvent', name: 'Anfrage', lane: 'l0' }, { id: 't', type: 'task', name: 'Medium buchen', lane: 'l1' }, { id: 'u', type: 'userTask', name: 'Buchen', lane: 'l1' },
        { id: 'e', type: 'endEvent', name: 'Fertig', lane: 'l0' }, { ...event('ev', 't', 'Buchung fehlgeschlagen'), lane: 'l1' }],
      edges: [{ id: 'f1', source: 's', target: 't' }, { id: 'f2', source: 'u', target: 'e' }, { id: 'f3', source: 't', target: 'e' }, { id: 'f4', source: 't', target: 'u' }, { id: 'f5', source: 'ev', target: 'e' }],
    };
    const { edgeCoords, poolCoords: { _singlePool: pool } } = (await runPipeline(clone(lc), { view: VIEW })).coordMap;
    for (const [id, pts] of Object.entries(edgeCoords)) {
      expect([id, pts.every((p) => p.x > pool.x + pool.laneHeaderWidth && p.x < pool.x + pool.w && p.y > pool.y && p.y < pool.y + pool.h)]).toEqual([id, true]);
    }
    // the same bound, on the left: the only free way runs through the header
    const coords = { h: { x: 40, y: 0, w: 100, h: 80 }, ev: { x: 72, y: 62, w: 36, h: 36 }, t: { x: 40, y: 300, w: 100, h: 80 }, w: { x: 45, y: 180, w: 400, h: 40 } };
    const repair = (pools) => {
      const routes = { f: [{ x: 108, y: 80 }, { x: 460, y: 80 }, { x: 460, y: 340 }, { x: 140, y: 340 }] };
      return repairRemainingFlowDefects(routes, coords, [{ id: 'f', source: 'ev', target: 't' }], new Set(), {
        shapeOf: (id) => (id === 'ev' ? 'circle' : 'rect'), fixedEndpoints: new Set(['ev']), hostOf: new Map([['ev', 'h']]), hostRuns: true, pools }).f;
    };
    expect(repair([]).some((p) => p.x < 45)).toBe(true);
    expect(repair([{ x: 0, y: -40, w: 600, h: 500, laneHeaderWidth: 38 }]).every((p) => p.x > 38 && p.x < 600)).toBe(true);
  });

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

  // Every level is a subprocess with a start, the next level and an end; the step sits in the innermost.
  const nested = (depth, step, extra) => {
    let level = { nodes: [{ id: 's', type: 'startEvent', name: 'Los' }, step, { id: 'e', type: 'endEvent', name: 'Da' }, ...(extra.nodes ?? [])],
      edges: [{ id: 'f1', source: 's', target: 'a' }, { id: 'f2', source: 'a', target: 'e' }, ...(extra.edges ?? [])] };
    for (let d = 1; d <= depth; d++) {
      level = { nodes: [{ id: `s${d}`, type: 'startEvent', name: 'Los' }, { id: `sub${d}`, type: 'subProcess', name: 'Fernleihe', isExpanded: true, ...level }, { id: `e${d}`, type: 'endEvent', name: 'Da' }],
        edges: [{ id: `x${d}`, source: `s${d}`, target: `sub${d}` }, { id: `y${d}`, source: `sub${d}`, target: `e${d}` }] };
    }
    return { id: 'p', name: 'Ausleihe', ...level, associations: extra.associations ?? [] };
  };
  const withNote = { nodes: [note('n', LONG_NOTE)], associations: [{ id: 'as', source: 'n', target: 'a' }] };
  const withEvent = { nodes: [...withNote.nodes, { id: 'ev', type: 'boundaryEvent', marker: 'error', attachedTo: 'a', name: 'Fehler' }, { id: 'ex', type: 'endEvent', name: 'Abbruch' }],
    edges: [{ id: 'f3', source: 'ev', target: 'ex' }], associations: [{ id: 'as', source: 'n', target: 'ev' }] };
  const cases = [['userTask', 'a note', withNote], ['exclusiveGateway', 'a note', withNote], ['intermediateThrowEvent', 'a note', withNote], ['userTask', 'a boundary event with a note', withEvent]];

  test.each([0, 1, 2, 3].flatMap((depth) => cases.map((c) => [depth, ...c])))('depth %i: %s with %s keeps its size, centred over the note', async (depth, type, _what, extra) => {
    const lc = nested(depth, { id: 'a', type, name: 'Buchen' }, extra);
    const { diagnostics, coordMap: { coords } } = await runPipeline(clone(lc), { view: VIEW });
    expect(diagnostics.issues).toEqual([]);
    const { w, h } = SHAPE[type];
    expect(coords.a).toMatchObject({ w, h });
    expect(coords.n.x + coords.n.w / 2).toBeCloseTo(coords.a.x + w / 2, 6);
    if (coords.ev) expect(coords.ev.x + coords.ev.w / 2).toBeCloseTo(coords.a.x + w / 2, 6);
  });

  test.each([1, 2, 3])('depth %i: a step with a row of data references keeps its size, with and without a note', async (depth) => {
    const data = ['a', 'b', 'c'].map((id) => ({ id: `d${id}`, name: `Ausleihdaten ${id}`, kind: 'object' }));
    const step = { id: 'a', type: 'userTask', name: 'Buchen', dataAccess: data.map((d) => ({ data: d.id, access: 'read' })) };
    for (const extra of [{}, withNote]) {
      const lc = { $schemaVersion: '2.1', data, ...nested(depth, step, extra) };
      const { diagnostics, coordMap: { coords } } = await runPipeline(clone(lc), { view: VIEW });
      expect(diagnostics.issues).toEqual([]);
      expect(coords.a).toMatchObject({ w: SHAPE.userTask.w, h: SHAPE.userTask.h });
    }
  });

  test.each([0, 1, 2, 3].flatMap((depth) => [1, 2, 3, 4].map((n) => [depth, n])))('without the key, depth %i: a step with %i data references keeps its size, centred over the row', async (depth, n) => {
    const data = ['a', 'b', 'c', 'd'].slice(0, n).map((id) => ({ id: `d${id}`, name: `Ausleihdaten ${id}`, kind: 'object' }));
    const step = { id: 'a', type: 'userTask', name: 'Buchen', dataAccess: data.map((d) => ({ data: d.id, access: 'read' })) };
    const { diagnostics, coordMap: { coords } } = await runPipeline({ $schemaVersion: '2.1', data, ...nested(depth, step, {}) });
    expect(diagnostics.issues).toEqual([]);
    expect(coords.a).toMatchObject({ w: SHAPE.userTask.w, h: SHAPE.userTask.h });
    const refs = Object.entries(coords).filter(([id]) => id.startsWith('a__')).map(([, c]) => c);
    expect(refs).toHaveLength(n);
    const left = Math.min(...refs.map((c) => c.x)), right = Math.max(...refs.map((c) => c.x + c.w));
    // the slots, wide enough for the labels, are centred; the shapes in them to less than a pixel
    expect(Math.abs((left + right) / 2 - coords.a.x - coords.a.w / 2)).toBeLessThan(1);
  });

  test.each([2, 3].flatMap((depth) => [1, 2, 3, 4].map((n) => [depth, n])))('without the key, depth %i: a step with %i data references, its neighbours and flows lie as at depth 1', async (depth, n) => {
    const data = ['a', 'b', 'c', 'd'].slice(0, n).map((id) => ({ id: `d${id}`, name: `Ausleihdaten ${id}`, kind: 'object' }));
    const step = { id: 'a', type: 'userTask', name: 'Buchen', dataAccess: data.map((d) => ({ data: d.id, access: 'read' })) };
    const around = async (d) => {
      const { coordMap: { coords, edgeCoords } } = await runPipeline({ $schemaVersion: '2.1', data, ...nested(d, step, {}) });
      const rel = ({ x, y }) => [Math.round((x - coords.a.x) * 10) / 10, Math.round((y - coords.a.y) * 10) / 10];
      const boxes = Object.entries(coords).filter(([id]) => ['s', 'a', 'e'].includes(id) || id.startsWith('a__')).map(([id, c]) => [id, rel(c), c.w, c.h]);
      expect(boxes).toHaveLength(3 + n);
      return { boxes, flows: ['f1', 'f2'].map((id) => edgeCoords[id].map(rel)) };
    };
    expect(await around(depth)).toEqual(await around(1));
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
    expect(checkDiagramIntegrity(on, lc).issues).toEqual([]);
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
