/**
 * The band an expanded subprocess keeps free at its bottom for the artifacts it declares: notes under
 * different steps hang side by side and share it, only what is stacked under one step adds up.
 */
import { describe, test, expect } from '@jest/globals';
import { runPipeline } from './pipeline.js';
import { logicCoreToElk } from './layout.js';
import { artifactSize, edgeLabelBox } from './coordinates.js';
import { repairEdgeLabels } from './visual-refinement.js';
import { layoutClashes, addsClash } from './layout-clashes.js';
import { SHAPE, ARTIFACT_GAP } from './constants.js';
import { segmentEntersBox } from '../shared/geometry.js';

const flow = ([source, target]) => ({ id: `${source}-${target}`, source, target });
const link = (source, target) => ({ id: `${source}~${target}`, source, target });
const note = (id, name = 'By letter') => ({ id, type: 'textAnnotation', name });
const TALL = 'Only for members with a valid card, see desk rules, and ask again after thirty days at the latest';
const row = (n) => artifactSize(n).h + ARTIFACT_GAP;

/** "Copy requested" → "Find book" → "Print copy" → "Pack copy" → "Copy ready" in a subprocess, plus `extra`. */
const copying = (extra = []) => ({
  id: 'sub', type: 'subProcess', name: 'Prepare copy', isExpanded: true,
  nodes: [
    { id: 'in', type: 'startEvent', name: 'Copy requested' }, { id: 'find', type: 'userTask', name: 'Find book' },
    { id: 'print', type: 'userTask', name: 'Print copy' }, { id: 'pack', type: 'userTask', name: 'Pack copy' },
    { id: 'out', type: 'endEvent', name: 'Copy ready' }, ...extra,
  ],
  edges: [['in', 'find'], ['find', 'print'], ['print', 'pack'], ['pack', 'out']].map(flow),
});
const lending = (sub, associations = [], outside = []) => ({
  id: 'lending', name: 'Lending',
  nodes: [{ id: 'start', type: 'startEvent', name: 'Request received' }, sub, { id: 'end', type: 'endEvent', name: 'Request answered' }, ...outside],
  edges: [['start', 'sub'], ['sub', 'end']].map(flow),
  associations,
});
const elkNode = (g, id) => (g.id === id ? g : (g.children ?? []).map((c) => elkNode(c, id)).find(Boolean));
const reserveOf = (lc, id = 'sub') => elkNode(logicCoreToElk(JSON.parse(JSON.stringify(lc))), id)._artifactReserve;
const inside = (o, b) => b.x >= o.x && b.y >= o.y && b.x + b.w <= o.x + o.w && b.y + b.h <= o.y + o.h;
const meet = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const layout = async (lc) => {
  const { coordMap, diagnostics } = await runPipeline(JSON.parse(JSON.stringify(lc)));
  return { coords: coordMap.coords, findings: diagnostics.issues.filter((i) => /^DI0[36]/.test(i.code)) };
};
/** Every note inside `sub`, on no other shape. */
const expectClean = async (lc, ids) => {
  const { coords, findings } = await layout(lc);
  expect(findings).toEqual([]);
  for (const id of ids) {
    expect(inside(coords.sub, coords[id])).toBe(true);
    expect(Object.keys(coords).filter((other) => other !== id && other !== 'sub' && meet(coords[id], coords[other]))).toEqual([]);
  }
  return coords;
};

