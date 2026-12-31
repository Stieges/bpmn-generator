#!/usr/bin/env node
/**
 * view-output-hashes.mjs
 *
 * The "views" fence. For every view in VIEW_NAMES and every top-level Logic-Core fixture in
 * tests/fixtures/, the SHA-256 of the BPMN XML and of the SVG, with the layout switches as they ship
 * (config.json -> layout). A fixture the rules block is recorded as null. The entry `default` also
 * pins the output without a view, since that view is byte-identical to giving none.
 *
 * Snapshot: tests/bench/view-output-hashes.json. A mismatch means a view's output changed — intended
 * or not, decide like a golden.
 *
 * Rewrite the snapshot: `node bench/view-output-hashes.mjs` from `scripts/`. Regenerate only when a
 * view's output is meant to change (an elkjs update can move it), after inspecting the diff like a
 * golden. Fenced by view-output-hashes.test.js.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPipeline } from '../bpmn/pipeline.js';
import { loadNamedView } from '../shared/view.js';
import { isMainModule } from '../shared/entry-point.js';
import { FIXTURES } from './output-hashes.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(__dirname, '..', '..', 'tests', 'fixtures');
export const SNAPSHOT_PATH = join(__dirname, '..', '..', 'tests', 'bench', 'view-output-hashes.json');

export const VIEW_NAMES = ['default', 'schleifen-vorwaerts', 'lint-sauber', 'seitenregel'];

const DESCRIPTION = 'SHA-256 of BPMN XML and SVG per view and top-level fixture, shipped layout switches; '
  + 'null = blocked by the rules. Rewrite only when a view\'s output is meant to change; an elkjs update can move it.';

const sha = (s) => createHash('sha256').update(s).digest('hex');

/** { "<view>": { "<fixture>": { xml, svg } | null } } */
export async function viewHashes() {
  const out = {};
  for (const view of VIEW_NAMES) {
    out[view] = {};
    for (const name of FIXTURES) {
      const lc = JSON.parse(readFileSync(join(fixturesDir, name), 'utf8'));
      const r = await runPipeline(lc, { view: loadNamedView(view) });
      out[view][name] = r.coordMap ? { xml: sha(r.bpmnXml), svg: sha(r.svg) } : null;
    }
  }
  return out;
}

if (isMainModule(import.meta.url, process.argv[1])) {
  const views = await viewHashes();
  writeFileSync(SNAPSHOT_PATH, JSON.stringify({ description: DESCRIPTION, views }, null, 2) + '\n');
  console.log(`${Object.keys(views).length} view(s) × ${FIXTURES.length} fixtures -> ${SNAPSHOT_PATH}`);
}
