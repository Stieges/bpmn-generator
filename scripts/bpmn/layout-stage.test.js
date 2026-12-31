import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { layoutStage } from './layout-stage.js';
import { resolveRefinement } from './visual-refinement.js';

const minimal = () => ({ id: 'p', name: 'Medium zurückgeben', nodes: [
  { id: 's', type: 'startEvent', name: 'Medium abgegeben' },
  { id: 't', type: 'task', name: 'Rückgabe buchen' },
  { id: 'e', type: 'endEvent', name: 'Rückgabe gebucht' }],
  edges: [{ id: 'f1', source: 's', target: 't' }, { id: 'f2', source: 't', target: 'e' }] });

// Three participants; only the first and the last exchange a message.
const collaboration = () => {
  const pool = (id, name) => ({ id, name, nodes: [
    { id: `${id}_s`, type: 'startEvent', name: 'Anfrage da' },
    { id: `${id}_t`, type: 'task', name: 'Anfrage bearbeiten' },
    { id: `${id}_e`, type: 'endEvent', name: 'Anfrage erledigt' }],
    edges: [{ id: `${id}_f1`, source: `${id}_s`, target: `${id}_t` }, { id: `${id}_f2`, source: `${id}_t`, target: `${id}_e` }] });
  return { pools: [pool('a', 'Leser'), pool('b', 'Verlag'), pool('c', 'Bibliothek')],
    messageFlows: [{ id: 'm1', source: 'a_t', target: 'c_t' }] };
};
const topDown = ({ coordMap }) => Object.entries(coordMap.poolCoords).sort(([, x], [, y]) => x.y - y.y).map(([id]) => id);
const sparseLanes = () => JSON.parse(readFileSync(new URL('../../tests/fixtures/sparse-lanes.json', import.meta.url), 'utf8'));

describe('layoutStage', () => {
  test('lays out every node and every flow and reports ELK infos as a list', async () => {
    const { coordMap, layoutInfos } = await layoutStage(minimal(), {});
    expect(Object.keys(coordMap.coords).sort()).toEqual(['e', 's', 't']);
    expect(Object.keys(coordMap.edgeCoords).sort()).toEqual(['f1', 'f2']);
    expect(Array.isArray(layoutInfos)).toBe(true);
  });
  test('the same model and options give the same coordMap twice', async () => {
    const a = await layoutStage(minimal(), {}), b = await layoutStage(minimal(), {});
    expect(JSON.stringify(a.coordMap)).toBe(JSON.stringify(b.coordMap));
  });
  test("opts.poolOrder 'declared' keeps the participants as written, 'auto' moves the partners together", async () => {
    expect(topDown(await layoutStage(collaboration(), { poolOrder: 'declared' }))).toEqual(['a', 'b', 'c']);
    expect(topDown(await layoutStage(collaboration(), { poolOrder: 'auto' }))).not.toEqual(['a', 'b', 'c']);
  });
  test('an explicit refine argument wins over opts.visualRefinement', async () => {
    const run = async (...args) => JSON.stringify((await layoutStage(sparseLanes(), ...args)).coordMap);
    const off = await run({ visualRefinement: false });
    const on = await run({ visualRefinement: true });
    expect(on).not.toBe(off);
    expect(await run({ visualRefinement: false }, resolveRefinement(true))).toBe(on);
    expect(await run({ visualRefinement: true }, resolveRefinement(false))).toBe(off);
  });
});
