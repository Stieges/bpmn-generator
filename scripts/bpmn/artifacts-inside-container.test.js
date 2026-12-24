/**
 * A note, data object or group is centred under its step, so one linked to a step near a border can be
 * wider than the room beside it. An expanded subprocess then gets the missing room and the diagram is
 * laid out again (coordinates.js artifactRoom); a pool with lanes gets wider (widenPoolsForArtifacts).
 */
import { describe, test, expect } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPipeline } from './pipeline.js';

const LONG = 'Only for members with a valid card, see desk rules';
const flow = ([source, target]) => ({ id: `${source}-${target}`, source, target });
const note = (id, name = LONG) => ({ id, type: 'textAnnotation', name });
const link = (source, target) => ({ id: `${source}~${target}`, source, target });

/** "Copy requested" → "Print copy" → "Copy ready", the steps of the subprocess, plus `extra` nodes. */
const printing = (extra = []) => ({
  type: 'subProcess', name: 'Prepare copy', isExpanded: true,
  nodes: [
    { id: 'in', type: 'startEvent', name: 'Copy requested' },
    { id: 'print', type: 'userTask', name: 'Print copy' },
    { id: 'out', type: 'endEvent', name: 'Copy ready' },
    ...extra,
  ],
  edges: [['in', 'print'], ['print', 'out']].map(flow),
});
const RESERVE = { view: { view: 'v', version: '1.0', layout: { reserveAttachedSpace: true } } };
const lending = (subprocess, associations) => ({
  id: 'lending', name: 'Lending',
  nodes: [
    { id: 'start', type: 'startEvent', name: 'Request received' }, { id: 'sub', ...subprocess },
    { id: 'end', type: 'endEvent', name: 'Request answered' },
  ],
  edges: [['start', 'sub'], ['sub', 'end']].map(flow),
  associations,
});

const centre = (b) => b.x + b.w / 2;
const inside = (outer, b) => b.x >= outer.x && b.y >= outer.y && b.x + b.w <= outer.x + outer.w && b.y + b.h <= outer.y + outer.h;
const meet = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const layout = async (lc, opts) => {
  const { coordMap, diagnostics } = await runPipeline(lc, opts);
  return { ...coordMap, findings: diagnostics.issues.map((i) => `${i.code}:${i.elements.join('>')}`) };
};
/** The boxes and labels of `ids` that an artifact in `artifacts` lies on. */
const covered = ({ coords, nodeLabels }, artifacts, ids) => artifacts.flatMap((a) => ids.filter((id) => id !== a)
  .filter((id) => meet(coords[a], coords[id]) || (nodeLabels[id] && meet(coords[a], nodeLabels[id]))).map((id) => `${a}>${id}`));