describe('the band of an expanded subprocess', () => {
  const notes = ['a', 'b', 'c'].map((id) => note(id));
  const apart = [link('a', 'find'), link('print', 'b'), link('c', 'pack')];

  test('notes under different steps share one row, whichever way the link points', async () => {
    const lc = lending(copying(notes), apart);
    expect(reserveOf(lc)).toBe(row(notes[0]));
    const three = await expectClean(lc, ['a', 'b', 'c']);
    const one = await expectClean(lending(copying([notes[0]]), [apart[0]]), ['a']);
    expect(three.sub.h).toBe(one.sub.h);
  });

  test('notes stacked under one step add up, the others share that room', async () => {
    const lc = lending(copying(notes), [link('a', 'print'), link('b', 'print'), link('c', 'pack')]);
    expect(reserveOf(lc)).toBe(2 * row(notes[0]));
    await expectClean(lc, ['a', 'b', 'c']);
  });

  test('the tallest stack counts, not the tallest note times the number of notes', async () => {
    const mixed = [note('a'), note('b', TALL), note('c')];
    expect(row(mixed[1])).toBeGreaterThan(row(mixed[0]));
    const lc = lending(copying(mixed), apart);
    expect(reserveOf(lc)).toBe(row(mixed[1]));
    await expectClean(lc, ['a', 'b', 'c']);
  });

  test('the first association of a note decides where it hangs', () => {
    expect(reserveOf(lending(copying(notes.slice(0, 2)), [link('a', 'find'), link('b', 'pack'), link('b', 'find')]))).toBe(row(notes[0]));
  });

  test('a boundary event hangs lower by half its height', async () => {
    const sub = copying([{ id: 'late', type: 'boundaryEvent', marker: 'timer', attachedTo: 'find', name: 'Late' },
      { id: 'gone', type: 'endEvent', name: 'Late' }, ...notes]);
    sub.edges.push(flow(['late', 'gone']));
    const lc = lending(sub, [link('a', 'late'), link('b', 'print'), link('c', 'pack')]);
    expect(reserveOf(lc)).toBe(row(notes[0]) + SHAPE.boundaryEvent.h / 2);
    await expectClean(lc, ['a', 'b', 'c']);
  });

  test('a stack inside a nested subprocess is the nested frame\'s, not the outer one\'s', async () => {
    const nested = {
      id: 'check', type: 'subProcess', name: 'Check request', isExpanded: true,
      nodes: [{ id: 'c-in', type: 'startEvent', name: 'Go' }, { id: 'read', type: 'userTask', name: 'Read request' },
        { id: 'c-out', type: 'endEvent', name: 'Done' }, note('x'), note('y')],
      edges: [['c-in', 'read'], ['read', 'c-out']].map(flow),
    };
    const sub = copying([nested, ...notes.slice(0, 2)]);
    sub.edges = [['in', 'find'], ['find', 'check'], ['check', 'print'], ['print', 'pack'], ['pack', 'out']].map(flow);
    const lc = lending(sub, [link('a', 'find'), link('b', 'print'), link('x', 'read'), link('y', 'read')]);
    expect(reserveOf(lc)).toBe(row(notes[0]));
    expect(reserveOf(lc, 'check')).toBe(2 * row(notes[0]));
    await expectClean(lc, ['a', 'b']);
  });

  // Where the place of a note is not plain from the links, every note keeps a row of its own, as before.
  test.each([
    ['one has no link', apart.slice(0, 2), []],
    ['a note from outside is linked to a step inside', [...apart, link('far', 'find')], [note('far')]],
    ['one is linked to another note', [link('a', 'find'), link('b', 'a'), link('c', 'pack')], []],
    ['one is linked to a step outside', [link('a', 'find'), link('b', 'start'), link('c', 'pack')], []],
    ['one is linked to the subprocess itself', [link('a', 'find'), link('b', 'sub'), link('c', 'pack')], []],
    ['one is linked to something that is not there', [link('a', 'find'), link('b', 'gone'), link('c', 'pack')], []],
    ['a note from outside hangs below one inside', [...apart, link('far', 'b')], [note('far')]],
  ])('when %s, nothing is shared', (_, associations, outside) => {
    expect(reserveOf(lending(copying(notes), associations, outside))).toBe(3 * row(notes[0]));
  });

  // A note without a link starts at the top of the band and steps down by its own height, not by the
  // stacks': with less than every row, a tall one ends below the frame, and the frame grows higher than ever.
  test('a tall note without a link beside a short stack stays in the frame as reserved', async () => {
    const step = (extra) => ({
      id: 'sub', type: 'subProcess', name: 'Prepare copy', isExpanded: true,
      nodes: [{ id: 'in', type: 'startEvent', name: 'Copy requested' }, { id: 'find', type: 'userTask', name: 'Find book' },
        { id: 'out', type: 'endEvent', name: 'Copy ready' }, ...extra],
      edges: [['in', 'find'], ['find', 'out']].map(flow),
    });
    const lc = lending(step([note('a'), note('b', TALL)]), [link('a', 'find')]);
    expect(reserveOf(lc)).toBe(2 * row(note('b', TALL)));
    const bare = await layout(lending(step([])));
    const coords = await expectClean(lc, ['a', 'b']);
    expect(coords.sub.h).toBe(bare.coords.sub.h + reserveOf(lc));
  });

  // Such a note hangs out of the frame it points into. A lower frame moves the flow that enters it at
  // half its height, here into the note.
  test('a note hanging out of the frame it points into keeps the flow into the frame clear', async () => {
    const own = ['a', 'b', 'c'].map((id) => note(id));
    const links = [link('a', 'find'), link('b', 'print'), link('c', 'pack'), link('far', 'in'), link('far2', 'in')];
    const lc = lending(copying(own), links, [note('far'), note('far2')]);
    const { coordMap } = await runPipeline(JSON.parse(JSON.stringify(lc)));
    const [from, to] = coordMap.edgeCoords['start-sub'];
    const line = { x: from.x, y: from.y - 0.5, w: to.x - from.x, h: 1 };
    expect(['far', 'far2'].filter((id) => meet(coordMap.coords[id], line))).toEqual([]);
  });

  test('a partner inside a collapsed subprocess is not there to hang under', () => {
    const fold = { id: 'fold', type: 'subProcess', name: 'Fold copy', nodes: [{ id: 'hid', type: 'userTask', name: 'Fold' }], edges: [] };
    const lc = lending(copying([fold, ...notes]), [link('a', 'find'), link('b', 'hid'), link('c', 'pack')]);
    expect(reserveOf(lc)).toBe(3 * row(notes[0]));
  });

  test('beside the data references of a step, the notes keep a row each', () => {
    const ref = { id: 'ref', type: 'dataObjectReference', name: 'Slip', _dataRef: 'slip' };
    const lc = lending(copying([...notes, ref]), [...apart, { ...link('print', 'ref'), _access: 'write' }]);
    const without = lending(copying([ref]), [{ ...link('print', 'ref'), _access: 'write' }]);
    expect(reserveOf(lc)).toBe(3 * row(notes[0]) + reserveOf(without));
  });
});

