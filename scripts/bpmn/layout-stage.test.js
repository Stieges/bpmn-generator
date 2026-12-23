import { describe, test, expect } from '@jest/globals';
import { layoutStage } from './layout-stage.js';

const minimal = () => ({ id: 'p', name: 'Medium zurückgeben', nodes: [
  { id: 's', type: 'startEvent', name: 'Medium abgegeben' },
  { id: 't', type: 'task', name: 'Rückgabe buchen' },
  { id: 'e', type: 'endEvent', name: 'Rückgabe gebucht' }],
  edges: [{ id: 'f1', source: 's', target: 't' }, { id: 'f2', source: 't', target: 'e' }] });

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
});
