/**
 * reduceView: a view hides steps of a format 2.x model. The tests build the intermediate form as
 * runPipeline does (resolveFields, normalizeEdgeIds, formLanes) and run checkReduction on every
 * result.
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveFields, formLanes, checkProjection } from './model-v2.js';
import { normalizeEdgeIds } from './topology.js';
import { reduceView, checkReduction } from './view-reduce.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIX = join(__dirname, '..', '..', 'tests', 'fixtures-v2');
const fixture = (name) => JSON.parse(readFileSync(join(FIX, `${name}.json`), 'utf8'));
const copy = (v) => JSON.parse(JSON.stringify(v));

/** The intermediate form after formLanes, made by the same steps as runPipeline. */
function formed(model, catalog, lanes = 'role') {
  const fields = resolveFields(copy(model), { catalog: copy(catalog) });
  expect(fields.errors).toEqual([]);
  const lanesFormed = formLanes(normalizeEdgeIds(fields.lc), fields.resolved, { lanes });
  expect(lanesFormed.errors).toEqual([]);
  return { lc: lanesFormed.lc, resolved: fields.resolved };
}

/** reduceView plus the checks every result passes. */
function reduce(model, catalog, hide, lanes = 'role') {
  const { lc, resolved } = formed(model, catalog, lanes);
  const result = reduceView(lc, resolved, { hide });
  expect(() => checkReduction(lc, result.lc, result.notDrawn)).not.toThrow();
  const hasLanes = (result.lc.pools ?? [result.lc]).some((p) => Array.isArray(p.lanes) && p.lanes.length > 0);
  if (hasLanes) expect(() => checkProjection(result.lc)).not.toThrow();
  return { full: lc, resolved, ...result };
}

const edgesOf = (c) => (c.edges ?? []).map((e) => [e.id, e.source, e.target]);
const idsOf = (c) => c.nodes.map((n) => n.id);
const lanesOf = (c) => (c.lanes ?? []).map((l) => l.id);
const bridged = (c) => (c.edges ?? []).filter((e) => e._derived === 'bridgedFlow').map((e) => e.id);
const flowIds = (c) => (c.edges ?? []).map((e) => e.id);
const findNode = (c, id) => c.nodes.find((n) => n.id === id);

const AUTO = fixture('automatic-steps');
const AUTO_CAT = fixture('automatic-steps-catalog');
const BEST = fixture('bestellung');
const BEST_CAT = fixture('bestellung-catalog');
const HUB = fixture('message-hub');
const HUB_CAT = fixture('message-hub-catalog');
const DATA = fixture('bestellung-daten');
const DATA_CAT = fixture('bestellung-daten-catalog');

const h22 = (message, id) => ({ code: 'H22', message, elements: [id] });
const H24_GW = {
  code: 'H24',
  message: 'Gateway "Rückfrage nötig?" (gw) stays drawn: after hiding, all its branches lead to "zahlen".',
  elements: ['gw', 'zahlen'],
};

/** `bestellung` with extra nodes, edges or associations. */
function bestellung({ nodes = [], edges = [], associations, edit } = {}) {
  const m = copy(BEST);
  delete m.catalog;
  m.nodes.push(...nodes);
  m.edges.push(...edges);
  if (associations) m.associations = associations;
  if (edit) edit(m);
  return m;
}

const task = (id, name, actor, extra = {}) => ({
  id, type: 'userTask', name, ...(actor ? { assignments: [{ type: 'D', actor }] } : {}), ...extra,
});
const flows = (pairs) => pairs.map(([source, target, extra]) => ({ source, target, ...(extra ?? {}) }));
const v2 = (id, name, nodes, pairs, extra = {}) => ({ $schemaVersion: '2.0', language: 'en', id, name, nodes, edges: flows(pairs), ...extra });

