import { describe, test, expect } from '@jest/globals';
import { snapGatewayTips } from './edge-simplify.js';
import { runPipeline } from './pipeline.js';
import { segmentEntersShape } from '../bench/layout-metrics.mjs';
import { shapeOf as stageShape } from '../bench/stage-matrix.mjs';
import { buildStage } from '../../tests/support/stage-builder.mjs';

// The obstacle guard of snapGatewayTips (edge-simplify.js). foreignBoxHits counts a box from
// shapeClearance px outside its outline on, so a route that only passes close to one shape and a
// route straight through another both count 1. The pass must not trade the first for the second:
// what a flow runs through is judged by the drawn shape, as DI11 does.

const P = (x, y) => ({ x, y });

// The default exit of a route, as it comes into the pass: it touches the lower edge of the boundary
// event above (y 325) and is clear of the task below (y 336). Snapping the end onto the left vertex
// of the merge (y 337.5) would put the long leg through the task.
const COORDS = {
  'gw-route-r2': { x: 448, y: 338.5, w: 50, h: 50 },
  'item-r2': { x: 658, y: 336, w: 100, h: 80 },
  'ev-fail-r1': { x: 690, y: 289, w: 36, h: 36 },
  'gw-route-r2-merge': { x: 838, y: 312.5, w: 50, h: 50 },
};
const FLOW = 'flow-gw-route-r2-gw-route-r2-merge';
const EDGES = [{ id: FLOW, source: 'gw-route-r2', target: 'gw-route-r2-merge' }];
const ROUTE = [P(485.5, 351), P(548, 351), P(548, 325), P(850.5, 325)];
const shapeOf = (id) => (id.startsWith('gw-') ? 'diamond' : id.startsWith('ev-') ? 'circle' : 'rect');
const entered = (pts, id) => pts.slice(1).some((p, i) => segmentEntersShape([pts[i], p], COORDS[id], shapeOf(id)));
const snap = (opts = {}) => snapGatewayTips({ [FLOW]: ROUTE }, COORDS, EDGES, new Set(), { shapeOf, ...opts })[FLOW];

describe('snapGatewayTips — a near miss is not traded for a shape in the way', () => {
  test('the route comes in clear of every foreign shape', () => {
    expect(entered(ROUTE, 'item-r2')).toBe(false);
    expect(entered(ROUTE, 'ev-fail-r1')).toBe(false);
  });

  test('no segment runs through the task or the boundary event after the pass', () => {
    const pts = snap();
    expect(entered(pts, 'item-r2')).toBe(false);
    expect(entered(pts, 'ev-fail-r1')).toBe(false);
    expect(pts.every((p, i) => i === 0 || p.x === pts[i - 1].x || p.y === pts[i - 1].y)).toBe(true);
  });

  test('an artifact is no shape in the way, as in DI11: there the end still moves onto the vertex', () => {
    const pts = snap({ isFlowNode: (id) => id !== 'item-r2' });
    expect(pts[pts.length - 1]).toEqual(P(838, 337.5));
  });
});

describe('snapGatewayTips — one shape in the way is not traded for another', () => {
  // The boundary event a few px lower: the route comes in through the event and is clear of the
  // task. One flow node entered before, one after — the count alone would let the end move.
  test.each([291, 292, 294])('event at y %i: the route does not leave through the task instead', (y) => {
    const coords = { ...COORDS, 'ev-fail-r1': { ...COORDS['ev-fail-r1'], y } };
    const through = (pts, id) => pts.slice(1).some((p, i) => segmentEntersShape([pts[i], p], coords[id], shapeOf(id)));
    expect(through(ROUTE, 'ev-fail-r1')).toBe(true);
    expect(through(ROUTE, 'item-r2')).toBe(false);
    const pts = snapGatewayTips({ [FLOW]: ROUTE }, coords, EDGES, new Set(), { shapeOf })[FLOW];
    expect(through(pts, 'item-r2')).toBe(false);
  });
});

describe('snapGatewayTips in the pipeline — wide stages with route gateways', () => {
  test.each([['M14', 'E'], ['M14', 'P'], ['M15', 'P']])('%s in %s: no sequence flow runs through a foreign shape (DI11)', async (row, variant) => {
    const { model, catalog } = buildStage({ ...stageShape(row), variant });
    const { diagnostics } = await runPipeline(model, catalog ? { catalog } : {});
    expect(diagnostics.issues.filter((i) => i.code === 'DI11').map((i) => i.elements.join(' > '))).toEqual([]);
  }, 120000);
});
