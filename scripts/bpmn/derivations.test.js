/**
 * applyDerivations — elements a view adds to the output without changing the author's model.
 * v1 has one derivation, `joinGateways`: an explicit join in front of a
 * non-gateway node that two or more sequence flows enter, at the top level and inside subprocesses.
 */
import { describe, test, expect } from '@jest/globals';
import { applyDerivations, removeDerivedElements } from './derivations.js';
import { bpmnToLogicCore } from './import.js';
import { runPipeline } from './pipeline.js';
import { bpmnToPN, fireTransition, getEnabledTransitions } from './workflow-net.js';

const n = (id, type = 'task', extra = {}) => ({ id, type, name: id, ...extra });
const e = (id, source, target) => ({ id, source, target });
const ON = { joinGateways: true };

/** s → x? → a | b → t → end: `t` has two incoming flows (fa, fb). */
const mergeModel = () => ({
  id: 'p', name: 'P',
  nodes: [n('s', 'startEvent'), n('x', 'exclusiveGateway'), n('a'), n('b'), n('t'), n('end', 'endEvent')],
  edges: [e('f1', 's', 'x'), e('f2', 'x', 'a'), e('f3', 'x', 'b'), e('fa', 'a', 't'), e('fb', 'b', 't'), e('f4', 't', 'end')],
});
const incoming = (proc, id) => proc.edges.filter(x => x.target === id);

