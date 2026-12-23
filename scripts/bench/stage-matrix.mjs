#!/usr/bin/env node
/**
 * stage-matrix.mjs
 *
 * The stage matrix: wide parallel stages drawn the way a downstream adapter draws them
 * (tests/support/stage-builder.mjs), each shape in up to three variants (P pooled with two partners,
 * S system view with lanes, E 1.x) and with two views (the adapter's call today, `baseline`; the view
 * with the view keys planned for 4.1.0, `acceptance`). S has a third view, `mergeLane`: the system view with
 * `lanes: { by: 'system', mergeLane: 'predecessors' }` and nothing else. Every cell runs in its own child process with a
 * limit of 120 s, the limit of the adapter; a cell over it is `timeout`.
 *
 * A cell's record: `status` (`ok`, `blocked` — the rules stopped the pipeline —, `rejected` — the view
 * gate refused the view —, `timeout`, `crashed`), `di` (every DI finding as `<code>:<elements joined by
 * ">">`, in the order di-check reports them), `strict` (the number of findings `--strict` fails on,
 * strict-verdict.js; 0 means the CLI would exit 0) and `ms` (the pipeline's run time in the child,
 * without the start of Node).
 *
 * The pinned state is tests/bench/stage-matrix-baseline.json, first written on v4.0.0. stage-matrix.test.js
 * compares five rows of it, and two of the `mergeLane` cells, in the normal suite (status, DI findings and `--strict` count exactly; the run
 * time is a report). The whole matrix runs here.
 *
 * Usage, from scripts/: `npm run bench:stages -- [--shape=Z,M14] [--variant=P,S,E] [--view=baseline,acceptance,mergeLane] [--write-baseline]`.
 * Without `--write-baseline` it compares every cell it runs with the baseline and lists what appeared
 * and what disappeared (exit 1 when a cell differs). With it, the cells run replace their entries in the
 * baseline; a repair should then show removals only. A crashed cell is never written: the baseline then
 * stays as it is and the run exits 1. A cell that newly times out is written with a warning.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainModule } from '../shared/entry-point.js';
import { buildStage } from '../../tests/support/stage-builder.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
export const BASELINE_PATH = join(__dirname, '..', '..', 'tests', 'bench', 'stage-matrix-baseline.json');
export const CELL_TIMEOUT_MS = 120000;

// The rows of the matrix (M1–M22 and Z, the numbering of the adapter's findings): shape (R routes, A automatic steps, F fallback pairs, N neighbours),
// variants, and options outside the view. Z is the acceptance shape: r2 a7 f1 with neighbours.
const Z = { routes: 2, autos: 7, fallbacks: 1, neighbours: true };
export const ROWS = [
  { id: 'M1', shape: { routes: 1, autos: 2, neighbours: true } },
  { id: 'M2', shape: { routes: 2, autos: 2, neighbours: true } },
  { id: 'M3', shape: { routes: 3, autos: 1, neighbours: true } },
  { id: 'M4', shape: { routes: 3, autos: 2 } },
  { id: 'M5', shape: { routes: 4, autos: 1, neighbours: true } },
  { id: 'M6', shape: { routes: 5, autos: 2, neighbours: true } },
  { id: 'M7', shape: { routes: 6 } },
  { id: 'M8', shape: { routes: 10 } },
  { id: 'M9', shape: { routes: 10, neighbours: true } },
  { id: 'M10', shape: { routes: 2, autos: 1, fallbacks: 1, neighbours: true } },
  { id: 'M11', shape: { routes: 3, fallbacks: 3, neighbours: true } },
  { id: 'M12', shape: { fallbacks: 10, neighbours: true } },
  { id: 'M13', shape: { routes: 3, autos: 1, fallbacks: 1, neighbours: true } },
  { id: 'M14', shape: { routes: 3, autos: 2, neighbours: true }, variants: ['P', 'S', 'E'] },
  { id: 'M15', shape: { routes: 8, autos: 2 } },
  { id: 'M16', shape: { routes: 10, autos: 1 } },
  { id: 'M17', shape: { routes: 10, autos: 1, neighbours: true } },
  { id: 'M18', shape: { routes: 5, autos: 1, neighbours: true } },
  { id: 'M19', shape: { routes: 6, autos: 1, neighbours: true } },
  { id: 'M20', shape: { routes: 6, neighbours: true } },
  { id: 'Z', shape: Z },
  // Z with a two-line error-state note on all seven automatic steps: the stress shape for DI10, pooled only.
  { id: 'M21', shape: { ...Z, errorNotes: 7 }, variants: ['P'] },
  // Z with the participants in declared order (both partners below): documentation only, pooled only.
  { id: 'M22', shape: Z, variants: ['P'], options: { poolOrder: 'declared' } },
];
const DEFAULT_VARIANTS = ['P', 'S'];
export const VIEWS = ['baseline', 'acceptance'];
/** The views of the S variant: `mergeLane` needs lanes per system, so P and E have no such cell. */
const VIEWS_OF = { S: [...VIEWS, 'mergeLane'] };
const VIEW_KEY = { baseline: 'baselineView', acceptance: 'acceptanceView', mergeLane: 'mergeLaneView' };

