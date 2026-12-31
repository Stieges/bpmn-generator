/**
 * What the layout stage hands the bend rule for the side bend budget, in both runs of the rule. The
 * rule itself is tested in bend-rule-budget.test.js; here it is wrapped to see its options.
 */
import { describe, test, expect, jest, beforeEach } from '@jest/globals';
import { readFileSync } from 'node:fs';

const actual = await import('./bend-rule.js');
const calls = [];
jest.unstable_mockModule('./bend-rule.js', () => ({
  ...actual,
  applyBendRule: (coordMap, lc, opts) => {
    const bends = new Map(Object.entries(coordMap.edgeCoords).map(([id, pts]) => [id, actual.bendCount(pts)]));
    calls.push({ bends, opts });
    return actual.applyBendRule(coordMap, lc, opts);
  },
}));

const { runPipeline } = await import('./pipeline.js');
const { backEdgeIdsOf } = await import('./topology.js');
const fixture = (name) => JSON.parse(readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), 'utf8'));

beforeEach(() => { calls.length = 0; });

describe('the options of the bend rule', () => {
  test('with a budget both runs get it, the back edges and the bends from before the first run', async () => {
    const lc = fixture('example-onboarding.json');
    await runPipeline(structuredClone(lc), { sideBendBudget: 2 });
    expect(calls).toHaveLength(2);
    const [first, second] = calls;
    // the first run changed bend counts, so a base taken anew for the second one would differ
    expect([...second.bends].some(([id, n]) => n !== first.bends.get(id))).toBe(true);
    for (const { opts } of calls) {
      expect(opts.limits).toEqual({ sideBendBudget: 2 });
      expect(opts.backEdgeIds).toEqual(backEdgeIdsOf(lc));
      expect(opts.baseBends.size).toBeGreaterThan(0);
      for (const [id, n] of opts.baseBends) expect([id, n]).toEqual([id, first.bends.get(id)]);
    }
    expect(second.opts.memo).toBe(first.opts.memo);
  }, 30000);

  test('an enabled Miragon view forwards the mode and structural return flows at budget zero', async () => {
    const lc = fixture('example-onboarding.json');
    await runPipeline(lc, { sideBendBudget: 0, miragonFlowSides: true });
    expect(calls.length).toBeGreaterThan(0);
    for (const { opts } of calls) {
      expect(opts.miragonFlowSides).toBe(true);
      expect(opts.limits).toEqual({ sideBendBudget: 0 });
      expect(opts.backEdgeIds).toEqual(backEdgeIdsOf(lc));
      expect(opts.baseBends.size).toBeGreaterThan(0);
    }
  }, 30000);

  // The budget itself is always handed over, so the rule does not read the configured one in its place.
  test.each([[{}], [{ sideBendBudget: 0 }], [{ miragonFlowSides: false }]])('without a budget (%j) the rule gets budget 0 and nothing else of it', async (options) => {
    await runPipeline(fixture('example-onboarding.json'), options);
    expect(calls).toHaveLength(2);
    for (const { opts } of calls) {
      expect(Object.keys(opts).sort()).toEqual(['edges', 'limits', 'memo', 'skipIds']);
      expect(opts.limits).toEqual({ sideBendBudget: 0 });
    }
  }, 30000);
});
