import { describe, test, expect } from '@jest/globals';
import { measureView, V4_FIXTURES } from './view-metrics.mjs';

describe('view-metrics on the v4.0.0 fixture list', () => {
  test('the list is the 27 fixtures of v4.0.0 that lay out', () => {
    expect(V4_FIXTURES).toHaveLength(27);
    expect(V4_FIXTURES).not.toContain('deadlock-process.json');
  });
  test('without a view the totals are the pinned figures of v4.0.0', async () => {
    const { total } = await measureView();
    // toMatchObject: columns added later are pinned by their own assertions.
    expect(total).toMatchObject({ crossings: 5, bends: 149, len: 69697, areaK: 23250, labelHits: 0, di05: 4, overlapLen: 326, n: 27 });
    expect(total.fwdLeft).toBe(1); // example-schadenmeldung f306
  }, 120000);
  test('under explicit-joins the derived flows are measured; only the pinned fixture without edge ids is not', async () => {
    const { perFixture, total } = await measureView({ view: 'explicit-joins' });
    const unmeasured = Object.entries(perFixture).filter(([, row]) => row.unmeasured > 0).map(([name, row]) => [name, row.unmeasured]);
    // the six flows the author of this fixture gave no id
    expect(unmeasured).toEqual([['nested-lanes-role-system.json', 6]]);
    expect(total.unmeasured).toBe(6);
  }, 120000);
  test('a view that hides steps is measured on the reduced model', async () => {
    const fixtures = ['../fixtures-v2/automatic-steps.json'];
    const reduced = await measureView({ view: 'ueberblick', fixtures });
    const full = await measureView({ view: 'rollen', fixtures });
    expect(reduced.total.unmeasured).toBe(0);
    expect(reduced.total.len).toBeGreaterThan(0);
    expect(reduced.total.len).not.toBe(full.total.len);
  }, 60000);
  test('a fixture named twice is measured once', async () => {
    const one = await measureView({ fixtures: ['simple-approval.json'] });
    expect((await measureView({ fixtures: ['simple-approval.json', 'simple-approval.json'] })).total).toEqual(one.total);
  }, 60000);
  test('fernleihe outside the list: one leftward flow without a view', async () => {
    const r = await measureView({ fixtures: ['fernleihe-schleife.json'] });
    expect(r.perFixture['fernleihe-schleife.json'].fwdLeft).toBe(1);
  }, 60000);
});
