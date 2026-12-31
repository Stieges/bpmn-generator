import { expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { alignSameLaneChains } from './coordinates.js';
import { runPipeline } from './pipeline.js';

const shape = (x, y) => ({ x, y, w: 60, h: 40 });
const lane = { id: 'L', name: 'Work' };
const task = (id) => ({ id, lane: lane.id, type: 'task' });

function fixture() {
  const edges = [
    { id: 'ab', source: 'a', target: 'b' },
    { id: 'bc', source: 'b', target: 'c' },
  ];
  const lc = { nodes: ['a', 'b', 'c'].map(task), edges, lanes: [lane] };
  const coordMap = {
    coords: { a: shape(20, 40), b: shape(140, 50), c: shape(260, 62) },
    laneCoords: { L: { x: 0, y: 0, w: 360, h: 150 } },
    edgeCoords: {
      ab: [{ x: 80, y: 60 }, { x: 100, y: 60 }, { x: 100, y: 70 }, { x: 140, y: 70 }],
      bc: [{ x: 200, y: 70 }, { x: 220, y: 70 }, { x: 220, y: 82 }, { x: 260, y: 82 }],
    },
  };
  return { lc, coordMap };
}

test('aligns a nearby forward chain and docks the routes on its shared centreline', () => {
  const { lc, coordMap } = fixture();
  const routes = alignSameLaneChains(coordMap, lc);
  expect(Object.values(coordMap.coords).map(box => box.y)).toEqual([50, 50, 50]);
  expect(routes.ab).toEqual([{ x: 80, y: 70 }, { x: 140, y: 70 }]);
  expect(routes.bc).toEqual([{ x: 200, y: 70 }, { x: 260, y: 70 }]);
});

test('rejects alignment when the straight route would cross a different shape', () => {
  const { lc, coordMap } = fixture();
  lc.nodes.push(task('obstacle'));
  coordMap.coords.obstacle = { x: 98, y: 66, w: 20, h: 8 };
  expect(alignSameLaneChains(coordMap, lc)).toBe(coordMap.edgeCoords);
  expect(coordMap.coords.a.y).toBe(40);
});

test('does not move the ports of two incompatible attachments onto one centreline', () => {
  const { lc, coordMap } = fixture();
  lc.messageFlows = [{ source: 'a', target: 'outside' }, { source: 'outside', target: 'c' }];
  expect(alignSameLaneChains(coordMap, lc)).toBe(coordMap.edgeCoords);
  expect(Object.values(coordMap.coords).map(box => box.y)).toEqual([40, 50, 62]);
});

test('a view aligns a straight same-lane approach after lane compaction', async () => {
  const model = JSON.parse(readFileSync(new URL('../../tests/fixtures/sparse-lanes.json', import.meta.url), 'utf8'));
  const baseline = await runPipeline(model);
  const view = { view: 'aligned', version: '1.0', layout: { sameLaneChainAlign: true } };
  const aligned = await runPipeline(model, { view });
  const arriving = model.pools.flatMap(pool => pool.edges ?? []).find(edge => edge.target === 'e');
  const centre = ({ y, h }) => y + h / 2;
  const { coords } = aligned.coordMap;
  expect(centre(coords.e)).toBeCloseTo(centre(coords[arriving.source]));
  expect(coords.e.y).not.toBe(baseline.coordMap.coords.e.y);
}, 30_000);
