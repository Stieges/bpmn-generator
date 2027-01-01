/**
 * An ad hoc subprocess is a `subProcess` with `isAdHoc: true`, written as `bpmn:adHocSubProcess` and read
 * back by both importers (#99). Also: the notice about settings the model cannot hold (N03) and the
 * hint about content BPMN does not allow there (H35).
 */
import { describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BpmnModdle } from 'bpmn-moddle';

import { adHocHints } from './ad-hoc-hint.js';
import { generateDiagramSet, runPipeline } from './pipeline.js';
import { bpmnToLogicCore, bpmnToLogicCoreLegacy, importNotices } from './import.js';
import { strictFindings } from './strict-verdict.js';
import { flows, lending, node, sub } from '../../tests/support/subprocess-levels.mjs';

const READERS = [['moddle', bpmnToLogicCore], ['legacy', async (xml) => bpmnToLogicCoreLegacy(xml)]];
const steps = () => ({ nodes: [node('t1', 'userTask', 'Label book'), node('t2', 'userTask', 'Repair cover')], edges: [] });
const adHoc = (more = {}, level = steps()) => sub(level, { isAdHoc: true, isExpanded: true, ...more });
const everyNode = (lc) => {
  const out = [];
  const walk = (nodes) => { for (const n of nodes ?? []) { out.push(n); walk(n.nodes); } };
  for (const p of lc.pools ?? [lc]) walk(p.nodes);
  return out;
};
const find = (lc, id) => everyNode(lc).find((n) => n.id === id);
const withNodes = (model, ...nodes) => ({ ...model, nodes: [...model.nodes, ...nodes] });
const hintsOf = (result, code) => result.validation.hints.filter((h) => h.code === code);

const boundary = withNodes(lending(adHoc()), node('late', 'boundaryEvent', 'Time expired', { marker: 'timer', attachedTo: 'prepare' }), node('stop', 'endEvent', 'Preparation stopped'));
boundary.edges = [...boundary.edges, ...flows('late', 'stop')];
const inner = (more) => ({ ...adHoc(more), id: 'inner', name: 'Book repair' });

/** name → [model, pipeline options] */
const CASES = {
  'expanded': [lending(adHoc())],
  'collapsed with content': [lending(adHoc({ isExpanded: false }))],
  'collapsed, a sub-plane for its content': [lending(adHoc({ isExpanded: false })), { collapsedSubPlanes: true }],
  'without content': [lending(sub({}, { isAdHoc: true }))],
  'ad hoc in ad hoc': [lending(adHoc({}, { nodes: [inner()], edges: [] }))],
  'ad hoc in an ordinary one': [lending(sub({ nodes: [node('o_s', 'startEvent', 'Day started'), inner(), node('o_e', 'endEvent', 'Day ended')], edges: flows('o_s', 'inner', 'o_e') }, { isExpanded: true }))],
  'a flow between two steps': [lending(adHoc({}, { ...steps(), edges: flows('t1', 't2') }))],
  'loop': [lending(adHoc({ loopType: 'standard' }))],
  'multi-instance': [lending(adHoc({ multiInstance: { type: 'sequential', completionCondition: 'all books done' } }))],
  'compensation': [withNodes({ ...lending(adHoc({ isCompensation: true })), edges: flows('start', 'hand', 'end'), associations: [{ id: 'as', source: 'undo', target: 'prepare', directed: true }] },
    node('undo', 'boundaryEvent', 'Loan undone', { marker: 'compensation', attachedTo: 'hand' }))],
  'boundary event': [boundary],
  'note inside and outside': [{ ...withNodes(lending(adHoc({}, { nodes: [...steps().nodes, node('n_in', 'textAnnotation', 'Any order')], edges: [] })), node('n_out', 'textAnnotation', 'Workshop')),
    associations: [{ id: 'a_in', source: 'n_in', target: 't1' }, { id: 'a_out', source: 'n_out', target: 'prepare' }] }],
  'data objects': [{ ...withNodes(lending(adHoc({}, { nodes: [...steps().nodes, node('d_in', 'dataObjectReference', 'Damage list', { isCollection: true })], edges: [] })), node('d_out', 'dataObjectReference', 'Loan slip')),
    associations: [{ id: 'd1', source: 'd_in', target: 't2', directed: true }, { id: 'd2', source: 'd_out', target: 'prepare', directed: true }] }],
  'role, system, documentation, colour': [lending(adHoc({ role: 'Librarian', documentation: 'In any order.', color: { fill: '#ffe0b2', stroke: '#e65100' } }))],
  'event subprocess': [lending(adHoc({ isEventSubProcess: true }, { nodes: [node('es', 'startEvent', 'Book damaged', { marker: 'message', isInterrupting: false }), ...steps().nodes], edges: flows('es', 't1') }))],
  'two pools, lanes and a message flow': [{
    language: 'en',
    pools: [
      { id: 'library', name: 'Library', lanes: [{ id: 'desk', name: 'Loan desk' }, { id: 'shop', name: 'Workshop' }],
        nodes: [node('s', 'startEvent', 'Request received', { lane: 'desk' }), { ...adHoc(), lane: 'shop' }, node('e', 'endEvent', 'Book lent', { lane: 'desk' })], edges: flows('s', 'prepare', 'e') },
      { id: 'reader', name: 'Reader', lanes: [], nodes: [node('rs', 'startEvent', 'Book wanted'), { ...adHoc({ isExpanded: false }), id: 'pick', nodes: [node('r1', 'userTask', 'Browse shelf')] }, node('re', 'endEvent', 'Book read')], edges: flows('rs', 'pick', 're') },
    ],
    messageFlows: [{ id: 'm1', source: 'r1', target: 't1', name: 'Wish' }],
  }],
};

