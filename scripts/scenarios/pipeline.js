/**
 * Scenario-Enumeration Pipeline — Orchestrator + CLI + Public API (runScenarioPipeline).
 *
 * Mirrors `scripts/dmn/pipeline.js`'s shape and idiom (which itself mirrors `scripts/bpmn/pipeline.js`):
 * a pure orchestrator function plus a thin CLI wrapper around it. This module does ONLY
 * integration — it calls Tasks 1-6's six modules in the right order and assembles their
 * outputs. No new computation, no new judgment: any check that looks like a decision belongs
 * in the rule modules (scripts/bpmn/scenario-rules.js, scripts/cross/rules.js, scripts/dmn/scenario-rules.js — the only modules allowed to call something wrong), not here.
 *
 * Call order: enumerate (always via the collaboration pair — see `runScenarioPipeline`'s own
 * doc comment for why a pool-less `lc` is not special-cased) -> bridge -> analyze every
 * resolved table -> format -> judge (`runScenarioRules`).
 *
 * ── What the CLI writes ───────────────────────────────────────────────────────────────────
 * `<basename>.scenarios.json` — every field of `FormattedView.json` (`format.js`), i.e.
 * `happyPath`, `scenarios`, `groupCount`, **`truncated` and `stats`** (the enumeration's own
 * incompleteness bookkeeping: `deadEndPaths`, `cappedPaths`, `lengthTruncatedPaths`,
 * `orGateways`, `skipped`, `approximations`, and the collaboration's message-flow fields),
 * plus `issues` and `skippedTableAnalyses`, which `FormattedView` has no slot for.
 * `<basename>.scenarios.md` — the human view, which now opens with an
 * `## Enumeration summary` section carrying the same completeness information in prose.
 *
 * Both of those carry `stats` because the whole-branch review found the seam where they did
 * not: an input whose every path deadlocks produced an empty scenario list, a three-line
 * Markdown file and `✓ Scenarios enumerated: 0` at exit 0 — six individually-correct modules
 * combining into a CLI that reported success on total failure.
 *
 * Usage:
 *   node pipeline.js input.json [output-basename] [--decisions <files>] [--strict]
 *   cat input.json | node pipeline.js - output-basename
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { enumerateCollaboration } from './collaboration.js';
import { analyzeDecisionTable } from './decision-table.js';
import { resolveBridge } from './bridge.js';
import { loadDecisionFile, decisionPaths } from '../dmn/load-decisions.js';
import { formatCollaborationResult, describeEnumerationCompleteness } from './format.js';
import { withProcessId } from '../bpmn/topology.js';
import { runBpmnScenarioRules } from '../bpmn/scenario-rules.js';
import { runDmnScenarioRules, tableAnalysisKey, countSkippedTableAnalyses } from '../dmn/scenario-rules.js';
import { runCrossRules } from '../cross/rules.js';
import { registerRule } from '../shared/rule-register.js';
import { getEffectiveSeverity, isRuleEnabled } from '../shared/rule-profile.js';
import { profileOrRuleSet, ruleSetOptions } from '../shared/rule-sets.js';
import { isMainModule } from '../shared/entry-point.js';
import { splitArgs, wantsHelp, unknownFlagMessage, UNKNOWN_FLAG_EXIT } from '../shared/cli-flags.js';
import { modelFormat, validateModelSchema, formatV2RefusalMessage } from '../bpmn/schema-gate.js';

/**
 * One judged finding.
 *
 * @typedef {object} ScenarioRuleIssue
 * @property {'SC01'|'SC02'|'SC03'|'SC04'|'SC05'|'SC06'} rule
 * @property {string} severity - the rule's default severity from the rule register (references/rulesets/)
 *   (WARNING for all six today; see scripts/bpmn/scenario-rules.js for why), or the one a rule set gives it
 * @property {string} message - human-readable, self-contained.
 * (Structured fields beyond `rule`/`severity`/`message` vary per rule — see each `check*`
 * function in scripts/bpmn/scenario-rules.js, scripts/cross/rules.js and
 * scripts/dmn/scenario-rules.js; every one carries enough of node/table/edge/scenario id to act on
 * without re-parsing `message`.)
 */

