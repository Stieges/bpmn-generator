/**
 * The stage matrix (stage-matrix.mjs): the builder makes the shapes the adapter draws, and five rows
 * of the matrix still give the pinned findings (tests/bench/stage-matrix-baseline.json). The whole
 * matrix runs with `npm run bench:stages`; here only Z (P, S), M14 (P, E) and M10 (P), each with the
 * baseline and the acceptance view, every cell in a child process like the runner. The DI findings
 * and the `--strict` count must equal the baseline; the run time is reported only. Two S cells (M2, M10) run with
 * the view option `mergeLane` as well.
 */
import { describe, test, expect, afterAll } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runPipeline } from '../bpmn/pipeline.js';
import { ViewRejectedError } from '../shared/view.js';
import { buildStage, SYSTEMS_VIEW, MERGE_LANE_VIEW } from '../../tests/support/stage-builder.mjs';
import { ROWS, CELLS, FENCE_CELLS, MERGE_LANE_FENCE_CELLS, cellKey, runCellInChild, compareCell, mergeBaseline, BASELINE_PATH, CELL_TIMEOUT_MS, shapeOf } from './stage-matrix.mjs';

const ids = (xs) => xs.map((x) => x.id);

describe('stage builder', () => {
  test('M14 in P: the route r2 has its default exit and its boundary flow into the merge, and the abort note', () => {
    const { model } = buildStage({ ...shapeOf('M14'), variant: 'P' });
    const edges = ids(model.pools[0].edges);
    expect(edges).toContain('flow-gw-route-r2-gw-route-r2-merge');
    expect(edges).toContain('flow-ev-fail-r2-gw-route-r2-merge');
    expect(ids(model.pools[0].nodes)).toContain('note-abort-item-r2-manual');
    expect(model.associations).toContainEqual({ id: 'assoc-note-abort-item-r2-manual', source: 'note-abort-item-r2-manual', target: 'item-r2-manual' });
    const no = model.pools[0].edges.find((e) => e.id === 'flow-gw-route-r2-gw-route-r2-merge');
    expect(no).toMatchObject({ label: 'nein', isDefault: true });
  });

  test('Z: 30 message flows in P; in S none and no pool', () => {
    const p = buildStage({ ...shapeOf('Z'), variant: 'P' }).model;
    const s = buildStage({ ...shapeOf('Z'), variant: 'S' }).model;
    expect(p.messageFlows).toHaveLength(30);
    expect(p.collapsedPools.map((c) => c.name)).toEqual(['Katalogdienst', 'Verbundsystem']);
    expect(s.messageFlows).toBeUndefined();
    expect(s.pools).toBeUndefined();
    expect(s.collapsedPools).toBeUndefined();
    // the same flow nodes, flows and notes
    expect(s.nodes).toEqual(p.pools[0].nodes);
    expect(s.edges).toEqual(p.pools[0].edges);
    expect(s.associations).toEqual(p.associations);
  });

  test('the branches leave the split in the order R, A, F; a route says "ja" before "nein" unless reversed', () => {
    const { model } = buildStage({ ...shapeOf('Z'), variant: 'S' });
    const fromSplit = model.edges.filter((e) => e.source === 'gw-stage-2-split').map((e) => e.target);
    expect(fromSplit).toEqual(['gw-route-r0', 'gw-route-r1', 'item-a0', 'item-a1', 'item-a2', 'item-a3', 'item-a4', 'item-a5', 'item-a6', 'item-f0']);
    const exits = (m) => m.edges.filter((e) => e.source === 'gw-route-r0').map((e) => e.label);
    expect(exits(model)).toEqual(['ja', 'nein']);
    expect(exits(buildStage({ ...shapeOf('Z'), variant: 'S', reverseRouteExits: true }).model)).toEqual(['nein', 'ja']);
  });

  test('without neighbours the wide stage is stage 1', () => {
    const { model } = buildStage({ ...shapeOf('M16'), variant: 'P' });
    expect(ids(model.pools[0].nodes)).toEqual(expect.arrayContaining(['gw-stage-1-split', 'gw-stage-1-join']));
    expect(ids(model.pools[0].nodes)).not.toContain('item-pre');
  });

  test('views: the S baseline is exactly the adapter\'s system view; P and E have none', () => {
    expect(buildStage({ ...shapeOf('Z'), variant: 'S' }).baselineView).toEqual({ view: 'systems', version: '1.0', lanes: 'system' });
    expect(buildStage({ ...shapeOf('Z'), variant: 'P' }).baselineView).toBeNull();
    expect(buildStage({ ...shapeOf('M14'), variant: 'E' }).baselineView).toBeNull();
    expect(buildStage({ ...shapeOf('Z'), variant: 'S' }).acceptanceView).toEqual({
      view: 'systems', version: '1.0', lanes: { by: 'system', mergeLane: 'predecessors' }, layout: { reserveAttachedSpace: true },
    });
    expect(buildStage({ ...shapeOf('Z'), variant: 'P' }).acceptanceView).toEqual({ view: 'pooled', version: '1.0', layout: { reserveAttachedSpace: true } });
  });

  test('S has a third view, the system view with mergeLane alone; P and E have none', () => {
    expect(buildStage({ ...shapeOf('Z'), variant: 'S' }).mergeLaneView).toEqual(MERGE_LANE_VIEW);
    expect(MERGE_LANE_VIEW).toEqual({ view: 'systems', version: '1.0', lanes: { by: 'system', mergeLane: 'predecessors' } });
    expect(CELLS.filter((c) => c.view === 'mergeLane').map((c) => c.variant)).toEqual(Array(21).fill('S'));
    expect(buildStage({ ...shapeOf('Z'), variant: 'P' })).not.toHaveProperty('mergeLaneView');
  });

  test('E (1.x) with a view that forms lanes is refused with ViewRejectedError', async () => {
    const { model } = buildStage({ ...shapeOf('M14'), variant: 'E' });
    await expect(runPipeline(model, { view: SYSTEMS_VIEW })).rejects.toBeInstanceOf(ViewRejectedError);
  });

  test('an unknown key or variant throws', () => {
    expect(() => buildStage({ route: 1 })).toThrow(TypeError);
    expect(() => buildStage({ routes: 1, variant: 'X' })).toThrow(TypeError);
  });
});

