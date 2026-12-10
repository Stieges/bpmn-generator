/**
 * Link events: a throw/catch pair with the same link name on one container level is an off-page
 * connector (OMG §10.4.5). The catch event continues where the throw event left off, with no
 * sequence flow between them. S04, S07 and S08 treat a matched pair as connected; an unmatched
 * link event is still reported, and the message names the partner that is missing. Two catch
 * events with one link name on one level are reported by S04: a link name has one target.
 */

import { describe, test, expect } from '@jest/globals';

import { runRules } from './rules.js';
import { runPipeline } from './pipeline.js';
import { moddleParse, moddleToLogicCore } from './moddle-import.js';
import { linkPairs } from './types.js';

// Order handling: an out-of-stock order jumps to the cancellation part of the diagram.
function orderModel() {
  return {
    id: 'Process_Order',
    name: 'Order handling',
    language: 'en',
    nodes: [
      { id: 'start', type: 'startEvent', name: 'Order received' },
      { id: 'check', type: 'userTask', name: 'Check stock' },
      { id: 'gw', type: 'exclusiveGateway', name: 'In stock?' },
      { id: 'ship', type: 'userTask', name: 'Ship order' },
      { id: 'end_ok', type: 'endEvent', name: 'Order shipped' },
      { id: 'to_cancel', type: 'intermediateThrowEvent', name: 'To cancellation', marker: 'link', linkName: 'Cancellation' },
      { id: 'at_cancel', type: 'intermediateCatchEvent', name: 'Cancellation', marker: 'link', linkName: 'Cancellation' },
      { id: 'cancel', type: 'userTask', name: 'Cancel order' },
      { id: 'end_no', type: 'endEvent', name: 'Order cancelled' },
    ],
    edges: [
      { id: 'f1', source: 'start', target: 'check' },
      { id: 'f2', source: 'check', target: 'gw' },
      { id: 'f3', source: 'gw', target: 'ship', label: 'Yes' },
      { id: 'f4', source: 'ship', target: 'end_ok' },
      { id: 'f5', source: 'gw', target: 'to_cancel', label: 'No' },
      { id: 'f6', source: 'at_cancel', target: 'cancel' },
      { id: 'f7', source: 'cancel', target: 'end_no' },
    ],
  };
}

const about = (msgs, id) => msgs.filter(m => m.includes(`"${id}"`));

describe('linkPairs', () => {
  test('pairs throw and catch events by link name, falling back to the name', () => {
    const { targetsOf, sourcesOf, nameOf } = linkPairs([
      { id: 't1', type: 'intermediateThrowEvent', marker: 'link', linkName: 'A' },
      { id: 't2', type: 'intermediateThrowEvent', marker: 'link', name: 'A' },
      { id: 'c1', type: 'intermediateCatchEvent', marker: 'link', name: 'A' },
      { id: 't3', type: 'intermediateThrowEvent', marker: 'link', linkName: 'B' },
      { id: 't4', type: 'intermediateThrowEvent', marker: 'link' },
      { id: 'c4', type: 'intermediateCatchEvent', marker: 'link' },
      { id: 'm1', type: 'intermediateThrowEvent', marker: 'message', name: 'A' },
    ]);
    expect(targetsOf.get('t1')).toEqual(['c1']);
    expect(targetsOf.get('t2')).toEqual(['c1']);
    expect(targetsOf.get('t3')).toEqual([]);
    expect(sourcesOf.get('c1')).toEqual(['t1', 't2']);
    // No link name at all matches nothing, not even another nameless link event.
    expect(targetsOf.get('t4')).toEqual([]);
    expect(sourcesOf.get('c4')).toEqual([]);
    expect(nameOf.has('m1')).toBe(false);
  });
});

