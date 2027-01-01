/**
 * BPMN Generator Pipeline v2.0 — Enterprise Edition
 * OMG BPMN 2.0.2 compliant (formal/2013-12-09, ISO/IEC 19510:2013)
 *
 * Orchestrator: imports all modules and exposes the public API + CLI.
 *
 * Module architecture:
 *   types.js       → Type predicates, BPMN XML tag mapping
 *   utils.js       → Config, visual constants, helpers
 *   rules.js       → Rule engine (38 rules, 3 layers)
 *   validate.js    → Validation wrapper
 *   topology.js    → Gateway directions, topological sort, lane ordering
 *   layout.js      → ELK graph construction + layout execution
 *   coordinates.js → Coordinate maps, edge clipping
 *   bpmn-xml.js    → BPMN 2.0 XML generation
 *   icons.js       → Event markers, task icons
 *   svg.js         → SVG rendering
 *
 * Usage:
 *   node pipeline.js input.json [output-basename]
 *   cat input.json | node pipeline.js - output-basename
 *   node pipeline.js --help          (every flag; an unknown flag is exit 2)
 */

import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';

// Module imports
import { loadConfig, CFG } from '../shared/utils.js';
import { validateLogicCore } from './validate.js';
import { validateModelSchema, LAYOUT_SWITCHES, modelFormat, assertViewFitsModel, formatV2RefusalMessage, FORMAT_V2_VERSIONS } from './schema-gate.js';
import { loadCliCatalog, CatalogRejectedError } from '../shared/catalog.js';
import { resolveFields, formLanes, responsibilityNotes } from './model-v2.js';
import { checkLanguage, DEFINITION_REF_ROWS, resolveRuleProfile } from './rules.js';
import { controlContextOf, wholeModelContext } from './controls.js';
import { controlOverviewLines } from './controls-doc.js';
import { assertMessageLanguage } from '../shared/data-rules.js';
import { resolvedSetOf } from '../shared/rule-profile.js';
import { resolveRuleSet, profileOrRuleSet, ruleSetOptions, ruleSetFromFlags, fingerprintPart, RuleSetRejectedError } from '../shared/rule-sets.js';
import { isArtifact } from './types.js';
import { poolPrefix } from './pool-prefix.js';
import { repeatedFindings } from './drill-down-notes.js';
import { inferGatewayDirections, sortNodesTopologically, orderLanesByFlow, preprocessLogicCore, identifyHappyPathNodes, normalizeEdgeIds } from './topology.js';
import { logicCoreToElk, runElkLayout } from './layout.js';
import { buildCoordinateMap, enforceOrthogonal, clipOrthogonal, messageFlowKey } from './coordinates.js';
import { checkDiagramIntegrity, formatDiWarnings, classifyUnavoidableDi05 } from './di-check.js';
import { checkNetIntegrity } from './net-check.js';
import { strictFindings, DUPLICATE_ID_WARNING } from './strict-verdict.js';
import { bpmnToPN, validateWorkflowNetOptions } from './workflow-net.js';
import { generateBpmnXml, validateBpmnXml } from './bpmn-xml.js';
import { generateSvg } from './svg.js';
import { logicCoreToDot, dotToLogicCore } from './dot.js';
import { resolveRefinement } from './visual-refinement.js';
import { isMainModule } from '../shared/entry-point.js';
import { buildTables, formatTablesMarkdown } from './tables.js';
import { loadView, loadNamedView, isViewName, ViewRejectedError, resolveViewOptions } from '../shared/view.js';
import { applyDerivations, DERIVED_MIXED_JOIN } from './derivations.js';
import { layoutStage } from './layout-stage.js';
import { layoutSubPlanes, subPlaneDiagnostics } from './sub-planes.js';
import { reduceView } from './view-reduce.js';
import { languageTag, modelLanguage, resolveEventMarkers, namingHints } from './naming/index.js';
import { applyLabelBreaks, withOriginalText } from './label-breaks.js';
import { messageCatcherHints } from './message-catcher-hint.js';
import { labelHints } from './label-check.js';
import { lossyFeatureHints } from './lossy-feature-hint.js';
import { adHocHints } from './ad-hoc-hint.js';
import { coded, codeOf } from '../shared/message-codes.js';
import { splitArgs, wantsHelp, unknownFlag, unknownFlagMessage, UNKNOWN_FLAG_EXIT, RULE_SET_FLAGS } from '../shared/cli-flags.js';
// Static on purpose: png.js imports only node: builtins at the top, so loading it costs nothing,
// and the docs gate's package-integrity check follows static imports only, so it sees the font
// path png.js reads. The optional renderer itself is imported lazily, only for --png.
import { loadPngRenderer, PngUnavailableError, writePngPreviews } from '../shared/png.js';
// The one import from outside bpmn/ (fenced in shared/rule-registers.test.js): text for the
// documentation of a Business Rule Task, never a rule — no DMN or cross-notation rule catalog is
// reachable from here.
import { applyDecisionDocumentation, decisionCoreErrors, stripDecisionSection, decisionSectionBody } from '../cross/decision-doc.js';
import { idMap } from '../shared/id-map.js';

// ═══════════════════════════════════════════════════════════════════════
// PUBLIC API — programmatic usage via import
// ═══════════════════════════════════════════════════════════════════════

/**
 * Petri-net translation integrity over a whole Logic-Core — one net per process.
 *
 * `checkNetIntegrity` (net-check.js) is per-process, and `bpmnToPN` flattens containers itself,
 * so a nested subprocess needs no extra call: N pools, N calls, exactly the shape
 * `checkWorkflowNetSoundness` (workflow-net.js) already has.
 *
 * The `[pool] ` prefix is not cosmetic. NC messages name a node id and nothing else, and two
 * participants may legally reuse one id, so an unprefixed collaboration finding would be
 * unattributable — the reader cannot tell which pool's translation broke. `runRules` and
 * `checkWorkflowNetSoundness` both solve this the same way; this is that form, not a third one.
 * `process` carries the same attribution machine-readably, for a caller that would otherwise
 * have to parse the prefix back out of the message.
 *
 * Deliberately NOT conditional on the opt-in `workflow_net` rule layer. When that layer is on,
 * `checkWorkflowNetSoundness` builds its own net per pool and this one is redundant — measured at
 * 0.028–0.037 ms per model, which is not worth a branch. Gating on it would make the always-off
 * default the always-unchecked default, i.e. exactly the state this wiring exists to end.
 *
 * @param {object} lc - Logic-Core (already validated; pools or a single process)
 * @returns {{ ok: boolean, issues: Array<{code, severity, message, elements, process}> }}
 */
function checkNetTranslation(lc) {
  const processes = lc.pools ? lc.pools : [lc];
  const issues = [];
  for (const proc of processes) {
    const prefix = lc.pools ? poolPrefix(proc) : '';
    for (const issue of checkNetIntegrity(bpmnToPN(proc), proc).issues) {
      issues.push({ ...issue, message: prefix + issue.message, process: proc.id });
    }
  }
  return { ok: !issues.some(i => i.severity === 'ERROR'), issues };
}

/**
 * Put the original text (label-breaks.js `applyLabelBreaks`) back into the `text` of each edge
 * label in `edgeLabels` whose flow's text the pass changed. `lines` and the box are left as drawn.
 */
function restoreEdgeLabelText(edgeLabels, lc, originals) {
  for (const [id, text] of originals.edges) {
    if (edgeLabels[id]) edgeLabels[id].text = text;
  }
  for (const [index, text] of originals.messageFlows) {
    const key = messageFlowKey(lc.messageFlows[index]);
    if (edgeLabels[key]) edgeLabels[key].text = text;
  }
}

/**
 * One hint per derived element (derivations.js) — a message level below info: nothing is wrong,
 * the output only shows something the author did not write. In a collaboration the message
 * starts with `[pool] `, as rule findings do.
 */
function derivationHints(derived, lc) {
  const prefixOf = new Map((lc.pools || []).map(p => [p.id, poolPrefix(p)]));
  const text = ({ kind, id, target }) => (kind === DERIVED_MIXED_JOIN
    ? `Join gateway "${id}" split off the mixed gateway "${target}", which more than one flow enters and leaves.`
    : `Join gateway "${id}" derived in front of "${target}", which more than one flow enters.`);
  return derived.map((entry) => ({
    code: 'H01',
    message: `${entry.process === null ? '' : prefixOf.get(entry.process)}${text(entry)}`,
    elements: [entry.id, entry.target, entry.edge],
  }));
}

/**
 * The lane hints about one node (formLanes: `elements[0]` is the node). Under a view that hides
 * steps they are dropped for a node that is not drawn; H05, about a lane, is dropped for a lane
 * the reduction removed.
 */
const DRAWN_NODE_HINTS = new Set(['H02', 'H03', 'H04', 'H08', 'H19', 'H20']);

/** H15 names at most this many flows in its message, like H14; `elements` keeps them all. */
const H15_MAX_FLOWS = 10;

/**
 * H15 for the DI05 findings no order of the participants avoids (di-check.js
 * classifyUnavoidableDi05), `elements` the flows: the CLI's --strict does not count those findings.
 */
function unavoidableCrossingHint({ flows, hubs, cycle }) {
  const quote = (ids) => ids.map((id) => `"${id}"`).join(', ');
  const named = quote(flows.slice(0, H15_MAX_FLOWS))
    + (flows.length > H15_MAX_FLOWS ? ` and ${flows.length - H15_MAX_FLOWS} more` : '');
  const why = hubs.length === 1 ? `"${hubs[0].id}" exchanges messages with ${hubs[0].partners} participants`
    : hubs.length ? `${quote(hubs.map((h) => h.id))} each exchange messages with more than two participants`
    : `${quote(cycle)} exchange messages in a cycle`;
  return {
    code: 'H15',
    message: `No order of the participants avoids every crossing: stacked in one column a participant has at most two neighbours, and ${why}. DI05 on ${named} is reported but does not fail --strict. Accept the crossing, or reduce the message partners (for example, merge black-box participants that play the same part).`,
    elements: [...flows],
  };
}

const CUT_LABEL_KIND = {
  activity: 'The text of', label: 'The label of', flow: 'The label of the flow', annotation: 'The text of',
  pool: 'The name of the participant', lane: 'The name of the lane',
};

/**
 * H16 for one label whose text the SVG had to cut inside a word: the word is wider than the line
 * and has no blank, hyphen, soft hyphen or hyphenation point to break at (bpmn.io lays names out
 * itself and may cut as well). `elements` is the element the label belongs to. A model whose
 * language is not 'de' or 'en' (`language` is its primary subtag, or null) is also told it can
 * declare one, because that is what lets the generator hyphenate.
 */
