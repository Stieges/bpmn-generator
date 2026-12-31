import { expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { entrySide } from './bend-rule.js';
import { runPipeline } from './pipeline.js';

test.each([
  ['example-urlaubsantrag.json', 'f210'],
  ['example-onboarding.json', 'f510'],
  ['boundary-event-shapes.json', 'f8'],
])('%s %s enters its target from the left under the Miragon view', async (fixture, id) => {
  const model = JSON.parse(readFileSync(new URL(`../../tests/fixtures/${fixture}`, import.meta.url), 'utf8'));
  const view = { view: 'miragon', version: '1.0', layout: { miragonFlowSides: true, sideBendBudget: 4 } };
  const { coordMap } = await runPipeline(model, { view });
  expect(entrySide(coordMap.edgeCoords[id])).toBe('left');
}, 30_000);