describe('written as bpmn:adHocSubProcess and read back by both importers', () => {
  test.each(Object.entries(CASES))('%s', async (_name, [model, options = {}]) => {
    const first = await runPipeline(structuredClone(model), options);
    expect(first.validation.errors).toEqual([]);
    expect(first.validation.xmlWarnings).toEqual([]);
    expect(hintsOf(first, 'H25')).toEqual([]);
    const ids = everyNode(model).filter((n) => n.isAdHoc).map((n) => n.id);
    const written = [...first.bpmnXml.matchAll(/<bpmn:adHocSubProcess id="([^"]+)"/g)].map((m) => m[1]);
    expect(written.sort()).toEqual([...ids].sort());
    for (const [reader, read] of READERS) {
      const back = await read(first.bpmnXml);
      expect([reader, everyNode(back).filter((n) => n.isAdHoc).map((n) => [n.type, n.id, n.isAdHoc]).sort()])
        .toEqual([reader, ids.map((id) => ['subProcess', id, true]).sort()]);
      const again = await runPipeline(back, options);
      expect([reader, again.bpmnXml]).toEqual([reader, first.bpmnXml]);
      expect([reader, again.svg]).toEqual([reader, first.svg]);
    }
    expect(importNotices(first.bpmnXml)).toEqual([]);
  });

  test('both readers give the same model', async () => {
    for (const [name, [model, options]] of Object.entries(CASES)) {
      const { bpmnXml } = await runPipeline(structuredClone(model), options);
      expect([name, bpmnToLogicCoreLegacy(bpmnXml)]).toEqual([name, await bpmnToLogicCore(bpmnXml)]);
    }
  });

  test('bpmn-moddle reads the class, and the ad hoc element takes part in the flow', async () => {
    const { bpmnXml } = await runPipeline(lending(adHoc({ isEventSubProcess: false })));
    const { elementsById } = await new BpmnModdle().fromXML(bpmnXml);
    const el = elementsById.prepare;
    expect(el.$type).toBe('bpmn:AdHocSubProcess');
    expect([el.incoming.map((f) => f.id), el.outgoing.map((f) => f.id)]).toEqual([['f_start_prepare'], ['f_prepare_hand']]);
    expect(el.flowElements.map((c) => c.id)).toEqual(['t1', 't2']);
  });

  test('isAdHoc on another node type, or not the boolean true, writes the element of its type', async () => {
    for (const more of [{ type: 'transaction' }, { isAdHoc: 'yes' }]) {
      const level = { nodes: [node('a', 'startEvent', 'Begun'), node('t1', 'userTask', 'Label book'), node('z', 'endEvent', 'Done')], edges: flows('a', 't1', 'z') };
      const result = await runPipeline(lending(adHoc(more, level)));
      expect(result.bpmnXml).not.toContain('adHocSubProcess');
      expect(hintsOf(result, 'H25').map((h) => h.elements)).toEqual([['prepare']]);
      expect(hintsOf(result, 'H35')).toEqual([]);
    }
  });

  test('without start and end it passes --strict before and after the import', async () => {
    const first = await runPipeline(lending(adHoc()));
    expect(strictFindings(first)).toEqual([]);
    expect(hintsOf(first, 'H35')).toEqual([]);
    for (const [, read] of READERS) expect(strictFindings(await runPipeline(await read(first.bpmnXml)))).toEqual([]);
  });
});