// The name of a data object or data store is drawn under its shape: the stack ends with it.
describe.each(['dataObjectReference', 'dataStoreReference'])('the name under a %s', (type) => {
  const LONG = 'Signed loan slip of the member';
  const VERY_LONG = 'Only with a valid card, see desk rules';
  const labelled = async (lc) => {
    const { coordMap } = await runPipeline(JSON.parse(JSON.stringify(lc)));
    return coordMap;
  };
  const items = (name) => ['a', 'b', 'c'].map((id) => ({ id, type, name }));

  test.each([LONG, VERY_LONG])('"%s" stays in the lower frame', async (name) => {
    const own = items(name);
    const lc = lending(copying(own), [link('a', 'find'), link('b', 'print'), link('c', 'pack')]);
    const full = await labelled(lending(copying(own))); // no links: every one keeps a row
    const { coords, nodeLabels } = await labelled(lc);
    expect(coords.sub.h).toBeLessThan(full.coords.sub.h - row(own[0]));
    for (const { id } of own) expect(inside(coords.sub, nodeLabels[id])).toBe(true);
  });

  test('stays in the frame under a stack on one step', async () => {
    const own = items(VERY_LONG);
    const lc = lending(copying(own), [link('a', 'find'), link('b', 'find'), link('c', 'pack')]);
    const { coords, nodeLabels } = await labelled(lc);
    for (const { id } of own) expect(nodeLabels[id].y + nodeLabels[id].h).toBeLessThanOrEqual(coords.sub.y + coords.sub.h);
  });
});

