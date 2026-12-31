/**
 * Small models in which every id is a slot (`@name`), and the names of Object.prototype to put there.
 * A slot is filled with such a name and, as the yardstick, with an ordinary id of the same length: the
 * outputs are the same but for the id.
 */
export const PROTOTYPE_NAMES = ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'];

/** An ordinary id of the same length that sorts to the same place. */
export const twinOf = (name) => (name === '__proto__' ? '__prota__' : `${name.slice(0, -1)}q`);

/** The slots of a model, without the `@`. */
export const slotsOf = (model) => [...new Set([...JSON.stringify(model).matchAll(/"@(\w+)"/g)].map((m) => m[1]))];

/** The model with `ids[slot]` in its slots, every other slot under its own name. */
export const fill = (model, ids = {}) =>
  JSON.parse(JSON.stringify(model).replace(/"@(\w+)"/g, (_, slot) => JSON.stringify(Object.hasOwn(ids, slot) ? ids[slot] : slot)));

const flow = (id, source, target, more = {}) => ({ id, source, target, ...more });

/** One process without pools: its own id, a lane, a loop back. */
export const PROCESS = {
  id: '@process', name: 'Library loan', lanes: [{ id: '@lane', name: 'Desk' }, { id: 'back', name: 'Stacks' }],
  nodes: [
    { id: 'start', type: 'startEvent', name: 'Request received', lane: '@lane' },
    { id: '@task', type: 'userTask', name: 'Check request', lane: '@lane' },
    { id: '@gateway', type: 'exclusiveGateway', name: 'Complete?', lane: '@lane' },
    { id: 'fetch', type: 'userTask', name: 'Fetch book', lane: 'back' },
    { id: '@end', type: 'endEvent', name: 'Book lent', lane: '@lane' },
  ],
  edges: [
    flow('@edge', 'start', '@task'), flow('f2', '@task', '@gateway'), flow('@loop', '@gateway', '@task', { label: 'no' }),
    flow('@labelled', '@gateway', 'fetch', { label: 'yes', isDefault: true }), flow('f5', 'fetch', '@end'),
  ],
};

/** Two pools and a black box: messages, a subprocess, a boundary event, data, a note, nested lanes, a decision. */
export const COLLABORATION = {
  definitions: [{ id: '@message', type: 'message', name: 'Request' }],
  pools: [
    {
      id: '@pool', name: 'Library',
      lanes: [{ id: '@parentLane', name: 'House', children: [{ id: '@childLane', name: 'Desk' }, { id: 'plan', name: 'Planning' }] }],
      nodes: [
        { id: 'in', type: 'startEvent', marker: 'message', messageRef: '@message', name: 'Request received', lane: '@childLane' },
        { id: '@rule', type: 'businessRuleTask', name: 'Choose room', lane: 'plan', decisionRef: '@decision' },
        { id: 'split', type: 'exclusiveGateway', name: 'Which room?', lane: 'plan' },
        { id: '@branch', type: 'userTask', name: 'Prepare hall', lane: 'plan' },
        { id: 'small', type: 'userTask', name: 'Prepare cell', lane: 'plan' },
        { id: '@sub', type: 'subProcess', isExpanded: true, name: 'Set up seminar', lane: 'plan',
          nodes: [{ id: 'cs', type: 'startEvent', name: 'Begin' }, { id: '@child', type: 'userTask', name: 'Place chairs' }, { id: 'ce', type: 'endEvent', name: 'Done' }],
          edges: [flow('@childEdge', 'cs', '@child'), flow('ci', '@child', 'ce')] },
        { id: '@boundary', type: 'boundaryEvent', marker: 'timer', attachedTo: '@sub', name: 'Too late', lane: 'plan' },
        { id: 'join', type: 'exclusiveGateway', lane: 'plan' },
        { id: '@send', type: 'sendTask', name: 'Send answer', lane: '@childLane' },
        { id: 'late', type: 'endEvent', name: 'Booking lapsed', lane: 'plan' },
        { id: 'out', type: 'endEvent', name: 'Room booked', lane: '@childLane' },
        { id: '@data', type: 'dataObjectReference', name: 'Booking' },
        { id: '@note', type: 'textAnnotation', name: 'By phone only' },
      ],
      edges: [
        flow('a1', 'in', '@rule'), flow('a2', '@rule', 'split'), flow('@crossing', 'split', '@branch', { label: 'hall' }),
        flow('a4', 'split', 'small', { label: 'cell' }), flow('a5', 'split', '@sub', { label: 'seminar', isDefault: true }),
        flow('a6', '@branch', 'join'), flow('a7', 'small', 'join'), flow('a8', '@sub', 'join'), flow('a9', 'join', '@send'),
        flow('a10', '@send', 'out'), flow('a11', '@boundary', 'late'),
      ],
    },
    {
      id: 'reader', name: 'Reader',
      nodes: [
        { id: 'rs', type: 'startEvent', name: 'Room needed' }, { id: '@ask', type: 'sendTask', name: 'Send request' },
        { id: 'rr', type: 'receiveTask', name: 'Receive answer' }, { id: 're', type: 'endEvent', name: 'Answer known' },
      ],
      edges: [flow('b1', 'rs', '@ask'), flow('b2', '@ask', 'rr'), flow('b3', 'rr', 're')],
    },
  ],
  collapsedPools: [{ id: '@blackBox', name: 'Caretaker' }],
  messageFlows: [
    flow('@messageFlow', '@ask', 'in', { name: 'Request' }), flow('m2', '@send', 'rr', { name: 'Answer' }), flow('m3', '@branch', '@blackBox', { name: 'Hall in use' }),
  ],
  associations: [flow('@association', '@rule', '@data', { directed: true }), flow('n1', '@rule', '@note')],
};