describe('S04/S07/S08 and link events', () => {
  test('a matched pair is connected: no S04 on the catch, no S07 on the throw', () => {
    const { warnings, errors } = runRules(orderModel());
    expect(errors).toEqual([]);
    expect(about(warnings, 'at_cancel')).toEqual([]);
    expect(about(warnings, 'to_cancel')).toEqual([]);
  });

  test('several throw events may lead to one catch event', () => {
    const lc = orderModel();
    lc.nodes.push({ id: 'to_cancel2', type: 'intermediateThrowEvent', name: 'To cancellation', marker: 'link', linkName: 'Cancellation' });
    lc.nodes.push({ id: 'gw2', type: 'exclusiveGateway', name: 'Address valid?' });
    lc.edges.find(e => e.id === 'f3').target = 'gw2';
    lc.edges.push({ id: 'f8', source: 'gw2', target: 'ship', label: 'Yes' });
    lc.edges.push({ id: 'f9', source: 'gw2', target: 'to_cancel2', label: 'No' });
    const { warnings } = runRules(lc);
    expect(about(warnings, 'to_cancel')).toEqual([]);
    expect(about(warnings, 'to_cancel2')).toEqual([]);
    expect(about(warnings, 'at_cancel')).toEqual([]);
  });

  test('a throw event without a catch partner is reported by S07, naming the missing catch event', () => {
    const lc = orderModel();
    lc.nodes = lc.nodes.filter(n => n.id !== 'at_cancel');
    lc.edges = lc.edges.filter(e => e.id !== 'f6');
    lc.nodes.push({ id: 'at_other', type: 'intermediateCatchEvent', name: 'Elsewhere', marker: 'link', linkName: 'Elsewhere' });
    lc.edges.push({ id: 'f6', source: 'at_other', target: 'cancel' });
    const { warnings } = runRules(lc);
    expect(about(warnings, 'to_cancel')).toEqual([
      'Link throw event "to_cancel" has no outgoing flow and no link catch event with link name "Cancellation" on its level — path may not terminate.',
    ]);
  });

  test('a catch event without a throw partner is reported by S04, naming the missing throw event', () => {
    const lc = orderModel();
    lc.nodes.find(n => n.id === 'to_cancel').linkName = 'Refund';
    const { warnings } = runRules(lc);
    expect(about(warnings, 'at_cancel')).toEqual([
      'Link catch event "at_cancel" (Cancellation) has no incoming flow and no link throw event with link name "Cancellation" on its level — nothing reaches it, so it and everything downstream of it is dead.',
    ]);
    expect(about(warnings, 'to_cancel')).toEqual([
      'Link throw event "to_cancel" has no outgoing flow and no link catch event with link name "Refund" on its level — path may not terminate.',
    ]);
  });

  test('a link event without any link name is reported and pairs with nothing', () => {
    const lc = orderModel();
    for (const id of ['to_cancel', 'at_cancel']) {
      const n = lc.nodes.find(x => x.id === id);
      delete n.linkName; delete n.name;
    }
    const { warnings } = runRules(lc);
    expect(about(warnings, 'to_cancel')).toEqual([
      'Link throw event "to_cancel" has no outgoing flow and no link name, so no link catch event continues it — path may not terminate.',
    ]);
    expect(about(warnings, 'at_cancel')).toEqual([
      'Link catch event "at_cancel" () has no incoming flow and no link name, so no link throw event leads to it — nothing reaches it, so it and everything downstream of it is dead.',
    ]);
  });

  test('a pair split across container levels is not a pair: the top-level throw is still reported', () => {
    const lc = orderModel();
    lc.nodes = lc.nodes.filter(n => !['at_cancel', 'cancel', 'end_no'].includes(n.id));
    lc.edges = lc.edges.filter(e => !['f6', 'f7'].includes(e.id));
    lc.nodes.push({
      id: 'sub', type: 'subProcess', name: 'Handle cancellation', isExpanded: true,
      nodes: [
        { id: 's_start', type: 'startEvent', name: 'Started' },
        { id: 'at_cancel', type: 'intermediateCatchEvent', name: 'Cancellation', marker: 'link', linkName: 'Cancellation' },
        { id: 's_end', type: 'endEvent', name: 'Done' },
      ],
      edges: [{ id: 'sf1', source: 's_start', target: 's_end' }, { id: 'sf2', source: 'at_cancel', target: 's_end' }],
    });
    const { warnings } = runRules(lc);
    expect(about(warnings, 'to_cancel').some(w => w.includes('no link catch event with link name "Cancellation"'))).toBe(true);
  });

  test('two link catch events with one link name on one level are reported by S04, at every level', () => {
    const lc = orderModel();
    lc.nodes.push({ id: 'at_cancel2', type: 'intermediateCatchEvent', name: 'Cancellation', marker: 'link' });
    lc.edges.push({ id: 'f8', source: 'at_cancel2', target: 'cancel' });
    // The same mistake one level down: a link name is matched per level, so it is judged per level.
    lc.nodes.push({
      id: 'sub', type: 'subProcess', name: 'Refund payment', isExpanded: true,
      nodes: [
        { id: 's_start', type: 'startEvent', name: 'Refund started' },
        { id: 's_to', type: 'intermediateThrowEvent', name: 'To payout', marker: 'link', linkName: 'Payout' },
        { id: 's_at1', type: 'intermediateCatchEvent', name: 'Payout', marker: 'link', linkName: 'Payout' },
        { id: 's_at2', type: 'intermediateCatchEvent', name: 'Payout', marker: 'link', linkName: 'Payout' },
        { id: 's_end', type: 'endEvent', name: 'Refund paid' },
      ],
      edges: [
        { id: 'sf1', source: 's_start', target: 's_to' },
        { id: 'sf2', source: 's_at1', target: 's_end' },
        { id: 'sf3', source: 's_at2', target: 's_end' },
      ],
    });
    lc.edges.find(e => e.id === 'f7').target = 'sub';
    lc.edges.push({ id: 'f9', source: 'sub', target: 'end_no' });
    const { warnings, errors, findings } = runRules(lc, null, undefined, { withFindings: true });
    expect(errors).toEqual([]);
    expect(about(warnings, 'at_cancel2')).toEqual([
      'Link catch events "at_cancel", "at_cancel2" share the link name "Cancellation" on one level (the process) — '
        + 'a link name has one target only, so a link throw event with that name has no single continuation.',
    ]);
    expect(about(warnings, 's_at2')).toEqual([
      'Link catch events "s_at1", "s_at2" share the link name "Payout" on one level (subprocess "sub") — '
        + 'a link name has one target only, so a link throw event with that name has no single continuation.',
    ]);
    expect(findings.filter(f => f.message.includes('share the link name')).map(f => f.code)).toEqual(['S04', 'S04']);
    // The throw events still count as continued, and the catch events as reached: one finding per name.
    expect(about(warnings, 'to_cancel')).toEqual([]);
    expect(about(warnings, 's_to')).toEqual([]);
  });

  test('one link name may have one catch event on each level', () => {
    const lc = orderModel();
    lc.nodes.push({
      id: 'sub', type: 'subProcess', name: 'Refund payment', isExpanded: true,
      nodes: [
        { id: 's_start', type: 'startEvent', name: 'Refund started' },
        { id: 's_to', type: 'intermediateThrowEvent', name: 'To cancellation', marker: 'link', linkName: 'Cancellation' },
        { id: 's_at', type: 'intermediateCatchEvent', name: 'Cancellation', marker: 'link', linkName: 'Cancellation' },
        { id: 's_end', type: 'endEvent', name: 'Refund paid' },
      ],
      edges: [{ id: 'sf1', source: 's_start', target: 's_to' }, { id: 'sf2', source: 's_at', target: 's_end' }],
    });
    lc.edges.find(e => e.id === 'f7').target = 'sub';
    lc.edges.push({ id: 'f9', source: 'sub', target: 'end_no' });
    const { warnings } = runRules(lc);
    expect(warnings.filter(w => w.includes('share the link name'))).toEqual([]);
  });

  test('S08 follows a boundary path through a link pair to its end event', () => {
    const lc = orderModel();
    lc.nodes.push({ id: 'lost', type: 'boundaryEvent', name: 'Parcel lost', marker: 'error', attachedTo: 'ship' });
    lc.nodes.push({ id: 'to_cancel_b', type: 'intermediateThrowEvent', name: 'To cancellation', marker: 'link', linkName: 'Cancellation' });
    lc.edges.push({ id: 'f8', source: 'lost', target: 'to_cancel_b' });
    const { warnings } = runRules(lc);
    expect(about(warnings, 'lost')).toEqual([]);
    expect(about(warnings, 'to_cancel_b')).toEqual([]);
  });
});

