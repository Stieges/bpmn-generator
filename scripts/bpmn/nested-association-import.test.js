/**
 * Plain associations inside a subprocess, on import and on the way round.
 *
 * An editor (bpmn-js, Camunda Modeler) keeps an association it draws inside a subprocess in that
 * subprocess's own artifacts. Both importers used to read only the associations at process level,
 * so such a line was dropped on import without a word, while its annotation came back. They now
 * read the associations of every subprocess and transaction at any depth, expanded or collapsed,
 * into the model's one `associations` list; the writer puts them back at process level, and from
 * there the round trip is lossless.
 */
import { describe, test, expect } from '@jest/globals';
import { runPipeline } from './pipeline.js';
import { bpmnToLogicCore, bpmnToLogicCoreLegacy } from './import.js';
import { validateLogicCoreSchema } from './schema-gate.js';

const definitions = (body) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="Definitions_1" targetNamespace="http://bpmn.io/schema/bpmn">
${body}
</bpmn:definitions>`;

/** Both readers' results, after checking they agree. */
const readBoth = async (xml) => {
  const moddle = await bpmnToLogicCore(xml);
  const legacy = bpmnToLogicCoreLegacy(xml);
  expect(moddle).toEqual(legacy);
  return moddle;
};

/** `xml` with the association `id` moved from process level into the container `containerId`, as an editor saves it. */
function moveInto(xml, id, containerId) {
  const element = xml.match(new RegExp(`\\s*<bpmn:association id="${id}"[^>]*/>`))?.[0];
  if (!element) throw new Error(`association "${id}" not found in the XML`);
  const without = xml.replace(element, '');
  const open = without.search(new RegExp(`<bpmn:(subProcess|transaction) id="${containerId}"`));
  if (open < 0) throw new Error(`container "${containerId}" not found in the XML`);
  const tag = without.slice(open).match(/^<bpmn:(subProcess|transaction)/)[1];
  // The first closing tag after the opening one: the containers in these models hold no container of their own tag.
  const close = without.indexOf(`</bpmn:${tag}>`, open);
  return `${without.slice(0, close)}${element.trim()}\n    ${without.slice(close)}`;
}

describe('both importers read the associations inside subprocesses', () => {
  const xml = definitions(`  <bpmn:process id="Process_lending" isExecutable="false">
    <bpmn:startEvent id="s" name="Loan requested" />
    <bpmn:subProcess id="check" name="Check loan">
      <bpmn:startEvent id="c_s" />
      <bpmn:task id="c_t" name="Check library card" />
      <bpmn:endEvent id="c_e" />
      <bpmn:subProcess id="inner" name="Check fees">
        <bpmn:task id="i_t" name="Look up open fees" />
        <bpmn:textAnnotation id="i_note"><bpmn:text>Fees above five block the loan</bpmn:text></bpmn:textAnnotation>
        <bpmn:association id="as_inner" sourceRef="i_note" targetRef="i_t" />
      </bpmn:subProcess>
      <bpmn:textAnnotation id="c_note"><bpmn:text>Card must be valid</bpmn:text></bpmn:textAnnotation>
      <bpmn:sequenceFlow id="cf1" sourceRef="c_s" targetRef="c_t" />
      <bpmn:sequenceFlow id="cf2" sourceRef="c_t" targetRef="inner" />
      <bpmn:sequenceFlow id="cf3" sourceRef="inner" targetRef="c_e" />
      <bpmn:association id="as_check" sourceRef="c_t" targetRef="c_note" associationDirection="One" />
    </bpmn:subProcess>
    <bpmn:transaction id="pay" name="Pay fee">
      <bpmn:task id="p_t" name="Collect fee" />
      <bpmn:textAnnotation id="p_note"><bpmn:text>Cash or card</bpmn:text></bpmn:textAnnotation>
      <bpmn:association id="as_pay" sourceRef="p_t" targetRef="p_note" />
    </bpmn:transaction>
    <bpmn:endEvent id="e" name="Book lent" />
    <bpmn:textAnnotation id="note"><bpmn:text>Opening hours only</bpmn:text></bpmn:textAnnotation>
    <bpmn:sequenceFlow id="f1" sourceRef="s" targetRef="check" />
    <bpmn:sequenceFlow id="f2" sourceRef="check" targetRef="pay" />
    <bpmn:sequenceFlow id="f3" sourceRef="pay" targetRef="e" />
    <bpmn:association id="as_top" sourceRef="note" targetRef="s" />
  </bpmn:process>`);

  test('every association is read: the process\'s own first, then each container\'s, a container before the ones it holds', async () => {
    const lc = await readBoth(xml);
    expect(lc.associations).toEqual([
      { id: 'as_top', source: 'note', target: 's', directed: false },
      { id: 'as_check', source: 'c_t', target: 'c_note', directed: true },
      { id: 'as_inner', source: 'i_note', target: 'i_t', directed: false },
      { id: 'as_pay', source: 'p_t', target: 'p_note', directed: false },
    ]);
    expect(validateLogicCoreSchema(lc)).toEqual({ valid: true, errors: [] });
  });

  test('a subprocess in the second pool of a collaboration is read too', async () => {
    const collab = definitions(`  <bpmn:collaboration id="Collab">
    <bpmn:participant id="Part_desk" name="Desk" processRef="Process_desk" />
    <bpmn:participant id="Part_store" name="Store room" processRef="Process_store" />
  </bpmn:collaboration>
  <bpmn:process id="Process_desk" isExecutable="false">
    <bpmn:task id="d_t" name="Take request" />
  </bpmn:process>
  <bpmn:process id="Process_store" isExecutable="false">
    <bpmn:subProcess id="fetch" name="Fetch book">
      <bpmn:task id="f_t" name="Find shelf" />
      <bpmn:textAnnotation id="f_note"><bpmn:text>By call number</bpmn:text></bpmn:textAnnotation>
      <bpmn:association id="as_fetch" sourceRef="f_note" targetRef="f_t" />
    </bpmn:subProcess>
  </bpmn:process>`);
    const lc = await readBoth(collab);
    expect(lc.associations).toEqual([{ id: 'as_fetch', source: 'f_note', target: 'f_t', directed: false }]);
  });
});

describe('round trip of an association an editor drew inside a subprocess', () => {
  // One expanded and one collapsed subprocess, each with an annotation on one of its tasks.
  const model = () => ({
    id: 'Process_lending', name: 'Lend a book', language: 'en',
    nodes: [
      { id: 'start', type: 'startEvent', name: 'Loan requested' },
      {
        id: 'check', type: 'subProcess', name: 'Check loan', isExpanded: true,
        nodes: [
          { id: 'c_start', type: 'startEvent', name: 'Check started' },
          { id: 'c_task', type: 'task', name: 'Check library card' },
          { id: 'c_end', type: 'endEvent', name: 'Check done' },
          { id: 'c_note', type: 'textAnnotation', name: 'Card must be valid' },
        ],
        edges: [{ id: 'c1', source: 'c_start', target: 'c_task' }, { id: 'c2', source: 'c_task', target: 'c_end' }],
      },
      {
        id: 'hand', type: 'subProcess', name: 'Hand out book',
        nodes: [
          { id: 'h_start', type: 'startEvent', name: 'Handout started' },
          { id: 'h_task', type: 'task', name: 'Stamp due date' },
          { id: 'h_end', type: 'endEvent', name: 'Handout done' },
          { id: 'h_note', type: 'textAnnotation', name: 'Due in four weeks' },
        ],
        edges: [{ id: 'h1', source: 'h_start', target: 'h_task' }, { id: 'h2', source: 'h_task', target: 'h_end' }],
      },
      { id: 'end', type: 'endEvent', name: 'Book lent' },
    ],
    edges: [
      { id: 'f1', source: 'start', target: 'check' },
      { id: 'f2', source: 'check', target: 'hand' },
      { id: 'f3', source: 'hand', target: 'end' },
    ],
    associations: [
      { id: 'as_check', source: 'c_task', target: 'c_note', directed: false },
      { id: 'as_hand', source: 'h_task', target: 'h_note', directed: true },
    ],
  });

  /** No error, no warning, no diagram or serialisation warning: what `--strict` would let through. */
  const expectClean = (r) => {
    expect(r.validation.errors).toEqual([]);
    expect(r.validation.warnings).toEqual([]);
    expect(r.validation.xmlWarnings).toEqual([]);
    expect(r.diagnostics.issues.filter(i => i.severity === 'ERROR' || i.severity === 'WARNING')).toEqual([]);
  };

  test('the writer puts both at process level; the one in the expanded subprocess gets its edge', async () => {
    const r = await runPipeline(model());
    expectClean(r);
    const processLevel = r.bpmnXml.replace(/<bpmn:subProcess[\s\S]*?<\/bpmn:subProcess>/g, '');
    expect(processLevel).toContain('<bpmn:association id="as_check" sourceRef="c_task" targetRef="c_note" />');
    expect(processLevel).toContain('<bpmn:association id="as_hand" associationDirection="One" sourceRef="h_task" targetRef="h_note" />');
    expect(r.bpmnXml).toContain('<bpmndi:BPMNEdge id="as_check_di" bpmnElement="as_check">');
    // A collapsed subprocess's children have no shape in the diagram, and neither has a line between them.
    expect(r.bpmnXml).not.toContain('h_task_di');
    expect(r.bpmnXml).not.toContain('as_hand_di');
  });

  test('moved into their subprocesses, both are read back, and generating again writes the same XML', async () => {
    const first = await runPipeline(model());
    const edited = moveInto(moveInto(first.bpmnXml, 'as_check', 'check'), 'as_hand', 'hand');
    expect(edited).toMatch(/<bpmn:subProcess id="check"[^>]*>(?:(?!<\/bpmn:subProcess>)[\s\S])*<bpmn:association id="as_check"/);
    expect(edited).toMatch(/<bpmn:subProcess id="hand"[^>]*>(?:(?!<\/bpmn:subProcess>)[\s\S])*<bpmn:association id="as_hand"/);

    const lc = await readBoth(edited);
    expect(lc.associations).toEqual(model().associations);
    expect(lc).toEqual(await readBoth(first.bpmnXml));

    const again = await runPipeline(lc);
    expectClean(again);
    expect(again.bpmnXml).toBe(first.bpmnXml);
    expect(await readBoth(again.bpmnXml)).toEqual(lc);
  });
});