describe('reduceView on the neutral fixtures', () => {
  test('automatic-steps, rollen, hide automatic: register and send are bridged over', () => {
    const r = reduce(AUTO, AUTO_CAT, { automatic: true });
    expect(idsOf(r.lc)).toEqual(['start', 'check', 'approve', 'file', 'end']);
    expect(edgesOf(r.lc)).toEqual([
      ['flow_start_register', 'start', 'check'],
      ['flow_check_approve', 'check', 'approve'],
      ['flow_approve_send', 'approve', 'file'],
      ['flow_file_end', 'file', 'end'],
    ]);
    expect(bridged(r.lc)).toEqual(['flow_start_register', 'flow_approve_send']);
    expect(lanesOf(r.lc)).toEqual(['L.Process_Order.clerk', 'L.Process_Order.teamlead']);
    expect(r.hints).toEqual([]);
    expect(r.notDrawn).toEqual(new Set(['register', 'send']));
    expect(r.prunedLanes).toEqual(new Set());
    expect(r.hidden).toEqual(new Map([['Process_Order', ['register', 'send']]]));
  });

  test('the same with einheiten', () => {
    const r = reduce(AUTO, AUTO_CAT, { automatic: true }, 'unit');
    expect(edgesOf(r.lc)).toEqual([
      ['flow_start_register', 'start', 'check'],
      ['flow_check_approve', 'check', 'approve'],
      ['flow_approve_send', 'approve', 'file'],
      ['flow_file_end', 'file', 'end'],
    ]);
    expect(lanesOf(r.lc)).toEqual(['L.Process_Order.dept_case', 'L.Process_Order.mgmt']);
    expect(findNode(r.lc, 'approve').lane).toBe('L.Process_Order.mgmt');
    expect(r.hints).toEqual([]);
  });

  test('bestellung, rollen, hide rueck: the gateway branch becomes empty, lane leitung goes, H24', () => {
    const r = reduce(BEST, BEST_CAT, { steps: ['rueck'] });
    const edges = r.lc.edges;
    expect(edges.find((e) => e.id === 'flow_gw_rueck')).toMatchObject({ source: 'gw', target: 'zahlen', label: 'ja', _derived: 'bridgedFlow' });
    expect(edges.find((e) => e.id === 'flow_gw_zahlen')).toMatchObject({ source: 'gw', target: 'zahlen', label: 'nein' });
    expect(edges.some((e) => e.source === 'rueck' || e.target === 'rueck')).toBe(false);
    expect(lanesOf(r.lc)).toEqual(['L.Process_Bestellung.sb_einkauf', 'L.Process_Bestellung.zahlung']);
    expect(r.prunedLanes).toEqual(new Set(['L.Process_Bestellung.leitung']));
    expect(r.hints).toEqual([H24_GW]);
    expect(findNode(r.lc, 'gw')).toBeDefined();
  });

  test('message-hub, rollen, hide b and c: the message flows move to the pool (H23)', () => {
    const r = reduce(HUB, HUB_CAT, { steps: ['b', 'c'] });
    const pool = r.lc.pools[0];
    expect(edgesOf(pool)).toContainEqual(['flow_a_b', 'a', 'd']);
    expect(bridged(pool)).toEqual(['flow_a_b']);
    const mf = new Map(r.lc.messageFlows.map((m) => [m.id, m]));
    expect(mf.get('m2')).toMatchObject({ source: 'Pool_Desk', target: 'P_Supplier' });
    expect(mf.get('m3')).toMatchObject({ source: 'P_Supplier', target: 'Pool_Desk' });
    expect(r.hints).toEqual([
      { code: 'H23', message: '[Service desk] Message flow "m2" of step "b", which is not drawn, now starts at "Pool_Desk".', elements: ['m2', 'b', 'Pool_Desk'] },
      { code: 'H23', message: '[Service desk] Message flow "m3" of step "c", which is not drawn, now ends at "Pool_Desk".', elements: ['m3', 'c', 'Pool_Desk'] },
    ]);
    const inLane = (lane) => pool.nodes.filter((n) => n.lane === lane).map((n) => n.id);
    expect(lanesOf(pool)).toEqual(['L.Pool_Desk.clerk', 'L.Pool_Desk.reviewer']);
    expect(inLane('L.Pool_Desk.clerk')).toEqual(['s', 'a']);
    expect(inLane('L.Pool_Desk.reviewer')).toEqual(['d', 'e', 'z']);
    expect(r.hidden).toEqual(new Map([['Pool_Desk', ['b', 'c']]]));
    // each moved end names the drawn neighbours the hidden step was bridged between
    expect(r.moved).toEqual(new Map([['m2', { source: ['a', 'd'] }], ['m3', { target: ['a', 'd'] }]]));
  });

  test('bestellung-daten, rollen, hide pruefen: its data references and their associations go', () => {
    const r = reduce(DATA, DATA_CAT, { steps: ['pruefen'] });
    const gone = new Set(['pruefen', 'pruefen__d_bestellung', 'pruefen__d_register']);
    expect(idsOf(r.lc).filter((id) => gone.has(id))).toEqual([]);
    expect(r.lc.associations.filter((a) => gone.has(a.source) || gone.has(a.target))).toEqual([]);
    expect(r.lc.associations.map((a) => a.id)).toEqual([
      'rueck__d_bestellung__link', 'zahlen__d_bestellung__read', 'zahlen__d_rechnungen__read', 'zahlen__d_rechnungen__write',
    ]);
    expect(r.lc.edges.find((e) => e.id === 'flow_start_pruefen')).toMatchObject({ source: 'start', target: 'gw', _derived: 'bridgedFlow' });
    expect(r.notDrawn).toEqual(gone);
    expect(r.hints).toEqual([]);
  });

  test('property selector skips silently: message-hub hides d and c, no H22', () => {
    const r = reduce(HUB, HUB_CAT, { types: ['userTask', 'intermediateCatchEvent'] });
    expect(r.notDrawn).toEqual(new Set(['c', 'd']));
    expect(r.hints.filter((h) => h.code === 'H22')).toEqual([]);
    expect(edgesOf(r.lc.pools[0])).toContainEqual(['flow_b_c', 'b', 'e']);
  });

  test('everything hidden: start and end stay, one lane is left', () => {
    const r = reduce(AUTO, AUTO_CAT, { steps: ['register', 'check', 'approve', 'send', 'file'] });
    expect(edgesOf(r.lc)).toEqual([['flow_start_register', 'start', 'end']]);
    expect(lanesOf(r.lc)).toEqual(['L.Process_Order.clerk']);
    expect(r.prunedLanes).toEqual(new Set(['L.Process_Order.teamlead']));
    expect(r.hints).toEqual([]);
  });
});

