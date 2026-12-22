#!/usr/bin/env node
/**
 * shipped-output-hashes.mjs
 *
 * The "shipped switches" fence. The same fixtures and the same four modes as output-hashes.mjs, but
 * generated with the layout switches as they ship (config.json -> layout: gatewayTips, bendRule,
 * foreignShapeRepair and the other opt-in switches at their defaults), not with every switch OFF.
 * output-hashes.mjs pins the same modes with the switches off; v2-output-hashes.mjs pins five 2.x
 * diagrams with the shipped switches in the default mode only. Neither sees a change that lives in
 * the passes the switches turn on (snapGatewayTips, the bend rule, the foreign-shape branch of
 * reclipStuckEnds) on a 1.x fixture, in any mode. This file does, also in the modes with
 * visualRefinement, where reclipStuckEnds runs a second time after lane compaction.
 *
 * Snapshot: tests/bench/shipped-output-hashes.json, first written on v4.0.0 (f84aba3) before any
 * change of the repair passes. A mismatch means the default output of a fixture changed — intended or
 * not, decide like a golden.
 *
 * Rewrite the snapshot: `node bench/shipped-output-hashes.mjs` from `scripts/`. Regenerate only when
 * a change to the default output is intended, after inspecting the diff like a golden.
 * Fenced by shipped-output-hashes.test.js.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPipeline } from '../bpmn/pipeline.js';
import { isMainModule } from '../shared/entry-point.js';
import { FIXTURES, MODES } from './output-hashes.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(__dirname, '..', '..', 'tests', 'fixtures');
export const SHIPPED_SNAPSHOT_PATH = join(__dirname, '..', '..', 'tests', 'bench', 'shipped-output-hashes.json');

const sha = (s) => createHash('sha256').update(s).digest('hex');

/** { "<fixture> × <mode>": { xml, svg } } for every fixture that lays out, with the shipped switches. */
export async function computeShippedHashes() {
  const out = {};
  for (const name of FIXTURES) {
    const raw = readFileSync(join(fixturesDir, name), 'utf8');
    for (const [mode, opts] of Object.entries(MODES)) {
      const r = await runPipeline(JSON.parse(raw), { ...opts });
      if (!r.coordMap) continue; // blocked on purpose (deadlock-process)
      out[`${name} × ${mode}`] = { xml: sha(r.bpmnXml), svg: sha(r.svg) };
    }
  }
  return out;
}

if (isMainModule(import.meta.url, process.argv[1])) {
  const h = await computeShippedHashes();
  writeFileSync(SHIPPED_SNAPSHOT_PATH, JSON.stringify(h, null, 2) + '\n');
  console.log(`${Object.keys(h).length} entries -> ${SHIPPED_SNAPSHOT_PATH}`);
}