/** The shape of a row, for buildStage. */
export function shapeOf(rowId) {
  const row = ROWS.find((r) => r.id === rowId);
  if (!row) throw new Error(`stage matrix: no row "${rowId}"`);
  return { ...row.shape };
}

export const cellKey = ({ row, variant, view }) => `${row} × ${variant} × ${view}`;

/** Every cell: row × its variants × the views of the variant, in row order. */
export const CELLS = ROWS.flatMap((r) => (r.variants ?? DEFAULT_VARIANTS)
  .flatMap((variant) => (VIEWS_OF[variant] ?? VIEWS).map((view) => ({ row: r.id, variant, view }))));

/** The cells the normal suite runs (stage-matrix.test.js): Z (P, S), M14 (P, E), M10 (P), both views. */
export const FENCE_CELLS = [['Z', 'P'], ['Z', 'S'], ['M14', 'P'], ['M14', 'E'], ['M10', 'P']]
  .flatMap(([row, variant]) => VIEWS.map((view) => ({ row, variant, view })));

/** The `mergeLane` cells the normal suite runs: both shapes fail `--strict` with the plain system view (DI08, DI11). */
export const MERGE_LANE_FENCE_CELLS = ['M2', 'M10'].map((row) => ({ row, variant: 'S', view: 'mergeLane' }));

/** One cell in this process. */
export async function runCell({ row, variant, view }) {
  // Imported here so a parent that only spawns children does not load the pipeline.
  const { runPipeline } = await import('../bpmn/pipeline.js');
  const { ViewRejectedError } = await import('../shared/view.js');
  const { strictFindings } = await import('../bpmn/strict-verdict.js');
  const r = ROWS.find((x) => x.id === row);
  const stage = buildStage({ ...r.shape, variant });
  const { model, catalog } = stage;
  const v = stage[VIEW_KEY[view]];
  const opts = { ...(catalog ? { catalog } : {}), ...(v ? { view: v } : {}), ...(r.options ?? {}) };
  const t0 = performance.now();
  let result;
  try {
    result = await runPipeline(model, opts);
  } catch (e) {
    if (!(e instanceof ViewRejectedError)) throw e;
    return { status: 'rejected', di: [], strict: null, ms: Math.round(performance.now() - t0), message: e.message };
  }
  const ms = Math.round(performance.now() - t0);
  const di = (result.diagnostics?.issues ?? []).map((i) => `${i.code}:${(i.elements ?? []).join('>')}`);
  return { status: result.bpmnXml ? 'ok' : 'blocked', di, strict: strictFindings(result).length, ms };
}

const MARK = '@@stage-cell ';

/** One cell in a child process with the 120 s limit; `timeout` or `crashed` when it does not answer. */
export function runCellInChild(cell, { timeoutMs = CELL_TIMEOUT_MS } = {}) {
  const res = spawnSync(process.execPath, [__filename, `--cell=${cellKey(cell)}`], {
    encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error?.code === 'ETIMEDOUT' || res.signal === 'SIGTERM') return { status: 'timeout', di: null, strict: null, ms: timeoutMs };
  const line = (res.stdout ?? '').split('\n').find((l) => l.startsWith(MARK));
  if (res.status !== 0 || !line) {
    return { status: 'crashed', di: null, strict: null, ms: null, message: (res.stderr ?? '').trim().split('\n').slice(-3).join(' | ') };
  }
  return JSON.parse(line.slice(MARK.length));
}

/** What appeared and what disappeared between a pinned and a new record. */
export function compareCell(pinned, got) {
  if (!pinned) return { changed: true, note: 'not in the baseline' };
  const was = new Set(pinned.di ?? []), now = new Set(got.di ?? []);
  const gone = [...was].filter((d) => !now.has(d)), added = [...now].filter((d) => !was.has(d));
  // A refusal counts with its reason: a view refused for something else is a change.
  const reason = pinned.status === 'rejected' && got.status === 'rejected' && pinned.message !== got.message;
  const changed = pinned.status !== got.status || pinned.strict !== got.strict || reason
    || JSON.stringify(pinned.di) !== JSON.stringify(got.di);
  return { changed, gone, added };
}

/**
 * The baseline with the new records in, in matrix order, so a rewrite diffs line by line. Throws when a
 * cell crashed: a crash is no state to pin. `newTimeouts` names the cells that did not time out before.
 */
export function mergeBaseline(baseline, results) {
  const crashed = Object.keys(results).filter((k) => results[k].status === 'crashed');
  if (crashed.length) throw new Error(`stage matrix: baseline not written, crashed: ${crashed.join(', ')}`);
  const newTimeouts = Object.keys(results).filter((k) => results[k].status === 'timeout' && baseline[k]?.status !== 'timeout');
  const merged = { ...baseline, ...results };
  return { baseline: Object.fromEntries(CELLS.map(cellKey).filter((k) => merged[k]).map((k) => [k, merged[k]])), newTimeouts };
}

function parseList(args, name) {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3).split(',').filter(Boolean) : null;
}