describe('H22: the step stays visible', () => {
  test('kind reasons by id, unknown ids last in view order', () => {
    const r = reduce(BEST, BEST_CAT, { steps: ['nope', 'end', 'start', 'gw'] });
    expect(r.hints).toEqual([
      h22('Step "Bestellung eingegangen" (start) stays visible: a start event is never hidden.', 'start'),
      h22('Step "Rückfrage nötig?" (gw) stays visible: a gateway is never hidden.', 'gw'),
      h22('Step "Auftrag erledigt" (end) stays visible: an end event is never hidden.', 'end'),
      { code: 'H22', message: 'The view names step "nope" to hide; the model has no such step.', elements: ['nope'] },
    ]);
    expect(r.notDrawn).toEqual(new Set());
  });

  test('an unnamed step reads by its id: no name, an empty name, a blank name (H22, H24)', () => {
    for (const name of [undefined, '', '  ']) {
      const m = bestellung({ edit: (x) => {
        const gw = x.nodes.find((n) => n.id === 'gw');
        if (name === undefined) delete gw.name; else gw.name = name;
      } });
      const r = reduce(m, BEST_CAT, { steps: ['gw', 'rueck'] });
      expect(r.hints).toEqual([
        h22('Step "gw" stays visible: a gateway is never hidden.', 'gw'),
        { ...H24_GW, message: 'Gateway "gw" stays drawn: after hiding, all its branches lead to "zahlen".' },
      ]);
    }
  });

  test('kind reasons in model order when the view names start, gw, end, nope', () => {
    const r = reduce(BEST, BEST_CAT, { steps: ['start', 'gw', 'end', 'nope'] });
    expect(r.hints.map((h) => h.elements[0])).toEqual(['start', 'gw', 'end', 'nope']);
  });

  const timer = { id: 'tb', type: 'boundaryEvent', marker: 'timer', name: 'Frist abgelaufen', attachedTo: 'pruefen' };

  test('a boundary event attached to it; the boundary event itself is never hidden', () => {
    const m = bestellung({ nodes: [timer], edges: [{ source: 'tb', target: 'end' }] });
    const r = reduce(m, BEST_CAT, { steps: ['pruefen', 'tb'] });
    expect(r.hints).toEqual([
      h22('Step "Auftrag prüfen" (pruefen) stays visible: a boundary event is attached to it.', 'pruefen'),
      h22('Step "Frist abgelaufen" (tb) stays visible: a boundary event is never hidden.', 'tb'),
    ]);
    expect(edgesOf(r.lc)).toEqual(edgesOf(r.full));
  });

  test('reason order: a boundary event and two leaving flows give the boundary reason', () => {
    const m = bestellung({ nodes: [timer], edges: [{ source: 'tb', target: 'end' }, { source: 'pruefen', target: 'end' }] });
    const r = reduce(m, BEST_CAT, { steps: ['pruefen'] });
    expect(r.hints).toEqual([h22('Step "Auftrag prüfen" (pruefen) stays visible: a boundary event is attached to it.', 'pruefen')]);
  });

  test('two leaving flows', () => {
    const r = reduce(bestellung({ edges: [{ source: 'rueck', target: 'end' }] }), BEST_CAT, { steps: ['rueck'] });
    expect(r.hints).toEqual([h22('Step "Lieferant klären" (rueck) stays visible: 2 sequence flows leave it.', 'rueck')]);
    expect(r.notDrawn).toEqual(new Set());
  });

  test('a self-loop would arise', () => {
    const r = reduce(bestellung({ edges: [{ source: 'zahlen', target: 'rueck' }] }), BEST_CAT, { steps: ['rueck'] });
    expect(r.hints).toEqual([h22('Step "Lieferant klären" (rueck) stays visible: hiding it would make a flow from "zahlen" to itself.', 'rueck')]);
    expect(edgesOf(r.lc)).toEqual(edgesOf(r.full));
  });

  test('the leaving flow has a label', () => {
    const m = bestellung({ edit: (x) => { x.edges[1].label = 'geprüft'; } });
    const r = reduce(m, BEST_CAT, { steps: ['pruefen'] });
    expect(r.hints).toEqual([
      h22('Step "Auftrag prüfen" (pruefen) stays visible: its leaving flow "flow_pruefen_gw" has a label, a condition or a default mark.', 'pruefen'),
    ]);
  });

  test('no sequence flow enters or leaves it', () => {
    const m = bestellung({ nodes: [task('lose', 'Akte ablegen', 'zahlung'), task('tail', 'Beleg drucken', 'zahlung')], edges: [{ source: 'zahlen', target: 'tail' }] });
    const r = reduce(m, BEST_CAT, { steps: ['lose', 'tail'] });
    expect(r.hints).toEqual([
      h22('Step "Akte ablegen" (lose) stays visible: no sequence flow enters it.', 'lose'),
      h22('Step "Beleg drucken" (tail) stays visible: no sequence flow leaves it.', 'tail'),
    ]);
  });
});

