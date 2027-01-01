# Round-tripping existing BPMN files

Load this when the user supplies an existing `.bpmn` file — to edit it, re-layout it, or check it
against the rules. For an existing `.dmn` file, see `references/dmn.md` ("Importing a DMN file").

## Workflow

```
existing .bpmn
   ↓  node bpmn/import.js     parse XML → nodes, edges, lanes, pools, message flows, artifacts
Logic-Core JSON
   ↓  amendment flow          you apply the requested changes, ids preserved (SKILL.md)
modified Logic-Core
   ↓  node bpmn/pipeline.js   validate (--strict), lay out, serialise
new .bpmn + .svg
```

Run from `scripts/`:

```bash
node bpmn/import.js existing-diagram.bpmn extracted.json   # file → file
cat existing-diagram.bpmn | node bpmn/import.js - extracted.json
node bpmn/pipeline.js extracted.json redrawn --strict      # re-validate and re-draw
```

Without an output path the Logic-Core is printed to stdout, mixed with status lines — pass an output
path when you want to process the JSON further.

## Diagrams generated from a format 2.x model

The import always yields a **format 1.x** model. A diagram generated from a format 2.x model (it
carries `bg:modelVersion`, `bg:view` and `bg:catalog` on `bpmn:definitions`) is imported with its
formed lanes as ordinary lanes. The result has no assignments and no catalogue references: a step's
system comes back as the system's name (`system`), its data access as one data object or data store
per step and data item, linked by an association, as in a 1.x model. An approval that secures a data
item (`control.secures`, format 2.2) comes back with the steps that write it; an item no other step
writes stays as its id, which the 1.x schema refuses by its path. The same holds beyond 100 000 step ids
or 2 000 000 characters in them per import. The CLI says on stderr what the diagram came from:

```
[N01] Diagram generated from a format 2.0 model. Changes belong in the model. Importing yields a format 1.x model; assignments and catalogue references are lost.
```

- **What rule K01 says about the 2.x model counts**, not what it says about the import, where a lane is the
  performer. An actor in two pools comes back as a lane in each: a finding across pools is lost. View
  `systeme`: roles that share a system lane give a false finding, and the finding on one role in two
  systems is lost. Views `einheiten` and `organigramm`: the roles of one unit give a false finding. An
  approval without `secures` whose steps follow from `dataAccess`: all steps before it count instead.
- **After `[N01]`, do not continue with the imported JSON.** Take the 2.x model and its catalogue,
  apply the change there (compare with the import to see what the user changed in the modeler), and
  generate again with the same view. Re-generating from the import would replace the 2.x model by a
  1.x one with fixed lanes.
- **After `[N02]`** (printed after `[N01]`) the diagram comes from a view that hid steps, for example
  `--view=ueberblick`: the import also lacks the hidden steps. Such a diagram is read-only; never
  generate from its import. After `[N03]`, tell the user which settings of an ad hoc subprocess are lost.
- A modeler that drops the `bg:` attributes on saving also drops the notice; if you know the diagram
  came from a 2.x model, the same applies.

## What is read

Processes, collaborations, lanes (including nested lanes), message flows, collapsed pools, gateways
with their direction, all task and event types with their markers and event-definition details,
boundary events, loop and multi-instance characteristics, subprocesses with their children,
data objects and data stores, text annotations and groups, associations, documentation, default and
conditional flows, top-level message/signal/error/escalation definitions, and the generator's own
extensions (`decisionRef`, `system`, `control`).

A process's `name` is its participant's name (the pool header), else the `name` of the
`bpmn:process`, else the process id. A single process without lanes has no participant, so its name
comes from the process; the generator writes it there for every process.

Native data associations (`dataInputAssociation`, `dataOutputAssociation`) on tasks, subprocesses
and events, at any depth, are read as directed associations: an input from the data object or data
store to the element, an output from the element to it. They follow the plain associations in
`associations`. An input with several sources gives one association per source; the second and later
ones get the id `<id>_2`, `<id>_3`, … (skipping ids already in use). A data association without an
`id` is skipped, and so is a reference to something that is no data object or data store reference
(a property, an input of an `ioSpecification`). Regenerating such a file writes plain directed
associations. A data association where the BPMN schema does not allow one (on a gateway, an input on
a start event, an output on an end event) is not read.

Plain associations are read at every depth: those of the process first, then those an editor keeps
inside a subprocess or transaction (expanded or collapsed), in document order, a container before the
containers it holds. Logic-Core has one `associations` list per model, so a nested one lands there
too; regenerating writes it at the level of its process, with its line in the diagram when the
subprocess is expanded, and reads back the same.

## What to expect

- **Layout is recomputed.** The importer reads semantics, not coordinates; the pipeline lays the
  diagram out again, so a re-drawn file looks different from the original even when nothing in the
  model changed.
- **Vendor extensions are lost on the way back.** Unknown attributes (`camunda:`, `zeebe:` …) are
  kept in the Logic-Core's `node.extensions`, but the writer emits no vendor namespace, so a re-drawn
  file no longer carries them. Tell the user before re-drawing an engine-configured file.
- **Strict run first.** A foreign file often violates style rules the generator enforces (task
  naming, unlabelled gateway branches). Run the pipeline with `--strict`, then tell the user which
  findings come from the original model before you change anything — fixing them is an amendment
  the user should agree to.
