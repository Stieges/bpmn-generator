/**
 * The derivation `mixedGateways`: a gateway that gathers several flows and splits into several
 * gets a marked join of the fitting type in front of it, reported as H01 and removed again by both
 * importers. The join-gateway derivation is covered by derivations.test.js.
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { applyDerivations, removeDerivedElements, DERIVED_MIXED_JOIN, DERIVED_JOIN_FLOW } from './derivations.js';
import { runPipeline } from './pipeline.js';
import { bpmnToLogicCore, bpmnToLogicCoreLegacy } from './import.js';

const fx = (p) => JSON.parse(readFileSync(new URL(`../../tests/fixtures/${p}`, import.meta.url), 'utf8'));
const proc = (lc) => lc.pools?.[0] ?? lc;
const ins = (p, id) => p.edges.filter((e) => e.target === id).length;
const outs = (p, id) => p.edges.filter((e) => e.source === id).length;
const clone = (v) => JSON.parse(JSON.stringify(v));
const MIXED = { mixedGateways: true };

/** a and b enter the gateway g, c and d leave it. */
const small = (type) => ({ id: 'p',
  nodes: [{ id: 'a', type: 'task' }, { id: 'b', type: 'task' }, { id: 'g', type },
    { id: 'c', type: 'task' }, { id: 'd', type: 'task' }],
  edges: [{ id: 'e1', source: 'a', target: 'g' }, { id: 'e2', source: 'b', target: 'g' },
    { id: 'e3', source: 'g', target: 'c' }, { id: 'e4', source: 'g', target: 'd' }] });

