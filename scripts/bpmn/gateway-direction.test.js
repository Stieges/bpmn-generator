/**
 * Gateway direction from the flow counts, and no empty condition on a gateway's lone outgoing flow.
 *
 * `gatewayDirection` follows the numbers of incoming and outgoing sequence flows wherever they are
 * unambiguous: several in and one out is Converging, one in and several out is Diverging, several
 * of both is Mixed. The `has_join` hint decides only when neither side has more than one flow. A
 * join written without `has_join` used to come out Diverging, and its lone outgoing flow was then
 * treated as a conditional split and got an empty `conditionExpression` (idea from #136).
 */
import { describe, test, expect } from '@jest/globals';
import { inferGatewayDirections, resolveFlowSemantics } from './topology.js';
import { runPipeline } from './pipeline.js';
import { bpmnToLogicCore, bpmnToLogicCoreLegacy } from './import.js';

const directionOf = (gateway, ins, outs) => {
  const nodes = [{ id: 'gw', type: 'exclusiveGateway', name: '', ...gateway }];
  const edges = [
    ...Array.from({ length: ins }, (_, i) => ({ id: `in${i}`, source: `a${i}`, target: 'gw' })),
    ...Array.from({ length: outs }, (_, i) => ({ id: `out${i}`, source: 'gw', target: `b${i}` })),
  ];
  inferGatewayDirections(nodes, edges);
  return nodes[0]._direction;
};

describe('gatewayDirection follows the flow counts', () => {
  test.each([
    ['several in, one out, no hint', 'Converging', {}, 2, 1],
    ['several in, one out, has_join false', 'Converging', { has_join: false }, 3, 1],
    ['several in, none out', 'Converging', {}, 2, 0],
    ['one in, several out, has_join true', 'Diverging', { has_join: true }, 1, 2],
    ['several in, several out, has_join true', 'Mixed', { has_join: true }, 2, 2],
    ['several in, several out, no hint', 'Mixed', {}, 2, 3],
  ])('%s → %s', (_label, expected, gateway, ins, outs) => {
    expect(directionOf(gateway, ins, outs)).toBe(expected);
  });

  test.each([
    ['one in, one out, has_join true', 'Converging', { has_join: true }, 1, 1],
    ['one in, one out, no hint', 'Diverging', {}, 1, 1],
    ['no flows, has_join true', 'Converging', { has_join: true }, 0, 0],
  ])('the hint decides only when neither side has several flows: %s → %s', (_label, expected, gateway, ins, outs) => {
    expect(directionOf(gateway, ins, outs)).toBe(expected);
  });
});

describe('a gateway\'s lone outgoing flow never gets an empty condition', () => {
  const join = (extra = {}) => ({
    nodes: [{ id: 'gw', type: 'exclusiveGateway', name: '', ...extra }],
    edges: [
      { id: 'f1', source: 'a', target: 'gw' },
      { id: 'f2', source: 'b', target: 'gw' },
      { id: 'f3', source: 'gw', target: 'c' },
    ],
  });

  test('a join without has_join: no condition on its outgoing flow', () => {
    const { nodes, edges } = join();
    expect(resolveFlowSemantics(nodes, edges).conditionById.has('f3')).toBe(false);
  });

  test('a one-in, one-out exclusive gateway without has_join: no empty condition', () => {
    const nodes = [{ id: 'gw', type: 'exclusiveGateway', name: 'Paid?' }];
    const edges = [{ id: 'f1', source: 'a', target: 'gw' }, { id: 'f2', source: 'gw', target: 'c' }];
    expect(resolveFlowSemantics(nodes, edges).conditionById.has('f2')).toBe(false);
  });

  test('the same gateway with a labelled lone flow keeps the label as its condition', () => {
    const nodes = [{ id: 'gw', type: 'exclusiveGateway', name: 'Paid?' }];
    const edges = [{ id: 'f1', source: 'a', target: 'gw' }, { id: 'f2', source: 'gw', target: 'c', label: 'yes' }];
    expect(resolveFlowSemantics(nodes, edges).conditionById.get('f2')).toBe('yes');
  });

  test('a split still gets its inferred conditions and default', () => {
    const nodes = [{ id: 'gw', type: 'exclusiveGateway', name: 'In stock?' }];
    const edges = [
      { id: 'f1', source: 'a', target: 'gw' },
      { id: 'f2', source: 'gw', target: 'b', label: 'yes' },
      { id: 'f3', source: 'gw', target: 'c', label: 'no' },
    ];
    const { conditionById, defaultBySource } = resolveFlowSemantics(nodes, edges);
    expect(conditionById.get('f2')).toBe('yes');
    expect(defaultBySource.get('gw')).toBe('f3');
  });
});