/**
 * Run SC01–SC06 — the scenario rules of the BPMN, cross-notation and DMN rule sets — over the
 * outputs of enumeration, formatting, the bridge and the table analyses, and return their findings
 * sorted by rule id. The sort is stable, so several findings of one rule keep the order their
 * module emitted them in; together that is exactly the order of the single module these rules
 * used to share.
 *
 * @param {object} context
 * @param {object} context.lc - the Logic-Core document `context.enumerationResult` /
 *   `context.formatted` were produced from (with or without `pools`).
 * @param {object} context.enumerationResult - `EnumerationResult` (enumerate.js) or
 *   `CollaborationEnumerationResult` (collaboration.js), matching `lc`.
 * @param {object} context.formatted - the `FormattedView` (format.js) built from the SAME
 *   `enumerationResult` and `lc`.
 * @param {object} [context.bridge] - `BridgeResult` (bridge.js). Omit to skip SC02-SC05
 *   entirely (e.g. a process with no `decisionRef` at all).
 * @param {Map<string, object>} [context.tableAnalyses] - `tableAnalysisKey(link) →
 *   DecisionTableAnalysis` (decision-table.js), one entry per resolved bridge link the caller
 *   wants judged. Omit (or a link missing from the map) to skip SC04/SC05 for that link.
 * @returns {{issues: ScenarioRuleIssue[], skippedTableAnalyses: number}} `skippedTableAnalyses`
 *   counts resolved bridge links `tableAnalyses` was supplied for but had no entry matching —
 *   see `countSkippedTableAnalyses`. Always 0 when `context.tableAnalyses` is omitted.
 */
export function runScenarioRules(context) {
  const ctx = context || {};
  const issues = [...runBpmnScenarioRules(ctx), ...runCrossRules(ctx), ...runDmnScenarioRules(ctx)];
  issues.sort((a, b) => (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0));
  return { issues, skippedTableAnalyses: countSkippedTableAnalyses(ctx.bridge, ctx.tableAnalyses) };
}

/** The findings a rule set leaves, each at the severity the set gives its rule. */
function judgedBySet(issues, profile) {
  return issues.flatMap((issue) => {
    const { layer, severity } = registerRule(issue.rule);
    const rule = { id: issue.rule, layer, defaultSeverity: severity };
    return isRuleEnabled(rule, profile) ? [{ ...issue, severity: getEffectiveSeverity(rule, profile) }] : [];
  });
}

/**
 * The complete, final result of the scenario-enumeration subsystem for one Logic-Core
 * document. This is the public contract the whole plan (Tasks 1-7) has been building toward.
 *
 * @typedef {object} ScenarioPipelineResult
 * @property {import('./collaboration.js').CollaborationEnumerationResult} enumerationResult -
 *   ALWAYS a `CollaborationEnumerationResult`, even for a pool-less `lc` — see "Why always the
 *   collaboration pair" below for why `enumerateScenarios`/`formatScenarioResult` (the plain
 *   single-process pair) are never called from here.
 * @property {import('./bridge.js').BridgeResult} bridgeResult - always computed, even with
 *   `decisionCores` empty (`resolveBridge` documents empty as valid input: every `decisionRef`
 *   occurrence found simply comes back `unresolved`, which is what surfaces as SC02).
 * @property {Map<string, import('./decision-table.js').DecisionTableAnalysis>} tableAnalyses -
 *   keyed by `tableAnalysisKey(link)` (imported, never reinvented), one entry per
 *   `bridgeResult.resolved` link. Not JSON-serializable as-is (it is a `Map`) — a caller
 *   writing this to disk must convert it; the CLI below does not include it in the written
 *   `.scenarios.json` for that reason.
 * @property {import('./format.js').FormattedView} formatted - the JSON + Markdown views, built
 *   with `formatCollaborationResult` to match `enumerationResult`. `formatted.json` carries
 *   `enumerationResult`'s `stats`/`truncated` verbatim, so a caller writing only this to disk
 *   still ships the incompleteness signals.
 * @property {ScenarioRuleIssue[]} issues - every SC01-SC06 finding, sorted by rule id, all
 *   WARNING-tier today (see scripts/bpmn/scenario-rules.js's header) — present findings do not by
 *   themselves make this run a failure; the CLI's `--strict` is what turns them into one.
 * @property {number} skippedTableAnalyses - see `runScenarioRules`'s return value; always 0
 *   here in practice, since `tableAnalyses` is always built from exactly `bridgeResult.resolved`
 *   using the same key function `runScenarioRules` reads with — surfaced anyway because it is
 *   part of `runScenarioRules`'s contract and dropping it would silently hide a future drift
 *   between the two.
 */