// The full layout may be a pixel out where the lower one is far out: how far counts, side by side.
describe('what sticks out of its frame', () => {
  const lc = {
    nodes: [{ id: 'sub', type: 'subProcess', isExpanded: true,
      nodes: [{ id: 'a', type: 'dataStoreReference' }, { id: 'b', type: 'task' }], edges: [{ id: 'e', source: 'b', target: 'b' }] }],
    edges: [],
  };
  const clashes = (label, route = []) => layoutClashes(lc, {
    coords: { sub: { x: 0, y: 0, w: 200, h: 100 }, a: { x: 10, y: 20, w: 50, h: 50 } },
    nodeLabels: { a: label },
    edgeCoords: { e: route },
  });

  test('is measured on each side it crosses', () => {
    const out = clashes({ x: -5, y: 95, w: 90, h: 13 });
    expect(out.get('outside label:a sub left')).toBe(5);
    expect(out.get('outside label:a sub bottom')).toBe(8);
    expect(out.has('outside label:a sub right')).toBe(false);
  });

  test('counts as more when it sticks further out than in the other layout', () => {
    const barely = clashes({ x: 10, y: 88, w: 50, h: 13 });
    const far = clashes({ x: 10, y: 109, w: 50, h: 13 });
    expect([...far.keys()]).toEqual([...barely.keys()]);
    expect(addsClash(far, barely)).toBe(true);
    expect(addsClash(barely, far)).toBe(false);
  });

  test('counts an overlap that grows along either side as more', () => {
    const under = (y) => layoutClashes(lc, {
      coords: { a: { x: 10, y: 10, w: 36, h: 50 }, b: { x: 80, y: 10, w: 40, h: 40 } },
      nodeLabels: { a: { x: 0, y: 60, w: 82, h: 27 }, b: { x: 66, y, w: 82, h: 27 } },
    });
    const slight = under(83);
    const deep = under(61);
    expect([...deep.keys()]).toEqual([...slight.keys()]);
    expect(addsClash(deep, slight)).toBe(true);
    expect(addsClash(slight, deep)).toBe(false);
  });

  test('includes a flow declared inside', () => {
    const route = [{ x: 100, y: 90 }, { x: 100, y: 112 }, { x: 150, y: 112 }];
    expect(clashes({ x: 10, y: 75, w: 50, h: 13 }, route).get('outside e sub bottom')).toBe(12);
  });
});

// An association is one straight, slanted line: the box around it is much more than the line touches.
describe('what a flow passes through', () => {
  const lc = { nodes: [{ id: 'a', type: 'task' }, { id: 'b', type: 'textAnnotation' }], edges: [] };
  const clashes = (route, box = { x: 40, y: 60, w: 30, h: 30 }) => layoutClashes(lc, {
    coords: { b: box },
    edgeCoords: { e: route },
  });
  const across = (y) => [{ x: 0, y }, { x: 200, y }];

  test('is not what a slanted line only passes by', () => {
    const slanted = clashes([{ x: 0, y: 0 }, { x: 200, y: 100 }]);
    expect(slanted.has('through e b')).toBe(false);
    expect(addsClash(clashes(across(75)), slanted)).toBe(true);
  });

  test('is measured by the length of the line inside', () => {
    expect(clashes(across(75)).get('through e b')).toBeCloseTo(30);
    expect(clashes([{ x: 30, y: 50 }, { x: 80, y: 100 }]).get('through e b')).toBeCloseTo(30 * Math.SQRT2);
    expect(clashes([{ x: 55, y: 0 }, { x: 55, y: 75 }, { x: 200, y: 75 }]).get('through e b')).toBeCloseTo(30);
    expect(clashes(across(60)).has('through e b')).toBe(false);
  });

  test('counts a longer way through as more', () => {
    const clipped = clashes([{ x: 40, y: 80 }, { x: 60, y: 100 }]);
    const deep = clashes(across(75));
    expect([...deep.keys()]).toEqual([...clipped.keys()]);
    expect(addsClash(deep, clipped)).toBe(true);
    expect(addsClash(clipped, deep)).toBe(false);
  });
});

// The line from the start event to a data store runs slanted through the drawing. With the lower frames it
// runs through the start event of the subprocess; the box around it took that event in already before.
describe('a lower frame that would put an association through a shape', () => {
  const step = (id, type) => ({ id, type });
  const slip = (id, type = 'dataStoreReference') => ({ id, type });
  const pick = {
    id: 'pick', type: 'subProcess', isExpanded: true,
    nodes: [step('fetch', 'task'), slip('list'), slip('card', 'dataObjectReference'), slip('log')],
    edges: [],
  };
  const sub = {
    id: 'sub', type: 'subProcess', isExpanded: true,
    nodes: [step('in', 'startEvent'), step('dropped', 'endEvent'), step('find', 'serviceTask'), pick,
      note('hint', 'By letter'), slip('due')],
    edges: [['find', 'pick'], ['in', 'find']].map(flow),
  };
  const lc = lending(sub, [link('start', 'list'), link('find', 'hint'), link('due', 'dropped')]);

  test('keeps the full band', async () => {
    const { coordMap } = await runPipeline(JSON.parse(JSON.stringify(lc)));
    expect(layoutClashes(lc, coordMap).has('through start~list in')).toBe(false);
  });
});