const DEMO = readFileSync(new URL('../../references/review-set/all_activity_types.bpmn', import.meta.url), 'utf8');
/** A file another tool wrote: content, both shapes drawn, every setting the model has no field for. */
const foreign = (p = 'bpmn:', attrs = ' ordering="Sequential" cancelRemainingInstances="false"', condition = 'every room is free') => {
  const ns = p ? `xmlns:${p.slice(0, -1)}` : 'xmlns';
  return `<?xml version="1.0" encoding="UTF-8"?>
<${p}definitions ${ns}="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" id="d" targetNamespace="urn:rooms">
  <${p}process id="rooms" name="Book a room">
    <${p}startEvent id="s" name="Request received"/>
    <${p}adHocSubProcess id="ready" name="Prepare the room"${attrs}>
      <${p}documentation>In any order.</${p}documentation>
      <${p}userTask id="chairs" name="Set up chairs"/>
      <${p}subProcess id="tech" name="Check equipment"><${p}task id="light" name="Test light"/></${p}subProcess>
      <${p}adHocSubProcess id="extra" name="Extras"><${p}task id="tea" name="Order tea"/></${p}adHocSubProcess>
      <${p}sequenceFlow id="c1" sourceRef="chairs" targetRef="tech"/>
      <${p}textAnnotation id="note"><${p}text>Ask the caretaker</${p}text></${p}textAnnotation>
      <${p}association id="a1" sourceRef="chairs" targetRef="note"/>
      ${condition === null ? '' : `<${p}completionCondition>${condition}</${p}completionCondition>`}
    </${p}adHocSubProcess>
    <${p}endEvent id="e" name="Room ready"/>
    <${p}sequenceFlow id="f1" sourceRef="s" targetRef="ready"/>
    <${p}sequenceFlow id="f2" sourceRef="ready" targetRef="e"/>
  </${p}process>
  <bpmndi:BPMNDiagram id="dia"><bpmndi:BPMNPlane id="pl" bpmnElement="rooms">
    <bpmndi:BPMNShape id="ready_di" bpmnElement="ready" isExpanded="true"><dc:Bounds x="0" y="0" width="400" height="300"/></bpmndi:BPMNShape>
  </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
</${p}definitions>`;
};