function labelCutHint({ id, kind, words }, language = null) {
  const declare = language === 'de' || language === 'en' ? ''
    : ' declare the model\'s language ("de" or "en") so the generator can hyphenate it,';
  const quoted = words.map(w => `"${w}"`).join(', ');
  return {
    code: 'H16',
    message: `${CUT_LABEL_KIND[kind]} "${id}" is broken inside ${words.length === 1 ? 'the word' : 'the words'} ${quoted}: ${words.length === 1 ? 'it is' : 'they are'} wider than the line and ${words.length === 1 ? 'has' : 'have'} no place to break. Put a soft hyphen (U+00AD) in the name where the word may break,${declare} or shorten the word.`,
    elements: [id],
  };
}

/**
 * A pipeline result that stopped before any diagram: `errors`, and `rest` for the other validation
 * lists. `findings` is given on format 2.x runs only; without it the result has no `findings` key.
 * `set` is the profile a rule set resolved to, or null; it adds `rulesFingerprint` and its hints, and
 * after them `ruleHints`, those of a rule run that took place, without H34: that hint is about a step
 * of a diagram, and there is none. Without a set there are no hints.
 */
function blockedResult(errors, rest = { warnings: [], advisories: [], metrics: {} }, findings = undefined, set = null, ruleHints = []) {
  return {
    bpmnXml: null, svg: null, coordMap: null, diagnostics: null, netDiagnostics: null,
    validation: { errors, ...rest, hints: set ? [...resolvedSetOf(set).hints, ...ruleHints.filter((h) => h.code !== 'H34')] : [], ...(findings ? { findings } : {}), ...fingerprintPart(set) },
  };
}

/** One ERROR finding per message, `code` read from its `[code] ` prefix unless given. */
function errorFindings(errors, code = null) {
  return errors.map((message) => ({ code: code ?? codeOf(message), severity: 'ERROR', message }));
}

/**
 * The CLI's lines for workflow-net searches that stopped, one per process with
 * `metrics.workflowNet[<process id>].truncated` (only under a profile with the workflow_net layer).
 * Such a search gives no WF01, and runPipeline drops the rule info WF_LIMIT that says so; without
 * these lines a run would pass --strict without a word that the check was incomplete.
 * @param {{ metrics?: object }} validation - a runPipeline `validation`
 * @returns {string[]} `ℹ [<process id>] workflow-net check stopped after <n> states[ (memory limit)]: WF01/WF03 not fully checked`
 */
function workflowNetStopLines(validation) {
  const lines = [];
  for (const [proc, stats] of Object.entries(validation?.metrics?.workflowNet ?? {})) {
    if (!stats?.truncated) continue;
    const why = stats.stopReason === 'memory' ? ' (memory limit)' : '';
    lines.push(`ℹ [${proc}] workflow-net check stopped after ${stats.statesExplored} states${why}: WF01/WF03 not fully checked`);
  }
  return lines;
}

/**
 * Run the full BPMN pipeline programmatically.
 * @param {object} logicCore - Logic-Core JSON object
 * @param {object} [opts={}] - Pipeline options
 * @param {boolean|object} [opts.visualRefinement] - true/false switch every refinement pass; an object { laneCompaction?, edgeLabelCollisionRepair? } switches single passes; omitted -> config.json -> visualRefinement.<pass>
 * @param {boolean} [opts.bendRule] - the bend rule pass (bend-rule.js); default config.json -> layout.bendRule (true)
 * @param {boolean} [opts.alignParticipantPorts] - a message flow to or from a participant (black-box or expanded pool as endpoint) docks level with its other end, not at the middle of the band (routeMessageFlows); default config.json -> layout.alignParticipantPorts (true); `false` docks at the middle of the band, as before the default changed; a view can set it (views/centered-ports-view.json switches it off, views/aligned-ports-view.json names the default)
 * @param {boolean} [opts.messageFlowLabelRepair] - message-flow labels off routes, shapes, labels, headers and lane separators (repairMessageFlowLabels); default config.json -> layout.messageFlowLabelRepair (true)
 * @param {boolean} [opts.nodeLabelsAvoidFlows] - event and gateway labels off their flows (placeNodeLabelsAvoidingFlows); default config.json -> layout.nodeLabelsAvoidFlows (true)
 * @param {boolean} [opts.gatewayTips] - every sequence flow of a gateway docks on a vertex of the diamond (snapGatewayTips); default config.json -> layout.gatewayTips (true)
 * @param {boolean} [opts.foreignShapeRepair] - the stuck-end pass also re-routes a sequence flow through a foreign shape (reclipStuckEnds' foreignShapes, #91), and a flow with a DI08/DI09/DI11 finding left at the end of the routing chain gets a second search (repairRemainingFlowDefects); default config.json -> layout.foreignShapeRepair (true)
 * @param {boolean} [opts.collapsedSubPlanes] - a diagram of its own (one more BPMNDiagram) for the content of every collapsed container with children (sub-planes.js), each with its own DI checks in `diagnostics`; the main diagram and the SVG do not change; default config.json -> layout.collapsedSubPlanes (false)
 * @param {boolean|'off'|'auto'|'always'} [opts.elkWrapping] - ELK row wrapping for long chains (default config.json -> layout.elkWrapping, 'off'); independent of visualRefinement. If ELK fails with wrapping on, the layout is retried without it and `validation.infos` says so
 * @param {'model-order-greedy'|'depth-first'} [opts.cycleBreaking] - how ELK breaks cycles, on every process and expanded subprocess; normally set by a view (`layout.cycleBreaking`). Default: config.json -> elk.layered (model-order-greedy)
 * @param {number} [opts.layerSpacing] - px between two ELK layers, 20 to 400, on every process and expanded subprocess; normally set by a view (`layout.layerSpacing`). Default: config.json -> elk.layered (80)
 * @param {number} [opts.sideBendBudget] - bends a forward sequence flow may take beyond those it had before the bend rule, to leave right and enter left (bend-rule.js), 0 to 4; normally set by a view (`layout.sideBendBudget`). Default: config.json -> layout.bendRuleLimits.sideBendBudget (0)
 * @param {boolean} [opts.reserveAttachedSpace] - the layout keeps room for the artifacts linked to a step (notes, data objects) and for the lower half of its boundary events, and a boundary flow drawn along its host's edge is re-routed (that part belongs to `foreignShapeRepair`); normally set by a view (`layout.reserveAttachedSpace`). Default: false
 * @param {string} [opts.mode='document'] - 'document' (IST, faithful) or 'optimize'/'soll' (enables the Optimization Advisory layer)
 * @param {string|object} [opts.ruleProfile] - Base rule profile (path or object); mode augments it
 * @param {string|object} [opts.rules] - a rule set instead of a profile: a name, a path to a set.json, an
 *   object, or what `resolveRuleSet` returned (references/ruleset-schema.json); `null` is "not given", and
 *   together with `ruleProfile` it is an error. Resolved before any work; mode augments it
 * @param {string[]} [opts.rulesDirs] - folders searched for a rule set name, after the shipped sets
 * @param {'library'|'mcp'|'http'} [opts.rulesChannel='library'] - who hands the set over, and so what it may do
 *   (shared/rule-sets.js). A server that passes on what a client sent names its own channel
 * @param {string|null} [opts.messageLanguage] - the language (a tag such as `de` or `en-GB`) of the messages of
 *   the rules a rule set brings, where they have it; else the check language, English, German. The generator's
 *   own messages stay as they are. Any other value is a TypeError
 * @param {{ maxStates?: number }} [opts.workflowNet] - the workflow-net layer (on only when the profile
 *   enables it, e.g. rules/strict-profile.json): `maxStates` is its state limit per process, an integer
 *   from 1 000 to 2 000 000, default 10 000 (runRules). A stopped search shows as
 *   `validation.metrics.workflowNet[process].truncated` and gives no WF01 (the rule info WF_LIMIT is
 *   dropped like every rule info; the CLI prints a line of its own); time and memory grow with the
 *   limit, up to about 3 KB per marking; a heap guard stops the search at 70 % of the heap limit. `null` is "not given". Checked before any work, the view included
 *   (TypeError, RangeError); a view cannot set it
 * @param {object[]} [opts.decisions] - Decision-Core documents. When given (even empty), every
 *   businessRuleTask with a decisionRef gets its decision table in its documentation, as a marked
 *   section that replaces any earlier one (cross/decision-doc.js). Each document passes the
 *   Decision-Core schema gate first; a failure blocks like a validation error
 * @param {string} [opts.locale] - label locale of that section, default config.json -> dmn.labels.locale
 * @param {string|object|null} [opts.view] - a view (shared/view.js; a path or an object; `null` is no view): its
 *   `ruleProfile` (a rule profile or a rule set, looked up in `rulesDirs` too) and `layout` values apply where
 *   the matching option is not given (`rules` or `ruleProfile` for the first), and its
 *   `derivations` add elements after validation — the rules judge the author's model, every step
 *   from gateway directions on sees the derived one. An invalid view rejects with ViewRejectedError.
 *   A view's `lanes` (`role`, `unit`, `system`, `none`, or the object form, see `normalizeLanesOption`) forms the lanes of a format 2.x model from its
 *   assignments or systems (absent: `role`); on a 1.x model, which carries its own lanes, such a view rejects
 *   with ViewRejectedError, whose text names the translator `node bpmn/migrate.js`. A view's `hide`
 *   (`{ automatic?, types?, steps? }`) leaves those steps of a format 2.x model out of the diagram
 *   (view-reduce.js reduceView, after the lanes and before the derivations); the rules, the tables
 *   and `--doc` still see the full model. On a 1.x model such a view rejects the same way
 * @param {object} [opts.catalog] - the catalogue `{ actors, systems?, data?, scheme? }` of a format 2.x model, as an
 *   object (shared/catalog.js loadCatalog reads a file); a string throws a TypeError, and so does a
 *   catalogue with a 1.x model. A 2.x model first passes resolveFields (format schema, catalogue,
 *   assignments, systems and data access: C01–C06, C14–C17); its findings, or `mode` optimize/soll, return early like a validation error
 * @returns {Promise<{
 *   bpmnXml: string|null,
 *   svg: string|null,
 *   coordMap: object|null,
 *   diagnostics: {ok: boolean, issues: object[]}|null,
 *     post-layout geometry findings (di-check.js, DI01-DI10); `null` when validation blocked and
 *     no layout ran — "no artefact", which is not the same claim as "clean"
 *   netDiagnostics: {ok: boolean, issues: object[]}|null,
 *     Petri-net translation findings (net-check.js, NC01-NC06), one call per pool, messages
 *     prefixed `[pool] ` and carrying `process`; `null` on the same early-return path. A separate
 *     key from `diagnostics` because that one's `code` is a closed DI enum in
 *     references/api-schema.json
 *   validation: {errors: string[], warnings: string[], advisories: object[], metrics: object,
 *                hints: Array<{code: string, message: string, elements: string[]}>,
 *                infos?: string[], xmlWarnings?: string[],
 *                findings?: Array<{code: string, severity: string, message: string}>,
 *                rulesFingerprint?: string}
 *     `rulesFingerprint` (last, also on an early return): `sha256:…` of the rule set, only when one was given.
 *     `hints` (always present; on an early return only those of a rule set, else empty): first H09 per catalogue entry the process file
 *     replaces and H21 per used data item without a recorded kind (resolveFields, `elements: [id]`), then the lane hints of a format 2.0
 *     model (formLanes: H02–H06, H08, H19, H20; under a view with `hide` without those about a step that
 *     is not drawn or a lane that was removed), then the hints of that view's reduction (reduceView:
 *     H22 a step that stays visible or an unknown id, H23 a moved message flow or a dropped text
 *     annotation, H24 a gateway whose branches all lead to one node), then one entry per element the view derived — H01 a join
 *     gateway (in front of a node, or split off a mixed gateway) and its onward flow, `elements: [gatewayId, targetId, flowId]` —, then, for a model
 *     with a supported `language`, H10 per event marker inferred from the name and H11 per event
 *     whose name gave a marker before a language was declared and gives none or another one now
 *     (naming/index.js namingHints), `elements: [eventId]`; under a view with `hide` they judge the
 *     model before the reduction, without the H10 and H11 of a step that is not drawn; then H15–H18
 *     (after the layout), then H25 per element the SVG draws with a feature the XML does not carry
 *     (lossy-feature-hint.js: the event markers multiple and parallelMultiple, isAdHoc on a node that is no
 *     subProcess), `elements: [id]`; then H35 per ad hoc subprocess with a start or end event or without an
 *     activity (ad-hoc-hint.js), `elements: [id]`;
 *     then, only with a rule set, the hints of the set (H26–H29); after them, with or without a set, those of
 *     rule K01 (H32 to H34: controls.js; no H34 for a step that is not drawn), then those of the rule run under a set (H30, H31)
 *     `findings` (format 2.x runs only, absent on 1.x): Array<{code, severity, message}>, each
 *     `message` the very string in `errors`, `warnings` or `infos` — errors first, then warnings, then
 *     on a success result the C09 information (responsibilityNotes, the scheme's count rules, also
 *     leading `infos`). The resolveFields and F04 findings code their prefix, a failing `decisions`
 *     gate F05, the rule findings their rule id (S/M/P/WF/K; rule infos dropped as above), formLanes C10
 *     followed by the rule warnings. A blocked result carries no C09. Layout notes in `infos` and
 *     `xmlWarnings` get no finding
 * }>}
 * @throws {RuleSetRejectedError}
 */