/** Format 2.2: roles, units, systems and data from the catalogue. */
export const MODEL_V2 = {
  $schemaVersion: '2.2', id: '@process', name: 'Library loan',
  actors: [
    { id: '@unit', name: 'House', kind: 'unit' }, { id: '@role', name: 'Desk', kind: 'role', unit: '@unit' },
    { id: 'lead', name: 'Head of house', kind: 'role', unit: '@unit' },
  ],
  systems: [{ id: '@system', name: 'Loan system' }],
  data: [{ id: '@item', name: 'Loan record', kind: 'store' }],
  nodes: [
    { id: 'start', type: 'startEvent', name: 'Request received' },
    { id: '@task', type: 'userTask', name: 'Record loan', system: '@system', assignments: [{ type: 'D', actor: '@role' }], dataAccess: [{ data: '@item', access: 'write' }] },
    { id: '@approval', type: 'userTask', name: 'Approve loan', system: '@system', assignments: [{ type: 'D', actor: 'lead' }],
      dataAccess: [{ data: '@item', access: 'read' }], control: { type: 'approval', secures: ['@task'] } },
    { id: 'gw', type: 'exclusiveGateway', name: 'Approved?' },
    { id: '@end', type: 'endEvent', name: 'Loan approved' }, { id: 'no', type: 'endEvent', name: 'Loan refused' },
  ],
  edges: [flow('@edge', 'start', '@task'), flow('f2', '@task', '@approval'), flow('f3', '@approval', 'gw'),
    flow('f4', 'gw', '@end', { label: 'yes' }), flow('f5', 'gw', 'no', { label: 'no' })],
};

/** Every node class of the DRD, a decision table, a requirement of each kind. */
export const DECISION = {
  id: '@definitions', name: 'Room choice', namespace: 'http://example.org/rooms',
  nodes: [
    { id: '@input', type: 'inputData', name: 'Seats', typeRef: 'number' },
    { id: '@source', type: 'knowledgeSource', name: 'House rules' },
    { id: '@bkm', type: 'businessKnowledgeModel', name: 'Reserve', parameters: [{ name: 'seats', typeRef: 'number' }], body: 'seats + 2' },
    { id: '@decision', type: 'decision', name: 'Room', usingTask: '@usingTask', variable: 'room', typeRef: 'string',
      decisionTable: {
        id: '@table', hitPolicy: 'UNIQUE', inputs: [{ id: '@clause', label: 'Seats', expression: 'seats', typeRef: 'number' }],
        outputs: [{ id: '@output', name: 'room', typeRef: 'string' }],
        rules: [{ id: '@row', when: ['< 10'], then: ['"cell"'] }, { id: 'r2', when: ['>= 10'], then: ['"hall"'] }],
      } },
  ],
  requirements: [
    { id: '@requirement', type: 'information', source: '@input', target: '@decision' },
    { id: 'q2', type: 'authority', source: '@source', target: '@decision' },
    { id: 'q3', type: 'knowledge', source: '@bkm', target: '@decision' },
  ],
};
