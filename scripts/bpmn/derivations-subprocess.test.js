/**
 * The `explicit-joins` view inside subprocesses, through the whole pipeline: a child that several
 * flows enter gets its join gateway among the children of its subprocess — expanded, collapsed or
 * nested — marked in the XML, reported as H01 and removed again by both importers.
 */
import { describe, test, expect } from '@jest/globals';
import { runPipeline } from './pipeline.js';
import { bpmnToLogicCore, bpmnToLogicCoreLegacy } from './import.js';
import { moddleParse } from './moddle-import.js';
import { loadNamedView } from '../shared/view.js';

const JOINS = loadNamedView('explicit-joins');
const READERS = [['bpmnToLogicCore', bpmnToLogicCore], ['bpmnToLogicCoreLegacy', async (xml) => bpmnToLogicCoreLegacy(xml)]];

const n = (id, type, name, extra = {}) => ({ id, type, name, ...extra });
const e = (id, source, target, extra = {}) => ({ id, source, target, ...extra });

/**
 * Lending a library item. `lend` (expanded) merges two flows in `l_issue` and holds `record`
 * (expanded, nested), which merges two in `r_store`; `back` (collapsed) merges two in `b_close`.
 * The top level has no merge.
 */
const lending = () => ({
  id: 'Process_Lending', name: 'Lend library item',
  nodes: [
    n('s', 'startEvent', 'Loan requested'),
    n('lend', 'subProcess', 'Lend item', {
      isExpanded: true,
      nodes: [
        n('l_start', 'startEvent', 'Lending started'),
        n('l_gw', 'exclusiveGateway', 'Member known?'),
        n('l_register', 'userTask', 'Register member'),
        n('l_lookup', 'serviceTask', 'Look up member'),
        n('l_issue', 'userTask', 'Issue item'),
        n('record', 'subProcess', 'Record loan', {
          isExpanded: true,
          nodes: [
            n('r_start', 'startEvent', 'Recording started'),
            n('r_gw', 'exclusiveGateway', 'Item reserved?'),
            n('r_clear', 'serviceTask', 'Clear reservation'),
            n('r_note', 'userTask', 'Add shelf note'),
            n('r_store', 'serviceTask', 'Store loan'),
            n('r_end', 'endEvent', 'Loan recorded'),
          ],
          edges: [
            e('r1', 'r_start', 'r_gw'), e('r2', 'r_gw', 'r_clear', { label: 'yes' }), e('r3', 'r_gw', 'r_note', { label: 'no' }),
            e('r4', 'r_clear', 'r_store'), e('r5', 'r_note', 'r_store'), e('r6', 'r_store', 'r_end'),
          ],
        }),
        n('l_end', 'endEvent', 'Item issued'),
      ],
      edges: [
        e('l1', 'l_start', 'l_gw'), e('l2', 'l_gw', 'l_register', { label: 'no' }), e('l3', 'l_gw', 'l_lookup', { label: 'yes' }),
        e('l4', 'l_register', 'l_issue'), e('l5', 'l_lookup', 'l_issue'), e('l6', 'l_issue', 'record'), e('l7', 'record', 'l_end'),
      ],
    }),
    n('back', 'subProcess', 'Take item back', {
      nodes: [
        n('b_start', 'startEvent', 'Item returned'),
        n('b_gw', 'exclusiveGateway', 'Item damaged?'),
        n('b_repair', 'userTask', 'Repair item'),
        n('b_shelve', 'userTask', 'Shelve item'),
        n('b_close', 'serviceTask', 'Close loan'),
        n('b_end', 'endEvent', 'Loan closed'),
      ],
      edges: [
        e('b1', 'b_start', 'b_gw'), e('b2', 'b_gw', 'b_repair', { label: 'yes' }), e('b3', 'b_gw', 'b_shelve', { label: 'no' }),
        e('b4', 'b_repair', 'b_close'), e('b5', 'b_shelve', 'b_close'), e('b6', 'b_close', 'b_end'),
      ],
    }),
    n('end', 'endEvent', 'Loan finished'),
  ],
  edges: [e('f1', 's', 'lend'), e('f2', 'lend', 'back'), e('f3', 'back', 'end')],
});