async function runPipeline(logicCore, callerOpts = {}) {
  return runWithControls(logicCore, callerOpts);
}

/** runPipeline; `controls` is what K01 reads of the whole model when `logicCore` is cut out of one (drill-down). */
async function runWithControls(logicCore, callerOpts, controls = null) {
  // The view first: a rejected view fails before any work, and from here on `opts` holds the
  // effective options (explicit option, else the view's value, else absent -> config.json).
  // `view: null` means "not given", as over MCP and HTTP.
  // The workflow-net option first of all (a view cannot set it): a wrong value fails before any work.
  validateWorkflowNetOptions(callerOpts.workflowNet);
  assertMessageLanguage(callerOpts.messageLanguage);
  const opts = resolveViewOptions(callerOpts.view == null ? null : loadView(callerOpts.view), callerOpts);

  // A rule set is resolved before any work, so a refused one costs nothing and every early return
  // below carries its fingerprint. A profile keeps its place, right before the rules.
  const givenSet = opts.rules == null && !resolvedSetOf(opts.ruleProfile) ? null
    : resolveRuleProfile(opts.ruleProfile ?? null, opts.mode, ruleSetOptions(opts));
  const ruleHints = []; // of the rule run, below
  const blocked = (errors, rest, findings) => blockedResult(errors, rest, findings, givenSet, ruleHints);

  // Format 2.0 (design 7.3 step 2): checked against its catalogue and translated into the
  // intermediate form without lanes; the lanes are formed after validation. A 1.x model runs as
  // before, and a view that would form lanes is refused for it: it carries its own (design 6).
  if (opts.catalog != null && (typeof opts.catalog !== 'object' || Array.isArray(opts.catalog))) {
    throw new TypeError('catalog must be a catalogue object; read a file with loadCatalog');
  }
  const v2 = modelFormat(logicCore) === '2';
  let source = logicCore;
  let resolved = null;
  let resolveHints = [];
  // C09 (information) of a 2.x model, given only on a success result: a blocked one keeps its shape.
  let notes = [];
  if (v2) {
    if (opts.mode === 'optimize' || opts.mode === 'soll') {
      const modeErrors = [coded('F04', `mode "${opts.mode}" is not available for format 2.0 models yet`)];
      return blocked(modeErrors, undefined, errorFindings(modeErrors));
    }
    const fields = resolveFields(logicCore, { catalog: opts.catalog ?? undefined, viewName: opts.viewName ?? 'default' });
    if (fields.errors.length) return blocked(fields.errors, undefined, errorFindings(fields.errors));
    ({ lc: source, resolved } = fields);
    resolveHints = fields.hints;
    notes = responsibilityNotes(source, resolved);
  } else {
    if (opts.catalog != null) throw new TypeError('catalog applies to format 2.0 models only');
    assertViewFitsModel(logicCore, { view: opts.viewName, lanes: opts.lanes, hide: opts.hide });
  }

  // Deep clone (no mutation of the caller's object) that also gives every id-less edge its id,
  // once, before validation, the net check and layout: nothing downstream invents one (#64).
  let lc = normalizeEdgeIds(source);

  // Decision tables into Business Rule Task documentation — only when the caller supplies the
  // decision models (cross/decision-doc.js). Text, never geometry; without `decisions` nothing
  // here runs and the output is byte-identical to a call without the option.
  if (opts.decisions !== undefined) {
    if (!Array.isArray(opts.decisions)) throw new TypeError('decisions must be an array of Decision-Core documents');
    const decisionErrors = decisionCoreErrors(opts.decisions);
    if (decisionErrors.length) {
      return blocked(decisionErrors, undefined, v2 ? errorFindings(decisionErrors, 'F05') : undefined);
    }
    lc = applyDecisionDocumentation(lc, opts.decisions, { locale: opts.locale });
  }

  // The marker of every event, decided once for the rules and both writers (naming/index.js): for
  // a model in a supported `language` each event without `marker` gets `_marker`; without one this
  // only drops `_marker` keys a caller supplied, so they decide nothing.
  const marked = resolveEventMarkers(lc);

  const profile = givenSet ?? resolveRuleProfile(opts.ruleProfile ?? null, opts.mode);
  // A 2.x run also gives its rule findings as objects (`validation.findings`); rule infos are
  // dropped here as their strings are. runRules emits layer by layer (S, M, P, WF, K), so a warning
  // can precede a later layer's error: a stable partition lists the errors, then the warnings.
  const { errors, warnings, advisories = [], metrics, findings: allRuleFindings } = validateLogicCore(lc, profile, { withFindings: v2, workflowNet: opts.workflowNet, hints: ruleHints, messageLanguage: opts.messageLanguage, controls: v2 ? controlContextOf(logicCore, resolved) : controls });
  const ruleFindings = v2
    ? [...allRuleFindings.filter((f) => f.severity === 'ERROR'), ...allRuleFindings.filter((f) => f.severity === 'WARNING')]
    : undefined;
  if (errors.length) {
    return blocked(errors, { warnings, advisories, metrics }, ruleFindings);
  }

  // The lanes of a 2.0 model AFTER validation (design 7.3 step 5): the rules judged the model
  // without lanes, so its verdict is the same under every view (check M). Before the derivations,
  // so a derived join takes the lane of its target.
  let laneHints = [];
  if (v2) {
    const formed = formLanes(lc, resolved, { lanes: opts.lanes ?? 'role' });
    if (formed.errors.length) {
      return blocked(formed.errors, { warnings, advisories, metrics }, [...errorFindings(formed.errors), ...ruleFindings]);
    }
    lc = formed.lc;
    laneHints = [...resolveHints, ...formed.hints];
  }

  // A view's hidden steps leave the drawn form here (view-reduce.js), after the lanes and before
  // the derivations, so a step that gains a second entering flow gets its join like any other.
  // The rules above judged the full model, so the verdict is the same under every view. Only a
  // view with `hide` on a 2.x model gets here; every other call runs exactly as before.
  let reduction = null;
  let preReduction = null;
  if (v2 && opts.hide !== undefined) {
    preReduction = lc;
    reduction = reduceView(lc, resolved, { hide: opts.hide });
    lc = reduction.lc;
    const { notDrawn, prunedLanes } = reduction;
    const kept = (h) => !(DRAWN_NODE_HINTS.has(h.code) && notDrawn.has(h.elements[0]))
      && !(h.code === 'H05' && prunedLanes.has(h.elements[0]));
    laneHints = [...laneHints.filter(kept), ...reduction.hints];
  }

  // Derivations AFTER validation: the rules (and the schema gate before runPipeline) judge the
  // author's model; the derived one carries `_derived` nodes and edges the input schema does not know.
  const derivation = applyDerivations(lc, opts.derivations);
  lc = derivation.lc;
  // The naming hints of a reduced run judge the form before the reduction, so H12–H14 are the same
  // under every view; an H10 or H11 of a step that is not drawn is dropped. Under a rule set they
  // judge in its check language, with its language packs, as the rules did.
  const ruleSet = resolvedSetOf(profile);
  const checked = ruleSet ? checkLanguage(reduction === null ? lc : preReduction, ruleSet) : null;
  const namingSet = ruleSet ? { language: checked, packs: ruleSet.packs[checked] } : undefined;
  const naming = reduction === null
    ? namingHints(lc, marked, namingSet)
    : namingHints(preReduction, marked, namingSet).filter((h) => !((h.code === 'H10' || h.code === 'H11') && reduction.notDrawn.has(h.elements[0])));
  const hints = [...laneHints, ...derivationHints(derivation.derived, lc), ...naming];
  // The steps hidden per pool, for the XML writer, and the message flows moved to a pool with the
  // drawn neighbours of their hidden step, for routeMessageFlows; set only when a step is hidden.
  if (reduction !== null && reduction.hidden.size > 0) lc._reduction = { hidden: reduction.hidden, moved: reduction.moved };

  const allProcesses = lc.pools ? lc.pools : [lc];
  for (const proc of allProcesses) {
    inferGatewayDirections(proc.nodes || [], proc.edges || []);
  }

  // Net integrity: the same statement one layer over from the DI check below. A green validation
  // says nothing about the Petri net the analysis layers reason on — `checkSoundness` never sees
  // the Logic-Core its net came from, so a translation defect yields a well-formed verdict about
  // the wrong graph.
  //
  // Computed HERE, before `layoutStage`, and that is a correctness constraint rather than a
  // preference: its `logicCoreToElk` calls `preprocessLogicCore`, whose `sortNodesTopologically`
  // rebuilds `proc.nodes` from an id-keyed map — in place, on this very object. Two nodes sharing
  // an id therefore collapse into one before layout, and a check running after it would be
  // handed a Logic-Core the defect has already been erased from. Which is exactly the mistake
  // this pass exists to prevent, one level up: judging a graph that is not the model's.
  // `bpmnToPN` does not read the gateway direction the loop above writes, so the position within
  // this block is free; the position relative to `layoutStage` is not.
  //
  // Computed, never acted on. `runPipeline` produces a diagnostic and the caller decides what it
  // means — which is what lets `main()` gate on it, the HTTP layer turn it into a status and
  // `agents/layout.js` pass it through without retrying. Returning early here instead would make
  // one key a gate in the library and a report over HTTP. Kept as its own key rather than merged
  // into `diagnostics` because that one's `code` is a closed DI01…DI12 enum in
  // references/api-schema.json, which the docs gate validates a real response against.
  const netDiagnostics = checkNetTranslation(lc);

  // which refinement passes run — see resolveRefinement
  const refine = resolveRefinement(opts.visualRefinement);
  // The layout switches: omitted means config.json -> layout.<switch>; anything but a boolean throws,
  // so `"false"` cannot switch a pass on by being truthy (the surfaces gate it as a schema_error).
  for (const key of LAYOUT_SWITCHES) {
    if (opts[key] !== undefined && typeof opts[key] !== 'boolean') {
      throw new TypeError(`${key} must be a boolean (got ${JSON.stringify(opts[key])})`);
    }
  }

  // Break points for the labels (label-breaks.js), immediately before layout: in a model whose
  // language is German or English ('de-AT' counts as 'de'), each word that cannot fit its line gets
  // U+00AD at its hyphenation points, in this internal copy only (`lc` is the deep clone made
  // above, never the caller's object). The geometry, the SVG, H16 and H18 read these texts; the
  // XML and H17 read `authored` below, the names as written. Any other language changes nothing.
  const originals = applyLabelBreaks(lc, modelLanguage(lc));
  const { coordMap, layoutInfos } = await layoutStage(lc, opts, refine);
  // A diagram of its own for the content of every collapsed container (sub-planes.js): one more
  // BPMNDiagram each in the XML. The main diagram and the SVG do not change.
  if (opts.collapsedSubPlanes ?? (CFG.layout?.collapsedSubPlanes === true)) coordMap.subPlanes = await layoutSubPlanes(lc, opts);

  // The model with the author's names, for every output that is text rather than drawing. Taken
  // AFTER layout, which sorts `proc.nodes` in place: a clone taken before would keep the input
  // order and change the order of the elements in the XML. Without a changed name it is `lc`.
  const changed = originals.nodes.size + originals.edges.size + originals.messageFlows.size > 0;
  const authored = changed ? withOriginalText(lc, originals) : lc;
  // For `bg:rules`; a key of that name in the caller's model decides nothing.
  authored._rulesFingerprint = fingerprintPart(profile).rulesFingerprint;
  const bpmnXml   = await generateBpmnXml(authored, coordMap);
  const cutLabels = [];
  const svg       = generateSvg(lc, coordMap, { onCut: c => cutLabels.push(c) });

  // Round-trip XML validation: parse back through moddle to catch structural issues
  const roundTrip = await validateBpmnXml(bpmnXml);

  // DI integrity: the rule engine never sees a coordinate, so a layout defect
  // passes validation green. This pass inspects the produced geometry.
  const diagnostics = checkDiagramIntegrity(coordMap, lc, { alongOutlineMinPx: CFG.layout?.alongOutlineMinPx });
  // Format 2.x only: a DI05 no participant order avoids keeps its code and gains a clause; H15,
  // after the naming hints and before H16, names its flows, and the CLI's --strict does not count them. A 1.x model gets
  // neither (its responses stay as they were), so its --strict still counts every DI05.
  const unavoidable = v2 ? classifyUnavoidableDi05(coordMap, lc, diagnostics.issues) : null;
  if (unavoidable) hints.push(unavoidableCrossingHint(unavoidable));
  // The same checks for every sub-plane, after the DI05 classification, which knows the main diagram only.
  if (coordMap.subPlanes) {
    diagnostics.issues.push(...subPlaneDiagnostics(coordMap.subPlanes, CFG.layout?.alongOutlineMinPx));
    diagnostics.ok = !diagnostics.issues.some((i) => i.severity === 'ERROR');
  }
  // H16, after H15: one per label the SVG cut inside a word, taken from the layout that drew it (any format).
  const labelLanguage = modelLanguage(lc);
  hints.push(...cutLabels.map((c) => labelCutHint(c, labelLanguage)));
  // H17, after H16: one per message catcher without an incoming message flow (more than one participant).
  hints.push(...messageCatcherHints(authored));
  // H18, after H17: a label crossed, misplaced or crowded, read from the boxes and routes the
  // XML and SVG above were written from (label-check.js; any format; nothing moves).
  hints.push(...labelHints(lc, coordMap));
  // H25, after H18: an element the SVG draws with a feature the XML above does not carry
  // (the markers multiple and parallelMultiple, isAdHoc on a node that is no subProcess;
  // lossy-feature-hint.js; any format).
  hints.push(...lossyFeatureHints(authored, { subPlanes: coordMap.subPlanes !== undefined }));
  // H35, after H25: start or end events in an ad hoc subprocess, or no activity (any format). The model
  // before a view hid steps, so a hidden step never reads as a missing one.
  hints.push(...adHocHints(preReduction ?? authored));
  // Last, H26 to H29 from the resolution of the rule set, then the hints of the rules (H32 to H34 of K01, H30, H31).
  // H34 of a step the view does not draw is dropped like the other hints about one; H32 and H33 belong to the verdict and stay.
  hints.push(...(ruleSet?.hints ?? []), ...ruleHints.filter((h) => !(h.code === 'H34' && reduction?.notDrawn.has(h.elements[0]))));
  // The edge labels handed back carry the author's text too; their `lines` stay the drawn ones.
  if (changed) {
    restoreEdgeLabelText(coordMap.edgeLabels, lc, originals);
    for (const sp of coordMap.subPlanes ?? []) restoreEdgeLabelText(sp.coordMap.edgeLabels, lc, originals);
  }

  return {
    bpmnXml, svg, coordMap, diagnostics, netDiagnostics,
    validation: {
      errors: [], warnings, infos: [...notes, ...layoutInfos], advisories, metrics, xmlWarnings: roundTrip.warnings, hints,
      ...(v2 ? { findings: [...ruleFindings, ...notes.map((message) => ({ code: 'C09', severity: 'INFO', message }))] } : {}),
      ...fingerprintPart(profile),
    },
  };
}

