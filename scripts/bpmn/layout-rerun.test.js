/**
 * layoutStage lays a diagram out again when artifacts do not fit their subprocess (artifactRoom) and
 * keeps the further layout only when it leaves fewer errors. No model is known where it does not, so the
 * room asked for is made up here.
 */
import { test, expect, jest } from '@jest/globals';

const actual = await import('./coordinates.js');
const artifactRoom = jest.fn(actual.artifactRoom);
jest.unstable_mockModule('./coordinates.js', () => ({ ...actual, artifactRoom }));
const { runPipeline } = await import('./pipeline.js');

const model = () => ({
  id: 'lending', name: 'Lending',
  nodes: [
    { id: 'start', type: 'startEvent', name: 'Request received' },
    { id: 'sub', type: 'subProcess', name: 'Check reader', isExpanded: true,
      nodes: [{ id: 'in', type: 'startEvent', name: 'Card shown' }, { id: 'check', type: 'userTask', name: 'Check card' }, { id: 'out', type: 'endEvent', name: 'Card checked' }],
      edges: [{ id: 'f1', source: 'in', target: 'check' }, { id: 'f2', source: 'check', target: 'out' }] },
    { id: 'end', type: 'endEvent', name: 'Request answered' },
  ],
  edges: [{ id: 'f3', source: 'start', target: 'sub' }, { id: 'f4', source: 'sub', target: 'end' }],
});

test('a further layout with as many errors is not used', async () => {
  const { coordMap: first } = await runPipeline(model());
  const widths = [];
  artifactRoom.mockClear();
  artifactRoom.mockImplementation((coords) => {
    widths.push(coords.sub.w);
    return new Map([['sub', { left: 0, right: 200, bottom: 0 }]]);
  });
  const { coordMap } = await runPipeline(model());
  expect(widths).toEqual([first.coords.sub.w, first.coords.sub.w + 200, first.coords.sub.w + 200]); // both further runs took place
  expect(coordMap.coords).toEqual(first.coords);
});
