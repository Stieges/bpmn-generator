# CLAUDE.md — BPMN Generator

## Project Context

Enterprise BPMN 2.0 Generator: JSON Logic-Core → Validation → ElkJS Layout → BPMN 2.0 XML + SVG.
OMG BPMN 2.0.2 compliant (ISO/IEC 19510:2013). Compatible with bpmn.io / Camunda Modeler.

Used as a Claude Code Skill (SKILL.md) — the LLM extracts Logic-Core JSON from natural language, the pipeline handles layout and serialization. The LLM NEVER touches coordinates.

## Glossary

- **Logic-Core**: the JSON intermediate format between LLM and pipeline. Schema in `references/input-schema.json`, prose in `references/logic-core-schema.md`. Example: `tests/fixtures/simple-approval.json`.
- **BPMN 2.0.2**: OMG standard (ISO/IEC 19510:2013) for business process notation. We emit XML compatible with bpmn.io and Camunda Modeler.
- **BPMNDI**: BPMN Diagram Interchange — the `<bpmndi:*>` namespace that carries graphical layout (coordinates, waypoints) alongside the semantic XML.
- **Pool / Lane**: a Pool is a participant in a collaboration (its own process boundary); Lanes partition a Pool into roles/actors. Pools communicate via Message Flows.
- **WF-Net**: Workflow-Net — a restricted Petri-Net with one source and one sink. Used for soundness analysis (WF01–WF03 rules).
- **Soundness**: a process is sound if every case can reach the end state, no dead activities, no proper deadlocks. Petri-Net property.
- **Sugiyama**: layered graph drawing algorithm (Sugiyama et al., 1981). ElkJS implements a variant; we use it via the `org.eclipse.elk.layered` algorithm.
- **ElkJS Layered**: JavaScript port of the Eclipse Layout Kernel's layered algorithm. Our auto-layout engine — see `scripts/bpmn/layout.js`.
- **Bruce Silver Method & Style**: industry-recognized style conventions for BPMN diagrams. Most M-layer rules derive from this work — M11 is our own (the decisionRef bridge), not Silver.
- **MCP**: Model Context Protocol — the protocol Claude Code uses to talk to external tools. We expose the generator via `scripts/mcp-bpmn-server.js`.
- **MaD**: Model-and-Data sanity check used by the robustness subsystem to validate synthetic fixtures.
- **Golden file**: an `.expected.bpmn` (or `.expected.svg`) committed alongside a fixture; tests fail if output diverges.

## Architecture

7 top-level scripts (standalone tooling) + 55 bpmn-pipeline + 20 dmn (growing) + 22 shared + 2 cross-notation + 7 agent +
11 robustness + 6 scenarios (growing) modules under `scripts/`. Verify current inventory with
`find scripts -name '*.js' -not -path '*/node_modules/*' -not -name '*.test.js' | wc -l`.

```
scripts/bpmn/ — Core Pipeline (run on every generate call)
  pipeline.js (Orchestrator, public API runPipeline; its imports outside bpmn/ are
  │                            ../cross/decision-doc.js, for the opt-in `decisions` option — text, no rule,
  │                            fenced in shared/rule-registers.test.js and shared/rule-catalog.test.js — and
  │                            ../shared/catalog.js (`loadCliCatalog`, for `--catalog`) and ../shared/rule-sets.js (`rules`,
  │                            `--rules=`); its import within bpmn/
  │                            for format 2.0 is model-v2.js: resolveFields before the rules, formLanes after them)
    ├── layout-stage.js      ← layout.js, coordinates.js, edge-simplify.js, bend-rule.js, visual-refinement.js,
    │                          di-check.js (sequenceFlowDefects), ../shared/utils.js (layoutStage: every layout
    │                          pass of one diagram, from ELK to the finished coordMap; called by pipeline.js)
    ├── sub-planes.js        ← layout-stage.js, topology.js, derivations.js (mintId), di-check.js (layoutSubPlanes:
    │                          the content of every collapsed container laid out as a diagram of its own; the main
    │                          diagram stays as it is; subPlaneDiagnostics: DI01–DI12 per plane)
    ├── validate.js          ← rules.js, ../shared/rule-sets.js (fingerprint and hints of a set)
    ├── rules.js             ← ../shared/rule-sets.js (parameters in effect, `profileOrRuleSet`), ../shared/data-rules.js (the rules a rule set brings), ../shared/safe-text.js, pool-prefix.js, types.js, workflow-net.js, optimize.js, controls.js, icons.js (markerOf), naming/index.js (M01/M02 follow the model's `language`)
    ├── scenario-rules.js    ← workflow-net.js, ../shared/rule-catalog.js (SC01, SC06 — the BPMN rules of the scenario pipeline; called only by scenarios/pipeline.js)
    ├── optimize.js          ← types.js, topology.js, ../shared/rule-register.js, ../shared/rule-sets.js (limits) (opt-in Optimization Advisory layer O01–O04, invoked by rules.js)
    ├── controls.js          ← types.js, topology.js, automatic-steps.js, ../shared/safe-text.js, ../shared/langpacks.js, ../shared/rule-register.js, ../shared/rule-profile.js, ../shared/rule-sets.js (hintCollector)
    │                          (the layer `controls` of the shipped rule set references/rulesets/controls/: CONTROLS_CHECKS
    │                          for rules.js, checkK01 with hints H32 to H34; approvalWordsFor: the word list behind H34; controlContextOf: what K01 needs of a 2.x model,
    │                          called by pipeline.js and validate.js; wholeModelContext: the drill-down judges every cut-out
    │                          by the whole model; CONTROL_LIMITS bounds the work, so 20 000 steps stay out of quadratic time)
    ├── controls-doc.js      ← controls.js (controlledApprovals), tables.js (cell: the Markdown cell escape), ../shared/safe-text.js (controlOverviewLines: the control overview at the end of generateProcessDoc)
    ├── automatic-steps.js   (no deps — AUTOMATIC_ACTIVITY_TYPES, isAutomaticStep: re-exported by model-v2.js, read by
    │                          controls.js, which rules.js imports and model-v2.js imports rules.js)
    ├── workflow-net.js      ← types.js
    ├── topology.js          ← types.js
    ├── derivations.js       ← types.js, topology.js (applyDerivations: elements a view adds on a JSON copy —
    │                          joinGateways and mixedGateways, in every process and subprocess; removeDerivedElements:
    │                          their inverse, run by both importers)
    ├── layout.js            ← types.js, ../shared/utils.js, ../shared/safe-text.js, constants.js, topology.js,
    │                          coordinates.js (artifactSize, artifactPartners, dataRefSlot), elkjs
    ├── coordinates.js       ← types.js, ../shared/utils.js, constants.js, topology.js
    ├── di-check.js          ← types.js (isArtifact only — post-layout DI integrity pass, see below)
    ├── pool-prefix.js       ← types.js (isContainerNode) (where a finding lies: poolPrefix; subProcessLevels, subProcessPrefix and
    │                          subProcessPath for the nesting, bounded in length; firstLevelPrefix: S11 as it always read)
    ├── drill-down-notes.js  ← pool-prefix.js (repeatedFindings: which rule findings of a --drill-down set are printed elsewhere
    │                          in the same run; decides what the CLI prints, never a verdict)
    ├── strict-verdict.js    ← ../shared/message-codes.js (strictFindings: the CLI's --strict verdict as a pure function of a runPipeline result)
    ├── visual-refinement.js ← ../shared/utils.js, coordinates.js (refinement passes: lane compaction, label repair)
    ├── edge-simplify.js     ← types.js, orthogonal-router.js, ../shared/utils.js (post-process ELK waypoints, reduce zigzag;
    │                          repairCrossings falls back to the router when its own fixed-shape
    │                          candidate search finds nothing admissible; reclipStuckEnds and
    │                          repairRemainingFlowDefects route through it between two end stubs)
    ├── orthogonal-router.js ← ../shared/utils.js (obstacle-aware Dijkstra pathfinder, called from
    │                          edge-simplify.js, by repairCrossings, reclipStuckEnds and
    │                          repairRemainingFlowDefects, and from bend-rule.js as its fallback; duplicates its own segment/box clearance
    │                          test to avoid a circular import)
    ├── bend-rule.js         ← orthogonal-router.js, types.js, ../shared/utils.js (layout.bendRule, on by default:
    │                          fewest bends, then enter activities/events from the left (with
    │                          bendRuleLimits.sideBendBudget the other way round for forward flows); runs after
    │                          lane compaction, before edge-label repair and routeMessageFlows)
    ├── bpmn-xml.js          ← types.js, ../shared/utils.js, constants.js, topology.js, icons.js, naming/index.js, control-xml.js
    ├── control-xml.js       (no deps — controlAttributes, controlFromAttributes: `control` as the element bg:control, one place
    │                          for the writer and both importers; securedDataToSteps: an import turns a data item that a
    │                          control secures into the steps that write it, since a 1.x model has no catalogue)
    ├── svg.js               ← types.js, ../shared/utils.js, constants.js, icons.js, coordinates.js
    ├── icons.js             ← constants.js, pathmap.js, naming/index.js (event/task icons, task markers, gateway
    │                          symbols, data shapes — element-relative, as bpmn-js 18.6.2 draws them; markerOf for the
    │                          rules, resolvedMarkerOf for the writers: the marker of an event. A cycle with
    │                          naming/index.js — each side uses the other inside functions only)
    ├── message-catcher-hint.js ← icons.js (resolvedMarkerOf; hint H17: a message catcher without an incoming message flow; runPipeline appends it after H16)
    ├── label-check.js       ← coordinates.js (edgeLabelBox), types.js, ../shared/utils.js (rn), ../shared/geometry.js (segmentEntersBox, LABEL_CROSS_DEPTH_PX) (hint H18: a label crossed by a flow, an edge label nearer to a foreign shape, two labels crowded; read from the written DI geometry; runPipeline appends it after H17)
    ├── lossy-feature-hint.js ← ../shared/ontology.js (VOCABULARY: the markers of status lossy), icons.js (resolvedMarkerOf), types.js (OMG_NODE_FIELD_SCOPE, isEvent) (hint H25: an element with a feature the XML does not carry; runPipeline appends it after H18)
    ├── ad-hoc-hint.js       ← types.js (isActivity, isAdHocSubProcess) (hint H35: a start or end event in an ad hoc subprocess, or no activity; runPipeline appends it after H25, buildDiagramSet judges the parent diagram by the model as written)
    ├── label-breaks.js      ← types.js, constants.js, coordinates.js (edgeLabelTextStyle, textAnnotationTextStyle, flattenProcessNodes/Edges), topology.js (assignEdgeIds), ../shared/hyphenate.js, ../shared/text-layout.js (lineWidth) (applyLabelBreaks: U+00AD at the hyphenation points of words that cannot fit their box, on the pipeline's internal copy; withOriginalText restores the names; both called by runPipeline, applyLabelBreaks right before layout, withOriginalText for the XML writer and H17 after it)
    ├── pathmap.js           (no deps — bpmn-js 18.6.2 PathMap glyph templates + getScaledPath)
    ├── dot.js               ← types.js, topology.js
    ├── model-v2.js          ← schema-gate.js, types.js, topology.js, rules.js, ../shared/catalog.js, ../shared/safe-text.js, ../shared/utils.js (resolveFields: format-2.x check and translation, rules C01–C07 and C10–C17 on the effective catalogue, which the model's own actors, systems and data may replace (H09) or extend, hint H21, and the derivation of data references from `dataAccess`; formLanes: lanes by the inheritance rule, C10, hints H02–H08 and H20; responsibilityNotes: C09, the count rules `max`/`requires` of the scheme as information, activities only; called by runPipeline for format 2.0 models only, responsibilityNotes also by validate.js and tables.js)
    ├── view-reduce.js       ← model-v2.js, types.js (reduceView: hides the steps a view's `hide` names in the intermediate form after formLanes, bridges their flows, moves their message flows to the pool (`moved`: the drawn steps each moved end lay between, which routeMessageFlows reads from `lc._reduction` to dock the flow there), prunes empty lanes, hints H22–H24; checkReduction: the reduced flow keeps reachability among drawn nodes; pure; `runPipeline` calls it for a format 2.x model when the view has `hide`)
    ├── tables.js            ← model-v2.js, schema-gate.js, topology.js, types.js, ../shared/utils.js, ../shared/safe-text.js, ../dmn/table-text.js (buildTables: the responsibility matrix and the data access table of a 2.x model, read-only, per call and independent of the view; formatTablesMarkdown; tablesResponse for MCP and HTTP; not on the generate path)
    ├── schema-gate.js       ← ../shared/resource-paths.js, ../shared/safe-text.js, visual-refinement.js (ajv draft-2020-12 strict gate;
    │                          visual-refinement.js supplies VISUAL_REFINEMENT_OPTION_SCHEMA, which pulls coordinates.js into the gate)
    ├── types.js             ← ../shared/ontology.js (every type set, marker map and field-table `allowed` derives from the ontology)
    ├── ontology-audit.js    (no deps — `findVocabularyLists`, `checkCompleteness`: the fence that finds private copies of the vocabulary)
    ├── constants.js         ← ../shared/utils.js (15 BPMN-only constants: SHAPE, SW, CLR, SYM, FIRST_BASELINE,
    │                          lane/label/gap/padding sizes — derived from CFG, never touched by dmn/)
    ├── naming/index.js      ← naming/lexicon.js, naming/verb-first.js, naming/verb-last.js, naming/tokens.js, naming/markers.js, types.js, icons.js (LANGUAGE_TAG, languageTag,
    │                          modelLanguage: the model's `language`, read by bpmn-xml.js (bg:language), import.js and
    │                          pipeline.js (drill-down); namingFor, checkNamingOverlay: one strategy per registered language;
    │                          namingMessage: the finding text of a broken convention, used by rules.js;
    │                          resolveEventMarkers, namingHints: the marker of every event under a language and
    │                          the hints H10–H14, called by runPipeline)
    ├── naming/tokens.js     (no deps — foldWord, labelTokens, labelTokenWords, tokensAfterFirstWord, isPlaceholderShape: the words and tokens of a label)
    ├── naming/lexicon.js    ← naming/tokens.js, ../shared/langpacks.js, ../shared/resource-paths.js, ../shared/rule-profile.js, ajv (readLexiconFile, loadLexicon, loadWordLists, NamingDataError:
    │                          a naming data file against references/naming-schema.json, plus the BPMN_NAMING overlay; validator compiled on first call)
    ├── naming/markers.js    ← naming/tokens.js, types.js (INFERABLE_MARKERS, MARKER_ALLOWED_ON, MARKER_NONE, MARKER_NONE_ALLOWED_ON, allowsMarkerNone, inferMarker: the event marker a label implies)
    ├── naming/verb-first.js ← naming/tokens.js, naming/markers.js, naming/verb-last.js (verbFirst(lexicon): the English naming judges, and German task names in this order when a rule set asks for it; M01/M02/M05/M06 through namingFor)
    ├── naming/verb-last.js  ← naming/tokens.js, naming/markers.js (verbLast(lexicon): the German naming judges; M01/M02/M05/M06 through namingFor)
    ├── import.js             BPMN XML → Logic-Core (DOM parser)
    └── moddle-import.js      BPMN XML → Logic-Core (bpmn-moddle path)

scripts/bpmn/ — Petri-net integrity guard (run on every generate call)
  net-check.js               (no deps — post-translation sanity pass on the net bpmnToPN
                               produces: does every node get a transition, every place get
                               produced and consumed, every id stay unique — never the model
                               itself, that stays checkSoundness/WF01–WF03's job — which is why
                               NC02/NC02b fire only when the Logic-Core has the flow and the net
                               lacks the arc, a boundary event's host counting as an input source
                               so the narrowing cannot blind them. NC01–NC06,
                               see below. Called per process from pipeline.js as
                               result.netDiagnostics, BEFORE logicCoreToElk — preprocessLogicCore
                               rebuilds proc.nodes from an id-keyed map in place, so a check
                               placed after layout gets a Logic-Core two nodes sharing an id have
                               already collapsed in. Fenced directory-wide over every Logic-Core
                               fixture at the TOP LEVEL of tests/fixtures/ by net-check.test.js,
                               so a new fixture is covered the day it lands; tests/fixtures/
                               negative/ is the home for fixtures that exist to be dirty)

scripts/bpmn/ — Redesign toolbox (opt-in; CLI-driven, not invoked by runPipeline)
  redesign-cli.js            ← redesign.js (CLI entry; preview is the default, --apply writes)
  redesign.js                ← redesign-core.js (5 deterministic transforms, each preview*/apply*)
  redesign-core.js           ← rules.js, topology.js (soundness gate, deterministic IDs, protection lists;
                                may NOT import agents/llm-provider.js, directly or transitively)

scripts/bpmn/ — Translator (opt-in; not invoked by runPipeline)
  migrate.js                 ← schema-gate.js, topology.js, types.js, model-v2.js, ../shared/catalog.js,
                               ../shared/message-codes.js, ../shared/safe-text.js (migrateModel: a 1.x model → format 2.0 model,
                               catalogue supplement and report; lanes become kind-less actors (the actor of a given catalogue with
                               the same name when there is one, MG07; data nodes become catalogue data and `dataAccess`, MG09/MG10), H07 and MG01–MG10; the report compares each node's lane
                               under rollen with its original lane; CLI entry: writes <base>.json, <base>.catalog.json and
                               <base>.migrate-report.json, see references/cli.md)

scripts/shared/ — format-independent core (used by both bpmn/ and dmn/)
  utils.js                   (reads ../config.json)
  rule-profile.js            (profile machinery: assertRuleProfile schema gate, loadRuleProfile, loadNamedRuleProfile,
                               isRuleEnabled, getEffectiveSeverity, auditProfile)
  rule-register.js           ← resource-paths.js, ontology.js, ajv (reads + validates references/rulesets/ at import; `REGISTER`,
                               `REGISTER_VOCABULARY`, `registerRule`, `paramDefaults`)
  rule-catalog.js            ← ontology.js, rule-register.js (buildRuleCatalog: checks in code ⋈ register metadata, checked at import)
  ruleset-input.js           ← rule-profile.js (limits, `RuleSetRejectedError`, bounded reading and the schema refusal, for the three below)
  langpacks.js               ← ruleset-input.js, rule-profile.js, rule-register.js, resource-paths.js, ajv (language packs: `readLangpack`, `overlayLists`,
                               `shippedPacks`, `shippedLists`, `NAMING_LANGUAGES`)
  data-rules.js              ← ontology.js, langpacks.js, ruleset-input.js, rule-profile.js, safe-text.js (the rules a set brings without code:
                               `compileDataRule`, `renderMessage`, `checkDataRuleEntry`, `selfTestDataRule`)
  rule-sets.js               ← ruleset-input.js, langpacks.js, data-rules.js, rule-register.js, rule-profile.js, catalog.js (canonicalJson),
                               resource-paths.js, safe-text.js, utils.js, ajv
                               (rule sets: `findSet`, `loadSetChain`, `mergeChain`, `assertSetNotWeakened`, `resolveRuleSet`,
                               `RuleSetRejectedError`; the entry points: `profileOrRuleSet`, `ruleSetOptions`,
                               `ruleSetFromFlags`, `fingerprintPart`, `warnHints`; parameters in effect: `paramsFor`, `optimizationParams`, `dmnRuleConfig`)
  view.js                    ← rule-profile.js, rule-sets.js (`findSet`), resource-paths.js, ajv (view schema gate `assertView`, `loadView`,
                               `loadNamedView`: a view is a small named file outside the model that selects rule
                               profile or rule set, layout switches and derivations; `ViewRejectedError`)
  catalog.js                 ← rule-profile.js, resource-paths.js, ajv (actor catalogue gate `catalogErrors`, `loadCatalog`,
                               `resolveScheme` (ships references/schemes/demi-scheme.json and raci-scheme.json), `catalogFingerprint`;
                               `loadCliCatalog`, `CatalogRejectedError`; used by bpmn/pipeline.js and orchestrator.js for `--catalog` and by model-v2.js)
  resource-paths.js          (no deps — where references/ lives in each layout, and the repository's rules/ and
                               views/ for named profiles and views: rulesDirPath, viewsDirPath, null outside a checkout)
  ontology.js                ← resource-paths.js, ajv (loads + validates references/ontology.jsonld at import; `VOCABULARY`)
  outbound-url.js            (no deps beyond node: — the one validator + pinned, redirect-free transport
                               for every outbound request to a client-supplied URL: callbacks, LLM base URLs)
  id-map.js                  (no deps — idMap: every object used as a map keyed by input (ids, names, language tags) is made
                               with it, without a prototype, so `constructor` and `__proto__` are ids like any other; fenced by
                               prototype-ids.test.js)
  moddle-read.js             ← id-map.js (readWithModdle: `fromXML` of both moddle packages with the reader's id table as an idMap)
  safe-text.js               (no deps — quoteForMessage / boundText: client text bounded and escaped on
                               its way into a message, a log line or a response)
  text-layout.js             (no deps — layoutText/lineWidth: Arial advance widths + diagram-js Text.js
                               line breaking, the one text measurement of both notations, a soft hyphen measuring
                               zero width; with `wordBreaks` (BPMN only) words break whole before a cut inside;
                               bpmn/coordinates.js edgeLabelLayout wraps it, the DMN renderers call it; its `cuts` are the words
                               cut inside — svg.js `onCut` hands them to runPipeline's hint H16)
  hyphenate.js               (no deps — hyphenationPoints(word, 'de'|'en'): the indices where a word may break, from a
                               small rule set plus a list of vowel-initial compound stems, not a dictionary; a soft
                               hyphen set by an author wins)
  geometry.js                (straight-segment clip maths: clipStraight, clipToRect — shared by
                               bpmn/coordinates.js and dmn/coordinates.js; the orthogonal clip
                               helpers stay in bpmn/; the label box predicates segmentEntersBox
                               and LABEL_CROSS_DEPTH_PX, shared by bpmn/label-check.js (H18, which
                               re-exports them) and bpmn/coordinates.js (placeNodeLabelsAvoidingFlows),
                               and boxOverlap, used by the latter only)
  entry-point.js             (no deps beyond node: — isMainModule, the CLI guard every entry script uses;
                               symlink- and Windows-safe, unlike comparing import.meta.url to argv[1])
  cli-flags.js               (no deps — splitArgs, wantsHelp, unknownFlag, nearestFlag, unknownFlagMessage: the flag
                               check of bpmn/pipeline.js, dmn/pipeline.js, dmn/import.js and scenarios/pipeline.js;
                               `-h`/`--help` prints the usage (exit 0), an unknown `--` flag is exit 2 naming the
                               nearest known one, a bare `--` ends the options)
  message-codes.js           (no deps — MESSAGE_CODES, the one registry of message codes of a format 2.x run; `coded`,
                               `codeOf`, `withCode`; fenced by message-codes.test.js against unregistered codes in the
                               sources and against codes missing from references/api-reference.md)
  png.js                     (no deps beyond node: at load; @resvg/resvg-wasm imported lazily with --png — the PNG preview: scale,
                               parts, crop, encoder, `loadPngRenderer`, `writePngPreviews`)
  (scripts/fonts/ — Arimo-Regular.ttf + OFL.txt, the PNG preview's font, read by png.js)
  version.js                 (no deps beyond node: — PACKAGE_VERSION, read once from ../package.json;
                               'unknown' if unreadable)

Standalone tooling (top-level scripts/)
  http-server.js             HTTP API (/api/v1/generate, /orchestrate, /chat); reads format 2.0 with an embedded `catalog` object
  mcp-bpmn-server.js         MCP server entry point
  evaluate-slm.js            Pipeline evaluation runner
  prepare-training-data.js   Training-data prep script
  audit.js                   Append-only JSONL audit log
  delivery.js                Webhook delivery + dead-letter
  orchestrator.js            Multi-agent orchestration

DMN subsystem (scripts/dmn/) — opt-in; runPipeline reaches only the table text (table.js,
table-text.js, constants.js, schema-gate.js via ../cross/decision-doc.js), never a rule module
  pipeline.js (Orchestrator + CLI, public API runDmnPipeline → { xml, svg, markdown?, tablesSvg?,
               tablesHtml?, diagrams, diagnostics, validation }; the three views with `doc: true`;
               ← ../shared/rule-sets.js for `rules` and `--rules=`)
    ├── schema-gate.js       ← ../shared/resource-paths.js (ajv gate for Decision-Core)
    ├── rules.js             ← ../shared/rule-profile.js, ../shared/rule-sets.js (limits of B02/B06), ../shared/utils.js, ../shared/rule-catalog.js (D01–D11 + B01–B06,
    │                          3 layers, 2 modes; own runner `runDmnRules`)
    ├── scenario-rules.js    ← ../shared/rule-catalog.js (SC04, SC05, tableAnalysisKey — the DMN rules of the scenario pipeline)
    ├── requirement-order.js (no deps — `requirementKey` and `orderedRequirements`, the one place a
    │                          requirement's identity and emitted order are derived; shared by layout,
    │                          coordinates, dmn-xml and import so geometry and bytes depend on the
    │                          model, not on the `requirements` array order)
    ├── layout.js            ← constants.js, requirement-order.js, ../shared/utils.js, elkjs (decisionCoreToElk, runDmnElkLayout)
    ├── coordinates.js       ← constants.js, requirement-order.js, ../shared/geometry.js (buildDmnDiagrams, per-diagram coordMap)
    ├── di-check.js          (checkDmnDiagramIntegrity — DD01–DD03, mirrors bpmn/di-check.js)
    ├── dmn-xml.js           ← ../shared/utils.js, requirement-order.js, dmn-moddle
    │                          (generateDmnXml, validateDmnXml)
    ├── svg.js               ← constants.js, pathmap.js, requirement-order.js, ../shared/utils.js,
    │                          ../shared/text-layout.js (generateDmnSvg — the DRD as SVG, a pure
    │                          translation of the coordMap the DMNDI carries; dmn-js 17.12.3 shapes/markers)
    ├── pathmap.js           (no deps — dmn-js-drd 17.12.3 KNOWLEDGE_SOURCE / BUSINESS_KNOWLEDGE_MODEL
    │                          templates + getScaledPath)
    ├── table.js             ← constants.js, ../shared/text-layout.js (layoutDecisionTable(s) — the ONE
    │                          table layout: hit policy, three-line heads, rows, every box)
    ├── table-text.js        ← constants.js, table.js (formatTableMarkdown, formatTablePlainText — words only)
    ├── table-svg.js         ← constants.js, ../shared/utils.js (generateTablesSvg — translates table.js)
    ├── table-html.js        ← constants.js, ../shared/utils.js (generateTablesHtml — translates table.js)
    ├── doc.js               ← constants.js, table-text.js (generateDmnMarkdown — the --doc Markdown)
    └── constants.js         ← ../shared/utils.js (DRD shape sizes, spacing, edge markers, render and table
                               styles, hit-policy indicators, `dmnLabels(locale)` — every word of the
                               table views, from CFG.dmn.labels)
  load-decisions.js          ← schema-gate.js, import.js (loadDecisionFile — a --decisions file, JSON or
                               DMN routed by content; shared by the bpmn and scenarios CLIs)
  import-scope.js            (no deps — the coverage table: one row per non-abstract global element
                               in DMN13.xsd/DMNDI13.xsd, disposition `mapped`/`reported`/
                               `parser-blind`, plus DMN_NESTED_TYPE_COVERAGE, DMN_XSD_DEFAULTS and
                               IMPORT_CODES IM01–IM09. The importer's ONLY exclusion list)
  import.js                  ← import-scope.js, requirement-order.js, schema-gate.js,
                               ../shared/resource-paths.js, dmn-moddle
                               (DMN XML → Decision-Core + a structured loss report. `parseDmnXml`
                               async/throwing, `moddleToDecisionCore` pure+sync, `dmnToDecisionCore`
                               the public path returning `{dc, report}` — a shaped failure, never a
                               throw. `report.lossless` is the one bit a caller branches on; paths
                               are positional. Reads no DMNDI and fabricates none — Decision-Core is
                               coordinate-free and layout.js re-lays-out on every emit, so every
                               diagram is an IM06 finding — so even a file this generator wrote imports as
                               not lossless. Not reached by runDmnPipeline, but it has its own CLI:
                               `node dmn/import.js <input.dmn | -> [output.json] [--strict]`, and
                               load-decisions.js — the scenarios CLI and the BPMN CLI's
                               --decisions — imports through it)
  (produces a real .dmn file, XSD-validated, and the DRD as SVG; still open: the tool surface
   over HTTP and MCP — see ROADMAP.md.)

Agent subsystem (scripts/agents/)
  chat.js, compliance.js, layout.js, llm-provider.js, modeler.js, prompt-sections.js, reviewer.js

Robustness subsystem (scripts/robustness/)
  cli.js, curate-mad.js, failure-classifier.js, fixture-persister.js,
  graph-isomorphism.js, mad-validator.js, report-generator.js,
  stress-tester.js, synthetic-generator.js,
  reference-compare.js     ← ../bpmn/types.js, ../bpmn/topology.js (compareToReference: an extracted
                             model against a reference — participants, lanes, activities, duplicates)
  extraction-eval.js       ← ../orchestrator.js, reference-compare.js (text → orchestrate() → compare,
                             over tests/fixtures/extraction-cases/; CLI, needs an LLM endpoint)
  (+ seed-catalog.json, config.json, README.md)

Scenario subsystem (scripts/scenarios/) — opt-in, not reached by runPipeline
  enumerate.js               ← ../bpmn/workflow-net.js, ../shared/utils.js
                               (enumerateScenarios — every distinct path a token can take
                               through ONE process, with a per-backward-edge cycle bound
                               and parallel interleavings collapsed to one canonical order
                               plus a count. Enumerates, never judges.)
  collaboration.js           ← ../bpmn/workflow-net.js, enumerate.js
                               (enumerateCollaboration — composes per-pool Petri nets over
                               message flows, drives the same traversal jointly.)
  decision-table.js          ← ../shared/utils.js
                               (analyzeDecisionTable — DMN hit-policy branching + gap/overlap
                               analysis over a Decision-Core table, symbolic, never a
                               reachability claim.)
  bridge.js                  (resolveBridge — resolves BPMN decisionRef against DMN decision
                               tables; pure static matching, no per-firing lookup.)
  format.js                  ← ../bpmn/workflow-net.js, ../bpmn/topology.js, enumerate.js,
                               ../shared/utils.js
                               (formatScenarioResult / formatCollaborationResult — the JSON
                               and Markdown views over enumerated scenarios: decision labels
                               recovered from t_<gw>_choice_<i> transition ids, sorted and
                               grouped around the model's happy path — marked via
                               isHappyPath, derived via BFS otherwise. Grouping key is BPMN
                               gateways only, not DMN — see the module doc for why.)
  pipeline.js                ← collaboration.js, decision-table.js, bridge.js, format.js,
                               ../bpmn/scenario-rules.js, ../dmn/scenario-rules.js,
                               ../cross/rules.js, ../dmn/load-decisions.js, ../shared/rule-sets.js
                               (runScenarioPipeline — Orchestrator + CLI, mirrors
                               dmn/pipeline.js's idiom. Always routes through the
                               collaboration pair (enumerateCollaboration /
                               formatCollaborationResult), even for a pool-less lc — a plain
                               single-process Scenario carries no sinkTokens, which would
                               silently drop SC06 coverage; enumerate.js/its
                               enumerateScenarios/formatScenarioResult are therefore never
                               called from here. Calls the remaining modules above in order
                               and assembles their outputs. runScenarioRules calls the three
                               scenario rule modules and sorts their findings by rule id.
                               Integration only — no new computation or judgment.)

Cross-notation (scripts/cross/) — opt-in
  rules.js                   ← ../shared/rule-catalog.js (SC02, SC03 — a decisionRef that
                               resolves to no DMN decision / to more than one; layer
                               `consistency` of the cross-notation rule set; called only by
                               scenarios/pipeline.js)
  decision-doc.js            ← ../scenarios/bridge.js, ../dmn/table.js, ../dmn/table-text.js,
                               ../dmn/constants.js, ../dmn/schema-gate.js (applyDecisionDocumentation —
                               a businessRuleTask's decision table into its documentation, between
                               two marker lines, replaced on every run; matching is resolveBridge's.
                               Called only by bpmn/pipeline.js, for runPipeline's `decisions` option)
```