/**
 * Generate a Markdown documentation companion for a Logic-Core process, with the control overview at its
 * end when an approval step states a risk (controls-doc.js).
 * @param {object} lc - the model as written
 * @param {object|null} [controls] - of a format 2.x model, whose performers only the catalogue names:
 *   `wholeModelContext` of its intermediate form; without it the overview calls them "nicht bestimmbar"
 */
function generateProcessDoc(lc, controls = null) {
  const lines = [];
  const processes = lc.pools ? lc.pools : [lc];
  lines.push(`# ${lc.pools ? 'Collaboration' : (lc.name || 'Process')}`);
  if (lc.pools) lines.push(`\n${processes.length} Pools, ${(lc.messageFlows || []).length} Message Flows\n`);
  for (const proc of processes) {
    if (lc.pools) lines.push(`\n## ${proc.name || proc.id}\n`);
    if (proc.documentation) lines.push(`${proc.documentation}\n`);
    const documented = (proc.nodes || []).filter(n => n.documentation || n.name);
    if (documented.length > 0) {
      lines.push('| Element | Typ | Dokumentation |');
      lines.push('|---------|-----|---------------|');
      for (const n of documented) {
        // A generated decision section (cross/decision-doc.js) is an aligned text table: squeezed
        // into one table cell it would be unreadable, so the cell keeps the author's text and the
        // section follows the table as a preformatted block.
        const section = decisionSectionBody(n.documentation);
        const cell = section === null ? (n.documentation || '\u2014') : stripDecisionSection(n.documentation);
        lines.push(`| ${n.name || n.id} | ${n.type} | ${cell.replace(/\n/g, ' ')} |`);
      }
      for (const n of documented) {
        const section = decisionSectionBody(n.documentation);
        if (section) lines.push('', `### ${n.name || n.id}`, '', '```text', section, '```');
      }
    }
  }
  lines.push(...controlOverviewLines(lc, controls));
  return lines.join('\n');
}

// ═══════════════════════════════════════════════════════════════════════
// DRILL-DOWN — hierarchical SubProcess diagrams
// ═══════════════════════════════════════════════════════════════════════

/**
 * Find all expanded subprocesses (recursive, handles nesting).
 */
function findExpandedSubProcesses(nodes, parentPath = []) {
  const result = [];
  for (const node of nodes) {
    if (node.type === 'subProcess' && node.isExpanded && node.nodes?.length) {
      const path = [...parentPath, { id: node.id, name: node.name || node.id }];
      result.push({ node, path });
      // Recurse into nested subprocesses
      result.push(...findExpandedSubProcesses(node.nodes, path));
    }
  }
  return result;
}

/** The ids of the nodes and flows of `container` (a process or a subprocess), at any depth. */
function idsBelow(container, ids = new Set()) {
  for (const edge of container.edges || []) if (edge.id) ids.add(edge.id);
  for (const node of container.nodes || []) {
    ids.add(node.id);
    idsBelow(node, ids);
  }
  return ids;
}

/**
 * The associations of a parent diagram. `boxOf` gives, for the id of a node or flow that left with
 * the content of a subprocess, the subprocess left in its place. A note, group or data object that
 * is still there is linked to that subprocess instead of the element it named; a link whose note
 * left as well is dropped (the diagram of the subprocess shows it), and so is one the note already
 * has to that subprocess in the same direction. Links that touch no removed element stay as written.
 */
