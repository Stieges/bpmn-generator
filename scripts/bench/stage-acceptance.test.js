/**
 * Acceptance of the wide stage (shape Z of the stage matrix: two route-before-work blocks, seven
 * automatic steps and one fallback pair between neighbours, an abort note under each route's user
 * task), from committed fixtures in tests/fixtures-v2/stufen/: pooled with two partners (P) and as a
 * system view with lanes (S). The CLI runs with `--strict` and the views that set the keys new in
 * 4.1.0; the adapter's calls today are the baseline, which must not get worse than the pinned state of
 * the matrix (tests/bench/stage-matrix-baseline.json).
 *
 * The limit of 20 s per variant is on the wall-clock time of one CLI run, taken as the faster of the
 * two runs the determinism check needs anyway: a stall on a loaded machine hits one of them, a slower
 * generator both. A run takes one to three seconds on an idle machine, so the limit is no benchmark.
 *
 * Shape Z passes `--strict` without the new keys too, so a clean run says nothing about them: each key,
 * and `--view` on the CLI, must also change the drawing.
 */
import { describe, test, expect, beforeAll, afterAll, jest } from '@jest/globals';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// The heap guard of the search looks at the heap of the whole process, and a Jest worker carries what
// the test files before this one left behind: on CI that stopped a search here. The searches of this
// file see a fixed reading instead; the guard itself is tested in
// bpmn/workflow-net-limit.test.js.
const v8 = await import('node:v8');
jest.unstable_mockModule('node:v8', () => ({ ...v8, getHeapStatistics: () => ({ ...v8.getHeapStatistics(), used_heap_size: 1 }) }));
const { runPipeline } = await import('../bpmn/pipeline.js');
const { strictFindings } = await import('../bpmn/strict-verdict.js');
const { buildStage } = await import('../../tests/support/stage-builder.mjs');
const { BASELINE_PATH, shapeOf } = await import('./stage-matrix.mjs');

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..', '..');
const FIXTURES = join(ROOT, 'tests', 'fixtures-v2', 'stufen');
const CLI = join(ROOT, 'scripts', 'bpmn', 'pipeline.js');
const STRICT_PROFILE = join(ROOT, 'rules', 'strict-profile.json');
const LIMIT_MS = 20000;
// Per spawned run; far above the limit, so that a slow run fails on the limit with its time.
const SPAWN_TIMEOUT_MS = 120000;

const path = (name) => join(FIXTURES, `${name}.json`);
const read = (name) => JSON.parse(readFileSync(path(name), 'utf8'));

/** The drawing alone: every shape and waypoint, without the name of the view the XML carries. */
const drawingOf = (xml) => xml.match(/<(?:dc:Bounds|di:waypoint)\b[^>]*>/g);

const P = 'ausleihe-breite-stufe';
const S = 'ausleihe-breite-stufe-systeme';

const RUNS = [
  { name: 'acceptance P', variant: 'P', model: P, view: 'abnahme-gepoolt-view', strict: true },
  { name: 'acceptance S', variant: 'S', model: S, view: 'abnahme-systeme-view', strict: true },
  { name: 'baseline P', variant: 'P', model: P, view: null, strict: true },
  // The adapter's system view: judged against the pinned state below, not by --strict.
  { name: 'baseline S', variant: 'S', model: S, view: 'grundlinie-systeme-view', strict: false },
];

describe('wide stage fixtures', () => {
  test.each([['P', P, 'abnahme-gepoolt-view', null], ['S', S, 'abnahme-systeme-view', 'grundlinie-systeme-view']])(
    'variant %s is what the stage builder draws for shape Z', (variant, model, acceptance, baseline) => {
      const stage = buildStage({ ...shapeOf('Z'), variant });
      expect(read(model)).toEqual(stage.model);
      expect(read(`${model}-catalog`)).toEqual(stage.catalog);
      expect(read(acceptance)).toEqual(stage.acceptanceView);
      expect(baseline ? read(baseline) : null).toEqual(stage.baselineView);
    },
  );
});

