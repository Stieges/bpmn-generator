# BPMN Generator

[![CI](https://github.com/Stieges/bpmn-generator/actions/workflows/ci.yml/badge.svg)](https://github.com/Stieges/bpmn-generator/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

BPMN 2.0 diagram generator — converts natural language process descriptions or structured JSON into OMG-compliant BPMN 2.0.2 XML files and SVG previews (ISO/IEC 19510:2013). Also generates DMN 1.3 decision models (opt-in, see [DMN Support](#dmn-support-opt-in)) and enumerates the scenarios a process admits (see [Scenario Enumeration](#scenario-enumeration-opt-in)).

### What's new in 4.2

4.2.0 fixes a fault that let the BPMN import run without end on a valid file with a `/` in a CDATA section
(4.0.0 and 4.1.0); upgrade if you import files from others. `--strict` now judges the inside of subprocesses and
applies together with `--drill-down`, so a model or a call that passed with 4.1.0 can be refused. A subprocess
with `isAdHoc` is now written and read as `bpmn:adHocSubProcess`, and the drawing changes for some models. Before
you upgrade, read the 4.2.0 section of [CHANGELOG.md](CHANGELOG.md).

### What's new in 4.1

4.1.0 adds rule sets, the rule set `controls` with a segregation-of-duties check (K01) and a control overview,
and three views: `lint-sauber`, `schleifen-vorwaerts` and `seitenregel`. A deadlock through a boundary event is
refused since then (S05), and a mixed gateway writes conditions and a default.

### What's new in 4.0

4.0.0 is the first release since 3.6.0, after two release candidates. It adds views (`--view`, nine
ship), the model formats 2.0 and 2.1 (an actor catalogue, lanes formed from assignments, systems and
data), `node bpmn/migrate.js` from 1.x to 2.x, the responsibility matrix and data access table
(`--tables`), an optional `language` of a model for the naming rules, a PNG preview (`--png`), hints in
`validation.hints`, the diagram checks DI07–DI12 (added to DI01–DI06 from 3.6.0) and the net checks
NC01–NC06.

The default output changes. Lane compaction, edge-label repair, the bend rule, node labels that avoid
flows and the repair of flows through foreign shapes are on, boundary events face their target,
sequence flows dock on a gateway's vertices, and a message flow to or from a participant docks level
with its other end. The process XML changes too: in a model without `language`, an end event named
"… beendet" is no longer a terminate end event (set `"marker": "terminate"` where a model relied on
the word). Rule profiles, HTTP inputs and outbound URLs are hardened, the HTTP server listens on
`127.0.0.1` unless `HOST` names another address, the pipeline CLIs (`bpmn/pipeline.js`,
`dmn/pipeline.js`, `dmn/import.js`, `scenarios/pipeline.js`) refuse an unknown flag, and some options
were removed or renamed (`dynamicLaneHeader`, `visualRefinement.enabled`, the wrapping keys).

Read [CHANGELOG.md](CHANGELOG.md) before upgrading. From 3.6.0: "Migrating from 3.6.0" and
"Breaking" (4.0.0-rc.1), "Changes from rc.1 to watch for" (4.0.0-rc.2), then "Changes from rc.2 to
watch for" (4.0.0), then the 4.1.0 and 4.2.0 sections. From a release candidate, the sections after it. They give the way
back for each default change that has one; some, such as edge-label placement and line breaking, have
none.

## Why this one

Three things you can verify in the repo, not just claim:

1. **Multi-pool collaborations with lanes and message flows render fully.** The closest open-source comparable (`bpmn-auto-layout@1.3.0`, used by [BPMN Assistant](https://github.com/jtlicardo/bpmn-assistant)) silently drops every participant after the first plus all inter-pool message flows ([data](EVALUATION.md#bpmn-auto-layout-comparison)). Our pipeline renders all participants and all message flows.
2. **Strict JSON Schema gate at every HTTP API entry.** LLM output cannot reach the layout engine with malformed Logic-Core — `ajv` draft-2020-12 rejects it at the boundary ([scripts/bpmn/schema-gate.js](scripts/bpmn/schema-gate.js)).
3. **Native Claude Code MCP server.** Exposed as a [Skill](SKILL.md) and via [`scripts/mcp-bpmn-server.js`](scripts/mcp-bpmn-server.js). The LLM never touches coordinates — it emits Logic-Core JSON, the pipeline handles layout deterministically.

Reproduce the comparison: `cd scripts && node bench/compare-bpmn-auto-layout.mjs` — produces [tests/bench/auto-layout-comparison.md](tests/bench/auto-layout-comparison.md) + side-by-side HTML.

See [EVALUATION.md](EVALUATION.md) for the full benchmark, the competitor matrix, and honest notes about where ProMoAI and BPMN Assistant are stronger.

### Visual examples

<table>
<tr>
<td width="50%"><a href="docs/screenshots/01-simple-approval.svg"><img src="docs/screenshots/01-simple-approval.svg" alt="simple approval workflow"></a><br><sub>Single-pool linear flow + exclusive gateway</sub></td>
<td width="50%"><a href="docs/screenshots/02-multi-pool-collaboration.svg"><img src="docs/screenshots/02-multi-pool-collaboration.svg" alt="multi-pool collaboration"></a><br><sub>Two pools, three lanes, message flows — what bpmn-auto-layout drops</sub></td>
</tr>
<tr>
<td><a href="docs/screenshots/03-multi-lane-pool.svg"><img src="docs/screenshots/03-multi-lane-pool.svg" alt="multi-lane single pool"></a><br><sub>One pool, four lanes (Frontend / Backend / Ops / QA)</sub></td>
<td><a href="docs/screenshots/04-expanded-subprocess.svg"><img src="docs/screenshots/04-expanded-subprocess.svg" alt="expanded subprocess"></a><br><sub>Expanded subprocess with inner activities</sub></td>
</tr>
</table>

Full gallery: [docs/screenshots/](docs/screenshots/). Each SVG is unedited pipeline output with default options (lane compaction and label repair on), rendered from the Logic-Core input beside it; every input passes `--strict`. The command that regenerates them is in [docs/screenshots/README.md](docs/screenshots/README.md).

### How we compare (verified)

| Capability | This generator | ProMoAI | BPMN Assistant | BPMN-Chatbot |
|---|---|---|---|---|
| Multi-pool with lanes + message flows | **✅ verified** | ✅ | ❌ (bpmn-auto-layout limitation) | ? |
| Strict JSON Schema input gate (ajv) | **✅** | n/a | partial | partial |
| Soundness check | WF-Net (3 rules, opt-in) | POWL by construction | none | none |
| Configurable rule engine | **42 BPMN rules, 5 layers, JSON profiles** | limited | none | none |
| MCP server | **✅** | ❌ | ❌ | ❌ |
| Stack | Node.js / ES Modules | Python / Streamlit | Python + Vue.js | React + OpenAI |
| License | MIT | GPL-3.0 | MIT-ish | unclear |
| Paper | none (engineering) | IJCAI-24, EMMSAD 2024 | arXiv 2509.24592 | CEUR-WS Vol-3758 |

Each ✅ on our row links back to a fixture, a benchmark, or a source file. See [EVALUATION.md](EVALUATION.md) for cell-by-cell evidence and honest notes on where competitors are stronger (ProMoAI's mathematical soundness guarantee, BPMN Assistant's web UI).

## What It Does

You describe a business process — either as free text or as a structured JSON (Logic-Core) — and the generator produces:

- A **BPMN 2.0 XML file** (.bpmn) that opens in [bpmn.io](https://bpmn.io), Camunda Modeler, or any standard-compliant tool
- An **SVG preview** with all BPMN symbols, lanes, pools, and edge routing
- A **validation report** covering structural correctness, naming conventions, and complexity metrics

The output is structurally valid and OMG-compliant. It handles pools, lanes, gateways, boundary events, sub-processes, message flows, and loop markers correctly — things that LLMs typically get wrong when generating BPMN XML directly.

### Realistic Expectations

This tool produces a **solid first draft**, not a finished diagram. Expect to refine:

- **Layout** — Auto-layout handles most cases well (happy-path alignment, orthogonal routing, lane partitioning), but complex processes with many cross-lane edges or feedback loops may need manual adjustment in a BPMN editor
- **Labels & naming** — The LLM generates reasonable names, but domain-specific terminology may need correction
- **Edge cases** — Unusual gateway patterns, deeply nested sub-processes, or very large diagrams (30+ activities) can produce suboptimal visual results
- **Business logic** — The generator models what you describe; it doesn't validate whether your process makes business sense

Think of it as going from **0% → 80%** in seconds. The remaining 20% is domain expertise that requires human judgment.

## Pipeline

```
User Text → [Phase 1] Intent Extraction (LLM → JSON Logic-Core)
          → [Phase 2] Validation (42 BPMN rules, 5 layers; deadlock detection in the opt-in WF layer)
          → [Phase 3] Auto-Layout (ElkJS Sugiyama layered algorithm + routing repair passes)
          → [Phase 4] Serialization → BPMN 2.0 XML + SVG
```

The LLM **never** handles coordinates. Layout is 100% algorithmic. Two integrity passes run on
every generate call and report separately from the rule engine: the Petri-net translation check
(NC01–NC06, `result.netDiagnostics`) and the post-layout diagram check (DI01–DI12,
`result.diagnostics`) — a green rule engine says nothing about the drawing.

## Quick Start

```bash
git clone https://github.com/Stieges/bpmn-generator.git
cd bpmn-generator/scripts
npm install          # installs runtime + dev dependencies (Node >=20)
mkdir -p out

# Generate from JSON Logic-Core (an example model of the repository; it passes --strict):
node bpmn/pipeline.js ../tests/fixtures/example-urlaubsantrag.json out/urlaubsantrag --strict

# From stdin:
node bpmn/pipeline.js - out/from-stdin --strict < ../tests/fixtures/example-urlaubsantrag.json

# Import existing BPMN → Logic-Core JSON:
node bpmn/import.js out/urlaubsantrag.bpmn out/urlaubsantrag.imported.json

# DOT export (Graphviz):
node bpmn/pipeline.js ../tests/fixtures/example-urlaubsantrag.json out/urlaubsantrag --dot

# DOT import → Logic-Core JSON:
node bpmn/pipeline.js out/urlaubsantrag.dot out/from-dot --import-dot

# Run tests (fetch the OMG BPMN XSD once, so the conformance test runs instead of being skipped):
node ../.github/scripts/fetch-bpmn-xsd.mjs
npm test
```

**Output:** `out/urlaubsantrag.bpmn` (BPMN 2.0 XML) + `out/urlaubsantrag.svg` (vector preview). The
first run also prints two hints (`ℹ [H16]`, `ℹ [H18]`); hints never fail `--strict`. For a model of
your own, write the Logic-Core JSON against
[`references/logic-core-schema.md`](references/logic-core-schema.md) and run it the same way.

**Flags** of `node bpmn/pipeline.js <input.json | -> [output-basename]`:

| Flag | Effect |
|------|--------|
| `--dot` (or `--format=dot`) | Also write a Graphviz DOT export |
| `--import-dot` | Treat the input as DOT and write Logic-Core JSON |
| `--doc` | Also write a Markdown documentation companion |
| `--png` | Also write `<output>.png` (scale 2, sides capped at 8192 px) and, for a large diagram, `<output>.part-<i>-of-<n>.png` parts. Needs the optional `@resvg/resvg-wasm`; see `references/cli.md` |
| `--strict` | Write nothing on any unresolved warning (rule engine, diagram integrity, serialization). A DI05 that hint `H15` names (format 2.x: no participant order avoids it) is printed but not counted. |
| `--optimize` (or `--mode=optimize`, `--mode=soll`) | Enable the opt-in Optimization Advisory layer |
| `--refine` | Switch every visual-refinement pass on (lane compaction and label repair already are by default) |
| `--no-refine` | Switch every visual-refinement pass off (mutually exclusive with `--refine`) |
| `--wrap` | Wrap long chains (> 20 nodes) into rows with ELK; independent of `--refine`. With lanes it is accepted, but the result is a staircase: leave it off for a laned model (see Known Limitations in CLAUDE.md) |
| `--drill-down` | Emit the parent diagram plus one diagram per expanded subprocess (a collapsed one gets none, see [Known limitations](#known-limitations)) |
| `--no-bend-rule` / `--bend-rule` | Switch the bend rule off / force it on (on by default) |
| `--no-label-avoidance` / `--label-avoidance` | Switch off / force on moving event and gateway labels off flows (on by default) |
| `--no-foreign-shape-repair` / `--foreign-shape-repair` | Switch off / force on re-routing flows that run through a foreign shape (on by default) |
| `--sub-planes` / `--no-sub-planes` | Give the content of every collapsed subprocess a diagram of its own in the `.bpmn`, for drill-down in a BPMN editor (off by default) |
| `--view <name\|path>` | Apply a view (see [Views](#views)) |
| `--catalog <path>` | The actor catalogue of a format 2.x model (see [Format 2.0](#format-20-catalogue-and-lane-views)) |
| `--tables` / `--tables=role\|unit` | Format 2.x: also write `<output>.tables.md`, the responsibility matrix and the data access table |
| `--decisions <a.json,b.dmn>` | Put each `businessRuleTask`'s decision table into its documentation (see [DMN Support](#dmn-support-opt-in)) |
| `-h` / `--help` | Print the usage line, exit 0 |

The complete list, with every value and refusal, is in [`references/cli.md`](references/cli.md). An unknown
flag stops the run with exit 2 and names the nearest known flag (`--strcit` → `--strict`).

All CLI examples in this README run from `scripts/`, like the Quick Start. The CLI also gates on
the two integrity passes: an ERROR from the diagram check (DI) or the net check (NC) aborts, and
`--strict` makes their warnings fatal too (NC INFO findings are printed, never fatal).

### Install as a package

The package is not on npm. Each GitHub release carries it as an asset, `bpmn-generator-<version>.tgz`;
install that file into your project:

```bash
gh release download v4.2.0 --repo Stieges/bpmn-generator --pattern '*.tgz'   # or download it from the release page
npm install ./bpmn-generator-4.2.0.tgz
```

In a checkout, `cd scripts && npm pack` builds the same file. (The repository root has no
`package.json`, so `npm install github:Stieges/bpmn-generator` does not work.)

`bpmn-generator` (directory `scripts/`) exports `.` (`runPipeline` and the pipeline modules),
`./import` (`bpmnToLogicCore`), `./validate` (`validateLogicCore`, `validateModel`), `./orchestrator`
(`orchestrate`) and `./ontology` (the vocabulary, see below). The package also ships the CLIs
(`bpmn/`, `dmn/`, `scenarios/`, under `node_modules/bpmn-generator/` after the install), the
HTTP and MCP servers and `config.json`. The `rules/` profiles and the `views/` live outside the package:
in an npm install, MCP profile names and view names are refused, and profile and view files are read
by path.

## Usage as Claude Code Skill

Claude Code loads a skill from a directory with a `SKILL.md` in it: `.claude/skills/<name>/` in a
project, or `~/.claude/skills/<name>/` for every project. The skill needs `references/`, `scripts/` and
`views/` beside its `SKILL.md`, which is what the `.skill` bundle holds.

### From the release asset

Each GitHub release carries `bpmn-generator.skill`, a ZIP with `SKILL.md` at its root. Unpack it into
a skill directory and install the runtime dependencies once:

```bash
gh release download v4.2.0 --repo Stieges/bpmn-generator --pattern '*.skill'
mkdir -p .claude/skills/bpmn-generator
unzip bpmn-generator.skill -d .claude/skills/bpmn-generator
cd .claude/skills/bpmn-generator/scripts && npm install --omit=dev
```

### Building the .skill file

`cd scripts && npm run build:skill` produces `bpmn-generator.skill` at the repo root (gitignored
— rebuild on demand, not committed). It contains:
- `SKILL.md` — Skill definition
- `references/` — schemas, prompt templates, the modelling, DMN, CLI, round-trip and redesign
  guides SKILL.md links to, the inline template
- `scripts/` — the modules the CLIs named in `SKILL.md` and its reference files import
  (`bpmn/pipeline.js`, `bpmn/import.js`, `bpmn/migrate.js`, `bpmn/redesign-cli.js`, `dmn/pipeline.js`,
  `dmn/import.js`, `scenarios/pipeline.js` and their import closure), `config.json`, `package.json`
- `views/` — the shipped views, so `--view=<name>` works in the unpacked bundle as in a checkout
- `LICENSE`

The bundle holds what the skill runs and nothing else: the orchestrator, the HTTP and MCP servers
and `agents/` need a checkout or the npm package, `robustness/` a checkout. The `rules/` profiles
are not bundled: the CLIs take no profile name and no shipped view names one. The build walks the
imports from every entry point and aborts if one reaches a module it does not bundle.
`npm install --omit=dev` inside the unpacked `scripts/` is still required.

## Module Architecture

The subsystems and their key files. The full per-module inventory, with every module's
dependencies, is the **Architecture** section of [CLAUDE.md](CLAUDE.md) — kept in one place so it
cannot drift in three.

```
scripts/
├── bpmn/         Core BPMN pipeline (runs on every generate call)
│                 pipeline.js (runPipeline + CLI) · validate.js / rules.js (42 BPMN rules) ·
│                 workflow-net.js + net-check.js (Petri net, NC01–NC06) · topology.js ·
│                 layout.js (ElkJS) · layout-stage.js · sub-planes.js · coordinates.js · edge-simplify.js,
│                 orthogonal-router.js, bend-rule.js (routing repair) · visual-refinement.js · di-check.js (DI01–DI12) ·
│                 bpmn-xml.js · svg.js · icons.js · dot.js · import.js / moddle-import.js
│                 (BPMN → Logic-Core) · schema-gate.js · types.js · constants.js ·
│                 optimize.js (O01–O04, opt-in) · scenario-rules.js (SC01, SC06)
│                 redesign-cli.js, redesign.js, redesign-core.js — redesign toolbox (opt-in)
├── dmn/          DMN 1.3 pipeline (opt-in; runPipeline reaches only the table text)
│                 pipeline.js (runDmnPipeline + CLI) · rules.js (19 DMN rules) · layout.js ·
│                 coordinates.js · di-check.js (DD01–DD03) · dmn-xml.js · svg.js + pathmap.js
│                 (DRD SVG) · table.js, table-text.js, table-svg.js, table-html.js, doc.js
│                 (decision tables) · load-decisions.js · import.js +
│                 import-scope.js (DMN → Decision-Core, IM01–IM09) · scenario-rules.js (SC04, SC05)
├── scenarios/    Scenario enumeration (opt-in): pipeline.js (runScenarioPipeline + CLI),
│                 enumerate.js, collaboration.js, decision-table.js, bridge.js, format.js
├── cross/        Cross-notation: rules.js (SC02, SC03 — decisionRef ↔ DMN), decision-doc.js
│                 (a Business Rule Task's decision table in its documentation)
├── shared/       Format-independent core: utils.js (config), ontology.js, rule-profile.js,
│                 rule-register.js, rule-catalog.js, resource-paths.js, geometry.js, text-layout.js, outbound-url.js (SSRF guard),
│                 safe-text.js, entry-point.js, png.js, version.js
├── rulesets/     derive.mjs (rule register → rule and layer nodes of the ontology)
├── fonts/        Arimo-Regular.ttf + OFL.txt (the PNG preview's font)
├── agents/       Multi-agent orchestration: modeler.js, reviewer.js, layout.js, compliance.js,
│                 chat.js, prompt-sections.js, llm-provider.js
├── robustness/   Synthetic-data + benchmarking subsystem (see its README.md)
├── orchestrator.js           Multi-agent state machine + CLI
├── http-server.js            HTTP API (8 endpoints)
├── mcp-bpmn-server.js        MCP server (4 tools)
├── audit.js, delivery.js     Audit log, webhook delivery + dead letter
├── evaluate-slm.js, prepare-training-data.js   SLM evaluation and training-data prep
├── config.json               Externalized constants (shapes, colors, gaps, switches)
└── package.json              Runtime deps: elkjs, bpmn-moddle, dmn-moddle, @modelcontextprotocol/sdk, ajv, ajv-formats (+ optional @resvg/resvg-wasm, only for --png)
```

Run `cd scripts && npm test` for the current test count (Jest, ES Modules) — it changes often enough
that a number here would go stale immediately; CI enforces it stays green.

The import graph is acyclic. `dmn/` never imports `bpmn/`; `bpmn/` imports only
`cross/decision-doc.js` (from `pipeline.js`, for the `decisions` option — no rule module of another
notation is in `runPipeline`'s import closure); `shared/` imports neither; `scenarios/` and `cross/`
are the only places the two notations meet.

## Repo Structure

```
bpmn-generator/
├── README.md, CHANGELOG.md, ROADMAP.md   Overview, version history, roadmap
├── SKILL.md                              Claude Code skill definition
├── CLAUDE.md, AGENTS.md                  Instructions for coding agents
├── CONTRIBUTING.md, SECURITY.md          Contribution guide, threat model + dependency policy
├── COMPATIBILITY.md, EVALUATION.md       bpmn.io compatibility report, benchmark + competitor matrix
├── LICENSE, THIRD-PARTY-NOTICES.md       MIT license, dependency licenses
├── .github/                              CI workflows and the docs gate
├── references/
│   ├── input-schema.json                 Logic-Core JSON Schema (draft 2020-12); prose in logic-core-schema.md
│   ├── decision-core-schema.json         Decision-Core (DMN) JSON Schema
│   ├── ontology.jsonld                   Vocabulary + rule catalog (node types, markers, rules, layers)
│   ├── rulesets/                         Rule register: one file per rule (title, description, source, severity)
│   ├── rule-schema.json, ruleset-schema.json   Schemas of the rule register
│   ├── rule-profile-schema.json          Schema every rule profile must pass
│   ├── api-reference.md, api-schema.json HTTP/MCP reference and the response contract
│   ├── fachliches-regelwerk.md           Rule documentation (overview tables, reasoning per rule)
│   ├── omg-compliance.md                 OMG BPMN 2.0.2 compliance mapping
│   ├── prompt-template.md                LLM prompt templates + few-shot patterns
│   ├── inline-template.md                HTML template for browser-side ElkJS
│   ├── omg-spec/                         Normative DMN 1.3 XSDs
│   └── review-set/                       Third-party fixtures for visual review (sources and licenses in its README)
├── rules/                                Rule profiles (default, strict, DMN default/best-practice; custom/)
├── views/                                Views (default, explicit-joins, aligned-ports, centered-ports, rollen, einheiten, organigramm, systeme, ueberblick, schleifen-vorwaerts, lint-sauber, seitenregel): named processing settings outside the model
├── scripts/                              Pipeline modules (see above)
├── docs/                                 Screenshots and guides
└── tests/
    ├── fixtures/                         Test inputs (Logic-Core, Decision-Core) + golden files
    └── bench/                            Benchmark outputs (e.g. the bpmn-auto-layout comparison)
```

## Rule Engine

42 BPMN rules across 5 layers with configurable severity via JSON profiles (SC01 and SC06 run in the scenario pipeline and cannot be switched by a profile). The authoritative catalog lives in [`references/fachliches-regelwerk.md`](references/fachliches-regelwerk.md); this README does not duplicate per-rule descriptions.

| Layer | Severity | Rules | Examples |
|-------|----------|-------|----------|
| Soundness | ERROR | S01-S17 | Start/End events, deadlocks, boundary events |
| Style | WARNING | M01-M13 (M05 and M06 check message flow and event names only under a declared `language`) | Naming conventions, gateway labels |
| Pragmatics | INFO | P01-P03 | Complexity metrics |
| Workflow-Net | ERROR/WARNING | WF01-WF03 (opt-in); SC01, SC06 (scenario pipeline) | Liveness, boundedness, deadlock-freedom (opt-in) |
| Optimization | ADVISORY | O01-O04 | Redesign opportunities — `optimize`/`soll` mode only (opt-in); each names a transform in the redesign toolbox |

Three more rule sets exist beside it: 19 DMN rules, 3 layers (see [DMN Support](#dmn-support-opt-in)),
2 cross-notation rules, 1 layer (SC02/SC03, see [Scenario Enumeration](#scenario-enumeration-opt-in)),
and 1 controls rule, 1 layer (K01, WARNING, on by default: whoever approves has not performed what the
approval secures; it looks only at steps marked with `control`).

**Profiles** (`rules/*.json`) switch layers and rules and override severities. How each interface
takes one:

| Interface | `ruleProfile` |
|---|---|
| CLI | none — the CLI runs the built-in defaults (no profile) |
| Library | `runPipeline(lc, { ruleProfile: '../rules/strict-profile.json' })` (a path) or an inline object |
| HTTP | an inline object only; it may raise soundness rules, never disable the soundness layer or lower one of its rules |
| MCP | a profile *name* resolved inside the repository's `rules/` (refused in an npm install, which has no `rules/`) |

Every profile passes a size/depth bound and `references/rule-profile-schema.json` before a rule
reads it. A profile file that is not JSON, an unknown severity, or `ADVISORY` outside the
optimization layer refuses the profile; an unknown rule id or layer is a warning. The WF layer is
opt-in: it runs only when a profile enables `workflow_net` (`rules/default-profile.json` leaves it
off). See
[`references/fachliches-regelwerk.md`](references/fachliches-regelwerk.md) for full rule
documentation.

**Rule sets** go further than a profile: a set also sets rule parameters, builds on other sets
(`extends`) and is identified in the result (`validation.rulesFingerprint`, `bg:rules` in the XML).
It replaces the profile of a call and can never weaken the soundness layer. A set can bring rules of
its own without code (which symbols may occur, how a name starts, ends or is built, with a message
template per language and self-tests) and language packs that change the word lists of the naming
rules. `tests/fixtures/rulesets/bibliothek/` is a complete example. `namePattern`, a regular
expression, comes from the operator only (not over HTTP): one with nested repetition can take
exponential time on a name.

| Interface | `rules` |
|---|---|
| CLI (BPMN and DMN) | `--rules=<name\|path/to/set.json>`, `--rules-dir=<dir>` for further folders, `--message-language=<tag>` for the messages of its rules |
| Library | `runPipeline(lc, { rules, rulesDirs })`: a name, a path or an inline object |
| HTTP | an inline object only, extending shipped sets only |
| MCP | a set *name*; the server is started with `--rules-dir=<dir>`, `--default-rules=<name>` or `BPMN_RULESETS` |

See [`references/api-reference.md`](references/api-reference.md), "Rule sets", and
[`references/fachliches-regelwerk.md`](references/fachliches-regelwerk.md), "Regelsets".

### Naming languages

Set the optional top-level `language` of a model (`"de"`, `"en"`, `"en-GB"`; both input formats)
and the naming rules judge its labels by that language's convention: German is verb-last (`Antrag
prüfen`), English verb-first (`Review application`). It applies to M01 (tasks, sub-process and
call-activity names, at every level), M02 (gateway questions), M05 (message-flow names) and M06
(event names), and it selects the keywords that infer an event's marker from its name (hints
`H10`, `H11`). To keep an event plain whatever its name says, set `marker: "none"` (end and
intermediate throw events, start events outside an event subprocess; with or without `language`); the XML writes it as `bg:marker="none"` on the event. The XML carries the language as `bg:language` on `bpmn:definitions` and the importers read it
back. Without the field nothing changes: M01 is the legacy `Objekt+Verb` heuristic and M05 and M06
stay silent. A valid tag with no word lists here (`fr`) skips M01, M05 and M06 and gives hint `H12`;
labels that look like another supported language give `H13`. A model with English names should declare `"language": "en"`; without it M01 judges them by the German `Objekt+Verb` heuristic.

No word list holds every English verb, so under `en` M01 flags a task name only on evidence of a
wrong form (`Check`, `Step 3`, `Checking invoice`, `Invoice checked`, `Invoice is checked`, `The
invoice`, `Path A`). A name whose first word is simply not in the verb list passes, and the model
gets one hint `H14` naming up to ten such words: `Invoice customer` gives `'Invoice'`. If the word
is a verb nothing is wrong. The verb list is read only to recognise a word as a verb, so a shorter
list gives more hints, never more findings. The remedy, for that hint or for a correct label a rule flags, is data, not code.
Point `BPMN_NAMING` at a JSON file that adds words to, or removes words from, the lists of a
shipped language:

```json
{ "languages": { "en": { "add": { "verbs": ["invoice"] } } } }
```

Twelve flat lists can be extended: `verbs`, `verbPhrases`, `nounVerbHomographs`, `stateWords`,
`nounStarters`, `messageNouns`, `stateMarkers`, `participleHomographs`, `geInfinitives`,
`adjectiveStoplist`, `compoundExceptions` and `expiryWords` (each language uses the lists it has). Words are added first, then removed. Each shipped data file
(`references/naming/<language>.json`) says why its lists exist in the optional top-level `purpose`
and `listNotes` (one sentence per list); they are documentation only, no rule reads them, and the
overlay format has no such fields. The conventions per language are in
[`references/modeling-guide.md`](references/modeling-guide.md).

## Views

A view is a small named JSON file that decides how a model is processed: which rule profile
applies, which layout switches are set, and which derivations run. Model + view = output. The
model (Logic-Core JSON) holds what the author knows about the process; a view adds no knowledge
about the process. Views live outside the model, under [`views/`](views/), and each file passes
[`references/view-schema.json`](references/view-schema.json) before anything reads it. The loader
is `scripts/shared/view.js`.

```json
{
  "view": "explicit-joins",
  "version": "1.0",
  "description": "Makes joins explicit: a task that several flows enter gets a joining gateway in front of it.",
  "derivations": { "joinGateways": true }
}
```

The format: `view` (the name), `version` (`"1.0"`), and the optional `description`, `ruleProfile`
(the *name* of a rule profile or a rule set), `layout` (`bendRule`, `nodeLabelsAvoidFlows`, `foreignShapeRepair`, `collapsedSubPlanes`, `alignParticipantPorts`,
`visualRefinement`, `poolOrder`, `elkWrapping`, `cycleBreaking`, `layerSpacing`, `reserveAttachedSpace`, `sideBendBudget`), `lanes` (format 2.x models), `derivations` (`joinGateways`, `mixedGateways`) and `hide` (`automatic`, `types`, `steps`; format 2.x models, see `references/logic-core-schema.md`, "Hiding steps"). Unknown keys are
rejected at every level.

Twelve views ship. `centered-ports` switches `layout.alignParticipantPorts` off: a message flow to or from a participant (a black-box pool, or an expanded pool named as endpoint) then docks at the middle of the participant's band, as it did before docking level with its other end became the default. `aligned-ports` sets the same key to `true`; that is the default now, so the view is kept as a compatibility alias and its diagram equals a call without a view (the `.bpmn` of a format 2.x model records the view's name, as with every view). `rollen`, `einheiten`, `organigramm` (units nested along `partOf`) and `systeme` (one lane per system of the task, format 2.1) form the lanes of a format 2.x model. `ueberblick` forms role lanes and hides the automatic steps (an automatic task without a performer): the diagram is an overview, the model, the rule verdict and the tables stay complete, and the flows are bridged around what is left out. A view of your own can hide steps by type or by id (`hide`, see `references/logic-core-schema.md`, "Hiding steps"); the diagram of such a view is read-only, so save it as `<process>.<view>.bpmn`. `schleifen-vorwaerts` sets `layout.cycleBreaking` to `depth-first`: a review loop reads from left to right, and only the flow that closes it runs back. Without it the layout can place the start of such a loop on the right and run a forward flow from right to left. The price: the diagram gets wider, and the closing flow can get long and cross other flows or a label (hint H18); a process without a loop normally stays as it is. `seitenregel` sets `layout.sideBendBudget` to 1: a forward flow leaves a step or event to the right and enters one from the left, even if that takes one bend more. This turns the usual order round, in which the fewest bends come first, so a flow also keeps a bend it could lose when losing it would cost a side. Gateways stay free, a flow that closes a loop keeps its route, and a flow stays as it is where no clear route has the better sides. The price is about one bend in six more, and in busy places flows into or out of the same node cross more often (figures in the CHANGELOG). `default` derives nothing, and its output is byte-identical to a call without a
view. `explicit-joins` switches on the join-gateway derivation and names no rule profile. `lint-sauber` removes the findings of `bpmnlint` that the generator causes: see "A diagram bpmnlint accepts" below. Like the
`rules/` profiles, the `views/` files are part of a repository checkout and live outside the npm
package: in an npm install, view names are refused and view files are read by path. A small view can be given
inline instead, for example `{"view":"schleifen-vorwaerts","version":"1.0","layout":{"cycleBreaking":"depth-first"}}`.

Precedence: an explicit option of the call wins over the view's value, which wins over
`scripts/config.json`.

| Interface | How a view is passed |
|---|---|
| CLI | `--view=<name\|path>` or `--view <name\|path>`: a value that looks like a view name is looked up in `views/`, anything else is read as a file |
| Library | `runPipeline(lc, { view })` with a path or an inline object |
| MCP | `view` as a shipped view name or an inline view object on `generate_bpmn`, `validate_bpmn` and `orchestrate_bpmn`; an inline object must not carry `ruleProfile` (give the tool argument `ruleProfile`) |
| HTTP | `view` as an inline object on `/api/v1/generate`, `/api/v1/validate` and `/api/v1/orchestrate`; it must not carry `ruleProfile` (the request's own `ruleProfile` field applies). A rejected view answers `400` with status `view_error` |

### A diagram bpmnlint accepts

`--view=lint-sauber` switches on both derivations below and `layout.collapsedSubPlanes` (a diagram of its own for the content of every collapsed subprocess). Over MCP the name works too; over HTTP, or as an inline view, give the same keys:

```json
{"view":"lint-sauber","version":"1.0","derivations":{"joinGateways":true,"mixedGateways":true},"layout":{"collapsedSubPlanes":true}}
```

What it promises is **no finding of class generator** under `bpmnlint:recommended` on the bundled example models, not an empty report: findings the model itself causes stay (in deliberately odd fixtures: a subprocess without start and end event, a gateway with one flow in and one out, a start event with several flows out), and each is pinned with its reason in `tests/bench/bpmnlint-known-findings.json`. A mixed complex gateway is left alone, and what a sub-plane does not draw (a message flow or association that ends inside a collapsed subprocess, the data references of a step in one) stays in the XML only, where `bpmnlint` can report it as `no-bpmndi`. Importing the `.bpmn` gives the same model as without the derivations. The picture changes: the added gateways move things, so a diagram usually gets somewhat longer and larger (the figures are in the CHANGELOG).

A call takes one view. To have lanes as well (format 2.x), write a view file of your own with the same keys, for example `{"view":"rollen-lint","version":"1.0","lanes":"role","derivations":{"joinGateways":true,"mixedGateways":true},"layout":{"collapsedSubPlanes":true}}`.

### The join-gateway derivation

With `derivations.joinGateways: true`, the pipeline inserts an exclusive join gateway in front of
every node that is not a gateway and has two or more incoming sequence flows, except an event an
event-based gateway leads to (a join there would separate the gateway from the event it waits for). This
holds inside subprocesses too, expanded or collapsed, at every nesting level: the gateway and its
onward flow become children of the subprocess that holds the node (in a collapsed subprocess they are in
the XML only, like every child there: the picture shows none of them). It works on its own
copy: the author's model is never changed, and validation and the rules judge that model. The new
elements get the ids `gw_join_<target>` and `flow_<gateway>_<target>` (`_2`, `_3`, … on a
collision), and both are marked in the XML: the gateway with `<bg:derived>joinGateway</bg:derived>`,
its onward flow with `<bg:derived>joinGatewayFlow</bg:derived>`, each in its `extensionElements`.

On import (both importers, so MCP `import_bpmn` and `POST /api/v1/import` too), a derived gateway
that nobody changed is removed again together with its onward flow, and its incoming flows point at
the original target. A gateway a person changed in a modeler stays a real gateway: a new name or
type, a second outgoing flow, a label, condition or missing marker on its outgoing flow, that flow
re-pointed at another element, no incoming flow left, documentation, an extra extension element, a
foreign attribute, an artefact attached to the gateway or to its outgoing flow (also inside a subprocess), or another lane
than that of the node it leads to. Removal only
undoes what the derivation can produce: the onward flow ends at a node of the same process that is
not a gateway, and at least one flow enters the gateway. Imported XML is not trusted, so anything
else keeps the gateway and never changes what the process does.

Each derived gateway is reported as hint `H01` in `validation.hints` (`{ code, message, elements }`,
where `elements` is `[gatewayId, targetId, flowId]`, `flowId` being its onward flow); the CLI prints
it as `ℹ [H01] …`. Hints never fail `--strict`, and `validation.infos` is unchanged.

For every example model, importing the diagram generated with `explicit-joins` gives the same model
as importing the one generated with the default view. 15 of the 32 example models get at least one
derived gateway (19 in total, two of them inside a subprocess).

### The mixed-gateway derivation

A mixed gateway gathers several flows and splits into several at once, which BPMN allows but which is hard
to read and which `bpmnlint` reports (`no-gateway-join-fork`). With `derivations.mixedGateways: true` the
pipeline puts a join in front of it, and the gateway keeps its id, name, conditions and default and only
splits. The shipped view `lint-sauber` sets the key together with others; for this key alone pass a view file or an inline view:

```json
{ "view": "my-view", "version": "1.0", "derivations": { "joinGateways": true, "mixedGateways": true } }
```

| Mixed gateway | Join in front of it |
|---|---|
| exclusive | exclusive |
| inclusive | inclusive |
| parallel | parallel |
| event-based | exclusive (the gateway stays event-based) |
| complex | none: it stays mixed, and `bpmnlint` still reports it |

The join gets the id `gw_mixed_<gateway>`, the gateway's lane and the marker
`<bg:derived>mixedGatewayJoin</bg:derived>`; its onward flow, the hint `H01`, the subprocesses and the
import work as for the join-gateway derivation. The import folds the join back only while nobody changed it:
it still has the type from the table and at least two flows in, and its onward flow is the only one into
the gateway, which still splits.

What it costs: one more gateway and flow per mixed gateway, so the drawing gets larger and its flows longer.
Measured on the three test models with such a gateway, `mixedGateways` alone against no view:

| Model | Bends | Length of the sequence flows | Area of the nodes |
|---|---|---|---|
| `bibliothek-ausleihe-gemischt` (two exclusive) | 8 to 10 | +8.7 % | +17.0 % |
| `raumbuchung-gemischt-parallel` (one parallel) | 5 to 4 | +5.1 % | +14.8 % |
| `sichten/bibliothek-ereignis-gemischt` (one event-based) | 4 to 4 | +24.9 % | +20.3 % |

In the parallel model two flows no longer run on top of each other (41 px before). Where a loop returns to the
gateway, the flow from the join to the gateway is not straight. A model without a mixed gateway does not change.

The view can also add layout warnings (DI08, DI09, DI11, DI12), and `--strict` then fails although the model
passes without the view. This happens mainly in models with a loop back to the gateway: of 48 generated
models, none of the 8 without a loop got a warning, 9 of the 40 with one got more warnings than before and 6
got fewer. A flow from the gateway straight back to itself is the worst case (4 of 8). It is a limit of the
layout, not of the derivation: the same model with the join drawn by hand gives the same drawing and warnings.

### Format 2.0: catalogue and lane views

Format 2.0 (`"$schemaVersion": "2.0"`, schema [`references/input-schema-v2.json`](references/input-schema-v2.json)) has no
lanes in the model. Steps carry `assignments` (a responsibility type such as `D`, the performer, and an actor
id) that point into an actor catalogue. The catalogue is passed with `--catalog <path>` on the CLI, named by the
model's `"catalog"` field, or passed as an object to `runPipeline(model, { catalog })`. The view decides the lanes:
[`views/rollen-view.json`](views/rollen-view.json) gives one lane per performer, [`views/einheiten-view.json`](views/einheiten-view.json)
one lane per unit of the performer, [`views/organigramm-view.json`](views/organigramm-view.json) unit lanes nested along
the organigram (`partOf` on units), [`views/systeme-view.json`](views/systeme-view.json) one lane per system of the task
(`systems` in the catalogue and `system` on a task, format `"2.1"`; a task without system goes to `(System nicht erhoben)`);
without a lanes view a 2.0 model gets role lanes. A view of your own can also put automatic steps without performer into a lane `(automatisch)` (`"automatic": "lane"`, see `references/logic-core-schema.md`), or, in the system lanes, a merge gateway into the lane its predecessors agree on instead of its successor's (`"lanes": { "by": "system", "mergeLane": "predecessors" }`, see [`docs/roles-and-systems.md`](docs/roles-and-systems.md)). A model's own `actors` beside a
catalogue replace entries by id or add new ones (hint H09). The CLI generate path, `runPipeline`, `validateModel`,
`orchestrate`, MCP `generate_bpmn`, `validate_bpmn` and `orchestrate_bpmn` and HTTP `/generate`, `/validate` and
`/orchestrate` accept 2.0; MCP and HTTP take the catalogue as an embedded `catalog` object, never a path. Redesign
and the scenario pipeline refuse it. The rules for lanes, placeholders and hints are in
[`references/logic-core-schema.md`](references/logic-core-schema.md#format-20-catalogue-and-lane-views).

The messages of the 2.0-specific path (catalogue, format, lane formation, import notice) carry a code: strings lead with
`[<code>] `, objects carry `code` (`validation.findings` on 2.x runs, import `notices`, `code` on HTTP error bodies,
`messageCode` on `CatalogRejectedError`). Rule messages (S, M, P, WF) keep their text unprefixed and get their id only as
`code` in `validation.findings`. A 1.x model's messages carry no code (its hints do, like every hint). The table is in
[`references/api-reference.md`](references/api-reference.md#message-codes).

### Translating a 1.x model to format 2.x

A lanes view (`rollen`, `einheiten`, `organigramm`, `systeme`) on a 1.x model is a view error, because a 1.x model carries its own
lanes. To use the views on one, translate it first:

```bash
cd scripts
node bpmn/migrate.js ../my-process.json out/my-process     # out/my-process.json, .catalog.json, .migrate-report.json
node bpmn/pipeline.js out/my-process.json out/my-process --view=rollen
```

Each lane becomes an actor without `kind`, each activity of a process with lanes gets the assignment of
its lane (or role), each `system` on a task becomes a system of the catalogue (the model is then format `"2.1"`), and the report lists what to
check (hint H07, codes MG01-MG10). A data object or data store becomes a data item of the catalogue and
each association to an activity becomes a `dataAccess` entry of that activity (the model is then format
`"2.1"`). What format 2.x cannot hold, such as a `system` off a task, is refused (MG02) unless you pass
`--drop-unsupported`. All 33 of the 33 1.x test fixtures translate as they are.
Under `einheiten` a migrated top-level lane has no unit, so its nodes land in "(Einheit nicht erhoben)"
until you add units to the catalogue. `migrate` is a CLI (`node bpmn/migrate.js`); in a checkout the
function `migrateModel` of `scripts/bpmn/migrate.js` does the same. There is no package export, MCP tool or
HTTP endpoint for it. Mapping: [`references/logic-core-schema.md`](references/logic-core-schema.md#translating-1x-models);
flags and exit codes: [`references/cli.md`](references/cli.md#migrate-1x-to-20).

## Programmatic API

```javascript
import { runPipeline } from 'bpmn-generator';   // in a checkout: './bpmn/pipeline.js'

const logicCore = { nodes: [...], edges: [...] };
const result = await runPipeline(logicCore);

// result.bpmnXml    — BPMN 2.0 XML string (or null on validation error)
// result.svg        — SVG string
// result.coordMap   — coordinate map
// result.diagnostics — post-layout DI integrity, DI01–DI12 ({ ok, issues }) — separate from
//                       validation, since the rule engine never sees a coordinate
// result.netDiagnostics — Petri-net translation integrity, NC01–NC06 ({ ok, issues }; null when
//                       validation failed) — whether the net the WF rules judge is the model
// result.validation — { errors, warnings, advisories, metrics, hints, infos?, xmlWarnings?,
//                       findings? } — hints always (an array), findings on format 2.x runs only;
//                       xmlWarnings comes from re-parsing the generated XML through bpmn-moddle —
//                       it is what --strict's serialization check gates on
```

Individual modules can be imported directly:

```javascript
import { validateLogicCore } from './bpmn/validate.js';
import { generateBpmnXml } from './bpmn/bpmn-xml.js';
import { generateSvg } from './bpmn/svg.js';
import { logicCoreToDot, dotToLogicCore } from './bpmn/dot.js';
```

### Reading the ontology from another package

The vocabulary (`references/ontology.jsonld`) is exported as `bpmn-generator/ontology`.
Node cannot `import` a `.jsonld` file (`ERR_UNKNOWN_FILE_EXTENSION`); resolve the path and parse it
as plain JSON:

```javascript
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = fileURLToPath(import.meta.resolve('bpmn-generator/ontology'));
const ontology = JSON.parse(readFileSync(path, 'utf8'));   // CommonJS: require.resolve(...)
```

## Features

- **Multi-pool collaborations** with message flows
- **All BPMN 2.0 task types** (User, Service, Script, Send, Receive, Manual, Business Rule)
- **Call Activity, Sub-Process, Transaction** with correct rendering
- **Expanded sub-processes** with inline children
- **Boundary events** (timer, error, message, signal, escalation — interrupting/non-interrupting)
- **All gateway types** with correct `gatewayDirection` (Diverging/Converging/Mixed)
- **Loop/multi-instance markers** (standard loop, parallel MI, sequential MI)
- **Data objects**, data stores, text annotations, groups, associations
- **Collapsed pools** (black-box participants)
- **Roles and systems on an activity** (`role` → BPMN `performer`/`resource`, `system` → extension element; data only, the drawing is unchanged) — to *show* roles and systems as lanes or pools today, see [docs/roles-and-systems.md](docs/roles-and-systems.md)
- **Round-tripping** (BPMN XML → Logic-Core JSON → BPMN XML)
- **DOT format** (Graphviz export + import for visualization)
- **Inline mode** (browser-side ElkJS rendering without Node.js)
- **Configurable rule engine** (42 BPMN rules, 5 layers, JSON profiles)
- **Integrity checks on every run** — Petri-net translation (NC01–NC06) and post-layout diagram geometry (DI01–DI12), reported apart from the rule engine
- **Routing repair** — fewest-bends rule, crossing repair with an obstacle-aware orthogonal router, re-routing of flows through foreign shapes, event and gateway labels kept off flows
- **Ontology** — node types, markers and the rule catalog in one JSON-LD file ([`references/ontology.jsonld`](references/ontology.jsonld)), exported as `bpmn-generator/ontology`
- **Redesign toolbox** (5 deterministic process transforms with preview/apply, no LLM — see [Redesign Toolbox](#redesign-toolbox-opt-in))
- **DMN 1.3** decision models with DRD layout, DRD and decision-table SVG, decision tables as Markdown/HTML, and an importer with a loss report — see [DMN Support](#dmn-support-opt-in)
- **Scenario enumeration** over BPMN processes and DMN decision tables — see [Scenario Enumeration](#scenario-enumeration-opt-in)
- **OMG BPMN 2.0.2 compliant** XML output (ISO/IEC 19510:2013)
- **BPMN-in-Color** (bioc: namespace — per-node fill/stroke in XML + SVG)
- **Documentation View** (SVG tooltips + `--doc` Markdown companion)
- **Happy-Path Y-Leveling** (post-layout alignment, opt-in via `layout.happyPathLeveling`)
- **Visual refinement** (lane compaction and edge-label repair on by default, `--no-refine` switches them off — see below)
- **MCP Server** (generate, validate, import, orchestrate as MCP tools)
- **bpmn.io compatible** (verified with bpmn-js viewer)

### Visual Refinement

Post-layout coordinate transforms that polish BPMN diagrams without changing semantics. Each refinement pass has its own switch; both are on by default. `--refine` switches every pass on, `--no-refine` every pass off (the two are mutually exclusive). `--no-refine` restores the uncompacted lane geometry, not the pre-4.0 output as a whole: edge-label placement changed in every mode (labels beside their flow, message flows carry a label of their own, the SVG label backdrop is gone) and cannot be switched back.

- **`laneCompaction`** — `compactLanes`: reduces lane padding. Lanes keep their lane names whole in bpmn.io (`laneLabelFloor`) and sequence flows are kept `laneLineClearance` px off the lane separators. Diagrams with lanes or an expanded subprocess come out up to 29 % smaller in area (10–29 % on the seven golden fixtures; some diagrams are unchanged).
- **`edgeLabelCollisionRepair`** — edge label collision repair via bbox-nudge; it only moves labels, never a route.
- **Bend rule and node labels that avoid flows** are layout switches, not refinement passes, and are on by default (`layout.bendRule`, `layout.nodeLabelsAvoidFlows` in `scripts/config.json`): fewer bends, flows entering activities and events in flow direction, event and gateway labels moved off flows. Switch off per call with CLI `--no-bend-rule` / `--no-label-avoidance` (`--bend-rule` / `--label-avoidance` force a pass on; each pair is mutually exclusive), the booleans `bendRule` / `nodeLabelsAvoidFlows` on `POST /api/v1/generate`, `POST /api/v1/orchestrate` and the MCP tools `generate_bpmn` and `orchestrate_bpmn` (schema `$defs/LayoutSwitchOption` in [`references/api-schema.json`](references/api-schema.json); anything but a boolean is a `schema_error`), or `runPipeline(lc, { bendRule: false, nodeLabelsAvoidFlows: false })`. Project-wide, see the next paragraph.
- **Repair of flows through a foreign shape** is a layout switch too, on by default (`layout.foreignShapeRepair`): a sequence flow that runs through a task, event or gateway that is neither its source nor its target is re-routed, trading at most one crossing per shape. A flow that still runs through a shape or along an outline once every other pass is done gets one more search, which may trade two further crossings and only accepts a route with fewer findings. Switch off per call with CLI `--no-foreign-shape-repair` (`--foreign-shape-repair` forces it on), the boolean `foreignShapeRepair` on the same HTTP endpoints and MCP tools, or `runPipeline(lc, { foreignShapeRepair: false })`.
- **Gateway tips** are a layout switch, on by default (`layout.gatewayTips`; per call only `runPipeline(lc, { gatewayTips: false })`, no CLI flag or request option): every sequence flow of a gateway docks on a vertex of the diamond, one flow per vertex, when that costs the flow at most one extra bend per end and, on a loop-back spanning 300 px or more, no jog, and leads the flow through no task, event or gateway it was clear of; otherwise it keeps its dock on the facet. `false` gives the routes from before the pass.
- **ELK wrapping** is not a refinement pass but its own layout-level switch (opt-in): row wrapping of wide pipelines (> 20 nodes) via `layout.elkWrapping` (`off`/`auto`/`always`), `--wrap` or `runPipeline(lc, { elkWrapping: 'auto' })`; if ELK fails with wrapping on, the layout is retried without it and `validation.infos` says so. With lanes (or a format 2.x model, whose lanes the view forms) it is accepted but gives a staircase, see Known Limitations in CLAUDE.md.

**Configure (defaults shown, `scripts/config.json`):**

```json
{
  "visualRefinement": {
    "laneCompaction": true,
    "minLaneHeight": 80,
    "laneLineClearance": 10,
    "laneLabelFloor": true,
    "edgeLabelCollisionRepair": true,
    "edgeLabelMaxShift": 25
  }
}
```

**Project-wide without editing the package:** set the environment variable `BPMN_CONFIG` to a JSON file; it is merged over the shipped `scripts/config.json` one level deep, so it only needs the keys it changes. For example, to switch off the bend rule, the label avoidance and the foreign-shape repair:

```json
{ "layout": { "bendRule": false, "nodeLabelsAvoidFlows": false, "foreignShapeRepair": false } }
```

This switches those three passes off and nothing else; it does not give the routes of an earlier release. Other defaults change the drawing as well, among them `layout.gatewayTips` and `layout.alignParticipantPorts` (both `true`), and some changes have no switch at all, such as a boundary event on its host's top edge when the target of its flow lies above the host (#91). "Changes from rc.2 to watch for" and "Migrating from 3.6.0" in [CHANGELOG.md](CHANGELOG.md) list each change with its way back, where there is one.

```bash
BPMN_CONFIG=./my-bpmn-config.json node bpmn/pipeline.js input.json output
```

The variable is read once, when the generator is loaded (CLI, HTTP server, MCP server or library import).

`minLaneHeight` is the height floor for an empty lane, `laneLineClearance` the distance in px that a re-routed leg keeps from lane separators, `laneLabelFloor` keeps a lane tall enough for its longest label word, and `edgeLabelMaxShift` is the farthest in px a label may be nudged.

**Or per-call:**

```javascript
const result = await runPipeline(logicCore, { visualRefinement: { laneCompaction: false } });
```

`visualRefinement` is `true`, `false` or an object with the keys `laneCompaction` and `edgeLabelCollisionRepair` (booleans); any other key or a non-boolean value is rejected (`TypeError` in the library, `schema_error` over HTTP and MCP). The same option is accepted by `POST /api/v1/generate`, `POST /api/v1/orchestrate` and the MCP tools `generate_bpmn` and `orchestrate_bpmn` (schema `$defs/VisualRefinementOption` in [`references/api-schema.json`](references/api-schema.json)); `validate_bpmn` has no geometry and ignores it. Omitted, the `config.json` defaults apply.

## Multi-Agent Orchestration

The orchestrator chains 4 agents in a feedback loop until the diagram is valid and compliant:

```
Modeler (LLM) → Reviewer → Layout/Pipeline → Compliance → Done
   ↑               │              │
   └───────────────┘              │  (Review loop: max 3)
   ↑                              │
   └──────────────────────────────┘  (Layout loop: max 2)
```

```bash
# Review-only (no LLM needed):
node orchestrator.js --input logic-core.json --output /tmp/result
# A format 2.0 model: the catalogue from --catalog <path>, else from the model's "catalog" field
node orchestrator.js --input my-process.json --catalog my-catalog.json --output /tmp/result

# Full cycle with LLM (text → BPMN):
node orchestrator.js --text "Process description..." \
  --api-url https://api.example.com/v1 --api-key KEY --model gpt-4.1 \
  --output /tmp/result
```

The CLI writes `<output>.bpmn`, `<output>.svg` and `<output>.orchestration.json` (default output base
`/tmp/orchestrated`). Its flags:

| Flag | Effect |
|------|--------|
| `--input <file>` / `--text "<description>"` | a Logic-Core model, or a process description for the LLM (`--text` needs `--api-url`, `--api-key` and `--model`) |
| `--output <base>` | the output base |
| `--catalog <path>` | the catalogue of a format 2.x model given with `--input` |
| `--layout-review` | with `--text` only: the LLM also reviews the generated SVG, and a finding that needs a model change sends the model back to the Modeler (the layout loop, at most 2 rounds). Without an LLM it does nothing |
| `--timeout <seconds>` | LLM request timeout (default 120) |
| `--retries <n>` | attempts after the first on a transport error or an HTTP status of `llm.retry.statuses` in `config.json` (408, 429, 500, 502, 503, 504); default `llm.retry.retries` (3) |
| `--extra-body '<json>'` | extra fields for every LLM request, e.g. `'{"chat_template_kwargs":{"enable_thinking":false}}'` |

```javascript
import { orchestrate } from './orchestrator.js';

// Without LLM — review + generate + compliance only:
const result = await orchestrate(logicCoreJson);

// With LLM — full text-to-BPMN cycle:
const result = await orchestrate('Process description...', { llmProvider });
```

## MCP Server

The BPMN Generator can be used as an MCP (Model Context Protocol) server, exposing four tools:

| Tool | Description | Optional parameters (besides the required input) |
|------|-------------|------|
| `generate_bpmn` | Logic-Core JSON → BPMN 2.0 XML + SVG | `catalog` (an object, format 2.0), `mode`, `ruleProfile` (a name) or `rules` (a rule set name), `view` (a name or an inline object), `poolOrder`, `drillDown`, `include` (also `'tables'`, with `matrixBy`), `visualRefinement`, `bendRule`, `nodeLabelsAvoidFlows`, `foreignShapeRepair`, `collapsedSubPlanes` |
| `validate_bpmn` | Validate Logic-Core without generating output | `catalog` (an object, format 2.0), `mode`, `ruleProfile` or `rules`, `view` (a name or an inline object) |
| `import_bpmn` | BPMN 2.0 XML → Logic-Core JSON | — |
| `orchestrate_bpmn` | Multi-agent review + generate + compliance | `catalog` (an object, format 2.0), `mode`, `ruleProfile` or `rules`, `view` (a name or an inline object), `visualRefinement`, `bendRule`, `nodeLabelsAvoidFlows`, `foreignShapeRepair`, `collapsedSubPlanes` |

Every Logic-Core argument passes the same JSON Schema gate as the HTTP API. Parameter details:
[references/api-reference.md](references/api-reference.md).

### Configuration

Add to your `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "bpmn-generator": {
      "command": "node",
      "args": ["/path/to/scripts/mcp-bpmn-server.js"]
    }
  }
}
```

## HTTP API

The BPMN Generator also provides an HTTP API for multi-user access (CI/CD pipelines, web apps, external systems):

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/v1/generate` | Logic-Core JSON → BPMN 2.0 XML + SVG (a format 2.0 model with a body `catalog` object) |
| `POST` | `/api/v1/validate` | Validate Logic-Core without generating output |
| `POST` | `/api/v1/import` | BPMN 2.0 XML → Logic-Core JSON |
| `POST` | `/api/v1/orchestrate` | Multi-agent review + generate + compliance |
| `POST` | `/api/v1/chat` | Discovery conversation (pre-generation) |
| `POST` | `/api/v1/telemetry` | Frontend event log (best-effort) |
| `GET` | `/api/v1/config` | Frontend bootstrap (env-key status) |
| `GET` | `/health` | Health check (uptime, version) |

See [references/api-reference.md](references/api-reference.md) for full request/response schemas and error codes.

### Start

```bash
PORT=3000 node http-server.js        # from scripts/; BPMN_API_KEY is required when NODE_ENV=production
BPMN_API_KEY=<secret> HOST=0.0.0.0 PORT=3000 node http-server.js   # reachable from other hosts (e.g. in a container), with a key
```

The server binds to `127.0.0.1` by default, so only the same host reaches it. `HOST` names another
address to listen on (`0.0.0.0` for every IPv4 interface, `::` for every interface). On start it
logs the bound address, e.g. `BPMN Generator HTTP API listening on http://127.0.0.1:3000`.

Without `BPMN_API_KEY` the server runs in development mode and asks for no key (it logs
`Starting with no API key — dev mode only`); with `NODE_ENV=production` it refuses to start without
one. Before you set `HOST` to an address other hosts can reach, set `BPMN_API_KEY` as well: clients
then send it as the `X-API-Key` header. Without it anyone on the network can call the API, and with
`OPENAI_API_KEY` set on the server, `/api/v1/chat` and `/api/v1/orchestrate` on the server's LLM key.

### Request

```bash
curl -X POST http://localhost:3000/api/v1/generate \
  -H 'Content-Type: application/json' \
  -d '{"logicCore": {...}, "clientId": "my-app", "callbackUrl": "https://..."}'
```

Optional fields on `/api/v1/generate`: `mode` (`document`/`optimize`), `poolOrder`
(`auto`/`declared`), `ruleProfile` or `rules` (inline objects), `visualRefinement`, `bendRule`,
`nodeLabelsAvoidFlows`, `foreignShapeRepair`, `collapsedSubPlanes`, `callbackUrl` (async delivery with retry),
`clientId` (audit), `correlationId` (tracking, `^[A-Za-z0-9_-]{1,64}$`). The other endpoints take a
subset; [references/api-reference.md](references/api-reference.md) lists them per endpoint.

`view` (an inline view object, see [Views](#views)) is accepted by `/api/v1/generate`,
`/api/v1/validate` and `/api/v1/orchestrate`.

### Security defaults

| Variable | Effect |
|---|---|
| `HOST` | Address to listen on; default `127.0.0.1` (this host only). `HOST=0.0.0.0` makes the server reachable from the network — set it only with `BPMN_API_KEY` and behind a reverse proxy |
| `BPMN_API_KEY` | API key, sent as the `X-API-Key` header and compared in constant time. Required when `NODE_ENV=production` — the server refuses to start without it; optional in development |
| `LLM_BASE_URL_ALLOWLIST` | Comma-separated origins a client may name as `llmConfig.baseUrl`; empty (default) refuses every client `baseUrl` with a `400`. Without one the server's `OPENAI_BASE_URL` / `OPENAI_API_KEY` / `OPENAI_MODEL` apply |
| `LLM_EXTRA_BODY` | JSON object of extra request fields for the server's own LLM endpoint, e.g. `{"chat_template_kwargs":{"enable_thinking":false}}` to switch a thinking model off. Never taken from a client's `llmConfig`; a value that is not a JSON object fails the request |
| `TRUST_PROXY_HOPS` | Number of trusted reverse proxies; the rate limit then keys on the address they recorded in `X-Forwarded-For`. Set it only when the server is reachable exclusively through those proxies |
| `AUDIT_LOG_PATH` | Audit log file (default below) |
| `DEAD_LETTER_PATH` | Dead-letter directory (default below) |
| `BPMN_CONFIG` | JSON file merged over `config.json` (see [Visual Refinement](#visual-refinement)) |
| `BPMN_NAMING` | JSON file that adds words to, or removes words from, the naming word lists (see [Naming languages](#naming-languages)). Set by the operator, never taken from a request. The file is read once per process (the servers at start, the CLI and the library on first use); a change needs a restart. A file that is not usable stops the server at start; the `500` `naming data unavailable` is only a safeguard for a process that did not run that check (an embedding library caller) |

Fixed limits: 10 MB request body, 30 requests per minute per client; `/api/v1/chat` takes at most 50
`user`/`assistant` messages of at most 20 000 characters each. Every Logic-Core input passes
the JSON Schema gate; `callbackUrl` and an allowlisted `baseUrl` pass an SSRF guard (http/https
only, no credentials, internal and special-purpose addresses refused, connection pinned to the
checked address, redirects never followed). See [SECURITY.md](SECURITY.md) for the threat model.

### Observability

- **Audit log:** `<os.tmpdir>/bpmn-generator/audit/bpmn-generator.jsonl` by default, or `AUDIT_LOG_PATH` (append-only JSON Lines, metadata only). `npm run demo` writes it to an `audit/` directory next to the server instead
- **Dead letter:** `<os.tmpdir>/bpmn-generator/dead-letter/` by default, or `DEAD_LETTER_PATH` — one `<uuid>.json` per failed callback delivery

## Redesign Toolbox (opt-in)

Five deterministic transforms of a Logic-Core model, no LLM: `parallelize`, `mergeTasks`, `relane`,
`reorderKnockouts`, `isolateException`. Each optimization advisory (O01–O04, `--optimize`) names the
transform that addresses it. Preview is the default; nothing is written without `--apply`, and a
transform that would break soundness or touch a protected node refuses (non-zero exit, no file).

```bash
# Preview: is the transform feasible, and why (not)?
node bpmn/redesign-cli.js input.json parallelize --nodes task_a,task_b

# Apply and write (default output: input.soll.json, or -o out.json)
node bpmn/redesign-cli.js input.json relane --node task_a --lane Backoffice --apply
```

Required options per transform: `mergeTasks` `--nodes` + `--name`, `relane` `--node` + `--lane`,
`reorderKnockouts` `--nodes` + `--order`, `isolateException` `--end`, `--attach-to`, `--marker`,
`--cancel-activity true|false`; `--policy '{"protectNodes":[…],"protectLanes":[…]}'` protects
elements from any transform. Run the CLI without arguments for the full usage text (German).

## Scenario Enumeration (opt-in)

`scripts/scenarios/` enumerates every distinct path a token can take through a process or a
collaboration (cycles bounded per backward edge, parallel interleavings collapsed to one canonical
order), resolves each BPMN `decisionRef` against DMN decision tables, and analyzes those tables for
gaps and overlaps. Output is a JSON and a Markdown view, grouped around the happy path.

```bash
# Logic-Core → output.scenarios.json + output.scenarios.md
node scenarios/pipeline.js input.json output

# With DMN decisions (Decision-Core JSON or DMN XML, comma-separated, routed by content)
node scenarios/pipeline.js input.json output --decisions table.dmn,other.json

# Abort (no files written) on any finding, an incomplete enumeration or a lossy DMN import
node scenarios/pipeline.js input.json output --strict
```

It reports six rules, SC01–SC06: a branch no scenario takes (SC01), a `decisionRef` that resolves to
no or to several DMN decisions (SC02/SC03, the cross-notation rule set), a decision-table gap or an
overlap under hit policy UNIQUE (SC04/SC05), and improper completion (SC06). The scenario pipeline
takes no rule profile; a rule set (library option `rules` of `runScenarioPipeline`) switches them. Bounds live in
`config.json → scenarios`.

## DMN Support (opt-in)

Alongside the BPMN pipeline, `scripts/dmn/` generates DMN 1.3 decision models: JSON Decision-Core
→ schema gate → rule engine → ElkJS DRD (Decision Requirements Diagram) layout → coordinate
mapping → diagram integrity check → DMN 1.3 XML + DMNDI (via `dmn-moddle`) and the DRD as SVG,
drawn from the same coordinates as the DMNDI, the way dmn.io draws it. Output validates against
the normative `DMN13.xsd`.

This is a separate, sibling subsystem — `dmn/` never imports from `bpmn/`, and `runPipeline` reaches
it only for the opt-in `decisions` option (the decision table as text, never a DMN rule). It has its
own rule engine (19 DMN rules, 3 layers — see the "DMN rule set" section
of [`CLAUDE.md`](CLAUDE.md) for the layer breakdown), its own CLI, and its own test coverage.

```bash
# JSON Decision-Core → DMN 1.3 XML + DRD SVG
node dmn/pipeline.js input.json output-basename

# Plus the decision tables as Markdown, SVG and HTML (output.md, output.tables.svg, output.tables.html)
node dmn/pipeline.js input.json output --doc

# A Business Rule Task's decision table into its BPMN documentation (JSON or .dmn, by content)
node bpmn/pipeline.js process.json output --decisions decision.json

# Enable the opt-in best_practice rule layer
node dmn/pipeline.js input.json output --best-practice

# Abort (no files written) on any unresolved warning
node dmn/pipeline.js input.json output --strict

# DMN 1.3 XML -> Decision-Core JSON (loss report on stderr; --strict aborts on a lossy import)
node dmn/import.js input.dmn output.json
```

Currently covers Decision-Core validation, DRD layout, and DMN 1.3 serialization (Stages 1-4 of
the DMN integration), plus import of DMN XML back to Decision-Core with a structured loss report.
The importer reads no DMNDI, so every diagram is reported (IM06) and even a file this generator
wrote imports as not lossless; `--strict` therefore suits foreign files. The tool surface (MCP,
HTTP) is not yet implemented — see [ROADMAP.md](ROADMAP.md) for what's still open.

## Known Limitations

- **A collapsed subprocess shows no children in a BPMN editor.** Its children and their flows are in
  the XML, but by default they get no diagram interchange and no diagram plane of their own, so bpmn.io and the
  Camunda Modeler open an empty level when you drill into it; the children stay in the file.
  To see the children, switch on sub-planes (`--sub-planes`, `layout.collapsedSubPlanes`; see
  [references/api-reference.md](references/api-reference.md), "Sub-planes"), or set `isExpanded: true` on the
  subprocess (with `--drill-down`, a 1.x model then also gets one diagram per expanded subprocess).
- **Multiple and parallel-multiple events are drawn in the SVG only**; the `.bpmn` cannot carry them, and
  hint H25 names each such element.
- **An ad hoc subprocess (`isAdHoc`) is written to the `.bpmn` and read back**, but the model has no field for
  its ordering, its completion condition and `cancelRemainingInstances`. An import that finds one of them in a
  foreign file reports the loss as notice N03.

Open layout issues, importer round-trip gaps and the rules that are not profile-switchable are
listed under **Known Limitations** in [CLAUDE.md](CLAUDE.md) and **Known limitations** in
[CHANGELOG.md](CHANGELOG.md).

## OMG Compliance

See `references/omg-compliance.md` for a detailed mapping of OMG BPMN 2.0.2 specification sections to implementation code.

## Third-Party Libraries

| Library | License | Purpose |
|---|---|---|
| [ElkJS](https://github.com/kieler/elkjs) | EPL-2.0 | Sugiyama layered auto-layout (BPMN + DMN DRD) |
| [bpmn-moddle](https://github.com/bpmn-io/bpmn-moddle) | MIT | BPMN 2.0 meta-model (XML serialization) |
| [dmn-moddle](https://github.com/bpmn-io/dmn-moddle) | MIT | DMN 1.3 meta-model (XML serialization) |
| [MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk) | MIT | MCP server integration |
| [ajv](https://github.com/ajv-validator/ajv) | MIT | JSON Schema strict gate for untrusted input |
| [ajv-formats](https://github.com/ajv-validator/ajv-formats) | MIT | Format validators for the schema gate |
| [@resvg/resvg-wasm](https://github.com/yisibl/resvg-js) | MPL-2.0 | SVG to PNG for `--png` (optional dependency) |
| [Arimo](https://github.com/googlefonts/Arimo) | OFL-1.1 | Bundled font for the PNG preview (`scripts/fonts/`) |

See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for full license details and [SECURITY.md](SECURITY.md) for the dependency policy.

## References

- OMG BPMN 2.0.2 (formal/2013-12-09, ISO/IEC 19510:2013)
- Bruce Silver: "BPMN Method and Style, 2nd Edition"
- Soliman et al. (2025): "Size matters less: how fine-tuned small LLMs excel in BPMN generation"
- Domroes et al. (2023): "Model Order in Sugiyama Layouts" (ELK)

## License

[MIT](LICENSE) — see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for dependency licenses.
