# Modelling guide: what to build, and how

Load this when the user's description leaves a modelling choice open — pools vs. lanes, how to show
an IT system, or which BPMN construct fits a situation. The short version lives in `SKILL.md`
("Advise the user"); this file is the full table.

## Contents

- [How to advise](#how-to-advise)
- [Pools, lanes, roles and systems](#pools-lanes-roles-and-systems)
- [Which construct when](#which-construct-when)
- [Naming conventions per language](#naming-conventions-per-language)
- [Long compound names](#long-compound-names)
- [Practical pitfalls](#practical-pitfalls)

## How to advise

Do not just transcribe the text — advise. When the description leaves a modelling choice open,
propose the construct below that fits, say in one line why, and **ask what the diagram is for**
when that decides the choice: a **business** view (who does what, in what order), an
**IT/integration** view (which systems exchange what), or an **audit/compliance** view (who is
responsible, where the evidence is). Each line names the rule that warns when the choice is made
wrongly, where one exists (S = soundness, M = style, P = pragmatics, WF = workflow-net, opt-in;
SC = scenario pipeline, which checks a `decisionRef` against DMN files; see
`references/fachliches-regelwerk.md`).

## Pools, lanes, roles and systems

- **Pools are participants** — organisations or independent parties. Draw **one expanded pool** for
  the process in scope and a **collapsed pool** (`collapsedPools`) for each external party
  (customer, supplier, authority) whose inside is not in scope. Pools talk only through message
  flows, never sequence flows (S09).
- **Lanes are roles or organisational units** (a department, a team) inside one pool: functional names, never people ("Claims
  handler", not "Ms Miller"), **at most 25 characters** (M10). Add lanes only when the text names
  distinct roles; assign nodes with `node.lane` (M09 warns on `lane.nodeIds` alone).
- **IT systems — pick the picture by purpose:**
  - *Business view:* the system is an attribute of the step, not a participant. Use a `serviceTask`
    for an automated step and a `userTask` for a person working in a system; put the system's name
    in the task name or its `documentation` where it matters.
  - *Automated steps at a glance (Signavio style):* a **system lane** per system holding its
    `serviceTask`s. This is a reading convention — a lane formally means responsibility — so say so
    when the diagram is shared.
  - *Interface view:* the system as a **collapsed pool**, connected by message flows from
    `sendTask`/`receiveTask` or message events (S10, S12, S14 police the endpoints).
  - *The system's own flow matters* (an integration you are specifying too): an **expanded pool**
    with its own process, connected by message flows only.
- If the text does not say which view is wanted, **ask** before choosing. Runnable examples of all
  four pictures live in a repository checkout under `docs/roles-and-systems.md` (not part of the
  skill bundle).
- The Logic-Core also has `role` and `system` fields on activities. They change nothing in the
  drawing of a 1.x model, but they are kept: `system` is written as `bg:system`, `role` as the
  activity's performer, and `node bpmn/migrate.js` carries them into a format 2.x model: a `system`
  becomes a catalogue system, which `--view=systeme` draws as a lane; the `role` of an activity in a
  process with lanes becomes its performer, but in a process without lanes migrate drops it and reports
  MG05 (add lanes, or assign performers in the 2.x model). Set `system` on a task when the text names
  the IT system a role works in; set `role` only where no lane already says who performs the step.

## Which construct when

| Choice | Use … when … | Not when … | Warns |
|---|---|---|---|
| Single process vs. collaboration | one `process` (with lanes) when one organisation does the work; `pools` + `messageFlows` when two or more independent participants exchange messages | a "participant" is just another department — that is a lane | S09, M10 |
| Expanded subprocess | `subProcess` with `isExpanded: true` when the inner steps are part of the story and the level stays readable | the parent level would exceed 7–10 nodes — collapse it | S11, P01 |
| Collapsed subprocess | `subProcess` (collapsed) to hide a group of more than 3 logical steps behind one name. Its children are written to the XML but get no diagram interchange, so bpmn.io and the Camunda Modeler show an empty level when you drill into it; generate with `--sub-planes` to fill that level, or set `isExpanded: true` if the reader needs to see them in the main diagram | the steps are the point of the diagram | S11 |
| Call activity | `callActivity` + `calledElement` when the called process is reusable and maintained on its own | the steps belong only to this process — use a subprocess | S15 |
| Event subprocess | `subProcess` + `isEventSubProcess: true` when something can happen at any time inside a scope (error, cancellation, a status request); its start event interrupts the scope unless it carries `isInterrupting: false` | it is tied to one activity — use a boundary event | S11, S15 |
| Transaction | `transaction` when the steps commit or cancel as a unit | ordinary grouping — use a subprocess | — |
| Exclusive gateway (XOR) | exactly one path: name the split as a question, label every outgoing flow, mark one `isDefault` | several paths can be taken together | M02, M04, M08 |
| Inclusive gateway (OR) | one **or more** paths, decided by conditions | the paths exclude each other — XOR reads more clearly | M07 |
| Parallel gateway (AND) | all paths run, no condition; leave it unnamed | any branch is conditional | S05, S06 |
| Event-based gateway | the process waits and the **first event** to arrive decides (reply vs. timeout); follow it with catch events or receive tasks | the decision rests on data already known — use XOR | — |
| Split/join pairing | close every split with a join of the **same type** (`has_join: true`), unless the branches end in separate end events; no implicit merges, no XOR split into an AND join | — | S05, S06, WF02, WF03 |
| Boundary event, interrupting | the activity is **abandoned** when it fires (deadline missed, error); `cancelActivity` omitted or `true` | the activity should go on; its path and the host's exit feeding one AND join | S05, S08, S13 |
| Boundary event, non-interrupting | something extra starts **while** the activity continues (reminder); `cancelActivity: false` | the activity must stop; an AND join that waits for the reminder path | S05, S08, S13 |
| Gateway after a task | the task produces a **normal business outcome** (approved/rejected) | the outcome is an exception that cancels the work — use a boundary event | M02, M04 |
| Error end + error boundary | an error inside a subprocess ends it: `endEvent` with `marker: "error"` inside, an error `boundaryEvent` on the subprocess; reference one `definitions` entry via `errorRef` when there are several | a plain alternative outcome — use a gateway | S13, S16, S17 |
| Timer start event | the process starts on a schedule ("every Monday") | something else triggers it | — |
| Intermediate timer | the flow waits a fixed time ("wait 3 days") | the wait is a deadline on an activity — use a boundary timer | — |
| Boundary timer | a deadline on one activity (interrupting: escalate; non-interrupting: remind) | — | S08, S13 |
| Message events | waiting for or sending a message **is** the step (`intermediateCatchEvent`/`intermediateThrowEvent`, message start/end) | the sending or receiving is work in its own right | S10, S12, S14, S17 |
| Send/receive task | sending or receiving is work someone or something does — a step worth a name and a lane | it is a pure wait — use a message event | S10, S12 |
| Loop marker | one activity repeats until done (`loopType: "standard"`) | several steps repeat — that is a rework loop | S15 |
| Rework loop | a gateway sends the flow **back** to an earlier step ("Documents complete?" → No → request again) | only one task repeats — use the loop marker | M02, M04 |
| Multi-instance | the same activity runs once **per item** (`multiInstance: "parallel"` or `"sequential"`) | it repeats until a condition holds — use the loop marker | S15 |
| User / manual task | `userTask`: a person works with IT support; `manualTask`: a person works without IT | — | M01 |
| Service / script task | `serviceTask`: a system does it automatically; `scriptTask`: the engine runs a script | a person is involved | M01 |
| Business rule task | `businessRuleTask` for a decision by rules; `decisionRef` names the DMN decision (see `references/dmn.md`) | the decision is a human judgement — use a userTask and a gateway | M11; SC02, SC03 |
| Data object / data store | `dataObjectReference` for a document or data passed within one case; `dataStoreReference` for storage that outlives the case (database, archive); connect with `associations` | the data is a message between pools — use a message flow | S10 |
| Text annotation | an open question, a source, a deliberate deviation — anything the flow cannot express | the content is a step or a decision | — |
| Level of detail | 7–10 nodes per level; move groups into subprocesses; keep nesting shallow | — | P01, P02, P03 |
| Happy path first | model the main success path end to end (`isHappyPath: true`), then add exceptions | — | — |

If the user's purpose is unclear, ask rather than pick silently — the same text gives a different
diagram for a business reader than for an integration team.

## Naming conventions per language

Set the top-level `language` of the model (`"de"`, `"en"`, `"en-GB"`) to the language of its labels.
English names need `"language": "en"`: without it M01 is the older `Objekt+Verb` heuristic, which judges them by the German convention.
The naming rules then judge them by that language's convention; without the field M01 is the
older `Objekt+Verb` heuristic and M05 and M06 report nothing. A word list decides, not a grammar:
a correct label the lists do not know is flagged, and the remedy is `BPMN_NAMING` (see the README,
"Naming languages"), not a rewording. Under `en`, `Invoice customer` is flagged because `invoice` is
no verb in the list; `{ "languages": { "en": { "add": { "verbs": ["invoice"] } } } }` fixes it.
To see why a list exists and what it changes, read the `purpose` and `listNotes` at the top of
`references/naming/<language>.json`; they are documentation only, and the overlay has no such fields.

| Element | Rule | `de` (verb last) | `en` (verb first) |
|---|---|---|---|
| Task | M01 | object, then the infinitive: `Antrag prüfen`, `Paket an Paketdienst übergeben`, `Antrag prüfen und freigeben`. Not: `Prüfen`, `Antrag eingegangen`, `Klärung mit Lieferant`, `Rechnung zu zahlen` (a state, not an instruction) | imperative, then the object: `Review application`, `Hand off case`, `Re-check order`, `E-mail customer`. Not: `Check`, `Checking invoice`, `Invoice checked`, `Invoice is checked`, `The invoice`, `Path A`, `Follow-up` |
| Sub-process, call activity | M01 | a topic, not an instruction or a state: `Kommissionierung`, `Prüfung der Unterlagen`. Not: `Antrag geprüft`, `Prüfen` | a topic: `Claims handling`, `Credit check`, `Onboarding`. Not: `Order received`, `Validate` |
| Gateway | M02 | a question: `Vollständig?` | a question: `Complete?` |
| Event | M06 | a state or occurrence: `Antrag eingegangen`, `Plan aktiv`, `Start`. Not an instruction: `Antrag prüfen` | `Application received`, `7 days elapsed`, `Follow-up`. Not an instruction: `Send invoice` |
| Message flow | M05 | the content, not a state: `Bestellung`, `Rechnung zu zahlen`. Not: `Rechnung gesendet`, `Rechnung senden` | `Request for details`, `Pay slip`, `Deploy request`. Not: `Order received`, `Send invoice` |

Behaviours worth knowing:

- Under `de`, a capitalised single infinitive as a sub-process name is a nominalised verb and
  passes (`Verpacken`, `Versenden`, `Kommissionieren`, `Bezahlen`, `Prüfen`); a lower-case one
  (`prüfen`) reads as a task and is flagged, and so is a state form (`Antrag geprüft`).
- Under `en`, a one-word sub-process or call-activity name is flagged only when it is a listed
  verb that is no noun-verb homograph (`Validate`); `Review`, `Audit`, `Support`, `Order`,
  `Archive` are nouns and pass, and so does an unlisted word. A state form (`Order shipped`) is
  flagged. A placeholder in either language (`Step 3`, `Teil 2`: a word, then only numbers) is
  flagged; a plain noun (`Daten`, `Data`) is not. Under `de` a capitalised one-word participle
  (`Geprüft`) is not recognised (known limit).
- Under `en`, M01 flags a task name only on evidence of a wrong form: one word, nothing with a
  letter after the first word (`Step 3`), a label prefix (`SAP: Review invoice`), two words ending in
  a participle (`Invoice checked`), an auxiliary as second word (`Invoice is checked`), a first word
  that is an article, pronoun, preposition, a frequent noun or a placeholder noun (`The invoice`,
  `Customer data`, `Path A`), a gerund (`Checking invoice`), a noun that is also a verb before a state word (`Request pending`), or a participle, state, verb or action noun at the end after a first word known as no verb (`Certificate check`). A first word that is simply not in the
  verb list passes, even when the object could be a verb (`Queue request`), and the model gets one
  hint `H14` naming up to ten such words (a hyphenated word whole: `'Hot-desk'`); if they are verbs
  nothing is wrong, and adding them to `verbs` through `BPMN_NAMING` silences the hint. A shorter
  verb list gives more hints, never more findings. A hyphenated first word whose last part is a verb
  is a verb (`Quality-check part`). Two words ending in a participle are flagged even when the
  first is a verb (`Mark paid`, `Get started`), an error under the strict profile; write the full
  form (`Mark invoice as paid`). M01 misses wrong names whose first word is a verb too or unknown
  (`Credit check`, `Change request` pass without a hint, since `credit` and `change` are listed verbs;
  `Invoice check` passes with hint `H14`).
- Under `en`, M05 does not flag a message flow that ends in a message noun (`Deploy request`, `Sell
  order`) for starting with a verb, unless the verb sends or decides on the message (`Send invoice`,
  `Approve order` are flagged).
- German compounds count for the event markers: `Fristablauf` suggests a timer and `Fehlermeldung`
  an error because the name starts with the keyword. Words that only begin like a keyword are
  listed in `compoundExceptions` and give no marker (`Zeitschrift gelesen`, `Zeitung`, `Zeitarbeit`,
  `Signalwirkung`; also words that measure or set a time or a deadline: `Zeitermittlung`,
  `Wartezeitermittlung`, `Fristverlängerung`, `Fristsetzung`). On an event that may be plain (a
  start event outside an event subprocess; end and intermediate throw events take no timer
  anyway), a keyword that names a duration (`zeit`, `zeiten`, `wartezeit`: list `durationKeywords`)
  at the end of a compound gives a timer only when the name also says the time ran out, with a
  word of `expiryWords` (`Lieferzeit überschritten`, `Lieferzeit-Ablauf`, `Garantiezeit
  ausgelaufen`; `um` and `ab` only as the last word: `Lieferzeit um`, `Lieferzeit läuft ab`);
  `Arbeitszeit erfasst` and `Lieferzeit bestätigt` get no marker and no `H10`, and `H11` reports
  that the inference without a language read a timer there. On an event that needs a trigger (a
  boundary or intermediate catch event, the start event of an event subprocess) the duration word
  alone gives the timer (`Karenzzeit`, `Lieferzeit 5 Tage`), so `Arbeitszeit erfasst` is a timer
  there too. A deadline keyword at the end (`Bearbeitungsfrist`) and a whole or leading keyword
  (`Wartezeit`, `Zeiten`, `Zeitablauf`) give a timer on their own. A word the lists miss is fixed by
  setting `marker` on the event yourself: to the symbol you want, or to `"none"` for a plain event;
  an explicit `marker`, `"none"` included, always wins over the inference.
- The marker of an event without `marker` is inferred from its name only where BPMN allows it:
  `Deadline missed` is a timer on a boundary event and nothing on an end event; `Error raised` is
  an error on an end event and nothing on a start event. Error and escalation are never inferred on a
  start event (a start event inside an ordinary sub-process still gets an inferred marker). Every
  inferred marker is reported as hint `H10`; a name that gave a marker before the language was
  declared and now gives none or another one is `H11`. Either way, set `marker` to the symbol you
  want, or to `"none"` for a plain event (end and intermediate throw events, and start events
  outside an event subprocess; a boundary or intermediate catch event and the start event of an
  event subprocess need a trigger, and S15 reports `"none"` there).
  `"none"` also stops the inference without a declared language.
- A valid tag without word lists (`fr`) skips M01, M05 and M06 (hint `H12`); labels that look like
  another supported language than the declared one give hint `H13` (and then no `H14`).

## Long compound names

A label breaks between words first: a word that fits its line is never cut inside, with or without
a declared `language`. A word wider than its line is broken at a hyphen, at a soft hyphen (U+00AD)
or, when the model declares `"language": "de"` or `"en"`, at a hyphenation point the generator finds
in the text of a task, event, gateway, data object, data store, group, flow label or text annotation
(lane, pool and expanded subprocess titles break between words but get no hyphenation points). The
rule set is small, not a dictionary: it can be wrong at a compound joint, and then a soft hyphen of
your own fixes that word. The break shows a hyphen in the SVG and PNG; the name in the `.bpmn` stays
as you wrote it. A word the break points cannot save is still cut, and H16 names it; a label where
a cut remains is drawn as without a language. So declare the language of the model first (`"language": "de"`).

A soft hyphen in the name still wins: put one where the word may break, for a long compound (German
`Unterlagenanforderung`) `"Unterlagen\u00ADanforderung pr\u00FCfen"` in JSON. It is invisible while
the word fits, shows as a hyphen where the word breaks, and counts as zero width. Without a language
and without a soft hyphen a word wider than its line is cut where the line ends, and hint `H16` names
the label and the word; shortening the word helps as well.

bpmn.io and the Camunda Modeler lay out a name themselves when they open the file, and may still cut
a word there as before; a soft hyphen you wrote helps in them too, the hyphenation of the language
does not (the generator keeps it out of the `.bpmn`).

## Practical pitfalls

Traps that surface when a real process is modelled, each reproduced with 4.1.0 and the unreleased
changes after it. Commands run from `scripts/`: `node bpmn/pipeline.js <input.json> <out>`.

- **A long backward edge can turn the layout around.** When "rework" returns to a step far upstream
  and another gateway lies inside the loop, later steps can land left of the start and flows share
  lines, although `--strict` passes. It showed up where `isHappyPath` did not cover the whole main
  path, for example only the Yes exits, so **mark every flow of the main path first**. Otherwise try
  `--view=schleifen-vorwaerts` (the closing flow may run long), or break the edge with a **link event
  pair**: an `intermediateThrowEvent` where the flow leaves, an `intermediateCatchEvent` with a flow
  to the target, both with `"marker": "link"` and the same `linkName`. A matching pair passes
  `--strict`, but the workflow-net check (next item) does not translate link pairs yet and reports a
  deadlock there by mistake (known limit). A loop with no further gateway inside kept the reading
  direction, unless `isHappyPath` marked the main path with gaps.
- **A backward edge into an AND split deadlocks.** The default run and `--strict` stay silent; the
  workflow-net check (a rule set with `layers.workflow_net`, see `references/cli.md`) reports
  `Deadlock state reachable`. `--view=lint-sauber` does not repair it: it draws a second AND join in
  front. Put an **exclusive merge gateway before the split** and send both edges into it.
- **`--drill-down` drops the roles.** A subprocess cannot have `lanes`; each sub-diagram is one pool
  with a single lane named after the subprocess. For a detail model with roles, write a separate
  Logic-Core. Without `"isExpanded": true` you get `1 parent + 0 subprocess diagram(s)` and exit 0.
- **`--strict` reads subprocesses like the process, collapsed ones too.** A path that breaks off, a step
  nothing leads to, a deadlock, an unlabelled exit: each is a warning there, and `--strict` refuses the
  model. With a start and an end event inside, connect every step and lead every path to an end event, a
  reminder on a boundary event included. This is stricter than BPMN, which lets a step without an incoming
  flow start together with the start event. Without start and end events a collapsed or deeper subprocess
  may begin and end with steps; an expanded one directly in the process needs both. Task names are checked
  inside only if the model declares `language`, so declare it.
- **An ad hoc subprocess (`isAdHoc`) needs no start, no end and no flows.** The `.bpmn` cannot carry
  `isAdHoc` yet (hint H25): after a re-import it is an ordinary subprocess, and an expanded one directly in
  the process is then refused for its missing start and end events. Keep the Logic-Core. `--drill-down`
  cannot draw the diagram of an expanded ad hoc subprocess without start and end: it is left out, and with
  `--strict` the run is refused.
- **`--drill-down --strict` says what `--strict` says.** Both flags together judge the undivided model
  exactly as `--strict` alone does; in addition every diagram of the set must be producible, so an error
  that only the diagram of a subprocess shows (a rule set's own severities included) is exit 1. What else
  a diagram shows, read as a process of its own, is a note on stderr that does not decide the exit code: a
  subprocess name too long for a pool, an ad hoc task without flows. A rule set that raises such a rule to
  ERROR (M10 for the name, S15 for an event subprocess) turns the note into an error of that diagram, and
  with it into exit 1.
- **A message flow from or to a subprocess is a spec warning**, one per flow; `--strict` refuses it.
  Point the flow at a send/receive task, an intermediate message event or a message end event inside,
  or at a collapsed pool. The start event of an ordinary subprocess stays plain, although the warning
  also names a message start event. With `--drill-down`, a flow to a step inside is refused, as the
  parent diagram shows the subprocess closed (the library and MCP `drillDown` say `unknown source` or
  `unknown target`). If an overview needs the flow on the subprocess, treat it as
  an **exception**: run with `--strict` and check that only the accepted warnings are listed, then
  generate without `--strict`. Without it warnings are printed but do not stop the run (errors still
  do), and a `--strict` run can stop before it reaches the diagram findings, so read the whole output
  of both runs, again after every change, and state the exception.
- **Event names give markers.** Without a `language`, words such as "Frist", "Deadline", "message",
  "error" or "cancel" mark **every** event type, so an end event "Order cancelled" gets a cancel
  marker that BPMN allows only in a transaction. Declare `"language"` (keywords of that language,
  legal places only, reported as `H10`) or set `"marker": "none"` on a plain event.
- **IDs take no umlauts, spaces or dots** (`^[a-zA-Z_][a-zA-Z0-9_-]*$`). The schema gate stops the
  run for a node id. In the id of a flow, lane, pool or message flow an umlaut or a space is only a
  serialisation warning, so without `--strict` a broken `.bpmn` is written; a dot passes there. (In
  format 2.x the gate checks the pool id too.) Do not replace umlauts across the whole JSON:
  that hits `name` and `label` too.
- **Message cycles cross a pool (DI05).** With A → B → C → A one flow passes the pool between, in any
  order, and a 1.x model fails `--strict`. First try to get out: merge black-box participants that
  play the same part, or move to format 2.x (`bpmn/migrate.js`, see `references/cli.md`), which
  passes and names the flows in hint `H15`. Otherwise treat it as an exception, as for the subprocess
  above.
- **Associations sit at the top level of the Logic-Core**, next to `pools`; inside a pool the schema
  gate refuses them. An expanded pool name over 25 characters draws M10.
- **Look at the drawing.** `--strict` does not see flows lying on top of each other, and label hints
  (`H16`, `H18`) never fail it. Open the SVG, or add `--png` (optional renderer, see
  `references/cli.md`), after every change.