const EXPECTED = [
  // [gateway, target, onward flow, the subprocess that holds them]
  ['gw_join_l_issue', 'l_issue', 'flow_gw_join_l_issue_l_issue', 'lend'],
  ['gw_join_r_store', 'r_store', 'flow_gw_join_r_store_r_store', 'record'],
  ['gw_join_b_close', 'b_close', 'flow_gw_join_b_close_b_close', 'back'],
];

/** Sort every `nodes` and `edges` list by id, at any depth; everything else keeps its order. */
function normalise(value) {
  if (Array.isArray(value)) return value.map(normalise);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const x = normalise(v);
      out[k] = (k === 'nodes' || k === 'edges') && Array.isArray(x) && x.every((y) => y && y.id !== undefined)
        ? [...x].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        : x;
    }
    return out;
  }
  return value;
}

/** Every flow element of the moddle tree by id, with the id of the element that contains it. */
function flowElements(rootElement) {
  const found = new Map();
  (function walk(container) {
    for (const el of container.flowElements || []) {
      found.set(el.id, { el, parent: container.id });
      walk(el);
    }
  })(rootElement.rootElements.find((r) => r.$type === 'bpmn:Process'));
  return found;
}

/** `from` replaced by `to`; throws unless it occurs exactly once, so an edit cannot miss silently. */
function edit(xml, from, to) {
  if (xml.split(from).length !== 2) throw new Error(`expected exactly one "${from}" in the XML`);
  return xml.replace(from, to);
}

/** A text annotation and its association to `targetId`, added as the last children of the subprocess `record`. */
function annotate(xml, targetId) {
  const open = xml.indexOf('<bpmn:subProcess id="record"');
  const close = xml.indexOf('</bpmn:subProcess>', open);
  if (open < 0 || close < 0) throw new Error('subprocess "record" not found in the XML');
  return `${xml.slice(0, close)}<bpmn:textAnnotation id="note_1"><bpmn:text>Kept on purpose</bpmn:text></bpmn:textAnnotation>`
    + `<bpmn:association id="assoc_1" sourceRef="note_1" targetRef="${targetId}" />${xml.slice(close)}`;
}

/** The subprocess `id` of an imported model, at any depth. */
function findContainer(lc, id) {
  let found;
  (function walk(c) {
    for (const node of c.nodes || []) {
      if (node.id === id) found = node;
      walk(node);
    }
  })(lc.pools ? lc.pools[0] : lc);
  return found;
}

const plain = await runPipeline(lending());
const joined = await runPipeline(lending(), { view: JOINS });