**The one exception to "bpmn/ imports nothing from dmn/, cross/ or scenarios/":** `bpmn/pipeline.js`
imports `cross/decision-doc.js` (accepted by the owner, 2026-10-12). Reason: `runPipeline`'s
`decisions` option writes a Business Rule Task's decision table into its documentation, and that
text can only be produced from the DMN side (`dmn/table.js`, `scenarios/bridge.js`). What the rule
protected is kept: no rule module of another rule set — `dmn/rules.js`, `dmn/scenario-rules.js`,
`cross/rules.js`, `bpmn/scenario-rules.js` — is in `runPipeline`'s static import closure, so a DMN
or cross-notation register gap still cannot break a BPMN run. Fenced by
`shared/rule-registers.test.js` (exactly this edge, plus the CLI's dynamic import of
`dmn/load-decisions.js`) and `shared/rule-catalog.test.js` (the closure). The closure check is a
static scan of `import … from` statements: a dynamic `import()` is not followed, which is why the
one dynamic import is pinned by name in `rule-registers.test.js`. Do not add a second edge
without the same argument.

**Guiding principle:** Each pipeline step is independently replaceable, configurable, and testable.

### The geometry contract

`coordMap` (`{ coords, laneCoords, poolCoords, edgeCoords, edgeLabels, nodeLabels }`) is the contract between
layout and rendering. Two rules make it hold:

1. **Every drawable element has its geometry in `coordMap` — renderers only translate, never compute.**
   ELK is a *producer*, not the contract: its vocabulary is nodes and edges, BPMN's is larger.
   Boundary events, artifacts, message flows and associations are all outside it, so each needs its
   own placement step (`coordinates.js` §5.0-, §5.4, `routeMessageFlows`). Letting a renderer compute
   geometry means computing it *twice* — `svg.js` for humans, `bpmn-xml.js` for tools — and the two
   copies drift. That has happened three times; see **Do NOT**.
   Sequence-flow endpoints are clipped in `coordinates.js` §5.1; the only passes that may move one
   afterwards are `reclipStuckEnds`, `repairRemainingFlowDefects` (its second search, last in the
   chain, for flows that still have a DI08/DI09/DI11 finding) and, when `layout.bendRule` is on, the bend rule
   (`bend-rule.js`), and only to the midpoint of another side of the same node — or, for the bend
   rule on a rectangle, to a projection port: the point of a side level with the counterpart,
   `layout.bendRuleLimits.portCornerMarginPx` clear of the corners, which lies on the outline as
   exactly as a midpoint does. With the view key `layout.reserveAttachedSpace`, `centreCornerDocks`
   moves an end along its side when it lies closer than that to a corner or on the point where a flow
   the other way docks.
   External node labels (events incl. boundary events, gateways, data objects and stores) are boxes
   in `coordMap.nodeLabels` (`placeNodeLabels`, `coordinates.js` §5.7), re-derived in `layout-stage.js`
   after the last pass that moves a node; `bpmn-xml.js` writes the box as the `BPMNLabel` bounds and
   `svg.js` draws its `lines` into it. The bounds are the box widened about its centre (`coordinates.js`
   `labelBounds`, edge labels too): one line to a whole pixel plus 1 px, several lines to the 90 px
   wrap width, because bpmn-js breaks the lines at the bounds' width; every layout pass, the SVG and
   H18 use the box itself. The SVG canvas is sized to include these boxes, with both layout
   switches on or off — so a label reaching past the shapes' margin enlarges the canvas in every mode.
   A text annotation's `coords` entry is the one entry that carries more than `{ x, y, w, h }`: its
   `lines`, because the box is sized from them. `artifactSize(node)` (`coordinates.js`) lays the
   text out for the box bpmn-js sizes for a TextAnnotation (`layout.textAnnotationText`) and is the one
   size source for both `layout.js` (`artifactReserveHeight`) and `placeArtifacts`; `bpmn-xml.js`
   writes the box, `svg.js` draws `lines` into it and never re-wraps.
