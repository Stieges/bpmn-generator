/**
 * The XML of a subprocess's children is written as at the top level of a process.
 *
 * Two gaps, both XML only (idea from #155):
 *   - a child flow node carries its `<bpmn:incoming>` / `<bpmn:outgoing>` references, as every
 *     top-level flow node does;
 *   - a message, error, signal or escalation event inside a subprocess gets its derived top-level
 *     definition and a reference to it, as a top-level event does. The derivation used to walk the
 *     top level only, so an event whose marker occurred nowhere else got a bare event definition.
 *     Nested events are derived after every top-level one, so the ids of existing definitions do
 *     not change.
 */
import { describe, test, expect } from '@jest/globals';
import { runPipeline } from './pipeline.js';
import { bpmnToLogicCore, bpmnToLogicCoreLegacy } from './import.js';

// Neutral domain: a library loan. The expanded subprocess holds a message catch and an escalation
// end event; neither marker occurs at the top level.
const model = () => ({
  pools: [{
    id: 'p_library', name: 'Library',
    lanes: [{ id: 'l_desk', name: 'Loan desk' }],
    nodes: [
      { id: 'ev_start', type: 'startEvent', name: 'Book requested', lane: 'l_desk' },
      {
        id: 'sp_loan', type: 'subProcess', name: 'Handle loan', lane: 'l_desk', isExpanded: true,
        nodes: [
          { id: 'sp_start', type: 'startEvent', name: 'Loan started' },
          { id: 'sp_lend', type: 'task', name: 'Lend book' },
          { id: 'sp_wait', type: 'intermediateCatchEvent', marker: 'message', name: 'Reminder answered' },
          { id: 'sp_check', type: 'exclusiveGateway', name: 'Book returned?' },
          { id: 'sp_end', type: 'endEvent', name: 'Loan closed' },
          { id: 'sp_overdue', type: 'endEvent', marker: 'escalation', name: 'Loan overdue' },
        ],
        edges: [
          { id: 'sf1', source: 'sp_start', target: 'sp_lend' },
          { id: 'sf2', source: 'sp_lend', target: 'sp_wait' },
          { id: 'sf3', source: 'sp_wait', target: 'sp_check' },
          { id: 'sf4', source: 'sp_check', target: 'sp_end', label: 'yes' },
          { id: 'sf5', source: 'sp_check', target: 'sp_overdue', label: 'no' },
        ],
      },
      { id: 'ev_end', type: 'endEvent', name: 'Book back on shelf', lane: 'l_desk' },
    ],
    edges: [
      { id: 'f1', source: 'ev_start', target: 'sp_loan' },
      { id: 'f2', source: 'sp_loan', target: 'ev_end' },
    ],
  }],
});

/** The opening-to-closing XML of the element with `id` (a self-closing one has no body). */
const elementXml = (xml, id) => {
  const open = xml.match(new RegExp(`<bpmn:(\\w+) id="${id}"[^>]*?(/?)>`));
  if (!open) return null;
  if (open[2] === '/') return open[0];
  const start = open.index;
  const end = xml.indexOf(`</bpmn:${open[1]}>`, start);
  return xml.slice(start, end);
};
const refs = (xml, id, kind) => [...(elementXml(xml, id) ?? '').matchAll(new RegExp(`<bpmn:${kind}>([^<]+)</bpmn:${kind}>`, 'g'))].map((m) => m[1]);

describe('children of a subprocess carry their incoming and outgoing references', () => {
  test.each([
    ['sp_start', [], ['sf1']],
    ['sp_lend', ['sf1'], ['sf2']],
    ['sp_wait', ['sf2'], ['sf3']],
    ['sp_check', ['sf3'], ['sf4', 'sf5']],
    ['sp_end', ['sf4'], []],
    ['sp_overdue', ['sf5'], []],
  ])('%s', async (id, incoming, outgoing) => {
    const { bpmnXml } = await runPipeline(model());
    expect(refs(bpmnXml, id, 'incoming')).toEqual(incoming);
    expect(refs(bpmnXml, id, 'outgoing')).toEqual(outgoing);
  });

  test('the subprocess itself keeps its own top-level references', async () => {
    const { bpmnXml } = await runPipeline(model());
    const head = bpmnXml.match(/<bpmn:subProcess id="sp_loan"[\s\S]*?<bpmn:startEvent/)[0];
    expect([...head.matchAll(/<bpmn:incoming>([^<]+)</g)].map((m) => m[1])).toEqual(['f1']);
    expect([...head.matchAll(/<bpmn:outgoing>([^<]+)</g)].map((m) => m[1])).toEqual(['f2']);
  });
});

describe('events inside a subprocess get their derived definitions', () => {
  test('a message and an escalation defined only inside the subprocess are derived and referenced', async () => {
    const { bpmnXml, validation } = await runPipeline(model());
    expect(bpmnXml).toMatch(/<bpmn:message id="Message_1" name="Message" \/>/);
    expect(bpmnXml).toMatch(/<bpmn:escalation id="Escalation_2" name="Escalation" \/>/);
    expect(elementXml(bpmnXml, 'sp_wait')).toMatch(/<bpmn:messageEventDefinition [^>]*messageRef="Message_1"/);
    expect(elementXml(bpmnXml, 'sp_overdue')).toMatch(/<bpmn:escalationEventDefinition [^>]*escalationRef="Escalation_2"/);
    expect(validation.xmlWarnings ?? []).toEqual([]);
  });

  test('a top-level definition keeps its id; the nested one comes after it', async () => {
    const m = model();
    m.pools[0].nodes[0] = { ...m.pools[0].nodes[0], marker: 'signal' };
    const { bpmnXml } = await runPipeline(m);
    expect(bpmnXml).toMatch(/<bpmn:signal id="Signal_1" name="Signal" \/>/);
    expect(bpmnXml).toMatch(/<bpmn:message id="Message_2" name="Message" \/>/);
    expect(bpmnXml).toMatch(/<bpmn:escalation id="Escalation_3" name="Escalation" \/>/);
  });

  test('a marker also used at the top level is derived once and shared', async () => {
    const m = model();
    m.pools[0].nodes[2] = { ...m.pools[0].nodes[2], marker: 'message' };
    const { bpmnXml } = await runPipeline(m);
    expect(bpmnXml.match(/<bpmn:message id=/g)).toHaveLength(1);
    expect(elementXml(bpmnXml, 'sp_wait')).toMatch(/messageRef="Message_1"/);
    expect(elementXml(bpmnXml, 'ev_end')).toMatch(/messageRef="Message_1"/);
  });
});

describe('both importers read the children back unchanged', () => {
  test.each([
    ['bpmnToLogicCore', bpmnToLogicCore],
    ['bpmnToLogicCoreLegacy', async (xml) => bpmnToLogicCoreLegacy(xml)],
  ])('%s', async (_name, read) => {
    const { bpmnXml } = await runPipeline(model());
    const back = await read(bpmnXml);
    const sub = (back.pools?.[0] ?? back).nodes.find((n) => n.id === 'sp_loan');
    expect(sub.nodes.map((n) => [n.id, n.type, n.marker])).toEqual(
      model().pools[0].nodes[1].nodes.map((n) => [n.id, n.type, n.marker]));
    expect(sub.edges.map((e) => [e.id, e.source, e.target])).toEqual(
      model().pools[0].nodes[1].edges.map((e) => [e.id, e.source, e.target]));
  });
});
