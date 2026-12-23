#!/usr/bin/env node
/**
 * view-metrics.mjs
 *
 * Layout figures of one view (or of the output without a view) over a pinned fixture list: per
 * fixture and in total the crossings, the bends and the length of the sequence flows, the area of the
 * drawing, the label collisions, the DI05 findings and the overlapping length. The list is pinned so
 * that figures stay comparable when fixtures are added.
 *
 * CLI, from `scripts/`: `node bench/view-metrics.mjs [--view=<name|path>] [--fixtures=a,b]` prints
 * JSON. Fixture names are paths below tests/fixtures/. Fenced by view-metrics.test.js.
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPipeline } from '../bpmn/pipeline.js';
import { isViewName, loadNamedView } from '../shared/view.js';
import { isMainModule } from '../shared/entry-point.js';
import { measureLayout, summarize } from './layout-metrics.mjs';
import { flowMetrics } from './flow-metrics.mjs';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tests', 'fixtures');

/** The top-level fixtures of v4.0.0 that lay out. Typed in on purpose, never read from disk. */
export const V4_FIXTURES = Object.freeze([
  'all-element-classes.json',
  'artifacts-laneless-pool.json',
  'boundary-event-shapes.json',
  'bpmn-generator-pipeline.json',
  'dense-edge-labels.json',
  'example-bestellung-versand.json',
  'example-kreditantrag.json',
  'example-onboarding.json',
  'example-rechnungspruefung.json',
  'example-schadenmeldung.json',
  'example-urlaubsantrag.json',
  'expanded-subprocess.json',
  'long-lane-names.json',
  'loop-with-join.json',
  'message-flow-participant-ports.json',
  'messageflow-to-subprocess.json',
  'multi-pool-collaboration.json',
  'nested-lanes-role-system.json',
  'parallel-split-join.json',
  'realistic-collaboration.json',
  'simple-approval.json',
  'sparse-lanes.json',
  'subprocess-child-fidelity.json',
  'subprocess-collapsed-children.json',
  'subprocess-merge-fanout.json',
  'wide-pipeline.json',
  'wrapping-back-edge.json',
]);

async function measureFixture(name, opts) {
  const raw = readFileSync(join(fixturesDir, name), 'utf8');
  const lc = () => JSON.parse(raw);
  const r = await runPipeline(lc(), opts);
  if (!r.coordMap) throw new Error(`${name}: the rules block this model, so there is no layout to measure`);
  const m = await measureLayout(lc(), opts);
  const s = summarize(m);
  const fm = flowMetrics(r.coordMap, lc());
  const boxes = Object.values(r.coordMap.coords);
  const width = Math.max(...boxes.map((b) => b.x + b.w)) - Math.min(...boxes.map((b) => b.x));
  const height = Math.max(...boxes.map((b) => b.y + b.h)) - Math.min(...boxes.map((b) => b.y));
  return {
    crossings: m.crossings,
    // Bends and length are read from the model as written, without edge ids filled in: the flows of
    // a model whose edges have no `id` (nested-lanes-role-system) count as 0 bends and 0 px. Kept,
    // so the totals stay comparable with the figures they were first measured with.
    bends: Math.round(fm.seq.bendsMean * fm.seq.n),
    len: fm.seq.lengthTotal,
    areaK: Math.round((width * height) / 1000),
    labelHits: s.labelOwnEdge + s.labelLabel + s.labelNode + s.labelLaneLine + s.labelFar,
    di05: m.diCodes.DI05 ?? 0,
    overlapLen: s.overlapLen,
  };
}

/**
 * @param {object} [options]
 * @param {string|object|null} [options.view] - a shipped view name, a view file path or a view object
 * @param {string[]} [options.fixtures] - paths below tests/fixtures/
 * @returns {Promise<{ perFixture: Object<string, object>, total: object }>} `total` sums the rows; `n` counts them
 */
export async function measureView({ view = null, fixtures = V4_FIXTURES } = {}) {
  const opts = view ? { view: typeof view === 'string' && isViewName(view) ? loadNamedView(view) : view } : {};
  const perFixture = {};
  const total = {};
  for (const name of fixtures) {
    const row = await measureFixture(name, opts);
    perFixture[name] = row;
    for (const [key, value] of Object.entries(row)) total[key] = (total[key] ?? 0) + value;
  }
  total.n = Object.keys(perFixture).length;
  return { perFixture, total };
}

if (isMainModule(import.meta.url, process.argv[1])) {
  const options = {};
  for (const arg of process.argv.slice(2)) {
    const [, key, value] = arg.match(/^--(view|fixtures)=(.+)$/) ?? [];
    if (!key) {
      console.error('Usage: node bench/view-metrics.mjs [--view=<name|path>] [--fixtures=a,b]');
      process.exit(2);
    }
    options[key] = key === 'fixtures' ? value.split(',') : value;
  }
  console.log(JSON.stringify(await measureView(options), null, 2));
}
