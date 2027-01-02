# OMG BPMN 2.0.2 Compliance Mapping

## Contents

- [What the generated XML guarantees](#what-the-generated-xml-guarantees)
- [Specification Sources](#specification-sources)
- [Chapter 8 — Common Elements](#chapter-8--common-elements)
- [Chapter 9 — Collaboration](#chapter-9--collaboration)
- [Chapter 10 — Process](#chapter-10--process)
- [Chapter 12 — DI (Diagram Interchange)](#chapter-12--di-diagram-interchange)
- [Event Definitions (OMG Table 10.93)](#event-definitions-omg-table-1093)
- [Gateway Types (OMG §10.6)](#gateway-types-omg-106)
- [Activity Types (OMG §10.3)](#activity-types-omg-103)
- [Bottom Markers (OMG §10.3)](#bottom-markers-omg-103)
- [OMG 2.0.2 Compliance Sprint (March 2026)](#omg-202-compliance-sprint-march-2026)
- [Still Open](#still-open)
- [bpmn-moddle Integration (March 2026)](#bpmn-moddle-integration-march-2026)

Mapping of OMG BPMN 2.0.2 (formal/2013-12-09, ISO/IEC 19510:2013) requirements to our code.

**Status Legend:** Implemented | Placeholder | Partial

---

## What the generated XML guarantees

A summary for answering "is this file valid BPMN?"; the chapters below give the code location of
each point.

| Feature | OMG reference |
|---------|---------------|
| Single `<laneSet>` per process | §10.8 |
| `gatewayDirection` Diverging/Converging/Mixed, `default` attribute on XOR gateways | §10.6.1, §10.6.2 |
| `conditionExpression` as a child element, not an attribute | §8.4.13 |
| `<incoming>`/`<outgoing>` references on every flow node | §8.4.13 |
| Top-level `<message>`/`<signal>`/`<error>`/`<escalation>` definitions, referenced via `messageRef`/`errorRef`/… | §8.4, §9, §10.5.5 |
| Event definitions as child elements (`messageEventDefinition`, `timerEventDefinition`, …) | §10.5.5 |
| Loop / multi-instance characteristics as child elements | §10.3.8 |
| Boundary events with `attachedToRef` and `cancelActivity` | §10.5.4 |
| `<documentation>` on process and nodes | §8.3.2 |
| Artifacts (TextAnnotation, Group, Association) in `<artifacts>`, never in `<flowElements>` | §8.4.1 |
| TextAnnotation content as a `<text>` child, never a `name` attribute | §8.4.1 |
| Group label via `categoryValueRef` → `Category`/`CategoryValue`, never a `name` attribute | §8.4.1 |
| Collapsed pool: `<participant>` without `processRef` | §9.3 |
| DI: `isHorizontal="true"` on pool/lane shapes, label bounds as `<dc:Bounds>`, edge endpoints clipped to the shape outline | §12.2.3 |
| Every file re-parsed through bpmn-moddle before it is written (`--strict` makes any warning fatal) | — |

**Why the artifact rules matter if you ever hand-write XML:** an Artifact (TextAnnotation, Group,
Association) extends `BaseElement`, which declares only `id` — `name` is introduced further down by
`FlowElement`, and Artifacts never inherit from it. Most XML libraries write the attribute anyway
without complaint, so a `name` on a TextAnnotation produces no error and an empty box in every real
BPMN tool. This shipped once; see Chapter 10 below.

Not written: vendor extensions (`camunda:`, `zeebe:`). The generator's own extensions (`decisionRef`,
`system`, `control`) go into `extensionElements` under its own namespace.

---

## Specification Sources

The normative OMG files live under `references/omg-spec/` and are **gitignored** — they are third-party
documents, not our source. Download them locally from the URLs below; nothing in the build depends on
their presence.

### BPMN 2.0.2 — `references/omg-spec/normative/`

Specification page: <https://www.omg.org/spec/BPMN/2.0.2/About-BPMN> (formal/2013-12-09, ISO/IEC 19510:2013)

| File | URL |
|------|-----|
| `Semantic.xsd` | <https://www.omg.org/spec/BPMN/20100501/Semantic.xsd> |
| `BPMNDI.xsd` | <https://www.omg.org/spec/BPMN/20100501/BPMNDI.xsd> |
| `DI.xsd` | <https://www.omg.org/spec/BPMN/20100501/DI.xsd> |
| `DC.xsd` | <https://www.omg.org/spec/BPMN/20100501/DC.xsd> |
| `BPMN20.xsd` | <https://www.omg.org/spec/BPMN/20100501/BPMN20.xsd> |
| Specification PDF | <https://www.omg.org/spec/BPMN/2.0.2/PDF> |

Provenance verified 2026-07-30: every URL above returns HTTP 200 with a byte count identical to the
corresponding local file (`Semantic.xsd` 62 507, `BPMNDI.xsd` 4 010, `DI.xsd` 3 470, `DC.xsd` 1 324,
`BPMN20.xsd` 1 941, PDF 7 296 515).

**Fetch command.** `node .github/scripts/fetch-bpmn-xsd.mjs` downloads the five files into
`references/omg-spec/normative/`, verifies each against the SHA-256 below and skips files already present
with the right hash; it exits 1 naming the file on an HTTP error or a mismatch. The XSD conformance test
(`scripts/bpmn/xsd-conformance.test.js`, Prüfung X) validates all generated and committed BPMN XML against
`BPMN20.xsd` with `xmllint`; it skips locally without the files and fails in CI.

| File | SHA-256 |
|------|---------|
| `BPMN20.xsd` | `a07c159cb0594573dd7c97b1370dd116112378f377e43c89a8bf512ac5030705` |
| `Semantic.xsd` | `c4318842f7d2bbc262d7954c9452c501db16f0868eac0b8732ec5d7fb384d9a7` |
| `BPMNDI.xsd` | `f0dff1cd559d1514d8ebfc8c646f58402bcaced27ec22e2aa6456c2dcc80b038` |
| `DC.xsd` | `a2f90e5ad9bb48c6915e4e034b4e27ac838264a1d4f27bfc70dbdfc69351312d` |
| `DI.xsd` | `8220b179c175572df74e08a51bffabe957867962035cee7b5fee0b6acb4c4498` |

`Semantic.xsd` is the file to check first for any question about what an element may legally carry —
see the artifact-label fix (#36), which turned on `tArtifact` extending `tBaseElement` and therefore
having no `name`.

### DMN 1.3 — `references/omg-spec/normative/dmn/`

Retrieved 2026-07-30 for the DMN feasibility analysis.
The DMN generator (`scripts/dmn/`) and importer (`scripts/dmn/import.js`) are built against these files, which are reference material only. Keep them in the `dmn/`
subdirectory: the DMN `DI.xsd`/`DC.xsd` belong to a **different namespace** than the BPMN files of the
same name, and the schemas reference each other by relative `schemaLocation`.

Specification page: <https://www.omg.org/spec/DMN/1.3/About-DMN> (formal/21-01-01, February 2021)

| File | URL |
|------|-----|
| `DMN13.xsd` | <https://www.omg.org/spec/DMN/20191111/DMN13.xsd> |
| `DMNDI13.xsd` | <https://www.omg.org/spec/DMN/20191111/DMNDI13.xsd> |
| `DI.xsd` | <https://www.omg.org/spec/DMN/20180521/DI.xsd> |
| `DC.xsd` | <https://www.omg.org/spec/DMN/20180521/DC.xsd> |
| `DMN-1.3-spec.pdf` | <https://www.omg.org/spec/DMN/1.3/PDF> |

DMN 1.5 (August 2024) is the current formal version; 1.3 is what the tooling ecosystem implements —
the same standard-ahead-of-its-readers split as BPMN. Version index: <https://www.omg.org/spec/DMN>

---

## Chapter 8 — Common Elements

| OMG Section | Requirement | Status | File:Function |
|-------------|------------|--------|---------------|
| §8.2.1 | definitions xmlns + targetNamespace | Implemented | bpmn-xml.js:L20 (generateBpmnXml) |
| §8.3.2 | Documentation on FlowElements | Implemented | bpmn-xml.js:generateBpmnXml |
| §8.4.1 | Association (sourceRef, targetRef, directed) | Implemented | bpmn-xml.js:L244 |
| §8.4, §10.5.5 | Top-Level Definitions (Message, Signal, Error, Escalation) | Implemented | bpmn-xml.js:collectTopLevelDefinitions |

## Chapter 9 — Collaboration

| OMG Section | Requirement | Status | File:Function |
|-------------|------------|--------|---------------|
| §9.2 | Collaboration element | Implemented | bpmn-xml.js:generateBpmnXml |
| §9.3 | Participant (expanded + collapsed/black-box) | Implemented | bpmn-xml.js:generateBpmnXml |
| §9.4 | Message Flow (cross-pool only, endpoints at every nesting level) | Implemented | bpmn-xml.js:generateBpmnXml, rules.js:S09 |
| §9.4 | Message Flow endpoints exist (at every nesting level) | Implemented | rules.js:S10 |
| §7.6.2 Table 7.4 | `MessageFlow.sourceRef`/`targetRef` typed `InteractionNode` — not a Gateway | Implemented | rules.js:S12 |
| §7.6.2 Table 7.4 | `MessageFlow.sourceRef`/`targetRef` typed `InteractionNode` — not a SubProcess/Transaction/AdHocSubProcess/CallActivity (`Activity superClass="FlowNode"` only, BPMN20.cmof:1095) | Implemented | rules.js:S14, scenarios/collaboration.js:resolve |

## Chapter 10 — Process

| OMG Section | Requirement | Status | File:Function |
|-------------|------------|--------|---------------|
| §10.1, §10.3.5, §10.8 | Process, SubProcess, laneSet as child of process | Implemented | bpmn-xml.js:generateBpmnXml |
| §10.3.8 | Loop / Multi-Instance Characteristics | Implemented | bpmn-xml.js:generateBpmnXml |
| §8.4.13 | Sequence Flow with conditionExpression (child element); the SVG's conditional marker only where it is written and the source is an Activity | Implemented | topology.js:resolveFlowSemantics, bpmn-xml.js:generateBpmnXml, svg.js |
| §8.4.13 | incoming/outgoing references on FlowNodes | Implemented | bpmn-xml.js:generateBpmnXml |
| Start Event (§10.5.2) | Start Event (at least 1 per process) | Implemented | rules.js:S01 |
| End Event (§10.5.3) | End Event (at least 1 per process) | Implemented | rules.js:S02 |
| Intermediate Catch Event | Intermediate event, catch side | Implemented | bpmn-xml.js:buildFlowNode |
| Intermediate Throw Event | Intermediate event, throw side | Implemented | bpmn-xml.js:buildFlowNode |
| Boundary Event (§10.5.4) | Boundary Event (attachedToRef, cancelActivity) — at every nesting level; that its path reaches an end event (S08) is checked in a subprocess only if that has an end event and is not ad hoc | Implemented | bpmn-xml.js:buildFlowNode, rules.js:S08, rules.js:S13 |
| Start Event (§10.5.2, Table 10.87) | `StartEvent#isInterrupting` — only `false` is written (default true), at every nesting level; read back by both importers | Implemented | bpmn-xml.js:buildFlowNode, import.js, moddle-import.js |
| §10.3.5 | SubProcess `flowElements` are content, `isExpanded` is presentation (DI only) | Implemented | bpmn-xml.js:buildFlowNode |
| §10.8 | LaneSet (one laneSet per Process) | Implemented | bpmn-xml.js:generateBpmnXml |
| §10.6.1 | gatewayDirection attribute (Diverging/Converging/Mixed) | Implemented | topology.js:inferGatewayDirections |
| §8.4.13, §10.6.2, §10.6.3 | Default Flow on XOR/Inclusive Gateway — XML `default` and SVG slash from one decision | Implemented | topology.js:resolveFlowSemantics, bpmn-xml.js:generateBpmnXml, svg.js |
| §8.4.13 | conditionExpression on non-default outgoing flows | Implemented | bpmn-xml.js:generateBpmnXml |
| Data Object Reference (§10.4.1) | Data Objects | Implemented | bpmn-xml.js:generateBpmnXml, svg.js:renderDataArtifact |
| Data Store Reference (§10.4.1) | Data Stores | Implemented | bpmn-xml.js:generateBpmnXml, svg.js:renderDataArtifact |
| Data Association (§10.4.1) | DataInputAssociation / DataOutputAssociation on activities and events, at any depth: read on import as directed associations (reference → element, element → reference). Format 2.1 output writes the data access of an activity natively: a DataInputAssociation from the reference to the activity's placeholder property per read, a DataOutputAssociation per write, one shared DataObject per process and item (also for nested references), a root DataStore per store, and an access not recorded as a plain undirected association. 1.x output still writes plain directed associations | Partial | import.js:readDataAssociations, moddle-import.js:readDataAssociations, bpmn-xml.js:linkDerivedData |
| §8.4.1 | Artifacts in `<artifacts>`, not `<flowElements>` (tProcess sequence) | Implemented | bpmn-xml.js:buildProcess |
| §8.4.1 | Association (sourceRef, targetRef, associationDirection) | Implemented | bpmn-xml.js:generateBpmnXml |
| Group (§8.4.1) | Group label via categoryValueRef → Category/CategoryValue | Implemented | bpmn-xml.js:buildCategoryForGroup |
| Text Annotation (§8.4.1) | TextAnnotation content in a `<text>` child, not `name` | Implemented | bpmn-xml.js:buildNodeAttrs |
| §10.3.5 | Event Sub-Process (isEventSubProcess) | Implemented | svg.js:renderActivity |
| §10.3.5 | Transaction SubProcess (double border, Cancel) | Implemented | types.js:L31, svg.js:L405 |

> Artifacts extend `tArtifact` → `tBaseElement`, which declares only `id`; `name` is introduced by
> `tFlowElement`. It is therefore illegal on TextAnnotation, Group and Association, and each keeps
> its label elsewhere — see `buildNodeAttrs`. bpmn-moddle accepts the unknown attribute silently
> (it lands in `$attrs` and is written back out), so this is not caught at write time; the guard is
> the round-trip warning surfaced via `validation.xmlWarnings`.

## Chapter 12 — DI (Diagram Interchange)

| OMG Section | Requirement | Status | File:Function |
|-------------|------------|--------|---------------|
| §12.2.3.3 | BPMNShape (isHorizontal, isExpanded, isMarkerVisible) | Implemented | bpmn-xml.js:generateBpmnXml |
| §12.2.3.7 | BPMNLabel Bounds for Events/Gateways | Implemented | bpmn-xml.js:generateBpmnXml |
| §12.2 | BPMNEdge with di:waypoint | Implemented | bpmn-xml.js:generateBpmnXml |
| §12.2 | Edge Label Bounds | Implemented | bpmn-xml.js:generateBpmnXml |

## Event Definitions (OMG Table 10.93)

| Event Type | Start | Intermediate Catch | Intermediate Throw | End | Boundary | File |
|------------|-------|-------------------|-------------------|-----|----------|------|
| Message | Implemented | Implemented | Implemented | Implemented | Implemented | icons.js, bpmn-xml.js |
| Timer | Implemented | Implemented | — | — | Implemented | icons.js, bpmn-xml.js |
| Error | — | — | — | Implemented | Implemented | icons.js, bpmn-xml.js |
| Signal | Implemented | Implemented | Implemented | Implemented | Implemented | icons.js, bpmn-xml.js |
| Escalation | — | — | Implemented | Implemented | Implemented | icons.js, bpmn-xml.js |
| Compensation | — | — | Implemented | Implemented | Implemented | icons.js, bpmn-xml.js |
| Conditional | Implemented | Implemented | — | — | Implemented | icons.js, bpmn-xml.js |
| Link | — | Implemented | Implemented | — | — | icons.js, bpmn-xml.js |
| Cancel | — | — | — | Implemented | Implemented | icons.js, bpmn-xml.js |
| Terminate | — | — | — | Implemented | — | icons.js, bpmn-xml.js |

## Gateway Types (OMG §10.6)

| Gateway Type | Rendering | Direction | Validation | File |
|--------------|-----------|-----------|------------|------|
| Exclusive Gateway (XOR) | Implemented | Implemented | S05 (Deadlock) | svg.js, topology.js, rules.js |
| Parallel Gateway (AND) | Implemented | Implemented | S05 (Join) | svg.js, topology.js |
| Inclusive Gateway (OR) | Implemented | Implemented | S06 (Deadlock) | svg.js, topology.js, rules.js |
| Event-Based Gateway (exclusive: double ring unless `instantiate`; parallel: outlined plus) | Implemented | Implemented | — | svg.js, topology.js |
| Complex Gateway | Implemented | Implemented | — | svg.js, topology.js |

## Activity Types (OMG §10.3)

| Activity Type | XML Tag | Icon | Marker | File |
|---------------|---------|------|--------|------|
| Task | Implemented | — | — | bpmn-xml.js, svg.js |
| User Task | Implemented | Implemented | — | icons.js |
| Service Task | Implemented | Implemented | — | icons.js |
| Script Task | Implemented | Implemented | — | icons.js |
| Send Task | Implemented | Implemented | — | icons.js |
| Receive Task (`instantiate`: ring-and-envelope start symbol) | Implemented | Implemented | — | icons.js |
| Manual Task | Implemented | Implemented | — | icons.js |
| Business Rule Task | Implemented | Implemented | — | icons.js |
| Sub-Process | Implemented | [+] Marker | Implemented | svg.js |
| Expanded Sub-Process | Implemented | Inline Rendering | — | svg.js, bpmn-xml.js |
| Call Activity | Implemented | Bold border | Implemented | svg.js |
| Transaction | Implemented | Double border, [+] Marker when collapsed | Implemented | types.js:L31, svg.js:L405 |

## Bottom Markers (OMG §10.3)

| Marker | Status | File |
|--------|--------|------|
| Standard Loop | Implemented | icons.js:renderLoopMarker |
| MI Parallel | Implemented | icons.js:renderMIParallelMarker |
| MI Sequential | Implemented | icons.js:renderMISequentialMarker |
| Collapsed SubProcess [+] | Implemented | icons.js:renderSubProcessMarker |
| Ad-Hoc ~ | Implemented | icons.js:renderAdHocMarker |
| Compensation | Implemented | icons.js:renderCompensationMarker |

---

## OMG 2.0.2 Compliance Sprint (March 2026)

The following gaps were closed during the compliance sprint:

### Category A — Semantic Attributes

| # | Gap | Status | Implementation |
|---|-----|--------|----------------|
| A1 | Timer expressions (timeDate/timeDuration/timeCycle) | Closed | bpmn-xml.js:getEventDefinitionXml, import.js:detectEventMarkerFull |
| A2 | Error/Signal/Message/Escalation definitions (explicit) | Closed | bpmn-xml.js:collectTopLevelDefinitions (accepts definitions[]), import.js (top-level extraction) |
| A3 | Conditional Expressions on Sequence Flows | Already implemented | bpmn-xml.js:generateBpmnXml |
| A4 | Script content (scriptFormat + script) | Closed | bpmn-xml.js (scriptFormat attr + script body), import.js (extraction) |
| A5 | Implementation attributes on Service/Send/Receive Tasks | Closed | bpmn-xml.js (implementation attr), import.js (non-default extraction) |
| A6 | Multi-Instance details (loopCardinality, completionCondition) | Closed | bpmn-xml.js (MI object with child elements), import.js (object extraction), Schema: oneOf [string, object] |
| A7 | Documentation on Nodes + Processes | Already implemented | bpmn-xml.js:generateBpmnXml |
| A8 | isForCompensation on Tasks | Closed | bpmn-xml.js (isForCompensation attr), import.js (extraction) |
| A9 | Default Flow (isDefault + default attribute) | Already implemented | bpmn-xml.js:generateBpmnXml |
| A10 | Loop Characteristics (loopCondition, testBefore, loopMaximum) | Closed | bpmn-xml.js (loop object with child elements), import.js (object extraction), Schema: oneOf [string, object] |
| A11 | Performer/Resources | Closed (4.0, one form) | Logic-Core `role` on any Activity → one `bpmn:resource` (a RootElement; bpmn-moddle `Resource`) per distinct name + `bpmn:humanPerformer` (userTask, manualTask) or `bpmn:performer` (`Activity#resources`, a `ResourceRole` list) with `resourceRef`; bpmn-xml.js:buildResources/buildFlowNode, read back by moddle-import.js:readRole and import.js:readRoleFromDom. Only a single performer/humanPerformer naming a named resource is read; `resourceAssignmentExpression`, several performers, `potentialOwner` and nameless resources are not |
| A12 | Data State | Accepted (out-of-scope) | Rarely used |
| A13 | isCollection on dataObjectReference | Closed | bpmn-xml.js (isCollection attr), import.js (extraction) |

### Category B — DI/Visual

All 6 DI gaps were already substantially resolved. Only polishing (edge routing, label positioning).

### Category C — Structural Features

| # | Feature | Status | Implementation |
|---|---------|--------|----------------|
| C1 | Complex Gateway | Already implemented | types.js, svg.js, topology.js |
| C2 | Transaction SubProcess | Already implemented | types.js, svg.js, bpmn-xml.js |
| C3 | Compensation Handling | Partial | isForCompensation emitted, compensation events implemented |
| C4 | Ad-hoc SubProcess | Closed | bpmn-xml.js (`isAdHoc` on a `subProcess` → `bpmn:adHocSubProcess`), import.js and moddle-import.js (back to `isAdHoc`), svg.js (tilde). Not mapped: `ordering`, `completionCondition`, `cancelRemainingInstances` (notice N03) |
| C5 | Event SubProcess (triggeredByEvent) | Closed | bpmn-xml.js (triggeredByEvent attr), import.js (isEventSubProcess extraction) |
| C6 | Non-interrupting Boundary Events | Already implemented | cancelActivity=false |
| C7 | Link Events (name attribute) | Closed | bpmn-xml.js (linkName on linkEventDefinition), import.js (linkName extraction) |
| C8 | Escalation Events | Already implemented | icons.js, bpmn-xml.js |
| C9 | Conditional Events (condition body) | Closed | bpmn-xml.js (condition child element), import.js (conditionExpression extraction) |
| C10 | Multiple Events | Partial — drawn in the SVG only, the XML carries no event definitions (#87) | icons.js (multiple/parallelMultiple) |

### Category E — Import Gaps

| # | Gap | Status | Implementation |
|---|-----|--------|----------------|
| E1 | calledElement on CallActivity | Closed | import.js + bpmn-xml.js |
| E2 | scriptFormat/script on ScriptTask | Closed | import.js + bpmn-xml.js |
| E3 | eventGatewayType/instantiate on EventBasedGateway | Closed | import.js + bpmn-xml.js |
| E4 | isForCompensation read | Closed | import.js |
| E5 | isCollection read | Closed | import.js |
| E6 | Nested Lanes (childLaneSet recursive) | Closed | import.js:parseLanes (recursive), bpmn-xml.js:emitLane (recursive export), Schema: Lane.children |
| E7 | Timer/Conditional/Link event details read | Closed | import.js:detectEventMarkerFull |

### Schema Extensions (input-schema.json)

New optional fields on Node: `calledElement`, `scriptFormat`, `script`, `implementation`, `eventGatewayType`, `instantiate`, `linkName`, `conditionExpression`, `timerExpression` (object), `role` (→ performer/resource, see A11), `system` (no OMG element: generator extension `bg:system` in `extensionElements`, like `decisionRef`). `loopType` and `multiInstance` now accept both string (backward-compatible) and object (with execution details). Lane: `children` (recursive). SingleProcess/Collaboration: `definitions[]` (TopLevelDefinition).

---

## Still Open

- Pragmatics rules P02-P03 (placeholders in rules.js)
- bpmn-moddle as export layer (long-term — replaces bpmn-xml.js template strings, enables Camunda/Zeebe extensions)

## bpmn-moddle Integration (March 2026)

**Phase A: Import Layer — completed**

| Change | File | Details |
|--------|------|---------|
| Dependency | package.json | bpmn-moddle ^10.0.0 (MIT) |
| Adapter | moddle-import.js | moddleParse() + moddleToLogicCore() |
| Async Import | import.js | bpmnToLogicCore() async via moddle, legacy fallback |
| Caller Updates | mcp-bpmn-server.js, http-server.js, prepare-training-data.js | +await |
| Nested Lane Export Fix | bpmn-xml.js | emitLane() recursive with childLaneSet |
| Extension Preservation | moddle-import.js | Unknown attributes in node.extensions.$attrs |
| Schema | input-schema.json | Node.extensions (additionalProperties: true) |
| Tests | pipeline.test.js | +6 tests (moddle vs legacy, extensions, OMG examples, nested lanes) |

**Phase B: Export Layer — planned**

- bpmn-moddle as XML serializer (replaces template strings in bpmn-xml.js)
- camunda-bpmn-moddle + zeebe-bpmn-moddle for Camunda 7/8 extensions
- Full DI fidelity (coordinates directly in moddle object tree)