// The association to the subprocess already clips a data store. With a lower inner frame it would run
// through the middle of it.
describe('a lower frame that would lead an association further through a shape', () => {
  const step = (id, type) => ({ id, type });
  const slip = (id, type) => ({ id, type });
  const inner = {
    id: 'check', type: 'subProcess', isExpanded: true,
    nodes: [step('c-in', 'startEvent'), step('read', 'task'), step('c-out', 'endEvent'),
      slip('files', 'dataStoreReference'), note('hint', 'By letter')],
    edges: [['c-in', 'read'], ['read', 'c-out']].map(flow),
  };
  const sub = {
    id: 'sub', type: 'subProcess', isExpanded: true,
    nodes: [step('in', 'startEvent'), inner, step('out', 'endEvent'), slip('due', 'dataStoreReference'),
      slip('form', 'dataObjectReference'), slip('log', 'dataStoreReference')],
    edges: [['in', 'check'], ['check', 'out']].map(flow),
  };
  const lc = lending(sub, [link('c-in', 'files'), link('hint', 'c-out'), link('form', 'sub')]);

  test('keeps the full band', async () => {
    const { coordMap } = await runPipeline(JSON.parse(JSON.stringify(lc)));
    const [from, to] = coordMap.edgeCoords['form~sub'];
    expect(segmentEntersBox(from, to, coordMap.coords.due, 8)).toBe(false);
  });
});

// Notes below a step are placed without a look around: only the higher frame kept this one off the end
// event. Where the lower frame would cost such an overlap or crossing, the diagram keeps every row.
describe('a lower frame that would put a note on something', () => {
  const inner = {
    id: 'check', type: 'subProcess', name: 'Check request', isExpanded: true,
    nodes: [{ id: 'c-in', type: 'startEvent', name: 'Go' }, { id: 'read', type: 'userTask', name: 'Read request' },
      { id: 'card', type: 'userTask', name: 'Check card' }, { id: 'loan', type: 'userTask', name: 'Note loan' },
      { id: 'slip', type: 'userTask', name: 'Stamp slip' }, note('x', TALL), note('y', TALL), note('z', TALL)],
    edges: [['c-in', 'read'], ['read', 'card'], ['card', 'loan'], ['loan', 'slip']].map(flow),
  };
  const sub = {
    id: 'sub', type: 'subProcess', name: 'Prepare copy', isExpanded: true,
    nodes: [{ id: 'in', type: 'startEvent', name: 'Go' }, inner, { id: 'out', type: 'endEvent', name: 'Done' },
      { id: 'timer', type: 'boundaryEvent', marker: 'timer', attachedTo: 'check', name: 'Late' },
      { id: 'late', type: 'endEvent', name: 'Late' }, note('m', TALL)],
    edges: [['in', 'check'], ['check', 'out'], ['timer', 'late']].map(flow),
  };
  const lc = lending(sub, [link('x', 'read'), link('y', 'card'), link('z', 'loan'), link('m', 'out')]);

  test('keeps the full band', async () => {
    const { coords, findings } = await layout(lc);
    expect(findings).toEqual([]);
    expect(meet(coords.m, coords.late)).toBe(false);
    expect(coords.check.h).toBeGreaterThan(400);
  });
});