describe('explicit-joins inside subprocesses', () => {
  test('the model generates with and without the view', () => {
    expect(plain.validation.errors).toEqual([]);
    expect(joined.validation.errors).toEqual([]);
    expect(typeof plain.bpmnXml).toBe('string');
    expect(typeof joined.bpmnXml).toBe('string');
  });

  test('one H01 per merged child, in document order, the outer subprocess before the nested one', () => {
    const h01 = joined.validation.hints.filter((h) => h.code === 'H01');
    expect(h01.map((h) => h.elements)).toEqual([
      ['gw_join_l_issue', 'l_issue', 'flow_gw_join_l_issue_l_issue'],
      ['gw_join_r_store', 'r_store', 'flow_gw_join_r_store_r_store'],
      ['gw_join_b_close', 'b_close', 'flow_gw_join_b_close_b_close'],
    ]);
    expect(plain.validation.hints.filter((h) => h.code === 'H01')).toEqual([]);
  });

  test('each gateway and its onward flow sit in the subprocess of their target, marked, and the target has one incoming flow', async () => {
    const { rootElement } = await moddleParse(joined.bpmnXml);
    const els = flowElements(rootElement);
    for (const [gw, target, flow, sub] of EXPECTED) {
      expect([gw, els.get(gw)?.parent, els.get(gw)?.el.$type]).toEqual([gw, sub, 'bpmn:ExclusiveGateway']);
      expect(els.get(gw).el.gatewayDirection).toBe('Converging');
      expect([flow, els.get(flow)?.parent]).toEqual([flow, sub]);
      expect(els.get(flow).el.sourceRef.id).toBe(gw);
      expect(els.get(flow).el.targetRef.id).toBe(target);
      expect(els.get(target).el.incoming.map((f) => f.id)).toEqual([flow]);
      expect(els.get(gw).el.incoming.length).toBe(2);
    }
    expect((joined.bpmnXml.match(/<bg:derived>joinGateway<\/bg:derived>/g) ?? []).length).toBe(3);
    expect((joined.bpmnXml.match(/<bg:derived>joinGatewayFlow<\/bg:derived>/g) ?? []).length).toBe(3);
  });

  test('without the view nothing is derived: no marker, no gateway, the same XML as with no option at all', async () => {
    expect(plain.bpmnXml).not.toContain('bg:derived');
    expect(plain.bpmnXml).not.toContain('gw_join_');
    expect((await runPipeline(lending(), { view: loadNamedView('default') })).bpmnXml).toBe(plain.bpmnXml);
    expect((await runPipeline(lending(), { view: { view: 'none', version: '1.0', derivations: { joinGateways: false } } })).bpmnXml)
      .toBe(plain.bpmnXml);
  });

  test('the caller\'s model is not changed', async () => {
    const model = lending();
    const snapshot = JSON.stringify(model);
    await runPipeline(model, { view: JOINS });
    expect(JSON.stringify(model)).toBe(snapshot);
  });

  test('the view adds no diagram error', () => {
    const errorCodes = (r) => r.diagnostics.issues.filter((i) => i.severity === 'ERROR').map((i) => i.code).sort();
    const before = errorCodes(plain);
    for (const code of errorCodes(joined)) expect(before).toContain(code);
  });

  test('generating twice gives identical XML', async () => {
    expect((await runPipeline(lending(), { view: JOINS })).bpmnXml).toBe(joined.bpmnXml);
  });

  describe.each(READERS)('round trip through %s', (_name, read) => {
    test('importing the view output gives the model the default output imports as', async () => {
      const viaJoins = await read(joined.bpmnXml);
      const viaDefault = await read(plain.bpmnXml);
      expect(JSON.stringify(viaJoins)).not.toContain('gw_join_');
      expect(JSON.stringify(viaJoins)).not.toContain('_derived');
      expect(normalise(viaJoins)).toEqual(normalise(viaDefault));
    });

    test('the merged children are entered by their two authored flows again', async () => {
      const back = await read(joined.bpmnXml);
      const containers = new Map();
      (function walk(c) {
        for (const node of c.nodes || []) { if (Array.isArray(node.nodes)) { containers.set(node.id, node); walk(node); } }
      })(back.pools ? back.pools[0] : back);
      const entering = (sub, id) => containers.get(sub).edges.filter((x) => x.target === id).map((x) => x.id).sort();
      expect(entering('lend', 'l_issue')).toEqual(['l4', 'l5']);
      expect(entering('record', 'r_store')).toEqual(['r4', 'r5']);
      expect(entering('back', 'b_close')).toEqual(['b4', 'b5']);
    });

    // A derived gateway a person changed in a modeler is theirs, inside a subprocess as at the top
    // level: it stays, unmarked, and the flows keep ending at it.
    test.each([
      ['a name', (xml) => edit(xml, 'id="gw_join_r_store" name=""', 'id="gw_join_r_store" name="Merge"')],
      ['a label on its onward flow', (xml) => edit(xml, 'id="flow_gw_join_r_store_r_store"', 'id="flow_gw_join_r_store_r_store" name="next"')],
      ['a text annotation attached to it, in the same subprocess', (xml) => annotate(xml, 'gw_join_r_store')],
      ['a text annotation attached to its onward flow, in the same subprocess', (xml) => annotate(xml, 'flow_gw_join_r_store_r_store')],
    ])('a derived gateway in a nested subprocess with %s stays, the two others go', async (_label, change) => {
      const back = await read(change(joined.bpmnXml));
      const text = JSON.stringify(back);
      expect(text).not.toContain('_derived');
      expect(text).toContain('"gw_join_r_store"');
      expect(text).not.toContain('"gw_join_l_issue"');
      expect(text).not.toContain('"gw_join_b_close"');
      const record = findContainer(back, 'record');
      expect(record.edges.filter((x) => x.target === 'gw_join_r_store').map((x) => x.id).sort()).toEqual(['r4', 'r5']);
      expect(record.edges.filter((x) => x.target === 'r_store').map((x) => x.id)).toEqual(['flow_gw_join_r_store_r_store']);
    });

    test('generating the import under the view derives the same three joins', async () => {
      const again = await runPipeline(await read(joined.bpmnXml), { view: JOINS });
      expect(again.validation.hints.filter((h) => h.code === 'H01').map((h) => h.elements[0]).sort())
        .toEqual(EXPECTED.map(([gw]) => gw).sort());
    });
  });
});