describe('mixedGateways', () => {
  test('splits both mixed XOR of the Bibliothek fixture into an XOR join and the split', () => {
    const input = fx('bibliothek-ausleihe-gemischt.json');
    const { lc, derived } = applyDerivations(input, MIXED);
    expect(derived.map((d) => [d.kind, d.id, d.target])).toEqual([
      ['mixedGatewayJoin', 'gw_mixed_gM', 'gM'], ['mixedGatewayJoin', 'gw_mixed_g2', 'g2']]);
    const p = proc(lc);
    for (const g of ['gM', 'g2']) { expect(ins(p, g)).toBe(1); expect(outs(p, g)).toBe(2); }
    for (const j of ['gw_mixed_gM', 'gw_mixed_g2']) {
      const n = p.nodes.find((x) => x.id === j);
      expect([n.type, n.has_join, n.lane, n._derived, ins(p, j), outs(p, j)])
        .toEqual(['exclusiveGateway', true, 'L_theke', DERIVED_MIXED_JOIN, 2, 1]);
    }
    expect(p.edges.find((e) => e.source === 'gw_mixed_gM'))
      .toEqual({ id: 'flow_gw_mixed_gM_gM', source: 'gw_mixed_gM', target: 'gM', _derived: DERIVED_JOIN_FLOW });
    expect(input).toEqual(fx('bibliothek-ausleihe-gemischt.json')); // the caller's model is untouched
  });

  test.each([
    ['exclusiveGateway', 'exclusiveGateway'], ['parallelGateway', 'parallelGateway'],
    ['inclusiveGateway', 'inclusiveGateway'], ['eventBasedGateway', 'exclusiveGateway'],
  ])('a mixed %s gets a %s join, and removal undoes it', (type, joinType) => {
    const { lc } = applyDerivations(small(type), MIXED);
    expect(lc.nodes.find((n) => n.id === 'gw_mixed_g').type).toBe(joinType);
    expect(removeDerivedElements(lc)).toEqual(small(type));
  });

  test('left alone: a mixed complexGateway, a pure join, a pure split, a mixed task', () => {
    expect(applyDerivations(small('complexGateway'), MIXED).derived).toEqual([]);
    expect(applyDerivations(small('task'), MIXED).derived).toEqual([]);
    for (const dropped of ['e2', 'e4']) {
      const m = small('exclusiveGateway');
      m.edges = m.edges.filter((e) => e.id !== dropped);
      expect(applyDerivations(m, MIXED).derived).toEqual([]);
    }
  });

  test('nothing happens unless the key is exactly true', () => {
    for (const d of [undefined, {}, { mixedGateways: false }, { joinGateways: true }]) {
      expect(applyDerivations(small('exclusiveGateway'), d).derived).toEqual([]);
    }
  });

  test('the happy path, a lane held in nodeIds, a taken id and a subprocess are handled as for joinGateways', () => {
    const happy = small('exclusiveGateway');
    happy.edges[1].isHappyPath = true;
    happy.lanes = [{ id: 'L', name: 'Theke', nodeIds: ['a', 'b', 'g', 'c', 'd'] }];
    const a = applyDerivations(happy, MIXED).lc;
    expect(a.edges.at(-1).isHappyPath).toBe(true);
    expect(a.lanes[0].nodeIds).toContain('gw_mixed_g');
    expect(removeDerivedElements(a)).toEqual(happy);

    const taken = small('exclusiveGateway');
    taken.nodes[0].id = 'gw_mixed_g';
    taken.edges[0].source = 'gw_mixed_g';
    expect(applyDerivations(taken, MIXED).derived[0].id).toBe('gw_mixed_g_2');

    const { nodes, edges } = small('parallelGateway');
    const nested = { id: 'p', nodes: [{ id: 'sub', type: 'subProcess', isExpanded: true, nodes, edges }], edges: [] };
    const n = applyDerivations(nested, MIXED).lc;
    expect(n.nodes[0].nodes.map((x) => x.id)).toEqual(['a', 'b', 'gw_mixed_g', 'g', 'c', 'd']);
    expect(removeDerivedElements(n)).toEqual(nested);
  });

  test('removal restores the model', () => {
    const input = fx('bibliothek-ausleihe-gemischt.json');
    expect(removeDerivedElements(applyDerivations(input, MIXED).lc)).toEqual(input);
  });

  // Every case is an edit, or XML the derivation cannot have produced: the join stays, unmarked.
  test.each([
    ['another type', (p, j) => { j.type = 'parallelGateway'; }],
    ['a name', (p, j) => { j.name = 'Sammeln'; }],
    ['documentation', (p, j) => { j.documentation = 'x'; }],
    ['a label on the onward flow', (p, j, on) => { on.label = 'x'; }],
    ['one flow in', (p, j) => { p.edges.splice(p.edges.findIndex((e) => e.target === j.id), 1); }],
    ['a second flow out', (p, j) => { p.edges.push({ id: 'x', source: j.id, target: 'd' }); }],
    ['a second flow into the split', (p) => { p.edges.push({ id: 'x', source: 'c', target: 'g' }); }],
    ['one flow out of the split', (p) => { p.edges.splice(p.edges.findIndex((e) => e.id === 'e4'), 1); }],
    ['a task behind the join', (p) => { p.nodes.find((n) => n.id === 'g').type = 'task'; }],
    ['a split of another type behind the join', (p) => { p.nodes.find((n) => n.id === 'g').type = 'parallelGateway'; }],
    ['a complex gateway behind the join', (p) => { p.nodes.find((n) => n.id === 'g').type = 'complexGateway'; }],
    ['the marker of the other derivation', (p, j) => { j._derived = 'joinGateway'; }],
    ['an association to the join', (p, j) => { p.associations = [{ id: 'as', source: 'a', target: j.id }]; }],
  ])('kept: %s', (_name, edit) => {
    const { lc } = applyDerivations(small('exclusiveGateway'), MIXED);
    edit(lc, lc.nodes.find((n) => n.id === 'gw_mixed_g'), lc.edges.find((e) => e.source === 'gw_mixed_g'));
    const back = removeDerivedElements(lc);
    expect(back.nodes.some((n) => n.id === 'gw_mixed_g')).toBe(true);
    expect(JSON.stringify(back)).not.toContain('_derived');
  });

  test('both derivations together: joins in front of tasks and mixed splits', () => {
    const input = fx('bibliothek-ausleihe-gemischt.json');
    const { lc, derived } = applyDerivations(input, { joinGateways: true, mixedGateways: true });
    expect(derived.map((d) => d.kind).sort()).toEqual(['joinGateway', 'mixedGatewayJoin', 'mixedGatewayJoin']);
    expect(removeDerivedElements(lc)).toEqual(input);
  });
});

