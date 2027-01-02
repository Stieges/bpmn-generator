/** Library processes around one subprocess, and one defect per rule that checks the inside of it. */
export const node = (id, type, name = '', more = {}) => ({ id, type, name, ...more });
/** Flows along the ids, `a→b→c`. */
export const flows = (...ids) => ids.slice(1).map((id, i) => ({ id: `f_${ids[i]}_${id}`, source: ids[i], target: id }));

/** A level without findings: a decision, a boundary event, a pair of link events. */
export const cleanLevel = () => ({
  nodes: [
    node('a', 'startEvent', 'Preparation started'), node('check', 'userTask', 'Check book'),
    node('g', 'exclusiveGateway', 'Book damaged?'), node('repair', 'userTask', 'Repair book'), node('label', 'userTask', 'Label book'),
    node('m', 'exclusiveGateway', '', { has_join: true }), node('late', 'boundaryEvent', 'Time expired', { marker: 'timer', attachedTo: 'check' }),
    node('notice', 'userTask', 'Send notice'), node('out', 'intermediateThrowEvent', 'Shelf', { marker: 'link' }),
    node('in', 'intermediateCatchEvent', 'Shelf', { marker: 'link' }), node('z', 'endEvent', 'Book prepared'), node('stop', 'endEvent', 'Preparation stopped'),
  ],
  edges: [
    ...flows('a', 'check', 'g'), { ...flows('g', 'repair')[0], label: 'Yes' }, { ...flows('g', 'label')[0], label: 'No' },
    ...flows('repair', 'm'), ...flows('label', 'm', 'out'), ...flows('in', 'z'), ...flows('late', 'notice', 'stop'),
  ],
});

const at = (level, id) => level.nodes.find((n) => n.id === id);
const flow = (level, source, target) => level.edges.find((e) => e.source === source && e.target === target);
const cut = (level, source, target) => { level.edges = level.edges.filter((e) => e !== flow(level, source, target)); };
/** Without start events, without end events: what leads from or to them goes as well. */
export const without = (level, type) => {
  const gone = new Set(level.nodes.filter((n) => n.type === type).map((n) => n.id));
  level.nodes = level.nodes.filter((n) => !gone.has(n.id));
  level.edges = level.edges.filter((e) => !gone.has(e.source) && !gone.has(e.target));
  return level;
};