describe('an artifact at the border of an expanded subprocess', () => {
  test.each([
    ['a note at the start event', note('n'), 'in'],
    ['a note at the end event', note('n'), 'out'],
    ['a group at the start event', { id: 'n', type: 'group', name: 'Desk work' }, 'in'],
  ])('%s stays centred under its step, inside', async (_, artifact, step) => {
    const map = await layout(lending(printing([artifact]), [link('n', step)]));
    expect(map.findings).toEqual([]);
    expect(inside(map.coords.sub, map.coords.n)).toBe(true);
    expect(centre(map.coords.n)).toBeCloseTo(centre(map.coords[step]), 6);
    expect(covered(map, ['n'], ['in', 'out'])).toEqual([]);
  });

  test('a subprocess smaller than its notes, without a task', async () => {
    const small = printing([note('n1'), note('n2'), note('free')]);
    small.nodes.splice(1, 1);
    small.edges = [flow(['in', 'out'])];
    const map = await layout(lending(small, [link('n1', 'in'), link('n2', 'in')]));
    expect(map.findings).toEqual([]);
    for (const id of ['n1', 'n2', 'free']) expect(inside(map.coords.sub, map.coords[id])).toBe(true);
    expect(covered(map, ['n1', 'n2', 'free'], ['in', 'n1', 'n2', 'free'])).toEqual([]);
  });

  test('one without a step lands neither on another nor on a label', async () => {
    const small = printing([{ id: 'slip', type: 'dataObjectReference', name: LONG }, note('free')]);
    small.nodes.splice(1, 1);
    small.edges = [flow(['in', 'out'])];
    const map = await layout(lending(small, [link('slip', 'in')]));
    expect(map.findings).toEqual([]);
    expect(covered(map, ['free'], ['in', 'out', 'slip'])).toEqual([]);
  });

  test('a short one without a step is not hidden inside a longer note', async () => {
    const small = printing([note('short', 'By letter'), note('n1'), note('free'), note('n2', 'By letter'), note('n3')]);
    small.nodes.splice(1, 1);
    small.edges = [flow(['in', 'out'])];
    const map = await layout(lending(small, [link('n1', 'out'), link('n2', 'in'), link('n3', 'out')]));
    expect(map.findings).toEqual([]);
    expect(covered(map, ['short', 'free'], ['in', 'out', 'n1', 'n2', 'n3', 'short', 'free'])).toEqual([]);
  });

  test.each([{}, RESERVE])('declared inside, linked to a step outside: inside, too (options %j)', async (options) => {
    for (const step of ['start', 'end', 'sub']) {
      const map = await layout(lending(printing([note('n')]), [link('n', step)]), options);
      expect(map.findings).toEqual([]);
      expect(inside(map.coords.sub, map.coords.n)).toBe(true);
      expect(covered(map, ['n'], ['in', 'print', 'out'])).toEqual([]);
    }
  });

  // A timer lies on the top edge when its flow goes to a step above the subprocess, so a note below it is inside.
  test('no room is added for one that fits: a note under a timer on the top edge', async () => {
    const lc = lending(printing([note('n', 'By letter')]), [link('n', 'late')]);
    lc.nodes = [
      lc.nodes[0], { id: 'which', type: 'exclusiveGateway', name: 'Copy or loan?' },
      { id: 'lend', type: 'userTask', name: 'Lend book' }, { id: 'answer', type: 'userTask', name: 'Send answer' }, lc.nodes[1],
      { id: 'late', type: 'boundaryEvent', marker: 'timer', attachedTo: 'sub', name: 'Late' }, lc.nodes[2],
      { id: 'done', type: 'endEvent', name: 'Book lent' },
    ];
    lc.edges = [['start', 'which'], ['which', 'lend', 'loan'], ['which', 'sub', 'copy'], ['lend', 'answer'], ['answer', 'done'], ['sub', 'end'], ['late', 'answer']]
      .map(([source, target, label]) => ({ ...flow([source, target]), ...(label ? { label } : {}) }));
    const map = await layout(lc, RESERVE);
    expect(map.findings).toEqual([]);
    const { sub, late, n } = map.coords;
    expect(late.y).toBeLessThan(sub.y);
    expect(inside(sub, n)).toBe(true);
    expect([sub.w, sub.h]).toEqual([372, 140]);
  });

  // The timer lies where the group would go before there is room for it: that must not count as missing room.
  test('a group linked to a timer on the bottom edge gets the room of one group', async () => {
    const lc = lending(printing([{ id: 'n', type: 'group', name: 'Desk work' }]), [link('n', 'late')]);
    lc.nodes.push({ id: 'late', type: 'boundaryEvent', marker: 'timer', attachedTo: 'sub', name: 'Late' });
    lc.edges.push(flow(['late', 'end']));
    const map = await layout(lc, RESERVE);
    expect(map.findings).toEqual([]);
    expect(map.coords.late.y).toBeGreaterThan(map.coords.sub.y);
    expect(inside(map.coords.sub, map.coords.n)).toBe(true);
    expect(map.coords.sub.h).toBe(140 + 120 + 30);
  });

  // The label of the data object reaches into the first room for the group, so there is a second further run.
  test('a group whose place is partly taken by a label', async () => {
    const extra = [{ id: 'n', type: 'group', name: 'Desk work' }, { id: 'slip', type: 'dataObjectReference', name: LONG }];
    const map = await layout(lending(printing(extra), [link('n', 'start'), link('slip', 'print')]), RESERVE);
    expect(map.findings).toEqual([]);
    expect(inside(map.coords.sub, map.coords.n)).toBe(true);
    expect(covered(map, ['n'], ['in', 'print', 'out', 'slip'])).toEqual([]);
  });

  test('the room kept below the subprocess for its own notes stays free', async () => {
    const lc = lending(printing([note('n')]), [link('n', 'start'), ...['m1', 'm2', 'm3'].map((m) => link(m, 'sub'))]);
    lc.nodes.push(...['m1', 'm2', 'm3'].map((m) => note(m)));
    const map = await layout(lc, RESERVE);
    expect(map.findings).toEqual([]);
    expect(inside(map.coords.sub, map.coords.n)).toBe(true);
    expect(covered(map, ['m1', 'm2', 'm3'], ['sub'])).toEqual([]);
  });

  test.each([['free', {}, null], ['linked to a step outside', RESERVE, 'start']])('a subprocess that holds nothing but notes, %s', async (_, options, step) => {
    const ids = ['n1', 'n2', 'n3', 'n4', 'n5', 'n6'];
    const map = await layout(lending(printing([{ id: 'hints', type: 'subProcess', name: 'Hints', isExpanded: true, nodes: ids.map((id) => note(id)), edges: [] }]), step ? ids.map((id) => link(id, step)) : []), options);
    expect(map.findings).toEqual([]);
    for (const id of ids) expect(inside(map.coords.hints, map.coords[id])).toBe(true);
    expect(inside(map.coords.sub, map.coords.hints)).toBe(true);
    if (!step) expect(map.coords.hints.h).toBe(40 + 6 * (43 + 30) + 20); // as high as its notes need
    expect(covered(map, ids, ids)).toEqual([]);
  });

  // The note in the folded step has no place of its own and ends up below everything (a known limit). In
  // the wider layout it would also leave the pool, so the group stays where it is.
  test.each([['beside', {}], ['inside', {}], ['inside', { nodes: [], edges: [] }]])('an empty expanded subprocess %s the one that gets the room (%j)', async (where, content) => {
    const empty = { id: 'empty', type: 'subProcess', name: 'Empty', isExpanded: true, ...content };
    const lc = lending(printing([note('n'), ...(where === 'inside' ? [empty] : [])]), [link('n', 'in')]);
    if (where === 'beside') {
      lc.nodes.push(empty);
      lc.edges = [['start', 'sub'], ['sub', 'empty'], ['empty', 'end']].map(flow);
    }
    const { coords, findings } = await layout(lc);
    expect(findings).toEqual([]);
    expect(inside(coords.sub, coords.n)).toBe(true);
  });

  test('a further layout with as many errors is not used', async () => {
    const at = (type, id, name) => ({ id, type, name });
    const box = (id, name, nodes, edges) => ({ id, type: 'subProcess', name, isExpanded: true, nodes, edges: edges.map(flow) });
    const check = box('check', 'Check request', [
      at('group', 'desk', 'Desk work'), at('startEvent', 'c-in', 'Copy requested'), at('userTask', 'c-read', 'Read request'),
      box('hints', 'Hints', [note('h1'), note('h2', 'Slip'), note('h3', 'Slip')], []),
    ], [['c-in', 'c-read']]);
    const handle = box('handle', 'Handle request', [
      at('startEvent', 'h-in', 'Go'), check,
      { ...box('fold', 'Fold copy', [note('lost', 'By letter')], []), isExpanded: false },
      at('endEvent', 'h-out', 'Done'), note('rule', 'Copies older than thirty years need the written consent of the archive and a second check at the desk'),
    ], [['h-in', 'check'], ['h-in', 'fold'], ['check', 'h-out']]);
    const fetch = box('fetch', 'Fetch book', [at('startEvent', 'f-in', 'Copy requested'), at('dataStoreReference', 'shelf', 'Shelf'), at('endEvent', 'f-out', 'Done')], [['f-in', 'f-out']]);
    const map = await layout({
      pools: [{
        id: 'desk-pool', name: 'Lending',
        nodes: [
          at('startEvent', 'start', 'Go'), at('userTask', 'print', 'Print copy'), at('userTask', 'bind', 'Bind copy'), fetch, handle,
          { ...at('boundaryEvent', 'late', 'Late'), marker: 'timer', attachedTo: 'handle' }, at('endEvent', 'end', 'Done'),
        ],
        edges: [['handle', 'end'], ['start', 'print'], ['start', 'bind'], ['start', 'fetch'], ['print', 'handle']].map(flow),
      }],
      associations: [link('desk', 'c-in')],
    });
    expect(map.findings.filter((f) => /^DI0[36]/.test(f))).toEqual(['DI06:lost>handle', 'DI06:desk>check']);
  });

  test('several, in stacks under both events', async () => {
    const ids = ['n1', 'n2', 'n3', 'n4'];
    const map = await layout(lending(printing(ids.map((id) => note(id))),
      ['in', 'in', 'out', 'out'].map((step, i) => link(ids[i], step))));
    expect(map.findings).toEqual([]);
    for (const id of ids) expect(inside(map.coords.sub, map.coords[id])).toBe(true);
    expect(covered(map, ids, ['in', 'print', 'out', ...ids])).toEqual([]);
  });

  test('in a subprocess inside a subprocess', async () => {
    const outer = printing([note('m')]);
    const inner = JSON.parse(JSON.stringify(printing([note('n')])).replaceAll(/"(in|print|out)(-(?:print|out))?"/g, (_, a, b) => `"i-${a}${b ? `-i${b}` : ''}"`));
    outer.nodes[1] = { ...inner, id: 'print' };
    const map = await layout(lending(outer, [link('n', 'i-out'), link('m', 'in')]));
    expect(map.findings).toEqual([]);
    expect(inside(map.coords.print, map.coords.n)).toBe(true);
    expect(inside(map.coords.sub, map.coords.m)).toBe(true);
    expect(covered(map, ['m'], ['in', 'print', 'out'])).toEqual([]);
  });

  // Placing the artifacts gives each the lane of its step, and the order of the lanes counts the nodes in
  // them: laying out again must not start from the first run's lanes.
  test('the lanes keep the order they have without the note', async () => {
    const model = (type) => {
      const lc = lending(printing([{ id: 'n', type, name: LONG }]), [link('n', 'in'), ...['m1', 'm2', 'm3'].map((m) => link(m, 'sub'))]);
      lc.lanes = [{ id: 'front', name: 'Front desk' }, { id: 'print-room', name: 'Print room' }, { id: 'store', name: 'Store' }];
      lc.nodes.splice(2, 0, { id: 'shelve', type: 'userTask', name: 'Shelve book' });
      ['front', 'print-room', 'store', 'store'].forEach((lane, i) => { lc.nodes[i].lane = lane; });
      lc.nodes.push(...['m1', 'm2', 'm3'].map((m) => note(m, 'By letter')));
      lc.edges = [['start', 'sub'], ['sub', 'shelve'], ['shelve', 'end']].map(flow);
      return lc;
    };
    const order = async (type) => {
      const { laneCoords, findings } = await layout(model(type));
      expect(findings).toEqual([]);
      return Object.keys(laneCoords).sort((a, b) => laneCoords[a].y - laneCoords[b].y);
    };
    expect(await order('dataObjectReference')).toEqual(['front', 'print-room', 'store']);
    expect(await order('textAnnotation')).toEqual(['front', 'print-room', 'store']);
  });

  test('format 2.1: clear of the row of data references', async () => {
    const lc = lending(printing([note('n1'), note('n2')]), [link('n1', 'in'), link('n2', 'out')]);
    lc.nodes[1].nodes[1].dataAccess = [{ data: 'card', access: 'read' }, { data: 'file', access: 'write' }];
    const catalog = { scheme: 'demi', actors: [], systems: [], data: [{ id: 'card', name: 'Loan card', kind: 'object' }, { id: 'file', name: 'Member file', kind: 'store' }] };
    const map = await layout({ $schemaVersion: '2.1', catalog: 'c.json', ...lc }, { catalog });
    expect(map.findings).toEqual([]);
    const drawn = Object.keys(map.coords).filter((id) => !['sub', 'start', 'end'].includes(id));
    expect(drawn.length).toBe(7);
    expect(covered(map, ['n1', 'n2'], drawn)).toEqual([]);
  });
});

