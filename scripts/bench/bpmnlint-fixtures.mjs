#!/usr/bin/env node
/**
 * bpmnlint-fixtures.mjs
 *
 * A second opinion on the generated BPMN: every model fixture is generated in process and its XML
 * is checked by bpmnlint (bpmn-io, a dev dependency pinned to one exact version) with the rule
 * set `bpmnlint:recommended` and no plugin. The findings are printed as one JSON document.
 *
 * Models: every top-level `tests/fixtures/*.json` (named by its basename, `simple-approval`) and
 * every model in `tests/fixtures-v2/` (named `v2/<basename>`; the `*-catalog.json` files there are
 * catalogues, each model loads the one its `catalog` field names). A model the pipeline blocks
 * (no XML) is listed under `skipped`, never linted.
 *
 * Usage, from `scripts/`:
 *   node bench/bpmnlint-fixtures.mjs                          every model, default options
 *   node bench/bpmnlint-fixtures.mjs --view=explicit-joins    every model under a shipped view
 *   node bench/bpmnlint-fixtures.mjs --miragon               include Miragon modeling rules
 *   node bench/bpmnlint-fixtures.mjs --inline-view='{"view":…}'  every model under a view given as JSON
 *   node bench/bpmnlint-fixtures.mjs simple-approval v2/bestellung   only the named models
 *   node bench/bpmnlint-fixtures.mjs --model=<path> extra/<file>      a model outside the lists (repeatable,
 *     path as the shell resolves it; named `extra/<basename>`, its catalogue relative to the file)
 *
 * Output (stdout): { linter, config, view, models, skipped, parseWarnings, findings }, `findings`
 * sorted by model, rule and element id: [{ fixture, rule, id, category, message }].
 * Exit codes: 0 linted (with or without findings); 1 an unknown model name or view, a refused inline view, or a run that threw.
 *
 * This is a plain Node script, and bpmnlint-fixtures.test.js runs it in a child process, on
 * purpose: bpmnlint is CommonJS and loads an ES module with require(), which plain Node does
 * from 20.19 and 22.12 on. The known findings are pinned in tests/bench/bpmnlint-known-findings.json.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BpmnModdle } from 'bpmn-moddle';
import { runPipeline } from '../bpmn/pipeline.js';
import { loadCatalog } from '../shared/catalog.js';
import { assertView, loadNamedView } from '../shared/view.js';
import { isMainModule } from '../shared/entry-point.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = join(__dirname, '..', '..', 'tests', 'fixtures');
const FIXTURES_V2_DIR = join(__dirname, '..', '..', 'tests', 'fixtures-v2');

export const LINT_CONFIG = Object.freeze({ extends: 'bpmnlint:recommended' });
const MIRAGON_CONFIG = {
  extends: ['bpmnlint:recommended', 'plugin:@miragon/rules/recommended-for-modeling'],
  rules: { '@miragon/rules/flow-target-alignment': 'off' },
};

const jsonFiles = (dir) => readdirSync(dir).filter((f) => f.endsWith('.json')).sort();

/** Every model fixture: `[{ name, path }]`, the top-level 1.x fixtures first, then `v2/…`. */
export function listModels() {
  return [
    ...jsonFiles(FIXTURES_DIR).map((f) => ({ name: f.replace(/\.json$/, ''), path: join(FIXTURES_DIR, f) })),
    ...jsonFiles(FIXTURES_V2_DIR).filter((f) => !f.endsWith('-catalog.json'))
      .map((f) => ({ name: `v2/${f.replace(/\.json$/, '')}`, path: join(FIXTURES_V2_DIR, f) })),
  ];
}

/** The BPMN XML of one model under `view` (an object or undefined), or `null` when the pipeline blocks it. */
async function generate(model, view) {
  const lc = JSON.parse(readFileSync(model.path, 'utf8'));
  const opts = {};
  if (view) opts.view = view;
  if (typeof lc.catalog === 'string') opts.catalog = loadCatalog(join(dirname(model.path), lc.catalog));
  const { bpmnXml } = await runPipeline(lc, opts);
  return bpmnXml || null;
}

