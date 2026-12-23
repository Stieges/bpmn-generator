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

  test.each([undefined, { view: 'v', version: '1.0', layout: { reserveAttachedSpace: true } }])('declared inside, linked to a step outside: inside, too (view %j)', async (view) => {
    for (const step of ['start', 'end', 'sub']) {
      const map = await layout(lending(printing([note('n')]), [link('n', step)]), view ? { view } : {});
      expect(map.findings).toEqual([]);
      expect(inside(map.coords.sub, map.coords.n)).toBe(true);
      expect(covered(map, ['n'], ['in', 'print', 'out'])).toEqual([]);
    }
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
    expect(inside(pool, map.coords.n)).toBe(true);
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
