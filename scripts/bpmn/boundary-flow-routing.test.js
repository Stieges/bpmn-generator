/**
 * A flow from a boundary event to a node further along the row must not run through the shapes in
 * between (DI11). coordinates.js §5.2 builds the route without an obstacle test and leaves the
 * event on the side facing the target, which lies on the host's outline; the foreign-shape repair
 * (reclipStuckEnds with `foreignShapes`) may now also leave the event on the side facing away from
 * its host, so it finds a route below the row.
 */

import { describe, test, expect } from '@jest/globals';

import { runPipeline } from './pipeline.js';

// Library loan: a missing book skips the hand-over and goes straight to the join before the reminder.
function libraryModel() {
  return {
    id: 'Process_Library',
    name: 'Library loan',
    language: 'en',
    nodes: [
      { id: 'start', type: 'startEvent', name: 'Loan requested' },
      { id: 'check', type: 'userTask', name: 'Check member card' },
      { id: 'fetch', type: 'serviceTask', name: 'Fetch book' },
      { id: 'missing', type: 'boundaryEvent', name: 'Book missing', marker: 'error', attachedTo: 'fetch' },
      { id: 'hand', type: 'userTask', name: 'Hand over book' },
      { id: 'join', type: 'exclusiveGateway' },
      { id: 'note', type: 'userTask', name: 'Record loan result' },
      { id: 'end', type: 'endEvent', name: 'Loan handled' },
    ],
    edges: [
      { id: 'f1', source: 'start', target: 'check' },
      { id: 'f2', source: 'check', target: 'fetch' },
      { id: 'f3', source: 'fetch', target: 'hand' },
      { id: 'f4', source: 'hand', target: 'join' },
      { id: 'f5', source: 'missing', target: 'join' },
      { id: 'f6', source: 'join', target: 'note' },
      { id: 'f7', source: 'note', target: 'end' },
    ],
  };
}

describe('boundary flow routing (DI11)', () => {
  test('the flow from the boundary event runs round the shapes in between', async () => {
    const result = await runPipeline(libraryModel());
    expect(result.diagnostics.issues).toEqual([]);
    const ev = result.coordMap.coords.missing;
    const host = result.coordMap.coords.fetch;
    const pts = result.coordMap.edgeCoords.f5;
    // Leaves the event at its bottom midpoint, downwards, away from the host.
    expect(pts[0]).toEqual({ x: ev.x + ev.w / 2, y: ev.y + ev.h });
    expect(pts[1].x).toBe(pts[0].x);
    expect(pts[1].y).toBeGreaterThan(pts[0].y);
    expect(pts[0].y).toBeGreaterThan(host.y + host.h);
  });

  test('without the foreign-shape repair the route is the one §5.2 builds, through the shape', async () => {
    const result = await runPipeline(libraryModel(), { foreignShapeRepair: false });
    expect(result.diagnostics.issues.map(i => i.code)).toContain('DI11');
  });
});