describe('an artifact at the right border of a pool with lanes', () => {
  const desk = (id, artifacts, associations) => ({
    id, name: 'Desk', lanes: [{ id: `${id}-a`, name: 'Front' }, { id: `${id}-b`, name: 'Back' }],
    nodes: [
      { id: `${id}-in`, type: 'startEvent', name: 'Copy requested', lane: `${id}-a` },
      { id: `${id}-find`, type: 'userTask', name: 'Find book', lane: `${id}-b` },
      { id: `${id}-scan`, type: 'userTask', name: 'Scan pages', lane: `${id}-b` },
      { id: `${id}-print`, type: 'userTask', name: 'Print copy', lane: `${id}-b` },
      { id: `${id}-out`, type: 'endEvent', name: 'Copy ready', lane: `${id}-b` }, ...artifacts,
    ],
    edges: [['in', 'find'], ['find', 'scan'], ['scan', 'print'], ['print', 'out']].map((e) => flow(e.map((s) => `${id}-${s}`))),
    ...(associations ? { associations } : {}),
  });
  const right = (b) => b.x + b.w;

  test('the pool and its lanes get wider, the note stays under its step', async () => {
    const map = await layout(desk('d', [note('n')], [link('n', 'd-out')]));
    expect(map.findings).toEqual([]);
    const pool = map.poolCoords.d ?? map.poolCoords._singlePool;
    expect(right(pool) - right(map.coords.n)).toBeCloseTo(20, 6);
    expect(centre(map.coords.n)).toBeCloseTo(centre(map.coords['d-out']), 6);
    for (const lane of ['d-a', 'd-b']) expect(right(map.laneCoords[lane])).toBe(right(pool));
  });

  test('every participant keeps the same width', async () => {
    const map = await layout({
      pools: [desk('d', [note('n')])], collapsedPools: [{ id: 'cat', name: 'Catalogue service' }],
      messageFlows: [{ id: 'm1', source: 'd-print', target: 'cat' }], associations: [link('n', 'd-out')],
    });
    expect(map.findings).toEqual([]);
    expect(inside(map.poolCoords.d, map.coords.n)).toBe(true);
    expect(right(map.poolCoords.cat)).toBe(right(map.poolCoords.d));
    expect(right(map.laneCoords['d-b'])).toBe(right(map.poolCoords.d));
  });
});

test('the CLI writes the files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'artifacts-inside-'));
  try {
    writeFileSync(join(dir, 'lending.json'), JSON.stringify(lending(printing([note('n')]), [link('n', 'in')])));
    const pipeline = fileURLToPath(new URL('./pipeline.js', import.meta.url));
    const res = spawnSync(process.execPath, [pipeline, join(dir, 'lending.json'), join(dir, 'out')], { encoding: 'utf8' });
    expect(res.stderr).not.toMatch(/DI\d\d/);
    expect(res.status).toBe(0);
    expect(existsSync(join(dir, 'out.bpmn'))).toBe(true);
    expect(existsSync(join(dir, 'out.svg'))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60000);