describe('link events through the pipeline', () => {
  test('--strict has nothing to count, and the XML invents no sequence flow between the pair', async () => {
    const result = await runPipeline(orderModel());
    expect(result.validation.warnings).toEqual([]);
    expect(result.diagnostics?.issues ?? []).toEqual([]);
    expect((result.netDiagnostics?.issues ?? []).filter(i => i.severity === 'ERROR' || i.severity === 'WARNING')).toEqual([]);
    expect(result.validation.xmlWarnings).toEqual([]);
    const flows = [...result.bpmnXml.matchAll(/<bpmn:sequenceFlow id="([^"]+)"/g)].map(m => m[1]);
    expect(flows.sort()).toEqual(['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7']);
    expect(result.bpmnXml).not.toMatch(/sourceRef="to_cancel"/);
    expect(result.bpmnXml).not.toMatch(/targetRef="at_cancel"/);
  });

  test('the importer reads the pair back with its link name, and the re-import validates clean', async () => {
    const { bpmnXml } = await runPipeline(orderModel());
    const { rootElement } = await moddleParse(bpmnXml);
    const back = moddleToLogicCore(rootElement);
    const nodes = back.pools ? back.pools.flatMap(p => p.nodes) : back.nodes;
    const byId = Object.fromEntries(nodes.map(n => [n.id, n]));
    expect(byId.to_cancel).toMatchObject({ type: 'intermediateThrowEvent', marker: 'link', linkName: 'Cancellation' });
    expect(byId.at_cancel).toMatchObject({ type: 'intermediateCatchEvent', marker: 'link', linkName: 'Cancellation' });
    const { warnings } = runRules(back);
    expect(about(warnings, 'to_cancel')).toEqual([]);
    expect(about(warnings, 'at_cancel')).toEqual([]);
  });

  test('two catch events with one link name are a warning, which --strict counts', async () => {
    const lc = orderModel();
    lc.nodes.push({ id: 'at_cancel2', type: 'intermediateCatchEvent', name: 'Cancellation', marker: 'link' });
    lc.edges.push({ id: 'f8', source: 'at_cancel2', target: 'cancel' });
    const result = await runPipeline(lc);
    expect(result.validation.errors).toEqual([]);
    expect(result.validation.warnings.filter(w => w.includes('share the link name "Cancellation"'))).toHaveLength(1);
  });
});