describe('joins, event-based gateways, link events and containers', () => {
  // order handling: a parallel split, an exclusive choice, a join
  const parallelModel = (joinType) => v2('Process_Ship', 'Ship order', [
    { id: 'start', type: 'startEvent', name: 'Order paid' },
    { id: 'split', type: 'parallelGateway' },
    { id: 'gx', type: 'exclusiveGateway', name: 'Express order?' },
    task('a', 'Pack parcel', 'clerk'),
    task('b', 'Pack pallet', 'clerk'),
    { id: 'v', type: 'serviceTask', name: 'Print label' },
    task('c', 'Write invoice', 'teamlead'),
    { id: 'j', type: joinType },
    { id: 'end', type: 'endEvent', name: 'Order shipped' },
  ], [['start', 'split'], ['split', 'gx'], ['gx', 'a', { label: 'yes' }], ['gx', 'b', { label: 'no' }], ['a', 'v'], ['b', 'v'], ['v', 'j'], ['split', 'c'], ['c', 'j'], ['j', 'end']]);

  test('hiding before a parallel join: the step stays visible', () => {
    const r = reduce(parallelModel('parallelGateway'), AUTO_CAT, { steps: ['v'] });
    expect(r.hints).toEqual([h22('Step "Print label" (v) stays visible: hiding it would lead 2 flows into the parallel gateway "j".', 'v')]);
    expect(r.lc.edges).toEqual(r.full.edges);
    expect(r.notDrawn).toEqual(new Set());
  });

  test('hiding before an exclusive merge: the step is hidden', () => {
    const r = reduce(parallelModel('exclusiveGateway'), AUTO_CAT, { steps: ['v'] });
    expect(r.hints).toEqual([]);
    expect(r.notDrawn).toEqual(new Set(['v']));
    expect(edgesOf(r.lc)).toContainEqual(['flow_a_v', 'a', 'j']);
    expect(edgesOf(r.lc)).toContainEqual(['flow_b_v', 'b', 'j']);
    expect(bridged(r.lc)).toEqual(['flow_a_v', 'flow_b_v']);
  });

  // room booking: an offer answered by acceptance or timeout
  const bookingModel = v2('Process_Booking', 'Book room', [
    { id: 'start', type: 'startEvent', name: 'Request received' },
    { id: 'offer', type: 'sendTask', name: 'Send offer', assignments: [{ type: 'D', actor: 'clerk' }] },
    { id: 'eb', type: 'eventBasedGateway' },
    { id: 'acc', type: 'receiveTask', name: 'Receive acceptance' },
    task('book', 'Book room', 'clerk'),
    { id: 'e1', type: 'endEvent', name: 'Room booked' },
    { id: 'tm', type: 'intermediateCatchEvent', marker: 'timer', name: 'Three days passed' },
    task('rel', 'Release room', 'clerk'),
    { id: 'e2', type: 'endEvent', name: 'Room released' },
  ], [['start', 'offer'], ['offer', 'eb'], ['eb', 'acc'], ['acc', 'book'], ['book', 'e1'], ['eb', 'tm'], ['tm', 'rel'], ['rel', 'e2']]);

  test('the targets of an event-based gateway stay', () => {
    const a = reduce(bookingModel, AUTO_CAT, { automatic: true });
    expect(a.hints).toEqual([h22('Step "Receive acceptance" (acc) stays visible: it follows the event-based gateway "eb".', 'acc')]);
    expect(a.lc.edges).toEqual(a.full.edges);
    const t = reduce(bookingModel, AUTO_CAT, { types: ['intermediateCatchEvent'] });
    expect(t.hints).toEqual([h22('Step "Three days passed" (tm) stays visible: it follows the event-based gateway "eb".', 'tm')]);
  });

  // library: a link event pair
  const linkModel = v2('Process_Lending', 'Lend book', [
    { id: 'start', type: 'startEvent', name: 'Reader at desk' },
    task('chk', 'Check card', 'clerk'),
    { id: 'gw', type: 'exclusiveGateway', name: 'Card valid?' },
    task('lend', 'Lend book', 'clerk'),
    { id: 'e1', type: 'endEvent', name: 'Book lent' },
    { id: 'lt', type: 'intermediateThrowEvent', marker: 'link', name: 'Renew card' },
    { id: 'lc', type: 'intermediateCatchEvent', marker: 'link', name: 'Renew card' },
    task('renew', 'Issue new card', 'clerk'),
    { id: 'e2', type: 'endEvent', name: 'Card renewed' },
  ], [['start', 'chk'], ['chk', 'gw'], ['gw', 'lend', { label: 'yes' }], ['lend', 'e1'], ['gw', 'lt', { label: 'no' }], ['lc', 'renew'], ['renew', 'e2']]);

  test('link events: never hidden; a property selector skips them silently', () => {
    const byId = reduce(linkModel, AUTO_CAT, { steps: ['lt'] });
    expect(byId.hints).toEqual([h22('Step "Renew card" (lt) stays visible: a link event is never hidden.', 'lt')]);
    const byType = reduce(linkModel, AUTO_CAT, { types: ['intermediateThrowEvent', 'intermediateCatchEvent'] });
    expect(byType.hints).toEqual([]);
    expect(byType.lc).toEqual(byType.full);
  });

  test('link events: checkReduction reads link pairs as edges', () => {
    const { lc } = formed(linkModel, AUTO_CAT);
    const lacking = copy(lc);
    lacking.edges = lacking.edges.filter((e) => e.id !== 'flow_lc_renew');
    expect(() => checkReduction(lc, lacking, new Set())).toThrow('reduceView internal error:');
    // the pair alone: with the catch renamed, start no longer reaches renew
    const unpaired = copy(lc);
    unpaired.nodes.find((n) => n.id === 'lc').name = 'Other link';
    expect(() => checkReduction(lc, unpaired, new Set())).toThrow('reduceView internal error:');
    expect(() => checkReduction(lc, copy(lc), new Set())).not.toThrow();
  });

  // order handling: a carrier pool sends a message into an expanded subprocess
  const deliveryModel = {
    $schemaVersion: '2.0', language: 'en',
    pools: [{
      id: 'Pool_Order', name: 'Order desk',
      nodes: [
        { id: 'start', type: 'startEvent', name: 'Goods arrived' },
        {
          id: 'chkdel', type: 'subProcess', name: 'Check delivery', isExpanded: true, assignments: [{ type: 'D', actor: 'clerk' }],
          nodes: [
            { id: 'cs', type: 'startEvent', name: 'Check started' },
            { id: 'r', type: 'receiveTask', name: 'Receive delivery note' },
            { id: 'c2', type: 'userTask', name: 'Compare items' },
            { id: 'ce', type: 'endEvent', name: 'Check done' },
          ],
          edges: flows([['cs', 'r'], ['r', 'c2'], ['c2', 'ce']]),
        },
        { id: 'end', type: 'endEvent', name: 'Goods stored' },
      ],
      edges: flows([['start', 'chkdel'], ['chkdel', 'end']]),
    }],
    collapsedPools: [{ id: 'P_Carrier', name: 'Carrier' }],
    messageFlows: [{ id: 'm', source: 'P_Carrier', target: 'r' }],
  };

  test('a subprocess is never hidden; a step inside it is, and its message flow moves to the pool', () => {
    const sp = reduce(deliveryModel, AUTO_CAT, { steps: ['chkdel'] });
    expect(sp.hints).toEqual([h22('[Order desk] Step "Check delivery" (chkdel) stays visible: a subprocess is never hidden.', 'chkdel')]);
    expect(sp.lc).toEqual(sp.full);
    const r = reduce(deliveryModel, AUTO_CAT, { steps: ['r'] });
    const inner = r.lc.pools[0].nodes.find((n) => n.id === 'chkdel');
    expect(edgesOf(inner)).toEqual([['flow_cs_r', 'cs', 'c2'], ['flow_c2_ce', 'c2', 'ce']]);
    expect(r.lc.messageFlows).toEqual([{ id: 'm', source: 'P_Carrier', target: 'Pool_Order' }]);
    expect(r.hints).toEqual([
      { code: 'H23', message: '[Order desk] Message flow "m" of step "r", which is not drawn, now ends at "Pool_Order".', elements: ['m', 'r', 'Pool_Order'] },
    ]);
    expect(r.hidden).toEqual(new Map([['Pool_Order', ['r']]]));
    expect(r.moved).toEqual(new Map([['m', { target: ['cs', 'c2'] }]]));
    expect(edgesOf(r.lc.pools[0])).toEqual(edgesOf(r.full.pools[0]));
  });

  // event subprocess and compensation, order handling
  const esc = v2('Process_Cancel', 'Take order', [
    { id: 'start', type: 'startEvent', name: 'Order received' },
    task('take', 'Take order', 'clerk'),
    { id: 'bc', type: 'boundaryEvent', marker: 'compensation', name: 'Undo order', attachedTo: 'take' },
    { id: 'comp', type: 'serviceTask', name: 'Cancel reservation', isCompensation: true },
    { id: 'end', type: 'endEvent', name: 'Order taken' },
    {
      id: 'esp', type: 'subProcess', name: 'Handle cancellation', isEventSubProcess: true, isExpanded: true,
      nodes: [
        { id: 'es', type: 'startEvent', marker: 'message', name: 'Cancellation received' },
        { id: 'n', type: 'serviceTask', name: 'Note cancellation' },
        task('x', 'Stop order', 'clerk'),
        { id: 'ee', type: 'endEvent', name: 'Order stopped' },
      ],
      edges: flows([['es', 'n'], ['n', 'x'], ['x', 'ee']]),
    },
  ], [['start', 'take'], ['take', 'end']], { associations: [{ id: 'as_comp', source: 'bc', target: 'comp', directed: true }] });

  test('an event subprocess and a compensation activity are never hidden', () => {
    expect(reduce(esc, AUTO_CAT, { steps: ['esp'] }).hints)
      .toEqual([h22('Step "Handle cancellation" (esp) stays visible: a subprocess is never hidden.', 'esp')]);
    expect(reduce(esc, AUTO_CAT, { steps: ['comp'] }).hints)
      .toEqual([h22('Step "Cancel reservation" (comp) stays visible: a compensation activity is never hidden.', 'comp')]);
    const t = reduce(esc, AUTO_CAT, { types: ['serviceTask'] });
    expect(t.hints).toEqual([]);
    expect(t.notDrawn).toEqual(new Set(['n']));
    expect(findNode(t.lc, 'comp')).toBeDefined();
  });

  test('a step inside an event subprocess is hidden; the rest of it is unchanged', () => {
    const r = reduce(esc, AUTO_CAT, { steps: ['n'] });
    const esp = findNode(r.lc, 'esp');
    expect(edgesOf(esp)).toEqual([['flow_es_n', 'es', 'x'], ['flow_x_ee', 'x', 'ee']]);
    expect(idsOf(esp)).toEqual(['es', 'x', 'ee']);
    const { nodes: _n, edges: _e, ...rest } = esp;
    const { nodes: _fn, edges: _fe, ...fullRest } = findNode(r.full, 'esp');
    expect(rest).toEqual(fullRest);
    expect(r.hints).toEqual([]);
  });

  test('inside a collapsed subprocess: by id only, never by property', () => {
    const m = v2('Process_Store', 'Store goods', [
      { id: 'start', type: 'startEvent', name: 'Goods arrived' },
      {
        id: 'sp', type: 'subProcess', name: 'Store goods', assignments: [{ type: 'D', actor: 'clerk' }],
        nodes: [
          { id: 'ss', type: 'startEvent', name: 'Storing started' },
          { id: 'k', type: 'serviceTask', name: 'Book stock' },
          { id: 'se', type: 'endEvent', name: 'Goods stored' },
        ],
        edges: flows([['ss', 'k'], ['k', 'se']]),
      },
      { id: 'end', type: 'endEvent', name: 'Done' },
    ], [['start', 'sp'], ['sp', 'end']]);
    expect(reduce(m, AUTO_CAT, { steps: ['k'] }).hints)
      .toEqual([h22('Step "Book stock" (k) stays visible: it is inside the collapsed subprocess "sp".', 'k')]);
    const t = reduce(m, AUTO_CAT, { automatic: true });
    expect(t.hints).toEqual([]);
    expect(t.lc).toEqual(t.full);
  });

  test('inside nested subprocesses: the nearest collapsed one is named', () => {
    const nest = (outer, inner) => v2('Process_Store', 'Store goods', [
      { id: 'start', type: 'startEvent', name: 'Goods arrived' },
      {
        id: 'A', type: 'subProcess', name: 'Store goods', assignments: [{ type: 'D', actor: 'clerk' }], ...outer,
        nodes: [
          { id: 'as', type: 'startEvent', name: 'Storing started' },
          {
            id: 'B', type: 'subProcess', name: 'Book stock', ...inner,
            nodes: [
              { id: 'bs', type: 'startEvent', name: 'Booking started' },
              { id: 'x', type: 'serviceTask', name: 'Update stock' },
              { id: 'be', type: 'endEvent', name: 'Stock booked' },
            ],
            edges: flows([['bs', 'x'], ['x', 'be']]),
          },
          { id: 'ae', type: 'endEvent', name: 'Goods stored' },
        ],
        edges: flows([['as', 'B'], ['B', 'ae']]),
      },
      { id: 'end', type: 'endEvent', name: 'Done' },
    ], [['start', 'A'], ['A', 'end']]);
    expect(reduce(nest({}, {}), AUTO_CAT, { steps: ['x'] }).hints)
      .toEqual([h22('Step "Update stock" (x) stays visible: it is inside the collapsed subprocess "B".', 'x')]);
    expect(reduce(nest({}, { isExpanded: true }), AUTO_CAT, { steps: ['x'] }).hints)
      .toEqual([h22('Step "Update stock" (x) stays visible: it is inside the collapsed subprocess "A".', 'x')]);
  });

  test('nested: an automatic step inside an expanded subprocess, the top level unchanged', () => {
    const m = v2('Process_Pick', 'Pick order', [
      { id: 'start', type: 'startEvent', name: 'Order released' },
      {
        id: 'sp', type: 'subProcess', name: 'Pick items', isExpanded: true, assignments: [{ type: 'D', actor: 'clerk' }],
        nodes: [
          { id: 'cs', type: 'startEvent', name: 'Picking started' },
          { id: 'c1', type: 'serviceTask', name: 'Print pick list' },
          task('c2', 'Pick items', 'clerk'),
          { id: 'ce', type: 'endEvent', name: 'Items picked' },
        ],
        edges: flows([['cs', 'c1'], ['c1', 'c2'], ['c2', 'ce']]),
      },
      { id: 'end', type: 'endEvent', name: 'Order picked' },
    ], [['start', 'sp'], ['sp', 'end']]);
    const r = reduce(m, AUTO_CAT, { automatic: true });
    const sp = findNode(r.lc, 'sp');
    expect(edgesOf(sp)).toEqual([['flow_cs_c1', 'cs', 'c2'], ['flow_c2_ce', 'c2', 'ce']]);
    expect(edgesOf(r.lc)).toEqual(edgesOf(r.full));
    expect(idsOf(r.lc)).toEqual(idsOf(r.full));
    expect(r.hidden).toEqual(new Map([['Process_Pick', ['c1']]]));
  });

  test('a loop body (library): the bridged flow keeps the loop', () => {
    const m = v2('Process_Return', 'Return books', [
      { id: 'start', type: 'startEvent', name: 'Reader returns books' },
      { id: 'm', type: 'exclusiveGateway' },
      task('w', 'Scan book', 'clerk'),
      task('v', 'Check due date', 'clerk'),
      { id: 'q', type: 'exclusiveGateway', name: 'More books?' },
      { id: 'end', type: 'endEvent', name: 'Books returned' },
    ], [['start', 'm'], ['m', 'w'], ['w', 'v'], ['v', 'q'], ['q', 'm', { label: 'yes' }], ['q', 'end', { label: 'no' }]]);
    const r = reduce(m, AUTO_CAT, { steps: ['v'] });
    expect(edgesOf(r.lc)).toContainEqual(['flow_w_v', 'w', 'q']);
    expect(bridged(r.lc)).toEqual(['flow_w_v']);
    expect(r.hints).toEqual([]);
  });
});

