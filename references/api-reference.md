# HTTP API Reference

## Contents

- [Conventions](#conventions)
- [POST /api/v1/generate](#post-apiv1generate)
- [DMN diagnostics (DD01–DD03)](#dmn-diagnostics-dd01dd03)
- [Petri-net integrity diagnostics (NC01–NC06)](#petri-net-integrity-diagnostics-nc01nc06)
- [POST /api/v1/validate](#post-apiv1validate)
- [POST /api/v1/import](#post-apiv1import)
- [POST /api/v1/orchestrate](#post-apiv1orchestrate)
- [POST /api/v1/chat](#post-apiv1chat)
- [POST /api/v1/telemetry](#post-apiv1telemetry)
- [GET /api/v1/config](#get-apiv1config)
- [Message codes](#message-codes)
- [GET /health](#get-health)
- [GET /](#get-)

Complete reference for the BPMN Generator HTTP API. For a high-level overview see the README's "HTTP API" section.

## Conventions

- **Base URL:** `http://<HOST>:<PORT>` (default `HOST=127.0.0.1`, `PORT=3000`). Start from the repository root with `PORT=3000 node scripts/http-server.js` (or `node http-server.js` from `scripts/`). The server listens on `127.0.0.1` only unless `HOST` names another address (`HOST=0.0.0.0` for every IPv4 interface); it logs the bound address at start (`listening on http://127.0.0.1:3000`).
- **Auth:** When `BPMN_API_KEY` is set on the server, all endpoints except `GET /health` and `GET /api/v1/config` require the header `X-API-Key: <key>`. In dev mode (no `BPMN_API_KEY`) no auth is required. Missing/wrong key → `401 { "error": "Invalid API key" }`. With `NODE_ENV=production` the server refuses to start without `BPMN_API_KEY`.
- **Rate limit:** 30 requests/minute per client (except `/health` and `/config`, which are checked before the limiter), keyed on the connection's address — or, when the operator sets `TRUST_PROXY_HOPS=<n>` behind `n` reverse proxies, on the address the outermost trusted proxy recorded in `X-Forwarded-For` (a chain shorter than `n` falls back to the connection's address). Operators set it only when the server is reachable exclusively through those proxies — a client connecting directly controls that header. Exceeding → `429 { "error": "Rate limit exceeded" }`.
- **Audit log and dead letter:** one JSON line per request (metadata only) is appended to `AUDIT_LOG_PATH`, default `<os.tmpdir>/bpmn-generator/audit/bpmn-generator.jsonl`; failed callback deliveries land in `DEAD_LETTER_PATH`, default `<os.tmpdir>/bpmn-generator/dead-letter/`, one `<uuid>.json` each.
- **Body size cap:** 10 MB. Larger → the request is destroyed and rejected `400 { "error": "Invalid JSON body" }`.
- **Content type:** POST endpoints expect `Content-Type: application/json`. Non-JSON body → `400 { "error": "Invalid JSON body" }`. A JSON body that is not an object (`null`, an array, a number, a string) → `400 { "error": "Request body must be a JSON object" }`.
- **Correlation:** All POST endpoints accept optional `correlationId` (echoed back; generated if absent) and `clientId` (recorded in the audit log). `correlationId` must be 1–64 characters from `A–Z a–z 0–9 _ -` (a UUID qualifies); anything else, including another type → `400 { "error": "correlationId must be …" }`, not echoed. `clientId` is recorded cut to 128 characters with control and format characters escaped (a non-string is recorded as its JSON text).
- **Schema errors:** a `400 schema_error` lists at most 20 `errors`, then one entry `{ path: "(root)", message: "… and N more", params: { more: N } }`; paths, messages and parameter strings are cut to 200 characters with control and format characters escaped.
- **Format 2.0:** `/api/v1/generate`, `/api/v1/validate` and `/api/v1/orchestrate` accept a `logicCore` with `"$schemaVersion"` `"2.0"`, `"2.1"` (a model that uses systems or data) or `"2.2"` (one that marks approvals) together with the request field `catalog`, the catalogue as an **embedded object** (`{ actors, systems?, data?, scheme? }`). A path is never read: the model's own `catalog` field (a path in a process file) is ignored by the server, and a format 2.x model whose `catalog` field is a path with no `catalog` object in the body gets `400 schema_error` with one C13 entry at `/catalog`; a `catalog` that is not an object is C13, a malformed or oversized (over 1 MiB estimated) catalogue is C12 entries at `/catalog`, and `mode` `"optimize"`/`"soll"` is F04 at `/mode`. For a 1.x model `catalog` is ignored (the response is the same as without it); with `userText` it is ignored too, since text always yields a 1.x model. The import still reads the diagram of a 2.0 model (see `/api/v1/import`). The format is described in [`logic-core-schema.md`](logic-core-schema.md#format-20-catalogue-and-lane-views).
- **Codes:** a `400` body for a format 2.x model carries `code` where the error has a message code (`schema_error` entries, `profile_error`, `view_error`); see [Message codes](#message-codes). A request with a 1.x model gets no codes.
- **Error messages:** the `error` of a `500 internal_error` (and its audit line) is cut to 500 characters with control and format characters escaped.
- **Method:** A non-`POST` request to any API path (known or unknown) other than `GET /health` and `GET /api/v1/config` → `405 { "error": "Method Not Allowed" }`. A `POST` to a path that isn't one of the six POST endpoints below → `404 { "error": "Not Found" }`.

---

## POST /api/v1/generate

Logic-Core JSON → BPMN 2.0 XML + SVG. Runs the full pipeline (no LLM).

**Request:**
```json
{
  "logicCore": { "nodes": [...], "edges": [...] },
  "clientId": "my-app",
  "correlationId": "uuid",
  "callbackUrl": "https://example.com/webhook"
}
```
- `logicCore` (required, object) — validated against `references/input-schema.json` via the ajv strict gate. Its optional top-level `language` (a tag such as `"de"` or `"en-GB"`) selects the naming conventions of M01, M02, M05 and M06 and the event-marker inference, see "Naming languages" below.
- `mode` (optional, string) — `"document"` (default, faithful IST) or `"optimize"`/`"soll"`. In optimize mode the response `validation` gains `advisories` (redesign suggestions) and `metrics.optimization` (Lean metrics). Advisories are heuristic, non-blocking, never auto-applied.
- `ruleProfile` (optional, object) — an inline rule profile, see "Rule profiles over HTTP" below.
- `rules` (optional, object) — an inline rule set instead of `ruleProfile`, see "Rule sets" below. Schema: `references/api-schema.json` `$defs/RuleSetOption`.
- `messageLanguage` (optional, string) — a language tag such as `"de"` or `"en-GB"`, at most 35 characters: the messages of the rules a rule set brings come in this language where they have it (`en` serves `en-GB`), else in the check language, English, German. The generator's own messages stay as they are. Anything else → `400 schema_error`; `null` counts as not given. Schema: `$defs/MessageLanguageOption`.
- `catalog` (optional, object) — the catalogue (`{ actors, systems?, data?, scheme? }`) of a format 2.x `logicCore`, embedded; see "Format 2.0" under Conventions. Ignored for a 1.x model.
- `view` (optional, object) — an inline view, see "Views over HTTP" below. Its `layout` values and `derivations` apply to the call; a field the request sets itself wins over the view.
- `poolOrder` (optional, string) — `"auto"` (default) or `"declared"`. With `"auto"` the participants of a collaboration are stacked so that the ones exchanging messages sit next to each other; a message flow spanning N positions has to cross N-1 uninvolved pools, which reads as a participation that does not exist. With `"declared"` the input order is kept instead — routing stays orthogonal, there are simply more crossings, and `diagnostics` reports them as DI05.
- `visualRefinement` (optional, boolean or object) — which refinement passes run. `true` / `false` switch both; an object switches single passes over the server's defaults: `{ "laneCompaction": false }`. Passes: `edgeLabelCollisionRepair` (default on), `laneCompaction` (default on). Anything else → `400 schema_error`. Schema: `references/api-schema.json` `$defs/VisualRefinementOption`. Not accepted by `/api/v1/validate`, which runs no layout.
- `bendRule` (optional, boolean) — the bend rule (fewest bends, flows enter activities and events in flow direction). Omitted: the server's `config.json -> layout.bendRule` (as shipped: `true`); `false` restores the routes from before the rule. Anything but a boolean → `400 schema_error`. Schema: `references/api-schema.json` `$defs/LayoutSwitchOption`. Not accepted by `/api/v1/validate`.
- `nodeLabelsAvoidFlows` (optional, boolean) — event and gateway labels move off the flows at their node. Omitted: `config.json -> layout.nodeLabelsAvoidFlows` (as shipped: `true`). Anything but a boolean → `400 schema_error`. Schema: `$defs/LayoutSwitchOption`. Not accepted by `/api/v1/validate`.
- `foreignShapeRepair` (optional, boolean) — a sequence flow running through a task, event or gateway that is neither its source nor its target (DI11) is re-routed, at the price of at most one crossing per shape; a flow that still has a DI08, DI09 or DI11 finding after every other routing pass gets one more search, which may cost two further crossings. Omitted: `config.json -> layout.foreignShapeRepair` (as shipped: `true`). Anything but a boolean → `400 schema_error`. Schema: `$defs/LayoutSwitchOption`. Not accepted by `/api/v1/validate`.
- `collapsedSubPlanes` (optional, boolean) — a diagram of its own for the content of every collapsed subprocess, see "Sub-planes" below. Omitted: `config.json -> layout.collapsedSubPlanes` (as shipped: `false`). Anything but a boolean → `400 schema_error`. Schema: `$defs/LayoutSwitchOption`. Not accepted by `/api/v1/validate`.
- `tables` (optional, object `{ by? }`) — also return the responsibility matrix and the data access table of a format 2.x model, see "Tables" below. `by` is `"role"` (default) or `"unit"`. Schema: `$defs/TablesOption`. Not accepted by `/api/v1/validate`.

`validation.advisories` is a list of objects: `{ id, transform, targets, message, tradeoff, ref, judgment, pool? }`.

`validation.hints` is a list of `{ code, message, elements }`, one entry per element a view derives. Over HTTP a view's derivations give `H01` (a join gateway and its onward flow, from `joinGateways` in front of a node or from `mixedGateways` split off a mixed gateway; `elements` is `[gatewayId, targetId, flowId]`) and a format 2.0 model gives `H02`–`H06`, `H08`, `H09` and `H21` (and `H19`, per automatic step without performer, with a view that sets `lanes.automatic` to `"lane"`), and in the view `systeme` `H05`, `H06`, `H08`, `H09` and `H20`, and a view that hides steps of a format 2.x model gives `H22` per named step that stays visible (or per named id the model does not have), `H23` per message flow of a hidden step moved to the step's pool or per text annotation left out with hidden steps, and `H24` per gateway whose branches all lead to one node after hiding, after the lane hints; a model with a valid `language` gives `H12` when the language has no naming conventions here, or `H13` when the task names look like another supported language than the declared one, or else `H14` naming up to 10 first words of task names that pass M01 only because they are not on the verb list, then, for a supported language, `H10` per event marker inferred from the event's name and `H11` per event whose name gave a marker before a language was declared and gives none or another one under it, and, for a format 2.x model, `H15` when no order of the participants avoids a DI05, and, in any format, `H16` per label the SVG breaks inside a word, and after it `H17` per message catcher without an incoming message flow in a model with more than one participant, and, in any format, `H18` per label crossed by a flow, edge label nearer to a foreign shape than to its own flow, or pair of labels overlapping or too close, read from the geometry the DI writes, and, in any format, `H25` per element that uses a feature the `.bpmn` does not carry (the event markers `multiple` and `parallelMultiple`, `isAdHoc` on a node that is no `subProcess`), and `H35` per ad hoc subprocess with a start or end event or without an activity, and a rule set adds `H26`–`H31`, and `H32`–`H34` concern approvals and come without a rule set too (the schema pattern is `^H(0[1-9]|1[0-9]|2[0-9]|3[0-5])$`). It is always present and empty when nothing is derived, and hints never fail a request. See "Views over HTTP" below.
- `id` — advisory rule id (`O01`–`O04`, see `references/fachliches-regelwerk.md`)
- `transform` — the matching deterministic intervention in the redesign toolbox (`scripts/bpmn/redesign.js`): `isolateException` (O01), `reorderKnockouts` (O02), `relane` (O03), `parallelize` (O04). Not every toolbox transform has a detector — `mergeTasks` never appears here, it's reachable only by calling `scripts/bpmn/redesign.js`/`redesign-cli.js` directly.
- `targets` — ids of the affected nodes/gateways
- `message` — the human-readable line (what the CLI and this response print)
- `tradeoff` — devil's-quadrangle tag, e.g. `{ "time": "−" }` or `{ "quality": "+" }`. The sign says which way the value moves if the redesign is done: `−` it falls, `+` it rises. So `"cost": "−"` means lower cost, a gain
- `ref` — source citation, e.g. `{ "reijers": "parallelism" }` or `{ "reijers": "task-composition", "babok": "§10.34" }`; what the keys mean: `references/fachliches-regelwerk.md`, "What the source keys and the trade-off signs mean"
- `judgment` — `true` means: needs human confirmation, not mechanically applicable on its own (currently always `true` — no advisory is auto-applicable)
- `pool` — present only for multi-pool Logic-Core, names the owning pool

None of this is applied automatically; turning an advisory into an actual model change means calling the named `transform` in the redesign toolbox yourself (see `SKILL.md` → "Redesign Toolbox").
- `callbackUrl` (optional, string) — if present, the result is also POSTed there asynchronously. The URL must be http/https without credentials; `localhost` names and every special-purpose address range are refused (private, loopback, link-local, CGNAT, multicast, reserved, and IPv6 forms that embed such an IPv4 address), checked for every address the host name resolves to. The delivery connects only to the addresses that passed and does not follow redirects (a 3xx counts as a failed attempt). After three failed attempts the payload is written to the dead-letter directory as `<uuid>.json`.

**Response 200:**
```json
{
  "correlationId": "uuid",
  "status": "success",
  "bpmnXml": "<?xml ...",
  "svg": "<svg ...",
  "validation": { "errors": [], "warnings": [], "advisories": [], "metrics": {}, "xmlWarnings": [] },
  "diagnostics": { "ok": true, "issues": [] },
  "callbackStatus": "not_requested"
}
```
`status` is `"validation_error"` when `validation.errors` is non-empty, or `"diagram_error"` when `validation.errors` is empty but `diagnostics.ok` is `false` (validation takes priority — a request is never both at once). `callbackStatus` is `"pending"` when a `callbackUrl` was accepted. `validation.advisories` is populated only in `mode: "optimize"`. `validation.infos` on a successful generate carries layout notes; today the one case is `ELK wrapping skipped: …`, set when ELK failed with `elkWrapping` requested and the layout was retried without wrapping (wrapping is off by default and not an HTTP option; the CLI prints it as `ℹ …`). `validation.xmlWarnings` comes from re-parsing the generated XML through bpmn-moddle (a round-trip check on the generator's own output, distinct from the rule engine) — present here and on `/orchestrate`, absent on `/validate`, which never generates XML. See "validation vs. diagnostics" below.

**Errors:**
- `400 { correlationId, status: "schema_error", errors: [...] }` — Logic-Core failed the schema gate.
- `400 { error: "callbackUrl ..." }` — invalid or internal callback URL, credentials in it, or a failed DNS lookup.
- `400 { correlationId, status: "profile_error", error }` — the `ruleProfile` or the rule set in `rules` was refused, or both were given; see "Rule profiles over HTTP" and "Rule sets" below.
- `400 { correlationId, status: "view_error", error }` — the `view` was refused; see "Views over HTTP" below.
- `500 { correlationId, status: "internal_error", error }` — pipeline threw.
- `500 { correlationId, status: "internal_error", error: "naming data unavailable" }` — the file the operator set in `BPMN_NAMING` is unusable in a process that did not run the start check (an embedding library caller); the servers read it once at start, so a later edit does not cause this; see "Naming languages" below. The same answer, with the same fixed text, comes from `/api/v1/validate`, `/api/v1/orchestrate` (also when the failure sits inside an agent run). The library `orchestrate()` can survive such a failure (an LLM amendment that brings a `language` onto a model that had none, or the compliance gate): its result then carries only the text `naming data unavailable` in `history` and `compliance.errors`, never the path, and the detail goes to stderr. HTTP and MCP cannot reach that case (no layout review, no LLM in `orchestrate_bpmn`); they answer the fixed `500` / tool error text.

### Naming languages

`language` is an optional top-level field of a Logic-Core, 1.x and 2.0, on every surface that takes one: `/api/v1/generate`, `/api/v1/validate`, `/api/v1/orchestrate` (`logicCore`), the MCP tools `generate_bpmn`, `validate_bpmn` and `orchestrate_bpmn`, the CLI and `runPipeline`. A value that is no language tag counts as absent. `/api/v1/import` and MCP `import_bpmn` return it as `language` when the diagram carries `bg:language`. The conventions per language are in `references/modeling-guide.md`; the field in `references/logic-core-schema.md`.

- Without a valid `language`, no naming file is read, no naming hint is given and the results are the ones from before the field existed.
- With `de` or `en`, M01, M02, M05 and M06 judge the labels by that language, an event without `marker` gets the marker its name implies (hints `H10`, `H11`) and `H13` may report labels in another language, else `H14` the first words of task names that pass M01 only because they are not on the verb list. With a valid tag that has no data here (`fr`), M01, M05 and M06 skip the model and `H12` says so.
- **Hints exist on the generate path only** (`/generate`, `/orchestrate`, `generate_bpmn`, `orchestrate_bpmn`, the CLI): without a rule set, `/api/v1/validate` and `validate_bpmn` carry none and skip an unsupported language silently. With a rule set they return the hints of the set and of rule K01 (`H26`–`H33`, see "Rule sets"), among them `H31` for a language the set has no pack for.
- **`BPMN_NAMING`** (operator environment, never a request field): a JSON file `{ "languages": { "<tag>": { "add": { … }, "remove": { … } } } }` over the twelve flat word lists (`verbs`, `verbPhrases`, `nounVerbHomographs`, `stateWords`, `nounStarters`, `messageNouns`, `stateMarkers`, `participleHomographs`, `geInfinitives`, `adjectiveStoplist`, `compoundExceptions`, `expiryWords`); schema `references/naming-schema.json`, `$defs/Overlay`. The overlay has no `purpose` or `listNotes` (the documentation fields of the shipped files `references/naming/<language>.json`). It must be a regular file of at most 256 KiB. Both servers load it for every registered language at start and exit 1 with `✗ BPMN_NAMING: <reason>` when it cannot be used. The file is read once per process (the servers at start, the CLI and the library on first use) and a change needs a restart; the fixed answer, for a process that did not run the start check (an embedding library caller), is `500` with `error: "naming data unavailable"` (MCP: a tool error with that text); the path and reason go only to the server log and the audit line carries the event `naming_data_error` without them.

### Rule profiles over HTTP

`/generate`, `/validate` and `/orchestrate` accept `ruleProfile` as an **inline JSON object only**,
in the format of the files in `rules/` (`profile`, `version`, `description`, `layers`, `overrides`).
A string — a profile name or a file path — is refused: the server never reads a file a client
names. Every profile passes `references/rule-profile-schema.json` before the rule engine sees it.

| Limit | Value |
|---|---|
| serialised size | 64 KiB |
| nesting | at most 4 levels |
| `layers` | at most 32, keys `^[a-z_]{1,32}$`, value `{ enabled?: boolean }` — nothing else |
| `overrides` | at most 256, keys `^[A-Za-z0-9_]{1,16}$`, value `{ severity?: ERROR \| WARNING \| INFO \| ADVISORY \| OFF }` — nothing else (`OFF` disables the rule) |
| `profile` / `version` / `description` | strings of at most 200 / 32 / 1000 characters |
| other top-level keys | refused |

Refused with `400 profile_error` (the message names the problem, at most five schema problems,
never a server path): anything that is not an object; a profile over a limit or failing the
schema; `ADVISORY` on a rule outside the optimization layer; and — over HTTP only — a profile that
**relaxes the soundness layer** — disables it, or sets a soundness rule below its default
severity (`ERROR` > `WARNING` > `INFO` > `ADVISORY` > `OFF`) — so a soundness error can never be
demoted into a `"success"`. Raising a soundness rule is fine, and every other layer may be
relaxed. (The MCP server is a trusted local channel and may relax soundness too; it takes a
profile *name* instead of an object — see `SECURITY.md`.) Rule ids and layers the BPMN rule set does
not know are not an error; the server logs a warning (at most 20 per request) and ignores them.

### Rule sets

A rule set switches rules, sets their severity and their parameters, and builds on other sets
(`references/ruleset-schema.json`; what a set says and how a chain is merged:
`references/fachliches-regelwerk.md`, "Regelsets"). It takes the place of a rule profile: `rules`
and `ruleProfile` in one call are an error on every way.

| Way | How a set is given | Folders searched for a name |
|---|---|---|
| HTTP, `/generate`, `/validate`, `/orchestrate` | field `rules`, an **inline object only** | none, no file is read |
| MCP, `generate_bpmn`, `validate_bpmn`, `orchestrate_bpmn` | argument `rules`, a **name only** | the shipped sets, `--rules-dir=<dir>` (repeatable) and `BPMN_RULESETS` of the server start |
| CLI, `bpmn/pipeline.js` and `dmn/pipeline.js` | `--rules=<name\|path/to/set.json>` | the shipped sets and `--rules-dir=<dir>` (repeatable) |
| Library, `runPipeline`, `generateDiagramSet`, `validateModel`, `orchestrate`, `runDmnPipeline`, `runScenarioPipeline` | option `rules`: a name, a path, an object, or the result of `resolveRuleSet` | the shipped sets and the option `rulesDirs` (an array) |

- **`rulesFingerprint`** is the last key of `validation` whenever a set was in effect, also on a
  result with errors (`validate_bpmn` and the library's `validateModel` return it at the top level):
  `sha256:…` over what the chain decides. The same set gives the same value on every way. The
  generated XML carries it as `bg:rules` on `definitions`; both importers read past it. Without a set
  there is neither, and every output is the one from before rule sets.
- **Hints** of a set (`H26`–`H29`, then `H30` and `H31` from the run of the rules, see "Message codes") are the last entries of `validation.hints`, with the hints of rule K01 (`H32`–`H34`) between them, on
  the generate path, at most 20 of a code and then one that counts the rest (`… and N more`). A
  result with errors has these hints without `H34` and no others. Validate calls (`/validate`, `validate_bpmn`,
  the library's `validateModel`) give them back as `hints`, again without `H34`, a key they have only when `rules` is in
  effect, and print them on stderr as `⚠ [H26] …` as well. The DMN pipeline only prints them.
- **The soundness layer is protected on every way**, also in the library: a set that switches off one of its rules or
  the layer, lowers a severity below its default or sets a parameter of one of its rules is refused.
- **Over HTTP** `extends` may name shipped sets only, a rule may not use `namePattern`, and the
  parameter `maxStates` of WF03 cannot be set. A set has at most 256 KiB and 8 levels. A refusal is
  `400 profile_error`; the message never names a server path. The fields `rulesDirs` and `rulesChannel` of the
  library mean nothing in a request.
- **MCP start arguments:** `node mcp-bpmn-server.js --rules-dir=<dir> --default-rules=<name>`.
  `BPMN_RULESETS` lists further folders, separated like `PATH`; only the MCP server reads it. The
  default set judges every call that names neither `rules` nor `ruleProfile`, itself or through its
  view: call before view before default set. A default set that is refused stops the start (exit 1).
  An unknown `--` argument is reported on stderr and ignored. A refused tool call never names a folder of the server.
- **A view** may name a set where it may name a profile (`ruleProfile`); a name found both in `rules/`
  and among the sets rejects the view. An explicit `rules` or `ruleProfile` wins over the view.
- A library caller that passes on a set from a client sets `rulesChannel` (`validateModel`:
  `channel`) to `"http"` or `"mcp"`, so that the limits of that way apply; the default is `"library"`.
- **Rules a set brings itself (`rules`)** run after the rules of the generator and give one finding per
  element, with their id as `code` in `findings`. They are data without code (`references/rule-schema.json`:
  a check, message templates, self-tests that run when the set is loaded). At most 200 findings of a
  rule and about 128 KiB of all of them together are written out: the first one of every rule in any
  case (cut at 200 characters once the 128 KiB are used up, the pool name in front of it at 60, so that the text of the rule stays), then those of the rules with ERROR, WARNING and INFO in this order; one more line per rule, of
  the same severity, counts the rest. Its **language packs (`lang`)** change the word lists of the naming rules
  (`references/langpack-schema.json`, at most 128 KiB and 5000 entries each). Both count for the fingerprint.
- **`namePattern`** has no time limit: an expression with nested repetition (`^(a+)+$`) can take
  exponential time on a name (catastrophic backtracking) and block the process. It is refused over
  HTTP; everywhere else the set comes from the operator, who answers for it.
- `severity` on the optimization rules O01 to O04 is accepted and counts for the fingerprint, but has
  no effect: their findings stay `advisories`. `off` switches them off.

### Sub-planes

The main diagram draws a collapsed subprocess as one box. Its content is in the XML, but without diagram
interchange, so bpmn.io and the Camunda Modeler open an empty level on drill-down. With
`collapsedSubPlanes: true` (HTTP, MCP, `runPipeline`), CLI `--sub-planes` or the view key
`layout.collapsedSubPlanes` the `.bpmn` gets one more `BPMNDiagram` for every collapsed subprocess or
transaction with children, at any depth: `BPMNDiagram_<id>` with the plane `BPMNPlane_<id>` (with `_2`, `_3`, …
when the model uses that id), in document order after the main diagram. The layout options of the call apply
to it, except `elkWrapping`.

- The main diagram, the SVG and the PNG do not change: they never show the content of a collapsed subprocess.
- The diagram checks run on every sub-plane. Such a finding starts with `[BPMNPlane_<id>] ` in `message` and has
  the plane's id as the last entry of `elements`; an ERROR stops the CLI and `--strict` counts a warning. The
  label hints H16 and H18 look at the main diagram only.
- Both importers read all diagrams, so `isExpanded` and the colours inside a collapsed subprocess survive a
  re-import; without sub-planes they are lost.
- With `--drill-down` a subprocess that is collapsed in the model keeps its content in the parent file and gets its
  sub-plane there.
- Not drawn in a sub-plane: a message flow or an association that ends inside the collapsed subprocess, and
  the data references of a step (format 2.1). They stay in the XML. A note, group or data object inside the subprocess is
  drawn, but at the bottom of the sub-plane and without its line; one inside a subprocess collapsed further in is
  drawn in that one's sub-plane only.

### Views over HTTP

`/generate`, `/validate` and `/orchestrate` accept `view` as an **inline JSON object only**. A view
name or a file path would name a file on the server, so either is refused with `400 view_error`. The
object passes `references/view-schema.json`, and a `ruleProfile` inside it is refused (`view_error`):
the request's own `ruleProfile` or `rules` field applies. On `/generate` and `/orchestrate` the view's `layout`
values (among them `poolOrder` and `elkWrapping`) and its `derivations` apply. `/validate` checks the
view, but judges the model by the request's `ruleProfile` or `rules` alone and derives nothing.

`layout.cycleBreaking` exists in views only; it is not a request field and has no CLI flag. It says how
the layout breaks the cycles of a process: `"model-order-greedy"` (default) or `"depth-first"`, with which
a loop reads from left to right and only the flow that really goes back runs leftward. Any other value is
refused with `view_error`, and the message names `/layout/cycleBreaking`.

`layout.layerSpacing` exists in views only as well (no request field, no CLI flag). It is the distance
between two layers of the layout in px, a number from 20 to 400; unset it is 80. It works on every
process and expanded subprocess, also without lanes and without handovers. The gap you see between two
shapes can differ from the value. A value outside the range,
or a string, is refused with `view_error`, and the message names `/layout/layerSpacing`. No shipped view
sets it: put it in a view of your own, for example
`{"view":"weit","version":"1.0","layout":{"layerSpacing":110}}`.

A wider spacing can give a route room and remove a crossing, and it always has a price. At 110 px, over
the 27 fixtures of 4.0.0 that lay out: sequence-flow crossings 5 to 3, bends 149 to 147, length of the
sequence flows +18.3 %, area of the nodes +18.7 % (a wider diagram). Not every diagram gains: in
`example-kreditantrag` the crossing goes, but the rerouted flow then runs on top of a message flow for
343 px, which `--strict` does not report. More is not better: 140 px leaves the same 3 crossings at
+36 % length and +38 % area. Below 80 px a diagram gets narrower, not clearer: at 20, 40 and 60 px the
crossings stay at 5 and more flows lie on top of each other, and at 20 px event labels reach into
neighbouring tasks, which `--strict` does not report either. With `elkWrapping: "always"` another spacing
can bring new findings (`example-bestellung-versand` at 110 px: a message flow through two shapes, DI10). So
set it for the diagram you have and look at the result. A small example
to try is `tests/fixtures/sichten/bibliothek-uebergaben.json` in the repository: one crossing at 80 px,
none at 110 px, at the price of two more bends and a diagram 180 px wider.

`layout.reserveAttachedSpace` exists in views only as well (no request field, no CLI flag). `true` keeps room
in the layout for what is attached to a step: the notes and data objects linked to it, below it, and the lower half of its boundary
events. Without it (default `false`) both are placed after the layout, in whatever space is left, so a note
can reach into the next parallel branch or close the gap a message flow needs. It works on models of every
format and on expanded subprocesses. Anything but `true` or `false` is refused with `view_error`, and the
message names `/layout/reserveAttachedSpace`. No shipped view sets it. Two examples, for a diagram with
partner pools and for a system view (format 2.x) with merge gateways in the lane of their predecessors:

```json
{ "view": "pooled", "version": "1.0", "layout": { "reserveAttachedSpace": true } }
```

```json
{ "view": "systems", "version": "1.0",
  "lanes": { "by": "system", "mergeLane": "predecessors" },
  "layout": { "reserveAttachedSpace": true } }
```

With the key, late steps change routes as well:

- a flow that would end less than 15 px from a corner of an activity docks nearer to the middle of that side,
  and a flow in and a flow out on one point of an activity are parted, also where nothing is attached;
- a boundary event's flow drawn along the edge of its host is re-routed, but not through a note it did not
  touch before (part of `foreignShapeRepair`; `false` switches this off and leaves more flows along an outline, DI08).

Each can leave a flow as it is when no clear route exists.

What it brings and costs, measured on generated wide parallel stages: over 23 pooled shapes, message flows
through a shape (DI10) go from 34 to 0 and notes lying on a step or gateway from 61 to 0, for an area of +23.0 % and
+10.5 % length of the sequence flows; over 21 system views with `mergeLane`, notes lying on a step or gateway go
from 49 to 0, for +21.7 % area and +12.1 % length. More flows lie on top of each other (in length: message flows
+43 % and sequence flows +81 % in the pooled shapes, sequence flows +24 % in the system views; sequence flows counted
where less than 3 px apart), which `--strict` does not report. Other models can get more
crossings and bends: over 900 generated ones +15.6 % and +21.5 %, and three of them got a DI09 or DI11 finding they
did not have, while the findings as a whole went down. So look at the result.

Not covered: a boundary event on the upper edge of its host (its target lies above) gets no room of its own; the
data references of a format 2.1 step keep their width as before, but no height; an artifact without an
association is placed as before. A note keeps the layout's node distance to a step below it only within one
layer; between steps of different layers it can be less (21 px measured).

`layout.sideBendBudget` exists in views only as well (no request field, no CLI flag; for a whole project it is
`layout.bendRuleLimits.sideBendBudget` in a file named by `BPMN_CONFIG`). It is an integer from 0 (default) to 4.
The routing prefers the fewest bends and looks at the sides of a step only between routes with equally many.
With a budget that order is turned round for forward flows: such a flow may take up to that many bends more than
it had before the bend rule to leave a step or event to the right and enter one from the left, and it does not give
up a side for a route with fewer bends. Gateways may still be entered and left at any corner, and a flow that
closes a loop gets no extra bends (its route can still differ when a flow next to it changes). The usual limits hold, so a flow stays as it is when the route with the better sides
would be more than a tenth longer, cross more flows or run through a label. Flows in expanded subprocesses and in the diagrams of collapsed
ones are treated the same. Nothing happens with `bendRule: false`. A value outside the range, a fraction or a string is refused with `view_error`, and the
message names `/layout/sideBendBudget`. Over the example models, 2 and 4 gave the same diagrams as 1,
the value of the shipped view `seitenregel`.

A view may also carry `hide` (format 2.x models only), which leaves steps out of the diagram: `/generate` and `/orchestrate` apply it, `/validate` accepts it and derives nothing from it, and a 1.x model refuses it with `view_error`. Its hints are `H22`, `H23` and `H24`, and the import notice of such a diagram is `N02` (see "Message codes" and `references/logic-core-schema.md`, "Hiding steps").

Twelve views ship: `default`, `explicit-joins`, `centered-ports` (sets `layout.alignParticipantPorts` to `false`: a message flow to or from a participant docks at the middle of its band, not level with its other end as by default), `aligned-ports` (sets it to `true`, the default; a compatibility alias), `rollen`, `einheiten`, `organigramm`, `systeme`, `ueberblick` (lanes per performer, automatic steps hidden; format 2.x models only), `lint-sauber` (explicit joins, mixed gateways split, a diagram per collapsed subprocess: `bpmnlint` reports nothing the generator causes on the bundled models, except what a sub-plane does not draw; over HTTP: `{"view":"lint-sauber","version":"1.0","derivations":{"joinGateways":true,"mixedGateways":true},"layout":{"collapsedSubPlanes":true}}`), `seitenregel` (sets `layout.sideBendBudget` to 1; over HTTP: `{"view":"seitenregel","version":"1.0","layout":{"sideBendBudget":1}}`) and `schleifen-vorwaerts` (sets `layout.cycleBreaking` to `"depth-first"`; over HTTP: `{"view":"schleifen-vorwaerts","version":"1.0","layout":{"cycleBreaking":"depth-first"}}`). The MCP tools are not described in this file: they take `view` as a shipped view name or as an inline view object (a `ruleProfile` inside it is refused; give the profile in the tool argument `ruleProfile`), see the MCP table in
the README. The library call `runPipeline(lc, { view })` takes a path or an object. The derivations
and their hints: [README, Views](../README.md#views). `derivations.mixedGateways: true` (in the shipped view `lint-sauber`) splits a gateway that several flows enter and several leave into a marked join and the gateway; a mixed complex gateway is left alone and stays a `no-gateway-join-fork` finding of bpmnlint. Over HTTP: `{"view":"my-view","version":"1.0","derivations":{"mixedGateways":true}}`.

### Tables

A format 2.x model can come with two read-only tables, the responsibility matrix and the data access
table (rows, order and levels: [`logic-core-schema.md`](logic-core-schema.md), "Tables (format 2.x)").
They are asked for per call and are independent of the view.

- **HTTP** `/api/v1/generate`: the body field `tables: { "by": "role" | "unit" }` (`{}` means `role`). The
  200 response then has the key `tables` (`$defs/Tables`): the structure `{ title, by, collaboration, scheme,
  processes, notes }` plus the Markdown as `markdown`. It is the **last** key of the response, after
  `callbackStatus`, and it is also present with `status: "diagram_error"` as long as `bpmnXml` is set; with
  `validation_error` and no diagram there is none. A request without `tables` has no such key. The payload
  POSTed to a `callbackUrl` equals the response without `callbackStatus`, so it carries `tables` too.
- **MCP** `generate_bpmn`: `include: ['tables']` adds the same key, last (`'tables'` is not in the default
  list, and without it the key never appears). `matrixBy` (`"role"` or `"unit"`) chooses the level and is
  **ignored** when `include` does not contain `'tables'`. A bad `matrixBy` is a `schema_error` with an
  entry at `/matrixBy`. Not with `drillDown` (a 2.x model refuses drill-down anyway).
- **Refusals** (`schema_error`, nothing else runs; the entries have no code):
  - a 1.x model: HTTP `{ path: "/tables", message: "tables apply to format 2.x models only", params: {} }`, MCP
    the same entry at `path: "/include"`. Before the tables existed, MCP `include: ['tables']` returned `{}`
    and an HTTP `tables` field was ignored; both are refused now.
  - a malformed value: an HTTP `tables` that is not an object (`null` included), has another property, or
    has a `by` outside `role`/`unit` gives the ajv entry at `/tables` or `/tables/by` (for `by`:
    `{ message: "must be equal to one of the allowed values", params: { allowedValues: ["role", "unit"] } }`).
  - a catalogue that does not resolve gives no tables; the diagram is blocked by the same errors.

### validation vs. diagnostics

They answer different questions, and neither substitutes for the other.

`validation` comes from the rule engine, which reasons about the Logic-Core graph and
**never sees a coordinate**. A process can be structurally sound — every rule green —
and still produce an unusable diagram; that combination is what motivated the DI check.

`diagnostics` inspects the geometry actually produced for this request.
`diagnostics.ok` means "no ERROR-severity finding"; WARNING-severity findings are
reported but do not flip `status` to `"diagram_error"`.

| Code | Severity | Meaning |
|------|----------|---------|
| DI01 | ERROR | Two participants at identical coordinates |
| DI02 | ERROR | Participant shapes overlapping |
| DI03 | ERROR | A node outside the participant it belongs to |
| DI04 | ERROR | Lane bands overlapping inside a participant |
| DI05 | WARNING | A message flow crossing a participant it does not involve |
| DI06 | ERROR | A child outside its expanded subprocess |
| DI07 | ERROR | A sequence flow that does not start or end on its own node's shape |
| DI08 | WARNING | A sequence flow whose first or last segment lies on its own endpoint's outline for more than 5 px (#52) |
| DI09 | WARNING | A sequence flow running through its own source or target shape |
| DI10 | WARNING | A message flow running through a shape that is not one of its endpoints (groups and an endpoint's own subprocess excluded) |
| DI11 | WARNING | A sequence flow running through a shape that is neither its source nor its target (artifacts, groups and a box containing an endpoint excluded; a boundary event of the flow's own source or target is reported, and the message says so) |
| DI12 | WARNING | Two flow nodes of the same process, pool or expanded subprocess whose shapes overlap, so one hides the other; names both nodes (a boundary event on its own host, a node inside its own subprocess and artifacts excluded) |

DI05 is a warning rather than an error because a communication cycle across three or
more participants cannot be linearised into a single vertical stack — some crossings
are unavoidable; `poolOrder: "auto"` (see above) minimises them but cannot always reach
zero. The same holds for a participant with three or more message partners: a column gives it two
neighbours. For a format 2.x model in which no order of the participants avoids every crossing, each DI05
ends with ` No order of the participants avoids every crossing.` and is named by hint `H15` (see
[Message codes](#message-codes)); the CLI's `--strict` does not count it.
The CLI prints more than `diagnostics.di05GroupThreshold` (config.json, default 5) DI05 findings grouped by the participant each flow leaves, with a histogram of bands crossed (when some of them are named by `H15`, the first line adds `(no order of the participants avoids them; see H15)`, or `… avoids <n> of them …`, only when a caller marks some findings itself; `runPipeline` marks all or none); `diagnostics.issues` in the JSON result always has one DI05 per flow.

DI08 is a warning too: the flow is attached and the model is correct, but the line covers the shape's border and the arrowhead sits on it.

DI12 is a warning as well: the model is correct, but one node is drawn on top of another (for example a join gateway inside the task after it). Message: `Flow nodes "<a>" and "<b>" overlap by <w> × <h> px; one hides the other.` Data objects, data stores, annotations and groups are not compared.

**Example:**
```bash
curl -X POST http://localhost:3000/api/v1/generate \
  -H 'Content-Type: application/json' \
  -d '{"logicCore":{"nodes":[{"id":"s","type":"startEvent","name":"Start"},{"id":"e","type":"endEvent","name":"End"}],"edges":[{"id":"f1","source":"s","target":"e"}]}}'
```

---

## DMN diagnostics (DD01–DD03)

`scripts/dmn/di-check.js`'s `checkDmnDiagramIntegrity` plays the same role for a DRD that
`di-check.js` plays for a BPMN diagram — its own code namespace so the two can appear side by side.
Not yet reachable over HTTP or MCP (the DMN tool surface is still open, see `ROADMAP.md`);
today it is `runDmnPipeline(dc).diagnostics`, called directly or via the CLI
(`node dmn/pipeline.js`).

| Code | Severity | Meaning |
|------|----------|---------|
| DD01 | ERROR | Two DRD shapes overlapping |
| DD02 | ERROR | A shape outside the diagram's declared bounds |
| DD03 | ERROR | A requirement-connection endpoint that does not sit on its shape's boundary |

`diagnostics.ok` means "no ERROR-severity finding" — the same convention as BPMN's DI01–DI12 above.

---

## Petri-net integrity diagnostics (NC01–NC06)

`scripts/bpmn/net-check.js`'s `checkNetIntegrity` plays the same role for the Petri net
`bpmnToPN` (`scripts/bpmn/workflow-net.js`) produces that `di-check.js` plays for layout geometry:
it checks the *translation*, not the *model*. `checkSoundness` (used by rules WF01–WF03) reasons
about markings in whatever net it is handed and never sees the Logic-Core the net came from — a
translation defect (a dropped container, an edge that silently failed to produce a place) yields a
well-formed verdict about the wrong graph. `checkNetIntegrity` closes that gap by checking the net
itself: does every Logic-Core node have a transition, does every place get produced and consumed,
are ids unique. A process that is legitimately unsound (a real deadlock, a real dead end) is
expected to come out of this check clean — that judgment stays `checkSoundness`/WF01–WF03's job.

It runs on **every** `runPipeline` call and lands on `result.netDiagnostics` — same shape as
`diagnostics` (`{ ok, issues }`, `ok` meaning "no ERROR"), `null` on the early-return path where
validation blocked and no net was built. One call per process, with each finding prefixed
`[pool] ` and carrying `process`: NC messages name a node id and nothing else, and two
participants may legally reuse one, so an unprefixed collaboration finding would be
unattributable. It is computed **before layout**, not next to `checkDiagramIntegrity`, because
`preprocessLogicCore` rebuilds `proc.nodes` from an id-keyed map in place — two nodes sharing an
id collapse into one before ELK, and a later check would be judging a graph the defect had already
left.

It is a **separate key** from `diagnostics` rather than merged into it: `DiagnosticIssue.code` in
`references/api-schema.json` is a closed `DI01`–`DI12` enum with `additionalProperties: false`.
For the same reason `netDiagnostics` is **not surfaced over HTTP or MCP** — `/generate`,
`/orchestrate` and `generate_bpmn` assemble their payloads key by key and none of them carries it.
The CLI gates on it much as it gates on DI: an NC ERROR is fatal with no files written, an NC
WARNING is printed and fatal only under `--strict`. **INFO is printed and never fatal** — one
deliberate difference from the DI block, which has no INFO codes so the question never arose
there. NC05 is the case: its own message says multiple start events sharing one source place are
standard WF-net/OMG normalisation and *not* a defect (OMG §10.5.2 treats them as alternative
instantiations), and a gate that refuses to write files while quoting that sentence would be
telling the caller something false.

With `--drill-down` both CLI gates — DI and NC — run only together with `--strict`, and on the
undivided model: the CLI generates it as without `--drill-down`, passes it through the same gates and
writes the set only if they let it through and every diagram could be produced. Without `--strict`
`--drill-down` stops on a blocked parent only, so it can still write a file the ordinary path
refuses. Findings of the single diagrams are printed as notes in both cases, a rule finding that is
printed elsewhere in the same run left out; with `--strict` one that
the gates refuse even without `--strict` (a DI or NC ERROR, a duplicate id) stops the run.

The CLI repairs two things in a subprocess diagram that the library's `generateDiagramSet` and MCP
`drillDown` leave as they are: a subprocess with a reference to a top-level definition gets its
diagram, with the definitions (there it is blocked by S16), and nodes with a lane of the pool around
the subprocess are put in the lane of the subprocess diagram (there they lie outside it, DI03). A
subprocess whose layout throws is left out by the CLI and named; the library call rejects.

It is additionally fenced over every Logic-Core fixture at the top level of `tests/fixtures/` by
`scripts/bpmn/net-check.test.js`, so a new fixture is covered the day it lands without anyone
having to remember to add it. `tests/fixtures/negative/` is exempt from that scan by construction
(the fence reads one directory level) and is where a fixture that exists to be dirty belongs —
`tests/fixtures/negative/duplicate-ids-across-containers.json` is the NC06 case.

| Code | Severity | Meaning |
|------|----------|---------|
| NC01 | ERROR | A control-flow node produced no transition in the net |
| NC02 | ERROR | A transition has no incoming place although the Logic-Core gives its node an input — the translation dropped an arc |
| NC02b | ERROR | A transition has no outgoing place although the Logic-Core gives its node an output — the translation dropped an arc |
| NC03a | ERROR | A place is never produced by any transition |
| NC03b | ERROR | A place is never consumed by any transition |
| NC04 | ERROR | Two distinct edges were assigned the same place — an invariant assertion on `namePlaces` |
| NC05 | INFO | The source place has more than one consuming transition |
| NC06 | ERROR | Two distinct Logic-Core **nodes** share an id, or an edge-derived place id collides with the reserved source/sink place. Duplicate **edge** ids are out of scope — see below |

NC01 is the exact shape of the container-blindness defect this guard exists for: a translation
step silently drops a node instead of translating it, and the resulting net is still well-formed —
just not the model's net. NC02b, NC03a, NC03b and NC06 are the same class of drop applied to
places, arcs and ids respectively: each leaves a structurally impossible net (a transition that
destroys a token without producing one, a place nothing ever fills or drains, two elements sharing
one id) that no reachability search would ever flag as broken, because the search only sees the net
it was handed.

NC02 became ERROR once boundary events got a Petri-net translation. It had exactly one legitimate
cause — a boundary event, whose trigger is the host it attaches to rather than a sequence flow, so
it used to reach the net with a transition and no incoming arc, unfireable in every marking and
silently deleting its whole escalation path from every analysis. `wireBoundaryEvents`
(`scripts/bpmn/workflow-net.js`) now gives such an event exactly the input places its host
consumes, and a boundary event whose host cannot be found gets no transition at all (it is
disclosed on `skipped` instead). With the cause gone the code says what it always meant.

**NC02 and NC02b are scoped to translation defects, and the promotion to ERROR is what forced the
distinction.** "This transition can never fire" is true of two entirely different things: a
translation that dropped an arc, and a model that routes nothing into the node — a
`parallelGateway` nothing leads to, a subprocess with no incoming flow. The second is a faithful
translation of a defective model, so reporting it here would be the category error this pass's
whole contract forbids; the layer that owns it is WF01 (`checkSoundness` — a node the flow never
reaches is a dead transition), plus S04 in the rule engine for the missing-incoming half and S07
for the missing-outgoing half. A node with an outgoing flow but no incoming one — a stranded
`parallelGateway` — used to be caught by neither S04 nor S07 and reported only by the opt-in WF01;
S04 now asks about incoming flows only and names it too, so the always-on rule layer covers it.
WF01 remains the exhaustive form of the same question (no path from the start event, rather than
no incoming edge). Both codes therefore fire only when
the Logic-Core actually gives the node an input (resp. an output) that the net does not have.
Measured over 4000 random rule-engine-clean processes, the unscoped codes produced 6601 NC02 and
6612 NC02b ERRORs across 3380 of 3983 nets — while NC01, NC03a, NC03b, NC04 and NC06 never fired
once, which is what identifies these two as the whole of the model-judging.

Three input sources count, not one, and the third is the one worth stating: an incoming sequence
flow; a start event's own scope source place (`p_source`, or a container's `p_C#source`); and **a
boundary event's host**. A boundary event has no incoming sequence flow by definition (OMG
§10.5.4), so a naive "no incoming flow ⇒ not a finding" rule would exempt every boundary event and
blind NC02 to precisely the defect it was promoted to ERROR for. `net-check.test.js` carries the
regression test that fails if that clause is ever dropped.

NC04 became ERROR the same way, and for the same kind of reason. Its one legitimate cause was the
place-id scheme itself: a place used to be keyed on the node pair (`p_<src>_<tgt>`), so two flows
between the same two nodes — legal BPMN, and the everyday shape of a gateway with two conditions
leading to one consequence — collapsed onto a single place. The second flow's label overwrote the
first's, and the enumerated scenarios reported a decision the trace did not support. `namePlaces`
(`scripts/bpmn/workflow-net.js`) now gives each flow a place of its own, suffixing `#<k>` only
where the base id would otherwise recur, and publishes the edge→place map as `pn.placeOfEdge`.

**What NC04 checks after that change is narrower than the other codes, and worth being precise
about.** It reads `pn.placeOfEdge` and asks whether two distinct edges were assigned the same
place — it does not, and must not, re-derive the id from `source`/`target`, because re-deriving
would report every legal parallel pair as a collision. But that makes it an assertion of
`namePlaces`' own invariant ("distinct edges never share a place id") against `namePlaces`' own
output, rather than a comparison of the net against the Logic-Core the way NC01, NC03a and NC03b
are. Under
the current naming rule it therefore cannot fire on a net `bpmnToPN` produced — by construction,
which is the point. It is a regression fence on the invariant, kept at ERROR because any future
naming rule that breaks the invariant must fail loudly rather than degrade a diagram quietly, and
its value lives entirely in the vacuity test in `scripts/bpmn/net-check.test.js` that forces a
collision into the map and requires the code to fire. NC06's edge-derived shape (b) is a fence of
the same kind and was already one before this change.

**NC06 covers duplicate NODE ids, not duplicate edge ids, and that boundary is deliberate.** A
duplicate node id really is a translation defect: `transitions` is keyed `t_<node.id>` and
`buildContainer` mints one `p_<C>#source`/`p_<C>#sink` pair per container id, so the second node
overwrites the first and the net ends up with one transition where the model has two nodes —
NC06's message, "the net can only represent one of them", is literally true. A duplicate *edge* id
is a different thing: `namePlaces` keys places `p_<src>_<tgt>[#k]` and `pn.placeOfEdge` is keyed by
edge **object identity**, so two edges sharing an id get two places and two sets of arcs. Nothing
is overwritten, the net is a correct model of the Logic-Core, and NC06's message would be false.
Reporting it here would be exactly the category error the NC02/NC02b scoping above was performed
to remove — a Petri-net guard making a claim about XML serialisation.

Duplicate edge ids are nonetheless invalid BPMN (`xsd:ID` is document-wide unique), and the layer
that owns them detects them precisely: re-parsing the generated XML through bpmn-moddle reports
`duplicate ID <…>` in `validation.xmlWarnings`. **That one class of serialisation warning is
unconditionally fatal on the CLI's generate path** — no files written, exit 1, `--strict` or not —
because a document-wide-unique violation does not degrade the file, it makes it unloadable. The
rest of the `xmlWarnings` channel (`unknown attribute <…>` and friends) stays non-fatal outside
`--strict`. So both halves of the class block: node ids via NC06, flow ids via this gate, each in
the layer that can actually make a true statement about them.

`runPipeline` itself is unaffected — it is a library function and still returns the XML plus the
warning. The gate is the CLI's.

NC05 is disclosure, not a defect: van der Aalst's WF-nets require a single source, and OMG BPMN
2.0.2 §10.5.2 treats multiple start events as alternative instantiations of the same process, so
normalising them onto one source place with several consumers is standard, not a translation bug.
It stays INFO on purpose — a reader should be told, not warned.

`ok` means "no ERROR-severity finding" — the same convention as BPMN's DI01–DI12 and DMN's
DD01–DD03 above.

---

## POST /api/v1/validate

Validate Logic-Core against the rule engine without generating output.

**Request:** `{ "logicCore": {...}, "mode": "optimize", "correlationId": "uuid", "clientId": "my-app" }`

`catalog` (optional, object) — the embedded catalogue (`{ actors, systems?, data?, scheme? }`) of a format 2.x `logicCore` (see "Format 2.0" under Conventions); for a 2.0 model `validation` gains `findings`, and a scheme count rule the model breaks leads `infos` and `findings` as C09 information (also beside rule errors). `mode` (optional) — `"document"` (default) or `"optimize"`; in optimize mode `validation` gains `advisories` + `metrics.optimization`. `advisories` object shape: see `/api/v1/generate` above. `ruleProfile` (optional) — an inline profile object, as for `/api/v1/generate`.

`rules` (optional) — an inline rule set instead of `ruleProfile`, as for `/api/v1/generate`; `validation` then ends with `rulesFingerprint`. See "Rule sets" above. `messageLanguage` (optional) — as for `/api/v1/generate`.

`view` (optional) — an inline view object, checked as for `/api/v1/generate` (`400 view_error` when refused). It is not applied to the validation: see "Views over HTTP" below.

**Workflow-net layer.** A profile that enables `layers.workflow_net` (as `rules/strict-profile.json` does) adds the Petri-net soundness check (WF01–WF03). Its state search stops after 10 000 markings per process, or earlier when the used heap passes 70 % of the heap limit (checked every 4096 markings). A stopped search reports no WF01 and no "sink unreachable" (WF03), since it has not seen every transition that can fire; it reports the information `WF_LIMIT` instead (`Workflow-net analysis stopped after <n> states: liveness (WF01) and reachability of the end (WF03) are not fully checked.`, with the `[<pool name>] ` prefix in a collaboration; in `findings` with code `WF_LIMIT`, severity `INFO`), and `metrics.workflowNet[<process id>].truncated` is `true`, with `stopReason` `"states"` or `"memory"` (`null` after a complete search; the memory stop adds ` (memory limit)` after the state count in the message). A deadlock, an improper completion or an unsafe place found before the stop is still reported. After a stopped search `metrics.workflowNet[<process id>].deadTransitions` is `null` (it cannot tell a dead transition from one not reached yet); after a complete search it is the number of transitions that never fire. Over HTTP the limit is fixed. The library calls `runRules`, `validateLogicCore`, `validateModel` and `runPipeline` take `workflowNet: { maxStates }`, an integer from 1 000 to 2 000 000 (`null` or absent: the default; any other value a `TypeError` or `RangeError`, also when the layer is off). Time and memory grow with the markings the search visits, up to about 3 KB per marking: 40 966 markings (a stage of ten parallel branches) take about 2 s and 300 MB RSS, 177 151 markings about 6 s and 540–590 MB, 1 594 323 markings about 62 s and 2 GB. A limit above about 1 000 000 that a model actually reaches can need a larger heap than the machine's default (`node --max-old-space-size=<MB>`); otherwise the heap guard stops the search. The memory stop depends on the machine's heap limit and on the whole process's heap (other work in a busy server counts too), so a truncated result can differ between machines and runs; a search that completes was not touched by the guard and is deterministic. The guard needs some room: with a `--max-old-space-size` far below 512 MB the process can run out of heap before it reads 70 %. `runPipeline` drops rule infos, so there the stop shows only in `metrics.workflowNet` (the CLI prints a line for it, see `cli.md`).

**Response 200:**
```json
{ "correlationId": "uuid", "status": "success", "validation": { "errors": [...], "warnings": [...], "advisories": [...], "metrics": {} } }
```
`status` is always `"success"` here (unlike `/generate`, it does not flip to an error status when `validation.errors` is non-empty — a non-empty `errors` array is itself the signal).

**Errors:** `400 { correlationId, status: "schema_error", errors }` — schema gate rejected the input. `500 { …, error: "naming data unavailable" }` as for `/api/v1/generate`.

**Example:**
```bash
curl -X POST http://localhost:3000/api/v1/validate \
  -H 'Content-Type: application/json' \
  -d '{"logicCore":{"nodes":[{"id":"t","type":"task","name":"Do"}],"edges":[]}}'
```

---

## POST /api/v1/import

BPMN 2.0 XML → Logic-Core JSON (round-trip via the DOM parser).

**Request:** `{ "bpmnXml": "<?xml ...", "correlationId": "uuid", "clientId": "my-app" }`

**Response 200:** `{ "correlationId": "uuid", "status": "success", "logicCore": {...} }`

For a diagram generated from a format 2.0 model (the attributes `bg:modelVersion`, `bg:view`, `bg:catalog` on `bpmn:definitions`), the response also carries `"notices": [{ "code": "N01", "message": "Diagram generated from a format 2.0 model. Changes belong in the model. Importing yields a format 1.x model; assignments and catalogue references are lost." }]`. The import never refuses: `logicCore` is a format 1.x model (formed lanes as ordinary lanes). A modeler that drops the `bg:` attributes on saving also drops the notice. A 1.x response has no `notices` key unless an ad hoc subprocess of the file loses a setting (`N03`, see "Message codes"). A diagram of a view that hides steps also carries `bg:reduced="true"` on `bpmn:definitions` (and a `<bg:hidden ref="<id>"/>` per hidden step in the `extensionElements` of its process); its response then lists a second notice, `{ "code": "N02", "message": "Diagram of a view that hides or merges steps. An import lacks the hidden steps and reads merged steps as a subprocess." }`, after N01, and the import still succeeds: it is a warning, not a refusal. The importers read the `bg:reduced` and `bg:hidden` markers as nothing. The CLI (`node bpmn/import.js`) prints `[N01] <message>` (then `[N02] <message>`) on stderr; MCP `import_bpmn` adds a second text block, the JSON `{"notices":[…]}` (see "Message codes").

Native data associations (`dataInputAssociation`, `dataOutputAssociation`) on a task, subprocess or event, at any depth, come back in `logicCore.associations` as directed associations between the element and its data object or data store reference, for 1.x diagrams too; one without an `id`, or one that names a property or an `ioSpecification` input, is skipped. A diagram of a format 2.1 model with data keeps its data references as data nodes and its links as associations; the plain line of an access that was not recorded is an association without a direction. Details: [`round-trip.md`](round-trip.md).

**Errors:** `500 { correlationId, status: "internal_error", error }` — parse failure.

**Example:**
```bash
curl -X POST http://localhost:3000/api/v1/import \
  -H 'Content-Type: application/json' \
  -d '{"bpmnXml":"<?xml version=\"1.0\"?>..."}'
```

---

## POST /api/v1/orchestrate

Multi-agent flow: (LLM extraction if `userText`) → reviewer → pipeline → compliance. Accepts either `userText` (needs an LLM) or a ready `logicCore`.

**Request:**
```json
{
  "userText": "Order processing with manager approval",
  "logicCore": { ... },
  "llmConfig": { "apiKey": "sk-...", "model": "gpt-4o-mini", "timeout": 120000 },
  "ruleProfile": { "profile": "strict-ish", "overrides": { "M01": { "severity": "ERROR" } } },
  "mode": "optimize",
  "correlationId": "uuid",
  "clientId": "my-app"
}
```
- One of `userText` or `logicCore` is required.
- `mode` (optional) — `"document"` (default) or `"optimize"`/`"soll"`; optimize mode adds `validation.advisories` + `metrics.optimization` to the response.
- `ruleProfile` (optional) — an inline profile object, as for `/api/v1/generate`. It applies in every phase that judges the model — the reviewer (so an issue the profile makes an ERROR reaches the refinement loop), the layout pass (`validation`) and compliance — together with `mode`, so `validation` and `compliance` agree.
- `rules` (optional) — an inline rule set instead of `ruleProfile`, as for `/api/v1/generate`; it applies in the same phases and is checked before any LLM call. `validation` carries `rulesFingerprint`.
- `messageLanguage` (optional) — as for `/api/v1/generate`; checked before any LLM call.
- `catalog` (optional, object) — the embedded catalogue (`{ actors, systems?, data?, scheme? }`) of a format 2.x `logicCore`, as for `/api/v1/generate`; ignored with `userText`, which yields a 1.x model.
- `view` (optional) — an inline view object, as for `/api/v1/generate`; see "Views over HTTP" below.
- `visualRefinement` (optional, boolean or object) — which refinement passes run. `true` / `false` switch both; an object switches single passes over the server's defaults: `{ "laneCompaction": false }`. Passes: `edgeLabelCollisionRepair` (default on), `laneCompaction` (default on). Anything else → `400 schema_error`. Schema: `references/api-schema.json` `$defs/VisualRefinementOption`. Not accepted by `/api/v1/validate`, which runs no layout.
- `bendRule`, `nodeLabelsAvoidFlows`, `foreignShapeRepair`, `collapsedSubPlanes` (optional, booleans) — as for `/api/v1/generate`; forwarded to the layout phase. Checked, with `visualRefinement`, before any LLM or callback work: an invalid value is a `400 schema_error` and nothing else runs.
- `llmConfig` is required when `userText` is given; if omitted, the server falls back to `OPENAI_API_KEY`/`OPENAI_BASE_URL`/`OPENAI_MODEL` env vars when present. A client `llmConfig` needs `apiKey` and `model`; **omit `baseUrl`** to use the server-configured endpoint (`OPENAI_BASE_URL`, else `https://api.openai.com/v1`). A client `baseUrl` is accepted only when the operator lists its origin in `LLM_BASE_URL_ALLOWLIST` (comma-separated, empty by default) and it then passes the same address check as `callbackUrl`.
- `timeout` optional, clamped to (0, 300000], default 120000. A transport error or a 408/429/5xx answer is retried with backoff (`config.json → llm.retry`, by default 3 retries, Retry-After honoured up to 60 s), so one LLM call can take up to `(retries + 1) × timeout` plus the waits before the request answers `502 llm_error`.

**Response 200:**
```json
{
  "correlationId": "uuid",
  "status": "success",
  "logicCore": {...},
  "bpmnXml": "<?xml ...",
  "svg": "<svg ...",
  "validation": {...},
  "diagnostics": { "ok": true, "issues": [] },
  "compliance": { "isCompliant": true, "errors": [], "warnings": [], "infos": [], "violations": [] },
  "history": [ { "agent": "modeler", "phase": "extract", ... } ],
  "iterations": 1
}
```
For a format 2.x model `compliance` also carries `findings` (the `validateModel` verdict), and the C09 lines of a scheme count rule the model breaks lead `compliance.infos` and `compliance.findings` (severity `INFO`); they never make the model non-compliant.

`diagnostics` is populated once layout has run; see "validation vs. diagnostics" under `/api/v1/generate` above — this endpoint's `status` does not currently flip to `"diagram_error"`, so a caller that only checks `status` should also check `diagnostics.ok`.

**Errors:**
- `400 { error: "Provide userText (string) or logicCore (object)" }` — neither given.
- `400 { error: "llmConfig requires apiKey and model" }` — incomplete `llmConfig`.
- `400 { error: "llmConfig.baseUrl ..." }` — a client `baseUrl` whose origin is not allowlisted, or that targets an internal address.
- `400 { correlationId, status: "schema_error", errors }` — provided `logicCore` failed the schema gate.
- `400 { correlationId, status: "profile_error", error }` — the `ruleProfile` or `rules` was refused (see `/api/v1/generate`).
- `502 { correlationId, status: "llm_error", error: "LLM provider request failed" }` — the LLM endpoint failed (unreachable, non-2xx, unusable answer). The provider's response is never passed through; the server logs the detail.
- `500 { correlationId, status: "internal_error", error }`.
- `500 { correlationId, status: "internal_error", error: "naming data unavailable" }` — see "Naming languages" under `/api/v1/generate`; `refine` and `amend` keep the model's `language`.

**Example:**
```bash
curl -X POST http://localhost:3000/api/v1/orchestrate \
  -H 'Content-Type: application/json' \
  -d '{"userText":"Approval process","llmConfig":{"apiKey":"sk-...","model":"gpt-4o-mini"}}'
```

---

## POST /api/v1/chat

Discovery conversation before generation. Multi-turn; the LLM decides when enough context is gathered and returns a `suggestedSummary` to feed into `/api/v1/orchestrate`.

**Request:**
```json
{
  "messages": [
    { "role": "user", "content": "I need an approval process" },
    { "role": "assistant", "content": "How many participants?" },
    { "role": "user", "content": "Two: customer and clerk" }
  ],
  "correlationId": "uuid",
  "llmConfig": { "apiKey": "...", "model": "..." }
}
```
- `messages` (required): 1–50 objects `{ role, content }`. `role` is `"user"` or `"assistant"` — a `system` message, or any other role, is refused, since the server puts its own discovery prompt first; `content` is a string of at most 20 000 characters. Any other field of a message is dropped, never forwarded to the LLM.
- `llmConfig` optional — falls back to `OPENAI_API_KEY` env vars when omitted. `baseUrl` rules as for `/api/v1/orchestrate`.
- `correlationId` should be a client-generated UUID, persisted across the conversation and re-sent every turn.

**Response 200:**
```json
{
  "reply": "How many participants are involved?",
  "readyToGenerate": false,
  "suggestedSummary": null,
  "correlationId": "uuid"
}
```
When the LLM has enough context: `readyToGenerate: true` and `suggestedSummary` is a paragraph to pass as `userText` to `/orchestrate`. `readyToGenerate` is `true` only when the LLM answered the boolean `true` (a string `"false"` is `false`); `suggestedSummary` is a string or `null`.

**Errors:**
- `400 { error: "messages must be a non-empty array" }`.
- `400 { error: "messages must hold at most 50 entries" }`.
- `400 { error: "messages[<i>] must be an object { role, content }" }`, `400 { error: "messages[<i>].role must be \"user\" or \"assistant\"" }`, `400 { error: "messages[<i>].content must be a string" }`, `400 { error: "messages[<i>].content must be at most 20000 characters" }` — the first offending message by index; its content is never echoed. The LLM is not called.
- `400 { error: "llmConfig is required (or set OPENAI_API_KEY on the server)" }`.
- `400 { error: "llmConfig requires apiKey and model" }`.
- `400 { error: "llmConfig.baseUrl ..." }` — see `/api/v1/orchestrate`.
- `502 { correlationId, status: "llm_error", error }` — the LLM endpoint failed; the provider's response is not passed through.
- `500 { correlationId, status: "internal_error", error }` — the LLM's answer could not be parsed.

**Example:**
```bash
curl -X POST http://localhost:3000/api/v1/chat \
  -H 'Content-Type: application/json' \
  -d '{"messages":[{"role":"user","content":"I need an approval process"}],"llmConfig":{"apiKey":"sk-...","model":"gpt-4o-mini"}}'
```

---

## POST /api/v1/telemetry

Best-effort frontend event log. No schema gate — loose by design. Appends one JSONL line to the audit log.

**Request:**
```json
{
  "event": "bpmn.edit",
  "correlationId": "uuid",
  "diagramId": "uuid",
  "details": { "commandType": "shape.move", "elementCount": 12 }
}
```

**Response 200:** `{ "status": "ok" }`

`event` and `diagramId` are recorded cut to 128 characters, every key and string inside `details` is bounded (128 / 500 characters) and control and format characters are escaped.

**Errors:** `400 { error }` — a malformed request, including `details` whose JSON exceeds 8 KiB, or an invalid `correlationId`.

**Example:**
```bash
curl -X POST http://localhost:3000/api/v1/telemetry \
  -H 'Content-Type: application/json' \
  -d '{"event":"session.start","correlationId":"abc","details":{}}'
```

---

## GET /api/v1/config

Frontend bootstrap: reports whether the server has an LLM key configured via env var, so the frontend can skip its API-key modal. Pre-auth, not rate-limited. Reveals no secret.

**Request:** none (no body, no auth).

**Response 200 (dev mode, no `BPMN_API_KEY`):**
```json
{ "envKeyConfigured": true, "model": "gpt-4o-mini" }
```
`model` is `null` when no `OPENAI_API_KEY` is set.

**Response 200 (production, `BPMN_API_KEY` set):**
```json
{ "envKeyConfigured": true }
```
The `model` field is omitted in production to minimize information disclosure.

**Example:**
```bash
curl http://localhost:3000/api/v1/config
```

---

## Message codes

**Pool prefix.** In a collaboration, a finding or hint that belongs to one pool starts with `[<pool name>] ` (the pool's id when it has no name): the rule findings that run per pool (code rules, data rules, WF), the net check (NC) and the hints H01 to H06, H08, H10, H11, H19, H20 and H22 to H24. The name there is cut to 200 characters (UTF-16 units) and then gets `…`; outside the data rules the cut is not inside a character. In the findings of the data rules, control characters, line and paragraph separators and format characters (soft hyphen, zero-width and bidi characters) of the name are also written as `\uXXXX` after the cut, so that prefix can be longer, and its cut can leave the first half of a character outside the BMP. Once the data rules have used up their 128 KiB, their findings cut it to 60. M10 on a pool's name, `process "<name>"` in H06 and `pool` on an advisory carry the name whole.

The messages of the format 2.0-specific path (catalogue C, format F, lane formation C/H, import notice N) and of the translator `migrate` (H07, MG) carry a code from one registry (`scripts/shared/message-codes.js`). A text carrier keeps its string and leads with `[<code>] `; an object carrier has a `code` field; a `CatalogRejectedError` has `messageCode`. Rule messages (S, M, P, WF, K) keep their text unprefixed and get their rule id only as `code` in `validation.findings`. Text stays English. A request whose model is 1.x, or has no `$schemaVersion`, gets responses without codes. The one exception is the translator `migrate` (library `migrateModel` in `scripts/bpmn/migrate.js`): it reads only 1.x models, and every entry of its report (`{ code, message, elements }`, the message leading with `[<code>] `) is coded.

| Code | Family | Meaning |
|------|--------|---------|
| C01 | catalogue | a reference to an actor or unit that the catalogue does not have, or assignments without a catalogue; an assignment, `unit` or `partOf` that names a system ends `is a system, not an actor` (`not a unit`), one that names a data item `is a data item, not an actor` (`not a unit`) |
| C02 | catalogue | an actor's unit or `partOf` is a role, not a unit |
| C03 | catalogue | an id occurs more than once in the catalogue (actors, systems and data share one id space): `actor id "<id>" occurs <n> times in the catalogue` (or `in the actors of the process file`), `system id "<id>" occurs <n> times in the catalogue` (or `in the systems of the process file`), `data id "<id>" occurs <n> times in the catalogue` (or `in the data of the process file`), `id "<id>" is both an actor and a system in the catalogue`, `id "<id>" is both an actor and a data item in the catalogue`, `id "<id>" is both a system and a data item in the catalogue` (effective lists) |
| C04 | catalogue | an assignment type outside the scheme, or more than one performer on a node |
| C05 | catalogue | an assignment type not allowed on this kind of node: a gateway carries only the performer type (`gateway "<id>": only the performer type "<p>" is allowed, not "<k>"`); an event takes every type of the scheme |
| C06 | catalogue | the responsibility scheme is unknown or malformed, or a count rule names an unknown type, itself, or lets the performer occur twice |
| C07 | catalogue | units nest in a cycle: partOf leads back to the unit it started from |
| C09 | catalogue | a step's assignments break a count rule of the responsibility scheme (more of a type than its max, or a type without one of the types it requires); information, never an error: `[C09] step "<name>" (<id>): type "<k>" occurs <n> times; scheme "<scheme>" allows at most <max>`, `[C09] step "<name>" (<id>): type "<k>" needs "<r>" on the same step (scheme "<scheme>")` (several keys: `needs one of "<r1>", "<r2>"`; a step without a name or with a blank one: `step "<id>"`); activities only, per step in model order; an automatic step without a performer does not report a `requires` that only the performer type meets, per type in scheme order, `max` before `requires` |
| C10 | catalogue | a lane id collides with another id of the model |
| C11 | catalogue | the catalogue cannot be read: missing, not a regular file, too large, not JSON, or an empty path |
| C12 | catalogue | the catalogue content is refused: the bounds, or the catalogue schema (a model-carried `actors` list shares the catalogue's Actor schema, so its schema failures surface as F01 at the format gate; only the bounds reach C12) |
| C13 | catalogue | the catalogue source is wrong for a 2.x model: a path without an object, the process file changing the scheme of a catalogue, or a catalog field on stdin |
| C14 | catalogue | a system reference that names no system of the catalogue: `node "<id>": system "<ref>" is not in the catalogue`, `node "<id>": "<ref>" is an actor, not a system`, `node "<id>": "<ref>" is a data item, not a system`; with no catalogue source at all (no catalogue passed, no `actors`, `systems` or `data` in the model) one leading `the model names systems but no catalogue was given; …` instead of a line per node. An assignment, `unit` or `partOf` that names a system is C01 ending `is a system, not an actor` (`not a unit`) |
| C15 | catalogue | a step field on a node that cannot carry it: `node "<id>": a system belongs on a task, not on <type>` (the task classes: `task`, `userTask`, `manualTask`, `serviceTask`, `scriptTask`, `businessRuleTask`, `sendTask`, `receiveTask`), `node "<id>": data access belongs on an activity, not on <type>` (the task classes plus `subProcess`, `transaction`, `callActivity`; no event, gateway or annotation) |
| C16 | catalogue | a data access that names no data item of the catalogue (an unknown id, an actor or system id), lists the same access twice or both recorded and not recorded, or data without a catalogue: `node "<id>": data "<ref>" is not in the catalogue`, `node "<id>": "<ref>" is an actor, not a data item`, `node "<id>": "<ref>" is a system, not a data item`, `node "<id>": data access to "<ref>" (<read\|write\|access not recorded>) is listed <n> times` (exact duplicates), `node "<id>": data access to "<ref>" is both recorded (<read\|write>) and not recorded; keep one form`; with no catalogue source at all (no catalogue passed, no `actors`, `systems` or `data` in the model) one leading `the model names data but no catalogue was given; …` instead of a line per node |
| C17 | catalogue | an id derived for a data reference, its connection, placeholder, data object or data store collides with another id of the model: `data id "<derived>" (step "<s>", data "<d>") collides with "<other>"; rename that id of the model`, and for two derived ids `data id "<derived>" (step "<s>", data "<d>") collides with the data id of step "<s2>", data "<d2>"; rename one of the steps or data items`. The derived ids: reference `<step>__<data>`, connection `<step>__<data>__read` / `__write` / `__link`, input placeholder `<step>__input`, data object `<process>__<data>`, data store `<data>__store`; they (a reference and a connection also with its `_di` form, a reference also with its `_do` form) are checked against every id of the model (not the catalogue lists) with its `_di` and `_do` forms, and against each other. A placeholder, data object or data store is named `(input placeholder of step "<s>")`, `(data object of data "<d>" in process "<p>")`, `(data store of data "<d>")`, and as the other id `the input placeholder of step "<s>"`, `the data object of data "<d>" in process "<p>"`, `the data store of data "<d>"` |
| F01 | format | a format 2.0 schema violation (one per schema error) |
| F02 | format | a `$schemaVersion` of the 2 line other than "2.0", "2.1" and "2.2" (`$schemaVersion "<v>" is not supported; only "2.0", "2.1" and "2.2" are supported`, `params` `{ supported: ["2.0", "2.1", "2.2"] }`) |
| F03 | format | format 2.0 is not accepted at this entry point |
| F04 | format | an option or mode that is not available for format 2.0 |
| F05 | format | a `decisions` option that fails the Decision-Core schema |
| F06 | format | a field of a later 2.x version in a model that declares an earlier one: `system`, `systems`, `data` or `dataAccess` in a "2.0" model, `control` in a "2.0" or "2.1" model, one entry per use after the schema errors (`"system" needs format 2.1; set "$schemaVersion" to "2.1"` at `/nodes/<i>/system`, at any depth and in each pool; `"systems" needs …` at `/systems`; `"data" needs …` at `/data`; `"dataAccess" needs …` at `/nodes/<i>/dataAccess`; `"control" needs format 2.2; set "$schemaVersion" to "2.2"` at `/nodes/<i>/control`; `params` `{ field, version }`) |
| H01 | hint | a join gateway was derived in front of a node that more than one flow enters, or split off a mixed gateway |
| H02 | hint | a node has no performer and is placed in the unassigned lane |
| H03 | hint | an automatic step has no performer and is placed in its neighbour's lane (view default; `lanes.automatic` `"lane"` gives it a lane of its own, H19) (`Automatic step "<name>" (<id>) has no performer; it is placed with its neighbour in lane "<lane>". Set lanes.automatic to "lane" for a lane of its own.`, `elements` is `[nodeId, laneId]`) |
| H04 | hint | the unit of a performer is not recorded |
| H05 | hint | a lane name is longer than the lane name limit |
| H06 | hint | a process has nothing the view forms lanes from, so no lanes: no performer (`No assignments in process "<name>": no lanes.`, or `No performer in process "<name>": no lanes.` when the process has assignments of other types only), in the system view no task with a system (`No systems in process "<name>": no lanes.`); `elements` is `[processId]` |
| H07 | hint | `migrate`: a lane or a role became an actor without kind (`Lane "<name>" became actor "<id>" without kind; check its kind.`, for a role `Role "<name>" became actor "<id>" without kind; check its kind.`; `elements` is `[actorId]`); one per created actor, in the report of `migrate` only, never in `validation.hints` |
| H08 | hint | a node has no neighbour with a lane, or a boundary event no host with a lane (`Boundary event "<name>" (<id>) has no host with a lane: lane "(nicht zugeordnet)".`, reached only without prior validation), and is placed in the placeholder lane: the unassigned lane, in the system view the lane `(System nicht erhoben)` |
| H09 | hint | a catalogue entry (actor, system or data item) is replaced by an entry of the process file (`Catalogue entry "<id>" is replaced by the process file.`, `elements` is `[id]`); one hint per replaced entry, in the order of the process file's `actors`, then of its `systems`, then of its `data` |
| H10 | hint | the marker of an event was inferred from its name, under the declared language (`Event "<name>" (<id>): marker "<marker>" inferred from its name (language "<tag>"). To change it, set "marker" to the symbol you want, or to "none" for a plain event.`, `elements` is `[id]`; the clause `, or to "none" for a plain event` only on an end or intermediate throw event and a start event outside an event subprocess); only for a model with a supported `language`; an event with `marker` (also `"none"`) gets no H10 or H11 |
| H11 | hint | the name of an event gave a marker before a language was declared and gives none or another one under it (`Event "<name>" (<id>): its name gave marker "<marker>" before a language was declared; under language "<tag>" it gives no marker. Set "marker" to the symbol you want, or to "none" for a plain event.`, `elements` is `[id]`; the `"none"` clause as in H10); an event with H11 gets no H10 |
| H12 | hint | the declared `language` is a valid tag without naming conventions here (`Language "<tag>" has no naming conventions here; the naming rules M01, M05 and M06 are skipped (supported: de, en).`, `elements` is `[]`); M01, M05 and M06 skip the model; never together with H13 |
| H13 | hint | the task names follow another registered language than the declared one (`The task names look like "<other>" but the model declares "<declared>": <f> of <n> fail the <Declared> convention, <p> pass the <Other> one.`, `elements` is `[]`); given when the model has at least 3 named tasks (all levels, all pools), at least 60 % fail the declared convention and at least 80 % pass that of another registered language; a name that passes only because its first word is unlisted counts as failing the declared convention and as not passing another one |
| H14 | hint | task names pass M01 only because their first word is not on the verb list of the declared language (`First word not in the English verb list: '<word>', '<word>'. If these are verbs nothing is wrong; add them to "verbs" through BPMN_NAMING to silence this hint.`, `elements` is `[]`); one hint per model naming at most 10 distinct first words (compared folded, in the order of first occurrence, all levels and pools), followed by ` and <n> more` when there are more; only English has such words (German decides by form); never together with H12 or H13 |
| H15 | hint | a message flow crosses an uninvolved participant in every order of the stacked participants (`No order of the participants avoids every crossing: stacked in one column a participant has at most two neighbours, and "<participant>" exchanges messages with <n> participants. DI05 on "<flow>", … is reported but does not fail --strict. Accept the crossing, or reduce the message partners (for example, merge black-box participants that play the same part).`; with several such participants `"<p>", "<q>" each exchange messages with more than two participants`, without one `"<p>", "<q>", "<r>" exchange messages in a cycle`; `elements` is the flow ids); the message names at most 10 flows, followed by ` and <n> more` when there are more, `elements` all of them; format 2.x only, after the naming hints (H10–H14), before H16; each named DI05 message ends with ` No order of the participants avoids every crossing.` and the CLI's `--strict` does not count it. Given when no order of all participants avoids every crossing (exact, up to 16 participants; above that never; a node inside a subprocess has no participant here, as in DI05, and such a model gets none); then every DI05 of the drawn order is named, also under `poolOrder: "declared"` where another order would cross less |
| H16 | hint | a label is still broken inside a word: no blank, hyphen, soft hyphen or hyphenation point fits the line (`The text of "<id>" is broken inside the word "<word>": it is wider than the line and has no place to break. Put a soft hyphen (U+00AD) in the name where the word may break, or shorten the word.` when the model declares `de` or `en` (including `de-AT`, `en-GB`); in any other model the text is `… Put a soft hyphen (U+00AD) in the name where the word may break, declare the model's language ("de" or "en") so the generator can hyphenate it, or shorten the word.`; several words: `the words "<a>", "<b>": they are wider than the line and have no place to break`; the first part reads `The text of` an activity or subprocess, `The label of` an event, gateway, data object, data store or group, `The label of the flow` a sequence or message flow, `The text of` a text annotation, `The name of the participant` a pool, `The name of the lane` a lane); one hint per label, every cut word named once, `elements` is `[id]` of the element the label belongs to; any format, after H15, in the order the SVG draws the labels. Lines break between words first, so a word that fits its line is never named; with `language` `de` or `en` a word that cannot fit its box gets hyphenation points first (not in lane, pool and expanded subprocess titles; a label where a cut remains is drawn as without a language), and the hint names only the words the SVG still cuts. The hint reports what the SVG shows and quotes the names as written; bpmn.io lays names out itself and may cut a word the SVG does not. A soft hyphen in the name is the place a word may break, shown as a hyphen where it breaks, and counts as zero width in the text measurement (also the DMN renderers', which use neither the word-boundary breaker nor hyphenation) |
| H17 | hint | a message catcher has no incoming message flow, in a model with more than one participant (`The message start event "<id>" ("<name>") waits for a message, but no message flow arrives at it. Draw the message flow from the sender to it, or remove the message marker.` (for a receive task: `… or make it a plain task.`); the kind reads `message start event`, `message catch event`, `message boundary event` or `receive task`; the quoted name is left out when there is none; `elements` is `[id]`); a catcher is a start event, intermediate catch event or boundary event whose marker is `message` (the marker the XML writer writes, so it matches the `messageEventDefinition`: the explicit `marker`, else the one inferred from the name) or a receive task, at any depth, an event subprocess start and a catcher inside a subprocess included; a participant is an expanded or a collapsed (black box) pool, a model with one participant gets none; only a message flow whose `target` is the catcher's own id counts, a flow that ends at the enclosing subprocess or pool does not; one hint per catcher in document order; any format, after H16; generate path only, never fails `--strict`. The mirror case (a sending element without an outgoing flow) is not reported |
| H18 | hint | a label in the way or in the wrong place, one hint per finding, the case named in words: a flow crosses a label (`The sequence flow "<flow>" crosses the label of the gateway "<id>": the line runs through the text. Move the label or the flow in a modeler, or shorten the name.`; `message flow` for a message flow; the label's owner reads `event`, `gateway`, `data object`, `data store`, `sequence flow` or `message flow`; `elements` is `[flowId, ownerId]`), an edge label sits nearer to a foreign shape (`The label of the sequence flow "<flow>" sits nearer to "<shape>" (<d> px) than to its own flow (<own> px), so it reads as belonging to "<shape>". Move the label next to its flow in a modeler.`; `elements` is `[flowId, shapeId]`), or two labels crowd each other (`The label of the event "<a>" overlaps the label of the gateway "<b>". Move one of the labels in a modeler, or shorten a name.`, or `is too close to (<gap> px from)` instead of `overlaps`; `elements` is `[a, b]`, each pair once). A flow crosses a label when its route runs at least 2 px inside the label box of an event, gateway, data object or store, or of another flow; its own label never counts, the label of the node it starts or ends at does. An edge label sits nearer when it is more than 6 px from its own route (`layout.edgeLabelGap` plus 2 px) and more than 10 px nearer to a shape that is neither its source nor its target (an expanded subprocess, a group, a pool or a lane is no such shape). Two labels crowd each other when they overlap or are less than 2 px apart. The boxes are the text boxes the SVG draws the lines into, i.e. the `BPMNLabel` bounds the DI writes without the slack `labelBounds` adds (for one line the text width rounded up to a whole pixel plus 1 px, for several the 90 px wrap width, about the same centre), the routes the written waypoints, after every layout pass; the hint moves nothing. Task text, participant and lane names, text annotations and associations are not checked. Order: every crossing (by flow, then label), every misplaced label, every crowded pair; any format, after H17, before H25; generate path only, never fails `--strict` |
| H19 | hint | an automatic step has no performer and is placed in the automatic lane, only with the view option `lanes.automatic` `"lane"` (role or unit view; never in the view `systeme`) (`Automatic step "<name>" (<id>) has no performer: lane "(automatisch)".`, or the view's `automaticName`; `elements` is `[nodeId, laneId]` with the lane `L.<process>._automatic`); a boundary event on it follows it without a hint of its own; it replaces the H03 (and an H08) of that step |
| H20 | hint | a task or other activity has no recorded system and is placed in the system-not-recorded lane, view `systeme` (`lanes: "system"`, or `{ "by": "system", "mergeLane": … }`) only (`No system recorded for "<name>" (<id>): lane "(System nicht erhoben)".`, `elements` is `[nodeId]`); every activity without `system` gets one, automatic tasks and subprocesses included; no H02, H03 or H04 in this view |
| H21 | hint | a data item used by a step has no recorded kind and is drawn as a data object (`Data item "<name>" (<id>) has no recorded kind: drawn as a data object.`, `elements` is `[dataId]`); once per used item without `kind`, in order of first use (steps depth-first in document order, top level then pools) |
| H22 | hint | a step a view names to hide stays visible, or the view names a step the model does not have (`Step "<name>" (<id>) stays visible: <reason>.`, or `Step "<id>" stays visible: <reason>.` for a step without a name, `elements` is `[stepId]`; `[<pool name>] ` leads it in a collaboration). The reasons, the first that applies: `a start event is never hidden`, `an end event is never hidden`, `a boundary event is never hidden`, `a gateway is never hidden`, `a subprocess is never hidden` (`a transaction is never hidden`), `a compensation activity is never hidden`, `a link event is never hidden`, `it is inside the collapsed subprocess "<sp>"` (these only when an id names the step; a property selector skips such steps silently), then for both kinds of selector `a boundary event is attached to it`, `no sequence flow enters it`, `no sequence flow leaves it`, `<n> sequence flows leave it`, `its leaving flow "<f>" has a label, a condition or a default mark`, `it follows the event-based gateway "<g>"`, `hiding it would make a flow from "<x>" to itself`, `hiding it would lead <n> flows into the <parallel, inclusive or complex> gateway "<g>"`. An unknown id: `The view names step "<id>" to hide; the model has no such step.`, `elements` is `[id]`, after the others, in view order |
| H23 | hint | a message flow of a hidden step now starts or ends at the step's pool (`Message flow "<mf>" of step "<step>", which is not drawn, now starts at "<pool>".`, or `now ends at`; `elements` is `[flowId, stepId, poolId]`), or a text annotation is left out because it belonged only to hidden steps (`Text annotation "<id>" belonged only to step "<step>", which is not drawn; it is left out.`, `elements` is `[annotationId, stepId]`); `[<pool name>] ` leads it in a collaboration |
| H24 | hint | a gateway stays drawn although, after hiding, all its branches lead to one node (`Gateway "<name>" (<id>) stays drawn: after hiding, all its branches lead to "<x>".`, or `Gateway "<id>" …` without a name, `elements` is `[gatewayId, nodeId]`; `[<pool name>] ` leads it in a collaboration); only for a gateway with two or more leaving flows whose targets differed before hiding |
| H25 | hint | an element uses a feature the BPMN XML does not carry, so the `.bpmn`, BPMN editors and a re-import lose it; the SVG draws it, except inside a collapsed subprocess: a node with `isAdHoc` that is no `subProcess` (an ad hoc `subProcess` is written as `bpmn:adHocSubProcess` and gets no hint) (`The call activity "<id>" ("<name>") is ad-hoc (isAdHoc): the SVG draws the tilde, but the .bpmn writes no ad-hoc marker, so BPMN editors and a re-import lose it.`; the type is named in words; a node that is not an activity, where the SVG draws no tilde, reads without `the SVG draws the tilde, but `) or an event whose marker is `multiple` or `parallelMultiple` (`The end event "<id>" ("<name>") has the marker "multiple": the SVG draws it, but the .bpmn writes a plain event without an event definition, so BPMN editors and a re-import lose the marker.`; the kind reads `start event`, `end event`, `intermediate catch event`, `intermediate throw event` or `boundary event`); the quoted name is left out when there is none; an element with both gets one hint, the sentences joined; `elements` is `[id]`. The marker is the one the XML writer writes (the explicit `marker`, else the one inferred from the name). The features are those `scripts/bpmn/types.js` records with `roundTrip: 'none'` or `shape: 'elementClass'` (`OMG_NODE_FIELD_SCOPE`, without `extensions`) and the event markers `references/ontology.jsonld` marks `lossy`. At any depth, a child of a collapsed subprocess included: no diagram draws such a child (the SVG draws the children of an expanded subprocess only, the DI has no shape for them), so its message drops `the SVG draws it, but ` and `the SVG draws the tilde, but ` and ends with ` (it sits inside a collapsed subprocess, so no diagram draws it).`; with `collapsedSubPlanes` it ends with ` (it sits inside a collapsed subprocess: only its sub-plane in the .bpmn draws it, without that).`; one hint per element in document order; any format, after H18; generate path only, never fails `--strict` |
| H26 | hint | a rule set names a former rule id; the setting applies to the renamed rule (`Rule set "<set>" names the former id <old>; it now applies to <new>.`; `elements` is `[]`) |
| H27 | hint | a rule set names a deprecated rule; the setting applies (`Rule set "<set>" names the deprecated rule <id>; use <ids> instead.`, without `; use …` when nothing replaces the rule; `elements` is `[]`) |
| H28 | hint | a rule set names a removed rule (`Rule set "<set>" names the rule <id>, which was removed in <version>; the setting has no effect.`; `elements` is `[]`) |
| H29 | hint | rules of the shipped sets that are newer than the `generatorVersion` the given rule set names (`Rules new since generator version <version>: <ids>.`, sorted by id; `elements` is `[]`); check the set against them and raise `generatorVersion` |
| H30 | hint | the model declares no `language` and the given rule set has several, so a language-bound rule (M05, M06, a data rule with a word list or a pattern per language) did not run (`The model declares no language, and rule set "<set>" has several (<languages>): rule <id> is not checked.`; `elements` is `[]`); set `language` in the model |
| H31 | hint | under a rule set, a rule that needs word lists did not run because nothing is there for the language: neither shipped word lists nor a language pack (`Rule set "<set>" has no language pack for "<language>": rule <id> is not checked.`), or not the list the rule names (`Rule set "<set>" has no word list "<list>" for "<language>": rule <id> is not checked.`); `elements` is `[]` |
| H32 | hint | rule K01 cannot decide a step marked as an approval (`Approval step "<id>" (K01): cannot decide — <reason>.`; at most three reasons, joined by `; `, the rest counted): `secures names "<x>", which is no step or data object of this model`, `secures names "<x>", which is no activity` (an event, a gateway or a data object node), `secures lists "<x>", which is a data object and no step; name it alone, "secures": "<x>"` (2.x), `step "<s>" has no performer` (1.x: no `role` that counts and no lane; 2.x: no performer in the assignments), `no other step is secured`, `the steps it secures are all automatic`, `no other step writes the data object "<x>"`, `no step that is not automatic leads to it; name the steps in secures`, or that the model is too large to compare every step (a limit of 2 000 000 steps and flows followed per run); `elements` is `[id]`. What can be decided about the same step is reported beside it. At most 20, then one that counts the rest |
| H33 | hint | a step marked as an approval declares with `sameRoleAllowed` that a second person of the same role approves (`Approval step "<id>" (K01): a second person of the role "<role>" approves (sameRoleAllowed)[; compensating control: <text>].`); in place of the K01 finding; `elements` is `[id, …]` with the secured steps the role performs (at most 200). At most 20, then one that counts the rest |
| H34 | hint | an activity without `control` that is not automatic (an automatic task type without a performer in `assignments`) has a word of the list `approvalWords` in its name (`Step "<id>" ("<name>") looks like an approval by its name; mark it with control { "type": "approval" } so K01 checks it; "secures" in it names the steps it approves.`; `elements` is `[id]`); whole words only, in any case. The words are those of the model's `language` (else of the only language of the rule set, else of German and English), changed by the language packs of the rule set. On the generate path only, never on a validate call, and not for a step a view hides; never a finding, so `--strict` does not fail. Switched off with K01 (`off: ["controls"]` in a rule set, `layers.controls.enabled: false` in a profile). At most 20, then one that counts the rest |
| H35 | hint | the content of an ad hoc subprocess (`isAdHoc` on a `subProcess`) is not what BPMN allows there: a start or end event directly in it (`The ad hoc subprocess "<id>" ("<name>") contains the start event "<id>" and the end event "<id>": BPMN allows no start or end event there, and a process engine may refuse the file. Remove the events and their flows: its steps need neither start nor end.`; at most three ids per kind, then `and <n> more`; for an event subprocess with a start event the advice is to remove `isAdHoc` or `isEventSubProcess`), or no activity (`… contains no activity: BPMN asks for at least one, and a process engine may refuse the file. Add its steps, or remove isAdHoc.`). One hint per subprocess; with both cases the second sentence is `It contains no activity either, and BPMN asks for at least one: add its steps, or remove isAdHoc.`; `elements` is `[id]`. At any depth, any format, after H25 and before the hints of a rule set; judged on the model before a view hides steps, and in the parent diagram of drill-down on the content the closed subprocess had. The file is written as modelled. Generate path only, never fails `--strict` |
| MG01 | migrate | `migrate` refuses the input (`input refused: <reason>`; `elements` is `[]`, or `[id]` for an id): not a valid 1.x model (a format 2.x model is refused as already translated), an id that occurs more than once in the document (processes and pools, lanes, nodes at any depth, sequence and message flows, associations and definitions share one id space: `the id "<id>" occurs <n> times; an id names one element of the document`, several as `the ids "<a>" (<n> times), "<b>" (<m> times) occur more than once; …`, `elements` the duplicate ids), a process or pool id outside `^[A-Za-z_][A-Za-z0-9_-]*$` (pool ids are message-flow endpoints, so they are not renamed), a malformed catalogue, or a translation that fails the final self-check (the format 2.x gate, the catalogue schema (which also refuses a 1.x `system` text over 200 characters), or the catalogue check and lane formation of the lane comparison, for example a lane name over 200 characters, or a lane id `L.<process>.<actor>` of the view `rollen` that meets an id of the document: `the translation's lanes under the view rollen collide: lane id "<laneId>" (actor "<actor>") collides with "<id>"; rename the lane or flow id in the 1.x model`, or an id derived for a data reference or its link (C17) that meets an id of the document: `the translation's data references collide: data id "<derived>" (step "<step>", data "<data>") collides with "<id>"; rename the step, the data node or the colliding id in the 1.x model`, or `… collides with the data id of step "<s2>", data "<d2>"; rename …` when two derived ids meet); the result then has no model. A refusal at the gate has an all-zero `summary`; a later one (MG02, the final self-check) counts the processes, lanes and activities it read |
| MG02 | migrate | a field format 2.x cannot hold (`node "<id>": field "system" ("<value>") on <type> has no place in format 2.x: a system belongs on a task.` for a `system` off a task; `node "<id>": field "<field>" of a data node has no place in format 2.x.` for any field of a data node but `id`, `type`, `name`, `isCollection`, `lane` and `role` (for example `documentation`); `sequence flow "<id>" touches the data node "<node>"; format 2.x records data access on activities only.`, likewise `message flow`; `association "<id>" links the data node "<node>" to <type> "<other>"; format 2.x records data access on activities only.` for an association between a data node and anything but an activity (an event, a gateway, another data node, an artefact; `pool` or `element` for an end that is no node); a sequence flow without id is named `"<source>-><target>"`; with `dropUnsupported` each reads `…; dropped.`; `elements` is `[id]`, or `[]` for a sequence flow without id). A data node itself is carried (MG09), and so is an association between it and an activity (its `dataAccess`); with `dropUnsupported` the dropped field or connection goes and the data node stays (MG10 when no link to an activity is left). Without `dropUnsupported` the model is refused and the report holds only these entries |
| MG03 | migrate | an activity's role differs from its lane: the role's actor is its performer (`node "<id>": role "<role>" performs it as actor "<actor>", not lane "<lane>".`; when the role's activities sit in several lanes it adds ` Actor "<actor>" has no unit: its activities sit in lanes "<a>", "<b>".`, naming the original lane ids, with ` and outside any lane` when one of them has no lane; `elements` is `[nodeId, laneId, actorId]`); one per node. A role equal to the name of a lane actor of the same process (`lane.name`, else the lane id) is that lane actor for every node of the process that carries it: no role actor is created for it, no MG03 where the node sits in that lane, MG03 with that lane actor as `actorId` where it sits in another, MG05 `[nodeId, actorId]` where it has no lane. A `role_<slug>` actor exists only for a role that names no lane actor of the process it is used in |
| MG04 | migrate | an event or gateway lands in another lane under the inheritance rule (view `rollen`) than in the 1.x model (`<type> "<id>" sat in lane "<lane>"; the inheritance rule places it in lane "<newLane>".`; `elements` is `[nodeId, originalLaneId, newLaneId]`, `newLaneId` being the original lane whose actor the new lane is). A new lane that is no lane of the 1.x process names its key instead: `… places it with actor "<actor>", which is no lane of its 1.x process.` for a role actor, `… places it in the placeholder lane "_unassigned".` for a placeholder (`elements` ends with that key); a process that gets no lanes at all (no activity has a performer) gives `… format 2.0 gives its process no lanes (no activity has a performer).` with `elements` `[nodeId, originalLaneId]`. Only top-level flow nodes of a process with lanes that sat in a lane are compared, never a subprocess child and never a boundary event: it is drawn on its host in both formats, and its 1.x `lane` only places it. The report's `summary` counts the compared nodes that keep their lane as `laneMatches` and the entries of MG03, MG04 and MG05 as `deviations` |
| MG05 | migrate | an activity without a lane in a process with lanes: without a role it gets no assignment (`node "<id>" has no lane in a process with lanes; it gets no assignment.`, `elements` is `[nodeId]`), with one its role's actor performs it (`node "<id>" has no lane in a process with lanes; its role "<role>" makes actor "<actor>" its performer.`, `elements` is `[nodeId, actorId]`); also a `role` dropped from a node that gets no assignment, an event, a gateway, a boundary event, a subprocess child or any node of a process without lanes (`role "<role>" on <type> "<id>" is dropped: migrate gives this node no assignment.`, `elements` is `[nodeId]`); never a refusal |
| MG06 | migrate | an id was renamed to fit format 2.0 (`lane id "<old>" is no actor id; the actor is "<new>".` for an id outside the actor-id pattern, `lane id "<old>" collides with another actor id; the actor is "<new>".` for a valid id that is also an actor id of the given catalogue, `lane id "<old>" collides with a system id of the catalogue; the actor is "<new>".` for a valid id that is also a system id of the given catalogue, `lane id "<old>" collides with a data id of the catalogue; the actor is "<new>".` likewise for a data id; `data node id "<old>" is no catalogue id; the data item is "<new>".` for a data node id outside the actor-id pattern, `data node id "<old>" collides with another catalogue id; the data item is "<new>".` for a valid one that an actor, system or data item of the given catalogue or a new actor or system already holds; a renamed lane or data node id is the lane slug: runs outside `[A-Za-z0-9_-]` become `_`, a leading non-letter gets `L_` (lane) or `D_` (data node) in front, then `_2`, `_3` … against taken ids; `elements` is `[old, new]`), or a single process without id was given one (`the process has no id; it is given "Process_1".`, `elements` is `[newId]`) |
| MG07 | migrate | a lane, role, system or data node was mapped by its exact name to an actor, system or data item of the given catalogue; `elements` is `[laneId or role, actorId]`, `[systemText, systemId]` or `[nodeId, dataId]` (`Lane "<id>" maps by its name "<name>" to the existing actor "<actor>".`, `Role "<role>" maps by its name to the existing actor "<actor>".`, `System "<text>" maps by its name to the existing system "<system>".`, once per text; `Data node "<id>" maps by its name "<name>" to the existing data item "<data>".` (a node without name: `Data node "<id>" maps by its id "<id>" (it has no name) to the existing data item "<data>".`), once per data node in document order, for the first data item of that exact name whose `kind` is the node's (`object`, `store`) or absent, never one of another kind; the text adds `The catalogue holds <n> actors of that name (…); the first is taken.`, or `<n> systems`, or `<n> data items of that name and a fitting kind`, when several share the name; when the collection markers differ, a data node's text adds `The catalogue item is not a collection; the node's collection marker is not carried.` or `The catalogue item is a collection; the node has no collection marker, and the item's marker applies.`, and the first node of a reused item, in document order, says there once what MG09 says of merged links). A reused data item creates no MG09 and no entry of `data`. A reused system makes the model "2.1" like a new one. The name is compared exactly (case, spaces) and, for lanes and roles, regardless of the actor's `kind`; the mapped lane or role creates no actor and no H07. A role string resolves first to the lane actor of its process with that name, then to a catalogue actor (one MG07 per role), else to a new `role_<slug>` actor. A new actor whose would-be `unit` is a `role` actor of the catalogue gets none (C02) and its H07 ends `It has no unit: its parent lane "<lane>" is the role actor "<actor>", and a unit must not be a role.` (a role actor: `its lane …`). With a given catalogue the model carries the new actors (`actors`) and the new systems and data items (`systems`, `data`, when there are any) and the caller passes the given catalogue to `runPipeline`; `result.catalog` (given plus supplement) is the merged view for the author and gives an H09 per new actor together with that model |
| MG08 | migrate | a `system` text on a task became a system of the catalogue supplement (`System "<text>" became system "<id>" of the catalogue.`; `elements` is `[id]`), once per distinct text (exact comparison, document order, any depth). The id is `sys_<slug>` (runs outside `[A-Za-z0-9_-]` become `_`, leading and trailing `_` are trimmed, an empty slug gives `sys`; `_2`, `_3` … against any id taken by the given catalogue's actors and systems or by the new actors, which come first). The task's `system` becomes the id, the supplement and `result.catalog` gain `systems`, and the model is format "2.1"; a translation without any system stays "2.0" and its supplement has no `systems` |
| MG09 | migrate | a data node (`dataObjectReference`, `dataStoreReference`, any depth) became a data item of the catalogue supplement (`Data node "<id>" became data item "<data>" of the catalogue.`, `elements` is `[dataId, nodeId]`; nodes of the same exact name, kind and collection marker become one item: `Data nodes "<a>", "<b>" became data item "<data>" of the catalogue (same name and kind).`, `elements` is `[dataId, a, b, …]`). The item is `{ id, name, kind, isCollection? }`: `kind` `object` or `store` from the node type, `isCollection` only on an object (a store drops it), no `layer`; the id is the id of the first node, else renamed (MG06). A node without name counts as named by its id, and the text adds `It has no name; its id "<id>" is the name of the item.` (merged: `Data node "<id>" has no name; its id is the name of the item.`). Each association between a data node and an activity (any depth) becomes an entry of the activity's `dataAccess` in association order: directed towards the activity `read`, away from it `write`, undirected without `access`. Identical entries are one access, and the text adds `The associations "<x>", "<y>" are one access of step "<step>".`; an undirected link beside a read or write of the same item on the same step is not carried (C16 refuses that pair) and the text adds `The association "<x>" has no direction and adds nothing to the recorded access of step "<step>"; it is not carried.`. The supplement and `result.catalog` gain `data`; with a given catalogue the model carries the new items itself (`data`). A model with `dataAccess`, or with a given catalogue and new data items, is format "2.1". A derived data id of the translation that meets an id of the 1.x model (C17) refuses the input with MG01: `the translation's data references collide: <collision>; rename the step, the data node or the colliding id in the 1.x model` |
| MG10 | migrate | a data node is linked to no activity (`Data node "<id>" ("<name>") is linked to no activity: data item "<data>" stays in the catalogue and is not drawn.`; when another data node of the same item is linked: `Data node "<id>" ("<name>") is linked to no activity; its data item "<data>" is drawn through the other data nodes of that item.`; `elements` is `[nodeId, dataId]`), one per node. Only such nodes leave the model "2.0" (without a given catalogue), with `data` in the supplement |
| N01 | notice | a format 2.0 import notice |
| N02 | notice | a reduced-view import notice: `Diagram of a view that hides or merges steps. An import lacks the hidden steps and reads merged steps as a subprocess.` Follows N01 on every import surface; the import is not refused |
| N03 | notice | an ad hoc subprocess of the imported file has a setting the model has no field for: `The ad hoc subprocess "<id>" ("<name>") sets the ordering "Sequential", the completion condition "<text>", cancelRemainingInstances="false". The model has no field for this, so the import loses it; a file generated from the model does not have it.` Only what differs from the default is named (`ordering` `Parallel`, no condition, `cancelRemainingInstances` `true`), a text is cut after 80 characters. One notice per subprocess, in document order, after N01 and N02; the import is not refused |

Where each kind of code appears (2.x runs only):

- **Strings** lead with `[<code>] `: `validation.errors` and `warnings` entries for C01–C07, C10, C12–C17, F01, F02, F04 and F06 (for example `[F04] drill-down is not available for format 2.0 models yet`), `validation.infos` entries for C09 (also `compliance.infos` and the `notes` of the tables), the message of a thrown `CatalogRejectedError` (C11, C12) and CLI lines (`✗ [C11] …`). C11 is never in `validation.errors`: it is thrown or printed by the CLI only. The CLI prints a schema error as `  · [F03] /$schemaVersion <message>` (no colon); `formatSchemaErrors` writes `[F03] /$schemaVersion: <message>` (with a colon), as in the error `orchestrate()` throws. F05 is the exception: its string keeps the form shared with 1.x runs and only the finding has the code.
- **Objects** carry `code`: the `schema_error` entries of the HTTP gate, of the MCP tools (JSON entries) and the schema gate result (`{ path, message, params, code }`; the "… and N more" entry has none), `validation.hints` (`H01`–`H06`, `H08`–`H35`), `validation.findings` and import `notices`.
- **Thrown errors**: only `CatalogRejectedError` (C11, C12) carries `messageCode`; a `400` error body (`profile_error`, `view_error`) gains `code` when the error has one. Exception: `orchestrate()` with a 2.x model throws `Logic-Core failed schema validation:\n[F03] /$schemaVersion: …`; the code leads line 2, not the message, and the error has no `messageCode`.

### `validation.findings`

Format 2.x runs of `runPipeline` add `validation.findings`, an array of `{ code, severity, message }` (`severity` is `ERROR`, `WARNING` or, for C09, `INFO`). `message` is the very string in `errors`, `warnings` or `infos`, so a consumer can join them. A 1.x run, or a model without `$schemaVersion`, has no `findings` key; `errors`, `warnings` and `infos` stay `string[]` everywhere.

Per path:

- the format, entry-point and option gates (`resolveFields`, F04): one finding per message, `code` read from the `[code] ` prefix of the string;
- a failing `decisions` option: F05, code only; the string stays `[decisions #i] <path> <message>` because 1.x runs share it;
- the rules: errors first, then warnings, each with its rule id (`S`, `M`, `P`, `WF` families) as `code`, text unchanged; rule infos are not included;
- lane formation (`formLanes`): the C10 errors, followed by the rule warnings;
- a result with a diagram: the rule errors and warnings, then one `INFO` finding per C09 line (the count rules of the responsibility scheme, `responsibilityNotes` in `scripts/bpmn/model-v2.js`), which also lead `validation.infos`. A result blocked by errors (resolve, rules, C10) carries no C09.

`validateModel` (`/api/v1/validate`, MCP `validate_bpmn`, the orchestrator's `compliance`) gives findings of every severity: once the model resolved, the C09 findings come first, then the rule findings in emission order, so its `INFO` findings list `infos` in order; it reports C09 also beside rule errors. The workflow-net layer has two codes outside the `WF<nn>` pattern, both `INFO`: `WF_OR` (an inclusive gateway the net cannot verify) and `WF_LIMIT` (the state search stopped; see `/api/v1/validate`).

Layout notes in `validation.infos` and moddle round-trip warnings in `validation.xmlWarnings` get no finding. `validation.hints` is separate and keeps its own `code`.

### Import notices

For a diagram generated from a format 2.0 model, `/api/v1/import` adds `"notices": [{ "code": "N01", "message": "…" }]`, the CLI prints `[N01] …` on stderr, and MCP `import_bpmn` adds a second text block that is JSON, `{"notices":[{"code":"N01","message":"…"}]}` (with a second entry for N02 when the diagram is reduced). A diagram without the `bg:` attributes (for example after a modeler dropped them) has neither N01 nor N02. Any file, whatever its origin, adds one N03 per ad hoc subprocess with an ordering, a completion condition or a cancel setting the model cannot hold, in the same three places. Without a notice there is no `notices` key and one block.

Not coded, on purpose (each stays a plain string or field):

- the lanes-view error on a 1.x model (`assertViewFitsModel`), and every other view or rule-profile rejection (`view_error`, `profile_error`), on every run;
- `resolveFields` called directly with a 1.x model;
- the `runPipeline` TypeErrors `catalog must be a catalogue object …` and `catalog applies to format 2.0 models only`, and the CLI line `--catalog applies to format 2.0 models only`: API misuse, also reached with 1.x models;
- layout notes in `validation.infos` and `validation.xmlWarnings`;
- the `formLanes internal error: …` message of `checkProjection`;
- `diagnostics.issues` (DI) and `netDiagnostics.issues` (NC), which are coded in their own fields.

## GET /health

Liveness probe. Pre-auth, not rate-limited.

**Response 200:** `{ "status": "ok", "uptime": 42, "version": "4.2.0" }` (`uptime` in seconds; `version` is the `version` of `scripts/package.json`, read at startup — `4.2.0` is only an example).

**Example:**
```bash
curl http://localhost:3000/health
```

---

## GET /

Serves a web frontend's `index.html` (and `/static/…`, `/examples/…`) from a `frontend/` directory
next to `scripts/`, when one is installed. Neither the repository nor the npm package ships one.
Pre-auth, not rate-limited.

**Response 404 (no frontend installed):**
```json
{ "error": "Not Found", "message": "No web frontend is installed on this server. The HTTP API is under /api/v1/; GET /health reports status." }
```