function liftAssociations(lc, boxOf) {
  const typeOf = new Map();
  const collect = (nodes) => { for (const n of nodes || []) { typeOf.set(n.id, n.type); collect(n.nodes); } };
  for (const proc of lc.pools ? lc.pools : [lc]) collect(proc.nodes);
  // An undirected link is the same link read from either end.
  const keyOf = (a) => JSON.stringify(a.directed === true ? [a.source, a.target, true] : [...[a.source, a.target].sort(), false]);
  const touched = (a) => boxOf.has(a.source) || boxOf.has(a.target);
  const seen = new Set(lc.associations.filter((a) => !touched(a)).map(keyOf));
  return lc.associations.flatMap((a) => {
    if (!touched(a)) return [a];
    if (boxOf.has(a.source) && boxOf.has(a.target)) return [];
    const lifted = boxOf.has(a.source) ? { ...a, source: boxOf.get(a.source) } : { ...a, target: boxOf.get(a.target) };
    const kept = boxOf.has(a.source) ? a.target : a.source;
    if (!isArtifact(typeOf.get(kept)) || seen.has(keyOf(lifted))) return [];
    seen.add(keyOf(lifted));
    return [lifted];
  });
}

/**
 * Deep-clone LogicCore with all expanded subprocesses collapsed.
 * Collapsed = remove inner nodes/edges, set isExpanded: false. An association that named a removed
 * node or flow follows liftAssociations, so the parent diagram refers to nothing it does not have.
 */
function collapseSubProcesses(logicCore) {
  const lc = JSON.parse(JSON.stringify(logicCore));
  const processes = lc.pools ? lc.pools : [lc];
  const boxOf = new Map();
  for (const proc of processes) {
    proc.nodes = (proc.nodes || []).map(n => {
      if (n.type === 'subProcess' && n.isExpanded) {
        for (const id of idsBelow(n)) boxOf.set(id, n.id);
        const { nodes: _n, edges: _e, ...rest } = n;
        return { ...rest, isExpanded: false };
      }
      return n;
    });
  }
  // An id the parent still has (a model with the same id inside and outside) names that element.
  for (const proc of processes) for (const id of idsBelow(proc)) boxOf.delete(id);
  for (const flow of Array.isArray(lc.messageFlows) ? lc.messageFlows : []) boxOf.delete(flow.id);
  if (boxOf.size && Array.isArray(lc.associations)) lc.associations = liftAssociations(lc, boxOf);
  return lc;
}

/**
 * Extract a subprocess's internal flow as a standalone Logic-Core. A valid `language` of the
 * source root comes along (first key), so a child diagram names the language of its parent, and so
 * do the associations whose two ends (nodes or flows) lie inside the subprocess (last key).
 */
function extractSubProcessAsLogicCore(logicCore, subProcessId) {
  const sub = findSubProcessAsLogicCore(logicCore, subProcessId);
  if (!sub) return sub;
  const language = languageTag(logicCore);
  const inside = idsBelow(sub.pools[0]);
  const associations = (Array.isArray(logicCore.associations) ? logicCore.associations : [])
    .filter((a) => inside.has(a.source) && inside.has(a.target));
  return { ...(language !== null ? { language } : {}), ...sub, ...(associations.length ? { associations } : {}) };
}

function findSubProcessAsLogicCore(logicCore, subProcessId) {
  const processes = logicCore.pools ? logicCore.pools : [logicCore];
  for (const proc of processes) {
    for (const node of (proc.nodes || [])) {
      if (node.id === subProcessId && node.isExpanded && node.nodes?.length) {
        const laneId = `Lane_${subProcessId}`;
        // Set Format A (node.lane) in addition to Format B (lane.nodeIds)
        for (const n of node.nodes) {
          if (!n.lane) n.lane = laneId;
        }
        return {
          pools: [{
            id: `Pool_${subProcessId}`,
            name: node.name || subProcessId,
            lanes: [{ id: laneId, name: node.name || subProcessId, nodeIds: node.nodes.map(n => n.id) }],
            nodes: node.nodes,
            edges: node.edges || [],
          }],
        };
      }
      // Recurse for nested subprocesses
      if (node.type === 'subProcess' && node.isExpanded && node.nodes?.length) {
        const nested = findSubProcessAsLogicCore(
          { pools: [{ ...proc, nodes: node.nodes, edges: node.edges || [] }] },
          subProcessId,
        );
        if (nested) return nested;
      }
    }
  }
  return null;
}

/**
 * A cut-out as the CLI draws it, with two losses made good (a cut-out without them stays as it is):
 * - a node that refers to a top-level definition was refused as dangling. All definitions come along:
 *   with only the named ones, an event that names none would be tied to the one that is left.
 * - a node with a lane of the pool around the subprocess was drawn outside the only lane there is.
 */
function repairCutOut(subLc, logicCore) {
  const [pool] = subLc.pools;
  const refers = (nodes) => (nodes || []).some((n) => DEFINITION_REF_ROWS.some(({ field }) => n[field] != null) || refers(n.nodes));
  return {
    ...subLc,
    pools: [{ ...pool, nodes: pool.nodes.map((n) => ({ ...n, lane: pool.lanes[0].id })) }],
    ...(logicCore.definitions?.length && refers(pool.nodes) ? { definitions: logicCore.definitions } : {}),
  };
}

/** Why the parent diagram cannot draw a message flow: one reason per flow with an end inside an expanded subprocess. */
function hiddenMessageFlows(logicCore, parentLc) {
  const inParent = new Set((parentLc.pools ?? [parentLc]).flatMap((proc) => [...idsBelow(proc)]));
  const boxOf = new Map();
  for (const proc of logicCore.pools ?? [logicCore]) {
    for (const n of proc.nodes || []) {
      if (n.type === 'subProcess' && n.isExpanded) for (const id of idsBelow(n)) if (!inParent.has(id)) boxOf.set(id, n.id);
    }
  }
  return (logicCore.messageFlows || []).flatMap((flow) => {
    const end = [flow.source, flow.target].find((id) => boxOf.has(id));
    return end === undefined ? [] : [{ flow, reason: `MessageFlow "${flow.id || ''}" ends at "${end}" inside the subprocess "${boxOf.get(end)}", which the parent diagram of --drill-down shows closed, so it cannot be drawn there.` }];
  });
}

/**
 * Build navigation metadata for all subprocesses.
 */
function buildNavigation(logicCore) {
  const processes = logicCore.pools ? logicCore.pools : [logicCore];
  const allSubs = [];
  for (const proc of processes) {
    allSubs.push(...findExpandedSubProcesses(proc.nodes || []));
  }
  return {
    subProcesses: allSubs.map(s => ({
      id: s.node.id,
      name: s.node.name || s.node.id,
      breadcrumb: s.path.map(p => p.name),
      nodeCount: s.node.nodes.length,
      edgeCount: (s.node.edges || []).length,
    })),
  };
}

/**
 * Generate a diagram set: parent diagram (subprocesses collapsed) + per-subprocess diagrams.
 * @returns {Promise<{parent: object, subProcesses: object, navigation: object}>}
 */
async function generateDiagramSet(logicCore, opts = {}) {
  return buildDiagramSet(logicCore, opts);
}

/**
 * generateDiagramSet; `forCli` repairs the cut-outs (repairCutOut), blocks a subprocess whose layout fails
 * instead of throwing for the whole set, and says why a message flow stops the parent.
 */
async function buildDiagramSet(logicCore, opts, forCli = false) {
  // Format 2.0 (design 9): drill-down does not read it yet; refused before any work, as a blocked
  // parent result like runPipeline's, so every caller reports it as a pipeline error.
  if (modelFormat(logicCore) === '2') {
    // An unsupported 2.x version is named (F02), as on every entry point that refuses 2.x; the supported ones keep F04.
    const refusal = [FORMAT_V2_VERSIONS.includes(logicCore.$schemaVersion)
      ? coded('F04', 'drill-down is not available for format 2.0 models yet')
      : coded('F02', formatV2RefusalMessage(logicCore))];
    // As in runPipeline: `rules` beside a profile is an error, and a set may come resolved as `ruleProfile`.
    const set = opts.rules == null && !resolvedSetOf(opts.ruleProfile) ? null : profileOrRuleSet(opts.ruleProfile ?? null, ruleSetOptions(opts));
    return {
      parent: blockedResult(refusal, undefined, errorFindings(refusal), set),
      subProcesses: idMap(),
      navigation: { subProcesses: [] },
    };
  }

  // Read before anything is cut out: a cut-out has other lanes and lacks steps an approval secures.
  const controls = wholeModelContext(logicCore);

  // 1. Parent diagram with subprocesses collapsed
  const parentLc = collapseSubProcesses(logicCore);
  let parent = await runWithControls(parentLc, opts, controls);
  const hidden = forCli && !parent.bpmnXml ? hiddenMessageFlows(logicCore, parentLc) : [];
  if (hidden.length) {
    // Without these flows, so the errors beside the reasons are the parent's own.
    const flows = new Set(hidden.map(({ flow }) => JSON.stringify(flow)));
    const rest = await runWithControls({ ...parentLc, messageFlows: parentLc.messageFlows.filter((f) => !flows.has(JSON.stringify(f))) }, opts, controls);
    parent = { ...parent, validation: { ...parent.validation, errors: [...hidden.map((h) => h.reason), ...rest.validation.errors] } };
  }
  // H35 judges the content, which collapsing took away: the hints of the model as written, for the
  // subprocesses the parent diagram shows.
  if (parent.bpmnXml) {
    const shown = new Set((parentLc.pools ?? [parentLc]).flatMap((proc) => [...idsBelow(proc)]));
    parent.validation.hints = [
      ...parent.validation.hints.filter((h) => h.code !== 'H35'),
      ...adHocHints(logicCore).filter((h) => shown.has(h.elements[0])),
    ];
  }

  // 2. Per-subprocess diagrams
  const processes = logicCore.pools ? logicCore.pools : [logicCore];
  const allSubs = [];
  for (const proc of processes) {
    allSubs.push(...findExpandedSubProcesses(proc.nodes || []));
  }

  const subProcesses = idMap();
  for (const { node } of allSubs) {
    const subLc = extractSubProcessAsLogicCore(logicCore, node.id);
    if (subLc) {
      // What the caller got wrong (a view, a rule set) has thrown for the parent already.
      subProcesses[node.id] = !forCli ? await runWithControls(subLc, opts, controls)
        : await runWithControls(repairCutOut(subLc, logicCore), opts, controls)
          .catch((e) => blockedResult([`The diagram could not be generated: ${String(e.message).split('\n')[0]}`]));
    }
  }

  // 3. Navigation
  const navigation = buildNavigation(logicCore);

  return { parent, subProcesses, navigation };
}

