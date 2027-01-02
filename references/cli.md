# Setup and command-line reference

Load this when setting up the skill for the first time, or when you need a flag beyond the core
commands in `SKILL.md`. Every command below is meant to be **run**, from the `scripts/` directory.

## Contents

- [Setup](#setup)
- [BPMN pipeline](#bpmn-pipeline)
- [Format 2.0](#format-20)
- [BPMN import](#bpmn-import)
- [migrate: 1.x to 2.0](#migrate-1x-to-20)
- [DMN, scenarios, redesign](#dmn-scenarios-redesign)
- [Exit codes and outputs](#exit-codes-and-outputs)

## Setup

Node.js 20 or newer. Once, in `scripts/`:

```bash
npm install --omit=dev    # runtime dependencies only: elkjs, bpmn-moddle, dmn-moddle, ajv, …
```

In a repository checkout, a plain `npm install` also installs the test tooling.

`--png` needs the optional dependency `@resvg/resvg-wasm`. `npm install` and `npm ci` install it by default; `--omit=optional` skips it, and it is loaded only when `--png` is given. Without it, render the SVG yourself: `resvg --use-font-file Arimo-Regular.ttf --skip-system-fonts --sans-serif-family Arimo in.svg out.png` (the font is `scripts/fonts/Arimo-Regular.ttf`).

## BPMN pipeline

```bash
node bpmn/pipeline.js <input.json | -> [output-basename] [flags]
```

| Flag | Effect |
|------|--------|
| `--strict` | every warning is fatal: rule engine, diagram integrity (DI), Petri-net translation (NC), XML serialisation. Exit 1, no files written. **Use it before every delivery.** Twelve rules look inside every subprocess as well, collapsed ones included; what they find there is a warning by default (`fachliches-regelwerk.md`, "Unterprozesse"). A DI05 that hint `H15` names (format 2.x: no order of the participants avoids the crossing) is printed but not counted. |
| `--optimize` | `optimize` mode: adds the opt-in optimisation advisories (O01–O04). Also `--mode=optimize` / `--mode=soll` |
| `--doc` | also writes `<output>.md`, a prose documentation of the process; it ends with a control overview (`## Kontrollübersicht`) when an approval step states a `risk` (see `fachliches-regelwerk.md`, Rule K01) |
| `--decisions <a.json,b.dmn>` | Decision-Core JSON or `.dmn` files (routed by content); every `businessRuleTask` with a `decisionRef` gets its decision table in its documentation, as a marked section replaced on every run (`references/dmn.md`). Also `--decisions=<files>` |
| `--tables` or `--tables=role\|unit` | format 2.x only: also writes `<output>.tables.md`, the responsibility matrix and (when steps record data) the data access table, at the level `role` (the default) or `unit`. Read-only, independent of the view; written after `.bpmn`, `.svg` and `.md`, only when the diagram is written (a failing gate writes none). Refused, exit 1 and no files: with a 1.x model (`✗ --tables applies to format 2.x models only`), with another value (`✗ --tables takes role or unit, not "<value>"`), given twice, or with `--import-dot`. It takes no separate value: `--tables unit` would make `unit` the output base. Prints `✓ Tables → <output>.tables.md` |
| `--dot` | also writes `<output>.dot` (Graphviz). Also `--format=dot` |
| `--import-dot` | the input is a `.dot` file written by `--dot`; converts it back to Logic-Core |
| `--png` | also writes `<output>.png`, the whole diagram at scale 2 (each side capped at 8192 px; the scale shrinks to fit and the console prints `at scale <s>`). A render larger than one part also gets `<output>.part-<i>-of-<n>.png`: crops of that same render, 1600 diagram units with 160 overlap, numbered from 1, read left to right then top to bottom. Stale `<output>.part-*-of-*.png` of earlier runs are removed before the new files are written (a part with a same-named `.svg` beside it is another diagram's preview and is kept); a failed preview leaves no PNG of that base. With `--drill-down`, one PNG per written diagram (`<output>.png`, `<output>_<subprocessId>.png`). Text uses the bundled Arimo font. Refused with `--import-dot`. `--strict` is unchanged: a run it stops writes no PNG, and `--png` adds no warning. Prints `✓ PNG preview → <output>.png (+<n> parts)`. Needs the optional renderer (see Setup) |
| `--drill-down` | writes the parent diagram plus one `<output>_<subprocessId>.bpmn/.svg` per expanded subprocess with children (`isExpanded: true`, at any depth) and `<output>_index.html`, a page linking them; in the parent such a subprocess is drawn collapsed, and its children are left out of the parent's XML. With `--strict` the undivided model is judged exactly as without `--drill-down` (rules, DI of the undivided drawing, NC, XML serialisation), and every diagram must be producible; otherwise exit 1, no files. A diagram cannot be produced when an error blocks it (one that a rule set or profile raises included), when its layout fails, or when the single path would refuse it even without `--strict` (a DI or NC ERROR, a duplicate id in the XML). Without `--strict` neither is checked: a subprocess that is blocked or whose layout fails is named on stderr and left out, exit 0; one with a DI or NC ERROR or a duplicate id is written, and its note says `error:`; only a blocked parent is exit 1. What else a diagram of the set shows on its own is printed on stderr as notes, with and without `--strict`, and does not decide the exit code; a rule finding that the undivided model has as well is printed only there, and without `--strict` one that names a nested subprocess only with the diagram of that subprocess. The diagram of an expanded ad hoc subprocess without start and end events cannot be produced, although `--strict` alone accepts the model. `--strict` lays out the undivided model in addition to the set, which takes about twice the time on a large model, and stdout gains its report (`✓ Logic-Core validated …`). A message flow to or from a step inside an expanded subprocess cannot be drawn in the parent and blocks it. An association from a note, group or data object in the parent to a step or flow inside such a subprocess points at the subprocess there; one between two elements inside it is in the diagram of the subprocess, and one from a note inside it to a step outside is in neither. A subprocess that is collapsed in the model gets no diagram of its own: its children are in the XML without diagram interchange, so bpmn.io and the Camunda Modeler show an empty drill-down level; add `--sub-planes` to fill it |
| `--refine` / `--no-refine` | turns every visual-refinement pass on / off: lane compaction and edge-label collision repair, both already on by default. Mutually exclusive |
| `--wrap` | wraps long chains (more than 20 nodes) into rows. With lanes it is accepted, but the rows shift like a staircase and the lane bands grow tall: one laned pool is one flat ELK graph and the bands are rebuilt from the nodes' y spans. Leave `--wrap` off for a model with lanes |
| `--bend-rule`, `--label-avoidance`, `--foreign-shape-repair` (and `--no-…`) | toggle individual layout repair passes; the defaults come from `config.json` |
| `--sub-planes` / `--no-sub-planes` | gives the content of every collapsed subprocess with children a diagram of its own in the `.bpmn`, which bpmn.io and the Camunda Modeler open on drill-down; off by default (`config.json`, `layout.collapsedSubPlanes`). The `.svg` and `.png` show the main diagram only. Findings of the diagram checks inside such a diagram name its plane (`[BPMNPlane_<id>]`) and count under `--strict`. Mutually exclusive. See `api-reference.md`, "Sub-planes" |
| `--view=<name\|path>` or `--view <name\|path>` | the view for this call: a name is read from `views/`, any other value is a file. A flag given on the command line still wins over the view. See `README.md#views` |
| `--catalog <path>` or `--catalog=<path>` | the actor catalogue of a format 2.0 model, relative to the working directory. It wins over the model's own `"catalog"` field. Refused with a 1.x model. See [Format 2.0](#format-20) |
| `--rules=<name\|path/to/set.json>` | the rule set to judge by, instead of the built-in defaults or the profile of the view: a name is searched among the shipped sets and in every `--rules-dir=`. The value stands after `=` only; the last one counts. A refused set prints `✗ <reason>` and exits 1 before the model is read. The XML then carries `bg:rules`. A rule of the set with `namePattern` is a regular expression without a time limit: do not take one from a stranger. See `fachliches-regelwerk.md`, "Regelsets" |
| `--rules-dir=<dir>` | a folder with rule sets, one folder per set; may be given more than once |
| `--message-language=<tag>` | the language (`de`, `en-GB`) of the messages of the rules a set brings, where they have it; the generator's own messages stay as they are. Anything but a language tag exits 1 |

Help and unknown flags: see [Exit codes and outputs](#exit-codes-and-outputs).

Examples:

```bash
node bpmn/pipeline.js my-process.json my-process --strict      # → my-process.bpmn + my-process.svg
echo '{ … }' | node bpmn/pipeline.js - out --strict            # Logic-Core from stdin
node bpmn/pipeline.js my-process.json my-process --optimize    # with advisories
node bpmn/pipeline.js my-process.json my-process --doc --dot   # extra outputs
```

### Format 2.0

A model with `"$schemaVersion"` `"2.0"`, `"2.1"` or `"2.2"` is read by the generate path only, so the commands above
apply with these limits: `--optimize`, `--mode=optimize`, `--mode=soll`, `--dot`, `--format=dot` and `--drill-down`
are refused for a 2.0 model; `--doc` works. The catalogue comes from `--catalog`, else from the
model's `"catalog"` field (relative to the model file; on standard input only `--catalog` works).
The lanes come from the view: `--view=rollen` gives lanes per performer, `--view=einheiten` lanes per
unit of the performer, `--view=organigramm` lanes per unit nested along the organigram (`partOf`), `--view=systeme` lanes per system
of the task (format 2.1: the catalogue's `systems` and `system` on a task; a task without system goes to
`(System nicht erhoben)`), and without a lanes view a 2.0 model gets role lanes. `--view=ueberblick` gives the role lanes and leaves the automatic steps out of the diagram (the rule check and `--tables` still judge the full model). A lanes view on a 1.x model is an error. `--view=schleifen-vorwaerts` works with every format: a review loop reads from left to right, and the flow that closes it may run long. `--view=seitenregel` works with every format as well: forward flows leave right and enter left, for one more bend at most. `--view=lint-sauber` works with every format too: explicit joins, mixed gateways split and a diagram per collapsed subprocess, so `bpmnlint` reports nothing the generator causes on the bundled models, except what a sub-plane does not draw (findings of the model itself stay; a data object or note drawn over a parallel step is still reported, see `layout.reserveAttachedSpace` below). A view file of your own can set `"lanes": { "by": "role", "automatic": "lane" }` (`--view <path>`): automatic tasks without performer then get the lane `(automatisch)` (H19) instead of their neighbour's. With `"lanes": { "by": "system", "mergeLane": "predecessors" }` a merge gateway goes into the system lane its predecessors agree on instead of its successor's. The model's
own `actors` beside a catalogue (`--catalog` or the `catalog` field) replace entries of it by id or
add new ids (hint H09 per replaced entry); a `scheme` there is C13. A unit cycle in `partOf` is C07.

```bash
node bpmn/pipeline.js my-process.json my-process --strict --view=rollen --catalog my-catalog.json
node bpmn/pipeline.js my-process.json my-process --strict --view=einheiten   # the model names its catalogue in "catalog"
node bpmn/pipeline.js my-process.json my-process --strict --view=organigramm # nested unit lanes
node bpmn/pipeline.js my-process.json my-process --strict --view=systeme      # lanes per system (format 2.1)
```

The orchestrator CLI (`orchestrator.js --input <model.json>`, run from a repository checkout; it is not
part of the skill bundle) reads a 2.0 model's catalogue the same way: `--catalog <path>` or
`--catalog=<path>` (relative to the working directory) wins over the model's `"catalog"` field
(relative to the model file); with a 1.x model or `--text` the flag is refused. See the README,
section Multi-Agent Orchestration.

The optional top-level `language` of a model (`"de"`, `"en"`, `"en-GB"`) selects the naming conventions of M01, M02, M05 and M06 and the event-marker inference; the CLI prints its hints (`ℹ [H10]` to `[H14]`) like `H01`, and they never fail `--strict`. Without `language` nothing changes. `BPMN_NAMING=<file>` extends the word lists of a shipped language (`references/naming-schema.json`, `$defs/Overlay`; read when a naming strategy is first used); a file that cannot be used makes the pipeline print `Pipeline error: NamingDataError: naming data "<path>" …` followed by a stack trace and exit 1. The shipped files `references/naming/<language>.json` carry the optional top-level `purpose` and `listNotes` (why each list exists; documentation only, the overlay has neither). Details: `references/modeling-guide.md`.

A 2.x model's hints (H02–H06, H08, H09, H19, H20, H21, and H22–H24 under a view that hides steps, for example `--view=ueberblick`) are listed in `validation.hints` and never fail `--strict`. Its `validation.infos` may hold C09 lines (`ℹ [C09] step "<name>" (<id>): …`, a count rule of the responsibility scheme the model breaks, such as two `A` on one step under `raci`); like every info they never fail `--strict`. The messages of the 2.0-specific path (catalogue, format, lane formation) lead with their code, for example `✗ [C11] …` or `[F04] …` (exit 1, no stack trace). Rule messages (S, M, P, WF) keep their text unprefixed; their rule id is the `code` in `validation.findings`, a field of the library result that the CLI does not print. A 1.x model's messages carry no code; its hints (H16–H18, H25, H32–H35, and H01 under `--view=explicit-joins`) are printed as `ℹ [H<nn>] …` lines like every hint. A message flow to or from a participant docks level with its other end by default; `--view=centered-ports` docks it at the middle of the participant's band instead, and `--view=aligned-ports` names the default (a compatibility alias). The codes are in [`api-reference.md`](api-reference.md#message-codes). `node bpmn/import.js` prints `[N01] …` on stderr for a diagram generated from a 2.0 model, and `[N02] …` after it when a view hid steps of that diagram; for any file, `[N03] …` per ad hoc subprocess with an ordering, a completion condition or a cancel setting the model cannot hold. The
full rule for lanes and the entry points that accept 2.0 are in
[`logic-core-schema.md`](logic-core-schema.md#format-20-catalogue-and-lane-views).

The participant order of a collaboration is chosen automatically (partners that exchange messages
sit next to each other). To keep the declared order, set `layout.poolOrder` to `"declared"` in
`scripts/config.json`.

A data object or note linked to one of several parallel steps can be drawn over the step below it, and
the flow of a boundary event can run along the outline of an expanded subprocess, where it is hard to
see; `--strict` reports neither. A view file with `{ "view": "roomy", "version": "1.0", "layout":
{ "reserveAttachedSpace": true } }` and `--view <path>` keeps room for them.

The workflow-net check (WF01–WF03, a Petri-net soundness check) runs only when
`layers.workflow_net` is enabled. The CLI has no profile flag. A rule set switches the layer on, for example a file `wf.json` with
`{ "set": "wf", "title": { "en": "Workflow net" }, "version": "1.0", "languages": ["de"], "layers": { "workflow_net": { "enabled": true } } }`
and `--rules=wf.json` (put the language of your models in `languages`). In a repository checkout a view can also name the shipped profile, for example a
file `wf-view.json` with `{ "view": "wf-check", "version": "1.0", "ruleProfile": "strict" }` and
`--view wf-view.json --strict` (`rules/strict-profile.json` also makes the naming rules errors; a
profile of your own goes under `rules/custom/`, named `custom/<name>`). The state search stops after
10 000 markings per process; a stopped search reports no WF01, and the CLI prints one information
line per stopped process after the validation line, `ℹ [<process id>] workflow-net check stopped
after <n> states: WF01/WF03 not fully checked` (`… <n> states (memory limit): …` when the heap guard
stopped it), on stdout. Like every information it never fails
`--strict`. Known limit: an exclusive gateway with several flows in and several out is reported as a
deadlock by mistake; model the merge and the split as two gateways to use this check. In the library result the stop is `validation.metrics.workflowNet[<process id>].truncated`,
and `validateModel` reports it as the information `WF_LIMIT`. There is no flag for the limit; the
library option `workflowNet: { maxStates }` sets it (see [`api-reference.md`](api-reference.md#post-apiv1validate)).

## BPMN import

```bash
node bpmn/import.js <input.bpmn | -> [output.json]
```

Details and caveats: `references/round-trip.md`.

## migrate: 1.x to 2.0

```bash
node bpmn/migrate.js <input.json> [output-base] [--catalog <path>] [--drop-unsupported] [--force]
```

Translates a 1.x model into a format 2.x model. Lanes become actors without `kind`, each activity
of a process with lanes gets the assignment of its lane (or role), each `system` on a task becomes
a system of the catalogue, each data node becomes a data item of the catalogue, and the report lists every place you should check. It writes three files:

| File | Content |
|------|---------|
| `<base>.json` | the 2.x model; its `"catalog"` field names the catalogue, relative to the model file |
| `<base>.catalog.json` | the supplement `{ "actors": [...], "systems"?: [...], "data"?: [...] }`, never a `scheme` |
| `<base>.migrate-report.json` | the report (`status`, `entries`, `summary`), 2-space JSON |

Without `--catalog` the model names the supplement as its catalogue, and the demi scheme applies.
With `--catalog <path>` (or `--catalog=<path>`, relative to the working directory) a lane or role
named exactly like an actor of that catalogue is that actor (`MG07`); the model then carries only
the new actors and `"catalog"` names the given file, relative to the model; the given catalogue's
scheme applies and the supplement is written for reference. `--drop-unsupported` drops what 2.x
cannot hold (a `system` on a node that is no task, a field of a data node other than `name`,
`isCollection`, `lane` and `role`, a sequence or message flow that touches a data node, an association
that links one to anything but an activity) and lists it (`MG02`) instead of refusing.

A `system` on a task is carried: each distinct text becomes one system `sys_<slug>` of the
supplement (`MG08`), and the task names it by id. With `--catalog`, a text named exactly like a
system of that catalogue is that system (`MG07`), and the model carries only the new systems. A
model that names a system or carries data access is format `"2.1"`; one with neither stays `"2.0"`,
and its supplement has no `systems`.

A data node (`dataObjectReference` or `dataStoreReference`, at any depth) is carried as well: it becomes
a data item of the supplement (`MG09`; nodes of the same name, kind and collection marker become one
item), and each association between it and an activity becomes an entry of the activity's `dataAccess`
(towards the activity: `read`, away from it: `write`, no direction: access not recorded). A data node
that is linked to no activity keeps its item in the catalogue and is not drawn (`MG10`; unless another
data node of that item is linked: then the item is drawn through it). With
`--catalog`, a data node named exactly like a data item of that catalogue of a fitting kind is that
item (`MG07`), and an id that is no catalogue id or collides is renamed (`MG06`). A model with data
access is format `"2.1"`; so is one that gains `data` in a given catalogue. A model with a marked approval (`control`) is format `"2.2"`. All 33 of the 33 1.x test
fixtures translate without the flag. After you merge the supplement into your catalogue, remove the model's own `actors`,
`systems` and `data`; otherwise each of them gives H09.

The default base is `<input basename without .json>.v2` in the working directory, never beside the
input. A base is used as given (`out/m` writes `out/m.json`); its directory is created when it is
missing. The base is not stripped of a `.json` ending.

- stdout on success: `✓ <input> → <base>.json: <n> actors, <n> assignments, <n> report entries`.
- `-h` or `--help`, anywhere on the command line: the usage line on stdout, exit 0; nothing is read
  or written.
- Exit 0: translated. Exit 2: refused (an `MG01` or `MG02` entry; a 2.x input or one that fails the
  1.x schema is `MG01`); only `<base>.migrate-report.json` is written. Each report message is
  printed on stderr as `✗ <message>`, then `✗ <input> not translated; the reasons are in <report>`.
  An earlier `<base>.json` or `<base>.catalog.json` is left in place, not deleted.
- Exit 1: usage error (no input, unknown flag, more than one base, `--catalog` without a value;
  a `Usage:` line), an input that cannot be read or is not JSON, a catalogue that is refused
  (`✗ [C11] …` / `✗ [C12] …`), an output that cannot be written, or an existing output file.
- Overwrite rule: an existing output file stops the run with `✗ <file> exists; pass --force to
  overwrite`, one line per file. Every file the run would write is checked before any is written
  (for a refusal that is only the report). A refused run writes the report, so running again on the
  same base (for example with `--drop-unsupported`) needs `--force` or another base. `--force` overwrites, but never the input file or the given catalogue (exit 1, `✗ <file> is the given catalogue; choose another output base`).

```bash
node bpmn/migrate.js my-process.json out/my-process
node bpmn/pipeline.js out/my-process.json out/my-process --view=rollen --strict
```

`--strict` judges the translated model like any other: a model without `language` is checked
against the German naming rules, so declare `language` in the 1.x input (it is passed through) if
its names are not German.

## DMN, scenarios, redesign

```bash
node dmn/pipeline.js <input.json | -> [output-basename] [--strict] [--best-practice] [--doc] [--rules=<name|path/to/set.json>] [--rules-dir=<dir>] [--message-language=<tag>]
node dmn/import.js <input.dmn | -> [output.json] [--strict]
node scenarios/pipeline.js <input.json | -> [output-basename] [--decisions <a.dmn,b.json>] [--strict]
node bpmn/redesign-cli.js <input.json> <transform> [options] [--apply] [-o out.json]
```

`dmn/pipeline.js` writes the `.dmn` file and the DRD as `.svg`; `--doc` adds `.md` (per decision:
question, inputs, outputs, the decision table), `.tables.svg` and `.tables.html` (every decision
table, drawn like dmn.io's table view; the HTML uses inline styles only, for a wiki page).
`--rules=` and `--rules-dir=` work as in the BPMN pipeline, with the same limits; the hints of a set go to stderr.
`--message-language=` is taken as well, but the rules a set brings run on BPMN only.

Details: `references/dmn.md` (the first three) and `references/redesign-toolbox.md` (the last).

## Exit codes and outputs

| Command | Writes | Exit ≠ 0 when |
|---------|--------|---------------|
| `bpmn/pipeline.js` | `.bpmn`, `.svg` (+ `.md`, `.tables.md`, `.dot`, `.png` and `.part-<i>-of-<n>.png` on request) | schema gate fails, an ERROR finding, or any warning under `--strict`; a `--decisions` file that cannot be read or fails the Decision-Core schema; with `--png`: the renderer or its font is unavailable (exit 1, no files written) or the render fails (exit 1; the `.bpmn`/`.svg` and any `.md`/`.dot` are written, and valid outside `--drill-down`) |
| `bpmn/migrate.js` | `<base>.json`, `<base>.catalog.json`, `<base>.migrate-report.json` (a refusal: the report only) | exit 2 when the input is refused; exit 1 on a usage or I/O error, a refused catalogue, or an existing output without `--force` |
| `bpmn/import.js` | Logic-Core JSON | the input is not parseable BPMN |
| `dmn/pipeline.js` | `.dmn`, `.svg` (+ `.md`, `.tables.svg`, `.tables.html` with `--doc`) | schema gate fails, an ERROR finding, or any warning under `--strict` |
| `dmn/import.js` | Decision-Core JSON | not XML / not DMN, or a lossy import under `--strict` |
| `scenarios/pipeline.js` | `.scenarios.json`, `.scenarios.md` | invalid input; under `--strict` also any finding, an incomplete enumeration or a lossy DMN import |
| `bpmn/redesign-cli.js` | the transformed Logic-Core (only with `--apply`) | the transform refuses |

`bpmn/pipeline.js`, `dmn/pipeline.js`, `dmn/import.js` and `scenarios/pipeline.js` check their command line
first: `-h` or `--help`, anywhere on it, prints the usage line on stdout and exits 0, reading and writing
nothing. A `--` token that is no flag of the command stops the run before anything is read, with
`✗ unknown flag <flag>; did you mean <nearest flag>?` (the suggestion only when a flag is close) and the usage
line on stderr, exit 2. A bare `--` ends the options: everything after it is a file name, even a name that
starts with `-`, and neither a flag nor a help request. Without an input the usage line goes to stderr with exit 1.

The HTTP API (`http-server.js`) and the MCP server (`mcp-bpmn-server.js`) are not part of the skill
bundle; they run from a repository checkout or the npm package — see `references/api-reference.md`.
