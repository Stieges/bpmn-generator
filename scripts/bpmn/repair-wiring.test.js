/**
 * What runPipeline hands the passes that repair stuck and remaining sequence flows, and what it does
 * with the labels afterwards. The passes themselves are tested in reclip-fallback.test.js,
 * split-fan-out.test.js and gateway-tip-guard.test.js; here they are wrapped to see their options,
 * and the last one is replaced where a test needs it to move a certain route.
 */
import { describe, test, expect, jest, beforeEach } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { CFG } from '../shared/utils.js';

const actual = await import('./edge-simplify.js');
const calls = { reclip: [], tips: [], repair: [] };
let moveRoutes = null;

jest.unstable_mockModule('./edge-simplify.js', () => ({
  ...actual,
  reclipStuckEnds: (...args) => { calls.reclip.push(args[4]); return actual.reclipStuckEnds(...args); },
  snapGatewayTips: (...args) => { calls.tips.push(args[4]); return actual.snapGatewayTips(...args); },
  repairRemainingFlowDefects: (...args) => {
    calls.repair.push(args[4]);
    return moveRoutes ? { ...args[0], ...moveRoutes } : actual.repairRemainingFlowDefects(...args);
  },
}));

const { runPipeline } = await import('./pipeline.js');

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), 'utf8'));
const P = (x, y) => ({ x, y });

beforeEach(() => {
  for (const list of Object.values(calls)) list.length = 0;
  moveRoutes = null;
});

describe('the options of the repair passes', () => {
  test('layout.orthogonalRouterMaxGridPoints reaches both stuck-end runs and the last search', async () => {
    const before = CFG.layout.orthogonalRouterMaxGridPoints;
    try {
      CFG.layout.orthogonalRouterMaxGridPoints = 1234;
      await runPipeline(fixture('simple-approval.json'), { visualRefinement: true });
    } finally {
      CFG.layout.orthogonalRouterMaxGridPoints = before;
    }
    expect(calls.reclip.map((o) => o.maxGridPoints)).toEqual([1234, 1234]);
    expect(calls.repair.map((o) => o.maxGridPoints)).toEqual([1234]);
  });

  test('the gateway-tip pass is told which nodes are flow nodes', async () => {
    const lc = fixture('simple-approval.json');
    (lc.pools?.[0] ?? lc).nodes.push({ id: 'note', type: 'textAnnotation', name: 'a note' });
    await runPipeline(lc, {});
    expect(calls.tips).toHaveLength(1);
    expect(calls.tips[0].isFlowNode?.('task1')).toBe(true);
    expect(calls.tips[0].isFlowNode?.('note')).toBe(false);
  });
});

describe('labels after the last search moved a route', () => {
  const run = () => runPipeline(fixture('simple-approval.json'), { visualRefinement: false });

  test('the label of the moved flow goes with it', async () => {
    const still = (await run()).coordMap;
    const [start, , end] = still.edgeCoords.f4;
    moveRoutes = { f4: [start, P(start.x, 400), P(end.x + 50, 400), P(end.x + 50, end.y + 40)] };
    const { coordMap } = await run();
    expect(Math.abs(still.edgeLabels.f4.y - 400)).toBeGreaterThan(100);
    expect(Math.abs(coordMap.edgeLabels.f4.y - 400)).toBeLessThan(20);
  });

  test('a label the moved flow now runs through makes way, its own flow unmoved', async () => {
    const still = (await run()).coordMap;
    const label = still.edgeLabels.f3;
    const [start, end] = still.edgeCoords.f6;
    moveRoutes = { f6: [start, P(start.x, label.y), P(label.x - 40, label.y), P(label.x - 40, 40), P(end.x, 40), end] };
    const { coordMap } = await run();
    expect(coordMap.edgeCoords.f3).toEqual(still.edgeCoords.f3);
    expect(coordMap.edgeLabels.f3).not.toEqual(label);
  });
});