// Note on `generateBpmnXml` and `generateSvg`: they expect runPipeline's copy of the model. Called
// directly on a model with `language`, they write legacy markers (only runPipeline resolves the
// language-aware ones); a node key starting with `_` is reserved for the pipeline.
export {
  runPipeline,
  resolveRuleSet,
  resolvedSetOf,
  validateLogicCore,
  inferGatewayDirections,
  sortNodesTopologically,
  orderLanesByFlow,
  preprocessLogicCore,
  logicCoreToElk,
  runElkLayout,
  buildCoordinateMap,
  generateBpmnXml,
  validateBpmnXml,
  generateSvg,
  enforceOrthogonal,
  clipOrthogonal,
  loadConfig,
  CFG,
  logicCoreToDot,
  dotToLogicCore,
  generateProcessDoc,
  identifyHappyPathNodes,
  generateDiagramSet,
  workflowNetStopLines,
  collapseSubProcesses,
  extractSubProcessAsLogicCore,
  buildTables,
  formatTablesMarkdown,
};

// ═══════════════════════════════════════════════════════════════════════
// CLI ENTRY POINT
// ═══════════════════════════════════════════════════════════════════════

const USAGE = 'Usage: node pipeline.js <input.json | -> [output-basename] [--strict] [--optimize | --mode=optimize | --mode=soll] [--doc] [--decisions <files>] [--tables[=role|unit]] [--dot | --format=dot] [--import-dot] [--png] [--drill-down] [--refine | --no-refine] [--wrap] [--bend-rule | --no-bend-rule] [--label-avoidance | --no-label-avoidance] [--foreign-shape-repair | --no-foreign-shape-repair] [--sub-planes | --no-sub-planes] [--view <name|path>] [--catalog <path>] [--rules=<name|path/to/set.json>] [--rules-dir=<dir>]... [--message-language=<tag>] [-h | --help]';

// Every flag the CLI reads. A value flag (`--decisions`, `--view`, `--catalog`) is taken out of the
// command line before the check, in both spellings; it stays in the list for the suggestion.
const KNOWN_FLAGS = [
  '--strict', '--optimize', '--mode=optimize', '--mode=soll', '--doc', '--decisions', '--tables', '--tables=role',
  '--tables=unit', '--dot', '--format=dot', '--import-dot', '--png', '--drill-down', '--refine', '--no-refine', '--wrap',
  '--bend-rule', '--no-bend-rule', '--label-avoidance', '--no-label-avoidance', '--foreign-shape-repair',
  '--no-foreign-shape-repair', '--sub-planes', '--no-sub-planes', '--view', '--catalog', '--help',
];