describe('a file of another tool', () => {
  test.each(READERS)('all_activity_types.bpmn: all three are there, no flow ends in nothing (%s)', async (_n, read) => {
    const lc = await read(DEMO);
    expect(everyNode(lc).filter((n) => n.isAdHoc).map((n) => n.id).sort()).toEqual([
      'collapsed_sub_process_loop_ad_hoc_id', 'expanded_sub_process_ad_hoc_id', 'expanded_sub_process_ad_hoc_multi_instance_id',
    ]);
    expect(find(lc, 'expanded_sub_process_ad_hoc_multi_instance_id').multiInstance).toBe('parallel');
    expect(find(lc, 'collapsed_sub_process_loop_ad_hoc_id').loopType).toBe('standard');
    const dangling = (lc.pools ?? [lc]).flatMap((p) => {
      const ids = new Set(p.nodes.map((n) => n.id));
      return p.edges.filter((e) => !ids.has(e.source) || !ids.has(e.target)).map((e) => e.id);
    });
    expect(dangling).toEqual([]);
    expect(importNotices(DEMO)).toEqual([]);
  });

  test.each(['bpmn:', 'semantic:', ''].flatMap((p) => READERS.map(([n, read]) => [p || '(none)', n, p, read])))(
    'content, nesting, notes and the open box, prefix %s, %s', async (_p, _n, prefix, read) => {
      const xml = foreign(prefix);
      const lc = await read(xml);
      expect(lc.associations).toEqual([{ id: 'a1', source: 'chairs', target: 'note', directed: false }]);
      expect(find(lc, 'ready')).toEqual({
        id: 'ready', type: 'subProcess', name: 'Prepare the room', isAdHoc: true, isExpanded: true, documentation: 'In any order.',
        nodes: [
          { id: 'chairs', type: 'userTask', name: 'Set up chairs' },
          { id: 'tech', type: 'subProcess', name: 'Check equipment', nodes: [{ id: 'light', type: 'task', name: 'Test light' }], edges: [] },
          { id: 'extra', type: 'subProcess', name: 'Extras', isAdHoc: true, nodes: [{ id: 'tea', type: 'task', name: 'Order tea' }], edges: [] },
          { id: 'note', type: 'textAnnotation', name: 'Ask the caretaker' },
        ],
        edges: [{ id: 'c1', source: 'chairs', target: 'tech' }],
      });
      expect(importNotices(xml)).toEqual([{
        code: 'N03',
        message: 'The ad hoc subprocess "ready" ("Prepare the room") sets the ordering "Sequential", the completion condition "every room is free", cancelRemainingInstances="false". '
          + 'The model has no field for this, so the import loses it; a file generated from the model does not have it.',
      }]);
      expect((await runPipeline(lc)).validation.errors).toEqual([]);
    });
});

describe('nested, in a file of another tool', () => {
  // A step that reads a data object, in an ad hoc subprocess in an ad hoc one, and the same under an ordinary one.
  const step = (n) => `<bpmn:task id="set${n}" name="Set up room"><bpmn:property id="set${n}_p" name="__targetRef_placeholder"/>
    <bpmn:dataInputAssociation id="read${n}"><bpmn:sourceRef>plan</bpmn:sourceRef><bpmn:targetRef>set${n}_p</bpmn:targetRef></bpmn:dataInputAssociation>
    <bpmn:dataOutputAssociation id="write${n}"><bpmn:targetRef>plan</bpmn:targetRef></bpmn:dataOutputAssociation></bpmn:task>`;
  const inner = (n) => `<bpmn:adHocSubProcess id="inner${n}" ordering="Sequential">${step(n)}</bpmn:adHocSubProcess>`;
  const xml = `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d" targetNamespace="urn:rooms"><bpmn:process id="rooms">
    <bpmn:dataObject id="plan_do"/><bpmn:dataObjectReference id="plan" name="Room plan" dataObjectRef="plan_do"/>
    <bpmn:adHocSubProcess id="outer">${inner(1)}</bpmn:adHocSubProcess><bpmn:subProcess id="plain">${inner(2)}</bpmn:subProcess>
  </bpmn:process></bpmn:definitions>`;
  test.each(READERS)('the data associations of its steps are read (%s)', async (_n, read) => {
    expect((await read(xml)).associations.map((a) => [a.id, a.source, a.target, a.directed])).toEqual([
      ['read1', 'plan', 'set1', true], ['write1', 'set1', 'plan', true], ['read2', 'plan', 'set2', true], ['write2', 'set2', 'plan', true],
    ]);
  });
  test('N03 names the nested ones', () => {
    expect(importNotices(xml).map((n) => n.message.split(' sets ')[0])).toEqual(['The ad hoc subprocess "inner1"', 'The ad hoc subprocess "inner2"']);
  });
});

