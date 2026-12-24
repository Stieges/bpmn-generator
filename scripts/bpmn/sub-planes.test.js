import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { collapsedContainers, layoutSubPlanes } from './sub-planes.js';
import { checkDiagramIntegrity } from './di-check.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), 'utf8'));
const collapsed = () => fixture('subprocess-collapsed-children.json');
/** A collapsed container inside an expanded subprocess (`reg`) and one inside a collapsed one (`inner`). */
const nested = () => fixture('sichten/bibliothek-ausleihe-tief.json');

describe('layoutSubPlanes: one laid out plane per collapsed container with children', () => {
  test('finds the collapsed containers of subprocess-collapsed-children', () => {
    expect(collapsedContainers(collapsed()).map((n) => n.id)).toEqual(['A', 'B']);
  });

  test('container B, without start and end, passes every layout pass', async () => {
    const planes = await layoutSubPlanes(collapsed(), {});
    expect(planes.map((p) => [p.containerId, p.diagramId, p.planeId])).toEqual([
      ['A', 'BPMNDiagram_A', 'BPMNPlane_A'], ['B', 'BPMNDiagram_B', 'BPMNPlane_B']]);
    const B = planes[1];
    expect(Object.keys(B.coordMap.coords).sort()).toEqual(['b_task1', 'b_task2']);
    expect(Object.keys(B.coordMap.edgeCoords)).toEqual(['bf1']);
    for (const p of planes) expect(checkDiagramIntegrity(p.coordMap, p.lc)).toEqual({ ok: true, issues: [] });
  });

  test('nested: inside an expanded and inside a collapsed container, in document order', async () => {
    expect(collapsedContainers(nested()).map((n) => n.id)).toEqual(['reg', 'chk', 'inner']);
    const planes = await layoutSubPlanes(nested(), {});
    expect(planes.map((p) => [p.containerId, p.diagramId])).toEqual([
      ['reg', 'BPMNDiagram_reg'], ['chk', 'BPMNDiagram_chk'], ['inner', 'BPMNDiagram_inner']]);
    expect(Object.keys(planes[1].coordMap.coords).sort()).toEqual(['c_e', 'c_s', 'inner']); // chk holds inner as one box
    expect(Object.keys(planes[2].coordMap.coords).sort()).toEqual(['i_e', 'i_s', 'i_t']);
    for (const p of planes) expect(checkDiagramIntegrity(p.coordMap, p.lc)).toEqual({ ok: true, issues: [] });
  });

  test('an id the document or the written DI already uses is not taken again', async () => {
    const lc = collapsed();
    const pool = lc.pools[0];
    pool.nodes.find((n) => n.id === 'mid').id = 'BPMNDiagram_A';
    for (const e of pool.edges) {
      if (e.source === 'mid') e.source = 'BPMNDiagram_A';
      if (e.target === 'mid') e.target = 'BPMNDiagram_A';
    }
    // The shape of a node `x` is written as `x_di`: a container `A_di` next to a node `BPMNPlane_A`.
    pool.nodes.find((n) => n.id === 'B').id = 'A_di';
    for (const e of pool.edges) {
      if (e.source === 'B') e.source = 'A_di';
      if (e.target === 'B') e.target = 'A_di';
    }
    pool.nodes.find((n) => n.id === 'start').id = 'BPMNPlane_A';
    pool.edges.find((e) => e.source === 'start').source = 'BPMNPlane_A';
    const planes = await layoutSubPlanes(lc, {});
    expect(planes.map((p) => [p.diagramId, p.planeId])).toEqual([
      ['BPMNDiagram_A_2', 'BPMNPlane_A_2'], ['BPMNDiagram_A_di_2', 'BPMNPlane_A_di_2']]);
  });

  test('elkWrapping never reaches a sub-plane; the other layout options do', async () => {
    const plain = await layoutSubPlanes(collapsed(), {});
    expect(await layoutSubPlanes(collapsed(), { elkWrapping: 'always' })).toEqual(plain);
    const spread = await layoutSubPlanes(collapsed(), { layerSpacing: 200 });
    expect(spread[1].coordMap.coords.b_task2.x).toBeGreaterThan(plain[1].coordMap.coords.b_task2.x);
  });

  test('the model is not changed, and no lane reaches a sub-plane', async () => {
    const lc = collapsed();
    lc.pools[0].nodes[1].nodes[1].lane = 'L';
    const before = JSON.stringify(lc);
    const planes = await layoutSubPlanes(lc, {});
    expect(JSON.stringify(lc)).toBe(before);
    expect(JSON.stringify(planes[0].lc)).not.toContain('"lane"');
  });
});