async function main() {
  const rawArgs    = process.argv.slice(2);
  // -h / --help anywhere: the usage on stdout, nothing read or written, exit 0.
  if (wantsHelp(rawArgs)) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  // A bare `--` ends the options: every token after it is a file name (`files`).
  const { args: optionArgs, files } = splitArgs(rawArgs);
  // `--decisions <files>` and `--view <name|path>` (or `--decisions=…`, `--view=…`) are the flags
  // that take a value; pull them out first so a value is not read as the input or output path.
  const VALUE_FLAGS = {
    '--decisions': 'a value (comma-separated Decision-Core JSON or .dmn files)',
    '--view': 'a value (a view name or a path to a view file)',
    '--catalog': 'a value (a path to an actor catalogue file)',
  };
  const values = { '--decisions': null, '--view': null, '--catalog': null };
  const args = [];
  for (let i = 0; i < optionArgs.length; i++) {
    const a = optionArgs[i];
    const flag = Object.keys(VALUE_FLAGS).find(f => a === f || a.startsWith(`${f}=`));
    if (!flag) {
      args.push(a);
    } else if (a !== flag) {
      values[flag] = a.slice(flag.length + 1);
    } else {
      if (i + 1 >= optionArgs.length) {
        console.error(`✗ ${flag} requires ${VALUE_FLAGS[flag]}`);
        process.exit(1);
      }
      values[flag] = optionArgs[++i];
    }
  }
  const decisionsArg = values['--decisions'];
  const viewArg = values['--view'];
  const catalogArg = values['--catalog'];
  // An unknown flag (a typo such as --strcit) stops the run before anything is read: ignored, it
  // would drop the check the caller asked for. `--tables=<value>` judges its value itself below.
  const badFlag = unknownFlag(args, { known: KNOWN_FLAGS, prefixes: ['--tables=', ...RULE_SET_FLAGS] });
  if (badFlag) {
    console.error(`✗ ${unknownFlagMessage(badFlag, [...KNOWN_FLAGS, ...RULE_SET_FLAGS])}\n${USAGE}`);
    process.exit(UNKNOWN_FLAG_EXIT);
  }
  const flags      = args.filter(a => a.startsWith('--'));
  const positional = [...args.filter(a => !a.startsWith('--')), ...files];
  const inputArg   = positional[0];
  const outputBase = positional[1] || 'output';
  const formatDot  = flags.includes('--format=dot') || flags.includes('--dot');
  const importDot  = flags.includes('--import-dot');
  const generateDoc = flags.includes('--doc');
  const drillDown  = flags.includes('--drill-down');
  const strict     = flags.includes('--strict');
  const optimize   = flags.includes('--optimize') || flags.includes('--mode=soll') || flags.includes('--mode=optimize');
  const refine     = flags.includes('--refine');
  const noRefine   = flags.includes('--no-refine');
  const wrap       = flags.includes('--wrap');
  const png        = flags.includes('--png');
  // --tables / --tables=role|unit (no separate value: `--tables unit` would make `unit` the output base)
  const tablesFlags = flags.filter(f => f === '--tables' || f.startsWith('--tables='));
  const tablesFlag = tablesFlags[0];
  const tablesBy   = tablesFlag === undefined ? null : tablesFlag === '--tables' ? 'role' : tablesFlag.slice('--tables='.length);
  if (!inputArg) {
    console.error(USAGE);
    process.exit(1);
  }
  if (tablesFlags.length > 1) {
    console.error('✗ --tables given more than once');
    process.exit(1);
  }
  if (tablesBy !== null && importDot) {
    console.error('✗ --tables needs a diagram; --import-dot writes Logic-Core JSON only');
    process.exit(1);
  }
  if (tablesBy !== null && tablesBy !== 'role' && tablesBy !== 'unit') {
    console.error(`✗ --tables takes role or unit, not "${tablesBy}"`);
    process.exit(1);
  }
  if (refine && noRefine) {
    console.error('--refine and --no-refine are mutually exclusive.');
    process.exit(1);
  }
  // The layout switches, each forced on or off for this call; with neither flag config.json
  // (or a BPMN_CONFIG override) decides.
  const switchOpts = {};
  for (const [key, on, off] of [['bendRule', '--bend-rule', '--no-bend-rule'], ['nodeLabelsAvoidFlows', '--label-avoidance', '--no-label-avoidance'], ['foreignShapeRepair', '--foreign-shape-repair', '--no-foreign-shape-repair'], ['collapsedSubPlanes', '--sub-planes', '--no-sub-planes']]) {
    if (flags.includes(on) && flags.includes(off)) {
      console.error(`${on} and ${off} are mutually exclusive.`);
      process.exit(1);
    }
    if (flags.includes(on)) switchOpts[key] = true;
    else if (flags.includes(off)) switchOpts[key] = false;
  }

  // --png: the renderer (optional dependency, bundled font, text check) is loaded before any input
  // is read, so a machine that cannot render fails fast and writes nothing, like the gates below.
  let pngRenderer = null;
  if (png) {
    if (importDot) {
      console.error('✗ --png needs a diagram; --import-dot writes Logic-Core JSON only');
      process.exit(1);
    }
    try {
      pngRenderer = await loadPngRenderer();
    } catch (e) {
      if (!(e instanceof PngUnavailableError)) throw e;
      console.error(`✗ ${e.message}. No files written.`);
      process.exit(1);
    }
  }
  // The PNG step comes after every text output is written, so a render failure (or a wasm abort
  // no catch can stop) still leaves the model files, the documentation and the DOT export. A
  // failure is reported but does not undo them: exit 1 through process.exitCode, so the rest of
  // the output still prints.
  // `checked`: the single path ran the DI/NC gates on what it wrote; drill-down ran them in full on the
  // undivided model at most (on the single diagrams only what is fatal, and only with --strict), so its
  // message claims only that the files were written.
  const writePngs = (targets, { checked }) => {
    for (const r of writePngPreviews(targets, pngRenderer)) {
      if (r.ok) {
        // Floored, so a capped scale never prints as "2.00".
        const scale = r.scale < 2 ? ` at scale ${(Math.floor(r.scale * 100) / 100).toFixed(2)}` : '';
        console.log(`✓ PNG preview → ${r.base}.png${r.parts ? ` (+${r.parts} parts)` : ''}${scale}`);
      } else {
        console.error(`✗ PNG preview failed: ${r.message.replace(/\.$/, '')}. ${r.base}.bpmn and ${r.base}.svg were written${checked ? ' and are valid' : ''}.`);
        process.exitCode = 1;
      }
    }
  };

  // --view <name|path> (or --view=<name|path>): a value that is a view name is looked up in views/, anything else is a file.
  // Loaded before the model is read so a refused view fails fast; a rejection is the caller's
  // input, so it is a message and exit 1, never a stack trace.
  let view;
  if (viewArg !== null) {
    try {
      if (viewArg === '') throw new ViewRejectedError('--view requires a view name or a path to a view file');
      view = isViewName(viewArg) ? loadNamedView(viewArg) : loadView(viewArg);
    } catch (e) {
      if (!(e instanceof ViewRejectedError)) throw e;
      console.error(`✗ ${e.message}`);
      process.exit(1);
    }
  }

  // --rules=<name|path>, --rules-dir=<dir>: likewise resolved before the model is read.
  let ruleSet;
  try {
    ruleSet = ruleSetFromFlags(flags);
  } catch (e) {
    if (!(e instanceof RuleSetRejectedError)) throw e;
    console.error(`✗ ${e.message}`);
    process.exit(1);
  }

  // Read input
  let rawInput;
  if (inputArg === '-') {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    rawInput = Buffer.concat(chunks).toString();
  } else {
    rawInput = readFileSync(resolve(inputArg), 'utf8');
  }

  // DOT import mode: convert DOT → Logic-Core JSON and write out
  if (importDot) {
    const lc = dotToLogicCore(rawInput);
    const jsonPath = `${outputBase}.json`;
    writeFileSync(jsonPath, JSON.stringify(lc, null, 2), 'utf8');
    console.log(`✓ DOT → Logic-Core JSON → ${jsonPath}`);
    return;
  }

  const parsedInput = JSON.parse(rawInput);

  // Schema-Gate (ajv, draft-2020-12): LLM/handwritten Logic-Core is never trusted
  // raw — enforce the formal input-schema before the pipeline, same guarantee the
  // HTTP entry already has. See references/input-schema.json + scripts/bpmn/schema-gate.js.
  const schemaCheck = validateModelSchema(parsedInput, { accept: ['1', '2'] });
  if (!schemaCheck.valid) {
    const schemaFile = schemaCheck.format === '2' ? 'input-schema-v2.json' : 'input-schema.json';
    console.error(`\n✗ Schema-Gate: Logic-Core input violates references/${schemaFile}:`);
    schemaCheck.errors.forEach(e => console.error(`  · ${e.code ? `[${e.code}] ` : ''}${e.path} ${e.message}`));
    process.exit(1);
  }

  // Format 2.0 (design 9): the generate path reads it; the paths that read the model's lanes
  // (optimize, DOT, drill-down) do not yet. Refused before any work.
  const isV2 = schemaCheck.format === '2';
  if (isV2) {
    if (catalogArg === '') {
      console.error(`✗ ${coded('C11', '--catalog needs a path')}`);
      process.exit(1);
    }
    const lanesFlag = flags.find(f => ['--optimize', '--mode=soll', '--mode=optimize', '--dot', '--format=dot', '--drill-down'].includes(f));
    if (lanesFlag) {
      console.error(`✗ ${coded('F04', `${lanesFlag} is not available for format 2.0 models yet`)}`);
      process.exit(1);
    }
  } else if (catalogArg !== null) {
    console.error('✗ --catalog applies to format 2.0 models only');
    process.exit(1);
  }
  if (!isV2 && tablesBy !== null) {
    console.error('✗ --tables applies to format 2.x models only');
    process.exit(1);
  }

  // The catalogue of a 2.0 model (design 5.3): --catalog (relative to the working directory) wins
  // over the model's "catalog" field (relative to the model file, which standard input has not).
  let catalog;
  if (isV2) {
    try {
      catalog = loadCliCatalog(parsedInput, { catalogArg, inputPath: inputArg });
    } catch (e) {
      if (!(e instanceof CatalogRejectedError)) throw e;
      console.error(`✗ ${e.message}`);
      process.exit(1);
    }
  }

  // --decisions: Decision-Core JSON or .dmn files (routed by content, dmn/load-decisions.js), whose
  // tables go into the documentation of the Business Rule Tasks that call them.
  let decisions;
  if (decisionsArg !== null) {
    // Loaded on demand: it pulls in the DMN importer (dmn-moddle), which no other BPMN run needs.
    const { loadDecisionFile, decisionPaths } = await import('../dmn/load-decisions.js');
    decisions = [];
    for (const p of decisionPaths(decisionsArg)) {
      try {
        decisions.push((await loadDecisionFile(p)).dc);
      } catch (e) {
        console.error(`✗ ${e.message}`);
        process.exit(1);
      }
    }
  }

  // --refine switches every refinement pass on, --no-refine every pass off; with neither flag
  // opts.visualRefinement stays undefined and the per-pass defaults in
  // config.json -> visualRefinement decide. --wrap likewise only ever asks for wrapping; the
  // config default (layout.elkWrapping) decides otherwise.
  const refineOpts = {
    ...(refine ? { visualRefinement: true } : noRefine ? { visualRefinement: false } : {}),
    ...(wrap ? { elkWrapping: 'auto' } : {}),
    ...switchOpts,
    ...(decisions ? { decisions } : {}),
    ...(view ? { view } : {}),
    ...(catalog ? { catalog } : {}),
    ...ruleSet,
  };

  // Hints (derived elements) are information, never a warning: they do not fail --strict. One
  // printer for both branches, so drill-down reports what the single diagram reports.
  const printHints = (validation) => validation.hints?.forEach(h => console.log(`ℹ [${h.code}] ${h.message}`));
  // Information, like NC05: printed, never fatal (workflowNetStopLines).
  const printWorkflowNetStops = (validation) => workflowNetStopLines(validation).forEach((line) => console.log(line));

  // A view the model refuses (a lanes view on a 1.x model), or one that names a refused rule set, is
  // the caller's input, as above: a message and exit 1.
  const refusingView = async (run) => {
    try {
      return await run();
    } catch (e) {
      if (!(e instanceof ViewRejectedError || e instanceof RuleSetRejectedError)) throw e;
      console.error(`✗ ${e.message}`);
      process.exit(1);
    }
  };

  // The report and the gates of a result: what --strict refuses, and what stops the run without it, exits 1
  // here, before any file is written. The single diagram and --drill-down --strict both pass through it.
  const reportAndGate = (result) => {
    if (result.validation.warnings.length) {
      console.warn('\n⚠ Warnings:');
      result.validation.warnings.forEach(w => console.warn('  · ' + w));
    }
    if (result.validation.infos?.length) {
      result.validation.infos.forEach(i => console.log('ℹ ' + i));
    }
    printHints(result.validation);
    if (optimize && result.validation.advisories?.length) {
      console.log('\n💡 Optimization opportunities (Soll-Redesign — Vorschläge, kein Auto-Fix):');
      result.validation.advisories.forEach(a => console.log('  · ' + (a.pool ? `[${a.pool}] ` : '') + a.message));
    }
    if (!result.bpmnXml) {
      console.error('\n✗ Errors (pipeline blocked):');
      result.validation.errors.forEach(e => console.error('  · ' + e));
      process.exit(1);
    }
    // --strict: treat warnings as fatal and abort BEFORE writing files, so a run
    // with unresolved warnings never produces a "green" artifact. Without the flag
    // the historical behaviour (warn + exit 0) is preserved. What --strict counts, per channel, is
    // strictFindings (strict-verdict.js), the verdict the stage matrix and the tests judge with; this
    // function only prints and exits.
    const verdict = strictFindings(result);
    const strictCount = (channel) => verdict.filter(f => f.channel === channel && !f.fatal).length;
    if (strict && strictCount('rules')) {
      console.error(`\n✗ --strict: ${strictCount('rules')} warning(s) — resolve them before delivery. No files written.`);
      process.exit(1);
    }
    console.log(`✓ Logic-Core validated (structural soundness OK)`);
    printWorkflowNetStops(result.validation);

    // Geometry diagnostics. A green validation says nothing about the layout —
    // the rule engine never sees a coordinate. Printing this next to the
    // validation line is the whole point of the check: it existed but nobody
    // surfaced it, so a broken diagram still reported success and exited 0.
    const diErrors = (result.diagnostics?.issues ?? []).filter(i => i.severity === 'ERROR');
    const diWarnings = (result.diagnostics?.issues ?? []).filter(i => i.severity !== 'ERROR');
    if (diWarnings.length) {
      console.warn('\n⚠ Diagram diagnostics:');
      // #43: above the threshold DI05 prints grouped by source participant; the JSON result keeps
      // one issue per flow.
      formatDiWarnings(result.diagnostics.issues, parsedInput,
        { groupThreshold: CFG.diagnostics?.di05GroupThreshold ?? 5 })
        .forEach(line => console.warn(`  · ${line}`));
    }
    if (diErrors.length) {
      console.error('\n✗ Diagram integrity (DI) — the geometry is broken, no files written:');
      diErrors.forEach(i => console.error(`  · ${i.code} ${i.message}`));
      process.exit(1);
    }
    // A DI05 that H15 names is unavoidable: reported above, not counted here (strictFindings).
    if (strict && strictCount('di')) {
      console.error(`\n✗ --strict: ${strictCount('di')} diagram diagnostic(s). No files written.`);
      process.exit(1);
    }

    // Petri-net translation diagnostics, gated exactly like the DI block above and for the same
    // reason: an unfaithful net makes every soundness verdict a statement about a different
    // process, and a green one is worse than none. The one model class this newly blocks is
    // duplicate ids across sibling containers — see tests/fixtures/negative/. That used to leave
    // here with a serialisation warning and exit 0, and the file it wrote carried the same `id=`
    // twice, which xsd:ID forbids document-wide; no tool loads it correctly.
    //
    // One deliberate difference from the DI block: `--strict` gates on WARNING only, not on
    // "anything that is not an ERROR". DI has no INFO codes, so the distinction never arose there;
    // NC does, and NC05 is the case — its own message says multiple start events sharing one source
    // place are "standard WF-net/OMG normalisation, not a defect". A gate that refuses to write
    // files while quoting a message that says nothing is wrong is telling the user something false,
    // and multiple start events are OMG-legal (§10.5.2) and common. INFO is disclosure: printed,
    // never fatal.
    const netIssues = result.netDiagnostics?.issues ?? [];
    const netErrors = netIssues.filter(i => i.severity === 'ERROR');
    const netWarnings = netIssues.filter(i => i.severity === 'WARNING');
    const netInfos = netIssues.filter(i => i.severity !== 'ERROR' && i.severity !== 'WARNING');
    if (netWarnings.length || netInfos.length) {
      console.warn('\n⚠ Petri-net diagnostics:');
      [...netWarnings, ...netInfos].forEach(i => console.warn(`  · ${i.code} ${i.message}`));
    }
    if (netErrors.length) {
      console.error('\n✗ Net integrity (NC) — the Petri-net translation is not faithful to the model, no files written:');
      netErrors.forEach(i => console.error(`  · ${i.code} ${i.message}`));
      process.exit(1);
    }
    if (strict && strictCount('net')) {
      console.error(`\n✗ --strict: ${strictCount('net')} Petri-net diagnostic(s). No files written.`);
      process.exit(1);
    }

    // Serialisation diagnostics, from re-parsing our own XML through bpmn-moddle.
    // Kept apart from the rule-engine warnings above on purpose: those are about
    // the process, these are about whether the file we just wrote is actually
    // valid BPMN. This channel already existed and already fired — nothing read
    // it, so invalid output ("unknown attribute <name>" on every text annotation)
    // shipped for months while the CLI reported success and exited 0.
    const xmlWarnings = result.validation.xmlWarnings ?? [];
    if (xmlWarnings.length) {
      console.warn('\n⚠ BPMN serialisation (round-trip through bpmn-moddle):');
      xmlWarnings.forEach(w => console.warn('  · ' + w));
    }
    // One class within that channel is unconditionally fatal, not merely `--strict` fatal.
    // `xsd:ID` is document-wide unique by definition, so a duplicate id does not degrade the file,
    // it makes it unloadable — no tool can resolve a reference to the id, and which of the two
    // elements a reader binds is arbitrary. Writing such a file and exiting 0 is the CLI claiming
    // a success it did not have, which is the same defect NC and DI are gated on.
    //
    // NC06 covers only half of the class and deliberately so: it catches duplicate NODE ids,
    // because there the Petri net is genuinely wrong too (transitions are keyed `t_<node.id>`, so
    // one node overwrites the other). Two edges sharing an id translate FAITHFULLY — `placeOfEdge`
    // is keyed by edge object identity — so NC06 does not fire and must not, its message would be
    // false about them. A Petri-net guard has no business judging XML serialisation. This gate is
    // that other half, placed in the layer that actually owns it.
    //
    // The predicate matches prose emitted by a dependency, which is a real fragility and is called
    // out rather than hidden: the string is moddle-xml's, thrown at `addElement` as
    // `error('duplicate ID <' + id + '>')` (moddle-xml 12.0.0, dist/index.esm.js) and surfaced by
    // bpmn-moddle as an import warning. It reaches us either verbatim or nested inside an
    // `unparsable content <…> detected … nested error: duplicate ID <x>` wrapper, so the match has
    // to be on a substring rather than on a prefix. A moddle-xml release that rewords it would
    // make this gate silently stop firing; the guard against that is the test below, which drives
    // a genuinely duplicated id through the real dependency rather than asserting on a fixed
    // string. Not in config.json on purpose — this is a fact about an installed dependency, not a
    // tunable of ours. The pattern (DUPLICATE_ID_WARNING) lives in strict-verdict.js, which marks these
    // warnings fatal in the verdict; this comment explains it.
    const duplicateIdWarnings = xmlWarnings.filter(w => DUPLICATE_ID_WARNING.test(w));
    if (duplicateIdWarnings.length) {
      console.error('\n✗ Duplicate id in the emitted XML — xsd:ID is document-wide unique, so the file would not load. No files written:');
      duplicateIdWarnings.forEach(w => console.error('  · ' + w));
      process.exit(1);
    }

    // The duplicate ids left above; every warning still here is one --strict counts.
    if (strict && strictCount('xml')) {
      console.error(`\n✗ --strict: ${strictCount('xml')} serialisation warning(s). No files written.`);
      process.exit(1);
    }
  };

  // Drill-down mode: generate parent + per-subprocess diagrams
  if (drillDown) {
    // The verdict of --strict is that of the undivided model, by the same run and the same gates as
    // without --drill-down. First, since cutting out writes lanes into the parsed model.
    const undivided = strict ? await refusingView(() => runPipeline(parsedInput, { mode: 'document', ...refineOpts })) : null;
    const diagramSet = await refusingView(() => buildDiagramSet(parsedInput, refineOpts, true));
    const { parent } = diagramSet;

    // What the diagrams of the set show on their own: notes, with and without --strict. The parent repeats
    // what the undivided model shows; what the report below says of that is left to it.
    const told = new Set(undivided ? [...undivided.validation.warnings, ...strictFindings(undivided).map(f => f.message)] : []);
    const printList = (heading, messages) => {
      if (messages.length) console.warn(`\n${heading}\n${messages.map(m => `  · ${m}`).join('\n')}`);
    };
    const notesOn = (result) => (result.bpmnXml ? strictFindings(result) : result.validation.warnings.map(message => ({ message })))
      .map(f => ({ ...f, text: `${f.fatal ? 'error: ' : ''}${f.channel === 'di' || f.channel === 'net' ? `${f.code} ` : ''}${f.message}` }));
    // The diagrams that are blocked, or that the gates refuse to write without --strict (`fatal`).
    const unusable = [];
    const judgeDiagram = (name, result, notes, how = '') => {
      printList(`Notes on ${name}${how}:`, notes.map(f => f.text));
      if (!result.bpmnXml || notes.some(f => f.fatal)) unusable.push(name);
    };
    judgeDiagram('the parent diagram', parent, notesOn(parent).filter(f => !told.has(f.message)));
    const printedElsewhere = repeatedFindings(parsedInput, diagramSet, undivided);
    for (const [subId, subResult] of Object.entries(diagramSet.subProcesses)) {
      const notes = notesOn(subResult).filter(f => (f.channel ?? 'rules') !== 'rules' || !printedElsewhere(subId, f.message));
      judgeDiagram(`the diagram of subprocess ${subId}`, subResult, notes, ', read as a process of its own');
      if (!subResult.bpmnXml) {
        // The reason is given for every diagram that is missing; one the report below lists is only counted.
        const own = subResult.validation.errors.filter(e => printedElsewhere(subId, e) !== 'undivided');
        const below = subResult.validation.errors.length - own.length;
        printList(`No diagram of subprocess ${subId} (pipeline blocked):`, below ? [...own, `${below} error(s) listed below for the undivided model`] : own);
      }
    }
    if (undivided) reportAndGate(undivided);
    const hinted = new Set(undivided?.validation.hints?.map(h => h.message)); // printed by the report above
    const parentHints = { hints: (parent.validation.hints ?? []).filter(h => !hinted.has(h.message)) };
    if (!parent.bpmnXml) {
      printList('✗ Errors (pipeline blocked), no parent diagram:', parent.validation.errors);
      printHints(parentHints);
      process.exit(1);
    }
    // --strict writes no set with a diagram missing or unusable; without it the others are written.
    if (strict && unusable.length) {
      console.error(`\n✗ --strict: ${unusable.length} diagram(s) cannot be produced: ${unusable.join(', ')}. No files written.`);
      process.exit(1);
    }
    writeFileSync(`${outputBase}.bpmn`, diagramSet.parent.bpmnXml, 'utf8');
    writeFileSync(`${outputBase}.svg`, diagramSet.parent.svg, 'utf8');
    const pngTargets = [{ svg: diagramSet.parent.svg, base: outputBase }];
    printHints(parentHints);
    printWorkflowNetStops(diagramSet.parent.validation);
    console.log(`✓ Parent diagram → ${outputBase}.bpmn, ${outputBase}.svg`);

    for (const [subId, subResult] of Object.entries(diagramSet.subProcesses)) {
      if (subResult.bpmnXml) {
        writeFileSync(`${outputBase}_${subId}.bpmn`, subResult.bpmnXml, 'utf8');
        writeFileSync(`${outputBase}_${subId}.svg`, subResult.svg, 'utf8');
        pngTargets.push({ svg: subResult.svg, base: `${outputBase}_${subId}` });
        printHints(subResult.validation);
        console.log(`✓ SubProcess ${subId} → ${outputBase}_${subId}.svg`);
      }
    }

    const nav = diagramSet.navigation;
    if (nav.subProcesses.length) {
      const indexHtml = [
        '<!DOCTYPE html><html><head><meta charset="utf-8"><title>BPMN Drill-Down</title></head><body>',
        '<h1>Process Overview</h1>',
        `<p><a href="${outputBase}.svg">Parent Diagram</a></p>`,
        '<h2>SubProcesses</h2><ul>',
        ...nav.subProcesses.map(s =>
          `<li><a href="${outputBase}_${s.id}.svg">${s.name}</a> (${s.nodeCount} nodes) — ${s.breadcrumb.join(' → ')}</li>`
        ),
        '</ul></body></html>',
      ].join('\n');
      writeFileSync(`${outputBase}_index.html`, indexHtml, 'utf8');
      console.log(`✓ Navigation → ${outputBase}_index.html`);
    }
    if (png) writePngs(pngTargets, { checked: false });
    console.log(`\n📊 Drill-Down: 1 parent + ${Object.keys(diagramSet.subProcesses).length} subprocess diagram(s)`);
    return;
  }

  const result = await refusingView(() => runPipeline(parsedInput, { mode: optimize ? 'optimize' : 'document', ...refineOpts }));
  reportAndGate(result);

  const xmlPath = `${outputBase}.bpmn`;
  writeFileSync(xmlPath, result.bpmnXml, 'utf8');
  console.log(`✓ BPMN 2.0 XML → ${xmlPath}`);

  const svgPath = `${outputBase}.svg`;
  writeFileSync(svgPath, result.svg, 'utf8');
  console.log(`✓ SVG preview → ${svgPath}`);

  // Documentation export (optional)
  if (generateDoc) {
    const docPath = `${outputBase}.md`;
    // The documentation the pipeline wrote, decision sections included (cross/decision-doc.js is
    // pure, so this is the same text runPipeline put into the XML and the SVG tooltips).
    const docInput = decisions ? applyDecisionDocumentation(parsedInput, decisions) : parsedInput;
    let controls = null;
    if (isV2) {
      const { lc, resolved } = resolveFields(parsedInput, { catalog });
      controls = wholeModelContext(lc, controlContextOf(parsedInput, resolved));
    }
    writeFileSync(docPath, generateProcessDoc(docInput, controls), 'utf8');
    console.log(`✓ Process doc → ${docPath}`);
  }

  // Responsibility matrix and data access table (optional, format 2.x only)
  if (tablesBy !== null) {
    const tablesPath = `${outputBase}.tables.md`;
    const { tables } = buildTables(parsedInput, { catalog, by: tablesBy });
    writeFileSync(tablesPath, formatTablesMarkdown(tables), 'utf8');
    console.log(`✓ Tables → ${tablesPath}`);
  }

  // DOT export (optional)
  if (formatDot) {
    const dotPath = `${outputBase}.dot`;
    writeFileSync(dotPath, logicCoreToDot(parsedInput), 'utf8');
    console.log(`✓ DOT graph → ${dotPath}`);
  }

  if (png) writePngs([{ svg: result.svg, base: outputBase }], { checked: true });

  // Summary
  const lc = parsedInput;
  const allProcesses = lc.pools ? lc.pools : [lc];
  const totalNodes = allProcesses.reduce((s, p) => s + (p.nodes || []).length, 0);
  const totalEdges = allProcesses.reduce((s, p) => s + (p.edges || []).length, 0);
  // A 2.0 model has no lanes of its own; the formed ones are in the coordinate map.
  const totalLanes = isV2 ? Object.keys(result.coordMap.laneCoords || {}).length : allProcesses.reduce((s, p) => s + (p.lanes || []).length, 0);
  const totalMsgFlows = (lc.messageFlows || []).length;
  const totalCollapsed = (lc.collapsedPools || []).length;
  const totalAssociations = (lc.associations || []).length;
  console.log(`\n📊 Summary:`);
  console.log(`  Processes:     ${allProcesses.length}`);
  if (totalCollapsed) console.log(`  Black-Box:     ${totalCollapsed}`);
  console.log(`  Nodes:         ${totalNodes}`);
  console.log(`  Edges:         ${totalEdges}`);
  console.log(`  Lanes:         ${totalLanes}`);
  if (totalMsgFlows)    console.log(`  MsgFlows:      ${totalMsgFlows}`);
  if (totalAssociations) console.log(`  Associations:  ${totalAssociations}`);
  console.log(`  Files:         ${xmlPath}, ${svgPath}`);
}

// Only run CLI when executed directly (not imported)
const isDirectRun = isMainModule(import.meta.url, process.argv[1]);
if (isDirectRun) {
  main().catch(err => { console.error('Pipeline error:', err); process.exit(1); });
}