describe('wide stage, CLI', () => {
  let dir;
  const drawn = {};
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'stage-acceptance-')); });
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

  test.each(RUNS.map((r) => [r.name, r]))('%s: exit 0, the same XML twice, under 20 s', (name, run) => {
    const once = (n) => {
      const base = join(dir, `${run.variant}-${run.strict}-${run.view ?? 'none'}-${n}`);
      const args = [CLI, path(run.model), base, ...(run.strict ? ['--strict'] : []), '--catalog', path(`${run.model}-catalog`),
        ...(run.view ? ['--view', path(run.view)] : [])];
      const t0 = performance.now();
      const res = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: SPAWN_TIMEOUT_MS });
      const ms = performance.now() - t0;
      expect({ status: res.status, signal: res.signal, stderr: res.status === 0 ? '' : res.stderr }).toEqual({ status: 0, signal: null, stderr: '' });
      return { ms, xml: readFileSync(`${base}.bpmn`, 'utf8') };
    };
    const first = once(1), second = once(2);
    console.log(`${name}: ${Math.round(first.ms)} ms, ${Math.round(second.ms)} ms`);
    drawn[name] = drawingOf(first.xml);
    expect(second.xml).toBe(first.xml);
    expect(Math.min(first.ms, second.ms)).toBeLessThan(LIMIT_MS);
  }, 2 * SPAWN_TIMEOUT_MS + 10000);

  test.each(['P', 'S'])('variant %s: the acceptance view changes the drawing', (variant) => {
    expect(drawn[`acceptance ${variant}`].length).toBeGreaterThan(0);
    expect(drawn[`acceptance ${variant}`]).not.toEqual(drawn[`baseline ${variant}`]);
  });
});

describe('wide stage, API', () => {
  const run = (model, view, opts = {}) => runPipeline(read(model), {
    catalog: read(`${model}-catalog`), ...(view ? { view: read(view) } : {}), ...opts,
  });

  test.each(RUNS.filter((r) => !r.strict || !r.view).map((r) => [r.name, r]))(
    '%s is not worse than the pinned state of the matrix', async (name, r) => {
      const pinned = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))[`Z × ${r.variant} × baseline`];
      const result = await run(r.model, r.view);
      const di = (result.diagnostics?.issues ?? []).map((i) => `${i.code}:${(i.elements ?? []).join('>')}`);
      const strict = strictFindings(result).length;
      console.log(`${name}: strict ${strict} (pinned ${pinned.strict}), DI ${di.join(', ') || 'none'}`);
      expect(result.bpmnXml).toBeTruthy();
      expect(di.filter((d) => !pinned.di.includes(d))).toEqual([]);
      expect(strict).toBeLessThanOrEqual(pinned.strict);
    }, SPAWN_TIMEOUT_MS,
  );

  test('each new key of the system view changes the drawing on its own', async () => {
    const view = read('abnahme-systeme-view');
    const draw = async (v) => drawingOf((await runPipeline(read(S), { catalog: read(`${S}-catalog`), view: v })).bpmnXml);
    const both = await draw(view);
    expect(both.length).toBeGreaterThan(0);
    expect(await draw({ ...view, lanes: 'system' })).not.toEqual(both);
    expect(await draw({ ...view, layout: {} })).not.toEqual(both);
  }, SPAWN_TIMEOUT_MS);

  test.each(RUNS.map((r) => [r.name, r]))('%s with the strict profile: the workflow net is searched fully, no WF finding', async (name, r) => {
    const result = await run(r.model, r.view, { ruleProfile: STRICT_PROFILE, workflowNet: { maxStates: 50000 } });
    const { errors, findings, metrics } = result.validation;
    expect(errors).toEqual([]);
    expect(findings.filter((f) => f.code.startsWith('WF'))).toEqual([]);
    const nets = Object.values(metrics.workflowNet);
    expect(nets).toHaveLength(1);
    // A stopped search gives the info WF_LIMIT, which the response does not carry: the metrics say it.
    expect(nets[0]).toMatchObject({ truncated: false, stopReason: null, deadTransitions: 0, deadlockStates: 0, sinkReached: true });
  }, SPAWN_TIMEOUT_MS);
});
