/**
 * layeredOverrides — the ELK options a view may set (cycle breaking, layer spacing) must reach every
 * layered graph logicCoreToElk builds: a process with and without lanes, a pool with and without
 * lanes, and an expanded subprocess. Row wrapping, by contrast, never reaches a subprocess.
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { logicCoreToElk, layeredOverrides } from './layout.js';

const fx = (n) => JSON.parse(readFileSync(new URL(`../../tests/fixtures/${n}`, import.meta.url), 'utf8'));
const KEY_CB = 'elk.layered.cycleBreaking.strategy';
const KEY_LS = 'elk.layered.spacing.nodeNodeBetweenLayers';
const layeredNodes = (g, out = []) => {
  if (g.properties?.['elk.algorithm'] === 'layered' || g.properties?.[KEY_CB]) out.push(g);
  for (const c of g.children ?? []) layeredNodes(c, out);
  return out;
};

describe('layeredOverrides', () => {
  test('maps the view values and leaves unset keys out', () => {
    expect(layeredOverrides({})).toEqual({});
    expect(layeredOverrides({ cycleBreaking: 'depth-first', layerSpacing: 110 }))
      .toEqual({ [KEY_CB]: 'DEPTH_FIRST', [KEY_LS]: '110' });
    expect(layeredOverrides({ cycleBreaking: 'model-order-greedy' })).toEqual({ [KEY_CB]: 'GREEDY_MODEL_ORDER' });
  });
  test('refuses a value outside the schema', () => {
    expect(() => layeredOverrides({ cycleBreaking: 'DEPTH_FIRST' })).toThrow(TypeError);
    expect(() => layeredOverrides({ layerSpacing: '110' })).toThrow(TypeError);
    expect(() => layeredOverrides({ layerSpacing: 19 })).toThrow(RangeError);
    expect(() => layeredOverrides({ layerSpacing: 401 })).toThrow(RangeError);
  });
});

const inline = () => ({ id: 'p', name: 'Medium zurückgeben', nodes: [
  { id: 's', type: 'startEvent', name: 'Medium abgegeben' }, { id: 't', type: 'task', name: 'Rückgabe buchen' }, { id: 'e', type: 'endEvent', name: 'Rückgabe gebucht' }],
  edges: [{ id: 'f1', source: 's', target: 't' }, { id: 'f2', source: 't', target: 'e' }] });

// An expanded subprocess in an expanded subprocess, without lanes; as a process or as a pool.
const sub = (id, nodes) => ({ id, type: 'subProcess', name: 'Rückgabe bearbeiten', isExpanded: true, nodes, edges: [] });
const nested = () => ({ id: 'p', name: 'Medium zurückgeben', nodes: [sub('outer', [sub('inner', [{ id: 't', type: 'task', name: 'Rückgabe buchen' }])])], edges: [] });

// `ids`: the ELK ids that must carry the overrides. Together the rows reach all four places that build a layered graph,
// and every call that hands the overrides on to a subprocess.
describe.each([
  ['single process without pools and lanes', inline, ['root']],
  ['single process with lanes', () => fx('nested-lanes-role-system.json'), ['pool']],
  ['pool with lanes', () => fx('example-schadenmeldung.json'), ['Process_Schaden']],
  ['pool without lanes', () => fx('wrapping-back-edge.json'), ['Process_Rework']],
  ['expanded subprocess in a pool', () => fx('expanded-subprocess.json'), ['sub1']],
  ['nested subprocess in a process without pools and lanes', nested, ['root', 'outer', 'inner']],
  ['nested subprocess in a pool without lanes', () => ({ pools: [nested()] }), ['p', 'outer', 'inner']],
])('logicCoreToElk on a %s', (_k, make, ids) => {
  test('every layered graph carries the overrides, including the named ones; no expanded subprocess gets wrapping', () => {
    const g = logicCoreToElk(make(), { cycleBreaking: 'depth-first', layerSpacing: 110, elkWrapping: 'always' });
    const nodes = layeredNodes(g);
    expect(nodes.map((n) => n.id)).toEqual(expect.arrayContaining(ids));
    for (const n of nodes) expect([n.properties[KEY_CB], n.properties[KEY_LS]]).toEqual(['DEPTH_FIRST', '110']);
    // buildElkNode marks an expanded subprocess with _isExpanded
    for (const n of nodes.filter((x) => x._isExpanded)) {
      expect(Object.keys(n.properties).filter((k) => k.startsWith('elk.layered.wrapping.'))).toEqual([]);
    }
  });
  test('without overrides every layered graph keeps the config.json values', () => {
    for (const n of layeredNodes(logicCoreToElk(make(), {}))) {
      expect([n.properties[KEY_CB], n.properties[KEY_LS]]).toEqual(['GREEDY_MODEL_ORDER', '80']);
    }
  });
});