describe('moved message flows: the drawn neighbours of the hidden step', () => {
  // room booking: the guest is told twice, the second step listed before the first
  const roomModel = () => ({
    $schemaVersion: '2.0', language: 'en',
    pools: [{
      id: 'Pool_Room', name: 'Room booking',
      nodes: [
        { id: 'start', type: 'startEvent', name: 'Request received' },
        task('check', 'Check request', 'clerk'),
        { id: 'key', type: 'sendTask', name: 'Send key code' },
        { id: 'conf', type: 'sendTask', name: 'Send confirmation' },
        { id: 'pay', type: 'receiveTask', name: 'Receive payment' },
        task('prep', 'Prepare room', 'clerk'),
        { id: 'end', type: 'endEvent', name: 'Room ready' },
      ],
      edges: flows([['start', 'check'], ['check', 'conf'], ['conf', 'key'], ['key', 'pay'], ['pay', 'prep'], ['prep', 'end']]),
    }],
    collapsedPools: [{ id: 'P_Guest', name: 'Guest' }],
    messageFlows: [
      { id: 'm_conf', name: 'Confirmation', source: 'conf', target: 'P_Guest' },
      { id: 'm_key', name: 'Key code', source: 'key', target: 'P_Guest' },
      { id: 'm_pay', name: 'Payment', source: 'P_Guest', target: 'pay' },
    ],
  });

  test('a chain of hidden steps: every moved end names the drawn predecessor and successor', () => {
    const r = reduce(roomModel(), AUTO_CAT, { steps: ['key', 'conf', 'pay'] });
    expect(r.notDrawn).toEqual(new Set(['key', 'conf', 'pay']));
    expect(r.moved).toEqual(new Map([
      ['m_conf', { source: ['check', 'prep'] }],
      ['m_key', { source: ['check', 'prep'] }],
      ['m_pay', { target: ['check', 'prep'] }],
    ]));
  });

  test('the same with the hidden steps listed in flow order: a successor two hidden steps on', () => {
    const m = roomModel();
    const at = (id) => m.pools[0].nodes.findIndex((n) => n.id === id);
    m.pools[0].nodes.splice(at('key'), 1);
    m.pools[0].nodes.splice(at('conf') + 1, 0, { id: 'key', type: 'sendTask', name: 'Send key code' });
    expect(m.pools[0].nodes.map((n) => n.id)).toEqual(['start', 'check', 'conf', 'key', 'pay', 'prep', 'end']);
    const r = reduce(m, AUTO_CAT, { steps: ['key', 'conf', 'pay'] });
    expect(r.moved).toEqual(new Map([
      ['m_conf', { source: ['check', 'prep'] }],
      ['m_key', { source: ['check', 'prep'] }],
      ['m_pay', { target: ['check', 'prep'] }],
    ]));
  });

  test('only the hidden step\'s flow moves; a flow of a drawn step keeps its step', () => {
    const r = reduce(roomModel(), AUTO_CAT, { steps: ['pay'] });
    expect(r.moved).toEqual(new Map([['m_pay', { target: ['key', 'prep'] }]]));
    expect(r.lc.messageFlows.find((m) => m.id === 'm_key')).toMatchObject({ source: 'key', target: 'P_Guest' });
  });

  test('nothing hidden: no moved flow', () => {
    expect(reduce(roomModel(), AUTO_CAT, { steps: ['nope'] }).moved).toEqual(new Map());
    const { lc, resolved } = formed(roomModel(), AUTO_CAT);
    expect(reduceView(lc, resolved).moved).toEqual(new Map());
  });
});