/**
 * Run the complete scenario-enumeration subsystem over one Logic-Core document.
 *
 * ── Why always the collaboration pair ─────────────────────────────────────────────────────
 * An earlier version of this function auto-detected single-process vs. collaboration from
 * `lc.pools` (mirroring `checkWorkflowNetSoundness`'s `lc.pools ? lc.pools : [lc]`,
 * `scripts/bpmn/workflow-net.js`) and, for a pool-less `lc`, called `enumerateScenarios`/
 * `formatScenarioResult` (the plain single-process pair) directly. That silently dropped SC06
 * coverage for every pool-less input: SC06 reads `sinkTokens`, a field `enumerateCollaboration`
 * computes (via `CompositeScenario`) but `enumerateScenarios`'s plain `Scenario` never carries
 * at all — `scripts/bpmn/scenario-rules.js`'s module header names this exact gap and its own recommended fix:
 * "A caller who wants SC06 coverage for a single, non-pooled process should still call the
 * collaboration functions on it: `enumerateCollaboration` accepts an `lc` without `pools`."
 * `composeCollaboration` (`collaboration.js`) documents accepting a pool-less `lc` as exactly
 * this case — treating the whole document as one synthesized pool — so there is no capability
 * gap to route around: every `lc`, with or without `pools`, now goes through
 * `enumerateCollaboration`/`formatCollaborationResult` uniformly, and the single-process pair
 * (`enumerate.js`/`format.js`'s `enumerateScenarios`/`formatScenarioResult`) is simply never
 * called from this orchestrator. That also removes a branch this module had to maintain for
 * no coverage benefit — the composed net is a strict superset of the plain net when there are
 * no message flows, which is always true for a pool-less document.
 *
 * The bridge is always resolved (never conditionally skipped on empty `decisionCores`) so that
 * a `decisionRef` with no `decisionCores` supplied still surfaces as an SC02 finding rather
 * than silently passing judgment-free — `resolveBridge([], lc)` document its own empty-array
 * input as exactly this case, and `scripts/cross/rules.js`'s SC02 reads `bridge.unresolved`, which needs a
 * real (if empty-handed) `BridgeResult` to be non-empty.
 *
 * @param {object} lc - Logic-Core document, collaboration (`lc.pools`) or flat single-process
 *   (no `pools` key — treated as one synthesized pool, per `composeCollaboration`'s own
 *   documented acceptance of that shape).
 * @param {object[]} [decisionCores] - Decision-Core documents to resolve `decisionRef`
 *   occurrences against. Default `[]` — every occurrence then comes back unresolved.
 * @param {object} [options] - passed through unchanged to `enumerateCollaboration`
 *   (cycle/scenario/trace-length bounds), `formatCollaborationResult` (`maxGroupsRendered`)
 *   and `analyzeDecisionTable` (`maxPartitionCells`) — each reads only the option keys it
 *   defines, so one shared object is safe to hand to all of them, mirroring how they all fall
 *   back to the same `config.json -> scenarios` block.
 * @param {string|object} [options.rules] - a rule set (name, path, object, or what `resolveRuleSet`
 *   returned) that switches SC01–SC06, singly or by layer, and sets their severity. Findings only:
 *   the enumeration does not depend on it
 * @param {string[]} [options.rulesDirs] - folders searched for a rule set name
 * @param {'library'|'mcp'|'http'} [options.rulesChannel='library'] - who hands the set over, as runPipeline
 * @returns {ScenarioPipelineResult}
 * @throws {import('../shared/rule-sets.js').RuleSetRejectedError} before any work
 */
