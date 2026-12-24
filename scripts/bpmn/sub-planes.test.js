import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { collapsedContainers, layoutSubPlanes, subPlaneDiagnostics } from './sub-planes.js';
import { checkDiagramIntegrity } from './di-check.js';
import { runPipeline } from './pipeline.js';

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

const ON = { collapsedSubPlanes: true };
/** The file without the diagrams of the sub-planes. */
const mainOnly = (xml) => xml.replace(/\s*<bpmndi:BPMNDiagram id="BPMNDiagram_(?!1")[\s\S]*?<\/bpmndi:BPMNDiagram>/g, '');
const diagramIds = (xml) => [...xml.matchAll(/<bpmndi:BPMNDiagram id="([^"]+)"/g)].map((m) => m[1]);
/** Ids of every node and flow inside a container, at any depth. */
const idsInside = (c) => [...(c.nodes ?? []).flatMap((n) => [n.id, ...idsInside(n)]), ...(c.edges ?? []).map((e) => e.id)];

describe('sub-planes in the written file', () => {
  test.each([
    ['subprocess-collapsed-children.json', ['BPMNDiagram_1', 'BPMNDiagram_A', 'BPMNDiagram_B']],
    ['sichten/bibliothek-ausleihe-tief.json', ['BPMNDiagram_1', 'BPMNDiagram_reg', 'BPMNDiagram_chk', 'BPMNDiagram_inner']],
  ])('%s: the main diagram first and unchanged, then one per container', async (name, ids) => {
    const off = await runPipeline(fixture(name));
    const on = await runPipeline(fixture(name), ON);
    expect(diagramIds(off.bpmnXml)).toEqual(['BPMNDiagram_1']);
    expect(diagramIds(on.bpmnXml)).toEqual(ids);
    expect(mainOnly(on.bpmnXml)).toBe(off.bpmnXml);
    expect(on.svg).toBe(off.svg);
    expect(on.validation).toEqual(off.validation);
    expect(on.diagnostics).toEqual(off.diagnostics);
    expect(off.coordMap).not.toHaveProperty('subPlanes');
  });

  test('a plane names its container; label text and colours are written as in the main diagram', async () => {
    const lc = collapsed();
    const A = lc.pools[0].nodes[1];
    A.nodes[1].color = { fill: '#e3f2fd' };
    A.edges[0].label = 'complete';
    const { bpmnXml } = await runPipeline(lc, ON);
    const plane = bpmnXml.match(/<bpmndi:BPMNPlane id="BPMNPlane_A" bpmnElement="A">[\s\S]*?<\/bpmndi:BPMNPlane>/)[0];
    expect(plane).toMatch(/bpmnElement="a_task"[^>]*bioc:fill="#e3f2fd"/);
    expect(plane).toMatch(/bpmnElement="af1">(?:(?!<\/bpmndi:BPMNEdge>)[\s\S])*<bpmndi:BPMNLabel>/);
  });

  test('a view switches it on; an option of the call wins, and anything but a boolean is refused', async () => {
    const view = { view: 'sub-planes', version: '1.0', layout: { collapsedSubPlanes: true } };
    expect(diagramIds((await runPipeline(collapsed(), { view })).bpmnXml)).toHaveLength(3);
    expect(diagramIds((await runPipeline(collapsed(), { view, collapsedSubPlanes: false })).bpmnXml)).toHaveLength(1);
    await expect(runPipeline(collapsed(), { collapsedSubPlanes: 'false' })).rejects.toThrow(TypeError);
    await expect(runPipeline(collapsed(), { view: { ...view, layout: { collapsedSubPlanes: 'true' } } })).rejects.toThrow(/\/layout\/collapsedSubPlanes/);
  });

  // The writer's invariant instead of a diagram check of its own.
  test.each(['subprocess-collapsed-children.json', 'sichten/bibliothek-ausleihe-tief.json'])(
    '%s: every element inside a collapsed container has DI in exactly one diagram', async (name) => {
      const { bpmnXml } = await runPipeline(fixture(name), ON);
      const ids = [...new Set(collapsedContainers(fixture(name)).flatMap(idsInside))];
      expect(ids.length).toBeGreaterThan(0);
      const count = (id) => (bpmnXml.match(new RegExp(`<bpmndi:BPMN(?:Shape|Edge) [^>]*bpmnElement="${id}"`, 'g')) ?? []).length;
      expect(Object.fromEntries(ids.map((id) => [id, count(id)]))).toEqual(Object.fromEntries(ids.map((id) => [id, 1])));
    });

  test('a finding inside a sub-plane names the plane in message and elements', () => {
    const issues = subPlaneDiagnostics([{
      planeId: 'BPMNPlane_X',
      lc: { id: 'X', nodes: [{ id: 'a', type: 'task' }, { id: 'b', type: 'task' }], edges: [] },
      coordMap: { coords: { a: { x: 0, y: 0, w: 100, h: 80 }, b: { x: 10, y: 10, w: 100, h: 80 } }, edgeCoords: {}, edgeLabels: {}, nodeLabels: {} },
    }], 5);
    expect(issues.map((i) => [i.code, i.severity])).toEqual([['DI12', 'WARNING']]);
    expect(issues[0].message).toMatch(/^\[BPMNPlane_X\] /);
    expect(issues[0].elements).toEqual(['a', 'b', 'BPMNPlane_X']);
  });

  test('edge labels handed back carry the author\'s text, as in the main diagram', async () => {
    const lc = collapsed();
    lc.language = 'de';
    const label = 'Vollständigkeitsprüfungsergebnis';
    lc.pools[0].nodes[1].edges[0].label = label;
    const { coordMap } = await runPipeline(lc, ON);
    const drawn = coordMap.subPlanes[0].coordMap.edgeLabels.af1;
    expect(drawn.lines.length).toBeGreaterThan(1); // broken at a hyphenation point
    expect(drawn.text).toBe(label);
  });
});