describe('artefacts', () => {
  test('an annotation of the hidden step only goes with it (H23)', () => {
    const m = bestellung({ nodes: [{ id: 'note', type: 'textAnnotation', name: 'Lieferant anrufen' }], associations: [{ id: 'as_note', source: 'note', target: 'rueck' }] });
    const r = reduce(m, BEST_CAT, { steps: ['rueck'] });
    expect(findNode(r.lc, 'note')).toBeUndefined();
    expect(r.lc.associations ?? []).toEqual([]);
    expect(r.hints).toEqual([
      { code: 'H23', message: 'Text annotation "note" belonged only to step "rueck", which is not drawn; it is left out.', elements: ['note', 'rueck'] },
      H24_GW,
    ]);
  });

  test('an annotation of two steps keeps the drawn one and moves to its lane', () => {
    const m = bestellung({
      nodes: [{ id: 'note', type: 'textAnnotation', name: 'Rechnung prüfen' }],
      associations: [{ id: 'as_rueck', source: 'note', target: 'rueck' }, { id: 'as_zahlen', source: 'note', target: 'zahlen' }],
    });
    const { lc } = formed(m, BEST_CAT);
    expect(findNode(lc, 'note').lane).toBe('L.Process_Bestellung.leitung');
    const r = reduce(m, BEST_CAT, { steps: ['rueck'] });
    expect(findNode(r.lc, 'note').lane).toBe('L.Process_Bestellung.zahlung');
    expect(r.lc.associations).toEqual([{ id: 'as_zahlen', source: 'note', target: 'zahlen' }]);
    expect(r.hints).toEqual([H24_GW]);
  });
});

