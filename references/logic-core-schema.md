# Logic-Core JSON Schema Reference v2.0

Load this before extracting or editing any Logic-Core: it is the field-by-field contract the
schema gate (`references/input-schema.json`) enforces.

## Contents

- [Overview](#overview)
- [Schema Modes](#schema-modes)
- [Format 2.0 (catalogue and lane views)](#format-20-catalogue-and-lane-views)
- [Translating 1.x models](#translating-1x-models)
- [Top-Level Fields](#top-level-fields)
- [NodeObject](#nodeobject)
- [EdgeObject](#edgeobject)
- [LaneObject](#laneobject)
- [MessageFlowObject (cross-pool communication)](#messageflowobject-cross-pool-communication)
- [Minimal Example (no lanes)](#minimal-example-no-lanes)
- [Example with Lanes](#example-with-lanes)
- [Example with Parallel Gateway (split + join)](#example-with-parallel-gateway-split--join)
- [Example: Multi-Pool with Message Flows](#example-multi-pool-with-message-flows)
- [Example: Boundary Timer Event](#example-boundary-timer-event)
- [Views (outside the model)](#views-outside-the-model)
- [Common Anti-Patterns (Reviewer checklist)](#common-anti-patterns-reviewer-checklist)
- [CollapsedPoolObject (Black-Box Participant)](#collapsedpoolobject-black-box-participant)
- [AssociationObject](#associationobject)
- [Process Documentation](#process-documentation)
- [Method & Style Rules (Bruce Silver)](#method--style-rules-bruce-silver)
- [Example: Method & Style Collaboration (1 expanded + 2 collapsed)](#example-method--style-collaboration-1-expanded--2-collapsed)

## Overview

The Logic-Core is the intermediate representation between LLM output and BPMN 2.0 XML.
It contains **only topology** – no coordinates, no layout, no visual information.
Layout is computed exclusively by ElkJS in the pipeline.

---

## Schema Modes

The Logic-Core supports two modes:

### Single-Process Mode (simple)
```json
{
  "id": "Process_1",
  "name": "Process name",
  "nodes": [ ...NodeObject ],
  "edges": [ ...EdgeObject ],
  "lanes": [ ...LaneObject ]
}
```

### Multi-Pool / Collaboration Mode (enterprise)
```json
{
  "pools": [
    {
      "id": "Process_Customer",
      "name": "Customer",
      "nodes": [ ...NodeObject ],
      "edges": [ ...EdgeObject ],
      "lanes": [ ...LaneObject ]
    },
    {
      "id": "Process_Supplier",
      "name": "Supplier",
      "nodes": [ ...NodeObject ],
      "edges": [ ...EdgeObject ],
      "lanes": [ ...LaneObject ]
    }
  ],
  "messageFlows": [ ...MessageFlowObject ]
}
```

---

## Top-Level Fields

| Field          | Required | Description                                       |
|----------------|----------|---------------------------------------------------|
| `id`           | Yes*     | BPMN process ID (* single-process mode)           |
| `name`         | No       | Human-readable process name (pool header label; also the `name` of the `bpmn:process`) |
| `nodes`        | Yes*     | Array of flow nodes (* single-process mode)        |
| `edges`        | Yes*     | Array of sequence flows (* single-process mode)    |
| `lanes`        | No       | Array of lanes/roles                               |
| `pools`        | No       | Array of process objects (multi-pool mode)          |
| `messageFlows` | No       | Array of cross-pool message flows                  |
| `language`     | No       | Language of the labels, a language tag (`"de"`, `"en-GB"`) |

**`name` in the XML.** A process's name — the top-level `name` of a single process, the `name` of each
entry in `pools`, and the same fields of a format 2.x model — is written as the `name` of its
`bpmn:process` and, where the process has a participant (a collaboration, or a single process with
lanes), as the participant's `name` too, so both say the same. bpmn-js titles the breadcrumb of a
drilled-down subprocess with the process name, and a single process without lanes has no participant
to carry it. A process without a `name`, or with an empty one, gets no `name` attribute (its
participant `name=""`). Both importers read the name back: the participant's name first (an editor
renames a pool on its participant and leaves the process name as it was), else the process's own
name, else the process id.

**`language` (1.x, since 1.3).** The natural language of the model's labels, as a language tag with
a lowercase primary subtag: it matches `^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$` (`"de"`, `"en"`,
`"en-GB"`). The generated XML carries it as `bg:language="<tag>"` on `bpmn:definitions` (with
`xmlns:bg`), and both importers read it back as the top-level `language` of the result; it is no
origin marker, so it raises no import notice. Drill-down child diagrams carry the language of their
parent. A model without the field, or with a value that is no such tag, gives the XML it gave
before the field existed: nothing is written. The primary subtag `de` or `en` also selects the
hyphenation of labels in the SVG and PNG: a word that cannot fit its box gets break points
(in task, event, gateway, data, group, flow label and text annotation texts; lane, pool and expanded
subprocess titles get none) from a
small German or English rule set and shows a hyphen where it breaks; the names in the `.bpmn` stay
as written. Any other language, or none, breaks words only at blanks, hyphens and soft hyphens
(U+00AD). Node keys that start with `_` (`_marker` among them)
are reserved for the pipeline; on input they are ignored or removed. The language-aware marker is
resolved by `runPipeline` on its own copy of the model: `generateBpmnXml` and `generateSvg` called
directly on a model with `language` write the legacy markers.

---

## NodeObject

```json
{
  "id": "task_antrag_pruefen",
  "type": "userTask",
  "name": "Antrag prüfen",
  "lane": "lane_sachbearbeiter",
  "has_join": false,
  "marker": null,
  "loopType": null,
  "multiInstance": null,
  "attachedTo": null,
  "cancelActivity": true,
  "isInterrupting": true
}
```

| Field             | Required | Description                                              |
|-------------------|----------|----------------------------------------------------------|
| `id`              | Yes      | Unique, snake_case, descriptive                          |
| `type`            | Yes      | See node type table below                                |
| `name`            | Yes      | Human label (Objekt+Verb for tasks, question for XOR GWs)|
| `lane`            | No       | Reference to LaneObject.id                               |
| `has_join`        | No       | `true` if gateway merges (joins) split paths; the flow counts decide the direction, the hint only for one flow in and one out |
| `marker`          | No       | Event marker: message, timer, error, signal, etc.; `none` for a plain event. `multiple` and `parallelMultiple` are drawn but not written to the `.bpmn` (hint H25, see below) |
| `loopType`        | No       | `"standard"` for loop marker on task                     |
| `multiInstance`   | No       | `"parallel"` or `"sequential"` for MI markers            |
| `attachedTo`      | No       | Node ID this boundary event is attached to               |
| `cancelActivity`  | No       | `false` for non-interrupting boundary events             |
| `isInterrupting`  | No       | `false` for non-interrupting start events in subprocesses|
| `isCollection`    | No       | `true` for collection data objects                       |
| `isEventSubProcess` | No    | `true` for event sub-processes (dashed border)           |
| `isAdHoc`         | No       | `true` for ad-hoc sub-processes (~ marker). Only on a `subProcess`: the `.bpmn` has a `bpmn:adHocSubProcess`, and an import reads it back. The rules ask for no start and end event and no flows between the steps; hint H35 names a start or end event in it, or a missing activity. On any other node it is drawn only (hint H25) |
| `isCompensation`  | No       | `true` for compensation tasks (◁◁ marker)                |
| `color`           | No       | BPMN-in-Color: `{ "fill": "#ffe0b2", "stroke": "#e65100" }`. Hex colours only, `#rgb` or `#rrggbb`; named and `rgb()` values are refused by the schema gate — convert them to hex |
| `role`            | No       | Who performs an Activity (task, subProcess, transaction, callActivity), e.g. `"Case worker"`. Written as a `bpmn:humanPerformer` (userTask, manualTask) or `bpmn:performer` pointing at one shared `bpmn:resource` per role name. One role per activity; names compare exactly (`"SAP"` ≠ `"sap"`). Rule K01 takes it before the lane |
| `system`          | No       | Which IT system a task involves (any task type), e.g. `"SAP"`. Written into `extensionElements` under the generator's own namespace (`bg:system`) |
| `control`         | No       | Marks an Activity as an approval (since 1.4), see [Marking an approval](#marking-an-approval) |

`role` and `system` are data, not drawing: they change nothing in the SVG or the layout. To show
roles or systems as lanes or pools today, model them that way — see
[`docs/roles-and-systems.md`](../docs/roles-and-systems.md). A `role` on a non-Activity, or a
`system` on anything but a task, is dropped from the XML and reported by rule S15.

### Marking an approval

`control` says that a step approves the work of others (format 1.4, and 2.2 on the 2 line). It changes
nothing in the drawing.

```json
{ "id": "freigeben", "type": "userTask", "name": "Bestellung freigeben", "lane": "leitung",
  "control": { "type": "approval", "secures": ["erfassen"], "risk": "Fehlbestellung" } }
```

| Field                 | Required | Meaning |
|-----------------------|----------|---------|
| `type`                | Yes      | `"approval"`, the only type so far |
| `secures`             | No       | What is approved: a list of step ids (activities only, at most 5000). In format 2.2 also the id of one data item, which stands for every step that writes it |
| `risk`                | No       | The risk the approval covers, free text or an id of your own risk map, at most 500 characters |
| `sameRoleAllowed`     | No       | `true`: a second person of the role that did the work approves |
| `compensatingControl` | No       | What replaces the missing separation, at most 500 characters; only together with `sameRoleAllowed: true` |

Approval steps with a `risk` are listed in the control overview of the process document (`--doc`).
Rule K01 judges every marked step, see [Rule K01](fachliches-regelwerk.md#rule-k01-segregation-of-duties-between-performing-and-approving).
A step called an approval without the marking ("Rechnung freigeben", "Approve order") gets hint H34 on generate, unless it is automatic.
A `control` on an event, a gateway or an artifact is dropped from the XML and reported by rule S15.

### Node Type Values

| Type                     | BPMN element / visual                      | When to use                                  |
|--------------------------|--------------------------------------------|----------------------------------------------|
| `startEvent`             | Start event — thin circle                  | Process trigger, one per process             |
| `endEvent`               | End event — thick circle                   | Process termination, at least one            |
| `intermediateCatchEvent` | Catch event — double circle                | Waiting for message/timer mid-process        |
| `intermediateThrowEvent` | Throw event — double circle, filled marker | Sending signal/message mid-process           |
| `boundaryEvent`          | Boundary event — on the activity's border  | Timer/error/… on an activity, requires `attachedTo` |
| `task`                   | Task — rounded rectangle                   | Generic activity, type unspecified           |
| `userTask`               | User task — person icon                    | Human action with IT support (form, approval) |
| `serviceTask`            | Service task — gear icon                   | Automated system call, API, integration      |
| `scriptTask`             | Script task — script icon                  | Script executed by the engine                |
| `sendTask`               | Send task — filled envelope                | Send message to external participant         |
| `receiveTask`            | Receive task — outlined envelope           | Wait for incoming message                    |
| `manualTask`             | Manual task — hand icon                    | Physical/offline activity, no IT             |
| `businessRuleTask`       | Business rule task — table icon            | DMN decision, rule engine call (`decisionRef`, see `references/dmn.md`) |
| `subProcess`             | Sub-process — `[+]` when collapsed         | Grouping of >3 sub-steps (`isExpanded: true` to draw the inside; the children of a collapsed one are in the XML without diagram interchange, so bpmn.io and the Camunda Modeler show an empty drill-down level; `layout.collapsedSubPlanes` / `--sub-planes` fills it) |
| `transaction`            | Transaction — double border                | Sub-process that completes or is cancelled as a unit |
| `callActivity`           | Call activity — thick border               | Reusable called process (`calledElement`)    |
| `exclusiveGateway`       | XOR gateway — diamond with ✕               | Exactly one path chosen, name as question    |
| `parallelGateway`        | AND gateway — diamond with +               | All paths execute simultaneously             |
| `inclusiveGateway`       | OR gateway — diamond with ○                | One or more paths chosen                     |
| `eventBasedGateway`      | Event gateway — diamond with pentagon      | Path chosen by first event received          |
| `complexGateway`         | Complex gateway — diamond with ✱           | Custom merging/splitting logic               |
| `dataObjectReference`    | Data object — page with folded corner      | Document/data passed within one case         |
| `dataStoreReference`     | Data store — cylinder                      | Database/persistent storage                  |
| `textAnnotation`         | Text annotation — open bracket with text   | Explanatory note attached via association    |
| `group`                  | Group — dashed rounded rectangle           | Visual grouping (no execution semantics)     |

### Activity markers

Drawn at the bottom centre of a task or subprocess:

| Marker        | Field                         | Visual                  |
|---------------|-------------------------------|-------------------------|
| Standard loop | `loopType: "standard"`        | circular arrow          |
| MI parallel   | `multiInstance: "parallel"`   | three vertical bars     |
| MI sequential | `multiInstance: "sequential"` | three horizontal bars   |
| Ad-hoc        | `isAdHoc: true`               | tilde                   |
| Compensation  | `isCompensation: true`        | double rewind           |

`isAdHoc` changes the element, not an attribute: a `subProcess` with it is a `bpmn:adHocSubProcess` in the
`.bpmn`. BPMN knows no other ad hoc element, so on any other activity the tilde is drawn in the SVG only,
and a generate run reports it as hint H25. The model has no field for `ordering`, `completionCondition` and
`cancelRemainingInstances`: generated files have none of them, and an import reports a value that differs
from the default as notice N03.

### Event Marker Values

Set `marker` on event nodes to specify the trigger type:

| Marker           | Icon            | Use for                              |
|------------------|-----------------|--------------------------------------|
| `message`        | Envelope ✉      | Incoming/outgoing message            |
| `timer`          | Clock ⏰         | Time-based trigger, deadline, cycle  |
| `error`          | Lightning ⚡     | Error throw/catch                    |
| `signal`         | Triangle △       | Broadcast signal                     |
| `escalation`     | Arrow chevron ↑  | Escalation to higher authority       |
| `compensation`   | Rewind ◁◁       | Compensation trigger                 |
| `conditional`    | Ruled page ☰    | Condition becomes true               |
| `link`           | Arrow →          | Off-page connector                   |
| `cancel`         | X mark ✕         | Transaction cancellation             |
| `terminate`      | Filled circle ●  | Terminate all process paths          |
| `multiple`       | Pentagon ⬠       | Multiple triggers (any one fires)    |
| `parallelMultiple` | Plus +         | Multiple triggers (all must fire)    |
| `none`           | (no icon)        | A plain event on purpose             |

`multiple` and `parallelMultiple` are drawn, but the XML does not carry them: BPMN expresses them as
two or more event definitions on one event, which the writer does not emit yet (#87), so the `.bpmn`
has a plain event without an event definition, BPMN editors show no marker and a re-import has no
`marker`; every generate run reports it per event as hint H25 (never an error, `--strict` passes).

If `marker` is not set, the pipeline infers it from the event name (e.g. "Frist abgelaufen" → timer).
`marker: "none"` stops that: the event is drawn and written as a plain event, without an event
definition, whatever its name says (with or without a declared `language`). It is valid on an end and
intermediate throw event and on a start event outside an event subprocess; on a boundary or
intermediate catch event and on the start event of an event subprocess, which need a trigger, rule
S15 reports it. In the XML the event carries `bg:marker="none"` (namespace
`http://bpmn-generator/schema/1.0`, declared on `bpmn:definitions`), and both importers read it back
as `marker: "none"`; an event definition on the same event wins over the attribute. A model without
`"none"` writes no such attribute.

Which markers the generator draws per event type:

| Event type          | Markers |
|---------------------|---------|
| Start               | none, message, timer, signal, conditional, error, escalation, compensation |
| End                 | none, message, signal, error, escalation, compensation, cancel, terminate, multiple |
| Intermediate catch  | message, timer, signal, conditional, link, error, escalation, compensation, cancel |
| Intermediate throw  | none, message, signal, link, escalation, compensation |
| Boundary            | timer, error, message, signal, escalation, compensation, cancel, conditional |

`none` in this table is a plain event: no `marker` and no marker inferred from the name, or
`marker: "none"` (on a start event only outside an event subprocess). `multiple` on an end event is
drawn only and written as a plain end event (hint H25).

### Referencing a definition: `messageRef`, `signalRef`, `errorRef`, `escalationRef`

Message, signal, error and escalation events can point at a specific top-level definition (the
`definitions` array on the document) by id. The field is named after the OMG attribute and must match
the marker: `messageRef` on a `message` event, `signalRef` on `signal`, `errorRef` on `error`,
`escalationRef` on `escalation`. `messageRef` is also valid on `sendTask` and `receiveTask`.

```json
{ "id": "w", "type": "intermediateCatchEvent", "marker": "message", "name": "Payment confirmed", "messageRef": "Msg_Pay" }
```

Without the field: exactly one definition of the type is referenced implicitly; with several, no
reference is written and rule S17 warns. A reference to an unknown id, to a definition of another
type, or on a node whose marker does not match is rule S16 (ERROR). An event without the field and
with exactly one definition of its type is written with that reference, so it re-imports with the
field set explicitly.

---

## EdgeObject

```json
{
  "id": "flow_pruefen_entscheiden",
  "source": "task_antrag_pruefen",
  "target": "gw_antrag_gueltig",
  "label": "",
  "condition": "",
  "isHappyPath": true,
  "isDefault": false,
  "isConditional": false
}
```

| Field           | Required | Description                                                  |
|-----------------|----------|--------------------------------------------------------------|
| `id`            | Yes      | Unique, `flow_<source>_<target>` convention                  |
| `source`        | Yes      | NodeObject.id                                                |
| `target`        | Yes      | NodeObject.id                                                |
| `label`         | No       | Gateway outgoing labels: "Ja", "Nein", "genehmigt", etc.     |
| `condition`     | No       | Formal condition expression (for BPMN execution)             |
| `isHappyPath`   | No       | `true` → ElkJS prioritizes this edge as main flow axis       |
| `isDefault`     | No       | `true` → Default flow (diagonal slash marker at source)      |
| `isConditional` | No       | `true` → Conditional flow (diamond marker at source)         |

How each connection is drawn:

| Connection       | Line              | Source marker  | Target marker               |
|------------------|-------------------|----------------|-----------------------------|
| Sequence flow    | solid             | —              | filled triangle             |
| Default flow     | solid             | diagonal slash | filled triangle             |
| Conditional flow | solid             | open diamond   | filled triangle             |
| Message flow     | dashed            | open circle    | open triangle               |
| Association      | dotted            | —              | open chevron (if `directed`) |

---

## LaneObject

```json
{
  "id": "lane_sachbearbeiter",
  "name": "Sachbearbeiter"
}
```

| Field  | Required | Description                            |
|--------|----------|----------------------------------------|
| `id`   | Yes      | Unique lane ID                         |
| `name` | Yes      | Name of a role or organisational unit (functional, never a person) |

---

## MessageFlowObject (cross-pool communication)

```json
{
  "id": "mf_order_to_supplier",
  "source": "task_send_order",
  "target": "start_receive_order",
  "name": "Purchase Order"
}
```

| Field    | Required | Description                                    |
|----------|----------|------------------------------------------------|
| `id`     | Yes      | Unique message flow ID                         |
| `source` | Yes      | Node ID or Pool ID (source participant)        |
| `target` | Yes      | Node ID or Pool ID (target participant)        |
| `name`   | No       | Message label                                  |

---

## Minimal Example (no lanes)

```json
{
  "id": "Process_Antragspruefung",
  "name": "Antragsprüfung",
  "nodes": [
    { "id": "start",           "type": "startEvent",       "name": "Antrag eingegangen" },
    { "id": "task_pruefen",    "type": "userTask",         "name": "Antrag prüfen" },
    { "id": "gw_gueltig",      "type": "exclusiveGateway", "name": "Antrag gültig?" },
    { "id": "task_genehmigen", "type": "userTask",         "name": "Antrag genehmigen" },
    { "id": "task_ablehnen",   "type": "userTask",         "name": "Antrag ablehnen" },
    { "id": "end_ok",          "type": "endEvent",         "name": "Antrag genehmigt" },
    { "id": "end_abgelehnt",   "type": "endEvent",         "name": "Antrag abgelehnt" }
  ],
  "edges": [
    { "id": "f1", "source": "start",           "target": "task_pruefen",    "isHappyPath": true },
    { "id": "f2", "source": "task_pruefen",    "target": "gw_gueltig",      "isHappyPath": true },
    { "id": "f3", "source": "gw_gueltig",      "target": "task_genehmigen", "label": "Ja",  "isHappyPath": true },
    { "id": "f4", "source": "gw_gueltig",      "target": "task_ablehnen",   "label": "Nein" },
    { "id": "f5", "source": "task_genehmigen", "target": "end_ok" },
    { "id": "f6", "source": "task_ablehnen",   "target": "end_abgelehnt" }
  ],
  "lanes": []
}
```

---

## Example with Lanes

```json
{
  "id": "Process_Rechnungsverarbeitung",
  "name": "Rechnungsverarbeitung",
  "lanes": [
    { "id": "lane_posteingang", "name": "Posteingang" },
    { "id": "lane_buchhaltung", "name": "Buchhaltung" },
    { "id": "lane_freigabe",    "name": "Freigabe" }
  ],
  "nodes": [
    { "id": "start",          "type": "startEvent",       "name": "Rechnung eingegangen", "lane": "lane_posteingang" },
    { "id": "task_erfassen",  "type": "userTask",         "name": "Rechnung erfassen",    "lane": "lane_buchhaltung" },
    { "id": "task_pruefen",   "type": "userTask",         "name": "Rechnung prüfen",      "lane": "lane_buchhaltung" },
    { "id": "gw_korrekt",     "type": "exclusiveGateway", "name": "Rechnung korrekt?",    "lane": "lane_buchhaltung" },
    { "id": "task_freigeben", "type": "userTask",         "name": "Rechnung freigeben",   "lane": "lane_freigabe" },
    { "id": "task_zurueck",   "type": "userTask",         "name": "Rückfrage stellen",    "lane": "lane_buchhaltung" },
    { "id": "task_bezahlen",  "type": "serviceTask",      "name": "Zahlung anweisen",     "lane": "lane_buchhaltung" },
    { "id": "end",            "type": "endEvent",         "name": "Rechnung bezahlt",     "lane": "lane_buchhaltung" }
  ],
  "edges": [
    { "id": "f1", "source": "start",          "target": "task_erfassen",  "isHappyPath": true },
    { "id": "f2", "source": "task_erfassen",  "target": "task_pruefen",   "isHappyPath": true },
    { "id": "f3", "source": "task_pruefen",   "target": "gw_korrekt",     "isHappyPath": true },
    { "id": "f4", "source": "gw_korrekt",     "target": "task_freigeben", "label": "Ja", "isHappyPath": true },
    { "id": "f5", "source": "gw_korrekt",     "target": "task_zurueck",   "label": "Nein" },
    { "id": "f6", "source": "task_freigeben", "target": "task_bezahlen",  "isHappyPath": true },
    { "id": "f7", "source": "task_bezahlen",  "target": "end",            "isHappyPath": true },
    { "id": "f8", "source": "task_zurueck",   "target": "task_erfassen" }
  ]
}
```

---

## Example with Parallel Gateway (split + join)

```json
{
  "id": "Process_Parallel",
  "name": "Parallelverarbeitung",
  "nodes": [
    { "id": "start",      "type": "startEvent",      "name": "Auftrag erhalten" },
    { "id": "gw_split",   "type": "parallelGateway",  "name": "" },
    { "id": "task_a",     "type": "userTask",         "name": "Dokument prüfen" },
    { "id": "task_b",     "type": "serviceTask",      "name": "Bonität prüfen" },
    { "id": "gw_join",    "type": "parallelGateway",  "name": "", "has_join": true },
    { "id": "task_final", "type": "userTask",         "name": "Ergebnis bewerten" },
    { "id": "end",        "type": "endEvent",         "name": "Auftrag abgeschlossen" }
  ],
  "edges": [
    { "id": "f1", "source": "start",      "target": "gw_split",   "isHappyPath": true },
    { "id": "f2", "source": "gw_split",   "target": "task_a",     "isHappyPath": true },
    { "id": "f3", "source": "gw_split",   "target": "task_b" },
    { "id": "f4", "source": "task_a",     "target": "gw_join",    "isHappyPath": true },
    { "id": "f5", "source": "task_b",     "target": "gw_join" },
    { "id": "f6", "source": "gw_join",    "target": "task_final", "isHappyPath": true },
    { "id": "f7", "source": "task_final", "target": "end" }
  ],
  "lanes": []
}
```

---

## Example: Multi-Pool with Message Flows

```json
{
  "pools": [
    {
      "id": "Process_Customer",
      "name": "Kunde",
      "nodes": [
        { "id": "c_start",      "type": "startEvent",  "name": "Bedarf erkannt" },
        { "id": "c_send_order", "type": "sendTask",    "name": "Bestellung senden" },
        { "id": "c_wait",       "type": "intermediateCatchEvent", "name": "Lieferung abwarten", "marker": "message" },
        { "id": "c_end",        "type": "endEvent",    "name": "Ware erhalten" }
      ],
      "edges": [
        { "id": "cf1", "source": "c_start",      "target": "c_send_order", "isHappyPath": true },
        { "id": "cf2", "source": "c_send_order",  "target": "c_wait",      "isHappyPath": true },
        { "id": "cf3", "source": "c_wait",        "target": "c_end" }
      ],
      "lanes": []
    },
    {
      "id": "Process_Supplier",
      "name": "Lieferant",
      "nodes": [
        { "id": "s_start",   "type": "startEvent",   "name": "Bestellung eingegangen", "marker": "message" },
        { "id": "s_process", "type": "serviceTask",   "name": "Bestellung verarbeiten" },
        { "id": "s_ship",    "type": "sendTask",      "name": "Lieferung versenden" },
        { "id": "s_end",     "type": "endEvent",      "name": "Bestellung abgeschlossen" }
      ],
      "edges": [
        { "id": "sf1", "source": "s_start",   "target": "s_process", "isHappyPath": true },
        { "id": "sf2", "source": "s_process", "target": "s_ship",    "isHappyPath": true },
        { "id": "sf3", "source": "s_ship",    "target": "s_end" }
      ],
      "lanes": []
    }
  ],
  "messageFlows": [
    { "id": "mf1", "source": "c_send_order", "target": "s_start",  "name": "Bestellung" },
    { "id": "mf2", "source": "s_ship",       "target": "c_wait",   "name": "Lieferbestätigung" }
  ]
}
```

---

## Example: Boundary Timer Event

```json
{
  "id": "Process_WithBoundary",
  "name": "Fristüberwachung",
  "nodes": [
    { "id": "start",         "type": "startEvent",      "name": "Antrag eingegangen" },
    { "id": "task_bearbeit", "type": "userTask",         "name": "Antrag bearbeiten" },
    { "id": "timer_frist",   "type": "boundaryEvent",   "name": "Frist 5 Tage", "marker": "timer", "attachedTo": "task_bearbeit", "cancelActivity": false },
    { "id": "task_eskalat",  "type": "userTask",         "name": "Eskalation auslösen" },
    { "id": "end_ok",        "type": "endEvent",         "name": "Antrag bearbeitet" },
    { "id": "end_eskaliert", "type": "endEvent",         "name": "Eskaliert" }
  ],
  "edges": [
    { "id": "f1", "source": "start",         "target": "task_bearbeit", "isHappyPath": true },
    { "id": "f2", "source": "task_bearbeit", "target": "end_ok",        "isHappyPath": true },
    { "id": "f3", "source": "timer_frist",   "target": "task_eskalat" },
    { "id": "f4", "source": "task_eskalat",  "target": "end_eskaliert" }
  ],
  "lanes": []
}
```

---

## Format 2.0 (catalogue and lane views)

Format 2.0 is a second input format next to 1.x. A model says `"$schemaVersion": "2.0"`, or `"2.1"`
when it uses systems or data, or `"2.2"` when it marks approvals, and is validated by [`input-schema-v2.json`](input-schema-v2.json). A model
without the field, or with `1.x`, is a 1.x model and is unchanged. Exactly the strings `"2.0"`, `"2.1"`
and `"2.2"` are format 2.x: any other value of the 2 line (`"2"`, `"2.3"`, `"2.7"`) is refused with one
error (F02) that names the value and says that only `"2.0"`, `"2.1"` and `"2.2"` are supported. Version 2.1
adds the catalogue lists `systems` and `data`, the field `system` on a task and the field `dataAccess`
on an activity, and nothing else; a `"2.0"` model that uses any of them gets one error F06 per use
(`"system" needs format 2.1; set "$schemaVersion" to "2.1"`), and a `"2.1"` model without systems or
data is the same model as its `"2.0"` twin. Version 2.2 adds the field `control` on an activity (see
"Marking an approval"); a `"2.0"` or `"2.1"` model that uses it gets one F06 per use. The generated XML
carries `bg:modelVersion` with the declared version. In messages, "format 2.0" means the 2 line.

**What 2.0 is:**

- The model has no `lanes`, `lane`, `role` or `children`. Lanes are formed from the
  model's assignments by a view (see the rule below), so the same model gives role lanes or unit
  lanes without an edit.
- An activity, event or gateway may carry `assignments`: `[ { "type": "D", "actor": "sb_einkauf" } ]`.
  `type` is a key of the responsibility scheme, `actor` an id of the catalogue. At most one
  performer per node. A gateway carries only the performer type (else error C05); an event takes
  every type of the scheme, so a step that informs or consults someone when it happens can say so.
- Actors come from a catalogue: `{ "actors": [ { "id", "name", "kind"?, "unit"?, "partOf"? } ] }`,
  with `kind` `role` or `unit` (omitted: not recorded), `unit` naming the unit a role works in and
  `partOf` naming the parent unit of a unit (the organigram). The schema is
  [`catalog-schema.json`](catalog-schema.json).
- Systems (2.1) come from the same catalogue: `{ "systems": [ { "id", "name" } ] }`, beside `actors`
  (a catalogue of systems only writes `"actors": []`). A task names the system it uses by id:
  `"system": "sys_ordersystem"`, one per task, on a `task`, `userTask`, `manualTask`, `serviceTask`,
  `scriptTask`, `businessRuleTask`, `sendTask` or `receiveTask`. Actors and systems share one id space
  (a clash is C03, an assignment naming a system is C01 with the text `is a system, not an actor`, a
  `unit` or `partOf` naming one `is a system, not a unit`); a `system` naming an unknown id, an actor
  or no catalogue at all is C14, a `system` on any other node is C15. A model's own `systems` beside a
  catalogue replace entries of the same id and add new ones, like `actors` (H09 per replacement).
- Data (2.1) come from the same catalogue: `{ "data": [ { "id", "name", "kind"?, "layer"?,
  "isCollection"? } ] }`. `kind` is `object` or `store` (omitted: not recorded, drawn as a data object,
  hint H21); `layer` is `business` or `technical` and is kept in the catalogue only; `isCollection` marks
  a collection and is not allowed on a store. An activity (any task, `subProcess`, `transaction`,
  `callActivity`) lists the data it uses in `dataAccess`: `[ { "data": "d_order", "access": "read" } ]`,
  `access` being `read`, `write` or missing (not recorded). Actors, systems and data share one id space
  (a clash is C03, an assignment naming a data item is C01 with the text `is a data item, not an actor`,
  a `unit` or `partOf` naming one `is a data item, not a unit`, a `system` naming one is C14). A
  `dataAccess` entry naming an unknown id, an actor, a system, or any id without a catalogue is C16; the
  same entry twice, or an item both with an access and with access not recorded on one step, is C16 as
  well; `dataAccess` on a node that is no activity is C15. A model's own `data` beside a catalogue
  replaces entries of the same id and adds new ones, like `actors` (H09 per replacement). Each step
  draws one reference per distinct item (see "Output of a 2.0 model (XML)"); the id the generator
  derives for it, for its connections, its placeholder property, the shared data object and the data
  store must not collide with an id of the model (C17).
- Every process needs an `id` matching `^[A-Za-z_][A-Za-z0-9_-]*$`; it is part of the lane ids.

**The organigram.** `partOf` names the parent unit and is allowed on units (`kind: "unit"`) and on
actors without `kind`, not on roles (a role's unit is `unit`). It must lead to a unit. Units that
nest in a cycle, including a unit that is part of itself, are error C07, once per cycle. Who counts
as a unit: an actor with `kind: "unit"`, and an actor without `kind` that another actor names as its
`unit` or `partOf` or that has a valid `partOf` of its own; the latter nests under its parent like a
unit. The organigram only matters to a view whose `lanes` is the object form (see "Lanes by
view").

**What 2.0 is not (yet):** no systems as pools, no positions or persons, no editable matrices (the tables below are read-only and are never read back). Data
(2.1) has these limits: none on events and gateways, no data states, and no way to hide the data in a
view (planned); the data references of a step inside a collapsed subprocess are written to the XML but
not drawn; the data rows are placed below their step and do not avoid the routes of sequence or message
flows.

**The catalogue (three ways to pass it).**

1. CLI `--catalog <path>` (or `--catalog=<path>`), relative to the working directory. It wins over
   the model's own field.
2. The model's field `"catalog": "<path>"`, relative to the model file. Not on standard input,
   which has no file: there only `--catalog` works.
3. Library: `runPipeline(model, { catalog })` with a catalogue object. A string is a `TypeError`;
   read a file with `loadCatalog` (`scripts/shared/catalog.js`) first.

A model may carry `actors` (and `systems`, `data`, `scheme`) itself, without a catalogue. Beside a catalogue (the file's
`catalog` field, `--catalog`, or the `catalog` option) its `actors`, `systems` and `data` **replace** the entry of the same
id as a whole, in place, and an entry with a new id is appended after the catalogue's entries of its
list in the model's order; hint H09 names each replaced entry (`elements` is `[id]`): one id then means different
things in two processes. Rules C01–C07, C14 and C16 judge the effective catalogue, so replacing a unit by a role
(or the reverse) that other actors reference is C02. A `scheme` beside a catalogue is error C13; the
process file cannot change the scheme. The fingerprint `bg:catalog` is over the effective catalogue.
`--catalog` with a 1.x model is an error.

**The responsibility scheme.** `scheme` is the name of a shipped scheme or an embedded object; when
it is absent the scheme is `demi`. `demi` ([`schemes/demi-scheme.json`](schemes/demi-scheme.json))
has four types: `D` Durchführung (the performer, `performs: true`; exactly one type of a scheme
performs), `E` Ergebnisverantwortung, `M` Mitarbeit, `I` Information. The labels have no fixed
external source; the design chose them deliberately, so treat them as this project's wording and
not as a quotation of a standard.

Two schemes ship: `demi` and `raci` ([`schemes/raci-scheme.json`](schemes/raci-scheme.json)). `raci`
has the types `R` Responsible (the performer, `performs: true`), `A` Accountable, `C` Consulted and
`I` Informed; `A` and `C` need an `R` on the same node, and `A` occurs at most once.

**Count rules.** A type of a scheme (shipped or embedded) may carry two optional fields: `max` (an
integer 1–1000, at most this many assignments of the type on one node) and `requires` (one or more
distinct keys: a node with an assignment of the type has at least one assignment of one of these
types). C06 refuses a `requires` that names a key the scheme does not have or the type itself, and
`max` above 1 on the performs type (at most one performer, C04). A node that breaks a rule is not an
error: it gives the information C09,
`[C09] step "<name>" (<id>): type "<k>" occurs <n> times; scheme "<scheme>" allows at most <max>` or
`[C09] step "<name>" (<id>): type "<k>" needs "<r>" on the same step (scheme "<scheme>")` (several keys:
`needs one of "<r1>", "<r2>"`; a step without a name or with a blank one reads `step "<id>"`). C09 checks activities only, per node in model order, per type in scheme order, `max` before `requires`. A generate result with a diagram lists the lines first in `validation.infos` and
as `INFO` findings after the others; `validateModel` (and so `validate_bpmn`, `/api/v1/validate` and
the orchestrator's `compliance`) lists them first in `infos` and `findings`, also beside rule errors;
a result blocked by errors has none; the tables list them under `Checks`. C09 never fails `--strict`.
An automatic step (a `serviceTask`, `scriptTask`, `businessRuleTask`, `sendTask` or `receiveTask`
without a performer, the steps of H03) never carries the performer, so a `requires` that only the
performs type meets (`A` and `C` of `raci`) is not reported there; `max` and every other `requires`
still are.

**Lanes by view.** The view's `lanes` (`role`, `unit`, `system`, `none`, or the object form
`{ "by": "role" | "unit", "level"?: 1–16, "nested"?: boolean, "automatic"?: "neighbour" | "lane",
"automaticName"?: string }`, where `level` and `nested` belong to `unit`; or
`{ "by": "system", "mergeLane": "successor" | "predecessors" }`; `{ "by": "system" }` without `mergeLane` is refused, use the
string) forms the lanes. Shipped:
`views/rollen-view.json` (`role`), `views/einheiten-view.json` (`unit`),
`views/organigramm-view.json` (`{ "by": "unit", "nested": true }`) and `views/systeme-view.json`
(`system`). Without `lanes` a 2.0
model gets role lanes; `none` gives no lanes. A `lanes` view on a 1.x model is a view error on
every surface.

- `role`: the lane is the performer of the step (a role, an actor without `kind`, or a unit that
  performs the step directly).
- `unit`: the unit of the performer: the performer itself when it is a unit (`kind: "unit"`, or an
  actor without `kind` that another actor names as its `unit` or `partOf` or that has a `partOf` of
  its own), else its `unit`; when
  that is missing the placeholder `(Einheit nicht erhoben)`, with hint H04. With the object form
  `{ "by": "unit", "level": k }` the lane is the unit at depth `k` of that unit's `partOf` chain
  (1 = a unit without `partOf`, counted from the top; `k` is 1–16); a unit shallower than `k` keeps its own lane. Without `level` each
  performer stays in its own unit.
- `system`: the lane is the system of the step, in the order of the flow. Only a task with a `system`
  keys a lane; assignments play no part. An
  activity without a recorded system goes to the placeholder `(System nicht erhoben)` with hint H20
  (a task without `system`, an automatic task and a subprocess alike: no H02, H03 or H04 in this view). An event or gateway takes the
  lane of its neighbours by the inheritance rule below, a boundary event the lane of its host; what
  has no neighbour lane goes to `(System nicht erhoben)` (H08). A process in which no task has a
  system gets no lanes (H06). The view needs a format 2.x model, as the other lanes views.
- `{ "by": "system", "mergeLane": "predecessors" }`: the system lanes, but a merge gateway (two or more
  incoming flows, loops not counted, and at most one outgoing) goes into the lane its predecessors agree on. By
  default (`"successor"`, what the string `"system"` does) it goes into the lane of its successor. Only recorded
  keys count: an activity counts with its system (without one, with `(System nicht erhoben)`), a boundary
  event with its host's; a gateway or another event among the predecessors does not count. When the
  predecessors that count name different lanes, or none counts, the default rule applies. A gateway or event
  next to a boundary event also reads the host's lane in the inheritance rounds. Activities never move, so no hint
  but H18 (labels) and no table changes. Use it when automatic steps with an error path or a bypass merge
  before a manual step in another system. It does not reach the joins `derivations.joinGateways` and `derivations.mixedGateways` add: they stay
  in the lane of the step or gateway they lead into. No shipped view sets it: pass a view file or an inline view.
- `{ "by": "unit", "nested": true }` (shipped as `views/organigramm-view.json`): the unit lanes nest
  along the organigram. Each unit a step is keyed on gets a lane for every unit of its `partOf` chain,
  as child lanes (`childLaneSet`), siblings in catalogue order; the layout may stack them along the
  flow. A unit that has steps of its own and child lanes holds those steps in an extra first child
  lane `L.<process-id>.<unit-id>._own`, named like the unit, so a parent lane holds no step itself.
  A performer without `kind` follows its own `partOf` chain: with a `partOf` it nests under its
  parent like a unit, without one it is a top-level lane.
  With `level` as well, the steps are mapped to depth `k` first, so the deepest lane is the unit at
  depth `k`. The placeholders are top-level lanes after the tree. Every lane of the tree, parent and
  own lane included, carries `bg:derived` with the unit's id as `actor`.
- `automatic: "lane"` (with `by: "role"` or `by: "unit"`, nested included): the inheritance rule runs as
  without it; after its rounds every automatic task without a performer goes into the placeholder lane
  `L.<process-id>._automatic`, and so do its boundary events and the text annotations attached to it. An
  automatic task that would otherwise fall back to `(nicht zugeordnet)` (H08) goes there too. Events,
  gateways and every other node keep the lane they get without the switch; the placeholder is never passed on
  by inheritance. The lane is named `(automatisch)` (`scripts/config.json` `laneFormation.automaticName`) or by
  the view's `automaticName`, 1–25 characters with a non-blank one, and only with `automatic: "lane"` (else the
  view is refused). It is declared after the other placeholders and then sorted by flow like every lane; in
  the nested organigram view it is a top-level lane after the tree. A process without any performer still
  gets no lanes (H06). The system view does not take `automatic`, so it never runs the move. The default,
  `"neighbour"`, is the behaviour described above. Known limit: the switch comes with a view file or an inline
  view (CLI `--view <path>`, HTTP, `runPipeline`); the MCP tools take a shipped view name or an inline view
  object, and no shipped view sets it, so over MCP you reach it with an inline view.

**Data and lanes.** The data references of a step (see `dataAccess`) follow their step in every lanes
view (`rollen`, `einheiten`, `organigramm`, `systeme`), and with lanes `none`. They are not flow nodes: they
take no lane of their own, form none, and count in no lane order; the lanes of a 2.1 model with data
are the lanes of the same model without it. (Only the 1.x path counts data references when it orders
lanes, so regenerating an imported 2.1 diagram as a 1.x model may order its lanes differently.)

**Tables (format 2.x).** Beside the diagram, a format 2.x model and its catalogue give two read-only
tables: the responsibility matrix and the data access table. They are asked for per call, never by the
model or by a view: CLI `--tables[=role|unit]` (writes `<output>.tables.md`), MCP `generate_bpmn` with
`include: ['tables']` and `matrixBy`, HTTP `/api/v1/generate` with `tables: { by }`, and the library
functions `buildTables(model, { catalog, by })` and `formatTablesMarkdown(tables)` of
`scripts/bpmn/tables.js`. A table is never read back, never written into the XML and never edited. It
reads the checked model: `assignments` and `dataAccess` as written, not the inherited lane, and no view,
so hiding or merging steps in a view does not reach it. A model with resolve errors has no tables.

- *Rows (matrix).* Every activity at any depth, also one inside a collapsed subprocess and one
  without assignments (an empty row shows the gap), and every event or gateway with at least one
  assignment (a boundary event included). A collapsed pool has no rows. The data table has a row for
  every activity with a non-empty `dataAccess`; a process without one has `dataAccess: null`.
- *Automatic steps.* A matrix row has `automatic: true` for an automatic task without a performer
  (`serviceTask`, `scriptTask`, `businessRuleTask`, `sendTask`, `receiveTask`, the steps of H03), else
  `false`; such a row also has `system: { id, name }` when the step records its `system`. The Markdown
  writes `Step (automatic)` or `Step (automatic, System)`, so an automatic step is told apart from a
  step whose performer is missing.
- *Row order.* The topological order of the sequence flows of each container: back edges (the
  loop-backs of the lane rule) are ignored, among the steps that are ready the one that comes first in
  the model goes first, a boundary event counts as a successor of its host (so its row follows the
  host), and the children of a subprocess follow its row directly, by the same rule. It is the order
  of the diagram from left to right, not breadth-first flow order, and independent of the view. The
  function is `topologicalFlowOrder` in `scripts/bpmn/topology.js`; it changes nothing it is given.
- *Levels.* `role` (the default): one column per actor that an assignment of a row names, as written,
  so a unit assigned directly is a column too; catalogue order. `unit`: one column per direct unit of
  the performers, by the rule of the unit lanes (a performer that is a unit stands for itself; one
  without a recorded unit goes to the last column, named by `laneFormation.unitUnknownName`). These are
  the leaf lanes of the views `einheiten` and `organigramm`, but not those of a view whose `lanes` has
  a `level` (the organigram depth is not applied). A column is `{ id, name }`; no person appears.
- *Cells.* The matrix cell is the list of the distinct assignment types of the scheme that apply (at
  level `unit`: all assignments of the units' members), in scheme order; a data cell lists `read`,
  `write`, `unrecorded` in that order (an entry without `access` is `unrecorded`). Data columns are the
  items the rows name, in catalogue order, with `kind`, `layer` and `isCollection` when the catalogue
  has them.
- *Names.* A process, step, actor or data item whose name is missing, empty or blank shows its id. The
  title is the model's name, else its id; a collaboration has neither, so it is titled `Collaboration`
  (in German `Kollaboration`). `path` lists the names of the enclosing
  subprocesses (outermost first); the Markdown writes `Subprocess / Step`.
- *The `collaboration` key.* `true` when the model has `pools`: the Markdown then puts each process
  under its own `##` heading and the sections one level down (also for a single pool).
- *Language.* The words of the Markdown follow the model's `language`: `de` (also `de-AT`, `de-CH`
  and every other `de-…` tag) gives German, anything else or no `language` English, as before. The
  structure says which as `locale` (`de` or `en`); its data cells stay `read`, `write`, `unrecorded`
  and its scheme labels are those of the scheme. In German the data access letters are `L` (lesen) and
  `S` (schreiben), and the layers read `fachlich` and `technisch`. The C09 lines under the checks
  (`Hinweise`) are the message texts and stay English.
- *Output.* `{ errors, tables }` from `buildTables`, where `tables` is `{ title, by, locale, collaboration,
  scheme: { name, types }, processes: [{ id, name, matrix: { columns, rows }, dataAccess }], notes }`
  (`notes` lists the C09 lines of the scheme's count rules, see the responsibility scheme above, `[]`
  when the model keeps them or the scheme has none; the Markdown then ends with a `Checks` section); a row of either table is `{ id, name, type, path, cells }`
  (`$defs/TableRow` in `references/api-schema.json`), and a matrix row also has `automatic` between
  `path` and `cells` (`$defs/MatrixRow`). `formatTablesMarkdown` returns the Markdown in the structure's `locale`, with its words from
  `scripts/config.json` under `tables` (keyed by locale, `en` and `de`; a structure without `locale`
  takes `tables.locale`). Over MCP and HTTP the value is the
  structure plus the Markdown as `markdown`. A 1.x model has no tables: the library throws a
  `TypeError`, the CLI, MCP and HTTP refuse the request. A worked example is section 8 of
  `docs/roles-and-systems.md`.

**The inheritance rule.** Only top-level flow nodes of each modelled process take a lane (children of
subprocesses get none, and only sequence flows count), and a node with a performer takes the lane of that
performer. An activity without performer goes to the placeholder `(nicht zugeordnet)` (H02), unless it is an
automatic task (`serviceTask`, `scriptTask`, `businessRuleTask`, `sendTask`, `receiveTask`), which is placed
with its neighbour (H03) or, with the view option `automatic: "lane"`, after the rounds in `(automatisch)` (H19). Every other node without a lane inherits one from its neighbours, in rounds until
nothing changes:

- Direction by node kind: a start event and a merging gateway (two or more incoming flows, at most one
  outgoing) take the lane of their successors; a splitting gateway (and a gateway that both merges and
  splits, or does neither), an intermediate event, an end event and an automatic task take the lane of their
  predecessors.
- Back edges (loop-backs) do not count, neither as predecessor nor as successor. A back edge is a flow to a
  node on the current path of a depth-first search that starts at the start events in the order of `nodes`
  (at the first node when there is no start event), restarts from every node not yet visited, which is how
  paths behind boundary events are searched, and follows the flows in the order of `edges`.
- A node takes the most common lane among its neighbours in its direction (each neighbour counted once, by
  the state at the start of the round); on a tie the lane declared first in the catalogue wins, the
  placeholders last.
- When no round in that direction changes anything, one round in the other direction is tried; if it
  changes something, the rounds in the first direction resume.
- A node that still has no lane goes to `(nicht zugeordnet)` (H08).
- Boundary events take no part in the rounds: they are neither given a lane by a neighbour nor counted as
  one. A boundary event takes the lane of its host in the last step, wherever its exception path leads.

Behind a boundary event, an activity that is not automatic and has no performer goes to `(nicht zugeordnet)`
with H02 before any round, whatever its neighbours. An event, a gateway or an automatic task there has no
predecessor lane during the rounds (the boundary event takes no part). For the nodes whose direction is the
predecessor (an intermediate event, an end event, an automatic task, a splitting gateway) the other direction
then applies and the node takes the lane of its successors if they have one; a start event or a merging
gateway there already takes its lane from its successors; without any neighbour lane it lands in `(nicht zugeordnet)`
with H08.

A process without any performer gets no lanes (hint H06; in the system view: a process without any
system). The placeholders are ids
`L.<process-id>._unassigned`, `L.<process-id>._unitUnknown`, `L.<process-id>._systemUnknown` and
`L.<process-id>._automatic` with the names `(nicht zugeordnet)`,
`(Einheit nicht erhoben)`, `(System nicht erhoben)` and `(automatisch)`; ordinary lane ids are `L.<process-id>.<actor-id>`. A collision of a
lane id, or of its `<lane-id>_di`, with another id of the document is error C10, never a rename.

**Hints.** Hints go to `validation.hints` and never fail `--strict`. H02 (activity without
performer), H03 (automatic step placed with its neighbour; its text points to the view option `lanes.automatic`), H04 (unit not recorded), H05 (lane name
over 25 characters), H06 (process without performer; in the system view, without a system), H09 (a catalogue entry, actor, system or data item, replaced by the process file), H08 (node without a neighbour with a lane, or boundary event without a host with a lane: the step-7 fallback, reached only without prior validation; in the system view it places the node in `(System nicht erhoben)`), H19 (automatic step without performer placed in the lane `(automatisch)`, only with that option) and H20 (an activity without a recorded system, system view only)
come from the lane formation; H21 (a data item a step uses has no `kind`, drawn as a data object; once per item, `elements` is `[dataId]`) is raised when the data is resolved; H01 is a join gateway the view derived (`derivations.joinGateways` or `derivations.mixedGateways`).

**Output of a 2.0 model (XML).** The assignments and the origin are kept in the XML so that the
diagram can be read back:

- `<bg:assignment type="D" actor="sb_einkauf"/>` in the `extensionElements` of the node;
- `<bg:system ref="sys_ordersystem">Bestellsystem</bg:system>` in the `extensionElements` of a task with a
  `system`: the catalogue id in `ref`, the system's name as text (a 1.x model writes the same element
  without `ref`);
- `<bg:control type="approval" secures="erfassen pruefen" risk="…" sameRoleAllowed="true" compensatingControl="…"/>`
  in the `extensionElements` of an activity with a `control` (any format): the step ids separated by
  blanks, a data item (2.2) as `securesData="d_order"` instead; only the fields that are set;
- `<bg:derived by="role" actor="sb_einkauf">lane</bg:derived>` in the `extensionElements` of a
  formed lane (`by` is `role`, `unit` or `system`; the lane of a system carries `system="sys_ordersystem"`
  instead of `actor`);
- `<bg:data ref="d_order"/>` in the `extensionElements` of a data reference: the catalogue id of its item;
- data (2.1), for a step `s` with the item `d` in the process `p`: a `dataObjectReference` (or
  `dataStoreReference`) `s__d` in the step's container below its nodes, named like the item (a
  collection object also gets `isCollection="true"` on the shared object), pointing with `dataObjectRef`
  to the shared `<bpmn:dataObject id="p__d">` of the process (one per process and item, for nested
  references too), or with `dataStoreRef` to the root element `<bpmn:dataStore id="d__store">`. Every
  `read` is a `<bpmn:dataInputAssociation id="s__d__read">` on the step, from the reference to the
  placeholder property `<bpmn:property id="s__input" name="__targetRef_placeholder"/>` (only a step with at
  least one read has it); every `write` is a `<bpmn:dataOutputAssociation id="s__d__write">` to the
  reference; an access not recorded is a plain undirected `<bpmn:association id="s__d__link">` at process
  level. Each of them has its BPMNEdge, and a reference has a BPMNShape in a row below its step;
- on `bpmn:definitions` (beside `bg:rules="sha256:<64 hex>"`, in any format, when a rule set judged the model): `bg:modelVersion="2.0"` (`"2.1"` or `"2.2"` for a model declared so), `bg:view="<name>"`, `bg:catalog="sha256:<64 hex>"`
  and `exporter="bpmn-generator"`; there is no `exporterVersion`.

**`language` (2.0).** A 2.0 model may carry the same top-level `language` as a 1.x model (the same
pattern, see "Top-Level Fields"). It is kept on the intermediate form and written after the origin
attributes as `bg:language="<tag>"` on `bpmn:definitions`. Importing such a diagram yields a 1.x model
with the same `language`.

The fingerprint is SHA-256 (hex, prefixed `sha256:`) over the UTF-8 bytes of the canonical JSON of
`{ "actors": …, "scheme": …, "systems"?: …, "data"?: … }`, with the scheme resolved to its object, keys
sorted at every level, arrays in their order, and no whitespace; `systems` and `data` are part of it only
when the effective list is not empty, so a catalogue without them keeps its fingerprint. A 2.x output has no
`bpmn:performer` or `bpmn:resource`, and a `bg:system` only where a task names a system.

**Which entry points read 2.0.** The CLI generate path (`node bpmn/pipeline.js`), the library
functions `runPipeline`, `validateModel` (`bpmn/validate.js`: the catalogue errors, else the rule
verdict with `findings`; it forms no lanes, so it never reports C10) and `orchestrate` (option
`catalog`; reviewer, layout and compliance judge the model, compliance gains `findings`; the
Modeler, which writes 1.x, is not asked to refine or amend a 2.0 model — the history records
`skipped: 'format 2.0'` — and `mode` optimize or soll throws F04 before any agent). The library function `generateDiagramSet` refuses a 2.0 model with a
blocked parent result ("[F04] drill-down is not available for format 2.0 models yet"). The MCP tools `generate_bpmn`, `validate_bpmn` and
`orchestrate_bpmn` and the HTTP endpoints `/api/v1/generate`, `/api/v1/validate` and
`/api/v1/orchestrate` read a 2.0 model with the catalogue embedded as an object (`catalog`; a path is never read: a `catalog` field that is a path without a `catalog` object is C13). `/api/v1/import` is unchanged. `validate_bpmn` and `/validate` do not report C10, which depends on the view. `mode` optimize or soll and `drillDown` are F04 (`drillDown`: library and MCP; HTTP has no such parameter). Every other entry point
(`redesign-cli.js`, the scenario pipeline) refuses a 2.0 model before any work with
one message, "format 2.0 is not accepted here yet". On the CLI a
2.0 model refuses `--optimize`, `--mode=soll`, `--dot`, `--format=dot` and `--drill-down`; `--doc`
works. The importers (`node bpmn/import.js`, MCP `import_bpmn`, HTTP `/api/v1/import`) read the
diagram of a 2.0 model and report that it was generated from one as notice N01 (the CLI on stderr
as `[N01] …`, MCP as a second text block holding the JSON `{"notices":[…]}`, HTTP as
`notices: [{ code, message }]`); the result is a 1.x model.

**Message codes.** The messages of the 2.0-specific path (catalogue, format, lane formation, import notice) carry a code
from `scripts/shared/message-codes.js`: a string leads with `[<code>] ` (C01–C07, C09, C10–C17, F01–F04, F06; the redesign and
scenarios CLIs print `✗ [F03] …`), an object has a `code` field (gate errors, hints H01–H35,
`validation.findings`, notices), a thrown `CatalogRejectedError` has `messageCode`. Rule messages (S, M, P, WF, K) keep their text and get their id only in `validation.findings`. C12
covers the catalogue's bounds and schema; a model-carried `actors` list shares the catalogue's Actor
schema, so its schema failures surface as F01 at the format gate and only its bounds reach C12. The
table and the list of messages that stay uncoded are in
[`api-reference.md`](api-reference.md#message-codes). A 1.x model's messages carry no code and it has no `validation.findings`; its hints (`validation.hints`) carry their code like every hint.

## Translating 1.x models

`node bpmn/migrate.js <input.json> [output-base]` translates a 1.x model into a format 2.x model, so
that the lane views (`rollen`, `einheiten`, `systeme`) can be applied to it. It writes `<base>.json` (the 2.0 model, or 2.1 when systems
or data are carried, 2.2 when an approval is marked), `<base>.catalog.json` (the actors, systems and data items it created, to merge into your catalogue) and
`<base>.migrate-report.json`; flags, exit codes and the overwrite rule are in
[`cli.md`](cli.md#migrate-1x-to-20). The library function is `migrateModel(lc, { catalog,
dropUnsupported })` in `scripts/bpmn/migrate.js`. No byte-identity is promised across the
translator: the 2.0 model is a new document, the 1.x file stays as it is.

**Mapping.**

- Each lane becomes an actor without `kind` (`id` = the lane id, `name` = the lane name or id) and
  hint H07 asks you to check its kind. A lane id that is no valid actor id, or that collides with an
  id of a given catalogue, is renamed (MG06). A child lane gets `unit` = its parent lane's actor
  (none when the parent maps to a catalogue actor of `kind: "role"`, C02).
- An activity in a lane gets the assignment `{ type: <the scheme's performs type>, actor }`, `D`
  with the default demi scheme.
- A `role` on an activity names its performer: the lane actor of the same process with that name,
  else a catalogue actor of that name (MG07), else a new actor without `kind`, `role_<slug>`. Where
  the performer differs from the lane the report says so (MG03). A role actor's `unit` is the actor of
  its one lane; it has none when its activities sit in several lanes.
- Events, gateways, boundary events and subprocess children get no assignments; their lane follows
  the inheritance rule of the lane views. Where that differs from the 1.x lane the report says so
  (MG04); boundary events are not compared. An activity without a lane in a process with lanes gets
  no assignment (MG05; a role's actor performs it).
- A process without lanes gets no assignments (hint H06 when you generate it).
- A 1.x `role` on a node that gets no assignment (an event, a gateway, a boundary event, a subprocess
  child, or any node of a process without lanes) is dropped and reported (MG05). The performer the
  1.x writer put into the XML for that role is therefore not in the 2.0 diagram.
- A `system` text on a task becomes a system of the catalogue (MG08, once per distinct text, in
  document order): id `sys_<slug>`, the name the text, and the task's `system` is that id. Given a
  catalogue, a text equal to a system's name is that system (MG07). A lane id that is also a system id
  of the given catalogue is renamed (MG06). A `system` on a node that is no task is MG02.
- A data node (`dataObjectReference` or `dataStoreReference`, at any depth) becomes a data item of the
  catalogue (MG09): `kind` `object` or `store`, `isCollection` kept on an object, the name the node's
  name or id; nodes of the same name, kind and collection marker become one item. The item id is the
  node id when that is a valid catalogue id that is still free; otherwise it is minted from the lane
  slug rule with the prefix `D` (MG06). Given a catalogue, a node named exactly like a data item of a
  fitting kind is that item (MG07; a collection marker the item lacks is reported there). An
  association between a data node and an activity becomes an entry of the activity's `dataAccess`:
  directed towards the activity `read`, away from it `write`, undirected access not recorded. The data
  nodes and their associations leave the model. A data node linked to no activity keeps its item in
  the catalogue and is not drawn (MG10; unless another data node of that item is linked: then the item is drawn through it).
- `language` and every event `marker` are kept; `$schemaVersion` becomes `"2.0"`, or `"2.1"` when the
  model creates or reuses a system, or carries `data` or `dataAccess`, or `"2.2"` when a node carries `control`.

**Refused.** A `system` off a task, a field of a data node other than `name`, `isCollection`, `lane`
and `role`, a sequence or message flow that touches a data node, and an association that links a data
node to anything but an activity have no place in format 2.x; they are refused (MG02) unless
`--drop-unsupported` drops and lists them. A duplicate id anywhere in the document (so also the same lane id in two pools), a 2.0 input or
a schema failure is refused as MG01. A refused input writes the report only.

**With `--catalog`.** A lane or role whose name equals an actor's name in that catalogue, exactly, is
that actor (MG07). The 2.0 model names that catalogue and carries the new actors itself; the supplement
lists the same new actors (and systems and data) for merging. `migrate` never writes the given catalogue. After you merge the
supplement into your catalogue, remove the model's own `actors`, `systems` and `data`; otherwise each of them gives H09.

**Views afterwards.** Under `rollen` the lanes are those of the 1.x model (plus the effects of MG03
and MG04). Under `einheiten` a migrated top-level lane's actor has no `unit`, so its nodes land in the
placeholder lane "(Einheit nicht erhoben)"; child lanes appear under their parent's actor. That is
expected: add units to the catalogue to get unit lanes.

**Measured on the 33 1.x fixtures** (`tests/bench/migrate-fixtures.json`): `translated 33 of 33
(100.0 %), 33 of 33 with --drop-unsupported; MG03 3, MG04 16, MG05 0`. No fixture is refused any more.
Under `rollen` the lane names and the placement of the nodes equal
the 1.x model for 25 of 33; the other 8 differ only by events or gateways that moved (each with MG04) or
by role lanes (MG03). A translated model draws its data again, one reference per step, so a data node
shared by two activities is drawn once per activity (its position is not kept). The errors of the rules are identical to the 1.x run for all 33.

## Views (outside the model)

A view is not part of the Logic-Core. It is a separate file that decides how a model is processed
(rule profile, layout switches, derivations) and adds no knowledge about the process, so the author
never writes one into the model. Two derivations change the diagram.
`derivations.joinGateways` makes an implicit join (a task several flows enter) an explicit
exclusive join gateway in the output only, at the top level and inside subprocesses.
`derivations.mixedGateways` splits a gateway that several flows enter and several leave into a join of the
fitting type and the gateway itself (a complex gateway stays as it is). The gateway and its onward flow are both marked in the
XML (`<bg:derived>`); the model keeps its implicit join or mixed gateway, and import removes the gateway and its
onward flow again unless someone edited them in a modeler. Each derivation is reported as hint
`H01` with `elements: [gatewayId, targetId, flowId]`. Format: `references/view-schema.json`;
see the README section [Views](../README.md#views).

### Hiding steps

A view of a format 2.x model may carry `hide`, which leaves steps out of the diagram. The model, the
rule verdict and the tables are not changed. Three selectors, a union:

- `automatic: true`: every automatic task without a performer (an automatic task type, as for hint
  H03). A service task that has a performer stays visible.
- `types`: activity and intermediate event types (`task`, `userTask`, `serviceTask`, `scriptTask`,
  `sendTask`, `receiveTask`, `manualTask`, `businessRuleTask`, `callActivity`,
  `intermediateCatchEvent`, `intermediateThrowEvent`).
- `steps`: ids of flow nodes.

A property selector (`automatic`, `types`) looks at the top level of each process and at the children
of expanded subprocesses at any depth, event subprocesses included, never inside a collapsed
subprocess. An id can name any flow node.

**Never hidden.** A start event, an end event, a boundary event, a gateway, a subprocess, a
transaction (event subprocesses are subprocesses), a compensation activity and a link event. A
property selector skips them without a word; an id that names one gets hint H22 with the reason
`a start event is never hidden`, `an end event is never hidden`, `a boundary event is never hidden`,
`a gateway is never hidden`, `a subprocess is never hidden`, `a transaction is never hidden`,
`a compensation activity is never hidden` or `a link event is never hidden`. These kind reasons are
checked before the table below.

**Stays visible, with H22.** For a property selector and an id alike, a step stays when one of these
applies on the current flows. The first that applies is the one reason in the hint, checked in this
order (`Step "<name>" (<id>) stays visible: <reason>.`, with the prefix `[<pool name>] ` in a
collaboration):

| Reason in the hint | When |
|---|---|
| `it is inside the collapsed subprocess "<sp>"` | the id names a step inside a collapsed subprocess (only an id reaches it) |
| `a boundary event is attached to it` | its exception path would lose its source |
| `no sequence flow enters it` | |
| `no sequence flow leaves it` | |
| `<n> sequence flows leave it` | more than one leaves it: bridging would change how the flow splits |
| `its leaving flow "<f>" has a label, a condition or a default mark` | the flow would take those facts away with it |
| `it follows the event-based gateway "<g>"` | a flow entering it comes from an event-based gateway |
| `hiding it would make a flow from "<x>" to itself` | a flow entering it comes from its successor |
| `hiding it would lead <n> flows into the <kind> gateway "<g>"` | more than one flow enters it and its successor is a parallel, inclusive or complex gateway (`<kind>` says which) |

An id the model does not have gives `The view names step "<id>" to hide; the model has
no such step.`

**Bridging.** The candidates are hidden one by one in model order on the current flows, so a run of
hidden steps bridges through. Every flow entering a hidden step keeps its id, label, condition and
default mark and now ends at the step's successor; it is marked `<bg:derived>bridgedFlow</bg:derived>`
in the XML. The flow leaving the hidden step is dropped, so it loses its own `isHappyPath`, which is
only a layout hint. A gateway branch may become empty: two flows then run from the gateway to one
step, labels kept. Such a gateway stays drawn, as a decision with no visible effect, and gets hint
H24: `Gateway "<name>" (<id>) stays drawn: after hiding, all its branches lead to "<x>".`

**Message flows, data and annotations.** In a collaboration, a message flow of a hidden step moves to
the step's own pool, with the same id (hint H23: `Message flow "<id>" of step "<step>", which is not
drawn, now starts at "<pool>".`, or `ends at`). It docks between the drawn steps the hidden step lay
between, in the same column on the other participant (when both ends were moved, the source end
decides); several such flows are spread over that span, a label width apart at least, and a flow whose
other end is a drawn step docks level with that step. The step's data references and their access
associations go, and a data item no remaining reference needs is not written. An association to the
hidden step goes; a text annotation left with no association goes too (H23: `Text annotation "<id>"
belonged only to step "<step>", which is not drawn; it is left out.`), and so does one that was
associated only with the dropped leaving flow of a hidden step. It is not re-pointed.

**Lanes.** Lanes are formed from the full model first. A lane with no drawn node then goes, and so
does a parent lane whose lanes all go; text annotations and data references are placed again. The lane
hints H02, H03, H04, H08, H19 and H20 about a step that is not drawn are dropped, and so is H05 about a
lane that was removed. The event-marker hints H10 and H11 of a step that is not drawn are dropped too,
while the naming hints H12 to H14 judge the full model.

**Hints.** In `validation.hints`: H22 per step that stays (model order), then H22 per unknown id
(view order), then H23, then H24, after the lane hints. A step without a name (missing, empty or
blank) reads by its id alone: `Step "<id>" stays visible: …`, `Gateway "<id>" stays drawn: …`. A hide that cannot be honoured still gives a
diagram. Hints never fail a request, `--strict` included.

**The verdict is the full model's.** Rules, naming hints and `--strict` judge the model as written,
so they read the same under every view. The tables list every step, and `--doc` is the full model;
only the diagram is reduced. Reachability among the steps that are drawn equals that of the full
model, and an internal check stops the run if it did not.

**Markers.** A diagram of a view that hid at least one step carries `bg:reduced="true"` on
`bpmn:definitions`, a `<bg:hidden ref="<id>"/>` per hidden step in the `extensionElements` of the
process it belonged to (model order, any depth), and `bridgedFlow` on the bridged flows. A view that
names steps but hides none writes no marker, and its XML and SVG are byte-identical to those of the
view without `hide`.

**A reduced diagram is read-only.** An import of it lacks the hidden steps and reports notice N02 (the
import still succeeds; it is a warning, not a refusal). Do not edit it in a modeler and import it back
as the source of the process. Save it as `<process>.<view>.bpmn` (for example
`order.ueberblick.bpmn`), so it is never taken for the source file `<process>.bpmn`.

**1.x.** A view with `hide` on a format 1.x model is refused (`view_error`). The shipped view
`ueberblick` (lanes by role, `hide: { automatic: true }`) on a 1.x model is refused with the message
about lanes formed from assignments, the same as `rollen`.
Over MCP a view that hides by id is passed as an inline view object; see the MCP table in the README.

## Common Anti-Patterns (Reviewer checklist)

| Anti-Pattern              | Problem                                            | Fix                                       |
|---------------------------|----------------------------------------------------|--------------------------------------------|
| AND-Join after XOR-Split  | Deadlock: AND waits for path that won't fire       | Use XOR-Join or restructure flow           |
| XOR Gateway without `?`   | Ambiguous decision                                | Rename to "Bedingung?" form                |
| Task not Objekt+Verb      | Unclear activity                                  | e.g. "Prüfung" → "Antrag prüfen"          |
| Isolated node             | Not connected to flow                             | Add at least one in/out edge               |
| No endEvent               | Flow never terminates                             | Add endEvent to every terminal path        |
| >10 nodes flat            | Cognitive overload                                | Group into subProcess                      |
| Split without join        | Open parallel paths                               | Add matching join gateway (same type)      |
| Missing edge labels       | XOR gateway with unlabeled outgoing edges         | Label every outgoing edge (Ja/Nein etc.)   |
| Personal names in lanes   | Model becomes outdated when people change roles   | Use functional roles: "Sachbearbeiter"     |

---

## CollapsedPoolObject (Black-Box Participant)

```json
{
  "id": "Pool_Kunde",
  "name": "Kunde (Besteller)"
}
```

| Field  | Required | Description                                       |
|--------|----------|---------------------------------------------------|
| `id`   | Yes      | Unique pool ID (used in messageFlow source/target) |
| `name` | Yes      | Participant name shown in the thin band            |

**Usage:** Collapsed pools represent external participants whose internal process
is unknown or out of scope (Bruce Silver "Method & Style" best practice).
A diagram should have **one expanded pool** (your process) and N collapsed pools
for external parties. Message Flows connect to collapsed pools as a whole.

**Rendering:** a thin horizontal band with the name centred; in the XML a `<participant>` without
`processRef` (OMG §9.3). Message flows name the collapsed pool's `id` as `source` or `target`.

**Position:** The order in which pools and collapsed pools are declared does **not**
determine their position in the diagram. By default the generator stacks all
participants so that the ones exchanging messages sit next to each other — a
message flow spanning N positions has to cross N-1 uninvolved pools, which reads
as a participation that does not exist. Expanded and collapsed participants are
ordered together, so an external system ends up next to the pool it talks to.

Pass `poolOrder: "declared"` (pipeline option, `config.json → layout.poolOrder`,
or the parameter of the same name on `generate_bpmn` and `/api/v1/generate`) to
keep the declared order instead. Nothing else changes: routing stays orthogonal,
there are just more crossings, and the DI check reports them as DI05.

---

## AssociationObject

```json
{
  "id": "assoc_task_data",
  "source": "task_erfassen",
  "target": "do_bestellakte",
  "directed": true
}
```

| Field     | Required | Description                                    |
|-----------|----------|------------------------------------------------|
| `id`      | Yes      | Unique association ID                          |
| `source`  | Yes      | Source node ID                                 |
| `target`  | Yes      | Target node ID                                 |
| `directed`| No       | `true` for directed association (with arrow)   |

**Usage:** Associations connect Data Objects, Data Stores, and Text Annotations
to flow nodes. They are dotted lines, not sequence flows.

**Import.** A native `dataInputAssociation` or `dataOutputAssociation` on a task, subprocess or event
is read as a directed association (input: data reference to the element; output: element to the
data reference), in 1.x and 2.x diagrams; a plain association is read as it is, also one inside a
subprocess or transaction at any depth, into the same top-level `associations` list (see
[`round-trip.md`](round-trip.md)). A format 2.1 diagram imports as a 1.x model whose data references
are data nodes, linked by these associations.

In the XML an `<association>` (with `associationDirection`) sits in the process's `<artifacts>`,
next to the TextAnnotation or Group it connects — never in `<flowElements>` (OMG §8.4.1).

```json
{
  "associations": [
    { "id": "assoc1", "source": "task_erfassen", "target": "do_akte", "directed": true },
    { "id": "assoc2", "source": "ann_hinweis", "target": "task_pruefen" }
  ]
}
```

---

## Process Documentation

Any node or process can have a `documentation` string field:

```json
{
  "id": "task_pruefen",
  "type": "userTask",
  "name": "Antrag prüfen",
  "documentation": "Sachbearbeiter prüft den Antrag auf Vollständigkeit und Plausibilität"
}
```

This generates `<documentation>` child elements in the BPMN XML.

---

## Method & Style Rules (Bruce Silver)

The following rules are enforced by the pipeline validator and reviewer:

1. **One expanded pool per diagram** — your process. External participants → collapsed pools.
2. **Task names**: Objekt + Verb, Verb im Infinitiv ("Antrag prüfen", nicht "Prüfung")
3. **XOR Gateway names**: Question form ("Antrag gültig?")
4. **AND/OR Gateway names**: Empty or brief label — never a question
5. **Merge gateways**: Never labeled
6. **Message Flow labels**: Noun (the message name), never verb ("Bestellung", nicht "Bestellung senden")
7. **Every flow path terminates** at an endEvent
8. **Max 7-10 elements per level** — use subProcess for complexity
9. **Default flow**: Mark exactly one outgoing edge from XOR gateways as `isDefault: true`
10. **Lanes = functional roles or departments**, never people ("Sachbearbeiter", nicht "Max Müller")

---

## Example: Method & Style Collaboration (1 expanded + 2 collapsed)

```json
{
  "pools": [
    {
      "id": "Process_Haendler",
      "name": "Bestellabwicklung",
      "lanes": [
        { "id": "lane_sb", "name": "Sachbearbeiter" }
      ],
      "nodes": [
        { "id": "start",       "type": "startEvent",       "name": "Bestellung eingegangen", "lane": "lane_sb", "marker": "message" },
        { "id": "task_pruef",  "type": "businessRuleTask",  "name": "Lieferbarkeit prüfen", "lane": "lane_sb" },
        { "id": "gw_lieferbar", "type": "exclusiveGateway",  "name": "Ware lieferbar?", "lane": "lane_sb" },
        { "id": "task_liefern", "type": "serviceTask",        "name": "Lieferung auslösen", "lane": "lane_sb" },
        { "id": "task_ableh",  "type": "sendTask",           "name": "Ablehnung versenden", "lane": "lane_sb" },
        { "id": "end_ok",      "type": "endEvent",           "name": "Ausgeliefert", "lane": "lane_sb" },
        { "id": "end_nein",    "type": "endEvent",           "name": "Abgelehnt", "lane": "lane_sb" }
      ],
      "edges": [
        { "id": "f1", "source": "start",      "target": "task_pruef",  "isHappyPath": true },
        { "id": "f2", "source": "task_pruef",  "target": "gw_lieferbar", "isHappyPath": true },
        { "id": "f3", "source": "gw_lieferbar", "target": "task_liefern", "label": "Ja", "isHappyPath": true },
        { "id": "f4", "source": "gw_lieferbar", "target": "task_ableh",  "label": "Nein", "isDefault": true },
        { "id": "f5", "source": "task_liefern", "target": "end_ok" },
        { "id": "f6", "source": "task_ableh",  "target": "end_nein" }
      ]
    }
  ],
  "collapsedPools": [
    { "id": "Pool_Kunde", "name": "Kunde" },
    { "id": "Pool_Lieferant", "name": "Externer Lieferant" }
  ],
  "messageFlows": [
    { "id": "mf1", "source": "Pool_Kunde", "target": "start", "name": "Bestellung" },
    { "id": "mf2", "source": "task_ableh", "target": "Pool_Kunde", "name": "Absage" },
    { "id": "mf3", "source": "task_liefern", "target": "Pool_Kunde", "name": "Auftragsbestätigung" }
  ]
}
```