// The name of a boundary event on the lowest inner subprocess hangs a pixel out of the outer frame as it
// is. A lower outer frame leaves it, and its flow, far out.
describe('a lower frame that would leave a boundary flow further outside', () => {
  const step = (id, type = 'userTask', name = 'Check copy') => ({ id, type, name });
  const late = (id, attachedTo) => ({ id, type: 'boundaryEvent', marker: 'message', attachedTo, name: 'Too late' });
  const frame = (id, nodes, edges) => ({ id, type: 'subProcess', name: 'Prepare loan', isExpanded: true, nodes, edges: edges.map(flow) });
  const booking = frame('book', [step('room', 'userTask', 'Book room'), { id: 'booked', type: 'endEvent', name: 'Done' },
    note('x', 'Ask the desk again after thirty days at the latest, and note the answer in the loan record of the member'),
    note('y', 'Only with a valid card, see desk rules')], [['room', 'booked']]);
  const copy = frame('copy', [step('fetch', 'serviceTask', 'Book room'), step('scan', 'serviceTask'),
    { id: 'scanned', type: 'endEvent', name: 'Done' }, late('slow', 'fetch'), { id: 'stopped', type: 'endEvent', name: 'Cancelled' },
    { id: 'form', type: 'dataObjectReference', name: 'Check copy' }, note('z', 'Slip'), { id: 'slip', type: 'dataObjectReference', name: 'Slip' }],
  [['fetch', 'scan'], ['slow', 'stopped'], ['scan', 'scanned']]);
  const outer = frame('sub', [{ id: 'in', type: 'startEvent', name: 'Check copy' }, booking, step('stamp', 'manualTask'), copy,
    late('timeout', 'book'), { id: 'dropped', type: 'endEvent', name: 'Cancelled' }],
  [['in', 'book'], ['book', 'stamp'], ['stamp', 'copy'], ['timeout', 'dropped']]);
  const lc = lending(outer, [link('y', 'booked'), link('form', 'slow'), link('scanned', 'z'), link('slip', 'scan')]);

  test('keeps the full band', async () => {
    const { coordMap } = await runPipeline(JSON.parse(JSON.stringify(lc)), { elkWrapping: 'always' });
    const { coords, nodeLabels, edgeCoords } = coordMap;
    const bottom = coords.sub.y + coords.sub.h + 1;
    expect(nodeLabels.timeout.y + nodeLabels.timeout.h).toBeLessThanOrEqual(bottom);
    expect(Math.max(...edgeCoords['timeout-dropped'].map((p) => p.y))).toBeLessThanOrEqual(bottom);
  });
});

// A lower inner frame can make ELK arrange the frame around it taller: then every frame keeps every row.
describe('lower bands that would leave a frame higher than the full ones', () => {
  const step = (id, type, nodes = [], edges = []) => ({ id, type, ...(type === 'subProcess' ? { isExpanded: true, nodes, edges: edges.map(flow) } : {}) });
  const slip = (id, type, name) => ({ id, type, name });
  const desk = step('desk', 'subProcess',
    [step('d-in', 'startEvent'), step('issue', 'serviceTask'), slip('key', 'dataStoreReference', 'Slip'),
      slip('form', 'dataObjectReference', 'Loan slip'), slip('plan', 'dataObjectReference', 'Room booking')],
    [['d-in', 'issue']]);
  const sub = step('sub', 'subProcess',
    [step('in', 'startEvent'), step('wait', 'subProcess'), step('fetch', 'serviceTask'), step('gone', 'endEvent'), desk],
    [['in', 'wait'], ['fetch', 'desk'], ['wait', 'fetch']]);
  const lc = lending(sub, [link('issue', 'key'), link('form', 'd-in'), link('plan', 'd-in')]);

  test('no frame gets higher', async () => {
    const { coords } = await layout(lc);
    expect(coords.sub.h).toBeLessThanOrEqual(440);
  });
});

// Wrapped into rows, a narrower lower frame can be moved to a later row: no frame is higher, the pool is.
describe('lower bands that would leave the pool higher than the full ones', () => {
  const step = (id, type) => ({ id, type });
  const slip = (id, type, name) => ({ id, type, name });
  const sub = {
    id: 'sub', type: 'subProcess', isExpanded: true,
    nodes: [step('in', 'startEvent'), step('take', 'serviceTask'), step('find', 'task'), step('lend', 'userTask'),
      { id: 'late', type: 'boundaryEvent', marker: 'timer', attachedTo: 'lend' }, step('gone', 'endEvent'),
      step('file', 'serviceTask'), step('out', 'endEvent'),
      slip('card', 'dataObjectReference', 'Slip'), slip('form', 'dataObjectReference', 'Signed loan slip of the member'),
      slip('list', 'dataStoreReference', 'Due list\nweekly'), slip('copy', 'dataObjectReference', 'Loan slip')],
    edges: [['in', 'take'], ['take', 'find'], ['late', 'gone'], ['find', 'lend'], ['lend', 'file'], ['file', 'out']].map(flow),
  };
  const lc = lending(sub, [link('find', 'card'), link('form', 'find'), link('out', 'list'), link('copy', 'find')]);
  lc.lanes = [{ id: 'front', name: 'Front desk' }, { id: 'back', name: 'Store' }];
  for (const n of lc.nodes) n.lane = 'front';

  test('the pool gets no higher', async () => {
    const { coordMap } = await runPipeline(JSON.parse(JSON.stringify(lc)), { elkWrapping: 'always' });
    expect(coordMap.poolCoords._singlePool.h).toBeLessThanOrEqual(681);
  });
});

