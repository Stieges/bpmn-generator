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

  test('a route clear of artifacts wins over one through them', () => {
    // The note moved away from the stub onto the straight way down and right.
    const coords = { ...COORDS, note: { x: 640, y: 225, w: 60, h: 100 } };
    const note = coords.note;
    const after = repair(routes(), coords).stuck;
    const through = after.slice(1).some((p, i) => Math.max(p.x, after[i].x) > note.x && Math.min(p.x, after[i].x) < note.x + note.w
      && Math.max(p.y, after[i].y) > note.y && Math.min(p.y, after[i].y) < note.y + note.h);
    expect(through).toBe(false);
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