describe('checkReduction', () => {
  test('throws on an edge to a missing node', () => {
    const { lc } = formed(BEST, BEST_CAT);
    const broken = copy(lc);
    broken.edges.find((e) => e.id === 'flow_zahlen_end').target = 'nirgends';
    expect(() => checkReduction(lc, broken, new Set())).toThrow('reduceView internal error:');
  });

  test('throws on a result that adds a path between two drawn nodes', () => {
    const { lc } = formed(BEST, BEST_CAT);
    const more = copy(lc);
    more.edges.push({ id: 'extra', source: 'zahlen', target: 'pruefen' });
    expect(() => checkReduction(lc, more, new Set())).toThrow('reduceView internal error:');
  });

  test('throws on a self-loop, a dangling message flow and a lane that is gone', () => {
    const { lc } = formed(BEST, BEST_CAT);
    const loop = copy(lc);
    loop.edges.find((e) => e.id === 'flow_rueck_zahlen').target = 'rueck';
    expect(() => checkReduction(lc, loop, new Set())).toThrow('reduceView internal error:');
    const lane = copy(lc);
    lane.lanes = lane.lanes.filter((l) => l.id !== 'L.Process_Bestellung.leitung');
    expect(() => checkReduction(lc, lane, new Set())).toThrow('reduceView internal error:');
    const hub = formed(HUB, HUB_CAT).lc;
    const mf = copy(hub);
    mf.messageFlows[0].source = 'gone';
    expect(() => checkReduction(hub, mf, new Set())).toThrow('reduceView internal error:');
  });
});

