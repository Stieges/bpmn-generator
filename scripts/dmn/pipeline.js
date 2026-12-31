/**
 * DMN Generator Pipeline — Orchestrator + CLI + Public API (runDmnPipeline).
 * Mirrors scripts/bpmn/pipeline.js's shape and idiom; see that file's own header comment
 * for the module-architecture convention this follows.
 *
 * Gate order: schema gate -> rules -> layout -> coordinates -> di-check -> serialisation.
 * Unlike the BPMN pipeline, the schema gate runs INSIDE runDmnPipeline, not only in the CLI —
 * this is a deliberate difference, stated in the interface contract for this plan.
 *
 * Usage:
 *   node pipeline.js input.json [output-basename]            -> .dmn + .svg (the DRD)
 *   node pipeline.js input.json [output-basename] --doc      -> also .md, .tables.svg, .tables.html
 *   cat input.json | node pipeline.js - output-basename
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateDecisionCoreSchema } from './schema-gate.js';
import { runDmnRules } from './rules.js';
import { profileOrRuleSet, ruleSetOptions, ruleSetFromFlags, fingerprintPart, warnHints, RuleSetRejectedError } from '../shared/rule-sets.js';
import { resolvedSetOf } from '../shared/rule-profile.js';
import { decisionCoreToElk, runDmnElkLayout } from './layout.js';
import { buildDmnDiagrams } from './coordinates.js';
import { checkDmnDiagramIntegrity } from './di-check.js';
import { generateDmnXml, validateDmnXml } from './dmn-xml.js';
import { generateDmnSvg } from './svg.js';
import { layoutDecisionTables } from './table.js';
import { generateTablesSvg } from './table-svg.js';
import { generateTablesHtml } from './table-html.js';
import { generateDmnMarkdown } from './doc.js';
import { splitArgs, wantsHelp, unknownFlag, unknownFlagMessage, UNKNOWN_FLAG_EXIT, RULE_SET_FLAGS } from '../shared/cli-flags.js';
import { isMainModule } from '../shared/entry-point.js';

/**
 * @param {object} dc - Decision-Core JSON
 * @param {object} [opts={}]
 * @param {string} [opts.mode='semantic'] - 'semantic' (default) or 'best-practice'
 * @param {string|object} [opts.ruleProfile] - base rule profile (path or object)
 * @param {string|object} [opts.rules] - a rule set instead of a profile (name, path, object, or what
 *   `resolveRuleSet` returned), as runPipeline takes it: resolved before any work, together with `ruleProfile`
 *   an error. Its hints go to stderr, its fingerprint is `validation.rulesFingerprint` (the last key)
 * @param {string[]} [opts.rulesDirs] - folders searched for a rule set name
 * @param {'library'|'mcp'|'http'} [opts.rulesChannel='library'] - who hands the set over
 * @param {object} [opts.config] - thresholds override; runDmnRules has the defaults
 * @param {boolean} [opts.doc=false] - also produce the documentation views: `markdown` (doc.js),
 *   `tablesSvg` (table-svg.js) and `tablesHtml` (table-html.js), all three translating ONE table
 *   layout (table.js layoutDecisionTables)
 * @param {string} [opts.locale] - label locale of the documentation views, default
 *   `config.json → dmn.labels.locale`
 * @returns {Promise<{xml: string|null, svg: string|null, markdown?: string, tablesSvg?: string,
 *   tablesHtml?: string, diagrams: object[]|null, validation: object, diagnostics: object|null}>}
 *   `svg` is the DRD (svg.js), a translation of the same coordMap the DMNDI in `xml` carries.
 *   Every view is `null`/absent wherever `xml` is `null`.
 */
