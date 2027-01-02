# BPMN Generator Skill — Roadmap & Changelog

Version 4.2.0 | Last updated: January 2027
Created by: Daniel Stiegler + Claude

## 1 Current State (v4.2.0)

The BPMN Generator Skill converts natural language into OMG-compliant BPMN 2.0.2 XML (ISO/IEC 19510:2013) and SVG preview via a 4-phase pipeline: Intent Extraction (LLM → JSON Logic-Core) → Validation (42 BPMN rules, 5 layers) → ElkJS Auto-Layout (Sugiyama) → BPMN XML + SVG Serialization.

### 1.0 What 4.0 delivers

4.0 is the first release since 3.6.0. The item-level list, including every breaking change and its
rollback switch, is the 4.0.0 entry of [CHANGELOG.md](CHANGELOG.md) (4.1.0 and 4.2.0 have their own above it); this is the overview.

| Area | Delivered in 4.0 |
|------|------------------|
| Model formats 2.0 and 2.1 | An actor catalogue (roles, units with `partOf`, systems, data items) and assignments on the steps instead of lanes; lanes are formed by the view; `node bpmn/migrate.js` translates a 1.x model (MG01–MG10); the responsibility matrix and the data access table (`--tables`) |
| Views | `--view` (and `view` over MCP and HTTP): nine ship in `views/` (`default`, `explicit-joins`, `rollen`, `einheiten`, `organigramm`, `systeme`, `ueberblick`, `aligned-ports`, `centered-ports`), with lane formation, hidden steps and the join-gateway derivation; views of your own as files or inline objects |
| Output and naming | A PNG preview (`--png`); an optional `language` of a model for the naming rules, the event markers and the hyphenation of labels; hints in `validation.hints` (H01–H25), never fatal |
| Layout defaults | Lane compaction and edge-label repair on by default; bend rule (fewest bends, then enter in flow direction), node labels that avoid flows and repair of flows through foreign shapes on by default, each with a per-call and a project-wide (`BPMN_CONFIG`) switch; boundary events face their target; `dynamicLaneHeader` removed, ELK wrapping its own opt-in switch |
| Routing repair | Crossing repair with an obstacle-aware orthogonal router (`orthogonal-router.js`), stuck-end repair, message-flow labels with collision repair |
| Integrity checks | Diagram check extended to DI01–DI12; new Petri-net translation check NC01–NC06 (`result.netDiagnostics`), gated by the CLI |
| Ontology | `references/ontology.jsonld` holds the vocabulary and the rule catalog; four rule sets (42 BPMN rules, 5 layers; 19 DMN rules, 3 layers; 2 cross-notation rules, 1 layer; 1 controls rule, 1 layer; the controls set came with 4.1) |
| DMN | DMN 1.3 pipeline (Decision-Core → DRD layout → DMN XML + DMNDI) and an importer with a structured loss report |
| Scenarios | Scenario enumeration over processes and collaborations, DMN decision-table analysis, SC01–SC06 |
| Model fidelity | `role`/`system` on activities, top-level definition references (#53), subprocess-child and artifact round trip, SVG symbols fenced against bpmn-js |
| Security | Rule profiles schema-gated and bounded, HTTP soundness floor, MCP profiles by name; SSRF guard for callbacks and LLM base URLs; `LLM_BASE_URL_ALLOWLIST`, `TRUST_PROXY_HOPS`, bounded client text |
| Packaging | npm package ships the DMN, scenario and cross-notation modules; docs gate checks claims against the code |

What 4.1 adds: three views (`lint-sauber`, `schleifen-vorwaerts`, `seitenregel`), rule sets with data
rules and language packs, which also switch SC01–SC06, the rule set `controls` with the marking of
approvals, a diagram for the children of a collapsed subprocess on request
(`layout.collapsedSubPlanes`), and layout keys for wide diagrams.

What 4.2 adds: `--strict` judges the inside of subprocesses and applies to `--drill-down`, ad hoc subprocesses
are written and read as `bpmn:adHocSubProcess`, several repairs of the drawing, and a fix for an import that
could run without end.

Still open: the DMN tool surface over HTTP and MCP (DMN integration plan, Stage 7), the
layout issues listed in CLAUDE.md's Known Limitations (#71–#78),
and the limits listed under "Known limitations" in the 4.0.0 entry of CHANGELOG.md (among them the
serialisation of multiple events) and in its 4.1.0 entry.

### 1.1 Implemented Features

| Feature | Details | Status |
|---------|---------|--------|
| Pipeline Architecture | 4 phases: LLM→JSON→ELK→XML/SVG | Done |
| Modular Architecture | ES modules in subsystems (`bpmn/`, `dmn/`, `scenarios/`, `cross/`, `shared/`, `agents/`, `robustness/`), acyclic dependency graph | Done |
| Rule Engine | 42 BPMN rules in 5 layers (Soundness/Style/Pragmatics/Workflow-Net/Optimization), configurable JSON profiles | Done |
| Flat Layout | Global Sugiyama layout owns x; lanes own the y axis (`coordinates.js` §5.0a). ELK partitioning is deliberately not used for lanes — it orders layers, not bands | Done |
| Topological Sorting | Nodes in happy-path order, ELK Model Order | Done |
| Lane Ordering by Flow | Start lane on top, end lane at bottom | Done |
| Layer Constraints | StartEvent→FIRST, EndEvent→LAST | Done |
| Orthogonal Sequence Flows | 90-degree routing + edge clipping on shapes | Done |
| Multi-Pool Collaboration | Multiple participants + message flows | Done |
| Collapsed Pools (Black-Box) | Participant without processRef, 60px band | Done |
| Deadlock Detection | XOR-Split → AND-Join + Inclusive-GW detection (S-layer); full WF-net check WF01–WF03 opt-in | Done |
| OMG XML Compliance | LaneSet, gatewayDirection, conditionExpr, incoming/outgoing, top-level defs, DI Label Bounds | Done |
| Round-Tripping (import.js) | BPMN XML → Logic-Core JSON → BPMN XML | Done (text annotations/groups added 2026-07-29 — the primary importer used to drop them silently) |
| Inline Mode (ElkJS CDN) | HTML artifact with browser-side layout | Done |
| Associations | Data Objects/Annotations via dotted lines | Done |
| Process Documentation | `<documentation>` on Process/Nodes | Done |
| Method & Style Rules | Bruce Silver conventions in reviewer prompt + rule engine | Done |
| Expanded Sub-Processes | Container with internal flow, hierarchical ELK graph | Done |
| Transaction Sub-Process | Double border, `<transaction>` tag, OMG §10.3.5 | Done |
| SVG Icon Fidelity | Real bpmn-js PathMap paths for all task types | Done |
| DOT Format | Graphviz export + import, CLI integration (--dot, --import-dot) | Done |
| Few-Shot Enterprise Patterns | 5 patterns: Four-Eyes, Escalation, Loops, Compensation, Event SubProcess | Done |
| Pool Width Equalization | Collapsed + expanded pools at equal width | Done |
| bpmn.io Compatibility | Verified, COMPATIBILITY.md documented | Done |
| OMG Compliance Mapping | Complete mapping OMG → code in omg-compliance.md | Done |
| JSON Schema | Formal JSON Schema (draft 2020-12) for Logic-Core input | Done |
| OMG 2.0.2 Execution Attributes | Timer, Script, MI/Loop details, Definitions, Conditional/Link Events, calledElement, implementation | Done |
| Round-Trip Fidelity | Import + export of all execution attributes (25 OMG examples + 13 unit tests) | Done |
| bpmn-moddle Import | Standards-compliant BPMN parser via bpmn-moddle (CMOF descriptors, all ~200 BPMN types) | Done |
| Nested Lane Export | childLaneSet correct in XML, recursive lane emission | Done |
| Extension Attribute Preservation | Unknown attributes (camunda:, zeebe:) are **kept on import** in `extensions.$attrs`, but nothing writes them back, so they do not survive a round trip; `extensionElements` children (e.g. `zeebe:taskDefinition`) are not read at all — see the `extensions` row in `OMG_NODE_FIELD_SCOPE` (`scripts/bpmn/types.js`, `roundTrip: 'none'`) | Partial |

### 1.2 Module Architecture

The module inventory and dependency graph are maintained in one place, the **Architecture**
section of [CLAUDE.md](CLAUDE.md); the README carries a subsystem overview. (The 13-module tree
that stood here described 3.x before the `bpmn/`, `dmn/` and `shared/` split.)

---

## 2 Short-Term Improvements — DONE

All K0-K8 items are implemented.

| # | Measure | Status | Implemented in |
|---|---------|--------|----------------|
| K0a | Config externalization | Done | config.json, utils.js |
| K0b | ES Module exports | Done | All 13 modules with named exports |
| K0c | Unit tests (Jest) | Done | pipeline.test.js (30 tests) |
| K1 | SVG Icon Fidelity | Done | icons.js (real PathMap paths) |
| K2 | Edge-Label Placement | Done | coordinates.js |
| K3 | Expanded Sub-Processes | Done | layout.js, svg.js, bpmn-xml.js |
| K4 | Extend validation | Done | rules.js |
| K5 | Few-Shot Enterprise Patterns | Done | references/prompt-template.md |
| K6 | Transaction Sub-Process | Done | types.js, svg.js, bpmn-xml.js, import.js |
| K7 | Pool width fits content | Done | coordinates.js §5.0b |
| K8 | BPMN tool compatibility test | Done | COMPATIBILITY.md |

---

## 3 Mid-Term Improvements — Assessment

Last updated: March 2026. Each item with assessment, rationale, and recommendation.

### M2 — Happy-Path Leveling | DONE

Post-layout pass: identify happy-path nodes via `identifyHappyPathNodes()`, level Y-positions within their lane to a common median. Opt-in via `config.json` (`happyPathLeveling: true`).

**Files:** coordinates.js (§5.0c), topology.js, config.json

### M3 — Documentation View | DONE

SVG tooltips (`<title>` on nodes with `documentation`) + Markdown companion document via `generateProcessDoc()` + CLI `--doc` flag.

**Files:** svg.js (renderNode), pipeline.js (generateProcessDoc, --doc)

### M6 — BPMN-in-Color Extension | DONE

bioc:stroke/bioc:fill attributes on BPMNShape elements, per-node colors in SVG rendering, import of bioc attributes. Schema extended with `node.color: { stroke, fill }`.

**Files:** input-schema.json, bpmn-xml.js (biocAttrs + xmlns:bioc), svg.js (4 render functions), import.js (bioc parsing)

### M1 — Layout Feedback Loop | DROPPED

~~After ELK layout: pass SVG as image to a second LLM call acting as layout reviewer.~~

**Rationale:** M1 is a subset of L3 (Multi-Agent Orchestration). The layout reviewer is an agent in the multi-agent system. As a standalone feature, M1 would require a fragile Vision-API→coordinates hack (SVG→PNG→Vision→Parse→ELK-Constraints). In L3 the feedback loop runs in a structured way via JSON instead of screenshot analysis. Building M1 separately would be redundant work.

### M4 — Expanded SubProcess Drill-Down | DONE

`generateDiagramSet()` produces a parent diagram (SubProcesses collapsed) + one standalone diagram per SubProcess. CLI: `--drill-down` flag. MCP: `generate_bpmn` with `drillDown: true`. Navigation manifest with breadcrumbs. Recursive for nested SubProcesses.

**Files:** pipeline.js (+`generateDiagramSet`, `collapseSubProcesses`, `extractSubProcessAsLogicCore`), mcp-bpmn-server.js (+drillDown option), pipeline.test.js (+7 tests)

### M5 — Process Mining Integration | DROPPED

~~Event logs → Process Discovery → Logic-Core.~~

**Rationale:** Process Mining is a pre-processor (event log → variants → Logic-Core), not part of the BPMN Generator. The pipeline consumes finished Logic-Core JSON — where it comes from (LLM, Process Mining, manual) is not its scope. Belongs in a separate tool.

### M7 — Visual Refinement Pass | DONE

Post-layout polish: edge-label collision repair via bbox-nudge and lane padding compaction (up to 29 % smaller area; 10–29 % on the seven golden fixtures, some diagrams unchanged), plus ELK MULTI_EDGE wrapping for wide pipelines (>20 nodes). Each pass has its own switch in `config.json → visualRefinement`; with 4.0.0 both `laneCompaction` and `edgeLabelCollisionRepair` are on by default, `--refine` / `--no-refine` switch every pass. Wrapping later became its own opt-in switch (`layout.elkWrapping`, default off). The dynamic lane-header pass was dropped again: bpmn.io draws headers at a fixed width.

**Files:** scripts/bpmn/visual-refinement.js (new), scripts/shared/utils.js (wrapText extension), scripts/bpmn/pipeline.js (flag wiring), scripts/bpmn/layout.js (wrapping hint), scripts/bpmn/coordinates.js (per-pool laneHeaderWidth), config.json.

---

## 4 Long-Term Improvements — Assessment

### L4 — A2A/MCP Integration | DONE

MCP server with 3 tools: `generate_bpmn`, `validate_bpmn`, `import_bpmn` (a fourth, `orchestrate_bpmn`, came with L3). Uses `@modelcontextprotocol/sdk`. Configurable via `claude_desktop_config.json`.

**Files:** scripts/mcp-bpmn-server.js (new), package.json, README.md

### L6 — Description-to-DOT Alternative | DONE

~~DOT as intermediate representation instead of JSON.~~

**Rationale:** dot.js export + import exists in full. CLI integration (`--dot`, `--import-dot`) works. DOT-first extraction (LLM generates DOT instead of JSON) would be an optimization within L1 (Fine-tuned SLM), not a standalone item.

### L7 — Multi-User HTTP Service | DONE

HTTP API gateway (`http-server.js`) with 4 endpoints: generate, validate, import, health (8 today: orchestrate, chat, telemetry and config followed). Node.js native `http`, no new dependencies. Callback delivery with 3x retry + dead letter (`delivery.js`). Append-only audit log (`audit.js`, JSON Lines, metadata only). Runs in parallel with the MCP server (Stdio).

**Files:** scripts/http-server.js (new), scripts/delivery.js (new), scripts/audit.js (new), README.md

### L3 — Multi-Agent BPMN Orchestration | DONE

Lightweight custom orchestrator (no CrewAI — avoided polyglot break). 4 agents: Modeler (LLM) → Reviewer (deterministic) → Layout (Pipeline + optional vision review) → Compliance (deterministic). State machine with blackboard pattern, configurable iteration limits (Review: max 3, Layout: max 2). Dual mode: `orchestrate(text, {llmProvider})` for Text→BPMN or `orchestrate(logicCoreJson)` for review-only without LLM.

**Files:** scripts/orchestrator.js, scripts/agents/{modeler,reviewer,layout,compliance,llm-provider}.js, scripts/orchestrator.test.js (20 tests). Integration: MCP server (+orchestrate_bpmn tool), HTTP API (+/api/v1/orchestrate endpoint), CLI (--input/--text).

Test suite green after L4 work (current count verified via `npm test`; refer to that output rather than a hard-coded number).

### L1 — Training Data Pipeline for BPMN-SLM | DONE

Training data preparation for specialized BPMN-SLM: `prepare-training-data.js` converts 3734 BPMN files (research dataset EN/DE + IWF BPMNs) via import.js round-trip to Logic-Core JSON, filters by validation + compliance, and produces JSONL for instruction tuning. Eval script `evaluate-slm.js` validates SLM output through the pipeline (parse rate, schema, soundness, compliance, structural fidelity). LLM provider extended with local inference mode (Ollama, llama.cpp, vLLM).

**Result:** 1897 valid training samples (50.8% of the 3734 BPMNs pass validation + compliance). 80/10/10 split: 1517 train, 190 val, 190 test.

**Files:** scripts/prepare-training-data.js, scripts/evaluate-slm.js, scripts/agents/llm-provider.js (local inference)

### L2 — Workflow-Net Soundness Checker | DONE

Pure-JS Petri-Net verification (no Python bridge): BPMN → Place/Transition-Net conversion + BFS state-space exploration. Checks liveness (WF01), 1-boundedness (WF02), proper completion/deadlock freedom (WF03). Opt-in via `workflow_net` layer in rule profiles (strict-profile.json: active, default-profile.json: disabled). Handles implicit XOR merges (tasks with multiple incoming edges) and XOR splits (N choice transitions).

Scope: XOR + AND gateways formalized. OR gateways → info warning. Event-based gateways + timer/signal events → skipped (not modelable in classical WF-Nets).

**Files:** scripts/bpmn/workflow-net.js (~300 LOC), scripts/bpmn/rules.js (+WORKFLOW_NET_RULES, integration in runRules), rules/strict-profile.json, rules/default-profile.json, tests/fixtures/deadlock-process.json, pipeline.test.js (+7 WF tests)

### L5 — BPMN as AI Orchestration Language | DEFERRED

Ad-hoc subprocesses as containers for LLM decisions, deploy to Camunda Zeebe.

**Rationale:** Requires Camunda Zeebe infrastructure + IWF Agent Registry. Not a bpmn-generator feature but an IWF platform integration. Too early — only relevant once IWF agents are running in production.

---

## 5 Placeholder Rules — Assessment

At the time of this assessment, 6 placeholders were registered in rules.js (`check: () => ({ pass: true })`). M07, M08, P02, P03 and, under a declared `language`, M05 and M06 have since been implemented; none is left as a placeholder.

### IMPLEMENT

| Rule | Layer | Description | Effort |
|------|-------|-------------|--------|
| **M07** | Style (WARNING) | Avoid OR gateways (inclusive) — Inclusive GW usage as warning | 10 LOC |
| **M08** | Style (WARNING) | Every XOR split has a default flow | 15 LOC |
| **P02** | Pragmatics (INFO) | Gateway nesting depth ≤ 3 (DFS with depth counter) | 30 LOC |
| **P03** | Pragmatics (INFO) | Control-flow complexity score (Cardoso metric: Σ XOR splits + 2^n AND splits) | 40 LOC |

### IMPLEMENTED LATER

| Rule | Layer | Description | Rationale |
|------|-------|-------------|-----------|
| **M05** | Style (WARNING) | Message flow labels: noun phrases | Implemented for models with a declared `language` (`de`, `en`) through the language strategies, without a POS tagger; a model without `language` is not checked. |
| **M06** | Style (WARNING) | Event labels: participle/state | Implemented for models with a declared `language` (`de`, `en`) through the language strategies, without a POS tagger; a model without `language` is not checked. |

---

## 6 Implementation Plan — COMPLETED

All 5 phases are implemented (March 2026):

| Phase | Item | Status |
|-------|------|--------|
| 1 | Rules M07, M08, P02, P03 | DONE |
| 2 | M6 — BPMN-in-Color | DONE |
| 3 | M3 — Documentation View | DONE |
| 4 | M2 — Happy-Path Leveling | DONE |
| 5 | L4 — MCP Server | DONE |

Test suite green after all changes (current count verified via `npm test`).

---

## 7 Known Limitations

| Limitation | Cause | Resolution in |
|------------|-------|---------------|
| Cross-lane backflows | Process-inherent backflows cannot be straightened. ELK optimizes, but the topology forces the backflow. | L3 Layout Agent (vision review opt-in) |
| Edge crossing on synthetic paths | Synthetic paths (not ELK-routed) had no crossing avoidance. | Largely addressed in 4.0: crossing repair with the orthogonal router and foreign-shape repair; remaining cases tracked as #71–#78 |
| Inline mode without task icons | HTML inline template renders simplified shapes. For full fidelity: pipeline.js. | — (by design) |
| Formal soundness only for XOR/AND | WF-Net check covers XOR/AND gateways. OR gateways warning only, event-based GW skipped. | — (classical WF-Net limitation) |
| `evaluate-slm.js` measures structure, not extraction quality | Checks are JSON-parseable, has the required top-level keys (`pools` or `nodes`+`edges` — not the full `input-schema.json` ajv gate), pipeline validation passes, and node count is roughly right. No precision/recall against a ground-truth structure — gateway types, roles/lanes, conditions, and exception paths are not compared. | — (deferred; would need a scored fixture set with a hand-labeled ground truth per element class) |

---

## 8 Research References

- **Soliman et al. (2025):** "Size matters less: how fine-tuned small LLMs excel in BPMN generation". Springer JESIT. Description-to-DOT pipeline, Qwen2.5 14B Coder fine-tuning, MaD Dataset.
- **Nour Eldin et al. (2026):** "Do LLMs Speak BPMN?" Evaluation framework for LLM-based BPMN tools. 15 quality criteria, 5 tools evaluated. 0% pass rate for complementary elements (Pools/Lanes).
- **Kourani et al. (2024/25):** POWL → Workflow-Net → BPMN conversion. Van-der-Aalst group. Mathematically founded process correctness.
- **BPMN Assistant (2025):** JSON Logic-Core approach. Modification success rate JSON vs XML: 50% vs 8%. Our architecture basis.
- **Domroes et al. (2023):** "Model Order in Sugiyama Layouts". ELK research. Basis for our topological node sorting.
- **Kasperowski et al. (2024):** "The Eclipse Layout Kernel". GD 2024. 140+ layout options, partitioning, model order, constraint resolving.
- **Bruce Silver:** "BPMN Method and Style, 2nd Edition". Style rules for readable models. Basis for our naming conventions and reviewer prompts.
- **Cardoso (2005):** "How to Measure the Control-Flow Complexity of Web Processes and Workflows". Basis for CFC metric (P03).