describe('purity', () => {
  const deepFreeze = (v) => {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) {
      Object.freeze(v);
      for (const x of Object.values(v)) deepFreeze(x);
    }
    return v;
  };

  test('deep-frozen inputs are not changed', () => {
    for (const [model, catalog, hide] of [
      [BEST, BEST_CAT, { steps: ['rueck'] }],
      [HUB, HUB_CAT, { steps: ['b', 'c'] }],
      [DATA, DATA_CAT, { steps: ['pruefen'], automatic: true }],
    ]) {
      const { lc, resolved } = formed(model, catalog);
      const before = JSON.stringify(lc);
      deepFreeze(lc);
      deepFreeze(resolved);
      expect(() => reduceView(lc, resolved, { hide })).not.toThrow();
      expect(JSON.stringify(lc)).toBe(before);
    }
  });

  test('without hide nothing changes', () => {
    const { lc, resolved } = formed(BEST, BEST_CAT);
    const r = reduceView(lc, resolved);
    expect(r.lc).toEqual(lc);
    expect(r.hints).toEqual([]);
    expect(r.notDrawn.size + r.prunedLanes.size + r.hidden.size).toBe(0);
  });

  test('flow ids are kept, only the dropped ones go', () => {
    const r = reduce(AUTO, AUTO_CAT, { automatic: true });
    expect(flowIds(r.lc)).toEqual(flowIds(r.full).filter((id) => id !== 'flow_register_check' && id !== 'flow_send_file'));
  });
});
