import { expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runPipeline } from './pipeline.js';

test('Miragon return-flow view reproduces its BPMN and SVG goldens', async () => {
  const fixture = (suffix) => readFileSync(new URL(`../../tests/fixtures/fernleihe-schleife.${suffix}`, import.meta.url), 'utf8');
  const model = JSON.parse(fixture('json'));
  const view = {
    view: 'miragon', version: '1.0',
    layout: { miragonFlowSides: true, cycleBreaking: 'depth-first', sideBendBudget: 4 },
  };
  const { bpmnXml, svg } = await runPipeline(model, { view });
  expect(bpmnXml).toBe(fixture('miragon.expected.bpmn'));
  expect(svg).toBe(fixture('miragon.expected.svg'));
}, 30_000);