describe('applyDerivations — joinGateways', () => {
  test('a task with two incoming flows gets one join gateway in front of it', () => {
    const { lc, derived } = applyDerivations(mergeModel(), ON);
    expect(derived).toEqual([
      { kind: 'joinGateway', id: 'gw_join_t', target: 't', edge: 'flow_gw_join_t_t', process: null },
    ]);
    expect(lc.nodes.find(x => x.id === 'gw_join_t'))
      .toEqual({ id: 'gw_join_t', type: 'exclusiveGateway', has_join: true, _derived: 'joinGateway' });
    expect(incoming(lc, 't')).toEqual([{ ...e('flow_gw_join_t_t', 'gw_join_t', 't'), _derived: 'joinGatewayFlow' }]);
    expect(lc.edges.find(x => x.id === 'fa')).toEqual(e('fa', 'a', 'gw_join_t'));
    expect(lc.edges.find(x => x.id === 'fb')).toEqual(e('fb', 'b', 'gw_join_t'));
  });

  test('the emitted parallel join waits for both tasks in either completion order', async () => {
    const input = mergeModel();
    input.nodes.find(node => node.id === 'x').type = 'parallelGateway';
    const { bpmnXml } = await runPipeline(input, { view: { view: 'test-joins', version: '1.0', derivations: ON } });
    const parsed = await bpmnToLogicCore(bpmnXml);
    const process = parsed.pools?.[0] ?? parsed;
    expect(process.nodes.find(node => node.id === 'gw_join_t')?.type).toBe('parallelGateway');
    const net = bpmnToPN(process);
    const enabled = (marking, node) => getEnabledTransitions(marking, net.transitions, net.arcs)
      .filter(id => net.transitions.get(id).bpmnNodeId === node);
    const fire = (marking, node) => {
      const transitions = enabled(marking, node);
      expect(transitions).toHaveLength(1);
      return fireTransition(marking, transitions[0], net.arcs);
    };
    for (const [first, second] of [['a', 'b'], ['b', 'a']]) {
      let marking = net.initialMarking;
      for (const node of ['s', 'x', first]) marking = fire(marking, node);
      expect(enabled(marking, 'gw_join_t')).toHaveLength(0);
      expect(enabled(marking, 't')).toHaveLength(0);
      for (const node of [second, 'gw_join_t', 't']) marking = fire(marking, node);
      expect(enabled(marking, 't')).toHaveLength(0);
    }
  }, 30000);

  test('a fork with an escaping branch is left as written and reported', async () => {
    const input = mergeModel();
    input.nodes.find(node => node.id === 'x').type = 'parallelGateway';
    input.nodes.push(n('escape', 'endEvent'));
    input.edges.push(e('fx', 'x', 'escape'));
    const { lc, ambiguousJoins } = applyDerivations(input, ON);
    expect(ambiguousJoins).toEqual([{ target: 't', process: null }]);
    expect(lc).toEqual(input);
    const result = await runPipeline(input, { view: { view: 'test-joins', version: '1.0', derivations: ON } });
    expect(result.validation.warnings).toContain('Node "t" may receive tokens from more than one branch of a parallel fork. Add an explicit join gateway that matches the branch semantics.');
  }, 30000);

  test('the derived flow is on the happy path when an incoming flow it gathers is', () => {
    const input = mergeModel();
    input.edges.find(x => x.id === 'fa').isHappyPath = true;
    const { lc } = applyDerivations(input, ON);
    expect(lc.edges.find(x => x.id === 'flow_gw_join_t_t'))
      .toEqual({ id: 'flow_gw_join_t_t', source: 'gw_join_t', target: 't', isHappyPath: true, _derived: 'joinGatewayFlow' });
    expect(lc.edges.find(x => x.id === 'fa')).toEqual({ ...e('fa', 'a', 'gw_join_t'), isHappyPath: true });
  });

  test('without a happy-path flow among the incoming ones the derived flow carries no flag', () => {
    const { lc } = applyDerivations(mergeModel(), ON);
    expect(lc.edges.find(x => x.id === 'flow_gw_join_t_t')).not.toHaveProperty('isHappyPath');
  });

  test('the argument is not changed', () => {
    const input = mergeModel();
    const snapshot = JSON.parse(JSON.stringify(input));
    const { lc } = applyDerivations(input, ON);
    expect(input).toEqual(snapshot);
    expect(lc).not.toBe(input);
  });

  test.each([[{ joinGateways: false }], [{}], [undefined]])('derivations %p derive nothing', (derivations) => {
    const input = mergeModel();
    const { lc, derived } = applyDerivations(input, derivations);
    expect(derived).toEqual([]);
    expect(JSON.stringify(lc)).toBe(JSON.stringify(input));
  });

  test('applying it to its own output derives nothing', () => {
    const once = applyDerivations(mergeModel(), ON).lc;
    const twice = applyDerivations(once, ON);
    expect(twice.derived).toEqual([]);
    expect(twice.lc).toEqual(once);
  });

  test('an id already taken anywhere in the document gets a suffix', () => {
    const input = mergeModel();
    input.lanes = [{ id: 'gw_join_t', name: 'R1' }, { id: 'flow_gw_join_t_2_t', name: 'R2' }];
    const { derived } = applyDerivations(input, ON);
    expect(derived).toEqual([
      { kind: 'joinGateway', id: 'gw_join_t_2', target: 't', edge: 'flow_gw_join_t_2_t_2', process: null },
    ]);
  });

  test('an event that follows an event-based gateway gets no join, even with a second incoming flow', () => {
    // s → ebg → c1 | c2; c2 → r → c1 and r → t, s2 → t: c1 is entered from the event-based gateway
    // and from r, t from r and s2. A join in front of c1 would sit between the gateway and its event.
    const input = {
      id: 'p', name: 'P',
      nodes: [n('s', 'startEvent'), n('ebg', 'eventBasedGateway'), n('c1', 'intermediateCatchEvent'),
        n('c2', 'intermediateCatchEvent'), n('r'), n('s2', 'startEvent'), n('t'), n('end', 'endEvent'), n('end2', 'endEvent')],
      edges: [e('f1', 's', 'ebg'), e('f2', 'ebg', 'c1'), e('f3', 'ebg', 'c2'), e('f4', 'c2', 'r'),
        e('f5', 'r', 'c1'), e('f6', 'c1', 'end'), e('f7', 'r', 't'), e('f8', 's2', 't'), e('f9', 't', 'end2')],
    };
    const { lc, derived } = applyDerivations(input, ON);
    expect(derived.map(d => d.target)).toEqual(['t']);
    expect(incoming(lc, 'c1').map(x => x.id)).toEqual(['f2', 'f5']);
  });

  test('a gateway with two incoming flows is left alone', () => {
    const input = {
      id: 'p',
      nodes: [n('s', 'startEvent'), n('x', 'exclusiveGateway'), n('a'), n('b'), n('m', 'exclusiveGateway'), n('end', 'endEvent')],
      edges: [e('f1', 's', 'x'), e('f2', 'x', 'a'), e('f3', 'x', 'b'), e('fa', 'a', 'm'), e('fb', 'b', 'm'), e('f4', 'm', 'end')],
    };
    expect(applyDerivations(input, ON).derived).toEqual([]);
  });

  test('lanes given as node.lane: the gateway takes the target\'s lane', () => {
    const input = mergeModel();
    input.lanes = [{ id: 'L1', name: 'R1' }, { id: 'L2', name: 'R2' }];
    for (const node of input.nodes) node.lane = node.id === 't' ? 'L2' : 'L1';
    const { lc } = applyDerivations(input, ON);
    expect(lc.nodes.find(x => x.id === 'gw_join_t').lane).toBe('L2');
  });

  test('lanes given as nodeIds: the gateway id lands in the list that holds the target', () => {
    const input = mergeModel();
    input.lanes = [
      { id: 'L1', name: 'R1', nodeIds: ['s', 'x', 'a', 'b'] },
      { id: 'L2', name: 'R2', children: [{ id: 'L2a', name: 'R2a', nodeIds: ['t', 'end'] }] },
    ];
    const { lc } = applyDerivations(input, ON);
    expect(lc.lanes[0].nodeIds).toEqual(['s', 'x', 'a', 'b']);
    expect(lc.lanes[1].children[0].nodeIds).toEqual(['t', 'end', 'gw_join_t']);
    expect(lc.nodes.find(x => x.id === 'gw_join_t')).not.toHaveProperty('lane');
  });

  test('a collaboration: process is the pool id, a message flow into the node does not count', () => {
    const input = {
      pools: [
        { id: 'P1', name: 'A', nodes: [n('s1', 'startEvent'), n('send', 'sendTask'), n('e1', 'endEvent')],
          edges: [e('g1', 's1', 'send'), e('g2', 'send', 'e1')] },
        { id: 'P2', name: 'B', nodes: [n('s2', 'startEvent'), n('wait'), n('t'), n('e2', 'endEvent')],
          edges: [e('h1', 's2', 't'), e('h2', 's2', 'wait'), e('h3', 'wait', 't'), e('h4', 't', 'e2')] },
        { id: 'P3', name: 'C', nodes: [n('s3', 'startEvent'), n('only'), n('e3', 'endEvent')],
          edges: [e('k1', 's3', 'only'), e('k2', 'only', 'e3')] },
      ],
      messageFlows: [{ id: 'm1', source: 'send', target: 'only' }],
    };
    const { lc, derived } = applyDerivations(input, ON);
    expect(derived).toEqual([
      { kind: 'joinGateway', id: 'gw_join_t', target: 't', edge: 'flow_gw_join_t_t', process: 'P2' },
    ]);
    expect(lc.pools[1].nodes.map(x => x.id)).toContain('gw_join_t');
    expect(lc.pools[2]).toEqual(input.pools[2]);
    expect(lc.messageFlows).toEqual(input.messageFlows);
  });

  test('ids of subprocess children count for collisions at the top level', () => {
    const sub = n('sub', 'subProcess', {
      nodes: [n('cs', 'startEvent'), n('ca'), n('gw_join_t')],
      edges: [e('c1', 'cs', 'ca'), e('c2', 'ca', 'gw_join_t')],
    });
    const input = mergeModel();
    input.nodes.splice(5, 0, sub);
    const { lc, derived } = applyDerivations(input, ON);
    expect(derived.map(d => d.id)).toEqual(['gw_join_t_2']);
    expect(lc.nodes.find(x => x.id === 'sub')).toEqual(sub);
  });
});

