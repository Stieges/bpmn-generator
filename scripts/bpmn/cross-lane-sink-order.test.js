import { expect, test } from '@jest/globals';
import { logicCoreToElk, runElkLayout } from './layout.js';
import { runPipeline } from './pipeline.js';

const model = () => ({
  id: 'p',
  name: 'Process request',
  lanes: [{ id: 'upper', name: 'Intake' }, { id: 'lower', name: 'Support' }],
  nodes: [
    { id: 's', lane: 'upper', type: 'startEvent', name: 'Request received' },
    { id: 'g', lane: 'upper', type: 'exclusiveGateway', name: 'Send to support?' },
    { id: 'a', lane: 'upper', type: 'task', name: 'Review request' },
    { id: 'b', lane: 'upper', type: 'task', name: 'Prepare response' },
    { id: 'e', lane: 'upper', type: 'endEvent', name: 'Request handled' },
    { id: 'handoff', lane: 'lower', type: 'task', name: 'Receive handoff' },
    { id: 'sink', lane: 'lower', type: 'task', name: 'Record handoff' },
  ],
  edges: [
    { id: 'start', source: 's', target: 'g' },
    { id: 'down', source: 'g', target: 'handoff', label: 'Yes' },
    { id: 'stay', source: 'g', target: 'a', label: 'No' },
    { id: 'ab', source: 'a', target: 'b' },
    { id: 'be', source: 'b', target: 'e' },
    { id: 'terminal', source: 'handoff', target: 'sink' },
  ],
});
const outs = graph => graph.edges.filter(edge => edge.sources[0] === 'g').map(edge => edge.id);
const constraint = (graph, id) => graph.children.find(node => node.id === id).properties['elk.layered.layerConstraint'];

test('the lane-order option changes ELK order and puts only the terminal handoff in the last layer', async () => {
  const ordinary = logicCoreToElk(model());
  expect(outs(ordinary)).toEqual(['down', 'stay']);
  expect(constraint(ordinary, 'sink')).toBeUndefined();

  const lc = model();
  const ordered = logicCoreToElk(lc, { crossLaneSinkOrdering: true });
  expect(outs(ordered)).toEqual(['stay', 'down']);
  expect(constraint(ordered, 'handoff')).toBeUndefined();
  expect(constraint(ordered, 'sink')).toBe('LAST');
  expect(lc.edges.map(edge => edge.id)).toEqual(['start', 'down', 'stay', 'ab', 'be', 'terminal']);
  const layout = await runElkLayout(ordered);
  const x = id => layout.children.find(node => node.id === id).x;
  expect(x('sink')).toBeGreaterThan(x('b'));
}, 30_000);

test('the lane-order view leaves the authored default-flow decision intact', async () => {
  const view = { view: 'lane-order', version: '1.0', layout: { crossLaneSinkOrdering: true } };
  const { bpmnXml, coordMap } = await runPipeline(model(), { view });
  expect(bpmnXml).toMatch(/<bpmn:exclusiveGateway[^>]*\bdefault="stay"/);
  expect(coordMap.coords.sink.x).toBeGreaterThan(coordMap.coords.b.x);
}, 30_000);