export async function runDmnPipeline(dc, opts = {}) {
  const input = JSON.parse(JSON.stringify(dc)); // deep clone — callers' objects are never mutated
  const mode = opts.mode ?? 'semantic';
  const givenSet = opts.rules == null && !resolvedSetOf(opts.ruleProfile) ? null
    : profileOrRuleSet(opts.ruleProfile ?? null, ruleSetOptions(opts));
  if (givenSet) warnHints(resolvedSetOf(givenSet).hints);
  const verdict = (validation) => ({ ...validation, ...fingerprintPart(givenSet) });

  const schemaCheck = validateDecisionCoreSchema(input);
  if (!schemaCheck.valid) {
    const errors = schemaCheck.errors.map((e) => `[schema] ${e.path} ${e.message}`);
    return { xml: null, svg: null, diagrams: null, diagnostics: null,
      validation: verdict({ errors, warnings: [], infos: [], xmlWarnings: [], mode }) };
  }

  const ruleProfile = givenSet ?? profileOrRuleSet(opts.ruleProfile ?? null);
  const { errors, warnings, infos } = runDmnRules(input, { profile: ruleProfile, mode, config: opts.config });
  if (errors.length) {
    return { xml: null, svg: null, diagrams: null, diagnostics: null,
      validation: verdict({ errors, warnings, infos, xmlWarnings: [], mode }) };
  }

  const elkGraph = decisionCoreToElk(input);
  const laidOut = await runDmnElkLayout(elkGraph);
  const diagrams = buildDmnDiagrams(input, laidOut);
  const diagnostics = checkDmnDiagramIntegrity(diagrams);

  let xml, roundTrip;
  try {
    xml = await generateDmnXml(input, diagrams);
    roundTrip = await validateDmnXml(xml);
  } catch (err) {
    // diagrams/diagnostics are already computed and correct at this point — unlike the two
    // early returns above, where null means "never reached this stage", here it would mean
    // "computed but discarded". Keeping them real preserves a usable diagnostic even when
    // serialisation itself fails (e.g. an illegal requirement pairing that only reached this
    // point because the corresponding rule was disabled in the profile).
    return {
      xml: null, svg: null, diagrams, diagnostics,
      validation: verdict({ errors: [`[serialisation] ${err.message}`], warnings, infos, xmlWarnings: [], mode }),
    };
  }

  // The DRD as SVG: the same `diagrams` the DMNDI above was written from — renderers translate.
  const svg = generateDmnSvg(input, diagrams);
  const views = {};
  if (opts.doc) {
    const stack = layoutDecisionTables(input, { locale: opts.locale });
    views.markdown = generateDmnMarkdown(input, stack, { locale: opts.locale });
    views.tablesSvg = generateTablesSvg(stack);
    views.tablesHtml = generateTablesHtml(stack, { title: input.name || input.id || '' });
  }

  return {
    xml, svg, ...views, diagrams, diagnostics,
    validation: verdict({ errors: [], warnings, infos, xmlWarnings: roundTrip.warnings, mode }),
  };
}

// ═══════════════════════════════════════════════════════════════════════
// CLI ENTRY POINT
// ═══════════════════════════════════════════════════════════════════════

const USAGE = 'Usage: node pipeline.js <input.json | -> [output-basename] [--strict] [--best-practice | --mode=best-practice] [--doc] [--rules=<name|path/to/set.json>] [--rules-dir=<dir>]... [--message-language=<tag>] [-h | --help]';
// --message-language= is taken so that both CLIs read the same flags; no rule on DMN has templates yet.
const KNOWN_FLAGS = ['--strict', '--best-practice', '--mode=best-practice', '--doc', '--help'];

