import { describe, test, expect } from '@jest/globals';
import { measureView, V4_FIXTURES } from './view-metrics.mjs';

describe('view-metrics on the v4.0.0 fixture list', () => {
  test('the list is the 27 fixtures of v4.0.0 that lay out', () => {
    expect(V4_FIXTURES).toHaveLength(27);
    expect(V4_FIXTURES).not.toContain('deadlock-process.json');
  });
  test('without a view the totals are the design figures', async () => {
    const { total } = await measureView();
    // toMatchObject: columns added later are pinned by their own assertions.
    expect(total).toMatchObject({ crossings: 5, bends: 149, len: 69697, areaK: 23250, labelHits: 0, di05: 4, overlapLen: 326, n: 27 });
  }, 120000);
});