// Without a participant there is no pool to get higher, but the diagram still can.
describe('lower bands that would leave the drawing higher than the full ones', () => {
  const step = (id, type) => ({ id, type });
  const slip = (id, type, name) => ({ id, type, name });
  const sub = {
    id: 'sub', type: 'subProcess', isExpanded: true,
    nodes: [step('in', 'startEvent'), { id: 'reply', type: 'intermediateCatchEvent', marker: 'message' }, step('out', 'endEvent'),
      slip('rules', 'textAnnotation', 'Only with a valid card, see desk rules'),
      slip('list', 'dataStoreReference', 'Line one\nline two\nline three'), slip('card', 'dataStoreReference', 'Slip')],
    edges: [['in', 'reply'], ['reply', 'out']].map(flow),
  };
  const lc = {
    id: 'lending', name: 'Lending',
    nodes: [step('start', 'startEvent'), sub, step('file', 'userTask'), step('end', 'endEvent')],
    edges: [['start', 'sub'], ['sub', 'file'], ['file', 'end']].map(flow),
    associations: [link('rules', 'in'), link('out', 'list'), link('in', 'card')],
  };

  test('no shape ends lower', async () => {
    const { coords } = (await runPipeline(JSON.parse(JSON.stringify(lc)), { elkWrapping: 'always' })).coordMap;
    expect(Math.max(...Object.values(coords).map((c) => c.y + c.h))).toBeLessThanOrEqual(373);
  });
});

// The lowest thing drawn can be a name below a shape, with every shape and frame where it may be.
describe('lower bands that would leave a name lower than the full ones', () => {
  const step = (id, type) => ({ id, type });
  const slip = (id, type, name) => ({ id, type, name });
  const sub = {
    id: 'sub', type: 'subProcess', isExpanded: true,
    nodes: [step('in', 'startEvent'), step('lend', 'task'), step('out', 'endEvent'),
      slip('card', 'dataObjectReference', 'Slip'), slip('list', 'dataObjectReference', 'Due list\nweekly'),
      slip('plan', 'textAnnotation', 'Booking calendar of the big reading room on the second floor')],
    edges: [['in', 'lend'], ['lend', 'out']].map(flow),
  };
  const lc = lending(sub, [link('card', 'out'), link('list', 'lend'), link('plan', 'in')]);
  delete lc.nodes[0].name;

  test('no shape or name ends lower', async () => {
    const { coords, nodeLabels } = (await runPipeline(JSON.parse(JSON.stringify(lc)), { elkWrapping: 'always' })).coordMap;
    const boxes = [...Object.values(coords), ...Object.values(nodeLabels)];
    expect(Math.max(...boxes.map((b) => b.y + b.h))).toBeLessThanOrEqual(416);
  });
});

