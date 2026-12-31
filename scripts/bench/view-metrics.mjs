#!/usr/bin/env node
/**
 * view-metrics.mjs
 *
 * Layout figures of one view (or of the output without a view) over a pinned fixture list, per
 * fixture and in total. The list is pinned so that figures stay comparable when fixtures are added.
 *   crossings   sequence-flow crossings
 *   bends, len  bends and length of the sequence flows
 *   areaK       bounding box of the node boxes only, in 1000 px² (no pool or lane frames, routes or labels)
 *   labelHits   edge labels only: on their own route, on each other, on a node, across a lane
 *               separator, or too far from their own route
 *   di05        DI05 findings
 *   overlapLen  px that sequence and message flows run on top of each other
 *   fwdLeft     forward sequence flows that run from right to left (forwardLeftwardFlows)
 *   fwdSrcRight, fwdSrcN  forward sequence flows that leave a step or event to the right, of how many
 *               (gateways and boundary events left out; sideMetrics)
 *   fwdTgtLeft, fwdTgtN   the same for flows that enter a step or event from the left
 *   back4       back edges with four bends or more
 *   unmeasured  routes of the drawing that are neither a measured sequence flow nor a measured
 *               message flow (associations are not measured by design and not counted)
 * The measures read the model as drawn: with the flows a view derives and without the steps it hides.
 *
 * CLI, from `scripts/`: `node bench/view-metrics.mjs [--view=<name|path>] [--fixtures=a,b]` prints
 * JSON. Fixture names are paths below tests/fixtures/. Fenced by view-metrics.test.js.
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPipeline } from '../bpmn/pipeline.js';
import { modelFormat } from '../bpmn/schema-gate.js';
import { resolveFields, formLanes } from '../bpmn/model-v2.js';
import { reduceView } from '../bpmn/view-reduce.js';
import { applyDerivations } from '../bpmn/derivations.js';
import { normalizeEdgeIds } from '../bpmn/topology.js';
import { isViewName, loadNamedView, loadView, resolveViewOptions } from '../shared/view.js';
import { loadCliCatalog } from '../shared/catalog.js';
import { isMainModule } from '../shared/entry-point.js';
import { measureLayout, summarize } from './layout-metrics.mjs';
import { flowMetrics, buildFlowContext } from './flow-metrics.mjs';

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

/**
 * The one pinned fixture whose flows have no `id`. The pinned totals were first measured without
 * them, so they stay unmeasured here and count as `unmeasured`: bends, length, crossings and
 * overlapLen all skip them (the label hits, the area and DI05 do not). Every other model is measured
 * with the ids filled in.
 */
const IDLESS_UNMEASURED = 'nested-lanes-role-system.json';

/**
 * The model the pipeline draws under `opts`, built by the same exported steps runPipeline takes
 * (2.x fields and lanes, hidden steps, derivations), with the edge ids it fills in. With `keepIdless`
 * a sequence flow the author gave no `id` stays without one and is not measured.
 */
function drawnModel(model, opts, keepIdless) {
  const view = resolveViewOptions(opts.view == null ? null : loadView(opts.view), {});
  const v2 = modelFormat(model) === '2';
  const fields = v2 ? resolveFields(model, { catalog: opts.catalog, viewName: view.viewName ?? 'default' }) : null;
  const source = v2 ? fields.lc : model;
  let lc = normalizeEdgeIds(source);
  const written = new Set(buildFlowContext(source).seqEdges.map((e) => e.id));
  const assigned = new Set(buildFlowContext(lc).seqEdges.map((e) => e.id).filter((id) => !written.has(id)));
  if (v2) {
    lc = formLanes(lc, fields.resolved, { lanes: view.lanes ?? 'role' }).lc;
    if (view.hide !== undefined) lc = reduceView(lc, fields.resolved, { hide: view.hide }).lc;
  }
  lc = applyDerivations(lc, view.derivations).lc;
  if (keepIdless) for (const e of buildFlowContext(lc).seqEdges) if (assigned.has(e.id)) delete e.id;
  return lc;
}

async function measureFixture(name, viewOpts) {
  const path = join(fixturesDir, name);
  const raw = readFileSync(path, 'utf8');
  const lc = () => JSON.parse(raw);
  // a 2.x model names its catalogue next to itself; a 1.x model has none
  const catalog = loadCliCatalog(lc(), { inputPath: path });
  const opts = catalog === undefined ? viewOpts : { ...viewOpts, catalog };
  const r = await runPipeline(lc(), opts);
  if (!r.coordMap) throw new Error(`${name}: the rules block this model, so there is no layout to measure`);
  const drawn = drawnModel(lc(), opts, name === IDLESS_UNMEASURED);
  const m = await measureLayout(lc(), opts, drawn);
  const s = summarize(m);
  const fm = flowMetrics(r.coordMap, drawn);
  const measured = new Set([...Object.keys(fm.seq.perEdge), ...Object.keys(fm.mf.perEdge)]);
  const associations = new Set((drawn.associations ?? []).map((a) => a.id));
  const boxes = Object.values(r.coordMap.coords);
  const width = Math.max(...boxes.map((b) => b.x + b.w)) - Math.min(...boxes.map((b) => b.x));
  const height = Math.max(...boxes.map((b) => b.y + b.h)) - Math.min(...boxes.map((b) => b.y));
  return {
    crossings: m.crossings,
    bends: Object.values(fm.seq.perEdge).reduce((sum, e) => sum + e.bends, 0),
    len: fm.seq.lengthTotal,
    areaK: Math.round((width * height) / 1000),
    labelHits: s.labelOwnEdge + s.labelLabel + s.labelNode + s.labelLaneLine + s.labelFar,
    di05: m.diCodes.DI05 ?? 0,
    overlapLen: s.overlapLen,
    fwdLeft: m.leftward.length,
    fwdSrcRight: m.sides.fwdSrcRight, fwdSrcN: m.sides.fwdSrcN,
    fwdTgtLeft: m.sides.fwdTgtLeft, fwdTgtN: m.sides.fwdTgtN,
    back4: m.sides.back4,
    unmeasured: Object.keys(r.coordMap.edgeCoords).filter((id) => !measured.has(id) && !associations.has(id)).length,
  };
}

/**
 * @param {object} [options]
 * @param {string|object|null} [options.view] - a shipped view name, a view file path or a view object
 * @param {string[]} [options.fixtures] - paths below tests/fixtures/; a repeated path is measured once
 * @returns {Promise<{ perFixture: Object<string, object>, total: object }>} `total` sums the rows; `n` counts them
 */
export async function measureView({ view = null, fixtures = V4_FIXTURES } = {}) {
  const opts = view ? { view: typeof view === 'string' && isViewName(view) ? loadNamedView(view) : view } : {};
  const perFixture = {};
  const total = {};
  for (const name of new Set(fixtures)) {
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