const SPLIT = (type) => (l) => { Object.assign(at(l, 'g'), { type }); Object.assign(at(l, 'm'), { type: 'parallelGateway' }); };
/** Rule, what is broken, how, and the text of the finding behind its prefix. */
export const DEFECTS = [
  ['S04', 'a step no flow reaches', (l) => { l.nodes.push(node('x', 'userTask', 'Note damage')); l.edges.push(...flows('x', 'm')); },
    'Node "x" (Note damage) has no incoming flow — nothing reaches it, so it and everything downstream of it is dead.'],
  ['S04', 'a link catch event without a partner', (l) => { at(l, 'out').name = 'Desk'; l.edges.push(...flows('out', 'z')); },
    'Link catch event "in" (Shelf) has no incoming flow and no link throw event with link name "Shelf" on its level — nothing reaches it, so it and everything downstream of it is dead.'],
  ['S05', 'a deadlock after an exclusive split', SPLIT('exclusiveGateway'), /^Deadlock: XOR-split "g" feeds AND-join "m"/],
  ['S05', 'a deadlock after a boundary event', (l) => { at(l, 'm').type = 'parallelGateway'; at(l, 'g').type = 'parallelGateway'; cut(l, 'notice', 'stop'); l.edges.push(...flows('notice', 'm')); },
    /^Deadlock: interrupting boundary event "late" on "check" feeds AND-join "m"/],
  ['S06', 'a deadlock after an inclusive split', SPLIT('inclusiveGateway'), /^Deadlock: Inclusive-split "g" feeds AND-join "m"/],
  ['S07', 'a path that breaks off', (l) => { cut(l, 'repair', 'm'); }, 'Node "repair" has no outgoing flow — path may not terminate.'],
  ['S07', 'a link throw event without a partner', (l) => { at(l, 'in').name = 'Desk'; l.edges.push({ ...flows('g', 'in')[0], label: 'Desk', isDefault: true }); },
    'Link throw event "out" has no outgoing flow and no link catch event with link name "Shelf" on its level — path may not terminate.'],
  ['S08', 'a boundary path that runs in a circle', (l) => { l.nodes.push(node('again', 'userTask', 'Repeat notice')); cut(l, 'notice', 'stop'); l.edges.push(...flows('notice', 'again', 'notice'), ...flows('in', 'stop')); },
    'Boundary event "late" path does not reach an endEvent.'],
  ['S11', 'a flow into nothing', (l) => { l.edges.push({ id: 'lost', source: 'repair', target: 'gone' }); }, 'Edge "lost" unknown target: "gone"'],
  ['M02', 'a decision that is no question', (l) => { at(l, 'g').name = 'Damage'; }, 'XOR gateway "g" should be a question (e.g. "Antrag gültig?").'],
  ['M03', 'a label after a merge', (l) => { flow(l, 'm', 'out').label = 'Next'; }, 'Converging gateway "m" has labeled outgoing edge "Next" — labels belong on diverging gateways.'],
  ['M04', 'an exit without a label', (l) => { delete flow(l, 'g', 'repair').label; }, 'Edge "f_g_repair" from XOR gateway "g" missing label.'],
  ['M07', 'an inclusive gateway', (l) => { at(l, 'g').type = 'inclusiveGateway'; at(l, 'm').type = 'exclusiveGateway'; }, 'Inclusive (OR) gateway "g" (Book damaged?) — OR-Gateways are error-prone, prefer XOR or AND.'],
  ['M08', 'three exits and no default', (l) => { l.edges.push({ ...flows('g', 'm')[0], label: 'Unclear' }); }, 'XOR gateway "g" (Book damaged?) has 3 outgoing flows but no default flow.'],
];

export const sub = (level, more = {}) => ({ id: 'prepare', type: 'subProcess', name: 'Book preparation', ...level, ...more });
/** A process around `box`; an event subprocess stands beside the flow. */
export const lending = (box, more = {}) => ({
  id: 'lending', name: 'Lend book', language: 'en',
  nodes: [node('start', 'startEvent', 'Request received'), box, node('hand', 'userTask', 'Hand over book'), node('end', 'endEvent', 'Book lent')],
  edges: box.isEventSubProcess ? flows('start', 'hand', 'end') : flows('start', box.id, 'hand', 'end'),
  ...more,
});
/** The same as the only pool of a collaboration. */
export const pooled = (model, more = {}) => {
  const { language, id, ...process } = model;
  return { language, pools: [{ id, ...process }], ...more };
};

/** Every kind of subprocess, as `level → model`, with the prefix of a finding in it. */
export const KINDS = [
  ['expanded', (l) => lending(sub(l, { isExpanded: true })), '[SubProcess "Book preparation"] '],
  ['collapsed with content', (l) => lending(sub(l)), '[SubProcess "Book preparation"] '],
  ['nested, both expanded', (l) => lending(sub({ nodes: [node('o_s', 'startEvent', 'Day started'), sub(l, { id: 'inner', name: 'Book repair', isExpanded: true }), node('o_e', 'endEvent', 'Day ended')],
    edges: flows('o_s', 'inner', 'o_e') }, { isExpanded: true })), '[SubProcess "Book preparation" > "Book repair"] '],
  ['expanded in a collapsed one', (l) => lending(sub({ nodes: [sub(l, { id: 'inner', name: 'Book repair', isExpanded: true })], edges: [] })), '[SubProcess "Book preparation" > "Book repair"] '],
  ['event subprocess', (l) => { const s = l.nodes.find((n) => n.type === 'startEvent'); if (s) s.marker = 'message'; return lending(sub(l, { isExpanded: true, isEventSubProcess: true })); }, '[SubProcess "Book preparation"] '],
  ['transaction', (l) => lending(sub(l, { type: 'transaction', isExpanded: true })), '[SubProcess "Book preparation"] '],
];