/**
 * @param {{ names?: string[], viewName?: string|null, view?: object|null, extra?: string[], miragon?: boolean }} [options] - `view`,
 *   a view object, wins over the shipped view `viewName`; `extra` are paths of further models
 * @returns {Promise<{ linter: string, config: object, view: string|null, models: string[],
 *   skipped: string[], parseWarnings: Array<{ fixture: string, message: string }>,
 *   findings: Array<{ fixture: string, rule: string, id: string|null, category: string, message: string }> }>}
 */
export async function lintFixtures({ names = [], viewName = null, view: inlineView = null, extra = [], miragon = false } = {}) {
  // Loaded here, not at the top: importing this module for listModels() must not load the linter.
  const require = createRequire(import.meta.url);
  const { Linter } = require('bpmnlint');
  const NodeResolver = require('bpmnlint/lib/resolver/node-resolver');
  const { version } = require('bpmnlint/package.json');

  const all = [...listModels(), ...extra.map((path) => ({ name: `extra/${basename(path, '.json')}`, path: resolve(path) }))];
  const unknown = names.filter((n) => !all.some((m) => m.name === n));
  if (unknown.length) throw new Error(`unknown model: ${unknown.join(', ')}`);
  const selected = names.length ? all.filter((m) => names.includes(m.name)) : all;
  const view = inlineView ?? (viewName ? loadNamedView(viewName) : undefined);

  const config = miragon ? MIRAGON_CONFIG : LINT_CONFIG;
  const out = { linter: `bpmnlint ${version}`, config, view: view?.view ?? null, models: [], skipped: [], parseWarnings: [], findings: [] };
  for (const model of selected) {
    const xml = await generate(model, view);
    if (xml === null) {
      out.skipped.push(model.name);
      continue;
    }
    const { rootElement, warnings } = await new BpmnModdle().fromXML(xml);
    for (const w of warnings) out.parseWarnings.push({ fixture: model.name, message: w.message });
    // A fresh linter per document: nothing one document resolved or cached reaches the next.
    const linter = new Linter({ config, resolver: new NodeResolver({ require }) });
    const reports = await linter.lint(rootElement);
    for (const [rule, entries] of Object.entries(reports)) {
      for (const e of entries) {
        out.findings.push({ fixture: model.name, rule, id: e.id ?? null, category: e.category, message: e.message });
      }
    }
    out.models.push(model.name);
  }
  const key = (f) => [f.fixture, f.rule, f.id ?? '', f.message];
  out.findings.sort((a, b) => {
    const [ka, kb] = [key(a), key(b)];
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1;
    return 0;
  });
  return out;
}

if (isMainModule(import.meta.url, process.argv[1])) {
  const args = process.argv.slice(2);
  const names = [];
  const extra = [];
  let viewName = null;
  let inlineView = null;
  let miragon = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--view') viewName = args[++i] ?? '';
    else if (args[i].startsWith('--view=')) viewName = args[i].slice('--view='.length);
    else if (args[i].startsWith('--inline-view=')) inlineView = args[i].slice('--inline-view='.length);
    else if (args[i] === '--miragon') miragon = true;
    else if (args[i].startsWith('--model=')) extra.push(args[i].slice('--model='.length));
    else if (args[i].startsWith('--')) {
      console.error(`bpmnlint-fixtures: unknown option ${args[i]}`);
      process.exit(1);
    } else names.push(args[i]);
  }
  if (viewName !== null && inlineView !== null) {
    console.error('bpmnlint-fixtures: give --view or --inline-view, not both');
    process.exit(1);
  }
  if (viewName === '') {
    console.error('bpmnlint-fixtures: --view needs a view name');
    process.exit(1);
  }
  try {
    const view = inlineView === null ? null : assertView(JSON.parse(inlineView));
    const result = await lintFixtures({ names, viewName, view, extra, miragon });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } catch (e) {
    console.error(`bpmnlint-fixtures: ${e.message}`);
    process.exit(1);
  }
}
