#!/usr/bin/env node
/**
 * v2-output-hashes.mjs
 *
 * The five golden diagrams, generated with default options: tests/fixtures-v2/bestellung.json
 * with its catalogue, once in view `rollen` and once in view `einheiten` (design 9, slice 1), and
 * tests/fixtures-v2/organigramm.json, the same model on a catalogue whose units nest with `partOf`,
 * in view `organigramm`: the one diagram with lanes nested along the organigram, including
 * a unit's own lane. The fixtures live outside tests/fixtures/ so no folder-driven 1.x test reads
 * them; their hashes live in tests/bench/v2-output-hashes.json, apart from default-output-hashes.json.
 * The fourth pair, tests/fixtures-v2/bestellung-systeme.json (format 2.1, the same process with a system
 * on each task) in view `systeme`, earns its place because the system view is the only new lane path.
 * The fifth pair, tests/fixtures-v2/bestellung-daten.json (format 2.1, the same process with data access on three
 * tasks) in view `rollen`, earns its place because it is the only diagram that draws data references: two data
 * objects, a collection and a data store, placed in a row below their step with native data associations.
 * One more entry has a hash but no golden files: the system view with `lanes.mergeLane: 'predecessors'`, which no
 * shipped view sets, on a generated stage (tests/support/stage-builder.mjs) of one route, whose merge has
 * agreeing predecessors and moves, and one fallback pair, whose merge has disagreeing ones and stays.
 * A second such entry adds `layout.reserveAttachedSpace` on a stage with an abort note, an error note and two
 * boundary events: the larger ELK boxes, the docks and the boundary flows it changes.
 * No more pairs than these five: the flat level view adds no layout path the two flat goldens do
 * not already draw, and is pinned by unit tests instead.
 *
 * Rewrite the hash file and the ten golden files: `node bench/v2-output-hashes.mjs` from `scripts/`.
 * Regenerate only when a change to the 2.0 output is intended, after inspecting the diff like a golden.
 * Fenced by v2-output-hashes.test.js.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPipeline } from '../bpmn/pipeline.js';
import { loadCatalog } from '../shared/catalog.js';
import { loadNamedView } from '../shared/view.js';
import { isMainModule } from '../shared/entry-point.js';
import { buildStage, MERGE_LANE_VIEW, SYSTEMS_ACCEPTANCE } from '../../tests/support/stage-builder.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const FIXTURES_V2_DIR = join(__dirname, '..', '..', 'tests', 'fixtures-v2');
export const V2_SNAPSHOT_PATH = join(__dirname, '..', '..', 'tests', 'bench', 'v2-output-hashes.json');

export const V2_PAIRS = [['bestellung.json', 'rollen'], ['bestellung.json', 'einheiten'], ['organigramm.json', 'organigramm'], ['bestellung-systeme.json', 'systeme'], ['bestellung-daten.json', 'rollen']];

const sha = (s) => createHash('sha256').update(s).digest('hex');

/** Golden file basename (no extension) of a pair: `bestellung.rollen`. */
export const goldenBase = (name, viewName) => `${name.replace(/\.json$/, '')}.${viewName}`;

/** One pair, generated with default options: `{ bpmnXml, svg, validation }`. */
export async function generateV2(name, viewName) {
  const model = JSON.parse(readFileSync(join(FIXTURES_V2_DIR, name), 'utf8'));
  const catalog = loadCatalog(join(FIXTURES_V2_DIR, model.catalog));
  const { bpmnXml, svg, validation } = await runPipeline(model, { catalog, view: loadNamedView(viewName) });
  return { bpmnXml, svg, validation };
}

/** The `mergeLane` entry; `view` is there so a test can compare with the plain system view. */
export const MERGE_LANE_ENTRY = 'stage r1 f1 × systems, lanes.mergeLane predecessors';
export async function generateMergeLane(view = MERGE_LANE_VIEW) {
  const { model, catalog } = buildStage({ routes: 1, fallbacks: 1, variant: 'S' });
  const { bpmnXml, svg } = await runPipeline(model, { catalog, view });
  return { bpmnXml, svg };
}

/** The `reserveAttachedSpace` entry; `view` as above. */
export const RESERVE_ENTRY = 'stage r1 a1 f1, error note × systems, lanes.mergeLane predecessors, layout.reserveAttachedSpace';
export async function generateReserve(view = SYSTEMS_ACCEPTANCE) {
  const { model, catalog } = buildStage({ routes: 1, autos: 1, fallbacks: 1, errorNotes: 1, variant: 'S' });
  const { bpmnXml, svg } = await runPipeline(model, { catalog, view });
  return { bpmnXml, svg };
}

/** { "<model> × <view>": { xml, svg } } for every pair, then the mergeLane and the reserveAttachedSpace entry. */
export async function computeV2Hashes() {
  const out = {};
  for (const [name, viewName] of V2_PAIRS) {
    const r = await generateV2(name, viewName);
    out[`${name} × ${viewName}`] = { xml: sha(r.bpmnXml), svg: sha(r.svg) };
  }
  const m = await generateMergeLane();
  out[MERGE_LANE_ENTRY] = { xml: sha(m.bpmnXml), svg: sha(m.svg) };
  const a = await generateReserve();
  out[RESERVE_ENTRY] = { xml: sha(a.bpmnXml), svg: sha(a.svg) };
  return out;
}

if (isMainModule(import.meta.url, process.argv[1])) {
  for (const [name, viewName] of V2_PAIRS) {
    const r = await generateV2(name, viewName);
    const base = join(FIXTURES_V2_DIR, goldenBase(name, viewName));
    writeFileSync(`${base}.expected.bpmn`, r.bpmnXml);
    writeFileSync(`${base}.expected.svg`, r.svg);
  }
  const h = await computeV2Hashes();
  writeFileSync(V2_SNAPSHOT_PATH, JSON.stringify(h, null, 2) + '\n');
  console.log(`${Object.keys(h).length} entries -> ${V2_SNAPSHOT_PATH}`);
}