describe('the flows leaving a mixed gateway', () => {
  // f1 and f2 enter gw, f3 and f4 leave it
  const mixed = (type, last = {}) => resolveFlowSemantics(
    [{ id: 'a', type: 'task' }, { id: 'b', type: 'task' }, { id: 'gw', type }, { id: 'c', type: 'task' }, { id: 'd', type: 'task' }],
    [{ id: 'f1', source: 'a', target: 'gw' }, { id: 'f2', source: 'b', target: 'gw' },
      { id: 'f3', source: 'gw', target: 'c', label: 'yes' }, { id: 'f4', source: 'gw', target: 'd', label: 'no', ...last }]);

  test.each(['exclusiveGateway', 'inclusiveGateway'])('a mixed %s conditions its flows like a split', (type) => {
    const { conditionById, defaultBySource } = mixed(type);
    expect([...conditionById]).toEqual([['f3', 'yes']]);
    expect([...defaultBySource]).toEqual([['gw', 'f4']]);
    expect(mixed(type, { condition: 'x > 1' }).conditionById.get('f4')).toBe('x > 1');
    expect(mixed(type, { condition: 'x > 1' }).defaultBySource.get('gw')).toBe('f3');
  });

  test.each(['parallelGateway', 'eventBasedGateway', 'complexGateway'])('a mixed %s gets neither', (type) => {
    const { conditionById, defaultBySource } = mixed(type);
    expect([conditionById.size, defaultBySource.size]).toEqual([0, 0]);
  });
});

describe('an order process whose joins carry no has_join', () => {
  // Neutral domain: order handling. The XOR join `gw_merge` and the AND join `gw_sync` have no
  // `has_join`; both used to be written Diverging, and `gw_merge`'s outgoing flow got an empty
  // condition.
  const model = () => ({
    pools: [{
      id: 'p_shop', name: 'Shop',
      lanes: [{ id: 'l_sales', name: 'Sales' }],
      nodes: [
        { id: 'ev_start', type: 'startEvent', name: 'Order received', lane: 'l_sales' },
        { id: 'gw_stock', type: 'exclusiveGateway', name: 'Items in stock?', lane: 'l_sales' },
        { id: 't_reserve', type: 'task', name: 'Reserve items', lane: 'l_sales' },
        { id: 't_reorder', type: 'task', name: 'Reorder items', lane: 'l_sales' },
        { id: 'gw_merge', type: 'exclusiveGateway', name: '', lane: 'l_sales' },
        { id: 'gw_fork', type: 'parallelGateway', name: '', lane: 'l_sales' },
        { id: 't_invoice', type: 'task', name: 'Send invoice', lane: 'l_sales' },
        { id: 't_pack', type: 'task', name: 'Pack parcel', lane: 'l_sales' },
        { id: 'gw_sync', type: 'parallelGateway', name: '', lane: 'l_sales' },
        { id: 'ev_end', type: 'endEvent', name: 'Order shipped', lane: 'l_sales' },
      ],
      edges: [
        { source: 'ev_start', target: 'gw_stock' },
        { source: 'gw_stock', target: 't_reserve', label: 'yes' },
        { source: 'gw_stock', target: 't_reorder', label: 'no' },
        { source: 't_reserve', target: 'gw_merge' },
        { source: 't_reorder', target: 'gw_merge' },
        { source: 'gw_merge', target: 'gw_fork' },
        { source: 'gw_fork', target: 't_invoice' },
        { source: 'gw_fork', target: 't_pack' },
        { source: 't_invoice', target: 'gw_sync' },
        { source: 't_pack', target: 'gw_sync' },
        { source: 'gw_sync', target: 'ev_end' },
      ],
    }],
  });
  const directionIn = (xml, id) => xml.match(new RegExp(`<bpmn:\\w+Gateway id="${id}"[^>]*gatewayDirection="(\\w+)"`))?.[1];

  test('both joins are written Converging, the splits Diverging, and no condition is empty', async () => {
    const { bpmnXml } = await runPipeline(model());
    expect(directionIn(bpmnXml, 'gw_merge')).toBe('Converging');
    expect(directionIn(bpmnXml, 'gw_sync')).toBe('Converging');
    expect(directionIn(bpmnXml, 'gw_stock')).toBe('Diverging');
    expect(directionIn(bpmnXml, 'gw_fork')).toBe('Diverging');
    expect(bpmnXml).not.toMatch(/<bpmn:conditionExpression[^>]*>\s*<\/bpmn:conditionExpression>/);
    expect(bpmnXml).not.toMatch(/<bpmn:conditionExpression[^>]*\/>/);
  });

  test.each([
    ['bpmnToLogicCore', bpmnToLogicCore],
    ['bpmnToLogicCoreLegacy', async (xml) => bpmnToLogicCoreLegacy(xml)],
  ])('%s reads the joins back as joins, and the regenerated process is the same', async (_name, read) => {
    const first = await runPipeline(model());
    const back = await read(first.bpmnXml);
    const nodes = (back.pools?.[0] ?? back).nodes;
    expect(nodes.find((n) => n.id === 'gw_merge').has_join).toBe(true);
    expect(nodes.find((n) => n.id === 'gw_sync').has_join).toBe(true);
    expect(nodes.find((n) => n.id === 'gw_stock').has_join).toBeUndefined();
    // The process element, not the whole file: a single-pool import comes back without its pool,
    // which shifts the diagram by the pool offset, a difference this change does not touch.
    const processOf = (xml) => xml.match(/<bpmn:process [\s\S]*?<\/bpmn:process>/)[0];
    const second = await runPipeline(back);
    expect(processOf(second.bpmnXml)).toBe(processOf(first.bpmnXml));
  });
});