export function runScenarioPipeline(lc, decisionCores = [], options = {}) {
  const profile = profileOrRuleSet(null, ruleSetOptions(options));
  // A single-process document without an `id` gets the pipeline's deterministic one here, so the
  // pool label in the output is that id and not a `pool_0` that composeCollaboration synthesizes
  // as a last resort (#37). A copy: the caller's object is not touched.
  lc = withProcessId(lc);
  const enumerationResult = enumerateCollaboration(lc, options);
  const formatted = formatCollaborationResult(enumerationResult, lc, options);

  const bridgeResult = resolveBridge(lc, decisionCores);

  const tableAnalyses = new Map();
  for (const link of bridgeResult.resolved) {
    tableAnalyses.set(tableAnalysisKey(link), analyzeDecisionTable(link.decision.decisionTable, options));
  }

  const { issues: found, skippedTableAnalyses } = runScenarioRules({
    lc, enumerationResult, formatted, bridge: bridgeResult, tableAnalyses,
  });
  const issues = profile ? judgedBySet(found, profile) : found;

  return { enumerationResult, bridgeResult, tableAnalyses, formatted, issues, skippedTableAnalyses };
}

/**
 * The exact text the CLI writes to `<basename>.scenarios.json`: `formatted.json` plus `issues` and
 * `skippedTableAnalyses`, which `FormattedView` has no slot for. One function so the CLI and the
 * byte-equality goldens (tests/fixtures/scenarios/golden/) can never serialise differently.
 *
 * @param {ScenarioPipelineResult} result
 * @returns {string}
 */
export function scenarioJsonText(result) {
  return JSON.stringify({
    ...result.formatted.json,
    issues: result.issues,
    skippedTableAnalyses: result.skippedTableAnalyses,
  }, null, 2);
}

// ═══════════════════════════════════════════════════════════════════════
// CLI ENTRY POINT
// ═══════════════════════════════════════════════════════════════════════

/** Read and JSON.parse one input source, with a clean `✗ <message>` error and exit 1 on any
 * read/parse failure — never a raw Node stack trace.
 *
 * @param {string} arg - a file path, or `-` for stdin when `allowStdin` is true.
 * @param {object} [opts]
 * @param {boolean} [opts.allowStdin=true] - the `-`-for-stdin convention is only meaningful
 *   for the main input (there is exactly one stdin, and it can be read only once); `--decisions`
 *   entries always pass `allowStdin: false` so a literal `-` there is read as a file named `-`
 *   (and fails cleanly with ENOENT) rather than silently trying to read stdin a second time.
 */
async function readJsonInput(arg, { allowStdin = true } = {}) {
  let raw;
  if (allowStdin && arg === '-') {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    raw = Buffer.concat(chunks).toString();
  } else {
    raw = readFileSync(resolve(arg), 'utf8');
  }
  return JSON.parse(raw);
}

const USAGE = 'Usage: node pipeline.js <input.json | -> [output-basename] [--decisions <files>] [--strict] [-h | --help]';
const KNOWN_FLAGS = ['--decisions', '--strict', '--help'];