describe('applyDerivations — joinGateways inside subprocesses', () => {
  /** cs → cx? → ca | cb → ct → ce: `ct` has two incoming flows (ka, kb). */
  const mergeChildren = (p = '') => ({
    nodes: [n(`${p}cs`, 'startEvent'), n(`${p}cx`, 'exclusiveGateway'), n(`${p}ca`), n(`${p}cb`), n(`${p}ct`), n(`${p}ce`, 'endEvent')],
    edges: [e(`${p}k1`, `${p}cs`, `${p}cx`), e(`${p}k2`, `${p}cx`, `${p}ca`), e(`${p}k3`, `${p}cx`, `${p}cb`),
      e(`${p}ka`, `${p}ca`, `${p}ct`), e(`${p}kb`, `${p}cb`, `${p}ct`), e(`${p}k4`, `${p}ct`, `${p}ce`)],
  });
  /** s → sub → end, the subprocess holding `children`. */
  const around = (sub) => ({
    id: 'p', name: 'P',
    nodes: [n('s', 'startEvent'), sub, n('end', 'endEvent')],
    edges: [e('f1', 's', 'sub'), e('f2', 'sub', 'end')],
  });

  test.each([['expanded', { isExpanded: true }], ['collapsed', {}]])(
    'a child of an %s subprocess with two incoming flows gets a join gateway among the children', (_label, extra) => {
      const input = around(n('sub', 'subProcess', { ...extra, ...mergeChildren() }));
      const { lc, derived } = applyDerivations(input, ON);
      expect(derived).toEqual([
        { kind: 'joinGateway', id: 'gw_join_ct', target: 'ct', edge: 'flow_gw_join_ct_ct', process: null },
      ]);
      const sub = lc.nodes.find(x => x.id === 'sub');
      expect(sub.nodes.map(x => x.id)).toEqual(['cs', 'cx', 'ca', 'cb', 'gw_join_ct', 'ct', 'ce']);
      expect(sub.nodes.find(x => x.id === 'gw_join_ct'))
        .toEqual({ id: 'gw_join_ct', type: 'exclusiveGateway', has_join: true, _derived: 'joinGateway' });
      expect(incoming(sub, 'ct')).toEqual([{ ...e('flow_gw_join_ct_ct', 'gw_join_ct', 'ct'), _derived: 'joinGatewayFlow' }]);
      expect(incoming(sub, 'gw_join_ct').map(x => x.id)).toEqual(['ka', 'kb']);
      // Nothing of the subprocess lands at the top level.
      expect(lc.nodes.map(x => x.id)).toEqual(['s', 'sub', 'end']);
      expect(lc.edges).toEqual(input.edges);
    });

  test('every nesting level is reached, the outer container first', () => {
    const inner = n('in_sub', 'subProcess', { isExpanded: true, ...mergeChildren('in_') });
    const outer = mergeChildren();
    outer.nodes.splice(2, 1, inner); // `ca` becomes the inner subprocess
    for (const edge of outer.edges) {
      if (edge.source === 'ca') edge.source = 'in_sub';
      if (edge.target === 'ca') edge.target = 'in_sub';
    }
    const { lc, derived } = applyDerivations(around(n('sub', 'subProcess', outer)), ON);
    expect(derived.map(d => [d.id, d.target])).toEqual([['gw_join_ct', 'ct'], ['gw_join_in_ct', 'in_ct']]);
    const sub = lc.nodes.find(x => x.id === 'sub');
    expect(sub.nodes.map(x => x.id)).toContain('gw_join_ct');
    expect(sub.nodes.find(x => x.id === 'in_sub').nodes.map(x => x.id)).toContain('gw_join_in_ct');
    expect(sub.nodes.map(x => x.id)).not.toContain('gw_join_in_ct');
  });

  test('the top level and a subprocess in one model: both get their join, ids never collide', () => {
    const input = mergeModel();
    // The id the child's gateway would get is already a top-level node's.
    const children = mergeChildren();
    input.nodes.splice(5, 0, n('sub', 'subProcess', children), n('gw_join_ct'));
    const { lc, derived } = applyDerivations(input, ON);
    expect(derived.map(d => [d.id, d.target, d.edge])).toEqual([
      ['gw_join_t', 't', 'flow_gw_join_t_t'],
      ['gw_join_ct_2', 'ct', 'flow_gw_join_ct_2_ct'],
    ]);
    expect(lc.nodes.find(x => x.id === 'sub').nodes.map(x => x.id)).toContain('gw_join_ct_2');
  });

  test('in a collaboration the entry names the pool that holds the subprocess', () => {
    const input = { pools: [
      { id: 'P1', name: 'A', nodes: [n('a1', 'startEvent'), n('a2', 'endEvent')], edges: [e('g1', 'a1', 'a2')] },
      { ...around(n('sub', 'subProcess', mergeChildren())), id: 'P2', name: 'B' },
    ] };
    const { derived } = applyDerivations(input, ON);
    expect(derived).toEqual([
      { kind: 'joinGateway', id: 'gw_join_ct', target: 'ct', edge: 'flow_gw_join_ct_ct', process: 'P2' },
    ]);
  });

  test('a child event that follows an event-based gateway gets no join', () => {
    // cs → ebg → c1 | c2; c2 → r → c1 and r → ct, cs2 → ct: as at the top level, only `ct` gets one.
    const sub = n('sub', 'subProcess', {
      nodes: [n('cs', 'startEvent'), n('ebg', 'eventBasedGateway'), n('c1', 'intermediateCatchEvent'),
        n('c2', 'intermediateCatchEvent'), n('r'), n('cs2', 'startEvent'), n('ct'), n('ce', 'endEvent'), n('ce2', 'endEvent')],
      edges: [e('k1', 'cs', 'ebg'), e('k2', 'ebg', 'c1'), e('k3', 'ebg', 'c2'), e('k4', 'c2', 'r'),
        e('k5', 'r', 'c1'), e('k6', 'c1', 'ce'), e('k7', 'r', 'ct'), e('k8', 'cs2', 'ct'), e('k9', 'ct', 'ce2')],
    });
    const { lc, derived } = applyDerivations(around(sub), ON);
    expect(derived.map(d => d.target)).toEqual(['ct']);
    expect(incoming(lc.nodes.find(x => x.id === 'sub'), 'c1').map(x => x.id)).toEqual(['k2', 'k5']);
  });

  test('a child gateway with two incoming flows is left alone', () => {
    const children = mergeChildren();
    children.nodes.find(x => x.id === 'ct').type = 'exclusiveGateway';
    const input = around(n('sub', 'subProcess', children));
    const { lc, derived } = applyDerivations(input, ON);
    expect(derived).toEqual([]);
    expect(lc).toEqual(input);
  });

  test('a subprocess that itself has two incoming flows gets its join outside, its children theirs inside', () => {
    const input = mergeModel();
    input.nodes[4] = n('t', 'subProcess', mergeChildren());
    const { lc, derived } = applyDerivations(input, ON);
    expect(derived.map(d => d.target)).toEqual(['t', 'ct']);
    expect(lc.nodes.map(x => x.id)).toContain('gw_join_t');
    expect(lc.nodes.find(x => x.id === 't').nodes.map(x => x.id)).toContain('gw_join_ct');
  });

  test('the gateway of a child takes no lane: lanes hold the subprocess, not its children', () => {
    const input = around(n('sub', 'subProcess', mergeChildren()));
    input.lanes = [{ id: 'L1', name: 'R1', nodeIds: ['s', 'sub', 'end'] }];
    const { lc } = applyDerivations(input, ON);
    expect(lc.lanes).toEqual(input.lanes);
    expect(lc.nodes.find(x => x.id === 'sub').nodes.find(x => x.id === 'gw_join_ct')).not.toHaveProperty('lane');
  });

  test('the argument is not changed, at any level', () => {
    const input = around(n('sub', 'subProcess', mergeChildren()));
    const snapshot = JSON.stringify(input);
    const { lc } = applyDerivations(input, ON);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(lc.nodes[1]).not.toBe(input.nodes[1]);
    expect(lc.nodes[1].nodes).not.toBe(input.nodes[1].nodes);
  });

  test.each([[{ joinGateways: false }], [{}], [undefined]])('derivations %p derive nothing in a subprocess', (derivations) => {
    const input = around(n('sub', 'subProcess', mergeChildren()));
    const { lc, derived } = applyDerivations(input, derivations);
    expect(derived).toEqual([]);
    expect(JSON.stringify(lc)).toBe(JSON.stringify(input));
  });

  test('applying it to its own output derives nothing', () => {
    const once = applyDerivations(around(n('sub', 'subProcess', mergeChildren())), ON).lc;
    const twice = applyDerivations(once, ON);
    expect(twice.derived).toEqual([]);
    expect(twice.lc).toEqual(once);
  });

  test('removeDerivedElements undoes it', () => {
    const inner = n('in_sub', 'subProcess', { isExpanded: true, ...mergeChildren('in_') });
    const outer = mergeChildren();
    outer.nodes.push(inner);
    const input = around(n('sub', 'subProcess', outer));
    const { lc, derived } = applyDerivations(input, ON);
    expect(derived.length).toBe(2);
    expect(removeDerivedElements(lc)).toEqual(input);
  });
});
