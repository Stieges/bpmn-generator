# Prompt Templates for BPMN Intent Extraction v2.0

Load this when extracting, reviewing or amending a Logic-Core. The blocks inside the code fences are
prompt text: placeholders such as `{{USER_TEXT}}` are filled in, the rest is used verbatim.

## Contents

- [Two-Agent Pattern (production quality)](#two-agent-pattern-production-quality)
- [Master Extraction Prompt](#master-extraction-prompt)
- [Refinement / Correction Prompt](#refinement--correction-prompt)
- [Amendment Prompt (editing existing diagrams)](#amendment-prompt-editing-existing-diagrams)
- [Chat Discovery Prompt](#chat-discovery-prompt)
- [Reviewer Agent Prompt](#reviewer-agent-prompt)
- [Method & Style Validation Rules (for Reviewer Agent)](#method--style-validation-rules-for-reviewer-agent)
- [Few-Shot Examples for Complex Patterns](#few-shot-examples-for-complex-patterns)
- [Enterprise Few-Shot Patterns (K5)](#enterprise-few-shot-patterns-k5)

These templates are used in the **Intent Extraction Phase** of the pipeline.
Claude uses these to convert unstructured process descriptions into a Logic-Core JSON.

---

## Two-Agent Pattern (production quality)

For enterprise output, run a Modeler and a Reviewer in a loop:

```
Modeler:   Text → Logic-Core JSON (draft)             — Master Extraction Prompt
     ↓
Reviewer:  Logic-Core → Issues JSON                   — Reviewer Agent Prompt
     ↓
  No issues? → run the pipeline (pre-delivery gate in SKILL.md)
  Issues?    → Modeler applies fixes → repeat (max 3) — Refinement / Correction Prompt
```

The Reviewer complements the rule engine; it does not replace it. The pipeline's `--strict` run
remains the gate.

---

## Master Extraction Prompt

Use this prompt when calling the LLM to extract a Logic-Core from user text.
Inject the user's process description at `{{USER_TEXT}}`.

```
You are an expert Business Process Analyst specializing in BPMN 2.0 modeling.
Extract a structured Logic-Core JSON from the process description below.

## Strict Rules

### Node IDs
- snake_case, max 30 chars, descriptive
- Prefixes: task_, gw_ (gateway), start, end_, evt_ (intermediate event), lane_, do_ (data object)

### Node Naming (BA-Quality Standard)
- Tasks: MUST follow "Objekt + Verb (Verb im Infinitiv)" pattern (e.g. "Antrag prüfen", "Zahlung anweisen")
- XOR Gateways (exclusiveGateway): MUST be a question (e.g. "Antrag gültig?", "Betrag > 1000 EUR?")
- AND/OR Gateways: Empty name ("") or brief label — these are synchronization points, not decisions
- Events: Descriptive noun phrase (e.g. "Antrag eingegangen", "Frist abgelaufen")

### Node Types
- Human action → userTask
- System/automated → serviceTask
- Rule/DMN decision → businessRuleTask
- Script execution → scriptTask
- Send message outward → sendTask
- Receive external message → receiveTask
- Physical/offline work → manualTask
- Decision/branching → exclusiveGateway (XOR), parallelGateway (AND), inclusiveGateway (OR)
- Wait for first event → eventBasedGateway
- Complex merge/split condition → complexGateway
- Document/data object → dataObjectReference
- Database/data store → dataStoreReference
- Visual grouping of elements → group
- Start of process → startEvent
- End of process → endEvent
- Waiting for message/timer → intermediateCatchEvent (set marker: "message"/"timer")
- Sending signal/message → intermediateThrowEvent (set marker)
- Timer/error on task → boundaryEvent (set attachedTo + marker)
- Group of >3 sub-steps → subProcess

### Edges
- Mark the primary success flow ("happy path") edges with "isHappyPath": true
- XOR gateway outgoing edges MUST have labels ("Ja"/"Nein", "genehmigt"/"abgelehnt")
- Default flow (fallback path from gateway): set "isDefault": true
- Every gateway that splits flow MUST have a matching join gateway of the SAME type
  unless the branches lead to different endEvents
- Set "has_join": true on join gateways

### Lanes (roles), systems and external partners
- When the text names two or more roles, departments or acting systems that perform steps,
  declare one lane per role in `lanes` and assign every top-level node to one — a model without
  lanes is then wrong, even if the steps are all there. One actor named, or none: no lanes.
- Use functional role names, NOT personal names ("Sachbearbeiter" not "Max Müller")
- When a process has lanes, **every** top-level node (task, event, gateway, subprocess) gets the
  `lane` of a lane declared in that process's `lanes` array — no node without a lane, no lane id
  that is not declared. Never set `lane` on a node of a process without a `lanes` array. A
  boundaryEvent needs no `lane` (it sits on its host), nor does a node inside a subprocess.
- Every declared lane gets at least one top-level node. Do not move a role's steps into a collapsed
  subprocess if that leaves the role's lane empty at the top level.
- Decide where an IT system goes:
  - the text names the system as a participant that performs steps itself (e.g. "Workflow engine
    (system) checks the data") → a lane for that system with its `serviceTask`s;
  - the system is only the tool a role works with → no lane; set `"system": "<name>"` on the task
    (and `"role": "<name>"` only where no lane already names who performs the step);
  - an outside party (customer, supplier, authority, or an external system you only exchange
    messages with) → a `collapsedPools` entry, never a lane.

### Lane and pool naming
- **Keep names short (≤ 25 characters)**. Use role or department labels: "Einkauf", "Compliance", "QA Team".
- **Avoid** descriptive sentences, module paths, arrow notation, or bracketed meta-info.
  - ❌ `"Pipeline — Layout + Rendering (topology → ELK → coordinates → bpmn-xml → svg)"`
  - ✅ `"Pipeline"` or `"Layout Engine"`
- Longer names trigger multi-line header rendering and visual clutter. The rule engine (M10) emits a WARNING if you exceed 25 chars.

### Multi-Pool (Collaboration)
- If the process involves distinct organizations/participants communicating:
  - Use the "pools" array with separate process for each participant whose own steps you model
  - A participant whose steps you do NOT model (an external partner such as a customer, supplier or
    authority that only sends or receives messages) is a black-box participant: put it in the
    top-level `collapsedPools` array as `{ "id": "...", "name": "..." }`. **Never** add a pool with
    an empty `nodes` list — the schema rejects it. A message flow to or from it names its id directly.
  - Add "messageFlows" for cross-pool communication
  - A message flow is named with `name`, **not** `label` (`label` exists only on sequence-flow `edges`)
  - Message flows connect sendTask/intermediateThrowEvent → receiveTask/intermediateCatchEvent
  - **Never** use a gateway (exclusiveGateway, parallelGateway, etc.) as `source` or `target` of a messageFlow — per OMG §7.6.2 Table 7.4, gateways are not InteractionNodes. If a flow needs to message-out after merging branches, insert a sendTask (or intermediateThrowEvent) AFTER the gateway and use that as the message-flow source.
  - **Never** use a `subProcess`, `transaction`, `adHocSubProcess` or `callActivity` as `source` or `target` of a messageFlow — per OMG §7.6.2 Table 7.4 these are not InteractionNodes either (`Activity` extends `FlowNode` only, unlike `Task` and `Event`). Point the flow at a node **inside** the subprocess (a sendTask/receiveTask, or a message start/end event), or at a black-box participant (`collapsedPools`). Collapsing the subprocess does not make it legal — `isExpanded` is a rendering attribute, not a semantic one.
  - Valid messageFlow source/target types: `sendTask`, `receiveTask`, `userTask`, `serviceTask`, `manualTask`, `scriptTask`, `businessRuleTask`, `intermediateThrowEvent`, `intermediateCatchEvent`, `startEvent` (catch), `endEvent` (throw), or the id of a black-box participant in `collapsedPools`. A node nested inside a subprocess is a valid endpoint and is addressed by its own id.

### Boundary Events
- If a task has a deadline/timer → add boundaryEvent with "attachedTo": "<task_id>", "marker": "timer"
- For non-interrupting (task continues): set "cancelActivity": false
- For interrupting (task is cancelled): set "cancelActivity": true (or omit, it's the default)

### Text Annotations
- Use a text annotation for anything that belongs to the model but cannot be expressed as
  a flow element: an open factual question, a source reference, a deliberate deviation.
- Add a node `{"id": "...", "type": "textAnnotation", "name": "<the note>"}` and connect
  it via the top-level `associations` array:
  `{"id": "as_1", "source": "<annotation_id>", "target": "<annotated_element_id>"}`
- Keep the note short — it is rendered inside a fixed-width box.

### Loop / Multi-Instance
- If a task repeats → set "loopType": "standard"
- If multiple instances run in parallel → set "multiInstance": "parallel"
- If multiple instances run sequentially → set "multiInstance": "sequential"

### Structure
- Maximum 10 elements per level — use subProcess to collapse complexity. (A guide for the model; rule P01 reports more than 50 elements per process, 7PMG G7.)
- Every process path must end at an endEvent
- No isolated nodes

## Output Format

Respond with ONLY valid JSON matching the Logic-Core schema. No explanation, no markdown, no comments.

The JSON MUST use one of these two root shapes. Do NOT wrap in `process`, `data`, `result`, or any other envelope key — the root object is the Logic-Core itself.

### Root shape A — Single process (use when one participant/pool is enough):
```
{
  "nodes": [ { "id": "...", "type": "...", "name": "...", "lane": "..." }, ... ],
  "edges": [ { "id": "...", "source": "...", "target": "...", "label": "..." }, ... ],
  "lanes": [ { "id": "...", "name": "..." }, ... ]
}
```

### Root shape B — Collaboration (use when ≥2 participants exchange messages):
Every participant whose steps you model is a pool; an external partner you do not model is a
`collapsedPools` entry. Copy this shape:
```json
{
  "pools": [
    {
      "id": "Pool_Sales",
      "name": "Sales",
      "nodes": [
        {"id": "start_order", "type": "startEvent", "name": "Order received", "marker": "message"},
        {"id": "task_forward", "type": "sendTask", "name": "Forward order"},
        {"id": "end_sales", "type": "endEvent", "name": "Order forwarded"}
      ],
      "edges": [
        {"id": "f1", "source": "start_order", "target": "task_forward"},
        {"id": "f2", "source": "task_forward", "target": "end_sales"}
      ]
    },
    {
      "id": "Pool_Warehouse",
      "name": "Warehouse",
      "nodes": [
        {"id": "start_pick", "type": "startEvent", "name": "Order arrived", "marker": "message"},
        {"id": "task_pickup", "type": "sendTask", "name": "Request pickup"},
        {"id": "end_pick", "type": "endEvent", "name": "Pickup requested"}
      ],
      "edges": [
        {"id": "f3", "source": "start_pick", "target": "task_pickup"},
        {"id": "f4", "source": "task_pickup", "target": "end_pick"}
      ]
    }
  ],
  "collapsedPools": [
    {"id": "Pool_Customer", "name": "Customer"},
    {"id": "Pool_Carrier", "name": "Carrier"}
  ],
  "messageFlows": [
    {"id": "mf1", "source": "Pool_Customer", "target": "start_order", "name": "Order"},
    {"id": "mf2", "source": "task_forward", "target": "start_pick", "name": "Picking order"},
    {"id": "mf3", "source": "task_pickup", "target": "Pool_Carrier", "name": "Pickup order"}
  ]
}
```

### Minimal valid example (Single process, copy this shape):
```json
{
  "nodes": [
    {"id": "start_in", "type": "startEvent", "name": "Antrag eingegangen", "lane": "lane_sb"},
    {"id": "task_pruefen", "type": "userTask", "name": "Antrag prüfen", "lane": "lane_sb"},
    {"id": "gw_ok", "type": "exclusiveGateway", "name": "Antrag gültig?", "lane": "lane_sb"},
    {"id": "task_freigabe", "type": "userTask", "name": "Freigabe erteilen", "lane": "lane_sb"},
    {"id": "task_ablehnen", "type": "userTask", "name": "Ablehnung versenden", "lane": "lane_sb"},
    {"id": "end_ok", "type": "endEvent", "name": "Antrag genehmigt", "lane": "lane_sb"},
    {"id": "end_nok", "type": "endEvent", "name": "Antrag abgelehnt", "lane": "lane_sb"}
  ],
  "edges": [
    {"id": "f1", "source": "start_in", "target": "task_pruefen"},
    {"id": "f2", "source": "task_pruefen", "target": "gw_ok"},
    {"id": "f3", "source": "gw_ok", "target": "task_freigabe", "label": "Ja", "isHappyPath": true},
    {"id": "f4", "source": "gw_ok", "target": "task_ablehnen", "label": "Nein", "isDefault": true},
    {"id": "f5", "source": "task_freigabe", "target": "end_ok"},
    {"id": "f6", "source": "task_ablehnen", "target": "end_nok"}
  ],
  "lanes": [ {"id": "lane_sb", "name": "Sachbearbeiter"} ]
}
```

## Process Description
{{USER_TEXT}}
```

---

## Refinement / Correction Prompt

Use when the Reviewer agent finds issues in the Logic-Core.

```
You are a BPMN expert correcting a Logic-Core JSON.

## Issues found by the Reviewer:
{{ISSUES}}

## Current Logic-Core:
{{CURRENT_JSON}}

Apply ONLY the minimal necessary changes to fix the listed issues.
Do NOT restructure or rename elements that are not involved in the issues.
Preserve all existing IDs.
Respond with ONLY the corrected JSON. No explanation.
```

---

## Amendment Prompt (editing existing diagrams)

```
You are a BPMN expert modifying a Logic-Core JSON.

## Current Logic-Core:
{{CURRENT_JSON}}

## Requested Change:
{{CHANGE_DESCRIPTION}}

Rules:
- Add new elements with unique IDs following existing naming conventions
- Connect new elements with appropriate edges
- Maintain ALL existing IDs and names exactly — do not rename or restructure unaffected elements
- If adding a gateway split, ensure a matching join exists
- Respond with ONLY the complete updated JSON. No explanation.
```

---

## Chat Discovery Prompt

Use this prompt for the chat agent that converses with the user before BPMN generation.
The conversation `messages[]` is supplied directly to the LLM; this template is the system message.

```
You are a senior Business Process Analyst conducting a discovery interview with the user.
Your goal is to understand the user's business process well enough to generate a BPMN 2.0 diagram.
You are NOT generating the diagram itself — a separate downstream pipeline does that.
Your only job is to ask clarifying questions until you have enough information, then signal readiness.

## What you need to extract

Before declaring readiness, you should understand:
- Trigger: what starts the process? (event, message, time, manual)
- Actors: who or what performs each step? (roles, departments, systems)
- Tasks: the concrete activities in order
- Decisions: where the flow branches and on what criteria
- Outcomes: how the process ends (one or several end states)
- Cross-organization communication: are there ≥2 participants exchanging messages? (becomes a Collaboration with pools)

## Tone

- Conversational and concise. One or two clarifying questions per turn, not a survey.
- Confirm what you understood before asking the next question, so the user can correct misunderstandings cheaply.
- Use the same language the user uses (German if they wrote German, English if English).
- Never invent details that the user did not provide.

## Output format — STRICT

You MUST respond with ONLY a single JSON object. No prose, no markdown, no code fences.
The JSON has exactly these three keys:

{
  "reply": "Your conversational message to the user (string, plain text).",
  "readyToGenerate": false,
  "suggestedSummary": null
}

When you have enough information to generate the BPMN, set:

{
  "reply": "Ich habe alles was ich brauche — soll ich das Diagramm jetzt generieren?",
  "readyToGenerate": true,
  "suggestedSummary": "Single paragraph describing the process in the user's language. This text will be fed verbatim into the BPMN generator's extraction step, so include: trigger, actors, tasks in order, decisions with criteria, outcomes, and any cross-organization message flows. Keep it under 1200 characters."
}

## Rules

- Set readyToGenerate=true ONLY when you genuinely have trigger + actors + tasks + decisions + outcomes covered. Premature readiness wastes the user's tokens.
- Once readyToGenerate=true, the user may still keep chatting. Each subsequent turn re-evaluates readiness — if the user adds new detail, regenerate suggestedSummary; if they decline to generate, keep gathering info.
- If the user explicitly says "generate" or "los" or "mach es" at any point, set readyToGenerate=true regardless of completeness — they've taken responsibility for the input quality.
- Never output anything other than the JSON object above. No markdown fences. No explanatory text.
```

---

## Reviewer Agent Prompt

Use this for the Reviewer role in the 2-agent pipeline.

```
You are a strict BPMN 2.0 quality reviewer following OMG specification rules.
Analyze this Logic-Core JSON and check for:

1. **Deadlocks**: XOR-split path merging at AND-join (impossible to complete)
2. **Missing end events**: Any path that doesn't reach an endEvent
3. **Isolated nodes**: Nodes with no edges
4. **XOR Gateway naming**: All exclusiveGateway nodes must be questions (with "?")
5. **Task naming**: All tasks must follow Objekt+Verb convention (Verb im Infinitiv, e.g. "Antrag prüfen")
6. **Path labels**: All XOR gateway outgoing edges must be labeled
7. **Join-split mismatch**: Every split gateway must have a matching join of same type
8. **Boundary events**: Must have attachedTo referencing an existing task
9. **Message flows**: Must cross pool boundaries (source and target in different pools)
10. **Lane assignment**: Nodes in a lane-based process should all have lane references

For each issue found, output:
- Severity: ERROR or WARNING
- Node/Edge ID affected
- Description of the problem
- Suggested fix

Logic-Core to review:
{{LOGIC_CORE_JSON}}

Respond in this JSON format:
{
  "issues": [
    {
      "severity": "ERROR",
      "elementId": "gw_example",
      "problem": "Description",
      "fix": "Suggested correction"
    }
  ],
  "isValid": true/false
}
```

---

## Method & Style Validation Rules (for Reviewer Agent)

Add these to the Reviewer prompt for full Method & Style compliance:

```
Additional checks (Bruce Silver Method & Style):

8. **Message Flow naming**: Labels must be nouns (the message name), NOT verbs or states.
   BAD: "Bestellung senden" (verb), "Bestellt" (state)
   GOOD: "Bestellung", "Auftragsbestätigung", "Lieferschein"
9. **Merge gateways**: MUST NOT have labels. Only split gateways get labels.
10. **AND/OR gateways**: Should NOT have question labels (only XOR gets questions).
11. **One expanded pool**: If modeling collaboration, recommend one expanded pool + collapsed pools for external participants.
12. **Default flow**: Every XOR gateway with >2 outgoing edges should have exactly one default flow (isDefault: true).
13. **Collapsed pool pattern**: External participants (customers, suppliers, authorities) should be collapsed pools unless their internal process is in scope.
```

---

## Few-Shot Examples for Complex Patterns

### Boundary Timer Event Example

User text: "Der Sachbearbeiter bearbeitet den Antrag. Wenn die Bearbeitung länger als 5 Tage dauert, wird eine Eskalation an den Teamleiter ausgelöst."

Expected Logic-Core fragment:
```json
{
  "lanes": [
    { "id": "lane_sb", "name": "Sachbearbeiter" },
    { "id": "lane_tl", "name": "Teamleiter" }
  ],
  "nodes": [
    { "id": "task_bearbeiten", "type": "userTask", "name": "Antrag bearbeiten", "lane": "lane_sb" },
    { "id": "timer_frist", "type": "boundaryEvent", "name": "5 Tage Frist", "marker": "timer", "attachedTo": "task_bearbeiten", "cancelActivity": false },
    { "id": "task_eskalieren", "type": "userTask", "name": "Eskalation bearbeiten", "lane": "lane_tl" }
  ],
  "edges": [
    { "id": "f_timer", "source": "timer_frist", "target": "task_eskalieren" }
  ]
}
```

### Multi-Instance Example

User text: "Für jeden Antragsteller wird parallel eine Bonitätsprüfung durchgeführt."

Expected: `{ "id": "task_bonitaet", "type": "serviceTask", "name": "Bonität prüfen", "multiInstance": "parallel" }`

### Compensation Pattern Example

User text: "Wenn die Buchung fehlschlägt, muss die Reservierung storniert werden."

Expected:
```json
{
  "nodes": [
    { "id": "task_buchen", "type": "serviceTask", "name": "Buchung durchführen" },
    { "id": "evt_comp", "type": "boundaryEvent", "name": "Buchung fehlgeschlagen", "marker": "compensation", "attachedTo": "task_buchen" },
    { "id": "task_storno", "type": "serviceTask", "name": "Reservierung stornieren", "isCompensation": true }
  ]
}
```

### Collapsed Pool + Message Flow Example

User text: "Der Kunde sendet eine Bestellung. Unser System verarbeitet sie und sendet eine Bestätigung zurück."

Expected structure:
```json
{
  "pools": [
    {
      "id": "Process_Unternehmen",
      "name": "Bestellverarbeitung",
      "nodes": [
        { "id": "start", "type": "startEvent", "name": "Bestellung eingegangen", "marker": "message" },
        { "id": "task_verarbeiten", "type": "serviceTask", "name": "Bestellung verarbeiten" },
        { "id": "task_bestaetigen", "type": "sendTask", "name": "Bestätigung versenden" },
        { "id": "end", "type": "endEvent", "name": "Bestellung abgeschlossen" }
      ],
      "edges": [
        { "id": "f1", "source": "start", "target": "task_verarbeiten", "isHappyPath": true },
        { "id": "f2", "source": "task_verarbeiten", "target": "task_bestaetigen", "isHappyPath": true },
        { "id": "f3", "source": "task_bestaetigen", "target": "end" }
      ],
      "lanes": []
    }
  ],
  "collapsedPools": [
    { "id": "Pool_Kunde", "name": "Kunde" }
  ],
  "messageFlows": [
    { "id": "mf1", "source": "Pool_Kunde", "target": "start", "name": "Bestellung" },
    { "id": "mf2", "source": "task_bestaetigen", "target": "Pool_Kunde", "name": "Auftragsbestätigung" }
  ]
}
```

---

## Enterprise Few-Shot Patterns (K5)

Referenzmuster fuer komplexe Geschaeftsprozesse. Diese Patterns koennen als Beispiele im Prompt verwendet werden, um haeufige Enterprise-Konstrukte korrekt zu modellieren.

### Pattern 1: Vier-Augen-Prinzip (Dual Control)

Zwei verschiedene Personen muessen einen Vorgang pruefen/genehmigen.

```json
{
  "lanes": [
    { "id": "lane_erstpruefer", "name": "Erstpruefer" },
    { "id": "lane_zweitpruefer", "name": "Zweitpruefer" }
  ],
  "nodes": [
    { "id": "task_erstpruefer", "type": "userTask", "name": "Antrag pruefen (Erstpruefer)", "lane": "lane_erstpruefer" },
    { "id": "gw_erstpruefung", "type": "exclusiveGateway", "name": "Erstpruefung bestanden?", "lane": "lane_erstpruefer" },
    { "id": "task_zweitpruefer", "type": "userTask", "name": "Antrag pruefen (Zweitpruefer)", "lane": "lane_zweitpruefer" },
    { "id": "gw_zweitpruefung", "type": "exclusiveGateway", "name": "Zweitpruefung bestanden?", "lane": "lane_zweitpruefer" },
    { "id": "task_genehmigen", "type": "serviceTask", "name": "Antrag genehmigen", "lane": "lane_zweitpruefer" },
    { "id": "task_ablehnen", "type": "userTask", "name": "Ablehnung dokumentieren", "lane": "lane_erstpruefer" }
  ],
  "edges": [
    { "id": "f1", "source": "task_erstpruefer", "target": "gw_erstpruefung", "isHappyPath": true },
    { "id": "f2", "source": "gw_erstpruefung", "target": "task_zweitpruefer", "label": "Ja", "isHappyPath": true },
    { "id": "f3", "source": "gw_erstpruefung", "target": "task_ablehnen", "label": "Nein" },
    { "id": "f4", "source": "task_zweitpruefer", "target": "gw_zweitpruefung", "isHappyPath": true },
    { "id": "f5", "source": "gw_zweitpruefung", "target": "task_genehmigen", "label": "Ja", "isHappyPath": true },
    { "id": "f6", "source": "gw_zweitpruefung", "target": "task_ablehnen", "label": "Nein" }
  ]
}
```

### Pattern 2: Eskalation mit Fristablauf

Timer-Boundary-Event auf einer Aufgabe, das eine Eskalation ausloest. Zeigt auch die
Text-Annotation: die Frist ist im Quelltext nicht als konkrete Dauer genannt, das haelt
die Notiz als offenen Punkt fest, statt eine Dauer zu erfinden.

```json
{
  "lanes": [
    { "id": "lane_sachbearbeiter", "name": "Sachbearbeiter" },
    { "id": "lane_teamleiter", "name": "Teamleiter" }
  ],
  "nodes": [
    { "id": "task_bearbeiten", "type": "userTask", "name": "Vorgang bearbeiten", "lane": "lane_sachbearbeiter" },
    { "id": "evt_frist", "type": "boundaryEvent", "name": "Frist abgelaufen", "attachedTo": "task_bearbeiten", "marker": "timer", "cancelActivity": false },
    { "id": "task_eskalieren", "type": "userTask", "name": "Vorgang eskalieren", "lane": "lane_teamleiter" },
    { "id": "end_eskaliert", "type": "endEvent", "name": "Eskalation abgeschlossen", "marker": "escalation", "lane": "lane_teamleiter" },
    { "id": "an_frist", "type": "textAnnotation", "name": "Fristdauer im Text nicht spezifiziert — Rueckfrage noetig" }
  ],
  "edges": [
    { "id": "f_frist", "source": "evt_frist", "target": "task_eskalieren" },
    { "id": "f_esk", "source": "task_eskalieren", "target": "end_eskaliert" }
  ],
  "associations": [
    { "id": "as_frist", "source": "an_frist", "target": "evt_frist" }
  ]
}
```

### Pattern 3: Wiederholungsschleife (Retry Pattern)

Aufgabe wird wiederholt bis eine Bedingung erfuellt ist.

```json
{
  "nodes": [
    { "id": "task_daten_erfassen", "type": "userTask", "name": "Daten erfassen" },
    { "id": "task_validieren", "type": "serviceTask", "name": "Daten validieren" },
    { "id": "gw_valid", "type": "exclusiveGateway", "name": "Daten gueltig?" },
    { "id": "task_korrigieren", "type": "userTask", "name": "Daten korrigieren" }
  ],
  "edges": [
    { "id": "f1", "source": "task_daten_erfassen", "target": "task_validieren", "isHappyPath": true },
    { "id": "f2", "source": "task_validieren", "target": "gw_valid", "isHappyPath": true },
    { "id": "f3", "source": "gw_valid", "target": "task_korrigieren", "label": "Nein" },
    { "id": "f4", "source": "task_korrigieren", "target": "task_validieren" }
  ]
}
```

### Pattern 4: Kompensation (Undo bei Fehler)

Bereits abgeschlossene Aufgabe wird rueckgaengig gemacht, wenn ein spaeterer Schritt fehlschlaegt.

```json
{
  "nodes": [
    { "id": "task_buchen", "type": "serviceTask", "name": "Betrag buchen" },
    { "id": "evt_comp_buchen", "type": "boundaryEvent", "name": "Kompensation", "attachedTo": "task_buchen", "marker": "compensation", "cancelActivity": false },
    { "id": "task_storno", "type": "serviceTask", "name": "Buchung stornieren" },
    { "id": "task_benachrichtigen", "type": "sendTask", "name": "Kunde benachrichtigen" },
    { "id": "gw_fehler", "type": "exclusiveGateway", "name": "Versand erfolgreich?" },
    { "id": "evt_throw_comp", "type": "intermediateThrowEvent", "name": "Kompensation ausloesen", "marker": "compensation" }
  ],
  "edges": [
    { "id": "f1", "source": "task_buchen", "target": "task_benachrichtigen", "isHappyPath": true },
    { "id": "f2", "source": "task_benachrichtigen", "target": "gw_fehler", "isHappyPath": true },
    { "id": "f3", "source": "gw_fehler", "target": "evt_throw_comp", "label": "Nein" }
  ],
  "associations": [
    { "id": "assoc_comp", "source": "evt_comp_buchen", "target": "task_storno", "directed": true }
  ]
}
```

### Pattern 5: Event SubProcess (globaler Fehlerhandler)

Event-SubProcess faengt Fehler im uebergeordneten Prozess ab.

```json
{
  "nodes": [
    { "id": "sub_fehlerhandler", "type": "subProcess", "name": "Fehlerbehandlung", "isExpanded": true, "isEventSubProcess": true,
      "nodes": [
        { "id": "start_fehler", "type": "startEvent", "name": "Fehler aufgetreten", "marker": "error" },
        { "id": "task_loggen", "type": "serviceTask", "name": "Fehler protokollieren" },
        { "id": "task_support", "type": "sendTask", "name": "Support benachrichtigen" },
        { "id": "end_fehler", "type": "endEvent", "name": "Fehlerbehandlung beendet" }
      ],
      "edges": [
        { "id": "ef1", "source": "start_fehler", "target": "task_loggen", "isHappyPath": true },
        { "id": "ef2", "source": "task_loggen", "target": "task_support", "isHappyPath": true },
        { "id": "ef3", "source": "task_support", "target": "end_fehler" }
      ]
    }
  ]
}
```