async function main() {
  const args = process.argv.slice(2);
  if (wantsHelp(args)) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  // A bare `--` ends the options: every token after it is a file name (`files`).
  const { args: optionArgs, files } = splitArgs(args);
  const positional = [];
  let decisionsArg = null;
  let strict = false;
  for (let i = 0; i < optionArgs.length; i++) {
    const a = optionArgs[i];
    if (a === '--decisions') {
      // optionArgs[i + 1] is required — a bare trailing `--decisions` (no value follows) is a
      // malformed flag, not "no --decisions given"; silently swallowing it used to mean
      // every decisionRef came back unresolved with no hint the flag itself was broken.
      if (i + 1 >= optionArgs.length) {
        console.error('✗ --decisions requires a value (comma-separated Decision-Core file paths)');
        process.exit(1);
      }
      decisionsArg = optionArgs[++i];
    } else if (a.startsWith('--decisions=')) {
      decisionsArg = a.slice('--decisions='.length);
    } else if (a === '--strict') {
      strict = true;
    } else if (a.startsWith('--')) {
      // An unknown flag (a typo such as --strcit) used to be dropped without a word.
      console.error(`✗ ${unknownFlagMessage(a, KNOWN_FLAGS)}\n${USAGE}`);
      process.exit(UNKNOWN_FLAG_EXIT);
    } else {
      positional.push(a);
    }
  }
  positional.push(...files);
  const inputArg = positional[0];
  const outputBase = positional[1] || 'output';

  if (!inputArg) {
    console.error(USAGE);
    process.exit(1);
  }

  let lc;
  try {
    lc = await readJsonInput(inputArg);
  } catch (e) {
    console.error(`✗ ${e.message}`);
    process.exit(1);
  }
  if (modelFormat(lc) === '2') {
    console.error(`✗ [${validateModelSchema(lc).errors[0].code}] ${formatV2RefusalMessage(lc)}`);
    process.exit(1);
  }

  const decisionCores = [];
  let importFindings = 0;
  if (decisionsArg) {
    const paths = decisionPaths(decisionsArg);
    for (const p of paths) {
      try {
        const loaded = await loadDecisionFile(p);
        decisionCores.push(loaded.dc);
        importFindings += loaded.importFindings;
      } catch (e) {
        console.error(`✗ ${e.message}`);
        process.exit(1);
      }
    }
  }

  const result = runScenarioPipeline(lc, decisionCores);

  // Three channels, in the order a reader needs them, mirroring scripts/dmn/pipeline.js's
  // two-tier shape and scripts/bpmn/pipeline.js's non-blocking `💡` advisory channel:
  //
  //   ⚠ Findings              — SC01-SC06 (WARNING tier, see scripts/bpmn/scenario-rules.js's header). --strict blocks.
  //   ⚠ Enumeration completeness — the run did not finish the job. --strict blocks.
  //   💡 Enumeration notes    — what the translation structurally cannot see. Never blocks.
  //
  // The completeness channel is the fix for the seam the whole-branch review found: without it
  // a document whose every path deadlocks printed "✓ Scenarios enumerated: 0" at exit 0, which
  // reads as "this process has no branches" rather than "enumeration failed completely".
  if (result.issues.length) {
    console.warn('\n⚠ Findings:');
    result.issues.forEach((i) => console.warn(`  · [${i.rule}] ${i.message}`));
  }
  const completeness = describeEnumerationCompleteness(result.enumerationResult);
  if (completeness.warnings.length) {
    console.warn('\n⚠ Enumeration completeness:');
    completeness.warnings.forEach((w) => console.warn(`  · ${w}`));
  }
  if (completeness.notes.length) {
    console.log('\n💡 Enumeration notes (no verdict — what the Petri-net translation cannot see):');
    completeness.notes.forEach((n) => console.log(`  · ${n}`));
  }
  // --strict: abort BEFORE writing files on any unresolved warning — mirroring the --strict
  // convention in scripts/bpmn/pipeline.js and scripts/dmn/pipeline.js, which treat every
  // warning channel as a --strict channel. The completeness warnings are included on purpose:
  // "the enumeration produced nothing" is precisely the class of failure --strict exists to
  // stop from reaching delivery, and leaving it out would mean a totally failed run still
  // passes --strict as long as no SC0x rule happens to fire.
  const blocking = result.issues.length + completeness.warnings.length + importFindings;
  if (strict && blocking) {
    console.error(`\n✗ --strict: ${result.issues.length} finding(s), `
      + `${completeness.warnings.length} completeness warning(s), `
      + `${importFindings} DMN import finding(s). No files written.`);
    process.exit(1);
  }
  console.log(`✓ Scenarios enumerated: ${result.formatted.json.scenarios.length}`);

  const jsonPath = `${outputBase}.scenarios.json`;
  const mdPath = `${outputBase}.scenarios.md`;
  // The Map `tableAnalyses` is not part of the written JSON (see ScenarioPipelineResult's
  // JSDoc) — `formatted.json` already carries everything Task 5 designed for machine
  // consumption, INCLUDING the enumeration's own `stats`/`truncated` bookkeeping (see
  // `FormattedView`); `issues`/`skippedTableAnalyses` are added because they are the one thing
  // `formatted.json` never had a slot for and a caller reading only the file would otherwise
  // never see them.
  writeFileSync(jsonPath, scenarioJsonText(result), 'utf8');
  writeFileSync(mdPath, result.formatted.markdown, 'utf8');
  console.log(`✓ JSON  → ${jsonPath}`);
  console.log(`✓ Markdown → ${mdPath}`);
}

// Only run CLI when executed directly (not imported) — same idiom as scripts/bpmn/pipeline.js
// and scripts/dmn/pipeline.js.
const isDirectRun = isMainModule(import.meta.url, process.argv[1]);
if (isDirectRun) {
  main().catch((err) => { console.error('Pipeline error:', err); process.exit(1); });
}