async function main() {
  const args = process.argv.slice(2);
  const cellArg = args.find((a) => a.startsWith('--cell='));
  if (cellArg) {
    const key = cellArg.slice('--cell='.length);
    const cell = CELLS.find((c) => cellKey(c) === key);
    if (!cell) throw new Error(`stage matrix: no cell "${key}"`);
    // The pipeline's own console output must not mix with the record: it goes to stderr.
    console.log = (...a) => process.stderr.write(`${a.join(' ')}\n`);
    process.stdout.write(`${MARK}${JSON.stringify(await runCell(cell))}\n`);
    return;
  }
  const unknown = args.filter((a) => a !== '--write-baseline' && !['--shape=', '--variant=', '--view='].some((k) => a.startsWith(k)));
  if (unknown.length) {
    console.error(`unknown argument(s): ${unknown.join(' ')}\nUsage: npm run bench:stages -- [--shape=Z,M14] [--variant=P,S,E] [--view=baseline,acceptance,mergeLane] [--write-baseline]`);
    process.exit(2);
  }
  const shapes = parseList(args, 'shape'), variants = parseList(args, 'variant'), views = parseList(args, 'view');
  const write = args.includes('--write-baseline');
  for (const s of shapes ?? []) shapeOf(s); // an unknown row throws
  const badValues = [...(variants ?? []).filter((v) => !CELLS.some((c) => c.variant === v)), ...(views ?? []).filter((v) => !CELLS.some((c) => c.view === v))];
  if (badValues.length) { console.error(`unknown variant or view: ${badValues.join(', ')}`); process.exit(2); }
  const cells = CELLS.filter((c) => (!shapes || shapes.includes(c.row)) && (!variants || variants.includes(c.variant)) && (!views || views.includes(c.view)));
  if (!cells.length) { console.error('no cell matches'); process.exit(2); }

  const baseline = existsSync(BASELINE_PATH) ? JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) : {};
  const results = {};
  let differing = 0;
  for (const cell of cells) {
    const key = cellKey(cell);
    const got = runCellInChild(cell);
    results[key] = got;
    const cmp = compareCell(baseline[key], got);
    const summary = got.status === 'ok' || got.status === 'blocked'
      ? `${got.status}, strict ${got.strict}, ${got.di.length} DI${got.di.length ? ` (${[...new Set(got.di.map((d) => d.split(':')[0]))].join(', ')})` : ''}`
      : `${got.status}${got.message ? `: ${got.message.slice(0, 120)}` : ''}`;
    console.log(`${key.padEnd(28)} ${String(got.ms ?? '-').padStart(6)} ms  ${summary}`);
    if (!write && cmp.changed) {
      differing++;
      if (cmp.note) console.log(`    ${cmp.note}`);
      for (const d of cmp.gone ?? []) console.log(`    - ${d}`);
      for (const d of cmp.added ?? []) console.log(`    + ${d}`);
      if (cmp.gone && !cmp.gone.length && !cmp.added.length) console.log(`    was: ${baseline[key].status}, strict ${baseline[key].strict}${baseline[key].message ? `: ${baseline[key].message}` : ''}`);
    }
  }
  if (write) {
    const { baseline: next, newTimeouts } = mergeBaseline(baseline, results);
    if (newTimeouts.length) console.error(`warning: newly timed out, written as timeout: ${newTimeouts.join(', ')}`);
    writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`${Object.keys(results).length} cell(s) written -> ${BASELINE_PATH}`);
    return;
  }
  console.log(`${cells.length} cell(s), ${differing} differ from the baseline`);
  if (differing) process.exit(1);
}

if (isMainModule(import.meta.url, process.argv[1])) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