async function main() {
  const args = process.argv.slice(2);
  if (wantsHelp(args)) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const badFlag = unknownFlag(args, { known: KNOWN_FLAGS, prefixes: RULE_SET_FLAGS });
  if (badFlag) {
    console.error(`✗ ${unknownFlagMessage(badFlag, [...KNOWN_FLAGS, ...RULE_SET_FLAGS])}\n${USAGE}`);
    process.exit(UNKNOWN_FLAG_EXIT);
  }
  // A bare `--` ends the options: every token after it is a file name.
  const { args: optionArgs, files } = splitArgs(args);
  const flags = optionArgs.filter((a) => a.startsWith('--'));
  const positional = [...optionArgs.filter((a) => !a.startsWith('--')), ...files];
  const inputArg = positional[0];
  const outputBase = positional[1] || 'output';
  const strict = flags.includes('--strict');
  const bestPractice = flags.includes('--best-practice') || flags.includes('--mode=best-practice');
  const doc = flags.includes('--doc');

  if (!inputArg) {
    console.error(USAGE);
    process.exit(1);
  }

  let ruleSet;
  try {
    ruleSet = ruleSetFromFlags(flags);
  } catch (e) {
    if (!(e instanceof RuleSetRejectedError)) throw e;
    console.error(`✗ ${e.message}`);
    process.exit(1);
  }

  let parsedInput;
  try {
    let rawInput;
    if (inputArg === '-') {
      const chunks = [];
      for await (const chunk of process.stdin) chunks.push(chunk);
      rawInput = Buffer.concat(chunks).toString();
    } else {
      rawInput = readFileSync(resolve(inputArg), 'utf8');
    }
    parsedInput = JSON.parse(rawInput);
  } catch (e) {
    console.error(`✗ ${e.message}`);
    process.exit(1);
  }
  const result = await runDmnPipeline(parsedInput, { mode: bestPractice ? 'best-practice' : 'semantic', doc, ...ruleSet });

  if (result.validation.warnings.length) {
    console.warn('\n⚠ Warnings:');
    result.validation.warnings.forEach((w) => console.warn('  · ' + w));
  }
  if (!result.xml) {
    console.error('\n✗ Errors (pipeline blocked):');
    result.validation.errors.forEach((e) => console.error('  · ' + e));
    process.exit(1);
  }
  // --strict: treat any unresolved warning as fatal and abort BEFORE writing files, across the
  // three channels — mirroring scripts/bpmn/pipeline.js exactly. --strict is CLI-only logic;
  // runDmnPipeline itself has no `strict` option.
  if (strict && result.validation.warnings.length) {
    console.error(`\n✗ --strict: ${result.validation.warnings.length} warning(s). No files written.`);
    process.exit(1);
  }
  console.log('✓ Decision-Core validated (structural soundness OK)');

  // ddWarnings (and the `strict && ddWarnings.length` --strict channel below) are structurally
  // live but currently unreachable: di-check.js classifies every DD code as 'ERROR' severity, so
  // ddWarnings is always empty today. This mirrors scripts/bpmn/pipeline.js's equivalent channel,
  // which IS reachable there because BPMN's DI05 is WARNING-severity. Do not remove this channel —
  // it becomes live the moment a WARNING-severity DD code is added to di-check.js.
  const ddErrors = (result.diagnostics?.issues ?? []).filter((i) => i.severity === 'ERROR');
  const ddWarnings = (result.diagnostics?.issues ?? []).filter((i) => i.severity !== 'ERROR');
  if (ddWarnings.length) {
    console.warn('\n⚠ Diagram diagnostics:');
    ddWarnings.forEach((i) => console.warn(`  · ${i.code} ${i.message}`));
  }
  if (ddErrors.length) {
    console.error('\n✗ Diagram integrity (DD) — the geometry is broken, no files written:');
    ddErrors.forEach((i) => console.error(`  · ${i.code} ${i.message}`));
    process.exit(1);
  }
  if (strict && ddWarnings.length) {
    console.error(`\n✗ --strict: ${ddWarnings.length} diagram diagnostic(s). No files written.`);
    process.exit(1);
  }

  const xmlWarnings = result.validation.xmlWarnings ?? [];
  if (xmlWarnings.length) {
    console.warn('\n⚠ DMN serialisation (round-trip through dmn-moddle):');
    xmlWarnings.forEach((w) => console.warn('  · ' + w));
  }
  if (strict && xmlWarnings.length) {
    console.error(`\n✗ --strict: ${xmlWarnings.length} serialisation warning(s). No files written.`);
    process.exit(1);
  }

  const dmnPath = `${outputBase}.dmn`;
  writeFileSync(dmnPath, result.xml, 'utf8');
  console.log(`✓ DMN 1.3 XML → ${dmnPath}`);

  const svgPath = `${outputBase}.svg`;
  writeFileSync(svgPath, result.svg, 'utf8');
  console.log(`✓ DRD SVG → ${svgPath}`);

  if (doc) {
    const files = [
      [`${outputBase}.md`, result.markdown, 'Decision doc'],
      [`${outputBase}.tables.svg`, result.tablesSvg, 'Decision tables (SVG)'],
      [`${outputBase}.tables.html`, result.tablesHtml, 'Decision tables (HTML)'],
    ];
    for (const [path, content, what] of files) {
      writeFileSync(path, content, 'utf8');
      console.log(`✓ ${what} → ${path}`);
    }
  }
}

// Only run CLI when executed directly (not imported) — same idiom as scripts/bpmn/pipeline.js.
const isDirectRun = isMainModule(import.meta.url, process.argv[1]);
if (isDirectRun) {
  main().catch((err) => { console.error('Pipeline error:', err); process.exit(1); });
}