describe('mixedGateways through the pipeline', () => {
  test('a mixed event-based gateway gets an XOR join and stays event-based behind it', async () => {
    const model = fx('sichten/bibliothek-ereignis-gemischt.json');
    const { lc: out } = applyDerivations(model, MIXED);
    expect(out.nodes.find((n) => n.id === 'gw_mixed_gE').type).toBe('exclusiveGateway');
    expect(out.nodes.find((n) => n.id === 'gE').type).toBe('eventBasedGateway');
    expect(out.edges.filter((e) => e.target === 'gE').map((e) => e.source)).toEqual(['gw_mixed_gE']);

    const { bpmnXml } = await runPipeline(model, { view: { view: 'mixed', version: '1.0', derivations: MIXED } });
    expect(bpmnXml).toContain('<bpmn:exclusiveGateway id="gw_mixed_gE"');
    for (const read of [bpmnToLogicCore, bpmnToLogicCoreLegacy]) {
      const p = proc(await read(bpmnXml));
      expect(p.nodes.map((n) => n.id)).not.toContain('gw_mixed_gE');
      expect(p.edges.filter((e) => e.target === 'gE').map((e) => e.id).sort()).toEqual(['f2', 'f7']);
    }
  });

  // Every mixed type through the XML and back, with both importers (a parallel and an inclusive join
  // are types the join-gateway derivation never writes).
  test.each(['exclusiveGateway', 'inclusiveGateway', 'parallelGateway'])('%s: both importers fold the join back', async (type) => {
    const model = { id: 'p', name: 'Ausleihe', nodes: [
      { id: 's', type: 'startEvent', name: 'Eingegangen' }, { id: 'x', type: type === 'exclusiveGateway' ? type : 'parallelGateway', name: 'x' },
      ...small(type).nodes.map((n) => ({ ...n, name: n.id })),
      { id: 'y', type: type === 'parallelGateway' ? type : 'inclusiveGateway', has_join: true }, { id: 'e', type: 'endEvent', name: 'Fertig' }],
    edges: [{ id: 'q1', source: 's', target: 'x' }, { id: 'q2', source: 'x', target: 'a' }, { id: 'q3', source: 'x', target: 'b' },
      ...small(type).edges,
      { id: 'q4', source: 'c', target: 'y' }, { id: 'q5', source: 'd', target: 'y' }, { id: 'q6', source: 'y', target: 'e' }] };
    const { bpmnXml } = await runPipeline(clone(model), { view: { view: 'mixed', version: '1.0', derivations: MIXED } });
    expect(bpmnXml).toContain(`<bpmn:${type} id="gw_mixed_g"`);
    for (const read of [bpmnToLogicCore, bpmnToLogicCoreLegacy]) {
      const p = proc(await read(bpmnXml));
      expect(p.nodes.map((n) => n.id)).not.toContain('gw_mixed_g');
      expect(p.edges.filter((e) => e.target === 'g').map((e) => e.id).sort()).toEqual(['e1', 'e2']);
    }
  });

  const view = { view: 'mixed', version: '1.0', derivations: MIXED };
  const run = () => runPipeline(fx('bibliothek-ausleihe-gemischt.json'), { view });

  test('one H01 per mixed join, and the marker in the XML', async () => {
    const r = await run();
    const h = r.validation.hints.filter((x) => x.code === 'H01');
    expect(h.map((x) => x.message)).toEqual([
      'Join gateway "gw_mixed_gM" split off the mixed gateway "gM", which more than one flow enters and leaves.',
      'Join gateway "gw_mixed_g2" split off the mixed gateway "g2", which more than one flow enters and leaves.']);
    expect(h[0].elements).toEqual(['gw_mixed_gM', 'gM', 'flow_gw_mixed_gM_gM']);
    expect((r.bpmnXml.match(/<bg:derived>mixedGatewayJoin<\/bg:derived>/g) ?? []).length).toBe(2);
    expect((r.bpmnXml.match(/<bg:derived>joinGatewayFlow<\/bg:derived>/g) ?? []).length).toBe(2);
  });

  test.each([['bpmnToLogicCore', bpmnToLogicCore], ['bpmnToLogicCoreLegacy', bpmnToLogicCoreLegacy]])(
    '%s: the import is that of the plain output; a renamed join stays', async (_name, read) => {
      const { bpmnXml } = await run();
      const plain = await runPipeline(fx('bibliothek-ausleihe-gemischt.json'));
      const sorted = (m) => { const c = clone(m); for (const k of ['nodes', 'edges']) proc(c)[k].sort((a, b) => (a.id < b.id ? -1 : 1)); return c; };
      expect(sorted(await read(bpmnXml))).toEqual(sorted(await read(plain.bpmnXml)));

      const renamed = bpmnXml.replace(/(<bpmn:exclusiveGateway id="gw_mixed_g2")( name="[^"]*")?/, '$1 name="Sammeln"');
      expect(renamed).not.toBe(bpmnXml);
      const kept = proc(await read(renamed)).nodes.map((n) => n.id);
      expect(kept).toContain('gw_mixed_g2');
      expect(kept).not.toContain('gw_mixed_gM');
    });
});