// Its frame is no obstacle for a label inside it: the repair used to push such a label out over the border.
describe('a flow label inside an expanded subprocess', () => {
  const inFrame = () => ({
    coords: { sub: { x: 0, y: 82, w: 400, h: 300 } },
    edgeCoords: { e: [{ x: 100, y: 110 }, { x: 300, y: 110 }] },
    edgeLabels: { e: { text: 'yes', x: 200, y: 99, side: 'above' } },
  });

  test('stays where it is', () => {
    const map = inFrame();
    repairEdgeLabels(map, { frames: new Set(['sub']) });
    expect(map.edgeLabels.e).toMatchObject({ x: 200, y: 99 });
  });

  test('still moves off a shape inside the frame', () => {
    const map = inFrame();
    map.coords.step = { x: 190, y: 85, w: 20, h: 14 };
    repairEdgeLabels(map, { frames: new Set(['sub']) });
    const moved = edgeLabelBox(map.edgeLabels.e);
    expect(meet(moved, map.coords.step)).toBe(false);
    expect(inside(map.coords.sub, moved)).toBe(true);
  });

  // The shape on its left half leaves one free place to try first: to the right. Another flow runs there.
  const blocked = () => {
    const map = inFrame();
    map.coords.step = { x: 180, y: 85, w: 15, h: 30 };
    return map;
  };
  const upright = (x) => [{ x, y: 85 }, { x, y: 200 }];
  const repaired = (map) => {
    repairEdgeLabels(map, { frames: new Set(['sub']) });
    return edgeLabelBox(map.edgeLabels.e);
  };

  test('takes another free place rather than one on another flow', () => {
    const open = repaired(blocked());
    const map = blocked();
    map.edgeCoords.other = upright(open.x + 3);
    const moved = repaired(map);
    expect(moved).not.toEqual(open);
    expect(meet(moved, map.coords.step)).toBe(false);
    expect(inside(map.coords.sub, moved)).toBe(true);
    expect(meet(moved, { x: map.edgeCoords.other[0].x, y: 85, w: 0, h: 115 })).toBe(false);
  });

  test('stays where it is when every free place lies on another flow', () => {
    const map = blocked();
    for (let x = 100; x <= 300; x += 5) if (x < 185 || x > 215) map.edgeCoords[`f${x}`] = upright(x);
    repaired(map);
    expect(map.edgeLabels.e).toMatchObject({ x: 200, y: 99 });
  });

  // An association is slanted: the box around it takes in much that the line only passes by.
  const crosses = (pts, box) => segmentEntersBox(pts[0], pts[1], box, 0);
  const slanted = (x, y) => [{ x: x - 40, y: y + 80 }, { x: x + 10, y: y - 20 }];

  test('takes no place on a slanted association whose box alone reaches the label', () => {
    const open = repaired(blocked());
    const map = blocked();
    const line = slanted(open.x + open.w / 2, open.y + open.h / 2);
    expect(crosses(line, open)).toBe(true);
    expect(crosses(line, edgeLabelBox(map.edgeLabels.e))).toBe(false);
    map.edgeCoords.link = line;
    // The line runs through the other places too.
    expect(crosses(line, repaired(map))).toBe(false);
    expect(map.edgeLabels.e).toMatchObject({ x: 200, y: 99 });
  });

  test('takes a place a slanted association only passes by', () => {
    const open = repaired(blocked());
    const map = blocked();
    map.edgeCoords.link = [{ x: open.x - 60, y: open.y - 10 }, { x: open.x + open.w + 10, y: open.y + 60 }];
    expect(crosses(map.edgeCoords.link, open)).toBe(false);
    expect(repaired(map)).toEqual(open);
  });

  test('a flow it already lies on does not hold it back', () => {
    const open = repaired(blocked());
    const map = blocked();
    map.edgeCoords.other = [{ x: 0, y: 100 }, { x: 400, y: 100 }];
    expect(repaired(map)).toEqual(open);
  });
});

// Message flows are routed after the repair, which has to keep off them all the same.
describe('a flow label inside a subprocess that a message flow leaves', () => {
  const step = (id, type = 'task') => ({ id, type });
  const sub = {
    id: 'sub', type: 'subProcess', isExpanded: true,
    nodes: [
      step('in', 'startEvent'), step('free', 'exclusiveGateway'), step('join', 'exclusiveGateway'),
      step('book'), step('send', 'serviceTask'), step('out', 'endEvent'),
      note('slip', 'Signed loan slip of the member'), step('card', 'dataObjectReference'),
    ],
    edges: [
      { ...flow(['free', 'book']), label: 'yes, the room is free' },
      { ...flow(['free', 'join']), label: 'no, all rooms are taken' },
      ...[['book', 'join'], ['join', 'send']].map(flow),
    ],
  };
  const lc = {
    id: 'lending', name: 'Lending',
    pools: [
      { id: 'lib', name: 'Library', nodes: [step('start', 'startEvent'), sub, step('end', 'endEvent')], edges: [], lanes: [] },
      { id: 'partner', name: 'Partner library', nodes: [step('ms', 'startEvent'), step('receive'), step('me', 'endEvent')], edges: [] },
    ],
    messageFlows: [{ id: 'request', source: 'send', target: 'receive', name: 'Loan request' }],
    associations: [link('send', 'slip'), link('book', 'card')],
  };

  test('is not moved onto that flow', async () => {
    const { coordMap } = await runPipeline(JSON.parse(JSON.stringify(lc)));
    const label = edgeLabelBox(coordMap.edgeLabels['free-join']);
    const route = coordMap.edgeCoords.request;
    expect(route.some((p, i) => i > 0 && segmentEntersBox(route[i - 1], p, label, 0))).toBe(false);
    expect(inside(coordMap.coords.sub, label)).toBe(true);
  });
});
