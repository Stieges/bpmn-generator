/**
 * An edge label keeps `layout.edgeLabelGap` from every segment of its own route, not merely off it
 * (idea from #138).
 *
 * A candidate box beside one segment can sit closer than the gap to another segment of the same
 * route without crossing it: beside a short leg next to a turn, the box's far edge ends a pixel or
 * two before the next leg. Non-overlap let such a candidate win. Now the first candidate that keeps
 * the gap to the whole route wins; only when none does, the choice falls back to the first one off
 * the route, as before, so the stricter rule never picks a candidate that the old one rejected.
 */
import { describe, test, expect } from '@jest/globals';
import { placeEdgeLabel, edgeLabelBox, edgeLabelLayout, labelHitsRoute } from './coordinates.js';
import { CFG } from '../shared/utils.js';

const GAP = CFG.layout.edgeLabelGap;

/** Distance from a box to an axis-parallel segment; 0 when they touch or cross. */
const segmentDistance = (b, p, q) => Math.hypot(
  Math.max(0, Math.min(p.x, q.x) - (b.x + b.w), b.x - Math.max(p.x, q.x)),
  Math.max(0, Math.min(p.y, q.y) - (b.y + b.h), b.y - Math.max(p.y, q.y)));
const routeDistance = (b, pts) => Math.min(...pts.slice(1).map((q, i) => segmentDistance(b, pts[i], q)));

describe('placeEdgeLabel keeps the gap to its whole route', () => {
  // A first leg just wider than the label, then a turn up: the box above the first leg ends 2 px
  // before the vertical leg, which it does not cross.
  const text = 'Yes';
  const { w } = edgeLabelLayout(text);
  const L = Math.ceil(w) + 4;
  const route = [{ x: 0, y: 100 }, { x: L, y: 100 }, { x: L, y: 40 }, { x: L + 200, y: 40 }];

  test('the reproduction: the box above the first leg would be closer than the gap to the next one', () => {
    const box = { x: L / 2 - w / 2, y: 100 - GAP - edgeLabelLayout(text).h, w, h: edgeLabelLayout(text).h };
    expect(labelHitsRoute(box, route)).toBe(false);
    expect(routeDistance(box, route)).toBeLessThan(GAP);
  });

  test('the label chosen keeps the gap to every segment of the route', () => {
    const box = edgeLabelBox(placeEdgeLabel(text, route));
    expect(labelHitsRoute(box, route)).toBe(false);
    expect(routeDistance(box, route)).toBeGreaterThanOrEqual(GAP - 1e-6);
  });

  test('a label beside a long straight route is placed as before, the gap from its segment', () => {
    const straight = [{ x: 0, y: 100 }, { x: 300, y: 100 }];
    const L1 = placeEdgeLabel(text, straight);
    expect(L1.side).toBe('above');
    expect(L1.x).toBe(150);
    expect(routeDistance(edgeLabelBox(L1), straight)).toBeCloseTo(GAP, 6);
  });

  test('when every candidate that keeps the gap crosses another route, the old rule decides', () => {
    // Block each gap-keeping winner in turn with another flow through its box, until the winner no
    // longer keeps the gap: that is the fallback, "off its own route and off the others", and it
    // is the box above the first leg that the gap rejected at first.
    const avoidRoutes = [];
    let L1 = placeEdgeLabel(text, route, { avoidRoutes });
    for (let i = 0; i < 20 && routeDistance(edgeLabelBox(L1), route) >= GAP - 1e-6; i++) {
      avoidRoutes.push([{ x: L1.x - 2, y: L1.y }, { x: L1.x + 2, y: L1.y }]);
      L1 = placeEdgeLabel(text, route, { avoidRoutes });
    }
    const box = edgeLabelBox(L1);
    expect(avoidRoutes.length).toBeGreaterThan(0);
    expect(routeDistance(box, route)).toBeLessThan(GAP);
    expect(labelHitsRoute(box, route)).toBe(false);
    expect(avoidRoutes.some((r) => labelHitsRoute(box, r))).toBe(false);
    expect(L1.x).toBeCloseTo(L / 2, 6);
    expect(L1.side).toBe('above');
  });
});
