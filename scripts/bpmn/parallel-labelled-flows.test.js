/**
 * Two labelled sequence flows between the same pair of nodes. ELK's post-compaction stops with
 * "Invalid hitboxes for scanline constraint calculation" when both labels sit at the centre of
 * parallel flows between two shapes of the same size (gateway → gateway, task → task,
 * event → event). runElkLayout lays such a graph out again with all but the first label of each
 * pair at the source end; every other graph keeps its ELK input. Labels are placed by
 * coordinates.js afterwards, so both stay in the output.
 */
import { describe, test, expect } from '@jest/globals';
import ELK from 'elkjs/lib/elk.bundled.js';
import { runPipeline } from './pipeline.js';
import { runElkLayout, elkDefaults } from './layout.js';

const CATALOG = { scheme: 'demi', actors: [{ id: 'clerk', name: 'Clerk', kind: 'role' }] };
const D = [{ type: 'D', actor: 'clerk' }];
const copy = (v) => JSON.parse(JSON.stringify(v));

const model = (nodes, edges) => ({ $schemaVersion: '2.0', language: 'en', id: 'Process_Order', name: 'Handle order', nodes, edges });

/** Order handling with two labelled flows from `a` to `b`, for each pair of same-size shapes. */
const MODELS = {
  'gateway → gateway': model([
    { id: 'start', type: 'startEvent', name: 'Order received' },
    { id: 'check', type: 'userTask', name: 'Check order', assignments: D },
    { id: 'a', type: 'exclusiveGateway', name: 'Order complete?' },
    { id: 'b', type: 'exclusiveGateway' },
    { id: 'file', type: 'userTask', name: 'File order', assignments: D },
    { id: 'end', type: 'endEvent', name: 'Order handled' },
  ], [
    { source: 'start', target: 'check' }, { source: 'check', target: 'a' },
    { id: 'f_yes', source: 'a', target: 'b', label: 'yes' }, { id: 'f_no', source: 'a', target: 'b', label: 'no' },
    { source: 'b', target: 'file' }, { source: 'file', target: 'end' },
  ]),
  'task → task': model([
    { id: 'start', type: 'startEvent', name: 'Order received' },
    { id: 'a', type: 'userTask', name: 'Check order', assignments: D },
    { id: 'b', type: 'userTask', name: 'Ship order', assignments: D },
    { id: 'end', type: 'endEvent', name: 'Order handled' },
  ], [
    { source: 'start', target: 'a' },
    { id: 'f_yes', source: 'a', target: 'b', label: 'yes' }, { id: 'f_no', source: 'a', target: 'b', label: 'no' },
    { source: 'b', target: 'end' },
  ]),
  'event → event': model([
    { id: 'a', type: 'startEvent', name: 'Order received' },
    { id: 'b', type: 'endEvent', name: 'Order handled' },
  ], [
    { id: 'f_yes', source: 'a', target: 'b', label: 'yes' }, { id: 'f_no', source: 'a', target: 'b', label: 'no' },
  ]),
};

describe('two labelled flows between the same pair of nodes', () => {
  test.each(Object.keys(MODELS))('%s: XML and SVG are written, with both labels', async (name) => {
    const r = await runPipeline(copy(MODELS[name]), { catalog: copy(CATALOG) });
    expect(r.validation.errors).toEqual([]);
    expect(r.bpmnXml).toMatch(/<bpmn:sequenceFlow id="f_yes"[^>]*name="yes"/);
    expect(r.bpmnXml).toMatch(/<bpmn:sequenceFlow id="f_no"[^>]*name="no"/);
    expect(r.bpmnXml).toMatch(/<bpmndi:BPMNEdge id="f_yes_di"[^]*?<bpmndi:BPMNLabel>/);
    expect(r.bpmnXml).toMatch(/<bpmndi:BPMNEdge id="f_no_di"[^]*?<bpmndi:BPMNLabel>/);
    expect(r.svg).toContain('>yes<');
    expect(r.svg).toContain('>no<');
    expect(r.diagnostics.issues).toEqual([]);
  });
});

describe('runElkLayout', () => {
  const node = (id) => ({ id, width: 50, height: 70, labels: [{ text: id }] });
  const edge = (id, text) => ({ id, sources: ['a'], targets: ['b'], labels: [{ text }] });
  const graph = () => ({ id: 'root', properties: elkDefaults(), children: [node('a'), node('b')], edges: [edge('e1', 'yes'), edge('e2', 'no')] });

  test('plain ELK fails on the shape: the guard is needed', async () => {
    await expect(new ELK().layout(graph())).rejects.toThrow(/Invalid hitboxes/);
  });

  test('lays the shape out and keeps both labels on their flows', async () => {
    const r = await runElkLayout(graph());
    expect(r.edges.map((e) => [e.id, e.labels.map((l) => l.text)])).toEqual([['e1', ['yes']], ['e2', ['no']]]);
    expect(r.layoutInfos).toBeUndefined();
  });

  test('the shape with shapes of different sizes, which ELK lays out, keeps its plain layout', async () => {
    const g = graph();
    g.children[1].height = 80;
    // `$H` is an object id elkjs adds, numbered per run
    const plain = (v) => JSON.stringify(v, (k, x) => (k === '$H' ? undefined : x));
    expect(plain(await runElkLayout(copy(g)))).toBe(plain(await new ELK().layout(copy(g))));
  });
});