describe('N03, the settings the model cannot hold', () => {
  const lost = (...args) => importNotices(foreign('bpmn:', ...args)).map((n) => n.message);
  test('the defaults say nothing', () => {
    expect(lost('', null)).toEqual([]);
    expect(lost(' ordering="Parallel" cancelRemainingInstances="true"', '')).toEqual([]);
  });
  test('each setting alone', () => {
    expect(lost(' ordering="Sequential"', null)[0]).toContain('sets the ordering "Sequential". ');
    expect(lost(' cancelRemainingInstances="0"', null)[0]).toContain('sets cancelRemainingInstances="false". ');
    expect(lost('', 'done')[0]).toContain('sets the completion condition "done". ');
  });
  test('a condition in CDATA, one in a comment, a long one, broken XML', () => {
    expect(lost('', '<![CDATA[free < 3 && x == "a"]]>')[0]).toContain('the completion condition "free < 3 && x == \\"a\\""');
    expect(lost('', null).concat(importNotices(foreign('bpmn:', '', null).replace('<bpmn:userTask', '<!-- <bpmn:completionCondition>x</bpmn:completionCondition> --><bpmn:userTask')))).toEqual([]);
    expect(lost('', 'x'.repeat(5000))[0].length).toBeLessThan(400);
    expect(importNotices('adHocSubProcess')).toEqual([]);
    expect(importNotices('<definitions><process><adHocSubProcess ordering=')).toEqual([]);
  });
  test('comments and CDATA in each other, and marks that are never closed', () => {
    const condition = (text) => lost('', text)[0]?.match(/condition (".*")\. The/)?.[1];
    expect(condition('<![CDATA[a <!-- b]]> --&gt; c')).toBe('"a <!-- b --> c"');
    expect(condition('<!-- <![CDATA[ -->free<!-- ]]> -->')).toBe('"free"');
    expect(condition('<![CDATA[a]]><![CDATA[b]]>')).toBe('"ab"');
    for (const mark of ['<!--', '<![CDATA[']) {
      expect(lost(` ordering="Sequential" label="${mark}"`, null)[0]).toContain('sets the ordering "Sequential". ');
    }
  });
  test('many unclosed CDATA marks cost no quadratic time', () => {
    // 5.4 MB: a scan to the end for every mark takes over 30 seconds, a single one well under a second.
    const xml = foreign('bpmn:', ` ordering="Sequential" label="${'<![CDATA['.repeat(600000)}"`, null);
    const begin = performance.now();
    expect(importNotices(xml).map((n) => n.code)).toEqual(['N03']);
    expect(performance.now() - begin).toBeLessThan(10000);
  });
  test('the CLI prints it on stderr and imports the file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ad-hoc-import-'));
    try {
      writeFileSync(join(dir, 'in.bpmn'), foreign());
      const r = spawnSync(process.execPath, [fileURLToPath(new URL('./import.js', import.meta.url)), join(dir, 'in.bpmn'), join(dir, 'out.json')], { encoding: 'utf8' });
      expect([r.status, r.stderr.match(/^\[N\d\d\] /gm)]).toEqual([0, ['[N03] ']]);
      expect(find(JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8')), 'ready').isAdHoc).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('H35, content BPMN does not allow', () => {
  const full = () => ({ nodes: [node('a', 'startEvent', 'Begun'), node('t1', 'userTask', 'Label book'), node('z', 'endEvent', 'Done')], edges: flows('a', 't1', 'z') });
  const message = (box) => adHocHints(lending(box)).map((h) => h.message);

  test('start and end events, with the way out', () => {
    expect(adHocHints(lending(adHoc({}, full())))).toEqual([{ code: 'H35', elements: ['prepare'],
      message: 'The ad hoc subprocess "prepare" ("Book preparation") contains the start event "a" and the end event "z": BPMN allows no start or end event there, and a process engine may refuse the file. Remove the events and their flows: its steps need neither start nor end.' }]);
    const ends = { nodes: [node('t1', 'userTask', 'x'), ...['p', 'q', 'r', 'u', 'v'].map((id) => node(id, 'endEvent'))], edges: [] };
    expect(message(adHoc({}, ends))[0]).toContain('contains the end events "p", "q", "r" and 2 more: ');
  });
  test('no activity: empty, without nodes, a note alone', () => {
    const expected = ['The ad hoc subprocess "prepare" ("Book preparation") contains no activity: BPMN asks for at least one, and a process engine may refuse the file. Add its steps, or remove isAdHoc.'];
    for (const level of [{}, { nodes: [], edges: [] }, { nodes: [node('n', 'textAnnotation', 'Any order')], edges: [] }]) {
      expect(message(sub(level, { isAdHoc: true }))).toEqual(expected);
    }
  });
  test('a start event alone: both cases in one message, the warning about engines once', () => {
    const [text] = message(adHoc({}, { nodes: [node('a', 'startEvent', 'Begun')], edges: [] }));
    expect(text).toBe('The ad hoc subprocess "prepare" ("Book preparation") contains the start event "a": BPMN allows no start or end event there, and a process engine may refuse the file. '
      + 'Remove the events and their flows: its steps need neither start nor end. It contains no activity either, and BPMN asks for at least one: add its steps, or remove isAdHoc.');
  });
  test('an event subprocess keeps its start event: one of the two kinds has to go', () => {
    expect(message(adHoc({ isEventSubProcess: true }, full()))[0]).toMatch(/needs a start event: remove isAdHoc or isEventSubProcess\.$/);
    expect(message(adHoc({ isEventSubProcess: true }))).toEqual([]);
  });
  test('only its own level counts, every level is looked at, an ordinary one is left alone', () => {
    const ordinary = { ...sub(full()), id: 'ordinary' };
    expect(message(adHoc({}, { nodes: [ordinary], edges: [] }))).toEqual([]);
    expect(message(sub(full(), { isExpanded: true }))).toEqual([]);
    expect(adHocHints({ pools: [lending(sub({ nodes: [{ ...adHoc({}, full()), id: 'deep' }], edges: [] }))] }).map((h) => h.elements)).toEqual([['deep']]);
  });
  test('it refuses nothing: --strict writes the files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ad-hoc-strict-'));
    try {
      for (const [name, box] of [['events', adHoc({}, full())], ['empty', sub({}, { isAdHoc: true })]]) {
        writeFileSync(join(dir, 'in.json'), JSON.stringify(lending(box)));
        const r = spawnSync(process.execPath, [fileURLToPath(new URL('./pipeline.js', import.meta.url)), join(dir, 'in.json'), join(dir, name), '--strict'], { encoding: 'utf8' });
        expect([name, r.status, r.stderr, r.stdout.match(/^ℹ \[H\d\d\] /gm), existsSync(join(dir, `${name}.bpmn`))]).toEqual([name, 0, '', ['ℹ [H35] '], true]);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('--drill-down: the closed box in the parent diagram is judged by the content it had', async () => {
    const hints = async (box) => hintsOf((await generateDiagramSet(lending(box))).parent, 'H35').map((h) => h.message);
    expect(await hints(adHoc())).toEqual([]);
    expect(await hints(adHoc({}, full()))).toEqual(message(adHoc({}, full())));
  });
  test('--drill-down: one inside a closed box is named in the diagram that shows it, not in the parent', async () => {
    const deep = { ...adHoc({}, full()), id: 'deep' };
    const box = sub({ nodes: [node('o_s', 'startEvent', 'Day started'), deep, node('o_e', 'endEvent', 'Day ended')], edges: flows('o_s', 'deep', 'o_e') }, { isExpanded: true });
    const { parent, subProcesses } = await generateDiagramSet(lending(box));
    expect(parent.bpmnXml).not.toBeNull();
    expect(hintsOf(parent, 'H35')).toEqual([]);
    expect(hintsOf(subProcesses.prepare, 'H35').map((h) => h.elements)).toEqual([['deep']]);
  });
  test('a view that hides the only step: the model has one, so nothing is missing', async () => {
    const level = { nodes: [node('g', 'exclusiveGateway'), node('t1', 'serviceTask', 'Label book'), node('told', 'intermediateThrowEvent', 'Reader informed')], edges: flows('g', 't1', 'told') };
    const result = await runPipeline({ ...lending(adHoc({}, level)), $schemaVersion: '2.1' }, { view: { view: 'overview', version: '1.0', hide: { steps: ['t1'] } } });
    expect(result.validation.errors).toEqual([]);
    expect(result.bpmnXml).toContain('<bpmn:adHocSubProcess id="prepare"');
    expect(result.bpmnXml).not.toContain('id="t1"');
    expect(hintsOf(result, 'H35')).toEqual([]);
  });
});