describe('stage matrix', () => {
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));

  test('the baseline pins every cell of the matrix and no other', () => {
    expect(Object.keys(baseline).sort()).toEqual(CELLS.map(cellKey).sort());
    expect(ROWS.map((r) => r.id)).toEqual(['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9', 'M10', 'M11', 'M12',
      'M13', 'M14', 'M15', 'M16', 'M17', 'M18', 'M19', 'M20', 'Z', 'M21', 'M22']);
  });

  test('the fence cells are Z (P, S), M14 (P, E) and M10 (P), each with both views', () => {
    expect(FENCE_CELLS.map(cellKey)).toEqual([
      'Z × P × baseline', 'Z × P × acceptance', 'Z × S × baseline', 'Z × S × acceptance',
      'M14 × P × baseline', 'M14 × P × acceptance', 'M14 × E × baseline', 'M14 × E × acceptance',
      'M10 × P × baseline', 'M10 × P × acceptance',
    ]);
  });

  const times = [];
  afterAll(() => {
    // Run time is a report, never a verdict.
    console.log(`stage matrix fence, ms per cell: ${times.join(', ')}`);
  });

  test('with mergeLane every system-view shape is pinned free of --strict findings', () => {
    const cells = CELLS.filter((c) => c.view === 'mergeLane').map((c) => baseline[cellKey(c)]);
    expect(cells.map(({ status, di, strict }) => ({ status, di, strict }))).toEqual(cells.map(() => ({ status: 'ok', di: [], strict: 0 })));
    // the two run below do have findings with the plain system view
    expect(MERGE_LANE_FENCE_CELLS.map((c) => baseline[cellKey({ ...c, view: 'baseline' })].strict)).toEqual([1, 2]);
  });

  test('with the acceptance views every shape is pinned free of --strict findings, except the declared order of M22 (DI05)', () => {
    const cells = CELLS.filter((c) => c.view === 'acceptance');
    expect(cells).toHaveLength(45);
    const failing = cells.filter((c) => baseline[cellKey(c)].status !== 'ok' || baseline[cellKey(c)].strict !== 0);
    expect(failing.map(cellKey)).toEqual(['M22 × P × acceptance']);
    expect(baseline['M22 × P × acceptance'].di.map((d) => d.split(':')[0])).toEqual(Array(6).fill('DI05'));
  });

  test.each([...FENCE_CELLS, ...MERGE_LANE_FENCE_CELLS].map((c) => [cellKey(c), c]))('%s gives the pinned findings', (key, cell) => {
    const got = runCellInChild(cell);
    times.push(`${key} ${got.ms ?? got.status}`);
    const pinned = baseline[key];
    const record = ({ status, di, strict, message }) => ({ status, di, strict, message });
    expect(record(got)).toEqual(record(pinned));
  }, CELL_TIMEOUT_MS + 10000);
});

describe('stage matrix runner', () => {
  const ok = { status: 'ok', di: [], strict: 0, ms: 1 };

  test('a crashed cell is never written into the baseline', () => {
    const crashed = { status: 'crashed', di: null, strict: null, ms: null, message: 'boom' };
    expect(() => mergeBaseline({ 'Z × P × baseline': ok }, { 'Z × P × baseline': crashed })).toThrow(/not written, crashed: Z × P × baseline/);
  });

  test('a new timeout is written and named, a pinned one is not named again; the order is the matrix order', () => {
    const timeout = { status: 'timeout', di: null, strict: null, ms: 120000 };
    const results = { 'Z × P × baseline': timeout, 'M1 × P × baseline': ok };
    const first = mergeBaseline({}, results);
    expect(first.newTimeouts).toEqual(['Z × P × baseline']);
    expect(Object.keys(first.baseline)).toEqual(['M1 × P × baseline', 'Z × P × baseline']);
    expect(mergeBaseline(first.baseline, results).newTimeouts).toEqual([]);
  });

  test('a refusal for another reason is a change', () => {
    const refused = (message) => ({ status: 'rejected', di: [], strict: null, ms: 1, message });
    expect(compareCell(refused('a'), refused('b')).changed).toBe(true);
    expect(compareCell(refused('a'), refused('a')).changed).toBe(false);
  });

  test.each([['--write-baselineX'], ['--variant=P,X'], ['--view=baseline,x']])('%s is refused with exit 2', (arg) => {
    const res = spawnSync(process.execPath, [fileURLToPath(new URL('./stage-matrix.mjs', import.meta.url)), '--shape=M10', arg], { encoding: 'utf8', timeout: 30000 });
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/unknown/);
  }, 40000);
});