2. **Anything depending on final geometry runs last.** Message flow routes must lie in the gap
   between participants, so `routeMessageFlows()` runs in `layout-stage.js` *after* visual refinement —
   the last pass that can still move a participant. Two label passes run after it, in this order:
   1. `repairMessageFlowLabels` (`layout.messageFlowLabelRepair`, on by default, #88): a message-flow
      label that overlaps a route (its own or another flow's), a shape, a node label, another edge
      label or a participant header, or crosses a lane separator or a participant's top or bottom
      outline — or comes closer than `layout.messageFlowLabelClearancePx` to any of those lines or
      shapes — moves to the nearest clear spot beside one of its own segments (`layout.edgeLabelGap`
      px off it, the same `besideSegment` rule as every edge label, slid along it in
      `layout.messageFlowLabelSlidePx` steps, at most `layout.messageFlowLabelMaxMovePx` from where it
      was). A second phase follows (`layout.messageFlowLabelForeignClearancePx`, 0 = off): a clear
      label that another message flow's route is nearer to than that many px — as near as its own
      line, so a reader cannot tell which dashed line it names — moves to the nearest clear spot
      beside its own segments where none is (again at most `layout.messageFlowLabelMaxMovePx` from
      where it is then, so twice that from the routed position when both phases move it); with no
      such spot it stays. The two phases take turns until neither moves a label. Sequence flows do not
      count as foreign lines, and the phase moves no route and grows no gap. Only message-flow
      labels move; sequence-flow and node labels are obstacles. The
      sequence-flow label repair (`repairEdgeLabels`) runs before `routeMessageFlows` and never sees
      message-flow labels. A label that still has no clear spot because the gap between two
      participants is too narrow gets that gap grown (`growParticipantGapsForLabels`, at most
      `layout.messageFlowLabelMaxGapGrowthPx` per gap): the participants below move down rigidly and
      `routeMessageFlows` and the repair run **again** inside it — this is the one pass after
      `routeMessageFlows` that moves a participant, so it re-routes message flows itself and they
      stay the last routing step. A growth is kept only where it clears the label. A rigid shift moves
      nothing inside a participant, so no earlier pass needs redoing.
   2. `placeNodeLabelsAvoidingFlows` (`layout.nodeLabelsAvoidFlows`, on by default): it moves an
      event's or a gateway's label off the bottom when one of its sequence or message flows docks at
      the bottom, when an own flow runs through the default label box, or when any sequence or message
      flow crosses the default box (H18's crossing test, 2 px deep) or a foreign shape lies on it more
      than 2 px deep on both axes, and a message flow's port
      is only known once message flows are routed.
   Node-label avoidance changes label boxes only, never a route or a participant.
   Why this order: edge labels are settled before node labels choose among their candidates. Each
   pass treats the other's boxes as obstacles and never moves one, so neither can undo the other —
   the message-flow repair avoids every node label where it stands, and a node label moved
   afterwards only goes to a spot clear of every edge label, the repaired ones included. Nothing
   but the two renderers reads either kind of label afterwards.

This is also why a `Lane`'s `flowNodeRef` in `bpmn-xml.js`'s `buildLane` excludes artifacts and
data references: `flowNodeRef` is typed `FlowNode` and neither qualifies (an Artifact never
inherits from `FlowNode`; a data reference is a `FlowElement` but still not a `FlowNode`). Which
lane an artifact sits in visually is answered once, in `coordMap` — putting a second, semantic
answer in `flowNodeRef` is exactly the kind of duplicate source rule 1 warns about, just for
membership instead of coordinates.

## Key Files

| File | Purpose |
|------|---------|
| `scripts/bpmn/pipeline.js` | Orchestrator + CLI + Public API (`runPipeline`). Options `rules`, `rulesDirs`, `rulesChannel`: a rule set instead of `ruleProfile`, resolved before any work; `validation.rulesFingerprint` is then the last key and the hints of the set the last of `hints` |
| `scripts/bpmn/layout-stage.js` | `layoutStage(lc, opts, refine)` → `{ coordMap, layoutInfos }` — the order of the layout passes: ELK graph, coordinates, edge simplification and repair, lane compaction, bend rule, gateway tips, label and message-flow passes. Changes `lc` in place (`logicCoreToElk` sorts `proc.nodes`) |
| `scripts/bpmn/sub-planes.js` | `collapsedContainers(lc)` — every collapsed container with children, at any depth, in document order; `layoutSubPlanes(lc, opts)` → `[{ containerId, diagramId, planeId, lc, coordMap }]` — the content of each one as a copied model without lanes, laid out by `layoutStage` with the options of the main diagram (never `elkWrapping`), under ids free in the document. runPipeline puts them on `coordMap.subPlanes` when `layout.collapsedSubPlanes` is on, and `bpmn-xml.js` writes one `BPMNDiagram` each; `subPlaneDiagnostics(subPlanes, alongOutlineMinPx)` — DI01–DI12 per plane, the plane id in `message` and as the last of `elements` |
| `scripts/bpmn/rules.js` | Rule engine of the BPMN rule set: 42 BPMN rules, 5 layers (Soundness/Style/Pragmatics/Workflow-Net/Optimization; last two opt-in) — 40 run here, SC01/SC06 in the scenario pipeline; M05 and M06 judge message flow and event names only under a declared `language`. Counts per rule set: `VOCABULARY.ruleSets` (`scripts/shared/ontology.js`). Layer and default severity of every rule come from the register (`references/rulesets/generator-bpmn/`) via `buildRuleCatalog`; the checks stand in `RULE_REGISTER`. Twelve rules also judge every subprocess with content, at any depth, expanded or collapsed (`everyLevel: true`: the same check; `checkNested`: one with exemptions, S04, S07, S08, S11; S09 returns `nestedMessages`), with a default ERROR as WARNING there (`nestedSeverity`) and the nesting in the prefix (`pool-prefix.js`) |
| `scripts/bpmn/optimize.js` | `runOptimizationAnalysis` — graph-heuristic redesign advisories (O01–O04) + Lean metrics; opt-in via `optimize`/`soll` mode |
| `scripts/bpmn/redesign.js` | Five deterministic redesign transforms (`parallelize`, `mergeTasks`, `relane`, `reorderKnockouts`, `isolateException`), each as a `preview*` (feasible? why/why not) + `apply*` pair; no LLM |
| `scripts/bpmn/redesign-core.js` | Shared redesign kernel: profile-independent soundness gate (`SOUNDNESS_GATE`/`checkGate`), deterministic collision-free IDs (`nextId`), protection-list matching by id/name (`isProtected`), cross-format lane resolution (re-exported `resolveLaneId` from `topology.js`) |
| `scripts/bpmn/redesign-cli.js` | CLI entry to the redesign toolbox (`node bpmn/redesign-cli.js <input.json> <transform> [options] [--apply]`); preview is the default, nothing is written without `--apply`, a refusal exits non-zero and writes nothing |
| `scripts/bpmn/validate.js` | Thin wrapper around `runRules()`; `validateModel(model, profile, { catalog })` is the one verdict for both formats (1.x: `validateLogicCore` unchanged; 2.0: `resolveFields` errors, else the rules on the resolved model with `findings`; no `formLanes`, so no C10; the C09 lines of `responsibilityNotes` lead `infos` and `findings` once resolve succeeded, also beside rule errors). With `{ rules, rulesDirs, mode, channel }` it judges by a rule set: `rulesFingerprint` as the last key, the hints of the set as `hints` before it and on stderr |
| `scripts/shared/message-codes.js` | `MESSAGE_CODES`: the registry of message codes (C, F, H, N families) of a format 2.x run; `coded(code, text)`, `codeOf(text)`, `withCode(err, code)`. `message-codes.test.js` fences unregistered codes in the sources and codes missing from the "Message codes" section of `references/api-reference.md`. `format1-responses.test.js` pins the 1.x responses on every surface |
| `scripts/shared/ontology.js` | Loader for `references/ontology.jsonld` (read as plain JSON, ajv-validated at import — an invalid ontology fails the process, a missing file names both paths tried). `buildVocabulary`/`VOCABULARY`: class members, node types and their status (`supported`/`announced`), markers (incl. lossy ones, which need a reason), definition kinds, per-field domains. Exported as `bpmn-generator/ontology`. `ontology-audit.js` finds vocabulary lists outside it; `ontology.test.js` fences schema enums equal to it |
| `references/rulesets/` | The rule register: one folder per rule set (`generator-bpmn`, `generator-dmn`, `generator-cross`, `controls`) with `set.json`, language packs under `lang/` where a set has words of its own, and one `rules/<ID>.json` per rule (titles and descriptions in German and English, category, layer, severity, run location, sources, parameter defaults, trade-off), plus `layers.json`. Schemas: `references/rule-schema.json`, `references/ruleset-schema.json`. Authoritative for rule metadata; `WF_OR` and `WF_LIMIT` stand here with `export: false` |
| `scripts/rulesets/derive.mjs` | Writes the rule and layer nodes of `references/ontology.jsonld` from the register: `--write`, or `--check` (exit 1 when they differ) |
| `references/ontology.jsonld` | The vocabulary and rule catalog, one JSON-LD file (its rule and layer nodes are derived from `references/rulesets/`, never edited by hand): BPMN classes, 26 node types (announced ones such as `adHocSubProcess` included), 13 markers, 4 definition kinds, one `rdf:Property` per schema field with `allowedOn` (`bg:allowedOn`, not `rdfs:domain`) — BPMN fields only: the `rdf:Property` schema admits the Decision-Core element names (the `decision-core-schema.json` `$defs` names `Requirement`, `DecisionTable`, `InputClause`, `OutputClause`, `DecisionRule`, plus `DecisionCore` for the root; `Node` is shared with BPMN, a DMN property being told apart by its notation) but no per-field DMN `rdf:Property` entries exist yet; the DMN terms (node kinds, requirement kinds, hit policies, aggregations, orientations, expression kinds — `context`/`invocation`/`list`/`relation` announced); notations (BPMN, DMN; ArchiMate announced), severities, layers and every rule. Linked to the OMG metamodel (BPMN20.cmof), the DMN 1.3 XSD namespace, SHACL and BBO via `rdfs:seeAlso` only — no import, no reasoner. Labels are proper element names |
| `scripts/bpmn/types.js` | `isEvent`, `isGateway` (all type sets derive from `references/ontology.jsonld` via `scripts/shared/ontology.js` — no list of its own), `isArtifact` (layout sense — kept out of the ELK graph; wider than the BPMN class, includes data references), `isBpmnArtifact` (the actual OMG Artifact class — TextAnnotation, Group; use this one for anything that has to be right against the XSD), `bpmnXmlTag` (strict: an unknown or announced type throws), plus `OMG_NODE_FIELD_SCOPE`/`isFieldOutOfScope` — the single table of which node classes may carry which OMG-scoped per-node field (`isCompensation`, `implementation`, `isEventSubProcess`, `calledElement`, `scriptFormat`, `isCollection`). Read by **both** `bpmn-xml.js`'s `buildFlowNode` (drops an out-of-scope field, so the XML stays valid) and `rules.js`'s S15 (reports the drop, so it is not silent). Add a scoped field here, never inline in either consumer — the two disagreeing is the defect the table exists to prevent. Note `implementation`'s scope is narrower than `Activity` (five invoking Task types only), which is why the table is per-field rather than one `isActivity` test |
| `scripts/shared/utils.js` | `loadConfig`, `CFG`, `esc`, `wrapText`, `EXTENSION_NS` (our own `extensionElements` namespace — always create those via `moddle.createAny(name, EXTENSION_NS, …)`; setting a prefixed attribute in `$attrs` without a matching `xmlns:` declaration makes moddle **drop the value silently**, logging to stderr while `warnings` stays empty). Carries only what both `bpmn/` and `dmn/` use — the 15 BPMN-only constants live in `scripts/bpmn/constants.js` |
| `scripts/bpmn/constants.js` | The 15 BPMN-only constants (`SHAPE`, `SW`, `CLR`, `SYM` — the renderer's look from `config.json → symbols` —, `FIRST_BASELINE` (Text.js's ¾-line baseline), `LANE_HEADER_W`, `LANE_PADDING`, `LABEL_DISTANCE`, `TASK_RX`, `INNER_OUTER_GAP`, `EXTERNAL_LABEL_H`, `POOL_GAP`, `COLLAB_PADDING`, `MESSAGE_FLOW_FAN`, `ARTIFACT_GAP`), derived from `CFG` (`../shared/utils.js`) — never imported by `dmn/` |
| `scripts/bpmn/topology.js` | `assignProcessId`/`withProcessId` (the one place a single-process Logic-Core without `id` gets `Process_1`, `_2`… on collision; the public `generateBpmnXml`/`logicCoreToDot`/`runScenarioPipeline`), `inferGatewayDirections`, `sortNodesTopologically`, `topologicalFlowOrder(nodes, edges)` (a new array in the topological order of the sequence flows: back edges ignored, ties by model order, a boundary event after its host; the row order of `tables.js`, pure, independent of the view), `orderLanesByFlow` (with nested lanes a parent is scored over all its descendants' nodes and every sibling set is sorted on its own), `normalizeLaneAssignments` (walks `children`), the lane-tree helpers `flattenLanes`, `hasNestedLanes`, `laneNestingDepth` and `leafLaneBands` (the bands of a process: leaf lanes plus a parent's implicit first band — what the bend rule and DI04 read), `identifyHappyPathNodes` (which nodes an `isHappyPath` edge chain touches — also read by `scripts/scenarios/format.js`), `collectDocumentIds` (every string `id` in the document — the set a minted id avoids), `normalizeEdgeIds`/`assignEdgeIds` (the one place an id-less sequence-flow edge gets its `flow_<source>_<target>` id, `_2`… on collision — nothing downstream invents one), `findBackEdges(nodes, edges, { restartFromUnvisited })` (the back edges of a depth-first search: from the start events, then by default from every unvisited node; `optimize.js` `countBackEdges` counts over it without the restart), `resolveLaneId` (the single cross-format lane resolver — `node.lane` **or** `Lane.nodeIds`; lives here to stay clear of the `redesign-core → rules → optimize` import cycle) |
| `scripts/bpmn/layout.js` | `logicCoreToElk`, `runElkLayout` (ElkJS Sugiyama) |
| `scripts/bpmn/coordinates.js` | `buildCoordinateMap`, `clipOrthogonal`, pool width balancing; owns the **vertical** axis (§5.0a lane bands, §5.0b2 participant stacking) — ELK owns only x. Nested lanes (some lane of the process has `children`; every such rule is gated on `hasNestedLanes`, a flat process runs the flat code): the leaf lanes are the bands, stacked depth-first; a parent lane's own nodes form an implicit first band under the parent's id, without a `laneCoords` entry; a parent's rectangle is the union of its bands; each level sits one `LANE_HEADER_W` further in (`insetChildLanes`); every lane of the tree has a `laneCoords` entry. Node label boxes: `placeNodeLabels` (default, below the node) `placeNodeLabelsAvoidingFlows` (`layout.nodeLabelsAvoidFlows`, default `true`; per call `runPipeline(lc, { nodeLabelsAvoidFlows: false })`): an event's or gateway's label whose own sequence or message flow leaves or enters the node through the bottom, or runs through the label on its way, or whose default box any sequence or message flow crosses (H18's crossing test, `segmentEntersBox` of `shared/geometry.js`, `LABEL_CROSS_DEPTH_PX` = 2 px deep; associations do not count) or a foreign non-container shape lies on more than 2 px deep on both axes (`boxOverlap`), goes to the first free `nodeLabelCandidates` box — below, above, right-below, left-below; free = no route, shape, node or edge label, lane separator, and inside the participant — else stays below. Runs in `pipeline.js` after `routeMessageFlows` and `repairMessageFlowLabels`. `repairMessageFlowLabels` (`layout.messageFlowLabelRepair`, default `true`; per call `runPipeline(lc, { messageFlowLabelRepair: false })`): a message-flow label on a route, shape, node or edge label, participant header (`participantHeaders`), lane separator or participant outline (`participantOutlines`), or closer than `layout.messageFlowLabelClearancePx` to a line or shape, goes to the nearest clear spot beside one of its own segments within `layout.messageFlowLabelMaxMovePx`, else stays; then a clear label with another message flow's route nearer than `layout.messageFlowLabelForeignClearancePx` goes to the nearest clear spot beside its own segments where none is that near, else stays; repeated to a fixpoint (idempotent). `growParticipantGapsForLabels` (same switch, `layout.messageFlowLabelMaxGapGrowthPx`): grows a participant gap too narrow for a label, shifts the participants below rigidly, re-routes message flows and repairs again; kept only where it clears the label. `routeMessageFlows` with `layout.alignParticipantPorts` (default `true`; off per call with `runPipeline(lc, { alignParticipantPorts: false })`, with `layout.alignParticipantPorts: false` in config.json or with the view `centered-ports`, which gives the docking at the band's middle back): a message flow to or from a participant (black-box pool, or an expanded pool as endpoint) docks level with its other end — clamped to the band, `columnStep` off ports already taken on that band edge — instead of at the band's middle, and a flow without a corridor leg labels its stretch in the participant gap (`participantGap`, `labelSeg`); pool to pool unchanged |
| `scripts/bpmn/di-check.js` | `checkDiagramIntegrity` — post-layout geometry pass. DI01 identical participant positions, DI02 overlapping participants, DI03 node outside its participant, DI04 overlapping lane bands, DI06 child outside its expanded subprocess, DI07 sequence-flow endpoint off its own shape (all ERROR); DI05 message flow crossing an uninvolved participant, DI08 a sequence-flow end segment lying on its own endpoint's outline, DI09 a sequence flow through its own source or target shape, DI10 a message flow through a foreign shape, DI11 a sequence flow through a shape that is neither its source nor its target (a boundary event of its own source or target included, said in the message; artifacts, groups and boxes holding an endpoint excluded), DI12 two flow nodes of one container (process, pool or expanded subprocess) whose shapes overlap (a boundary event on its own host and artifacts excluded) (all WARNING). `ok` means "no ERROR". Result lands in `result.diagnostics`, **not** in `validation`. `sequenceFlowDefects(lc, coordMap)` gives the DI08/DI09/DI11 findings as a map flow → codes, from the same loops. `classifyUnavoidableDi05(coordMap, lc, issues)` marks the DI05 findings no participant order avoids (exact search via `minimumCrossings`, up to `UNAVOIDABLE_DI05_MAX_PARTICIPANTS` = 16), appending `UNAVOIDABLE_DI05_CLAUSE`; `runPipeline` calls it for format 2.x and adds hint H15; `formatDiWarnings` repeats the reason on the grouped DI05 line |
| `scripts/bpmn/strict-verdict.js` | `strictFindings(result)` — the verdict of the CLI's `--strict` as a pure function of a `runPipeline` result: `[{ channel: 'rules'\|'di'\|'net'\|'xml', code, severity, fatal, message, elements? }]`, empty exactly when the CLI exits 0. A blocked result gives its errors; otherwise every rule warning, every DI finding except a DI05 that H15 names, every NC ERROR or WARNING (never an INFO) and every serialisation warning. `fatal` marks what fails without `--strict` (a DI or NC ERROR, a `duplicate ID <…>` serialisation warning, `DUPLICATE_ID_WARNING`). The CLI takes its four `--strict` counts from it and prints as before (`reportAndGate` in `main`, which `--drill-down --strict` passes the undivided model through; the findings of the single diagrams are notes, each rule finding printed once per run (`drill-down-notes.js`), except a `fatal` one, which makes that diagram count as not producible); the stage matrix and its tests judge with it. Internal, not in the package exports. Fenced by `strict-verdict.test.js` against the CLI on five inputs |
| `scripts/bpmn/derivations.js` | `applyDerivations(lc, derivations)` → `{ lc, derived }` — elements a view adds to the output without changing the author's model, on a JSON copy (the argument is never changed). A registry keyed by derivation name; `joinGateways`: in every process and in every subprocess at any depth (expanded or collapsed; the gateway and its onward flow become children of the same subprocess), a non-gateway node with two or more incoming sequence flows, none of them from an `eventBasedGateway`, gets `gw_join_<target>` (`exclusiveGateway`, `has_join`, `_derived: 'joinGateway'`, in the target's lane), its incoming flows keep their ids and end at the gateway, one new flow `flow_<gateway>_<target>` leads on; `_2`… on collision via `collectDocumentIds`. `mixedGateways`: a gateway with two or more flows in and two or more out gets `gw_mixed_<gateway>` in front of it the same way (`_derived: 'mixedGatewayJoin'`, type from `MIXED_JOIN_TYPE`: its own type, exclusive for an event-based one; a complex gateway is left alone). Idempotent. One `derived` entry per gateway (`kind`, `id`, `target`, `edge`, `process` = pool id or `null`, also for a gateway inside a subprocess; a container's own gateways come before those of the subprocesses it holds). In a collapsed subprocess the gateway and its flow are in the XML only, without a shape, like every child there; the onward flow carries `_derived: 'joinGatewayFlow'`. The writer marks each derived node and flow with `<bg:derived>` in its `extensionElements` (`joinGateway`, `mixedGatewayJoin`, `joinGatewayFlow`); both importers read a gateway's marker (trimmed) into `_derived`, but only while the gateway carries no attribute, child element or extension element beyond what the writer writes and its one onward flow carries exactly the flow marker and nothing else — an edit no importer reads into Logic-Core (flow documentation, a foreign attribute, a second extension element) still counts, and so does an association of the same container that ends at the gateway or at its onward flow (both importers read associations at any depth, so `removeDerivedElements` sees it as well). A flow's marker is never read into an edge. `removeDerivedElements(lc)` is the inverse, called by `bpmnToLogicCore` (outside its legacy-fallback `try`) and `bpmnToLogicCoreLegacy`: a marked join gateway still as written (`exclusiveGateway`, no name, no key beyond `id`/`type`/`name`/`lane`/`has_join`, at least one incoming flow, one outgoing flow without label, condition or default mark that ends at a non-gateway node of the same container, no association or message flow at the gateway or that flow, in the lane of its target) is removed, and so is a marked mixed join (type fitting its target gateway, at least two flows in, its onward flow the only one into that gateway, which has at least two out), its incoming flows retargeted, its lane `nodeIds` entries dropped; any other one stays and loses the marker. No node or edge of the result carries `_derived` |
| `scripts/bpmn/topology.js` | additionally `orderParticipantsByMessageFlow` — stacks participants so that communication partners are adjacent (exact search up to 8 participants, heuristic above). Toggle: `poolOrder: 'auto' \| 'declared'` |
| `scripts/bpmn/bpmn-xml.js` | `generateBpmnXml` — OMG-compliant BPMN 2.0 XML + DI; `bg:rules` on `definitions` when a rule set judged the model |
| `scripts/bpmn/svg.js` | `generateSvg` — SVG rendering of all BPMN elements |
| `scripts/bpmn/icons.js` | Event icons, task-type icons, task markers (in bpmn-js's order and offsets), gateway symbols, data-object/-store and annotation shapes — each mirroring a named bpmn-js 18.6.2 `BpmnRenderer` handler, element-relative (svg.js wraps them in one `translate`). Colours, stroke widths, dashes, fonts: `config.json` (`color`, `strokeWidth`, `symbols`). Also the marker of an event: `inferEventMarker(name)` is the legacy inference (substrings, any event type), called nowhere outside this file and `naming/` (fenced by `event-marker-language.test.js`); `markerOf(node, language)` is what the rules S16/S17 read (`null` for `marker: "none"`, a plain event on purpose; else `marker`, else under a supported language `_marker` or the strategy's `eventMarker`, else the legacy inference — `_marker` is never read without a supported language); `resolvedMarkerOf(node)` is what `bpmn-xml.js` and `svg.js` read (`null` for `"none"`, else `marker`, else `_marker` when the key is there, else the legacy inference) |
| `scripts/bpmn/pathmap.js` | bpmn-js 18.6.2's `PathMap` glyph templates and `getScaledPath`, verbatim data (bpmn.io license), so our icons have bpmn.io's geometry. Glyph data, not tuning knobs |
| `scripts/bpmn/message-catcher-hint.js` | `messageCatcherHints(lc)` — hint H17, one per message catcher (start event, intermediate catch event or boundary event whose `resolvedMarkerOf` is `message`, so the marker the writer writes; every `receiveTask`) at any nesting depth that no `messageFlows` entry targets by its own id (a flow to the enclosing subprocess or pool does not count). Only with more than one participant (pools plus `collapsedPools`). `runPipeline` appends it after H16 (H18 follows it) in `hints`, any format; generate path only, never fails `--strict` |
| `scripts/bpmn/label-check.js` | `labelHints(lc, coordMap)` — hint H18, one per finding, read from the geometry the writers write after every layout pass (`labelGeometry`: the text boxes of `coordMap.nodeLabels` and `coordMap.edgeLabels` via `edgeLabelBox` — the `BPMNLabel` bounds without `labelBounds`' slack —, the written waypoints, both rounded by `rn` as in `bpmn-xml.js`; the same walk as `buildDI`). `findLabelIssues` is pure, on plain boxes and routes: (a) a sequence or message flow whose route runs at least `LABEL_CROSS_DEPTH_PX` (2) inside the label box of an event, gateway, data object or store, or of another flow — not its own label; the label of its own source or target counts; (b) an edge label more than `LABEL_OWN_ROUTE_MAX_PX` (6, `edgeLabelGap` + the bench tolerance, as `edgeLabelHits.farFromEdge`) from its route and more than `LABEL_NEARER_MARGIN_PX` (10) nearer to a shape that is neither source nor target (containers, groups, pools and lanes are no such shape); (c) two label boxes overlapping or less than `LABEL_MIN_GAP_PX` (2) apart, each pair once. Moves nothing. `runPipeline` appends it after H17 (H25 follows it) in `hints`, any format; generate path only, never fails `--strict`. Fenced by `label-check.test.js` (synthetic boxes, the six-node review reproduction, `bpmn-generator-pipeline.json`'s `fu6` through `gw_ok`, the format 2.0 goldens) |
| `scripts/bpmn/lossy-feature-hint.js` | `lossyFeatureHints(lc, { subPlanes = false })` — hint H25, one per element (at any depth, a child of a collapsed subprocess included) that uses a feature the XML does not carry and the SVG draws — except inside a collapsed subprocess, which draws no children, so there the message names no SVG: it says that no diagram draws the element, or with `subPlanes` (runPipeline: sub-planes were laid out) that only its sub-plane in the `.bpmn` draws it, without the feature (`walk`'s `drawn` flag, the expanded condition of `svg.js` and `layout.js`): a truthy field of `UNWRITTEN_FIELDS` (the `OMG_NODE_FIELD_SCOPE` rows `on: 'self'` with `roundTrip: 'none'`, less `extensions`, which the importer fills and nothing draws, and those of `shape: 'elementClass'`: today `isAdHoc`, which is written on a `subProcess` and lost on any other node) or an event whose `resolvedMarkerOf` is in `LOSSY_MARKERS` (the ontology's event markers of status `lossy`: `multiple`, `parallelMultiple`, #87); an element with both gets one hint. The set is read from that metadata, so a feature that becomes serialisable leaves the hint when its row or status changes. `runPipeline` appends it after H18, before the hints of a rule set, on the written model (`authored`), any format; generate path only, never fails `--strict`. Fenced by `lossy-feature-hint.test.js` |
| `scripts/bpmn/label-breaks.js` | `breakableText`, `applyLabelBreaks(lc, language)`, `withOriginalText(lc, originals)` — for a model whose language is exactly `de` or `en`, U+00AD at the hyphenation points (`shared/hyphenate.js`) of each word that does not fit its fixed box, split first at `-`, `/` and an author's U+00AD. Boxes from `CFG`, never copied: an activity that is not an expanded subprocess `SYM.embeddedText` font and `CFG.shape[type].w − 2 × padding`; event, gateway, data object, data store, group and the text of a sequence flow or message flow the edge-label style (`edgeLabelTextStyle`); a text annotation `textAnnotationTextStyle` (`maxWidth − 2 × padding`); expanded subprocess title, lane and pool names are not touched. `applyLabelBreaks` changes the model in place and returns the original text per node id, edge id and message flow index; `withOriginalText` is a `structuredClone` with those restored. A text whose break points would not cut fewer words, or would leave an added U+00AD in a drawn line (`reducesCuts`), keeps its text; called by `runPipeline` (see the module tree) |
| `scripts/bpmn/dot.js` | `logicCoreToDot` / `dotToLogicCore` — Graphviz DOT support |
| `scripts/bpmn/workflow-net.js` | WF-Net soundness checks (used by WF01–WF03 rules). `bpmnToPN` also owns the translation itself: a container becomes its own subnet (`buildContainer`) and a boundary event becomes an XOR alternative to its host, consuming exactly the places the host consumes — one transition per host transition, so a container's multi-entry split and an implicit-merge host are both mirrored rather than AND-joined (`wireBoundaryEvents`). What the translation under-models rather than skips is listed on `pn.approximations` (today: a non-interrupting boundary event, and a boundary event on a container). `checkSoundness` searches breadth first up to `maxStates` markings (default 10 000; API option `workflowNet.maxStates`, 1 000–2 000 000, checked by `validateWorkflowNetOptions`); a stopped search (`truncated`) reports the INFO `WF_LIMIT` instead of WF01 and of "sink unreachable" |
| `scripts/bpmn/net-check.js` | `checkNetIntegrity` — post-translation sanity pass on the net `bpmnToPN` produces, the same role `di-check.js` plays for geometry: checks whether the *translation* is faithful (every node has a transition, every place is produced and consumed, every id is unique), never whether the *model* is sound — a legitimately unsound process must come out clean, `checkSoundness`/WF01–WF03's job. NC01 node with no transition, NC02 transition that can never fire, NC02b/NC03a/NC03b/NC06 the same class of drop applied to arcs/places/ids (all ERROR — NC02 became ERROR once boundary events got a translation, its one legitimate cause). NC02/NC02b are scoped to the translation by that same doctrine: they fire only when the Logic-Core gives the node an input (resp. output) the net does not have, so a node nothing routes to is WF01's finding and not theirs — plus S04's, but only where the node has no edges at all; a node with an outgoing flow but no incoming one (a stranded `parallelGateway`, say) passes S04 and S07 both and is caught only by the opt-in WF01 (see CHANGELOG's Known limitations) — and a boundary event's `attachedTo` host counts as an input source, without which the narrowing would blind NC02 to the very defect its promotion was for; NC04 (two distinct edges assigned the same place) is ERROR since every flow got a place of its own, but note it reads `pn.placeOfEdge` rather than re-deriving the id, so it asserts `namePlaces`' invariant against `namePlaces`' output — a regression fence that cannot fire under the current naming rule, not a check of the net against the Logic-Core; NC05 (multiple start events sharing one source place) is INFO — disclosure, not a defect. `ok` means "no ERROR". Wired into `runPipeline` as `result.netDiagnostics` (`{ ok, issues }`, `null` on the early-return path, one call per pool, findings prefixed `[pool] ` and carrying `process`) — **computed before `logicCoreToElk`**, because `preprocessLogicCore` rebuilds `proc.nodes` from an id-keyed map in place and would erase a duplicate-id defect before a later check could see it. A separate key from `diagnostics`, whose `code` is a closed DI enum in `references/api-schema.json`. The CLI gates on it as it gates on DI, with one difference: **INFO is printed and never fatal**, not even under `--strict` — NC05 says in its own message that it is not a defect. Both gates sit on the ordinary generate path; `--drill-down` bypasses NC exactly as it already bypasses DI. Not surfaced over HTTP or MCP. NC06 is scoped to duplicate **node** ids — two edges sharing an id are translated faithfully (places are keyed by node pair, `placeOfEdge` by edge identity), so that half belongs to the serialisation round-trip, where a `duplicate ID <…>` warning in `validation.xmlWarnings` is unconditionally fatal on the CLI (exit 1, no files written, `--strict` or not); the rest of that channel stays non-fatal outside `--strict`. Also fenced over every top-level fixture in `tests/fixtures/` by `net-check.test.js` |
| `scripts/bpmn/visual-refinement.js` | The refinement passes — `laneCompaction` (`compactLanes`) and `edgeLabelCollisionRepair` (`repairEdgeLabels`), both on by default; `resolveRefinement` turns the `visualRefinement` option into per-pass switches and rejects an unknown key or a non-boolean; `VISUAL_REFINEMENT_OPTION_SCHEMA` is the same contract for the HTTP/MCP gate (fenced against `references/api-schema.json`). ELK wrapping is not a pass here — it is `layout.elkWrapping` / `--wrap` |
| `scripts/bpmn/edge-simplify.js` | Post-process ELK edge waypoints to reduce zigzag bends; `repairCrossings` re-routes edges that cross another, falling back to `orthogonal-router.js` when its own fixed-shape candidate search finds nothing admissible; `guardAgainstLegacy` reverts single #52 re-routes that cost a crossing; `reclipStuckEnds` may move an endpoint to another side's midpoint when every fixed-endpoint route still ends along an outline or runs through the edge's own shape — the one exception to endpoint clipping in coordinates.js §5.1; `repairRemainingFlowDefects` repeats that search at the end of the chain for the flows `sequenceFlowDefects` still names, and only for a route with fewer findings; `centreCornerDocks` (view key `layout.reserveAttachedSpace`) moves an end that docks near a corner, or where a flow the other way docks, along its side; `rerouteAfterCompaction` re-runs simplify → legacy guard → crossing repair for the flows lane compaction bent, then `keepOffLaneLines` keeps their inner legs `visualRefinement.laneLineClearance` px off lane separators. `guardAgainstLegacy` runs only while `layout.crossingRepair` is enabled. `layout.endStubPx` must stay above orthogonal-router's `PAD` (12), asserted at load by `assertStubClearsPad`; `layout.alongOutlineMinPx` is the one along-outline threshold (edge-simplify, DI08, bench) |
| `scripts/bpmn/orthogonal-router.js` | `routeAroundObstacles` — obstacle-aware orthogonal Dijkstra pathfinder ("trellis"/extended-lines grid + per-bend cost penalty + soft crossing penalty), four callers: in `edge-simplify.js` `repairCrossings` (fallback candidate source), `reclipStuckEnds` and `repairRemainingFlowDefects` (the route between the two 15 px end stubs, for each port pair they try), and `bend-rule.js` (fallback when no 0/1/2-bend shape is admissible). The router never chooses an endpoint: it routes between the two points it is given, and its caller decides whether an endpoint moves |
| `scripts/bpmn/bend-rule.js` | `applyBendRule` — routing pass (`layout.bendRule`, default `true`; per call `runPipeline(lc, { bendRule: false })` switches it off): a sequence flow is re-routed when an admissible route has fewer bends, or as many bends and enters an activity/event from the left (leaves one to the right; gateways free). Endpoints stay put or move to a side midpoint, on a rectangle also to a projection port (level with the counterpart's centre or endpoint, `portCornerMarginPx` from the corners); a boundary event's never moves. Admissible = no end defect, clear of foreign shapes, inside its region, at most `lengthFactor`× + `lengthSlackPx` longer, and per edge not worse than the current route in crossings, lane-line hug, length of collinear overlap (legs closer than `collinearPx` count as one line), crowding, `coordMap.nodeLabels` hits, side conflicts, shared ports (two flows out of — or into — one gateway/event side, or one rectangle point; rechnungspruefung's „Betrag über 10.000 EUR?“) and the later message-flow line; no new top/bottom port at a message-flow node. In a process with nested lanes (`hasNestedLanes`) the collinear overlap with the flows it meets end to end — those leaving its target or entering its source — also counts on its own, so the flow into a task cannot move onto the leg the task's outgoing flow leaves by; a flat process runs without that condition. A re-routed flow's label is refreshed with the other routes as obstacles (`placeEdgeLabel`'s `avoidRoutes`; the first candidate off every route, else off its own). Limits in `layout.bendRuleLimits`. `sideBendBudget` there (0 as shipped, view key `layout.sideBendBudget`, 0 to 4, checked by `sideBendBudgetOf`) puts the sides before the bends for forward flows: up to that many bends more than `baseBends` (the bends before the pass, handed over by `layout-stage.js`) for a lower side penalty, and no side given up for fewer bends; `backEdgeIds` (`backEdgeIdsOf`) are left out. Greedy in edge order, repeated to a fixpoint (idempotent). Runs in `pipeline.js` after lane compaction and its re-route, before edge-label repair and `routeMessageFlows`. `bendMetrics` is the same search as a measure (avoidable bends, entries against the flow), read by `scripts/bench/flow-metrics.mjs` |
| `scripts/bpmn/schema-gate.js` | `validateLogicCoreSchema` — ajv draft-2020-12 strict gate for the HTTP API and MCP; also `validateVisualRefinementOption`; `catalogOptionFor(model, catalog)` — the catalogue option for a 2.x model only, `{}` otherwise, used by MCP and HTTP; `v2RequestErrors(model, { catalog, mode })` — the shared request check for 2.0 over MCP and HTTP (C13/C12 catalogue object, F04 mode; `[]` for 1.x); `tablesRequestErrors(model, tables)` / `TABLES_OPTION_SCHEMA` — the tables request check of MCP and HTTP (1.x refused; mirrored as `$defs/TablesOption`) |
| `scripts/bpmn/model-v2.js` | `resolveFields(model, { catalog, viewName })` → `{ lc, resolved, errors, hints }` — checks a 2.0 model on a copy (the model's `actors` replace catalogue entries in place, new ids are appended, H09 per replacement, `scheme` beside a catalogue is C13) (format schema, F06, catalogue source, C06, C03, C01, C02 — unit and partOf —, C07, C04, C05, C14, C15, C16, then C17 on the derived ids; the model's own `data` replaces catalogue entries like `actors`) and translates it into the lane-less intermediate form (`_assignments`, `_modelInfo`; a task's `system` is the entry's name beside `_systemRef`, the id; no `role`/`lane`; each `dataAccess` becomes one reference node `<step>__<data>` per distinct item with the private carriers `_dataRef`, `_dataObject` or `_dataStore`, the links `<step>__<data>__read|write|link` with `_access`, and the placeholder property `<step>__input` as `_dataProperty` on a step with a read; hint H21 per item without `kind`; no `data`/`dataAccess` keys left). `formLanes(lc, resolved, { lanes })` → `{ lc, hints, errors }` — forms the lanes of the view (`role`, `unit`, `system`, `none`, or `{ by: 'role'|'unit', level?, nested?, automatic?, automaticName? }`: the unit view keys a performer on its unit, mapped up its `partOf` chain to `level`; `nested` gives each key unit a lane for every unit of its chain, as child lanes, a key unit with child lanes holding its own steps in the first child `L.<process>.<unit>._own`; or `{ by: 'system', mergeLane: 'successor'|'predecessors' }`: a merge gateway in the lane its predecessors agree on, `inheritKeys` step 4b) by the inheritance rule (design 7.2): lane ids `L.<process>.<actor>`, placeholders `_unassigned`/`_unitUnknown`/`_systemUnknown` (`SYSTEM_UNKNOWN`)/`_automatic` (`AUTOMATIC`; names in `config.json` `laneFormation`; top-level, after the tree), C10 on a lane-id collision over the whole tree, hints H02–H06/H08/H19/H20, check P (`checkProjection`: every node in a leaf lane). `responsibilityNotes(lc, resolved)` → `string[]` — C09, the count rules of the scheme (`max`, `requires`) an activity breaks, as information (model order, per type in scheme order, `max` before `requires`; `[]` when the scheme has no rule): leads `validation.infos` and ends `findings` (INFO) of a generate result with a diagram, leads `infos` and `findings` of `validateModel` (also beside rule errors), and `notes` of `buildTables`. `resolveFields` and `formLanes` are called by `runPipeline` for format 2.0 models only; `responsibilityNotes` also by `validate.js` and `tables.js` |
| `scripts/bpmn/tables.js` | `buildTables(model, { catalog, by })` → `{ errors, tables }` (the responsibility matrix at level `role` or `unit` and the data access table of a format 2.x model; rows by `topologicalFlowOrder` per container, children after their parent; reads the checked input model, no view, nothing changed), `normalizeMatrixBy`, `formatTablesMarkdown(tables)` (English words from `config.json` `tables`), `tablesLabels`, `tablesResponse` (the `tables` value of MCP and HTTP: structure plus `markdown`). Requested per call: CLI `--tables`, MCP `include: ['tables']` + `matrixBy`, HTTP `tables: { by }` |
| `scripts/bpmn/migrate.js` | `migrateModel(lc, { catalog, dropUnsupported })` → `{ model, supplement, catalog, report }` — the translator of design 6, pure, never throws on its input: a 1.x model with document-unique ids (anything else is MG01) becomes a format 2.0 model; every lane of every modelled process becomes an actor without `kind` (`id` = lane id, renamed by the slug rule with MG06 when it is no actor id; a child lane's actor gets `unit` = its parent's), every distinct `role` a kind-less actor `role_<slug>` (a role equal to the name of a lane actor of the same process is that actor; unit = the one lane all its activities sit in, else none; MG03 per node where it differs from the lane); each top-level activity of a process with lanes gets `[{ type: <performs type of the scheme>, actor }]` (without a lane: its role's actor, else none, MG05 either way); `lanes`, `lane`, `role` are stripped (a role on a node that gets no assignment with MG05); a `system` on a task becomes a catalogue system `sys_<slug>` (MG08; MG07 when a given catalogue has one of that name; MG06 when a lane id meets a system id) and the model is `"2.1"`; each data node (any depth) becomes a catalogue data item (MG09; MG07 when a given catalogue has one of that name and a fitting kind; MG06 on a bad or colliding id) and each association to an activity a `dataAccess` entry (towards the activity read, away from it write, undirected not recorded), a node linked to no activity keeps its item (MG10); a `system` off a task, a data node field other than `name`, `isCollection`, `lane` and `role`, a flow touching a data node and an association from one to a non-activity are MG02 (refused, or dropped with `dropUnsupported`); `$schemaVersion` becomes `"2.1"` when the model carries a system id or a `dataAccess` (or, with `--catalog`, new systems or data), `"2.2"` when a node carries `control`, else `"2.0"`, everything else is kept; H07 per created actor. Without `catalog` the model names no catalogue and `catalog` of the result equals the supplement; with one, the model carries the new actors and `catalog` is the given one with them appended. The report then runs `resolveFields` and `formLanes` (view `rollen`) on the result and compares every top-level flow node of a laned process that sat in a lane (no boundary event, no subprocess child) with its original lane: an activity differs only with MG03 (anything else throws `migrate internal error`, a bug, via the exported `compareLanes`), an event or gateway that differs gets MG04; `summary` adds `laneMatches` and `deviations` `{ MG03, MG04, MG05 }` |
| `scripts/bpmn/naming/index.js` | `LANGUAGE_TAG` (the `language` pattern of both input schemas), `languageTag(lc)` (the whole valid tag of `lc.language`, else `null`), `modelLanguage(lc)` (its primary subtag, `"en-GB"` → `"en"`, else `null`; never throws) — the language of a model's labels. Also the registry: `namingFor(language, { packs })` → the strategy of a registered language (`packs`: the language packs of a rule set, cached per array) (`verbLast`/`verbFirst` by the lexicon's `wordOrder`), else `null`; word lists extended by the file `process.env.BPMN_NAMING` names, read at call time, cached per language and overlay path; `checkNamingOverlay(env)` loads every registered language with the overlay and throws its `NamingDataError`; re-exports `NAMING_LANGUAGES`, `NamingDataError`; `namingDataErrorOf(err)` finds a `NamingDataError` through the `cause` chain (bounded depth; the orchestrator wraps agent errors), used by the HTTP and MCP servers to answer it without the path; `publicNamingMessage(err)` is its path-free text (`NamingDataError.publicMessage`, `naming data unavailable`) or `null`; the servers read `publicMessage` from the error `namingDataErrorOf` returns (they also log its message), and the orchestrator uses `publicNamingMessage` to put it into `history` and `compliance.errors`. `namingMessage(naming, kind, name, nodeType?)` builds the English finding text of a broken convention (`task`, `container`, `event`, `message`; the language named by `Intl.DisplayNames`). Importing it reads no file; M01, M02, M05 and M06 (`rules.js`) call `namingFor` only for a model with a valid `language` — without one, M01 is the legacy heuristic `legacyM01` and M02 the `?` test, and no word list or `BPMN_NAMING` is read. With a strategy M01 judges every named task (`taskName`) and container (`containerName`) at every nesting level of a process; M05 judges each message flow name (`messageName`) and M06 each event name (`eventName`, at every nesting level). The writer puts a valid tag on `bpmn:definitions` as `bg:language` (declaring `xmlns:bg` unless the 2.0 origin attributes already did), after the origin attributes and without `exporter`; `readModelLanguage(xml)` in `import.js` reads it back and both importers set it as the last key `language`; `extractSubProcessAsLogicCore` hands it to each drill-down child. An invalid or missing value writes and returns nothing, so the output is byte-identical to a model without the field. Event markers: `resolveEventMarkers(lc)` (called by `runPipeline` on its private copy, before validation) removes every `_marker` key and, for a model in a supported language, writes `_marker` (a marker or `null`) on every event without `marker`, at every nesting level, from the strategy's `eventMarker` (keywords of the language's data file, legal on the event type by `MARKER_ALLOWED_ON`); it returns `{ inferred, changed }`, and `namingHints(lc, marked, { language, packs })` (the last argument only under a rule set: its check language and packs) returns the naming hints of `validation.hints` for a model with a valid `language`: first H12 (a tag without a strategy: M01, M05 and M06 are skipped) or H13 (at least 3 named tasks at every level, at least 60 % failing the declared strategy, at least 80 % passing another registered strategy; a name that passes only through an unlisted first word counts as failing the declared and not passing the other; never both) or else H14 (once: up to `H14_MAX_WORDS` = 10 distinct first words of task names that pass only because they are unlisted, `unlistedFirstWord`), then H10 per inferred marker, H11 per event whose name gave a marker under the legacy inference and gives none or another one now (H11 only for an event in both). The rules and both writers then read the same marker; a model without a supported language gets no `_marker`, no hint and the legacy inference |
| `scripts/bpmn/naming/tokens.js` | `foldWord(word)` (lower case, `ß`→`ss`, `ä/ö/ü`→`ae/oe/ue`, all but `a–z0–9` removed) and `labelTokens(name)` (`(…)`/`[…]` removed in linear time, `/` and newline as space; `wordCount` counts words before the hyphen split, `tokens` are the hyphen-split parts with a non-empty fold, `raw` keeping case); `labelTokenWords(name)` is the same with `word` on each token, the index of its whitespace word. No imports |
| `scripts/bpmn/naming/lexicon.js` | `readLexiconFile(path)` reads a naming data file, validates it against `references/naming-schema.json` (Ajv2020 strict) and returns a frozen lexicon of folded word sets; every failure is a `NamingDataError` (`code: 'NAMING_DATA'`) naming the path. The schema is read and the validator compiled on the first call, never at import, so a model without `language` reads no naming file. `loadLexicon(language, { overlayPath, packs })` caches per language and overlay path (built anew with `packs`, the language packs of a rule set, which lie over the overlay); `loadWordLists` gives the lists unfolded, for data rules; the overlay (`$defs.Overlay`: `{ languages: { <lang>: { add?, remove? } } }` over twelve flat word lists, add then remove) is read with `readBoundedJsonText`, and its `ProfileRejectedError` is wrapped, so every failure is a `NamingDataError` naming the path. Re-exports `namingSchemaPath` |
| `scripts/bpmn/naming/markers.js` | `INFERABLE_MARKERS` (message, timer, error, signal, escalation, conditional), `MARKER_NONE` (`"none"`, the marker value of a plain event: `markerOf`/`resolvedMarkerOf` read it as no marker, the writer puts `bg:marker="none"` on the event and both importers read it back when the event has no event definition) `MARKER_NONE_ALLOWED_ON` (start, end, intermediate throw) and `allowsMarkerNone(node, parent)` (those types, but not the start event of an event subprocess, `isWrittenEventSubProcess`; S15 reports `"none"` everywhere else, and H10/H11 offer `"none"` only where it is true), `MARKER_ALLOWED_ON` (the event types each marker may sit on, BPMN 2.0.2 Tables 10.84–10.90 and 10.93) and `inferMarker(lexicon, name, eventType, parent = null)` (`parent` the containing node, which the strategies' `eventMarker(name, eventType, parent)` passes on): the first marker whose keyword matches a token decides (a token that begins with a `compoundExceptions` word does not match a keyword by its start; on an event that may be plain, `allowsMarkerNone({ type: eventType }, parent)`, a timer found only at the end of compounds through a `durationKeywords` word needs a word of `expiryWords` in the label, a word of at most two letters only as the last token), `null` when it is not legal on the event type (no fall-through). Never throws |
| `scripts/bpmn/naming/verb-first.js` | `verbFirst(lexicon)` → strategy `{ language, wordOrder, taskName, unlistedFirstWord, containerName, eventName, messageName, isQuestion, eventMarker, examples }` (`unlistedFirstWord(name)`: the first word of a task name that passes without a recognised verb, for H14; `verbLast` always gives `null`): the verb-first conventions for a verb-first language (English). Each judge returns `null` or `{ reason }` and never throws; tokens come from `labelTokenWords`. A pure object, built by `namingFor`; used by M01, M02, M05 and M06 |
| `scripts/bpmn/naming/verb-last.js` | `verbLast(lexicon)` → the same strategy shape as `verbFirst`: the verb-last conventions for a verb-last language (German). A task ends with a lower-case infinitive and is no state (`Rechnung zu zahlen`, `Kunde möchte kündigen`, `Betrag auszuzahlen`); a container, event or message must not end with an instruction, a message or container not with a participle (`ge…t`/`ge…en` after a separable prefix, unless in `geInfinitives`; `…iert`). Separable-prefix and `zu` detection read the raw lower-case word on raw character boundaries (`anzünden` is `an` + `zünden`); word lists are compared folded. Never throws; a pure object, built by `namingFor`; used by M01, M02, M05 and M06 |
| `scripts/bpmn/moddle-import.js` | BPMN XML → Logic-Core via bpmn-moddle (parallel to import.js) |
| `scripts/http-server.js` | HTTP API server (`/api/v1/generate`, `/orchestrate`, `/chat`); `/generate`, `/validate`, `/orchestrate` read format 2.0 with the request field `catalog` (an object, never a path) and take a rule set in `rules` (an inline object, `clientRuleSet`, channel `http`) |
| `scripts/mcp-bpmn-server.js` | MCP server entry point; `generate_bpmn`, `validate_bpmn`, `orchestrate_bpmn` read format 2.0 with an embedded `catalog` object (never a path; forwarded for 2.x models only, ignored for 1.x) and take a rule set *name* in `rules` (channel `mcp`). Start arguments `--rules-dir=`, `--default-rules=` and `BPMN_RULESETS` (`parseServerArgs`, `configureRuleSets`); call before view before default set (`judgementOf`) |
| `scripts/orchestrator.js` | Multi-agent orchestration (modeler → layout → reviewer → compliance); reads 1.x and 2.0 (`catalog` option; the CLI takes `--catalog <path>` or the model's `catalog` field, as `bpmn/pipeline.js` does): for 2.0 the modeler's refine and amend are skipped (history `skipped: 'format 2.0'`), `mode` optimize/soll throws F04 before any agent; `rules`, or the set its view names, is resolved once before any agent, so all three judge by it |
| `scripts/audit.js` | Append-only audit log (JSONL) |
| `scripts/delivery.js` | Webhook delivery + dead-letter queue |
| `scripts/evaluate-slm.js` | Evaluation runner against fixture sets |
| `scripts/prepare-training-data.js` | Training-data prep for SLM eval |
| `scripts/agents/` | 7 agent modules: chat, compliance, layout, llm-provider, modeler, prompt-sections, reviewer; reviewer and compliance judge through `validateModel` (compliance gains `findings` for 2.0), layout passes `options.catalog` to `runPipeline` |
| `scripts/robustness/` | Synthetic-data + benchmarking subsystem (11 modules + config; see `scripts/robustness/README.md`), incl. the extraction-quality measure (`reference-compare.js`, `extraction-eval.js`) |
| `scripts/scenarios/enumerate.js` | `enumerateScenarios(proc)` — path enumeration over one process's Petri net. Reuses `bpmnToPN` and the firing primitives from `scripts/bpmn/workflow-net.js`, but runs its own traversal: `checkSoundness` deduplicates markings, which is right for "is the sink reachable?" and wrong for "which distinct paths reach it?". Cycles are bounded per backward edge (graph back edges via DFS colouring — **never** `loopType`/`loopMaximum`, which is one activity repeating, not a rework loop); parallel branches collapse to one canonical order carrying `interleavingCount`. Bounds in `config.json → scenarios` |
| `scripts/scenarios/format.js` | `formatScenarioResult` / `formatCollaborationResult` — the presentation layer over `enumerate.js`/`collaboration.js`'s output: a complete JSON view (every scenario tagged with its decision sequence, group key, happy-path distance) and a grouped, capped Markdown view. Decision labels are recovered from `t_<gw>_choice_<i>` transition ids against the process's own flattened edges (only XOR/inclusive-gateway SPLITs count, never a merge or pass-through). Happy path is `isHappyPath`-marked when declared, else a deterministic BFS fallback (`deriveHappyPathEdges`) excluding backward and boundary-event-adjacent edges — the output always says which. Grouping key is BPMN gateways only, not DMN choices (see the module doc). Cap in `config.json → scenarios.format.maxGroupsRendered` |
| `scripts/scenarios/decision-table.js` | `analyzeDecisionTable(table)` — DMN hit-policy-aware branching (UNIQUE exact, FIRST/PRIORITY overestimated-and-flagged, COLLECT/ANY/RULE ORDER/OUTPUT ORDER aggregated not branched) plus gap/overlap analysis over a Decision-Core table's `when`/`then` FEEL-subset text (numbers, dates, strings, intervals, enumerations, `-` wildcard). A column outside that grammar makes its whole rule "unanalyzable", never guessed at column-by-column. Cap in `config.json → scenarios.decisionTable.maxPartitionCells` |
| `scripts/scenarios/bridge.js` | `resolveBridge(lc, decisionCores)` — resolves every BPMN `decisionRef` occurrence (recursive walk into subprocess/transaction children) against every Decision-Core document's decision tables, by id. Three outcomes per occurrence: `resolved` (exactly one match), `unresolved` (none), `ambiguous` (more than one distinct Decision-Core document claims the same id). A static pre-pass, no per-firing lookup during enumeration |
| `scripts/bpmn/scenario-rules.js` | SC01 (a branch of an acyclic XOR split no scenario takes) and SC06 (improper completion at a scenario's shared sink) — the BPMN rule set's `scenario` partition; `findAcyclicDecisionGateways`; `runBpmnScenarioRules(context)`. Severity from the ontology (WARNING); a rule set switches it, a profile does not. Its header carries the full rationale for all six SC rules |
| `scripts/dmn/scenario-rules.js` | SC04 (decision-table gap) and SC05 (overlap under UNIQUE) — the DMN rule set's `scenario` partition; `tableAnalysisKey(link)` (the exact key `context.tableAnalyses` must be indexed by), `countSkippedTableAnalyses`, `runDmnScenarioRules(context)` |
| `scripts/cross/rules.js` | SC02/SC03 — the cross-notation rule set (layer `consistency`): a `decisionRef` that resolves to no / to several Decision-Core decisions; `runCrossRules(context)`. Names no notation itself |
| `scripts/scenarios/pipeline.js` | `runScenarioPipeline(lc, decisionCores, options)` — Orchestrator + CLI + Public API for the scenario-enumeration subsystem, mirroring `dmn/pipeline.js`'s idiom; always routes through `enumerateCollaboration`/`formatCollaborationResult`, even for a pool-less `lc` (the plain single-process `enumerateScenarios`/`formatScenarioResult` pair is never called, since it would silently drop SC06 coverage — see the module's own doc comment), resolves the bridge, analyzes every resolved table, formats, then judges — integration only, no new computation; `runScenarioRules(context)` calls the three scenario rule modules and sorts their findings by rule id (stable), `scenarioJsonText(result)` is the exact CLI JSON |
| `scripts/bpmn/import.js` | BPMN XML Parser → Logic-Core JSON; `readModelMarker` (the 2.0 origin, N01) and `readModelLanguage` (`bg:language`, read by both importers into `language`); `importNotices` (N01, N02, and N03: an ad hoc subprocess with an ordering, completion condition or cancel setting the model has no field for). Both importers read an element through `nodeTypeOfTag`, `isAdHocTag` and `isSubProcessTag` of `types.js`, so `bpmn:adHocSubProcess` becomes a `subProcess` with `isAdHoc: true`; the writer's inverse is `bpmnXmlTagOf` |
| `scripts/config.json` | Externalized constants (shapes, colors, spacing) |
| `scripts/shared/rule-profile.js` | `assertRuleProfile`, `loadRuleProfile`, `loadNamedRuleProfile`, `isRuleEnabled`, `getEffectiveSeverity`, `auditProfile` — what a profile *means*, shared by both rule engines. Nothing here prints or knows about processes or decisions. **Every profile passes `assertRuleProfile` before any rule logic reads it** — a 64 KiB / 4-level bound (an early-exit walk, never a full stringify), then `references/rule-profile-schema.json` (ajv strict; top-level keys exactly those of the committed profiles, severities fenced equal to the ontology); both runners and both `profileForMode` variants call it. `loadRuleProfile` (CLI/library, a path) and `loadNamedRuleProfile` (MCP, a name inside `rules/`) open the file non-blocking and refuse anything that is not a regular file of at most 256 KiB; a missing path is an empty profile marked missing (the runner warns), a file that is not JSON throws `ProfileRejectedError` naming line and column, never content. Provenance travels out of band (`profileProvenance`), so a client cannot forge it with `$source`/`$missing` keys (the schema refuses those). `auditProfile` lists unknown rule ids, unknown layers and scenario-rule overrides (warnings), and unknown severities and an `ADVISORY` override outside the optimization layer (errors — `classifyResult` would drop the finding) — capped at 20 plus a count, every client token through `quoteForMessage`; the runner reports them. `assertLayerNotWeakened` is the HTTP API's refusal to let a client disable the soundness layer or set a soundness rule below its default severity (`profileContext().ruleDefaultSeverity`). The HTTP API maps `ProfileRejectedError` to `400 profile_error` |
| `scripts/shared/rule-register.js` | `REGISTER`, `REGISTER_VOCABULARY`, `loadShippedRegister`, `registerVocabulary`, `registerRule`, `paramDefaults` — reads `references/rulesets/` at import, checks every file against its schema and throws a `RegisterDataError` naming a broken one. Imports only `resource-paths.js`, `ontology.js` and ajv |
| `scripts/shared/rule-sets.js` | Rule sets (`references/ruleset-schema.json`): `findSet` (a name to its folder), `loadSetChain` (the shipped sets, then `extends` left to right, then the set handed over), `mergeChain` (one key at a time, the later set wins, each setting with the set it comes from). A set is untrusted input: size and depth before the schema (`RULESET_LIMITS`, `ruleset-input.js`), rule files and language packs inside the folder of their set, a set found by name inside its search folder, checks in code only from the shipped sets. `assertSetNotWeakened` refuses, on every channel, a chain that weakens the soundness layer. `resolveRuleSet` returns a profile `{ layers, overrides }` both engines take; fingerprint, hints, parameters, data rules, language packs and provenance travel out of band (`resolvedSetOf` in `rule-profile.js`). `paramsFor` gives the parameters a rule runs with: register default, then `BPMN_CONFIG`, then the set; an option of the call (`workflowNet.maxStates`, `runDmnRules`' `config`) wins over all three. `channel` (`library`, `mcp`, `http`) says what a set may do; `ruleSetOptions` maps the options of a call, so every way that passes a set on keeps its channel |
| `scripts/shared/langpacks.js` | Language packs of a rule set (`references/langpack-schema.json`): `readLangpack` (a file or an object, bounded before the schema, named by its label and never by a path), `overlayLists` (per pack `replace`, `add`, `remove`; removing a missing word is an error unless `lenient`), `shippedPacks` (the packs of the shipped rule sets, so far those of `controls`), `shippedLists` (the naming data with those packs over it) and `NAMING_LANGUAGES` (the languages with naming data) |
| `scripts/shared/data-rules.js` | Data rules, the rules a set brings without code: `compileDataRule` (one check on one element; a hit is a violation), `checkDataRuleEntry` and `selfTestDataRule` (what is refused when the set is loaded), `renderMessage` (template by language; values cut, no control characters). `runRules` runs them after the WF rules and bounds what they write out (`DATA_FINDINGS` in `bpmn/rules.js`); beyond it one line per rule counts the rest |
| `scripts/shared/rule-catalog.js` | `buildRuleCatalog(register)` — joins a rule module's checks (`{ module, partition, entries }`) with the metadata of the rule register at import, and aborts that module's import on a rule only in code, only in the register, in the wrong module, or carrying metadata in code (`layer`, `defaultSeverity`, `description`, `ref`, `tradeoff`, …); `registerFindings`, `rulesExpectedIn`, `partitionForModule` (path ⇒ rule set + run location). Imports only `ontology.js` and `rule-register.js` |
| `scripts/dmn/schema-gate.js` | `validateDecisionCoreSchema` — ajv gate for `references/decision-core-schema.json` |
| `scripts/dmn/rules.js` | `DMN_RULES`, `runDmnRules`, `dmnProfileForMode` — 19 DMN rules, 3 layers, 2 modes (17 run here, SC04/SC05 in the scenario pipeline). **Counted separately from the BPMN rule set** — see the DMN section under Rule Engine. Layer and default severity come from the register (`references/rulesets/generator-dmn/`) via `buildRuleCatalog` (`RULE_REGISTER`), not from literals in code |
| `scripts/dmn/dmn-xml.js` | `generateDmnXml`, `validateDmnXml` — DMN 1.3 XML + DMNDI via dmn-moddle, mirroring `bpmn-xml.js` |
| `scripts/dmn/import.js` | `dmnToDecisionCore(xml)` → `{ dc, report }` — DMN 1.3 XML → Decision-Core plus a structured loss report (`IM01`–`IM09`, positional paths); `report.lossless` is the one bit a caller branches on, and a failure is a shaped result, never a throw. Reads no DMNDI: Decision-Core is coordinate-free and `layout.js` recomputes the layout on every emit, so every diagram is an IM06 finding. **Consequence worth knowing: a `.dmn` this generator wrote imports as not lossless** (it also generates the `<variable>`/`<literalExpression>` ids it then reports as IM05), so `--strict` on the import CLI or on `scenarios/pipeline.js --decisions` aborts on our own output. The claimable statement is "no finding outside IM05/IM06", asserted by `roundtrip.test.js`. The CLI is `node dmn/import.js <input.dmn \| -> [output.json] [--strict]`: not-XML and not-DMN input exit with a message, `--strict` aborts on a lossy import and writes nothing, and the output passes the Decision-Core schema gate |
| `scripts/dmn/import-scope.js` | The importer's coverage table — one row per non-abstract global element in `DMN13.xsd`/`DMNDI13.xsd` (`mapped`/`reported`/`parser-blind`), nested-type coverage, XSD defaults and the `IM01`–`IM09` codes. The only exclusion list; `import-coverage.test.js` fences it against the XSDs |
| `scripts/dmn/requirement-order.js` | `requirementKey`, `orderedRequirements` — the one place a requirement's identity and emitted order are derived, so DMN XML and DRD geometry depend on the model and not on the `dc.requirements` array order (a permutation fence in `requirement-order.test.js`). Dependency-free; used by `layout.js`, `coordinates.js`, `dmn-xml.js` and `import.js` |
| `scripts/dmn/pipeline.js` | `runDmnPipeline` — Orchestrator + CLI + Public API for the DMN side, gate order schema→rules→layout→coordinates→di-check→serialisation; then the views: `svg` (the DRD) always, `markdown`/`tablesSvg`/`tablesHtml` with `doc: true` (CLI `--doc`: `.md`, `.tables.svg`, `.tables.html`) |
| `scripts/dmn/svg.js` | `generateDmnSvg` — the DRD as SVG, translating the same `coordMap` the DMNDI carries (no offset: the canvas is anchored at the origin by `coordinates.js`); shapes and markers as dmn-js 17.12.3 draws them (`pathmap.js`). Fenced against the DMNDI by `svg.test.js`, the DMN twin of `geometry contract — the two renderers agree` |
| `scripts/dmn/table.js` | `layoutDecisionTable(s)`, `layoutLiteralExpression` — the one decision-table layout (and the box for a decision decided by a literal expression) (hit policy letter/name/meaning, three-line heads "When/And/Then · label · values or type", rows, every box from text metrics). `table-text.js` (Markdown; plain text for BPMN documentation as one sentence per rule — an aligned table breaks in Camunda's proportional font), `table-svg.js` and `table-html.js` only translate it. Words: `config.json → dmn.labels[locale]` (`en`, `de`), styles: `dmn.table` |
| `scripts/cross/decision-doc.js` | `applyDecisionDocumentation(lc, decisionCores)` — runPipeline's `decisions` option (CLI `--decisions`): every `businessRuleTask` with a `decisionRef` gets its decision table in `documentation`, between `=== BEGIN generated: DMN decision …` / `=== END …` marker lines, after the author's text; every run replaces the section (import → regenerate never duplicates it). Matching is `scenarios/bridge.js` `resolveBridge` with `includeLiteralExpressions` (a literal-expression decision shows its type and FEEL text; the scenario pipeline leaves the option off, so SC02/SC03 keep their meaning); unresolved reads "Calls decision: <ref> (table not supplied)". Without `decisions` nothing changes (goldens and the output-hash fence rely on it) |
| `scripts/shared/text-layout.js` | `layoutText`, `lineWidth` — Arial advance widths and diagram-js `Text.js` line breaking, the one text measurement of both notations. `layoutText` also returns `cuts`: the words (no blank, hyphen or soft hyphen inside) it had to cut inside, each once. `generateSvg(lc, coordMap, { onCut })` hands `{ id, kind, words }` per label from the layout it draws (task and subprocess text, node, edge and group labels, text annotations, participant and lane names); `runPipeline` turns each into hint H16, after H15 in `hints` (H17 follows it), any format. The box sizes follow bpmn.io's `Text.js` and must not change. Without `wordBreaks` (the DMN renderers, which use neither the word-boundary breaker nor hyphenation) the lines are Text.js's; BPMN passes `wordBreaks: true` through `edgeLabelLayout`, so a word that fits its line is never cut inside; only a word too wide for a line is broken, at its latest break point (hyphen, soft hyphen) that fits, else cut. A soft hyphen measures zero width in both notations |
| `scripts/shared/hyphenate.js` | `hyphenationPoints(word, 'de'\|'en')` — the indices where a word may break, from a small German or English rule set plus a list of vowel-initial compound stems; not a dictionary, with known wrong points at some compound joints before a vowel (measured on neutral compound lists: 8 of 203 German and 6 of 69 English words with at least one wrong point). An author's U+00AD in the word wins inside its fragment. Called only by `bpmn/label-breaks.js`; no dependencies |
| `references/decision-core-schema.json` | Formal JSON Schema for DMN Decision-Core input |
| `rules/dmn-default-profile.json` | Default DMN profile (semantic: soundness + semantics) |
| `rules/dmn-best-practice-profile.json` | Adds the opt-in `best_practice` layer |
| `rules/custom/` | Project-specific profiles, loaded by path only — see its README |
| `scripts/shared/geometry.js` | `clipStraight`, `clipToRect` — straight-segment clip maths shared by `bpmn/coordinates.js` and `dmn/coordinates.js` (DMN's DRD draws requirement connections as unstyled straight lines, same as a BPMN Association). The orthogonal clip helpers stay in `scripts/bpmn/coordinates.js`. Also `segmentEntersBox`, `LABEL_CROSS_DEPTH_PX` — the crossing test of hint H18 (`bpmn/label-check.js` re-exports them), used by `placeNodeLabelsAvoidingFlows` so its trigger judges a crossing as H18 does — and `boxOverlap`, the size of the intersection of two boxes, used by that trigger's shape test |
| `scripts/shared/catalog.js` | `catalogErrors`, `loadCatalog`, `loadCliCatalog`, `resolveScheme`, `canonicalJson`, `catalogFingerprint`, `CatalogRejectedError`, `CATALOG_LIMITS`, `SHIPPED_SCHEMES` — the actor catalogue (`actors` of role/unit with optional `unit`, optional `scheme`) gated by `references/catalog-schema.json` (ajv strict, `additionalProperties: false`; 1 MiB / 5-level bound). `resolveScheme` maps no ref to the shipped DEMI scheme, a shipped name (`demi`, `raci`) to its file, an unknown name to `null`, an object to itself. `catalogFingerprint` is `sha256:` over the canonical JSON (sorted keys, no whitespace) of `{ actors, scheme }`. `loadCliCatalog` is the command-line intake (`--catalog` wins over the model's `catalog` field, relative to the model file). Imported by `bpmn/model-v2.js`, by `bpmn/pipeline.js` and `orchestrator.js` (`--catalog`) |
| `scripts/shared/view.js` | `assertView`, `loadView`, `loadNamedView`, `ViewRejectedError`, `VIEW_LIMITS` — a view is a small named JSON file, outside the model, that decides how it is processed (`ruleProfile`, the name of a rule profile or a rule set, `layout` switches, `derivations`, `lanes`, `hide`). Same posture as a rule profile: 64 KiB / 4-level bound, then `references/view-schema.json` (ajv strict, `additionalProperties: false` at every level), files read through `readBoundedJsonText`. Unlike a profile, a missing file **throws**. `loadNamedView` reads `views/<name>-view.json` only (shipped: `aligned-ports`, `centered-ports`, `default`, `einheiten`, `explicit-joins`, `organigramm` (nested along `partOf`, format 2.0 models only), `rollen`, `schleifen-vorwaerts` (`layout.cycleBreaking: 'depth-first'`), `systeme` (format 2.x models only), `ueberblick` (hides automatic steps, format 2.x models only), `lint-sauber` (both derivations and `layout.collapsedSubPlanes`), `seitenregel` (`layout.sideBendBudget: 1`); no `custom/`), realpath-contained, an unknown name lists the available ones |
| `scripts/shared/resource-paths.js` | `inputSchemaPath`, `promptTemplatePath` — the single place that decides where `references/` lives. **The source outranks the in-package copy.** The reverse precedence was a silent trap: `npm pack` (including the `--dry-run` the docs gate runs) leaves a copy behind, and every later edit to `references/` then had no effect while `git status` said nothing, because it is gitignored. Filenames are spelled out literally in each `join(__dirname, …)` — the docs gate parses those calls for string literals, and a variable would make it check a directory |
| `scripts/prepack-copy-references.mjs` | `prepack` lifecycle script — copies `input-schema.json`/`prompt-template.md` from repo-root `references/` into `scripts/references/` (gitignored) so the npm package ships them. npm's `files` cannot reach outside the package root, hence a copy |
| `scripts/postpack-clean-references.mjs` | `postpack` lifecycle script — removes that copy again. npm runs it after both `npm pack` and `npm pack --dry-run`, so a build artifact no longer outlives the build |
| `scripts/build-skill.mjs` | `npm run build:skill` — bundles `SKILL.md` + `references/` + the import closure of the CLIs `SKILL.md` and the bundled `references/*.md` name (`node <file>.js`; `NOT_SKILL_CLIS` — the HTTP and MCP servers — excepted) + `scripts/config.json`/`package.json` into `bpmn-generator.skill` (gitignored, rebuilt on demand); the build aborts when an entry point reaches an excluded module (`agents/`, `robustness/`, a test), and `build-skill.test.js` fences that the bundle is closed under its own imports |
| `references/input-schema.json` | Formal JSON Schema for Logic-Core input |
| `references/catalog-schema.json` | Formal JSON Schema for the actor catalogue (`actors` with `id`, `name`, optional `kind` `role`/`unit` and `unit`; optional `scheme`); the gate of `scripts/shared/catalog.js` (`catalogErrors`, ajv strict, `additionalProperties: false`) |
| `references/schemes/demi-scheme.json` | The shipped responsibility scheme `demi`: D (performs), E, M, I. The default when a catalogue names no scheme; `resolveScheme` in `scripts/shared/catalog.js` reads it; `references/` ships in the npm package |
| `references/schemes/raci-scheme.json` | The shipped responsibility scheme `raci`: R (performs), A (at most one, needs an R on the node), C (needs an R), I. Chosen with `scheme: "raci"` in a catalogue; `resolveScheme` reads it; `references/` ships in the npm package |
| `references/input-schema-v2.json` | Formal JSON Schema for format 2.x (no lanes/role, `assignments`, `systems` and `system` (2.1), `control` (2.2), catalogue refs); read by `validateModelSchema` in `schema-gate.js`, which every gate but the CLI generate path calls with `accept: ['1']` |
| `references/logic-core-schema.md` | Schema documentation (prose + examples) |
| `references/prompt-template.md` | LLM prompts + 5 enterprise few-shot patterns |
| `references/fachliches-regelwerk.md` | Rule documentation (per-rule sources, extension guide). Authoritative catalog — see this file, not duplicated counts. |
| `references/omg-compliance.md` | OMG BPMN 2.0.2 → code mapping |
| `rules/default-profile.json` | Default rule profile (all layers active) |
| `rules/strict-profile.json` | Strict profile (style warnings → errors) |
| `views/default-view.json`, `views/explicit-joins-view.json`, `views/aligned-ports-view.json`, `views/centered-ports-view.json`, `views/rollen-view.json`, `views/einheiten-view.json`, `views/organigramm-view.json`, `views/systeme-view.json`, `views/ueberblick-view.json`, `views/schleifen-vorwaerts-view.json`, `views/lint-sauber-view.json`, `views/seitenregel-view.json` | Shipped views (`default`, `explicit-joins`; `aligned-ports` sets `layout.alignParticipantPorts` to `true`, which is the default, so it is a compatibility alias whose output equals a call without a view; `centered-ports` sets it to `false`, the docking at the middle of the participant's band; `rollen` and `einheiten` set `lanes` and apply to format 2.0 models only; `organigramm` sets `lanes` to the object form `{ by: 'unit', nested: true }`, nested along `partOf`, format 2.0 models only; `systeme` sets `lanes` to `system`, one lane per system of the task, `(System nicht erhoben)` for a task without one, format 2.x models only; `ueberblick` sets `lanes` to `role` and `hide` to `{ automatic: true }`, so the automatic steps are left out of the diagram, format 2.x models only; `schleifen-vorwaerts` sets `layout.cycleBreaking` to `depth-first`, so a loop reads left to right; `lint-sauber` sets `derivations.joinGateways`, `derivations.mixedGateways` and `layout.collapsedSubPlanes`, so `bpmnlint` has nothing to report that the generator causes; `seitenregel` sets `layout.sideBendBudget` to 1, so forward flows leave right and enter left for one more bend at most); validated by `references/view-schema.json`, loaded by `scripts/shared/view.js` |

## Development

```bash
cd scripts/
npm install
npm test                                          # Jest, ES Modules; verify count with `npm test 2>&1 | tail -5`
npm run docs-gate                                 # the CI docs gate; add `-- --summary` to pass flags
node bpmn/pipeline.js ../tests/fixtures/simple-approval.json /tmp/test   # Smoke Test
node ../.github/scripts/fetch-bpmn-xsd.mjs          # once: OMG BPMN XSD for the conformance test (skips without it; CI fails)
node bench/bpmnlint-fixtures.mjs                    # bpmnlint findings on every generated fixture, as JSON (add --view=explicit-joins)
node bench/visual-diff.mjs refs master HEAD --out /tmp/vd   # where the layout changed between two refs: DI diff, metric deltas, crops (index.html, summary.md)
```

Everything runs from `scripts/` — that is where the only `package.json` lives. The docs gate
itself sits at `.github/scripts/docs-gate.mjs` and works from any directory, but invoking it by
relative path only works from the repo root; `npm run docs-gate` avoids having to think about it.

After every change: `npm test` must pass.

### Adding a New Test

1. Place fixture in `tests/fixtures/` (JSON Logic-Core)
2. Add test in `pipeline.test.js` (Jest, `import { ... } from './pipeline.js'`)
3. For golden-file tests: place `.expected.bpmn` alongside the fixture

### Adding a New Rule

1. Add the register entry `references/rulesets/<set>/rules/<ID>.json` (`references/rule-schema.json`):
   title and description in German and English, `category`, `notation`, `layer`, `severity`, `runsIn`
   (`main`, or `scenario` for a rule of the scenario pipeline), `check`, sources; list the file in that
   set's `set.json`
2. In `scripts/`, run `node rulesets/derive.mjs --write`: it writes the `bg:Rule` node of
   `references/ontology.jsonld`. Then add the check to the matching array in `scripts/bpmn/rules.js`:
   only `id`, `scope`, `check(proc, lc)`; `buildRuleCatalog` (`scripts/shared/rule-catalog.js`) takes
   `layer` and `defaultSeverity` from the register and refuses the import while the two sides disagree
3. `check` returns `{ pass: true }`, or `{ pass: false, message: '...' }` for exactly **one**
   finding, or `{ pass: false, messages: ['...', '...'] }` for **several**. `message` is taken
   verbatim as a single finding — never join several findings into one string, which is what
   `messages` is for (see `classifyResult`'s doc comment for the defect that produced this rule)
4. Update documentation in `references/fachliches-regelwerk.md`
5. Add tests in `pipeline.test.js`

### Adding a New BPMN Element

1. `references/ontology.jsonld` — add the node type (class, status, xmlTag, seeAlso). Then run `npm test`: `scripts/bpmn/ontology.test.js` names every remaining place (schema enum, shape size, icons, rendering, importers, prompt, docs). The list below is what it will name. `types.js` and both importers' type sets derive from the ontology; nothing there needs editing.
2. `layout.js` — `buildElkNode` for layout dimensions
3. `bpmn-xml.js` — XML serialization
4. `svg.js` — SVG rendering
5. `icons.js` — if icon/marker needed
6. `import.js` **and** `moddle-import.js` — BPMN XML → Logic-Core parsing (both; `moddle-import.js`
   is the primary path, `import.js` the fallback — fixing only one leaves the round trip lossy)
7. `references/omg-compliance.md` — update OMG mapping
8. `references/input-schema.json` — extend schema
9. Raise the minor `version` of the `owl:Ontology` node in `references/ontology.jsonld` and the
   `default` of both `$schemaVersion` blocks in `references/input-schema.json` (the version tests
   enforce that they agree)

### Adding a per-node field

Not the same job as adding an element, and the place this project has got wrong twice.

A field lives in **four** places, and every one of them must learn about it: `bpmn-xml.js`
`buildFlowNode` (write), `moddle-import.js` `nodeFromElement` and `import.js` `nodeFromChild`
(read back), plus the schema. Each of those three functions is deliberately **recursive** and
shared between top-level nodes and subprocess children — put the field in a caller instead of in
the function and it silently applies to one nesting level only.

The failure mode is invisible: bpmn-moddle reports attributes it does not *know*, never fields
that never arrived, so an omission produces no warning and `validation.errors` stays empty.

**So the procedure is: add the property to `references/input-schema.json` and an `rdf:Property`
with its `domain` (JSON key; `bg:allowedOn` in RDF) to `references/ontology.jsonld`, then add a row to
`OMG_NODE_FIELD_SCOPE` (or `OMG_EDGE_FIELD_SCOPE`) in `scripts/bpmn/types.js` (its `allowed` now
comes from that domain), then let `scripts/bpmn/field-fidelity.test.js` name every place you
missed.** A new field raises the minor `version` of the ontology and of both `$schemaVersion` defaults,
as a new element does. Adding the property to `references/input-schema.json` without a row fails CI naming the
property; with a row, the fence drives the field through the real pipeline and back through both
importers, for every class the row allows, at depth 0 and one level down — so a write that skipped
the child path, or a read that only one importer learned, fails with the field, the class, the
depth and the importer path in the message. The row's `roundTrip` column is the whole exclusion
list; there is no second one, so a field you cannot make round-trip is stated as `lossy`/`none`
with a reason rather than quietly skipped.

Second guard, complementary: the field-set round-trip test over
`tests/fixtures/subprocess-child-fidelity.json` (composition — several fields in one realistic
model, where the fence above is one field at a time). Extend that fixture too when the new field
can interact with a boundary event, a grandchild or a data reference.

### Docs gate

CI check (`.github/scripts/docs-gate.mjs`, wired in `.github/workflows/docs-gate.yml`) that
checks documented claims against the running code instead of trusting the prose — added after
the CHANGELOG fell six releases behind and `/api/v1/orchestrate` silently dropped a documented
response field for three commits.

1. Four **proof** checks (exit 1 on violation): the HTTP response contract vs.
   `references/api-schema.json` (ajv, validated against a real response built from each
   endpoint), numeric claims (rule counts per rule set — "N BPMN rules, M layers", "N DMN rules …", "N cross-notation rules …", counted from references/ontology.jsonld; a claim that does not name its rule set at the number fails — "N top-level scripts"
   in CLAUDE.md, DI codes in `references/api-reference.md`) vs. the actual counts, doc paths —
   proof #3: every `scripts/`-, `references/`-, `rules/`-, `tests/`-, `docs/`-, `frontend/`- or
   `.github/`-shaped path string mentioned in prose (and every `node <file>.js` CLI example)
   across README.md, CLAUDE.md, ROADMAP.md, SKILL.md, EVALUATION.md,
   `docs/bpmn-generator-pipeline.md`, `references/api-reference.md` and
   `references/fachliches-regelwerk.md` must resolve to a real file or directory, or be covered
   by the allowlist in `checkDocPaths`' `DOC_PATH_ALLOWLIST` (transient/generated paths, each
   with a reason comment) — and package integrity — every `join(__dirname, ...)` a packed file
   reads at runtime, checked against `npm pack`'s output, scoped to files reachable from
   `scripts/package.json`'s `exports`.
2. One **nudge** check (PR-only, never fails the build): if a `feat`/`fix`/`perf` commit in the
   PR's range touches `scripts/**` and `CHANGELOG.md`'s `[Unreleased]` section is untouched or
   empty, prints a ready-to-paste draft built from the commit subjects.
3. Run locally: `cd scripts && npm run docs-gate` — same directory as `npm test`. Flags need the
   npm separator: `npm run docs-gate -- --summary --base <ref> --head <ref>` (`--base`/`--head`
   also run the nudge check). From the repo root, `node .github/scripts/docs-gate.mjs` works
   directly; the gate resolves its own paths, so only the path *to* it depends on where you
   stand. Exit codes: `0` clean, `1` a proof check found a violation, `2` tooling error (never
   passes silently).
4. Own tests: `scripts/docs-gate.test.js`, exercising the exported pure(-ish) functions directly
   — see the doc comment on `checkPackageIntegrity` for why that one reads real files instead of
   synthetic fixtures.

## Common Tasks

Workflows that come up repeatedly in this codebase. Each lists the file(s) to open first and the verification command.

### Debug a wrong layout

1. Reproduce: `cd scripts && node bpmn/pipeline.js ../tests/fixtures/<fixture>.json /tmp/dbg`
2. Inspect `/tmp/dbg.svg` (browser) and `/tmp/dbg.bpmn` (text editor).
3. Open in order: `layout.js` (Elk node/edge build), `coordinates.js` (post-processing), `topology.js` (node/lane ordering).
4. For pool/lane width issues, suspect `coordinates.js` first (pool width balancing + lane-compaction logic) and `visual-refinement.js` (compaction passes).
5. For edge routing issues, suspect `coordinates.js` (`clipOrthogonal`) and `bpmn-xml.js` (waypoint emission).

### React to a golden-file failure

1. **Never blind-regenerate.** First inspect the diff:
   - `diff -u tests/fixtures/<name>.expected.bpmn /tmp/output.bpmn`
2. Decide: is the change intended (then the golden is stale and must be regenerated) or unintended (then the code is broken)?
3. Only after the diff is reviewed: regenerate via the fixture's documented procedure (typically `node bpmn/pipeline.js <fixture> <out>` and then `cp <out>.bpmn <fixture>.expected.bpmn`). The `.refined.*` goldens (visual refinement) need the `--refine --wrap` flags: `node bpmn/pipeline.js <fixture> <out>.refined --refine --wrap`.
4. Commit golden updates in their own commit, separate from code changes.

### Extend the rule engine

1. Declare the rule in the register: `references/rulesets/<set>/rules/<ID>.json`, listed in that set's `set.json`; then `node rulesets/derive.mjs --write` in `scripts/`.
2. Add its check to the matching `*_CHECKS` array of `scripts/bpmn/rules.js` (collected in `RULE_REGISTER`; `RULES` is the catalog built from it) (`id`, `scope`, `check(proc) → { pass: true } | { pass: false, message }`, and `everyLevel: true` or `checkNested` when it also judges the inside of subprocesses) — never `layer` or `defaultSeverity`.
3. Document the rule in `references/fachliches-regelwerk.md` with source citation.
4. Add a positive and a negative fixture under `tests/fixtures/` and assertions in `pipeline.test.js`.
5. Verify: `npm test -- --testPathPatterns=pipeline`.

### Choose a test fixture

- Simple sequential approval flow → `tests/fixtures/simple-approval.json`
- Multi-pool collaboration with message flows → `tests/fixtures/multi-pool-collaboration.json`
- Realistic collaboration (6 participants, 5 expanded, 3 with lanes, boundary event, black box) → `tests/fixtures/realistic-collaboration.json` — the regression guard for the whole collaboration-layout class
- Every element class at once (artifacts, associations, boundary event, black box, message flow) → `tests/fixtures/all-element-classes.json` — the geometry-contract fixture: if a class loses its coordinates, this one fails
- Subprocess (expanded) → `tests/fixtures/expanded-subprocess.json`
- Collapsed subprocesses with children (sub-planes) → `tests/fixtures/subprocess-collapsed-children.json`, `tests/fixtures/bibliothek-ausleihe-ausweis.json` (an expanded one inside, with colours), `tests/fixtures/sichten/bibliothek-ausleihe-tief.json` (nested)
- Sparse lanes (tests visual-refinement compaction) → `tests/fixtures/sparse-lanes.json`
- Realistic German business processes (the bend rule's review examples: lanes, collapsed pools, timers, loops, expanded subprocesses) → `tests/fixtures/example-*.json` (kreditantrag, bestellung-versand, urlaubsantrag, schadenmeldung, onboarding)
- Full list: `ls tests/fixtures/`.

### Regenerate the docs diagrams

The README gallery and the pipeline's own diagram are rendered from inputs under `docs/`, not from the
test fixtures, so that their names can follow the naming rules without moving goldens, output hashes
or layout baselines. Nothing compares them with fresh output: regenerate them before a release and
after a change to the layout or the renderer, then look at the SVGs.

1. Gallery: the command in `docs/screenshots/README.md` (every input there with `--strict`).
2. Pipeline diagram: `cd docs && node ../scripts/bpmn/pipeline.js bpmn-generator-pipeline.json bpmn-generator-pipeline --doc`
   — writes the `.bpmn`, the `.svg` and `docs/bpmn-generator-pipeline.md` (the element table, from
   each node's `documentation`; edit the text there, not in the `.md`). Without `--strict`: DI05 on
   three message flows cannot be avoided, because the generator pool talks to four participants.
3. Verify: `cd scripts && npm test -- --testPathPatterns=docs-examples` — the gallery inputs and the
   Logic-Core examples in `references/` pass `--strict`, the pipeline diagram fails it on DI05 only.

### Change a prompt template

1. Edit `references/prompt-template.md`. The LLM consumes this verbatim.
2. **Re-validate downstream**: any change must still produce valid Logic-Core per `references/input-schema.json`. Run a sample text through the orchestrator (`scripts/agents/modeler.js`) and check the schema-validation step passes.
3. Update the few-shot examples in the same file if the format changes — examples must be consistent with the new rules.

### Run a visual-refinement pass

1. Each pass has its own default in `scripts/config.json → visualRefinement`: `edgeLabelCollisionRepair` and `laneCompaction` on. Per call: `runPipeline(lc, { visualRefinement: true | false | { laneCompaction: true, … } })`; CLI `--refine` (all on) / `--no-refine` (all off). ELK wrapping is separate (`elkWrapping`, `--wrap`).
2. The passes are `laneCompaction`, `edgeLabelCollisionRepair`; `resolveRefinement` turns the option into per-pass switches. See `scripts/bpmn/visual-refinement.js` for the pass implementations.
3. Verify against goldens: `cd scripts && npm test -- --testPathPatterns=visual-refinement`.

### Switch the bend rule off (or tune it)

1. On by default (`config.json → layout.bendRule: true`). Per call `runPipeline(lc, { bendRule: false })`,
   CLI `--no-bend-rule` (`--bend-rule` forces it on), HTTP/MCP `"bendRule": false`; project-wide
   `layout.bendRule: false` in a file named by `BPMN_CONFIG`. Limits: `layout.bendRuleLimits` (see `scripts/bpmn/bend-rule.js`).
   `sideBendBudget` among them (view key `layout.sideBendBudget`) lets a forward flow take extra bends to leave right and enter left.
2. Verify: the layout ratchet (`cd scripts && npm test -- --testPathPatterns=layout-metrics`) — its
   `default`/`off`/`on` modes run the rule, `plain`/`plain-on` run with both switches off
   and `scripts/bpmn/bend-rule.test.js` (DI07–DI10 clean and idempotent over every fixture);
   for the budget `scripts/bpmn/bend-rule-budget.test.js`.

### Switch node labels that avoid flows off

1. On by default (`config.json → layout.nodeLabelsAvoidFlows: true`). Per call
   `runPipeline(lc, { nodeLabelsAvoidFlows: false })`, CLI `--no-label-avoidance` (`--label-avoidance`
   forces it on), HTTP/MCP `"nodeLabelsAvoidFlows": false`; project-wide `layout.nodeLabelsAvoidFlows: false`
   in a file named by `BPMN_CONFIG`.
   Independent of the bend rule; with both on, the labels follow the bend rule's routes.
2. Verify: `cd scripts && npm test -- --testPathPatterns=node-labels-avoid-flows` and the renderer-agreement
   test in `scripts/bpmn/pipeline.test.js` ("the two renderers agree on node labels", switch off and on).

### Switch the repair of flows through a foreign shape off

1. On by default (`config.json → layout.foreignShapeRepair: true`). Per call
   `runPipeline(lc, { foreignShapeRepair: false })`, CLI `--no-foreign-shape-repair`
   (`--foreign-shape-repair` forces it on), HTTP/MCP `"foreignShapeRepair": false`; project-wide
   `layout.foreignShapeRepair: false` in a file named by `BPMN_CONFIG`. It widens `reclipStuckEnds`
   (`scripts/bpmn/edge-simplify.js`, see its doc comment): a flow through a foreign shape (the DI11
   measure) is re-routed too, one crossing per shape traversed may be traded, a shared in/out port is
   given up, and a boundary event's flow may also leave on the side facing away from its host (the
   event itself stays put). It also runs `repairRemainingFlowDefects` at the end of the routing chain:
   a flow that still has a DI08, DI09 or DI11 finding there (`sequenceFlowDefects`, `di-check.js`) is
   searched once more, with artifacts as a cost instead of an obstacle and two more crossings
   allowed, and moves only to a route with fewer findings; any other flow keeps its route. When no
   route is found within the router's grid limit (`layout.orthogonalRouterMaxGridPoints`), it tries
   once more with four times that limit. With the view key `layout.reserveAttachedSpace` the second search
   also takes a boundary flow drawn along its host's edge (never onto a note it did not touch before,
   unless it has a DI finding), and flows inside expanded subprocesses. Off,
   the stuck-end pass is the plain one and the second search does not run.
2. Verify: `cd scripts && npm test -- --testPathPatterns=edge-simplify` and the `#91` block in
   `scripts/bpmn/pipeline.test.js` (`example-rechnungspruefung` clean of DI08/DI09/DI11 in every mode).

### Give collapsed subprocesses a diagram of their own

1. Off by default (`config.json → layout.collapsedSubPlanes: false`). Per call
   `runPipeline(lc, { collapsedSubPlanes: true })`, CLI `--sub-planes` (`--no-sub-planes` forces it off),
   HTTP/MCP `"collapsedSubPlanes": true`, view key `layout.collapsedSubPlanes`. `sub-planes.js` lays out the
   content of every collapsed container with children by `layoutStage`; `bpmn-xml.js` writes one more
   `BPMNDiagram` each. The main diagram and the SVG stay byte-identical. Behaviour and limits:
   `references/api-reference.md`, "Sub-planes".
2. Verify: `cd scripts && npm test -- bpmn/sub-planes`, and drill into the subprocess in bpmn.io.

### Change the participant order of a collaboration

1. Default is `poolOrder: 'auto'` — participants are stacked so that the ones exchanging messages sit
   next to each other, because a message flow spanning N positions crosses N-1 uninvolved pools and
   reads as a participation that does not exist. Expanded pools and black-box participants are
   ordered together (`orderParticipantsByMessageFlow` in `scripts/bpmn/topology.js`).
2. Keep the declared order instead: `runPipeline(lc, { poolOrder: 'declared' })`, project-wide via
   `config.json → layout.poolOrder`, or per call over MCP (`generate_bpmn`) and the HTTP API
   (`/api/v1/generate`). Switched off, nothing else changes — routing stays orthogonal, there are
   simply more crossings, and DI05 reports them.
3. Verify: `result.diagnostics.issues.filter(i => i.code === 'DI05')` — fewer is better.

### Model with a catalogue (format 2.0)

1. A 2.0 model says `"$schemaVersion": "2.0"`, has no lanes and gives each step `assignments`
   (`{ "type": "D", "actor": "<id>" }`; `D` is the performer, one per step). The actors come from a
   catalogue `{ "actors": [ { "id", "name", "kind"?, "unit"? } ] }` (`references/catalog-schema.json`),
   which the model names in `"catalog": "<path>"` (relative to the model file), or which the call
   passes: CLI `--catalog <path>` (relative to the working directory, wins over the field), library
   `runPipeline(model, { catalog })` with an object. A model may carry `actors` itself; beside a
   catalogue they replace entries by id or add new ids (H09 per replacement; `scheme` there is C13).
   The rules are in `references/logic-core-schema.md`, section Format 2.0.
2. Choose the lanes by view: `--view=rollen` (per performer) or `--view=einheiten` (per unit of the
   performer), `--view=organigramm` (per unit, nested along `partOf`), `--view=systeme` (per system of the
   task; format 2.1, `systems` in the catalogue and `system` on a task); without a lanes view a 2.0
   model gets role lanes. `--optimize`, `--dot` and `--drill-down` are refused for 2.0; `--doc` works.
3. Verify: `cd scripts && node bpmn/pipeline.js ../tests/fixtures-v2/bestellung.json /tmp/s --view=rollen --strict`
   exits 0 and `/tmp/s.bpmn` has three lanes; `npm test -- --testPathPatterns=model-v2` covers the rule.
   MCP and HTTP read 2.0 with the catalogue as an embedded `catalog` object (never a path), the
   orchestrator skips the Modeler's refine and amend for it; redesign and scenarios refuse 2.0
   (F03, `FORMAT_V2_NOT_ACCEPTED`).

### Translate a 1.x model

1. `cd scripts && node bpmn/migrate.js <model.json> [<base>] [--catalog <path>] [--drop-unsupported]` writes
   `<base>.json` (format 2.0, 2.1 with systems or data, 2.2 with a marked approval), `<base>.catalog.json` (the new actors, systems and data) and `<base>.migrate-report.json`; the
   default base is `<input basename>.v2` in the working directory. Exit 2 means refused (MG01 or MG02, the
   report only is written); `--force` overwrites existing output but never the input or the given catalogue.
   Flags and exit codes: `references/cli.md`, section migrate; mapping: `references/logic-core-schema.md`.
2. Read the report: H07 (check each new actor's kind), MG03 (role differs from lane), MG04 (an event or
   gateway moved by the inheritance rule), MG05, MG06, MG07, MG08 (a `system` text became a catalogue
   system; the model is then "2.1"), MG09 (a data node became a data item) and MG10 (a data node linked to
   no activity, not drawn). A `system` off a task and data links to non-activities are MG02: refused
   unless `--drop-unsupported`. All 33 1.x fixtures translate without the flag.
3. Verify: `node bpmn/pipeline.js <base>.json <out> --view=rollen --strict` (declare `language` in the
   1.x input first if its names are not German); `npm test -- --testPathPatterns=migrate` covers the translator
   and the 33 1.x fixtures (`tests/bench/migrate-fixtures.json`). Under `einheiten` a migrated top-level
   lane's actor has no `unit`: its nodes land in "(Einheit nicht erhoben)" (expected). The lanes view on
   a 1.x model is a view error that names `node bpmn/migrate.js`.

### Model an organigram (format 2.0)

1. Give units a `partOf` (the parent unit) in the catalogue; roles name their unit with `unit`, a
   role has no `partOf`. A cycle is C07. An actor without `kind` that another actor names as `unit`
   or `partOf`, or that has a `partOf` of its own, counts as a unit.
2. Choose `--view=organigramm` (nested lanes along the tree; a unit with sub-units and steps of its
   own gets the child lane `L.<process>.<unit>._own`; placeholders follow the tree) or write a view
   with `"lanes": { "by": "unit", "level": 2 }` (level counts from the top, shallower units keep
   their lane; add `"nested": true` to nest).
3. Verify: `cd scripts && node bpmn/pipeline.js ../tests/fixtures-v2/organigramm.json /tmp/o --view=organigramm --strict`
   exits 0; the rules are in `references/logic-core-schema.md`, section Format 2.0.

### Choose or write a view

1. A view is a named file in `views/` (`references/view-schema.json`), outside the model. Choose one
   per call: CLI `--view=explicit-joins` (a value that is not a view name is read as a path), MCP
   `"view"` on `generate_bpmn`/`validate_bpmn`/`orchestrate_bpmn` (a shipped name or an inline object without `ruleProfile`), library
   `runPipeline(lc, { view })` with a path (resolved against the working directory, e.g. from
   `scripts/`: `'../views/explicit-joins-view.json'`) or an inline object, not a bare name, and HTTP
   `"view"` as an inline object (no `ruleProfile` in it; the request's own field applies). Precedence:
   explicit option → view → `scripts/config.json`.
2. Write one: copy `views/default-view.json`, set a new `view` name (`^[a-z0-9][a-z0-9-]{0,63}$`) and
   only the keys you need. Unknown keys are refused. `derivations.joinGateways` and
   `derivations.mixedGateways` (in `lint-sauber`) derive gateways (see README, [Views](README.md#views)).
3. Verify: `node bpmn/pipeline.js input.json out --view=explicit-joins` prints one `ℹ [H01]` line per
   derived gateway (`elements: [gatewayId, targetId, flowId]`), and `cd scripts && npm test -- --testPathPatterns=views-roundtrip` checks the
   round trip over every example model.

### Adding a naming language

A language is one data file plus the registration of its path; the judges are shared by word order.

1. Write `references/naming/<tag>.json` (primary subtag, two or three lower-case letters) against
   `references/naming-schema.json`: `wordOrder` `verb-first` or `verb-last` picks `verbFirst` or
   `verbLast`, then the word lists, `eventMarkers`, `examples` and `sources`; also the optional
   `purpose` and `listNotes` (why each list exists; documentation only, read by no rule; the
   overlay has neither; every claim must hold against the judge code). Word lists are sorted
   ascending by `foldWord`, ties by the raw string (`lexicon-data.test.js` fences it).
2. `scripts/shared/resource-paths.js`: a `naming<Tag>Path()` function through `resolveWithFallback`
   (source path and packaged path).
3. `scripts/prepack-copy-references.mjs`: add `naming/<tag>.json` to `FILES`.
4. `scripts/shared/langpacks.js`: add the language to `NAMING_LANGUAGES`. That registers it for
   `namingFor`, `checkNamingOverlay` and the overlay's language check at once.
5. Add the file to the packed-file lists of `scripts/docs-gate.test.js` and `scripts/build-skill.test.js`,
   cases to `lexicon-data.test.js` and a strategy test (see `verb-first.test.js`) and the language in
   the `references/modeling-guide.md` table. `tests/fixtures/rules-characterization/fixture-languages.json`
   maps each example fixture to its language and is a pinned test input: do not edit it for a new language. A word-order that neither judge covers needs a new strategy
   module and a line in `BUILDERS` of `naming/index.js`.

A label a list does not know is not a reason to change the data file for one site: `BPMN_NAMING` adds
it without a code change (README, "Naming languages").

### Run a robustness benchmark

1. Synthetic-data run: `cd scripts/robustness && node cli.js run --target=lc-json`.
2. Multi-target run: `node cli.js run --target=both` (LC-JSON + DOT paths through the LLM).
3. MaD subset validation: `node cli.js mad-check` — requires `tests/fixtures/mad-subset/` to exist
   first (one-time curation step, see `scripts/robustness/README.md`); `tests/fixtures/mad-subset-test/`
   alone is not enough.
4. Reports land in `tests/robustness-reports/` (gitignored — share by attaching).

### Measure extraction quality (text → model through the LLM path)

1. `cd scripts && node robustness/extraction-eval.js --api-url URL --model MODEL [--api-key KEY]
   [--timeout s] [--retries n] [--extra-body '<json>'] --output /tmp/xeval` — every case of
   `tests/fixtures/extraction-cases/` (`{ id, text, reference }`) through `orchestrate()`, compared
   with its reference fixture (`robustness/reference-compare.js`); writes `.md` and `.json` (with
   every raw LLM answer).
2. Read recall/precision and the findings (empty lane, step only inside a subprocess, duplicate
   step, black box vs. expanded pool). Thresholds: `robustness/config.json → extractionQuality`.
3. A new case: add `{ "id", "text", "reference": "<fixture>.json" | null }` to that directory;
   optional `expect.lanes` (lanes the text calls for, without a reference) and `notInText` (reference
   steps the text does not describe). `--runs <n>` for mean and range over several runs.

## Rule Engine

Rules, their titles, descriptions, sources, layers, default severities and run locations live in the
rule register `references/rulesets/`; the rule and layer nodes of `references/ontology.jsonld` are
derived from it. The code holds only each rule's `id`, `scope` and `check`; an entry that carries `description`,
`ref`, `tradeoff`, `layer` or `defaultSeverity` makes the import fail. Four rule sets — one per
notation, one across notations and `controls` — and every count below is per rule set.

### BPMN rule set — 42 BPMN rules, 5 layers

| Layer | Default Severity | Rules | Focus |
|-------|-----------------|-------|-------|
| Soundness | ERROR | S01-S17 | Structural correctness (OMG compliance) |
| Style | WARNING | M01-M13 (M05 and M06 only under a declared `language`) | Readability (Bruce Silver Method & Style) |
| Pragmatics | INFO | P01-P03 | Complexity metrics |
| Workflow-Net | ERROR/WARNING | WF01-WF03 (opt-in); SC01, SC06 (scenario pipeline) | Petri-Net soundness |
| Optimization | ADVISORY | O01-O04 | Redesign advisories — `optimize`/`soll` mode only (opt-in); Reijers 2005 + BABOK Lean. Emits `validation.advisories` + `metrics.optimization` |

Profiles in `rules/*.json` override severities or disable layers. Mode: `document` (default, faithful IST) vs. `optimize`/`soll` (enables the Optimization layer). See `scripts/bpmn/optimize.js`. A profile entry its rule set cannot honour — an unknown rule id or layer, an override of a scenario rule, a profile file that does not exist — is reported as a `⚠ rule profile …` warning on stderr by the runner; an unknown severity, or `ADVISORY` on a BPMN rule outside the optimization layer, refuses the profile; a profile file that is not JSON aborts, naming file, line and column.

### DMN rule set — 19 DMN rules, 3 layers

`scripts/dmn/rules.js` runs 17 of them against Decision-Core, not Logic-Core; SC04/SC05 run in the
scenario pipeline:

| Layer | Default severity | Rules | Focus |
|-------|-----------------|-------|-------|
| soundness | ERROR | D01–D05, D09–D11 | Graph, table shape, DMN 1.3 conformance |
| semantics | WARNING | D06–D08; SC04, SC05 (scenario pipeline) | Points at something demonstrably wrong |
| best_practice | WARNING | B01–B06 | Readability and method (opt-in) |

Two modes, mirroring `document`/`optimize`: **`semantic`** (default — does it hold together) and
**`best-practice`** (adds the third layer). `runDmnRules(dc, { mode, profile, config })`. A profile
is more specific than a mode, so an explicit `enabled` in a profile wins. Profiles:
`rules/dmn-default-profile.json`, `rules/dmn-best-practice-profile.json`, and project-specific ones
under `rules/custom/` — **loaded by path, never scanned**, so dropping a file in cannot change
behaviour silently. Thresholds are parameters in the rule register; `BPMN_CONFIG` (block `dmn`) and
rule sets override them.

### Controls rule set — 1 controls rule, 1 layer

| Layer | Default severity | Rules | Focus |
|-------|-----------------|-------|-------|
| controls | WARNING | K01 | Whoever approves (`control` on a step) has not performed what the approval secures; on by default |

K01 judges BPMN models and runs in `runRules` with the BPMN rules (`scripts/bpmn/controls.js`), but it counts
in its own set: `off: ["controls"]` in a rule set or `layers.controls.enabled: false` in a profile switches it off.

### Cross-notation rule set — 2 cross-notation rules, 1 layer

| Layer | Default severity | Rules | Focus |
|-------|-----------------|-------|-------|
| consistency | WARNING | SC02, SC03 | A BPMN `decisionRef` that resolves to no DMN decision, or to more than one |

SC01–SC06 run only in the scenario pipeline (`scripts/scenarios/pipeline.js`), which takes a
rule set (`rules`) but no rule profile — a profile cannot switch them (see Known Limitations).

Every rule-count claim in the docs names its rule set right at the number — "42 BPMN rules, 5
layers", "19 DMN rules, 3 layers", "2 cross-notation rules, 1 layer",
"1 controls rule, 1 layer" (German: "42 BPMN-Regeln in 5
Schichten"). The docs gate counts each rule set from `references/ontology.jsonld` and fails a claim
that does not name its rule set there: a sentence a reader cannot attribute is the ambiguity worth
failing on.

## Conventions

- ES Modules (`import`/`export`) — no CommonJS
- Node `>=20` (declared in `package.json` `engines`; CI tests 20 and 22)
- Runtime deps (6): `elkjs`, `bpmn-moddle`, `dmn-moddle`, `@modelcontextprotocol/sdk`, `ajv`, `ajv-formats`; plus one optional renderer, `@resvg/resvg-wasm`, loaded only with `--png`. Dev deps: `jest`, `@jest/globals`, `bpmn-auto-layout`, `bpmnlint` (pinned to exactly 12.2.0, no plugin; read only by `scripts/bench/bpmnlint-fixtures.mjs`). No new deps without prior discussion.
- Config in `config.json`, not hardcoded
- Functions are pure (no global state except `CFG`)
- IDs in Logic-Core: `^[a-zA-Z_][a-zA-Z0-9_-]*$`
- XML escaping via `esc()` from `utils.js`
- Coordinates in the internal `coordMap` contract (`{ coords, laneCoords, poolCoords, edgeCoords, edgeLabels, nodeLabels }`, and its DMN analogue) are always `{ x, y, w, h }` — **`w`/`h`, not `width`/`height`**. Only the emitted DI attributes (`dc:Bounds`) use `width`/`height`; `bpmn-xml.js` and `svg.js` translate on the way out.

### Security defaults (HTTP API + MCP)

- `HOST` env var: the address the HTTP server binds to, default `127.0.0.1` (this host only); `HOST=0.0.0.0` is the operator's explicit choice to listen on the network. The bound address is logged at start.
- `BPMN_API_KEY` env var: required in production (`NODE_ENV=production`), optional in dev. Startup fails if production + missing key.
- `AUDIT_LOG_PATH` env var: where the audit JSONL is written. Default `<os.tmpdir>/bpmn-generator/audit/bpmn-generator.jsonl`.
- `DEAD_LETTER_PATH` env var: where failed webhook deliveries are written. Default `<os.tmpdir>/bpmn-generator/dead-letter/`. Files are named `<uuid>.json` by the server (created with `wx`, path asserted inside the directory) — never from `correlationId`, which the HTTP entry accepts only as `^[A-Za-z0-9_-]{1,64}$`.
- SSRF: every outbound request to a client-supplied URL goes through `scripts/shared/outbound-url.js` — http/https only, no credentials, `localhost` names refused, every resolved address checked against the IPv4/IPv6 special-purpose ranges (IPv6 forms embedding an IPv4 address checked as that address), the connection pinned to the checked addresses (`pinnedRequest`), redirects never followed. Never call `fetch` on a client-supplied URL directly.
- `LLM_EXTRA_BODY` env var: a JSON object of extra request fields for the server's own LLM endpoint (e.g. `chat_template_kwargs.enable_thinking: false`); operator-only — a client's `llmConfig` cannot carry extra fields. Every LLM call retries a transport error or a 408/429/5xx with backoff (`config.json → llm.retry`, `createLlmProvider`'s `retry`), honouring Retry-After up to `retryAfterMaxMs`, so one call can take up to `(retries + 1) × timeout` plus the waits.
- `BPMN_NAMING` env var: a JSON file that adds to or removes from the naming word lists; set by the operator, never by a request. A regular file of at most 256 KiB that passes `references/naming-schema.json` (`$defs/Overlay`). `http-server.js` and `mcp-bpmn-server.js` load it for every registered language at start (`checkNamingOverlay`) and exit 1 naming the path when it is broken; the file is read once per process, so a change needs a restart, and a `NamingDataError` at request time (only in a process that did not run the start check, such as an embedding library caller) (also one wrapped by the orchestrator, found through `cause`) is a `500` `naming data unavailable` (MCP: a tool error with that text), the path only on stderr and `naming_data_error` in the audit log. A failure the orchestrator survives (an amendment or the compliance gate; `history` and `compliance.errors` of the result) carries the same fixed text (`NamingDataError.publicMessage`, found by `publicNamingMessage(err)` in `naming/index.js`), the detail goes to stderr.
- `LLM_BASE_URL_ALLOWLIST` env var: comma-separated origins a client may name as `llmConfig.baseUrl`; empty (default) = a client `baseUrl` is a `400`. Allowlisted URLs still pass the validator above. Without `baseUrl` the server's endpoint (`OPENAI_BASE_URL`) is used. Provider failures are `502 llm_error`; the upstream body is never returned to a client.
- Client strings into the audit log or a response go through `boundText` (`scripts/shared/safe-text.js`): 128 characters for identifiers, 500 for messages, control/format characters escaped. Telemetry `details` above 8 KiB is a `400`. A non-object JSON body is a `400`.
- Schema-strict gate: every Logic-Core input at the HTTP entry and on every MCP tool that takes one (`generate_bpmn`, `validate_bpmn`, `orchestrate_bpmn`) passes through `scripts/bpmn/schema-gate.js` (ajv draft-2020-12) before reaching the pipeline. LLM output is never trusted raw: in `scripts/orchestrator.js` every Modeler output (extract, refine, amend) passes the gate (`gatedModelerCall`), a rejected one gets `maxSchemaRepairs` (default 1) repair attempts through the refinement prompt, and a refinement or amendment still invalid is dropped for the last valid model. The JSON examples of `references/prompt-template.md` are fenced against the schema (`scripts/agents/prompt-examples.test.js`). The per-call layout options — `visualRefinement`, `bendRule`, `nodeLabelsAvoidFlows` — pass `validateLayoutOptions` (same module; schemas mirrored in `references/api-schema.json` `$defs`, fenced by tests) on `/api/v1/generate`, `/api/v1/orchestrate` (before any LLM or callback work), `generate_bpmn` and `orchestrate_bpmn`; an invalid value is a `400 schema_error` resp. `{ status: 'schema_error' }`. `/api/v1/validate` and `validate_bpmn` take none of them.
- Rule profiles: every profile (inline, by name, or from a file) passes `references/rule-profile-schema.json` (ajv strict) after a size/depth bound (64 KiB, 4 levels, a walk that stops at the limit). HTTP (untrusted) takes an inline object only (a string is a `400 profile_error`, no file is read) and refuses a profile that disables the soundness layer or sets a soundness rule below its ontology default severity — it may only raise one. MCP is a trusted local user like the CLI and may relax soundness, but its arguments come from an LLM, so it takes a profile *name* only, resolved inside the repository's `rules/` (`rulesDirPath` in `resource-paths.js`; none in an npm install, where names are refused). Profile files must be regular files of at most 256 KiB, opened non-blocking. Messages: client tokens through `quoteForMessage`, at most 20 warnings, no file content, no server path to a remote caller.
- Rule sets: the same posture, `scripts/shared/rule-sets.js`. HTTP takes an inline object only and reads no file: `extends` names shipped sets only, `namePattern` (a regular expression without a time limit) and the parameter `maxStates` of WF03 are refused. MCP takes a *name* only, searched in the shipped sets and the folders of the start (`--rules-dir=`, `BPMN_RULESETS`). Both resolve the set at the edge and pass `rulesChannel` on; never resolve a set of a remote caller on the channel `library`. Texts of a set (templates, list names, labels, ids) are bounded by schema and go through `quoteForMessage` or `boundText`; what its data rules write out is capped (`DATA_FINDINGS`). No channel can weaken the soundness layer.
- `/api/v1/chat` takes only `user` and `assistant` messages with string `content`, at most 50 of at most 20 000 characters (`chatMessagesError`, `scripts/agents/chat.js`, also enforced by `chatAgent`), else `400` before any LLM call; only `role` and `content` are forwarded, after the server's own system prompt.
- Body size cap: 10 MB. Rate limit: 30 req/min per client, keyed on the socket address, or with `TRUST_PROXY_HOPS=<n>` on the address the outermost of `n` trusted proxies recorded in `X-Forwarded-For` (a shorter chain falls back to the socket address; set it only when the server is reachable exclusively through those proxies, since a direct client controls the header); expired buckets are evicted. The API key is compared in constant time. All in `scripts/http-server.js`.

See `SECURITY.md` for the threat model and deployment guidance.

## Do NOT

Anti-patterns that have caused real problems in this codebase. Each rule has a reason; understand it before deciding the rule does not apply.

- **No `require()` or CommonJS.** This is an ES-Modules project (`"type": "module"`). A single `require()` breaks everything downstream. If a CommonJS-only dep is unavoidable, use dynamic `import()` with explicit interop wrapping.
- **No new runtime dependencies without prior discussion.** Current deps: `elkjs`, `bpmn-moddle`, `dmn-moddle`, `@modelcontextprotocol/sdk`, `ajv`, `ajv-formats`, and the optional `@resvg/resvg-wasm` (SVG to PNG for `--png`: one package with no dependencies and no install scripts, wasm, skipped by `--omit=optional`). `ajv` + `ajv-formats` were added in v3.3 for the JSON Schema strict-gate; `dmn-moddle` added for DMN 1.3 XML serialisation — decided before it was added, its three transitive dependencies identical to already-installed `bpmn-moddle`'s. Each was a deliberate choice. Adding another widens the threat surface and the supply-chain risk — propose it before installing.
- **Never compute geometry in a renderer.** If `svg.js` or `bpmn-xml.js` needs a coordinate that is not in `coordMap`, the fix is to add it to `coordMap` — not to compute it locally. Computing it locally means computing it twice, and the two copies drift silently because nobody compares the SVG against the DI. This produced three separate defects: the lane header strip, message flow routes (SVG drew a dog-leg while the DI carried a diagonal cutting through a pool), and association endpoints. The guard is the test `geometry contract — the two renderers agree`.
- **Do not use `elk.partitioning` for lanes.** In `elk.layered` a partition is a group of **layers** along the flow direction, not a horizontal band. Setting partition = lane index forces every node of the first lane before every node of the second, so a lane that acts mid-process gets pushed past the end event and its outgoing flow runs backwards. Lanes own the y axis (`coordinates.js` §5.0a), ELK owns x. This was live for a long time and produced semantically misleading diagrams that every rule called green.
- **A green validation says nothing about the layout.** The rule engine never sees a coordinate. Any change to `layout.js`, `coordinates.js` or `visual-refinement.js` must be checked against `result.diagnostics` (`di-check.js`), not just against `validation.errors`.
- **No blind golden-file regeneration.** When a `.expected.bpmn` or `.expected.svg` test fails, inspect the diff first. The test is the alarm — silencing it without understanding is how real regressions enter master.
- **No LLM output downstream without schema validation.** Any path that lets `references/input-schema.json` be bypassed is a bug. The pipeline assumes well-formed Logic-Core; an LLM that emits malformed JSON should be caught at the gate, not crash at `layout.js`.
- **No hard-coded constants where `config.json` applies.** Shapes, colors, spacing, font metrics all live in `scripts/config.json` and are loaded via `utils.js → CFG`. Hard-coding bypasses profile customization and tests.
- **No `git add .` or `git add -A`.** Always stage specific paths. The repo has `audit/`, `dead-letter/`, `tests/robustness-reports/` that produce artifacts which must not be committed.
- **No amending of published commits.** Once a commit is pushed (especially to `master`), amend rewrites history that others may have pulled. Make a new commit; the history stays honest.
- **No skipping pre-commit hooks (`--no-verify`).** Hooks exist for a reason. If a hook fails, fix the underlying issue. The exception is when the user explicitly asks for `--no-verify` for a specific commit.

## CLI

```bash
# Standard: JSON → BPMN + SVG
node bpmn/pipeline.js input.json output-basename

# Stdin:
cat input.json | node bpmn/pipeline.js - output

# With DOT export:
node bpmn/pipeline.js input.json output --dot

# DOT → Logic-Core JSON:
node bpmn/pipeline.js graph.dot output --import-dot

# BPMN → Logic-Core (Round-Trip):
node bpmn/import.js existing.bpmn extracted.json

# With documentation export:
node bpmn/pipeline.js input.json output --doc

# Abort (no files written) on any unresolved warning — rule engine, DI, NC, or serialization:
node bpmn/pipeline.js input.json output --strict

# Enable the opt-in Optimization Advisory layer (soll/optimize mode):
node bpmn/pipeline.js input.json output --optimize

# Switch every refinement pass on (label repair and lane compaction already are by default;
# --no-refine switches all off, the two flags are mutually exclusive):
node bpmn/pipeline.js input.json output --refine

# Wrap long chains into rows (ELK MULTI_EDGE, > 20 nodes; off by default, independent of --refine):
node bpmn/pipeline.js input.json output --wrap

# Bend rule / node labels that avoid flows / repair of flows through a foreign shape are on by
# default; switch any off for this call (--bend-rule / --label-avoidance / --foreign-shape-repair
# force it on over a project config; each pair is mutually exclusive):
node bpmn/pipeline.js input.json output --no-bend-rule --no-label-avoidance --no-foreign-shape-repair

# A diagram of its own for the content of every collapsed subprocess (off by default):
node bpmn/pipeline.js input.json output --sub-planes

# Views: a name in views/ or a path to a view file; the explicit options above still win over it.
# explicit-joins adds a join gateway in front of every node with two or more incoming flows (hint H01):
node bpmn/pipeline.js input.json output --view=explicit-joins

# Format 2.0 (read by the CLI, the library, MCP and HTTP): lanes per performer, per unit or nested along partOf,
# the catalogue from --catalog (relative to the working directory) or the model's "catalog" field:
node bpmn/pipeline.js input.json output --view=rollen --catalog catalog.json
node bpmn/pipeline.js input.json output --view=einheiten
node bpmn/pipeline.js ../tests/fixtures-v2/organigramm.json output --view=organigramm

# Project-wide config override (merged over scripts/config.json, one level deep):
BPMN_CONFIG=my-config.json node bpmn/pipeline.js input.json output

# Judge by a rule set (a name from the shipped sets or a --rules-dir=, or a path to a set.json):
node bpmn/pipeline.js input.json output --rules-dir=my-sets --rules=my-set

# Start MCP server (optional: folders with rule sets, a default set):
node mcp-bpmn-server.js
node mcp-bpmn-server.js --rules-dir=my-sets --default-rules=my-set
```

DMN (mirrors the BPMN CLI's idiom):
```bash
# JSON → DMN 1.3 XML + DRD SVG
node dmn/pipeline.js input.json output-basename

# Stdin:
cat input.json | node dmn/pipeline.js - output

# Abort (no files written) on any unresolved warning:
node dmn/pipeline.js input.json output --strict

# Enable the opt-in best_practice rule layer:
node dmn/pipeline.js input.json output --best-practice

# Also write the decision tables: output.md, output.tables.svg, output.tables.html
node dmn/pipeline.js input.json output --doc

# A Business Rule Task's decision table into its BPMN documentation (JSON or .dmn, by content):
node bpmn/pipeline.js process.json output --decisions table.dmn,other.json

# DMN 1.3 XML -> Decision-Core JSON, with a loss report on stderr
node dmn/import.js input.dmn output.json

# Stdin; abort (nothing written) when the import is not lossless
cat input.dmn | node dmn/import.js - output.json --strict

# Scenarios accept DMN files directly (routed by content, not extension)
node scenarios/pipeline.js input.json --decisions table.dmn
```

## Known Limitations

- `--wrap` (`layout.elkWrapping: 'auto'`, threshold 20 nodes) with lanes is accepted but the result is a
  staircase: the laned pool is one flat ELK graph, so the wrapped rows are not aligned to lane bands, and the
  lane bands are rebuilt afterwards from the y spans of their nodes. Each band grows to span several
  rows and the rows shift right and down like a staircase, each lane band growing to span all rows. Nothing
  warns; leave `--wrap` off for a model with lanes (a format 2.x model included, its lanes come from the view).
- DMN views: the DRD SVG clips requirement edges at a shape's bounding box (as the DMNDI does), so
  an edge to a knowledge source or BKM ends at the box, not the wavy/clipped outline; decision tables
  are drawn rule-as-row only (`preferredOrientation` is carried in the XML, not honoured by the
  table views); the table SVG measures text with Arial widths — a browser without Arial may wrap a
  cell differently from the computed box. The BPMN documentation section is written only when
  `decisions` is given (CLI `--decisions`). Under Jest, elkjs mis-lays-out a graph whose objects
  come from `structuredClone` (another realm) — clone Logic-Core with JSON, never structuredClone;
  reproduction skipped by design in `scripts/bpmn/elk-realm.test.js`
- Layout, tracked individually: `boundary-event-shapes` still has one sequence-flow crossing
  between boundary-event shapes (#71); a message-flow jog keeps clearance from shapes only, not
  from groups or labels (#72); a sequence flow can run through another edge's label (#73; hint H18 reports it, nothing moves the label); with
  lane compaction (default) lane content is not re-centred in its band (#74); `compactLanes` skips a
  process with nested lanes (a lane with `children`): its bands tile but keep their uncompacted
  height, and the flows compaction would re-route keep their route — the re-route takes only
  flows compaction bent, so there is nothing for it to take; the bend rule's own condition for
  nested lanes (`bend-rule.js`) keeps a flow off the leg of the flow it meets at a node, and with
  the bend rule off both flat and nested processes keep the routes `coordinates.js` gives (#75); the orthogonal router can produce a U-turn (#76); participant
  ordering is heuristic above 8 participants (#77); layout time roughly doubles on large models
  (122 nodes: ~2x) because of the crossing guard and the router (#78)
- Hint H18 sees the external labels only (events, gateways, data objects and stores, sequence and
  message flows): a flow through a task's text, a participant or lane name, a text annotation or an
  association route is not checked, and case (b) weighs an edge label against shapes, not against
  node labels. It reports and moves nothing; the label placement itself is unchanged
  (`placeNodeLabelsAvoidingFlows` still reacts only to a node's own flows).
- A label or leg the fallback cannot move stays on a lane separator, and nothing reports it:
  `placeEdgeLabel` keeps its first pick when no other spot is clear of route, separators and shapes,
  and `keepOffLaneLines`/`rerouteAfterCompaction` refuse a move that would add a crossing; only the
  bench (`labelLaneLine`, `hug`) counts these. Two later passes can also put a leg back on a
  separator after `keepOffLaneLines` ran: the second `reclipStuckEnds` (it routes through
  `orthogonal-router.js`, which knows nothing of lane lines) and `repairCrossings` on edges that
  were not in `rerouteAfterCompaction`'s affected set. No fixture shows it today (`hug` is 0)
- `repairMessageFlowLabels` (#88) leaves a message-flow label where it is when no spot beside its
  own segments within `layout.messageFlowLabelMaxMovePx` is clear and growing the participant gap
  (up to `layout.messageFlowLabelMaxGapGrowthPx`) does not help — never worse than without it, and
  nothing reports such a label; only the bench counts them (`labelLabel`, `labelNode`,
  `labelOwnEdge`; no fixture has one). Its second phase leaves a label ambiguous — another message
  flow nearer than `layout.messageFlowLabelForeignClearancePx` — when no spot beside its own
  segments is that far from every other message flow: a label whose flow shares its whole route
  with another flow (a request and its reply straight between the same two shapes, two flows at
  the middle of one black-box participant; `example-schadenmeldung` mf324 with
  `layout.alignParticipantPorts` off), and with `layout.alignParticipantPorts` on (the default) a
  label between ports closer together than it is wide (#113; `example-schadenmeldung` mf321).
  Nothing reports it and no bench measure counts it. It moves message-flow labels only: a sequence-flow label a
  message flow runs through stays (the bend rule's label refresh does not see message flows either,
  see below). A grown gap lengthens the legs of message flows that share a port column, and with
  them the collinear overlap they already had (bench `overlapLen`). Edge labels still break a word
  longer than 90 px mid-word ("Unterlagenanford/erung") when the label has no language or soft hyphen: bpmn-js lays an
  external label out at 90 px when its text is edited, and `edgeLabelLayout` mirrors that layout so the lines
  survive an edit. On import bpmn-js breaks the lines at the `BPMNLabel` width (`labelBounds`: the text
  width rounded up plus 1 px for one line, the 90 px wrap width for several), so it cuts such a word
  where the SVG does
- The bend rule's message-flow guard (`layout.bendRule`) models a message flow as its single
  centre line at a message-flow node, above or below it. `routeMessageFlows` runs later and fans several
  flows at one node out by `MESSAGE_FLOW_FAN` px either side of that line; the guard does not model the
  offsets, so a bend-rule route can still end up within the fan of a message flow
- The bend rule's label refresh places a re-routed flow's label off other sequence flows and
  associations only: message flows are routed after it, so the label can still land on one. Its
  guard does not count other flows' edge labels either, so a new route can run through a label that
  did not move (the class of #73). No check reports either
- "Output with `layout.bendRule`, `layout.nodeLabelsAvoidFlows`, `layout.foreignShapeRepair` and `layout.messageFlowLabelRepair` explicitly off does not change unnoticed" is fenced by
  SHA-256 hashes of BPMN XML and SVG per top-level fixture × four modes against current master's output
  (no longer the output from before the bend rule: #91 moved `realistic-collaboration`'s boundary event, which no switch restores)
  (`tests/bench/default-output-hashes.json`, written by `node bench/output-hashes.mjs`, compared by
  `scripts/bench/output-hashes.test.js`); regenerate it only for an intended change of the default output
- "The default output with the layout switches as they ship does not change unnoticed" is fenced the same way, over the
  same fixtures and modes, without forcing any switch (`tests/bench/shipped-output-hashes.json`, written by
  `node bench/shipped-output-hashes.mjs`, compared by `scripts/bench/shipped-output-hashes.test.js`; first written on
  v4.0.0). It is the fence for a repair in a pass a switch turns on (`snapGatewayTips`, the bend rule, the
  foreign-shape branch of `reclipStuckEnds`), which the switches-off fence cannot see; regenerate it only for an
  intended change of the default output
- Each view listed in `VIEW_NAMES` (`default`, `schleifen-vorwaerts`, `lint-sauber` and `seitenregel`) is pinned the same way per top-level fixture
  (`tests/bench/view-output-hashes.json`, written by `node bench/view-output-hashes.mjs`, compared by
  `scripts/bench/view-output-hashes.test.js`); regenerate it only for an intended change of a view's output
- The stage matrix (`npm run bench:stages`, `scripts/bench/stage-matrix.mjs`) generates wide parallel stages the way a
  downstream adapter draws them (`tests/support/stage-builder.mjs`, neutral lending domain; no fixture files), 23
  shapes: 21 pooled (P) and as a system view with lanes (S), two pooled only, one also as 1.x (E). Each runs with the
  adapter's view of today (`baseline`) and with an acceptance view that uses the view keys new in 4.1.0
  (`layout.reserveAttachedSpace`, `lanes.mergeLane`; `acceptance`).
  S runs with a third view as well, `mergeLane` (`lanes: { by: 'system', mergeLane: 'predecessors' }` alone).
  Every cell runs in a child process with a 120 s limit and records its DI findings, the `--strict` count
  (`strictFindings`) and its run time against `tests/bench/stage-matrix-baseline.json` (first written on v4.0.0;
  `--write-baseline` rewrites the cells run; `--shape=`, `--variant=`, `--view=` select). `stage-matrix.test.js`
  compares Z (P, S), M14 (P, E) and M10 (P), and M2 and M10 (S) with `mergeLane`, in the normal suite, findings exactly, run time as a report; a layout
  repair should show only removals there
- A second opinion on the generated XML: `scripts/bench/bpmnlint-fixtures.mjs` generates every top-level fixture and
  every `tests/fixtures-v2` model in process and lints it with `bpmnlint` (`bpmnlint:recommended`, a fresh linter per
  document), printing the findings as JSON (`node bench/bpmnlint-fixtures.mjs [--view=<name> | --inline-view=<json>] [--model=<path>] [<model> ...]`, a v2
  model is named `v2/<basename>`, a model given by `--model` is `extra/<basename>`). `scripts/bench/bpmnlint-fixtures.test.js` runs it in a child process without a view
  and under `explicit-joins` and `lint-sauber` (no finding of class `generator` there) and compares with `tests/bench/bpmnlint-known-findings.json`: one entry per
  (fixture, rule, element id) with its settings, a one-line reason and a class — `model` (the fixture models it that
  way; stays) or `generator` (should shrink). A new finding fails, and so does a pinned one that no longer occurs.
  `deadlock-process` is blocked by the pipeline and listed as skipped. The child process is deliberate: bpmnlint is
  CommonJS and loads an ES module with `require()`, which Node does from 20.19 and 22.12 on; on an older Node the
  comparison is skipped, except with `CI` set, where it runs and fails. bpmnlint is stricter than the BPMN specification in places (several flows into a task, a
  subprocess without start and end event), so a `model` entry is no defect
- The DMN importer reads no DMNDI, so every diagram is reported as IM06 and **`report.lossless` is
  never true for a file this generator wrote** — the writer always emits a DMNDI tree (IM06) and
  generates `<variable>`/`<literalExpression>` ids (IM05). `--strict` on `dmn/import.js` and on
  `scenarios/pipeline.js --decisions` therefore rejects our own output; use it on foreign files and
  read the report otherwise. Layout is recomputed on the next emit, so nothing is lost that could
  not be regenerated. Two dmn-moddle-vs-XSD divergences (`organizationUnit` unparseable, non-ASCII
  NCName ids rejected) are pinned by tests so an upstream fix turns them red
- `references/input-schema.json` still has the narrow id pattern that Decision-Core dropped for
  ASCII NCName, so the BPMN importer has the same latent defect against foreign files. Neither
  `/api/v1/import` nor the MCP `import_bpmn` tool has a test, and `scripts/bpmn/import.js` swallows
  every moddle error with a bare `catch {}`
- Multiple and parallel-multiple events (`marker: multiple | parallelMultiple`) are drawn in the
  SVG but the XML carries no event definition, so bpmn.io shows a plain event (#87). `scripts/bpmn/symbol-fidelity.test.js` pins
  it, so a fix turns it red. Every generate run reports each such element as hint H25
  (`lossy-feature-hint.js`), and `isAdHoc` on a node that is no `subProcess` as well; `--strict` still passes
- An ad hoc subprocess has no field for `ordering`, `completionCondition` and `cancelRemainingInstances`;
  an import reports the loss as N03. `--drill-down` cannot draw the diagram of an expanded one without
  start and end events. `adHocSubProcess` stays `announced` in the ontology: it is no node type
- M05 and M06 (Style, WARNING) run only for a model with a declared `language`; without one they report nothing
- The naming hints H10–H14 exist on the generate path only (`runPipeline`: CLI, `/api/v1/generate`, `generate_bpmn`, `orchestrate`). `validate_bpmn`, `/api/v1/validate`, `validateModel` and `validateLogicCore` run the rules but skip a language without naming data silently: no H12, no H13, no H14
- `generateBpmnXml` and `generateSvg` expect `runPipeline`'s copy of the model. Called directly on a model with `language` they write the legacy markers (the language-aware ones are resolved by `resolveEventMarkers` inside `runPipeline`). Node keys that start with `_` (`_marker`) are reserved for the pipeline and removed from the input there
- The naming rules are word lists, not a tagger. Under `en` M01 flags a task name only on evidence of a wrong form (one word, `Step 3`, `SAP: …`, two words ending in a participle, an `auxiliaries` word second, a first whole word from `nonVerbStarters`/`nounStarters` such as `Path`, a gerund, a homograph plus a state word, or a verb/state/action noun at the end after an `-ate` exception); the verb list (and `verbPhrases`) is read only to recognise a word as a verb, so a shorter list gives more hints, never more findings (`en-sample.test.js` proves it over both samples, removing each verb and each phrase); `to` + auxiliary counts only as separate words (`Design to-be process` passes); `Invoice customer` passes and gets hint H14 because `invoice` is not in the verb list. The remedy for the hint, or for a correct label a rule flags, is a `BPMN_NAMING` overlay (`{ "languages": { "en": { "add": { "verbs": ["invoice"] } } } }`), not a rule change. A one-word sub-process or call-activity name is flagged as a bare verb only when it reads as a task: under `de` a lower-case infinitive (`prüfen`; a capitalised one such as `Verpacken`, `Prüfen` is a nominalised verb and passes), under `en` a listed verb outside `nounVerbHomographs` (`Validate`; `Review`, `Audit`, `Support`, `Order`, `Archive` pass)
- A container name of one word and only numbers after it (`Step 3`, `Teil 2`) is flagged in both languages (`tokens.js` `isPlaceholderShape`, the test M01 uses for tasks); a bare noun (`Daten`) passes. Under `de` a capitalised one-word participle (`Geprüft`, `Erledigt`) passes, a known limit: a capitalised `ge…t` word is often a noun (`Gericht`). Under `en` M01 misses wrong task names that start with a noun that is also a verb or with an unknown word (`Credit check`, `Change request`, `Invoice check`); M05 does not flag a message flow that ends in a message noun (`Deploy request`) unless its verb sends or decides on the message (`Send invoice`, `Approve order`, list `instructionVerbs`)
- Event markers inferred by language: error and escalation are never inferred on a start event; a start event inside an ordinary sub-process still gets an inferred marker. Under `de` a compound that starts or ends with a marker keyword matches (`Fristablauf`, `Fehlermeldung`; `compoundMarkers`), except a word of the list `compoundExceptions` (`Zeitschrift`, `Zeitung`, `Zeitarbeit`, `Fehlerfrei`, `Signalwirkung`, in any inflected or longer form) at the start: it never matches by its leading keyword, though a keyword at its end still does (`Zeitungsfehler`). The list is shipped data and part of the `BPMN_NAMING` overlay. A timer keyword that names a duration (`durationKeywords`: `zeit`, `zeiten`, `wartezeit`) at the end of a compound gives a timer on an event that may be plain (`allowsMarkerNone`: in effect a start event outside an event subprocess) only with an expiry word (`expiryWords`, also in the overlay: `Lieferzeit überschritten`, `Lieferzeit um`; `Arbeitszeit erfasst` gets none, H11 reports the change against the legacy inference); on an event that needs a trigger the duration word alone gives the timer (`Karenzzeit`, and `Arbeitszeit erfasst` on a boundary event too); a whole word, a leading match and a deadline keyword at the end (`Bearbeitungsfrist`) count on their own. The rule path (`markerOf` without `_marker`, e.g. `validate_bpmn`) knows no parent and treats the start event of an event subprocess as a plain start event. A compound the lists miss can only be fixed by setting `marker` on the event: to the symbol wanted, or to `"none"` for a plain event (end, intermediate throw, a start outside an event subprocess; S15 reports `"none"` on a boundary or intermediate catch event and on the start event of an event subprocess); H10 and H11 name every inferred or changed marker and say so. An event that needs a trigger and has none without `"none"` (no `marker`, nothing inferred: a boundary or intermediate catch event, or the start event of an event subprocess) is not reported: no rule checks a missing trigger
- No Camunda extensions (`camunda:` namespace)
- DOT import is a subset parser (only output from `logicCoreToDot` is guaranteed round-trip)
- Round-trip fidelity (BPMN→Logic-Core→BPMN) verified for ~25 OMG examples + unit tests; not exhaustive across all BPMN element types. Two classes were recently added to that coverage after both turned out to be lossy: text annotations and groups (the primary importer walked only `flowElements`, where bpmn-moddle never places an Artifact), and **subprocess children**, which reached the XML with only their id and name — documentation, loop/multi-instance, script, `calledElement`, `gatewayDirection` and the mandatory `attachedToRef` were all dropped, grandchildren entirely. Both directions were affected, so the round trip looked intact while both ends lost the same fields. The guard is now a field-set comparison over `tests/fixtures/subprocess-child-fidelity.json`, not a per-field assertion. The annotation/group half of that was closed at top level only, and the identical `flowElements`-vs-`artifacts` gap survived one level down until `scripts/bpmn/field-fidelity.test.js` measured it; both levels now read from `artifacts` through the same function
- Boundary events are placed deterministically on their host's bottom edge — or its top edge when the target of their outgoing flow lies above the host (#91) — and their outgoing flow is re-routed from there (`coordinates.js` §5.0-). ELK does not lay them out; a host carrying many of them will spread them evenly per side rather than optimally (on the bottom edge without a minimum spacing, so three or more on a 100 px task overlap — the top edge keeps them apart), the side is decided by the event's first outgoing flow alone, and a target the lane order cannot place (a subprocess child without a lane) keeps the event at the bottom. On the bottom edge one or two events move beside the middle when that leaves the host's markers (the "+" of a collapsed subprocess or call activity, loop, multi-instance, compensation, ad hoc) less hidden; three or more stay spread evenly and can still cover a marker, and the space reserved by `reserveAttachedSpace` is computed from the even spread. A boundary event's label goes beside its event, right under the host, when a lane border or a flow blocks every other place (not with `nodeLabelsAvoidFlows: false`)
- `example-rechnungspruefung`'s "Ja" flow (`f412`) leaves "Betrag über 10.000 EUR?" at the bottom vertex and runs through the gateway's own label: `placeNodeLabelsAvoidingFlows` finds every candidate blocked (below and right-below by `f412` itself, above by `f409`/`f410`, left-below by `f410`) and keeps the default box. Its `f410` carries a 10 px jog from `repairCrossings` (6 bends) that no later pass straightens (#91)
- Artifacts (annotations, data objects, data stores) are placed below the element they are associated with, stacked. They are kept out of the ELK graph on purpose: an artifact without an association is disconnected and ELK hands it the first layer — measured, an unattached data store pushed the start event 184 px right. Because ELK therefore sizes an expanded subprocess without its artifacts, `layout.js` reserves a band at the subprocess's bottom for the artifacts it declares (`artifactReserveHeight`, sized for the worst case — every artifact stacked under one anchor), and `placeArtifacts` puts unassociated ones into that band, and one linked to a node outside the subprocess when it would not fit below that node — last, onto free slots, because an anchor near the bottom hangs its own artifact into the same band; without it they landed below the whole collaboration, outside both subprocess and participant (#56). Over-reserving costs whitespace, under-reserving a DI06. The band only covers the height: an artifact centred under a step near the left or right border can still reach over it. `artifactRoom` (`coordinates.js`) measures that, and `layoutStage` then lays the diagram out again with that much more padding in the subprocess (`containerRoom`; one that holds only artifacts, whose size ELK takes as given, gets the height of its band). One further run is the rule, `MAX_ROOM_RUNS` = 2 the limit, and if no further run leaves fewer artifact errors (DI03, DI06) than the best before it, that one is drawn. A diagram whose artifacts fit is laid out once, and its first layout must not depend on any of this. A participant is only widened (`widenPoolsForArtifacts`)
- Data references of a format 2.1 step (`_dataRef` nodes, from `dataAccess`) are laid out apart from the artifacts: one row below the step, in the order of first use, kept out of the ELK graph; the step's own ELK box is widened to the row width (`_dataPadX` centres the shape in it) so ELK spaces the columns, and inside an expanded subprocess `artifactReserveHeight` reserves one row (label included) per step with references; they never take part in the lane order of a view. Known limits: the references of a step in a collapsed subprocess are written but not drawn (no BPMNShape, no edge), and the rows do not avoid the routes of sequence or message flows.
- Participant ordering is exact up to 8 participants and heuristic above. Some crossings are unavoidable: a communication cycle across three or more participants cannot be linearised, and a participant with three or more message partners has only two neighbours in the column, which is why DI05 is a WARNING. For a format 2.x model `classifyUnavoidableDi05` (`di-check.js`) marks a DI05 no order avoids (clause in the message, hint H15 from `runPipeline`), and the CLI's `--strict` does not count it; it decides by an exact search up to 16 participants (`UNAVOIDABLE_DI05_MAX_PARTICIPANTS`) whether any order is crossing-free, with DI05's mapping of a node to its participant (top-level nodes only), and marks every DI05 of the drawn order when none is, also one a better order would avoid (`poolOrder: "declared"`); a model that some order draws crossing-free still fails `--strict`. The picture still shows the crossing
- The DI check (`di-check.js`) covers participants, lane bands, node containment, message flow crossings, and (DI07) that a sequence flow starts and ends on its own node, (DI08) that no sequence-flow end runs along its own endpoint's outline, (DI09) that no sequence flow runs through its own source or target, (DI10) that no message flow runs through a shape that is not one of its endpoints, (DI11) that no sequence flow runs through a shape that is neither its source nor its target, and (DI12) that no two flow nodes of one container are drawn on top of each other (artifacts are not compared). It says nothing about sequence-flow *crossings*, label collisions (reported as hint H18 by `label-check.js`) or readability
- A single-process Logic-Core (no `pools`) may omit `id` (`input-schema.json`'s `SingleProcess`
  branch, unlike `Pool`). `assignProcessId` (`topology.js`) gives it `Process_1` (`_2`, … on a
  collision). Callers reach it through the pure `withProcessId`: `generateBpmnXml` (which
  `runPipeline` calls for its XML, on the copy it already works on), `logicCoreToDot` and
  `runScenarioPipeline` apply it to a direct call. `runPipeline` itself does not call it at entry.
  The caller's object is never changed, so a document you serialise yourself still has no `id` (#37).
  `composeCollaboration` keeps its `pool_<n>` fallback for callers that hand `enumerateCollaboration`
  an id-less pool directly; the pipeline path never reaches it
- No ESLint — CLAUDE.md's own "Do NOT" rules (no CommonJS, no hard-coded constants where
  `config.json` applies, etc.) are enforced by review convention, not tooling (#32)
- No test coverage collection or threshold gate — `npm test -- --coverage` works, nothing runs it
  in CI or reports the result (#33)
- SC01–SC06 are not profile-switchable: the scenario pipeline takes a rule set (option `rules` of
  `runScenarioPipeline`, not yet its CLI) but no profile. A profile that turns
  off the BPMN `workflow_net` layer (`rules/default-profile.json` does) or the DMN `semantics` layer
  silences WF01–WF03 resp. D06–D08 in the main pipeline, but the scenario pipeline still reports
  SC01/SC06 resp. SC04/SC05, which sit in those layers
