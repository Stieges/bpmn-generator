import { describe, test, expect } from '@jest/globals';
import { clipStraight, clipToRect, segmentEntersBox, boxOverlap, LABEL_CROSS_DEPTH_PX } from './geometry.js';
import * as labelCheck from '../bpmn/label-check.js';

describe('clipToRect', () => {
  const rect = { x: 0, y: 0, w: 100, h: 50 };
  const center = { x: 50, y: 25 };

  test('horizontal ray lands on the right edge midpoint', () => {
    expect(clipToRect(center, { x: 250, y: 25 }, rect)).toEqual({ x: 100, y: 25 });
  });

  test('vertical ray lands on the bottom edge midpoint', () => {
    expect(clipToRect(center, { x: 50, y: 225 }, rect)).toEqual({ x: 50, y: 50 });
  });

  test('degenerate case (towards === from) returns from unchanged', () => {
    expect(clipToRect(center, center, rect)).toEqual({ x: 50, y: 25 });
  });
});

describe('clipStraight', () => {
  test('two same-height rectangles 300px apart clip to their facing edges', () => {
    const a = { x: 0, y: 0, w: 100, h: 50 };
    const b = { x: 300, y: 0, w: 100, h: 50 };
    expect(clipStraight(a, b)).toEqual([
      { x: 100, y: 25 },
      { x: 300, y: 25 },
    ]);
  });
});

describe('label box predicates', () => {
  const P = (x, y) => ({ x, y });
  const b = { x: 100, y: 100, w: 60, h: 20 };

  test('the crossing depth is 2 px, and label-check.js re-exports the same predicate and constant', () => {
    expect(LABEL_CROSS_DEPTH_PX).toBe(2);
    expect(labelCheck.LABEL_CROSS_DEPTH_PX).toBe(LABEL_CROSS_DEPTH_PX);
    expect(labelCheck.segmentEntersBox).toBe(segmentEntersBox);
  });

  test('segmentEntersBox: a crossing at least the depth inside counts; grazing, touching and outside do not', () => {
    expect(segmentEntersBox(P(50, 110), P(200, 110), b)).toBe(true);
    expect(segmentEntersBox(P(50, 102.5), P(200, 102.5), b)).toBe(true);
    expect(segmentEntersBox(P(50, 102), P(200, 102), b)).toBe(false);   // exactly the depth
    expect(segmentEntersBox(P(50, 101), P(200, 101), b)).toBe(false);   // 1 px in
    expect(segmentEntersBox(P(50, 100), P(200, 100), b)).toBe(false);   // along the outline
    expect(segmentEntersBox(P(50, 90), P(200, 90), b)).toBe(false);
    expect(segmentEntersBox(P(130, 50), P(130, 105), b)).toBe(true);    // ends 5 px inside
    expect(segmentEntersBox(P(130, 50), P(130, 101.5), b)).toBe(false); // ends 1.5 px inside
    expect(segmentEntersBox(P(90, 90), P(170, 130), b)).toBe(true);     // diagonal through the middle
    expect(segmentEntersBox(P(150, 90), P(170, 101), b)).toBe(false);   // diagonal past the corner
    expect(segmentEntersBox(P(50, 101), P(200, 101), b, 0)).toBe(true); // depth 0: strictly inside
  });

  test('boxOverlap: the size of the intersection; touching or apart is null', () => {
    expect(boxOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 7, y: 8, w: 10, h: 10 })).toEqual({ w: 3, h: 2 });
    expect(boxOverlap({ x: 7, y: 8, w: 10, h: 10 }, { x: 0, y: 0, w: 10, h: 10 })).toEqual({ w: 3, h: 2 });
    expect(boxOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 2, y: 2, w: 3, h: 3 })).toEqual({ w: 3, h: 3 });
    expect(boxOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 })).toBeNull();
    expect(boxOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 0, y: 10, w: 10, h: 10 })).toBeNull();
    expect(boxOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 30, y: 30, w: 10, h: 10 })).toBeNull();
  });
});
