import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { collapsedContainers, layoutSubPlanes, subPlaneDiagnostics } from './sub-planes.js';
import { checkDiagramIntegrity } from './di-check.js';
import { runPipeline, generateDiagramSet } from './pipeline.js';
import { bpmnToLogicCore, bpmnToLogicCoreLegacy } from './import.js';
import { loadCatalog } from '../shared/catalog.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), 'utf8'));
const collapsed = () => fixture('subprocess-collapsed-children.json');
/** A collapsed container inside an expanded subprocess (`reg`) and one inside a collapsed one (`inner`). */
const nested = () => fixture('sichten/bibliothek-ausleihe-tief.json');
/** An expanded subprocess, with colours, inside a collapsed one. */
const ausweis = () => fixture('bibliothek-ausleihe-ausweis.json');
/** `inner` between a start and an end event. */
const around = (id, inner, extra = []) => ({
  nodes: [{ id: `${id}_s`, type: 'startEvent', name: `Start ${id}` }, inner, { id: `${id}_e`, type: 'endEvent', name: `Ende ${id}` }, ...extra],
  edges: [{ id: `${id}_1`, source: `${id}_s`, target: inner.id }, { id: `${id}_2`, source: inner.id, target: `${id}_e` }],
});
/** Collapsed A holds expanded B, B holds collapsed C, and C holds a data object, a note and a group. */
const threeLevels = () => ({
  id: 'p', name: 'Ausleihe',
  ...around('p', { id: 'A', type: 'subProcess', name: 'Ausweis prüfen',
    ...around('A', { id: 'B', type: 'subProcess', name: 'Gebühr kassieren', isExpanded: true,
      ...around('B', { id: 'C', type: 'subProcess', name: 'Gebühr buchen',
        ...around('C', { id: 't', type: 'task', name: 'Betrag buchen' }, [
          { id: 'd', type: 'dataObjectReference', name: 'Beleg' },
          { id: 'n', type: 'textAnnotation', name: 'Nur am Tresen' },
          { id: 'g', type: 'group', name: 'Kasse' }]) }) }) }),
});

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

  test('nor an id of the main diagram, nor the one a data object is written under (<id>_do)', async () => {
    // Written: DataObjectReference `BPMNDiagram_A` and its DataObject `BPMNDiagram_A_do`; the plane `BPMNPlane_1`.
    const lc = threeLevels();
    const A = lc.nodes[1];
    A.id = 'A_do';
    for (const e of lc.edges) for (const end of ['source', 'target']) if (e[end] === 'A') e[end] = 'A_do';
    lc.nodes.push({ id: 'BPMNDiagram_A', type: 'dataObjectReference', name: 'Karte' });
    const C = A.nodes[1].nodes[1];
    C.id = '1';
    for (const e of A.nodes[1].edges) for (const end of ['source', 'target']) if (e[end] === 'C') e[end] = '1';
    const { bpmnXml, coordMap } = await runPipeline(lc, { collapsedSubPlanes: true });
    expect(coordMap.subPlanes.map((p) => [p.diagramId, p.planeId])).toEqual([
      ['BPMNDiagram_A_do_2', 'BPMNPlane_A_do'], ['BPMNDiagram_1_2', 'BPMNPlane_1_2']]);
    const ids = [...bpmnXml.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  test('an artifact inside a further collapsed container gets its place in that container\'s plane only', async () => {
    const lc = threeLevels();
    const planes = await layoutSubPlanes(lc, {});
    const drawnIn = (id) => planes.filter((p) => p.coordMap.coords[id]).map((p) => p.containerId);
    expect(planes.map((p) => p.containerId)).toEqual(['A', 'C']);
    expect(['C', 'd', 'n', 'g', 't'].map((id) => [id, drawnIn(id)])).toEqual([
      ['C', ['A']], ['d', ['C']], ['n', ['C']], ['g', ['C']], ['t', ['C']]]);
    // An artifact of the plane itself stays: in A, and in the expanded B drawn inside it.
    lc.nodes[1].nodes.push({ id: 'a_note', type: 'textAnnotation', name: 'Nur mit Foto' });
    lc.nodes[1].nodes[1].nodes.push({ id: 'b_note', type: 'textAnnotation', name: 'Bar oder Karte' });
    expect(Object.keys((await layoutSubPlanes(lc, {}))[0].coordMap.coords)).toEqual(expect.arrayContaining(['a_note', 'b_note']));
    // A container that holds nothing but artifacts is still drawn as one box of the plane around it.
    const C = lc.nodes[1].nodes[1].nodes[1];
    C.nodes = [{ id: 'd', type: 'dataObjectReference', name: 'Beleg' }];
    C.edges = [];
    const only = await layoutSubPlanes(lc, {});
    expect(only[0].coordMap.coords.C).toEqual(expect.objectContaining({ w: planes[0].coordMap.coords.C.w, h: planes[0].coordMap.coords.C.h }));
    expect(Object.keys(only[1].coordMap.coords)).toEqual(['d']);
  });

  test('such an artifact gives no finding in the plane around it: the switch adds no ERROR', async () => {
    const off = await runPipeline(threeLevels());
    const on = await runPipeline(threeLevels(), { collapsedSubPlanes: true });
    expect(off.diagnostics).toEqual({ ok: true, issues: [] });
    expect(on.diagnostics).toEqual(off.diagnostics);
  });

  test('elkWrapping never reaches a sub-plane; the other layout options do', async () => {
    // Long enough that the main diagram, with the same chain at the top level, does wrap.
    const steps = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, type: 'task', name: `Schritt ${i}` }));
    const nodes = [{ id: 'on', type: 'startEvent', name: 'Beginn' }, ...steps, { id: 'off', type: 'endEvent', name: 'Fertig' }];
    const chain = { nodes, edges: nodes.slice(1).map((n, i) => ({ id: `k${i}`, source: nodes[i].id, target: n.id })) };
    const rows = (coords) => new Set(steps.map((t) => coords[t.id].y)).size;
    const lc = { id: 'p', name: 'Ausleihe', ...around('p', { id: 'A', type: 'subProcess', name: 'Regal prüfen', ...structuredClone(chain) }) };
    for (const elkWrapping of ['auto', 'always']) {
      expect(rows((await runPipeline({ id: 'q', name: 'Regal prüfen', ...structuredClone(chain) }, { elkWrapping })).coordMap.coords)).toBeGreaterThan(1);
      expect(rows((await layoutSubPlanes(lc, { elkWrapping }))[0].coordMap.coords)).toBe(1);
    }
    const plain = await layoutSubPlanes(collapsed(), {});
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

  test('a plane is written as the main diagram of the same content: every shape, flow and label, also in an expanded subprocess', async () => {
    const lc = threeLevels();
    const [, A] = lc.nodes;
    const [, B] = A.nodes;
    A.edges[0].label = 'vollständig';
    B.edges[0].label = 'bar bezahlt';
    const C = B.nodes[1];
    C.nodes = C.nodes.filter((n) => !['d', 'n', 'g'].includes(n.id)); // the main diagram still gives them a place
    const content = (xml, plane) => xml.match(new RegExp(`<bpmndi:BPMNPlane id="${plane}"[^>]*>([\\s\\S]*?)</bpmndi:BPMNPlane>`))[1];
    const alone = content((await runPipeline({ id: 'A', name: A.name, nodes: A.nodes, edges: A.edges })).bpmnXml, 'BPMNPlane_1');
    // The names of A's and B's start and end event, and the two flow labels.
    expect(alone.match(/<bpmndi:BPMNLabel>/g).length).toBeGreaterThanOrEqual(6);
    expect(content((await runPipeline(lc, ON)).bpmnXml, 'BPMNPlane_A')).toBe(alone);
  });

  test('a view switches it on; an option of the call wins, and anything but a boolean is refused', async () => {
    const view = { view: 'sub-planes', version: '1.0', layout: { collapsedSubPlanes: true } };
    expect(diagramIds((await runPipeline(collapsed(), { view })).bpmnXml)).toHaveLength(3);
    expect(diagramIds((await runPipeline(collapsed(), { view, collapsedSubPlanes: false })).bpmnXml)).toHaveLength(1);
    await expect(runPipeline(collapsed(), { collapsedSubPlanes: 'false' })).rejects.toThrow(TypeError);
    await expect(runPipeline(collapsed(), { view: { ...view, layout: { collapsedSubPlanes: 'true' } } })).rejects.toThrow(/\/layout\/collapsedSubPlanes/);
  });

  // The writer's invariant instead of a diagram check of its own.
  test.each(['subprocess-collapsed-children.json', 'sichten/bibliothek-ausleihe-tief.json', 'bibliothek-ausleihe-ausweis.json'])(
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

  test('the DI08 threshold given applies, not the default of the check', () => {
    // The last segment runs 12 px along the top side of b.
    const plane = {
      planeId: 'BPMNPlane_X',
      lc: { id: 'X', nodes: [{ id: 'a', type: 'task' }, { id: 'b', type: 'task' }], edges: [{ id: 'f', source: 'a', target: 'b' }] },
      coordMap: { coords: { a: { x: 0, y: 0, w: 100, h: 80 }, b: { x: 200, y: 40, w: 100, h: 80 } },
        edgeCoords: { f: [{ x: 100, y: 40 }, { x: 212, y: 40 }] }, edgeLabels: {}, nodeLabels: {} },
    };
    expect(subPlaneDiagnostics([plane], 5).map((i) => i.code)).toEqual(['DI08']);
    expect(subPlaneDiagnostics([plane], 20)).toEqual([]);
  });

  // Two flows with one id, in the collapsed subprocess and in the expanded one inside it: no rule
  // reports it, and one flow is drawn on the other's route. Should a rule ever refuse such a model,
  // this needs another ERROR inside a sub-plane only, not a weaker test.
  test('an ERROR inside a sub-plane only makes diagnostics.ok false', async () => {
    const lc = threeLevels();
    lc.nodes[1].nodes[1].edges[0].id = 'A_1';
    expect((await runPipeline(lc)).diagnostics).toEqual({ ok: true, issues: [] });
    const { diagnostics } = await runPipeline(lc, ON);
    expect(diagnostics.ok).toBe(false);
    expect(diagnostics.issues.map((i) => [i.code, i.severity, i.elements.at(-1)])).toContainEqual(['DI07', 'ERROR', 'BPMNPlane_A']);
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

describe('the way back and the other surfaces', () => {
  /** What the diagrams carry beside the semantics: `isExpanded` and the colours, at every depth. */
  const pick = (c) => (c.nodes ?? []).map((n) => ({
    id: n.id, type: n.type, name: n.name, isExpanded: n.isExpanded === true, color: n.color ?? null,
    nodes: pick(n), edges: (n.edges ?? []).map(({ id, source, target }) => [id, source, target]),
  }));
  const READERS = [['bpmnToLogicCore', bpmnToLogicCore], ['bpmnToLogicCoreLegacy', async (xml) => bpmnToLogicCoreLegacy(xml)]];

  test.each(READERS)('%s gives the model back, isExpanded and colours inside collapsed containers included', async (_name, read) => {
    for (const model of [ausweis, nested]) {
      expect(pick(await read((await runPipeline(model(), ON)).bpmnXml))).toEqual(pick(model()));
    }
  });

  test('both importers give the same Logic-Core', async () => {
    for (const model of [ausweis, nested, collapsed]) {
      const { bpmnXml } = await runPipeline(model(), ON);
      expect(await bpmnToLogicCore(bpmnXml)).toEqual(bpmnToLogicCoreLegacy(bpmnXml));
    }
  });

  test('generating from the re-imported model gives the same file', async () => {
    for (const model of [ausweis, nested]) {
      const { bpmnXml } = await runPipeline(model(), ON);
      expect((await runPipeline(await bpmnToLogicCore(bpmnXml), ON)).bpmnXml).toBe(bpmnXml);
    }
  });

  test('without the switch isExpanded and the colours in a collapsed container are lost (known limitation)', async () => {
    const chk = (await bpmnToLogicCore((await runPipeline(ausweis())).bpmnXml)).nodes.find((n) => n.id === 'chk');
    const inner = chk.nodes.find((n) => n.id === 'inner');
    expect(inner.isExpanded).toBeUndefined();
    expect(inner.color).toBeUndefined();
  });

  test('format 2.0 under the view rollen: the content of the collapsed subprocess gets its plane, without findings', async () => {
    const root = new URL('../../tests/fixtures-v2/', import.meta.url);
    const lc = JSON.parse(readFileSync(new URL('sichten/bestellung-rechnung-zugeklappt.json', root), 'utf8'));
    const r = await runPipeline(lc, { catalog: loadCatalog(new URL('bestellung-catalog.json', root).pathname), view: { view: 'rollen', version: '1.0', lanes: 'role' }, ...ON });
    expect(diagramIds(r.bpmnXml)).toEqual(['BPMNDiagram_1', 'BPMNDiagram_abrechnen']);
    expect(Object.keys(r.coordMap.subPlanes[0].coordMap.coords).sort()).toEqual(['r_end', 'r_pruefen', 'r_start', 'r_zahlen']);
    expect(r.validation.warnings).toEqual([]);
    expect(r.diagnostics.issues).toEqual([]);
  });

  test('drill-down: the parent has a sub-plane for the container collapsed in the model, not for one it collapses itself', async () => {
    const lc = nested();
    const set = await generateDiagramSet(lc, ON);
    expect(diagramIds(set.parent.bpmnXml)).toEqual(['BPMNDiagram_1', 'BPMNDiagram_chk', 'BPMNDiagram_inner']);
    expect(diagramIds(set.subProcesses.X.bpmnXml)).toEqual(['BPMNDiagram_1', 'BPMNDiagram_reg']);
  });

  // Measured limits: such an element stays in the XML and has no shape or line in any diagram, or only a shape.
  test('ends inside a collapsed container: no diagram draws the message flow or the association', async () => {
    const lc = collapsed();
    const A = lc.pools[0].nodes[1];
    A.nodes.push({ id: 'a_note', type: 'textAnnotation', name: 'By noon' });
    A.nodes[1].type = 'receiveTask';
    lc.collapsedPools = [{ id: 'Office', name: 'Office' }];
    lc.messageFlows = [{ id: 'm1', source: 'Office', target: 'a_task', name: 'Request' }];
    lc.associations = [{ id: 'as1', source: 'a_note', target: 'a_task' }];
    const { bpmnXml } = await runPipeline(lc, ON);
    for (const id of ['m1', 'as1']) {
      expect(bpmnXml).toContain(`id="${id}"`);
      expect(bpmnXml).not.toContain(`bpmnElement="${id}"`);
    }
    expect(bpmnXml.match(/bpmnElement="a_note"/g)).toHaveLength(1);
  });
});
