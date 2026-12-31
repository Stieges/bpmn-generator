import { expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { exitSide } from './bend-rule.js';
import { runPipeline } from './pipeline.js';

test('a Miragon view can route a return out of the right side of its activity', async () => {
  const model = JSON.parse(readFileSync(new URL('../../tests/fixtures/fernleihe-schleife.json', import.meta.url), 'utf8'));
  const view = {
    view: 'miragon', version: '1.0',
    layout: { miragonFlowSides: true, cycleBreaking: 'depth-first', sideBendBudget: 4 },
  };
  const { coordMap } = await runPipeline(model, { view });
  expect(exitSide(coordMap.edgeCoords.f11)).toBe('right');
}, 30_000);
