/**
 * BPMN 2.0 XML Generation via bpmn-moddle
 * Uses bpmn-moddle's typed CMOF object model + toXML() for OMG-compliant serialization.
 * Replaces the legacy string-concatenation approach.
 *
 * Signature: generateBpmnXml(lc, coordMap) → Promise<string>
 */

import { BpmnModdle } from 'bpmn-moddle';
import {
  isGateway, isBoundaryEvent, isBpmnArtifact, isEvent,
  OMG_NODE_FIELD_SCOPE, nodeFieldSpec, matchesFieldType, bpmnXmlTagOf,
  EVENT_DEFINITION_BY_MARKER, FLOW_NODE_TYPES,
  resolveDefinitionRef, writesIsInterrupting } from './types.js';

import { LANE_HEADER_W } from './constants.js';
import { rn, EXTENSION_NS, EXTENSION_PREFIX } from '../shared/utils.js';
import { languageTag } from './naming/index.js';
import { inferGatewayDirections, assignEdgeIds, withProcessId, resolveFlowSemantics } from './topology.js';
import { resolvedMarkerOf } from './icons.js';
import { MARKER_NONE } from './naming/markers.js';
import { controlAttributes } from './control-xml.js';
import { edgeLabelBox, labelBounds } from './coordinates.js';
import { idMap } from '../shared/id-map.js';
import { readWithModdle } from '../shared/moddle-read.js';

const moddle = new BpmnModdle();

/**
 * May `node` carry `field`, with the value it actually holds?
 *
 * The single question every table-guarded write site asks, so that "guarded by the table" means one
 * thing across all of them. The rows whose write site calls this are exactly the ones whose
 * `enforcedBy` is `'table'` or `'convention'` — the two values that mean "`allowed` is consulted
 * here". The split between them is about which RULE reports the drop, not about whether it happens:
 * `'table'` rows are S15's (the scope is OMG's), the single `'convention'` row is M11's (the scope
 * is our own published contract). Either way the serialiser and the reporting rule read one table,
 * which is what keeps them from disagreeing about which fields are legal where.
 *
 * Throws on an unknown field rather than returning `true`: a mistyped name here would silently
 * remove a guard, which is the failure mode this whole table exists to end.
 */
function fieldAllowedOn(node, field) {
  const spec = nodeFieldSpec(field);
  if (!spec) throw new Error(`bpmn-xml.js: no OMG_NODE_FIELD_SCOPE row for "${field}"`);
  return spec.allowed.has(node.type) && matchesFieldType(node[field], spec.type);
}

/**
 * Return the effective lane-header strip width for a pool, preferring
 * any dynamic value computed by visual-refinement over the default.
 * Falls back to '_singlePool' if the requested key isn't in poolCoords,
 * mirroring the lookup pattern in visual-refinement.js.
 */
function laneHeaderW(poolCoords, poolKey) {
  return poolCoords?.[poolKey]?.laneHeaderWidth
      ?? poolCoords?.['_singlePool']?.laneHeaderWidth
      ?? LANE_HEADER_W;
}

/** Helper: create a moddle element with shorthand */
/**
 * The `<bg:derived>` marker of an element a view derived (derivations.js): a join gateway carries
 * `joinGateway`, a join split off a mixed gateway `mixedGatewayJoin`, the onward flow of either
 * `joinGatewayFlow`. Only an element with `_derived` gets one, so
 * without a view the XML gains nothing.
 */
function derivedMarker(value) {
  return moddle.createAny(`${EXTENSION_PREFIX}:derived`, EXTENSION_NS, { $body: value });
}

/** `attrs.extensionElements` holding the derived marker, when `edge` is a derived flow. */
function markDerivedFlow(edge, attrs) {
  if (edge._derived) attrs.extensionElements = create('bpmn:ExtensionElements', { values: [derivedMarker(edge._derived)] });
}

function create(type, attrs = {}) {
  return moddle.create(type, attrs);
}

/**
 * The identity attributes for a node, with the label routed to whichever field
 * the element's BPMN class actually has.
 *
 * Logic-Core carries every label in `name`, which is right for Logic-Core — one
 * field for "the caption". BPMN is not that uniform: Artifacts extend BaseElement,
 * which declares only `id`, so `name` is illegal on them (OMG Semantic.xsd;
 * bpmn-moddle's descriptor agrees). moddle does not reject the unknown attribute,
 * it parks it in $attrs and writes it straight back out — so the mistake costs no
 * error at write time and shows up only as an empty annotation in the modeller.
 *
 * Translating here, in ONE place used by both the top-level and the subprocess-child
 * path, is deliberate: the two call sites carried the same literal before, which is
 * how the defect reached both.
 */
function buildNodeAttrs(node) {
  if (node.type === 'textAnnotation') {
    // `text` has no isAttr in the descriptor → serialises as a <bpmn:text> child.
    return { id: node.id, text: node.name || '' };
  }
  if (node.type === 'group') {
    // The label lives in a CategoryValue the group points at; wired up by the
    // caller, which owns the definitions-level rootElements.
    return { id: node.id };
  }
  return { id: node.id, name: node.name || '' };
}

/**
 * A Group's label is not on the Group: it sits in a CategoryValue held by a
 * Category, which is a rootElement, and the Group references it. Returns the
 * CategoryValue to point `categoryValueRef` at, plus the Category to publish.
 */
function buildCategoryForGroup(node) {
  const categoryValue = create('bpmn:CategoryValue', {
    id: `CategoryValue_${node.id}`,
    value: node.name,
  });
  const category = create('bpmn:Category', {
    id: `Category_${node.id}`,
    categoryValue: [categoryValue],
  });
  return { category, categoryValue };
}

/**
 * The bpmn-moddle type name of the element a Logic-Core node is written as: 'userTask' →
 * 'bpmn:UserTask', a `subProcess` with `isAdHoc: true` → 'bpmn:AdHocSubProcess'.
 */
function moddleType(node) {
  const tag = bpmnXmlTagOf(node);
  return 'bpmn:' + tag.charAt(0).toUpperCase() + tag.slice(1);
}

/** Marker (= top-level definition type) → the Logic-Core field and OMG attribute naming it. */
const DEFINITION_REF_FIELD = {
  message: 'messageRef', error: 'errorRef', signal: 'signalRef', escalation: 'escalationRef',
};

/** True for an event the model marks as plain on purpose (`marker: "none"`): it gets `bg:marker="none"`. */
const writesMarkerNone = (node) => isEvent(node.type) && node.marker === MARKER_NONE;

/** True when an event at any nesting level of `processes` gets `bg:marker="none"`. */
function anyMarkerNone(processes) {
  const walk = (nodes) => (nodes || []).some((n) => writesMarkerNone(n) || walk(n.nodes));
  return processes.some((proc) => walk(proc.nodes));
}

/**
 * Build event definition moddle element for a node.
 */
function buildEventDefinition(node, topLevelDefsMap) {
  const marker = resolvedMarkerOf(node);
  if (!marker) return null;

  const bpmnType = EVENT_DEFINITION_BY_MARKER.get(marker);
  if (!bpmnType) return null;

  const attrs = {};

  // Reference to a top-level definition: the node's own `*Ref` field names it; otherwise the
  // type's only definition, if there is exactly one; otherwise none (see resolveDefinition).
  const refProp = DEFINITION_REF_FIELD[marker];
  if (refProp) {
    const topDef = resolveDefinitionRef(node, marker, topLevelDefsMap.defs).def;
    if (topDef) attrs[refProp] = topDef.el;
  }

  // Timer expressions
  if (marker === 'timer' && node.timerExpression) {
    const te = node.timerExpression;
    const timerTag = te.type === 'date' ? 'timeDate' : te.type === 'cycle' ? 'timeCycle' : 'timeDuration';
    const formalExpr = create('bpmn:FormalExpression', { body: te.value });
    attrs[timerTag] = formalExpr;
  }

  // Conditional expression
  if (marker === 'conditional' && node.conditionExpression) {
    attrs.condition = create('bpmn:FormalExpression', { body: node.conditionExpression });
  }

  // Link name
  if (marker === 'link') {
    attrs.name = node.linkName || node.name || '';
  }

  return create(bpmnType, attrs);
}

/**
 * Collect top-level definitions (message, signal, error, escalation)
 * and return the moddle elements array plus a lookup: `markerMap` is `{ defs }`, a list of
 * `{ type, id, el }` in declaration order, resolved by `resolveDefinitionRef` (types.js).
 */
function buildTopLevelDefinitions(processes, explicitDefs) {
  const elements = [];
  const markerMap = { defs: [] };
  const register = (type, el) => { markerMap.defs.push({ type, id: el.id, el }); };

  if (explicitDefs && explicitDefs.length > 0) {
    for (const d of explicitDefs) {
      const typeMap = {
        message: 'bpmn:Message', error: 'bpmn:Error',
        signal: 'bpmn:Signal', escalation: 'bpmn:Escalation',
      };
      const bpmnType = typeMap[d.type];
      if (!bpmnType) continue;
      const attrs = { id: d.id, name: d.name || '' };
      if (d.errorCode) attrs.errorCode = d.errorCode;
      if (d.escalationCode) attrs.escalationCode = d.escalationCode;
      const el = create(bpmnType, attrs);
      elements.push(el);
      register(d.type, el);
    }
    return { elements, markerMap };
  }

  // Derive from events only (#121). An event carries the event definition that references the
  // derived element; a task does not. A send/receive task points at a message solely through an
  // explicit `messageRef`, and S16 requires an explicit definition for that — so a definition
  // derived from a task, by its name or its type, is one nothing references.
  //
  // Events inside subprocesses count too, at any depth, as at the top level: the walk used to stop
  // at the top level, so an event whose marker occurred only inside a subprocess got an event
  // definition without a reference (idea from #155). The nested events come after every top-level
  // one, so adding them never renumbers a definition derived from the top level.
  const nested = [];
  const collectNested = (nodes) => {
    for (const node of (nodes || [])) {
      nested.push(...(node.nodes || []));
      collectNested(node.nodes);
    }
  };
  for (const proc of processes) collectNested(proc.nodes);
  const seen = new Set();
  for (const node of [...processes.flatMap((proc) => proc.nodes || []), ...nested]) {
    if (!isEvent(node.type)) continue;
    const marker = resolvedMarkerOf(node);
    if (!marker || seen.has(marker)) continue;

    const tagMap = {
      message: 'bpmn:Message', error: 'bpmn:Error',
      signal: 'bpmn:Signal', escalation: 'bpmn:Escalation',
    };
    const bpmnType = tagMap[marker];
    if (!bpmnType) continue;

    seen.add(marker);
    const shortName = marker.charAt(0).toUpperCase() + marker.slice(1);
    const el = create(bpmnType, {
      id: `${shortName}_${elements.length + 1}`,
      name: shortName,
    });
    elements.push(el);
    register(marker, el);
  }
  return { elements, markerMap };
}

/**
 * One `<bpmn:resource>` per distinct `role` name, in document order — every process, depth-first
 * through subprocess children, exactly the walk `buildFlowNode` makes. Returns the elements to
 * publish as RootElements and a `name → element` map the performer write resolves against, so two
 * activities naming the same role reference ONE resource.
 *
 * Only a role the activity may carry (`fieldAllowedOn`) gets a resource: a `role` on a gateway is
 * dropped by `buildFlowNode` and reported by S15, and a resource nothing references would be a
 * second, silent trace of a field the writer declined.
 *
 * The id is derived from the name — `Resource_` plus the name with every run of characters outside
 * `[A-Za-z0-9_-]` collapsed to `_` — so it is deterministic and readable, and always a valid NCName
 * (it starts with a letter). Two names can collapse to the same slug ("Experte XY" and
 * "Experte.XY"), and a model can already use the id, so a candidate that is taken gets `_2`, `_3`…
 * "Taken" means: any `id` anywhere in the Logic-Core, or the `<id>_di` / `<id>_do` this writer
 * derives from one. Every other id this writer generates carries a different prefix
 * (`Participant_`, `LaneSet_`, `Category_`, `Message_` …), so it cannot collide with `Resource_`.
 */
function buildResources(lc, processes) {
  const taken = new Set();
  (function collectIds(value) {
    if (Array.isArray(value)) { value.forEach(collectIds); return; }
    if (!value || typeof value !== 'object') return;
    if (typeof value.id === 'string') taken.add(value.id);
    for (const v of Object.values(value)) collectIds(v);
  })(lc);
  const isTaken = (candidate) => taken.has(candidate)
    || (/_d[io]$/.test(candidate) && taken.has(candidate.slice(0, -3)));

  const elements = [];
  const byName = new Map();
  const visit = (nodes) => {
    for (const node of (nodes || [])) {
      if (node.role && fieldAllowedOn(node, 'role') && !byName.has(node.role)) {
        const slug = node.role.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
        const base = slug ? `Resource_${slug}` : 'Resource';
        let id = base;
        for (let n = 2; isTaken(id); n++) id = `${base}_${n}`;
        taken.add(id);
        const el = create('bpmn:Resource', { id, name: node.role });
        elements.push(el);
        byName.set(node.role, el);
      }
      if (node.nodes) visit(node.nodes);
    }
  };
  for (const proc of processes) visit(proc.nodes);
  return { elements, byName };
}

// The tasks a PERSON performs get the human-specific ResourceRole; every other Activity the
// generic one. `HumanPerformer` is a `Performer` subclass (bpmn.json), so a reader that only knows
// `performer` still finds the role.
const HUMAN_PERFORMER_TYPES = new Set(['userTask', 'manualTask']);

/**
 * Turn one Logic-Core node into its fully enriched moddle element.
 *
 * EVERY node goes through here — top-level nodes and the children of an expanded
 * subprocess alike, at any nesting depth. That is the whole point of the function
 * existing: the child path used to be a hand-rolled subset of the top-level loop
 * (id/name plus event definitions, nothing else), so `documentation`, loop and
 * multi-instance characteristics, the script body, `calledElement`,
 * `scriptFormat`, `gatewayDirection` and every grandchild were dropped in
 * silence. Silence is the operative word: bpmn-moddle reports attributes it does
 * not know, never fields that never arrived, so nothing complained.
 *
 * Adding a new per-node field? Add it here and both paths get it. Adding it to a
 * caller instead is how the divergence came back the last two times.
 *
 * `registerNode` collects (node, element) pairs for the callers that need a
 * second pass — currently boundary-event attachedToRef, which can only be
 * resolved once every element exists.
 */
/**
 * The `<bpmn:dataObject>` that belongs to a `dataObjectReference` node, or `null` for any other
 * node type.
 *
 * Logic-Core models a data object and the reference to it as ONE node; BPMN splits them into a
 * `DataObject` (the thing) and a `DataObjectReference` (a use of it). The properties split too,
 * and `isCollection` belongs to the DataObject — bpmn-moddle's metamodel grants
 * DataObjectReference only `dataObjectRef`. Writing it on the reference is what produced
 * `unknown attribute <isCollection>` on every round trip.
 *
 * Called from BOTH build paths, and that is the point rather than an incidental tidy-up: the
 * top-level loop in `buildProcess` used to be the only place a DataObject was created, so a
 * `dataObjectReference` nested inside a subprocess got a reference and no object at all. Moving
 * `isCollection` onto the object without also closing that hole would have silently dropped the
 * field for nested references — the same defect, one nesting level down.
 *
 * `refEl` is the reference element the object belongs to, and it gets `dataObjectRef` pointing at
 * the object. That link is what makes the split survive a round trip: once a property lives on the
 * object rather than on the reference, an importer has to be able to get from one to the other,
 * and `dataObjectRef` is the standard way — the only one that also works for a file some other
 * tool wrote, where our `<id>_do` naming convention means nothing.
 */
function buildDataObject(node, refEl) {
  if (node.type !== 'dataObjectReference') return null;
  // A reference a format 2.1 step derived from its data access shares the process's DataObject
  // (`_dataObject`), which `linkDerivedData` creates and links; it gets no `<id>_do` of its own.
  if (node._dataObject) return null;
  const attrs = { id: `${node.id}_do` };
  for (const spec of OMG_NODE_FIELD_SCOPE) {
    // The generic loop's other half: `writeSite: 'fieldLoop'` is what puts a row in a loop at all,
    // and `on` decides which of the two loops. Filtering on `on` alone would sweep up every row
    // whose emission target happens to be a dataObject but whose write lives elsewhere.
    if (spec.writeSite !== 'fieldLoop' || spec.on !== 'dataObject') continue;
    const value = node[spec.field];
    // Same three guards as the `on: 'self'` loop, for the same reasons: falsy is nothing to
    // write, a class that may not carry the field is dropped (S15 reports it), and a wrongly
    // typed value is dropped rather than coerced.
    if (!value) continue;
    if (!spec.allowed.has(node.type)) continue;
    if (!matchesFieldType(value, spec.type)) continue;
    attrs[spec.attr] = value;
  }
  const dataObject = create('bpmn:DataObject', attrs);
  if (refEl) refEl.dataObjectRef = dataObject;
  return dataObject;
}

function buildFlowNode(node, topLevelDefsMap, registerNode, parent = null) {
  const attrs = buildNodeAttrs(node);

  // Gateway direction
  if (isGateway(node.type) && node._direction) {
    attrs.gatewayDirection = node._direction;
  }

  // Boundary event — attachedToRef is resolved later, once all nodes exist.
  //
  // The class guard now comes from `OMG_NODE_FIELD_SCOPE` (`enforcedBy: 'table'`), and that is not
  // cosmetic: `isBoundaryEvent` is deliberately wider than the boundaryEvent CLASS — it also
  // answers true for anything carrying `attachedTo` — so this branch used to emit
  // `<bpmn:task cancelActivity="false">` for a task with an `attachedTo`, an attribute OMG grants
  // to BoundaryEvent alone.
  //
  // The emission condition stays here rather than joining the generic loop, because it is the one
  // attribute in the table where FALSE is the value worth writing: `cancelActivity` defaults to
  // true in the XSD, so an interrupting boundary event is spelled by the attribute's absence. The
  // loop skips falsy values — right for every other row, exactly wrong for this one — so putting
  // this row in the loop would have dropped every `cancelActivity: false` in the corpus.
  if (isBoundaryEvent(node) && node.cancelActivity === false && fieldAllowedOn(node, 'cancelActivity')) {
    attrs.cancelActivity = false;
  }
  // `isInterrupting` is the start-event twin of the branch above: default true in the XSD, so only
  // `false` is written — and only on the start event of an event subprocess, the one place OMG gives
  // it meaning (`writesIsInterrupting`, types.js; #83).
  if (writesIsInterrupting(node, parent)) {
    attrs.isInterrupting = false;
  }

  // Special attributes — every one of them scoped to the node classes OMG defines it on.
  //
  // `references/input-schema.json` declares each of these as a generic property of `Node`, valid
  // on any `NodeType`, so schema-valid input can put any of them on any node. OMG scopes them far
  // more narrowly, and an attribute outside a class's content model is not merely unusual, it is
  // XSD-invalid — bpmn-moddle reports it straight back as `unknown attribute <…>` when we re-parse
  // our own output. These guards used to be written out one per line here, which is how two of
  // them came to be missing (`isForCompensation`, emitting `<bpmn:parallelGateway
  // isForCompensation="true">`, and `implementation`, emitting it on events and gateways alike)
  // while the four beside them were correct. The scopes now come from `OMG_NODE_FIELD_SCOPE` in
  // types.js, which S15 reads too — a rule that disagreed with the serialiser about which fields
  // are legal where would be worse than no rule, and a shared table makes disagreeing impossible.
  //
  // A field the node's class may not carry is dropped, not reported, and that is a layering
  // decision: this function's contract is "emit valid BPMN for the model it was handed", not
  // "diagnose the model" — the same separation that keeps `net-check.js` out of judging XML. The
  // reporting is S15's job, in the layer that owns model defects and can say so in prose.
  for (const spec of OMG_NODE_FIELD_SCOPE) {
    // The rows this loop owns are exactly `writeSite: 'fieldLoop'` + `on: 'self'`. The table now
    // covers every `$defs.Node` property, and most of them serialise some other way — as a child
    // element, as an eventDefinition property, into extensionElements, or into the DI — so the loop
    // has to say which rows are its own instead of taking the whole array. `writeSite` is that
    // statement, and it is explicit on every row rather than inferred, so that adding a row cannot
    // accidentally enrol it here.
    //
    // `isCollection` is written onto the companion `<bpmn:dataObject>` by
    // `buildDataObject` below, because OMG puts the attribute on DataObject and not on
    // DataObjectReference — writing it here produced `<bpmn:dataObjectReference
    // isCollection="true">` and an `unknown attribute <isCollection>` on every round trip.
    if (spec.writeSite !== 'fieldLoop' || spec.on !== 'self') continue;
    const value = node[spec.field];
    if (!value) continue;                        // falsy: nothing to serialise, same as before
    if (!spec.allowed.has(node.type)) continue;  // wrong class for this attribute
    // Wrong TYPE is dropped too, and the expected type comes from the table rather than from
    // `typeof value`. Inferring it from the data was a real defect: a `typeof value === 'boolean'
    // ? true : value` passed any truthy non-boolean straight through, so `isCompensation: 'yes'`
    // emitted `isForCompensation="yes"` — invalid against the XSD and silent, since bpmn-moddle
    // reports attributes it does not KNOW, never values of the wrong shape.
    //
    // Dropped rather than coerced, and `isCompensation: 'no'` is why: `!!'no'` is `true`, so
    // coercion would emit the exact opposite of what the author wrote, with no way to tell. A
    // serialiser guessing at intent is worse than one that declines. S15 reports the drop.
    if (!matchesFieldType(value, spec.type)) continue;
    attrs[spec.attr] = value;
  }

  // SendTask / ReceiveTask carry `messageRef` as an attribute of the TASK (BPMN 2.0.2 §10.3.3),
  // not of an event definition. Only an explicit field is written: a task has no marker to infer
  // from, so "the only message" would be a guess about intent, not a default.
  if ((node.type === 'sendTask' || node.type === 'receiveTask') && node.messageRef) {
    const msg = resolveDefinitionRef(node, 'message', topLevelDefsMap.defs).def;
    if (msg) attrs.messageRef = msg.el;
  }

  let elType;
  try { elType = moddleType(node); }
  catch (e) { throw new Error(`${e.message} (node "${node.id}")`); }
  const el = create(elType, attrs);

  // Documentation
  if (node.documentation) {
    el.get('documentation').push(create('bpmn:Documentation', { text: node.documentation }));
  }

  // Event definitions (only Event types have this property, not SubProcess)
  const eventDef = buildEventDefinition(node, topLevelDefsMap);
  if (eventDef && el.$descriptor.properties.some(p => p.name === 'eventDefinitions')) {
    el.get('eventDefinitions').push(eventDef);
  }
  // A plain event on purpose: no definition, and the attribute that tells the importers so (an
  // event without it reads back as no marker). `xmlns:bg` is declared on `bpmn:definitions`.
  if (writesMarkerNone(node)) el.$attrs[`${EXTENSION_PREFIX}:marker`] = MARKER_NONE;

  // Loop / Multi-instance.
  //
  // Both guarded by the table since this stage, and the guards close a measured silent drop: OMG
  // puts `loopCharacteristics` on Activity, so a `loopType` on a `startEvent` or a `multiInstance`
  // on a `parallelGateway` produced NO element and NO moddle warning — bpmn-moddle reports
  // attributes it does not KNOW, but a property it has no descriptor for it simply discards. The
  // author got a green build, valid XML, and no loop. Now the field is dropped deliberately, which
  // is the same output, and S15 says so, which is the whole difference.
  //
  // The `else if` is not a style choice: OMG gives an Activity ONE `loopCharacteristics` slot, so a
  // node carrying both fields can only express one of them. `loopType` wins; the `multiInstance`
  // row's `roundTrip` reason records that.
  if (node.loopType && fieldAllowedOn(node, 'loopType')) {
    const loopAttrs = {};
    if (typeof node.loopType === 'object') {
      if (node.loopType.testBefore) loopAttrs.testBefore = true;
      if (node.loopType.loopMaximum != null) loopAttrs.loopMaximum = node.loopType.loopMaximum;
      if (node.loopType.loopCondition) {
        loopAttrs.loopCondition = create('bpmn:FormalExpression', { body: node.loopType.loopCondition });
      }
    }
    el.loopCharacteristics = create('bpmn:StandardLoopCharacteristics', loopAttrs);
  } else if (node.multiInstance && fieldAllowedOn(node, 'multiInstance')) {
    const mi = typeof node.multiInstance === 'object' ? node.multiInstance : { type: node.multiInstance };
    const miAttrs = { isSequential: mi.type === 'sequential' };
    if (mi.loopCardinality) {
      miAttrs.loopCardinality = create('bpmn:FormalExpression', { body: mi.loopCardinality });
    }
    if (mi.completionCondition) {
      miAttrs.completionCondition = create('bpmn:FormalExpression', { body: mi.completionCondition });
    }
    el.loopCharacteristics = create('bpmn:MultiInstanceLoopCharacteristics', miAttrs);
  }

  // Script body. The `scriptTask` literal is now the table's `allowed` set — same verdict, one
  // fewer restatement of a class scope, and the row is what S15 reads to report the drop.
  if (node.script && fieldAllowedOn(node, 'script')) {
    el.script = node.script;
  }

  // decisionRef — which decision model a Business Rule Task invokes.
  //
  // BPMN 2.0 has no standard attribute for this; the DMN side of the link IS
  // standard (Decision/usingTask, DMN13.xsd) but points the other way. So this
  // goes into extensionElements under our own namespace rather than borrowing
  // `camunda:`. Created via createAny so the namespace URI travels with the
  // element — see EXTENSION_NS in utils.js for why that matters.
  //
  // Scoped to `businessRuleTask` by the table since this stage. `references/input-schema.json` is
  // the authority for that — the property's own description reads "For businessRuleTask" — and the
  // write was unguarded, so a `decisionRef` on a userTask was emitted, re-imported and never
  // questioned. Unlike loopType/multiInstance this was not a silent DROP but a silent
  // ACCEPTANCE: the field reached the XML on a class the published contract does not scope it to.
  //
  // `system` — which IT system a task involves — goes into the same extensionElements, for the same
  // reason: BPMN 2.0 has no element for it. One ExtensionElements per node, so the two fields share
  // it on a businessRuleTask that carries both.
  const extensionValues = [];
  if (node.decisionRef && fieldAllowedOn(node, 'decisionRef')) {
    extensionValues.push(moddle.createAny(`${EXTENSION_PREFIX}:decisionRef`, EXTENSION_NS, {
      $body: String(node.decisionRef),
    }));
  }
  // A format 2.1 task names its system by catalogue id: the intermediate form keeps the id in
  // `_systemRef` and the name in `system`, written as `<bg:system ref="<id>"><name></bg:system>`.
  // A 1.x node never has `_systemRef`, so its element stays as it was.
  if (node.system && fieldAllowedOn(node, 'system')) {
    extensionValues.push(moddle.createAny(`${EXTENSION_PREFIX}:system`, EXTENSION_NS, {
      ...(node._systemRef ? { ref: node._systemRef } : {}),
      $body: node.system,
    }));
  }
  // control — the step is an approval (rule K01), as attributes of one element (control-xml.js).
  if (node.control && fieldAllowedOn(node, 'control')) {
    extensionValues.push(moddle.createAny(`${EXTENSION_PREFIX}:control`, EXTENSION_NS, controlAttributes(node.control)));
  }
  // assignments — who is responsible for the step, one element per assignment (design 11 a). BPMN
  // has no element for free assignment types nor for assignments on events and gateways, so these
  // are the tool's own extension data. Only a 2.0 model's intermediate form carries `_assignments`.
  for (const { type, actor } of node._assignments ?? []) {
    extensionValues.push(moddle.createAny(`${EXTENSION_PREFIX}:assignment`, EXTENSION_NS, { type, actor }));
  }
  // derived — the element is not the author's but a view's (derivations.js), so the import can
  // drop it again. Only a derived node carries the key: without a view the XML gains nothing.
  if (node._derived) extensionValues.push(derivedMarker(node._derived));
  // data — the catalogue item a derived data reference stands for (format 2.1). Only a reference
  // the step's data access derived carries `_dataRef`.
  if (node._dataRef) {
    extensionValues.push(moddle.createAny(`${EXTENSION_PREFIX}:data`, EXTENSION_NS, { ref: node._dataRef }));
  }
  if (extensionValues.length) {
    el.extensionElements = create('bpmn:ExtensionElements', { values: extensionValues });
  }

  // role — OMG's own vocabulary: a performer (humanPerformer for the tasks a person does) whose
  // resourceRef names the shared `<bpmn:resource>` built by `buildResources`. The lookup cannot
  // miss for an allowed role: `buildResources` walks the same nodes under the same guard.
  if (node.role && fieldAllowedOn(node, 'role')) {
    const resource = topLevelDefsMap.resources.get(node.role);
    const performerType = HUMAN_PERFORMER_TYPES.has(node.type) ? 'bpmn:HumanPerformer' : 'bpmn:Performer';
    el.get('resources').push(create(performerType, { resourceRef: resource }));
  }

  // The placeholder a data input association of the step targets (format 2.1): only a step that
  // reads a data item carries `_dataProperty`. moddle writes it in the place tActivity wants.
  if (node._dataProperty) {
    el.get('properties').push(create('bpmn:Property', { id: node._dataProperty, name: '__targetRef_placeholder' }));
  }

  registerNode(node, el);

  // Children of a subprocess. Deliberately NOT gated on isExpanded: whether a
  // subprocess is drawn open or collapsed is a DI question (BPMNShape's
  // isExpanded), while its content is semantics and always belongs in the file.
  // Gating the content made "collapsed but drillable" — a perfectly legal BPMN
  // state — impossible to express, and produced an empty box instead.
  if (node.nodes?.length) {
    inferGatewayDirections(node.nodes, node.edges || []);
    const childMap = new Map();
    for (const child of node.nodes) {
      const childEl = buildFlowNode(child, topLevelDefsMap, registerNode, node);
      childMap.set(child.id, childEl);
      // tSubProcess wants its artifacts after ALL flow elements, as tProcess does; moddle writes the
      // list `artifacts` there. Among the flow elements a note stood before the sequence flows.
      el.get(isBpmnArtifact(child.type) ? 'artifacts' : 'flowElements').push(childEl);
      // A nested data object needs its DataObject in the subprocess's own flowElements — a
      // SubProcess is a FlowElementsContainer, so that is where it belongs. Without this the
      // reference existed with nothing to reference, and (since the move above) `isCollection`
      // on a nested reference would have gone nowhere at all.
      const childDataObject = buildDataObject(child, childEl);
      if (childDataObject) el.get('flowElements').push(childDataObject);
    }
    // Conditions and the container's default flows come from the same decision as at process
    // level (`resolveFlowSemantics`), so a nested flow carries exactly what a top-level one would.
    // The child branch used to write id, name, sourceRef and targetRef only.
    const { defaultBySource, conditionById } = resolveFlowSemantics(node.nodes, node.edges || []);
    const childFlows = new Map();
    for (const subEdge of (node.edges || [])) {
      const seid = subEdge.id;
      const seAttrs = { id: seid };
      if (subEdge.label) seAttrs.name = subEdge.label;
      seAttrs.sourceRef = childMap.get(subEdge.source);
      seAttrs.targetRef = childMap.get(subEdge.target);
      if (conditionById.has(seid)) {
        seAttrs.conditionExpression = create('bpmn:FormalExpression', { body: conditionById.get(seid) });
      }
      markDerivedFlow(subEdge, seAttrs);
      const seFlow = create('bpmn:SequenceFlow', seAttrs);
      el.get('flowElements').push(seFlow);
      childFlows.set(seid, seFlow);
      registerNode({ id: seid, _isEdge: true }, seFlow);
    }
    // incoming/outgoing on the children, as `buildProcess` sets them on top-level flow nodes: the
    // child branch used to leave them out, so every node inside a subprocess read as disconnected
    // to a tool that follows these references (idea from #155).
    for (const subEdge of (node.edges || [])) {
      const seFlow = childFlows.get(subEdge.id);
      childMap.get(subEdge.source)?.get('outgoing').push(seFlow);
      childMap.get(subEdge.target)?.get('incoming').push(seFlow);
    }
    for (const [sourceId, flowId] of defaultBySource) {
      const srcEl = childMap.get(sourceId), flowEl = childFlows.get(flowId);
      if (srcEl && flowEl) srcEl.default = flowEl;
    }
  }

  return el;
}

/**
 * Build a single BPMN process with all flow elements.
 * Returns { process, flowNodeMap } where flowNodeMap maps node.id → moddle element.
 */
function buildProcess(proc, defaultFlowMap, topLevelDefsMap, associations = []) {
  const nodes = proc.nodes || [];
  const edges = proc.edges || [];

  inferGatewayDirections(nodes, edges);

  // Build incoming/outgoing maps
  const incomingMap = idMap();
  const outgoingMap = idMap();
  for (const e of edges) {
    const eid = e.id;
    if (!outgoingMap[e.source]) outgoingMap[e.source] = [];
    outgoingMap[e.source].push(eid);
    if (!incomingMap[e.target]) incomingMap[e.target] = [];
    incomingMap[e.target].push(eid);
  }

  const flowNodeMap = new Map();
  const flowElements = [];
  // tProcess is an xsd:sequence — laneSet*, flowElement*, artifact* — so
  // artifacts have to be collected separately and appended after the flow.
  const artifacts = [];
  const categories = [];

  // Every node the process contains, at any depth, paired with its element —
  // boundary-event resolution below needs the pairs, and it must reach nested
  // hosts too, not just the top level.
  const builtNodes = [];
  const registerNode = (node, el) => {
    flowNodeMap.set(node.id, el);
    if (!node._isEdge) builtNodes.push({ node, el });
  };

  // Create flow nodes
  for (const node of nodes) {
    const el = buildFlowNode(node, topLevelDefsMap, registerNode);
    if (isBpmnArtifact(node.type)) {
      if (node.type === 'group' && node.name) {
        const { category, categoryValue } = buildCategoryForGroup(node);
        el.categoryValueRef = categoryValue;
        categories.push(category);
      }
      artifacts.push(el);
    } else {
      flowElements.push(el);
    }
  }

  // Resolve boundary event attachedToRef. Walks builtNodes, not proc.nodes: a
  // boundary event on a subprocess CHILD is just as valid, and iterating the top
  // level only left it without the attribute the OMG schema makes mandatory —
  // invalid BPMN that every check reported green.
  for (const { node, el } of builtNodes) {
    if (!isBoundaryEvent(node) || !node.attachedTo) continue;
    const attachedEl = flowNodeMap.get(node.attachedTo);
    if (attachedEl) el.attachedToRef = attachedEl;
  }

  // Create sequence flows. Which flows carry a conditionExpression is decided once, in
  // `resolveFlowSemantics` — the same answer `svg.js` draws its markers from (#84).
  const { conditionById } = resolveFlowSemantics(nodes, edges);
  const seqFlowMap = new Map();
  for (const edge of edges) {
    const eid = edge.id;
    const attrs = {
      id: eid,
      sourceRef: flowNodeMap.get(edge.source),
      targetRef: flowNodeMap.get(edge.target),
    };
    if (edge.label) attrs.name = edge.label;

    // Condition expression
    if (conditionById.has(eid)) {
      attrs.conditionExpression = create('bpmn:FormalExpression', { body: conditionById.get(eid) });
    }
    markDerivedFlow(edge, attrs);

    const seqFlow = create('bpmn:SequenceFlow', attrs);
    seqFlowMap.set(eid, seqFlow);
    flowElements.push(seqFlow);
  }

  // Set incoming/outgoing references on flow nodes (industry convention)
  for (const edge of edges) {
    const eid = edge.id;
    const seqFlow = seqFlowMap.get(eid);
    if (!seqFlow) continue;
    const srcEl = flowNodeMap.get(edge.source);
    const tgtEl = flowNodeMap.get(edge.target);
    if (srcEl) srcEl.get('outgoing').push(seqFlow);
    if (tgtEl) tgtEl.get('incoming').push(seqFlow);
  }

  // Set default flow references on gateways
  for (const [nodeId, flowId] of Object.entries(defaultFlowMap)) {
    const gwEl = flowNodeMap.get(nodeId);
    const dfEl = seqFlowMap.get(flowId);
    if (gwEl && dfEl) gwEl.default = dfEl;
  }

  // Data objects. The nested case is handled in `buildFlowNode`'s child loop, so that every
  // dataObjectReference has a DataObject at whatever depth it sits — see `buildDataObject`.
  for (const node of nodes) {
    const dataObject = buildDataObject(node, flowNodeMap.get(node.id));
    if (dataObject) flowElements.push(dataObject);
  }
  // …then the shared DataObjects of the references format 2.1 derived, and their associations.
  flowElements.push(...linkDerivedData(builtNodes, flowNodeMap, topLevelDefsMap, associations));

  // Associations
  // (handled at caller level since they can span processes)

  // Build process element. `name` is the process's own name, the one its participant (pool header)
  // shows: bpmn-js titles a drilled-down subprocess's breadcrumb with it, and a single process without
  // lanes has no participant, so without it the name was lost on import. Without a name, none.
  const processAttrs = { id: proc.id };
  if (typeof proc.name === 'string' && proc.name !== '') processAttrs.name = proc.name;
  processAttrs.isExecutable = false;
  const processEl = create('bpmn:Process', processAttrs);
  if (proc.documentation) {
    processEl.get('documentation').push(create('bpmn:Documentation', { text: proc.documentation }));
  }

  // LaneSet
  const lanes = proc.lanes || [];
  if (lanes.length > 0) {
    const laneSet = create('bpmn:LaneSet', { id: `LaneSet_${proc.id}` });
    for (const lane of lanes) {
      const laneEl = buildLane(lane, nodes, flowNodeMap);
      laneSet.get('lanes').push(laneEl);
    }
    processEl.get('laneSets').push(laneSet);
  }

  // Add all flow elements
  for (const fe of flowElements) {
    processEl.get('flowElements').push(fe);
  }

  // …then the artifacts, keeping the tProcess sequence intact.
  for (const artifact of artifacts) {
    processEl.get('artifacts').push(artifact);
  }

  return { process: processEl, flowNodeMap, categories };
}

/**
 * The data references a format 2.1 step derived from its data access (one reference per
 * step and item, `_dataRef`), linked the way BPMN wants them; returns the process's new DataObjects.
 *
 * - A `dataObjectReference` with `_dataObject` points at ONE DataObject per process and item, at
 *   any depth: a nested reference points to the process-level object. The objects are created in
 *   first-use order (the order of `builtNodes`), named after the item, `isCollection` from the
 *   reference.
 * - A `dataStoreReference` with `_dataStore` points at the root DataStore of that id, created on
 *   first use into `topLevelDefsMap.dataStores` (the caller writes them as root elements).
 * - An association with `_access` 'read' becomes a DataInputAssociation of its target step (from
 *   the reference to the step's placeholder property), 'write' a DataOutputAssociation of its
 *   source step (to the reference). Only steps of this process are handled; each element goes into
 *   `flowNodeMap`, so its BPMNEdge gets a real `bpmnElement`.
 *
 * Every branch is keyed on a private carrier the 1.x path never sets, so 1.x output is unchanged.
 */
function linkDerivedData(builtNodes, flowNodeMap, topLevelDefsMap, associations) {
  const dataObjects = new Map();
  const placeholderOf = new Map();
  for (const { node, el } of builtNodes) {
    if (node._dataProperty) placeholderOf.set(node.id, node._dataProperty);
    if (node.type === 'dataObjectReference' && node._dataObject) {
      if (!dataObjects.has(node._dataObject)) {
        const attrs = { id: node._dataObject, name: node.name || '' };
        if (node.isCollection === true) attrs.isCollection = true;
        dataObjects.set(node._dataObject, create('bpmn:DataObject', attrs));
      }
      el.dataObjectRef = dataObjects.get(node._dataObject);
    } else if (node.type === 'dataStoreReference' && node._dataStore) {
      const stores = topLevelDefsMap.dataStores;
      if (!stores.has(node._dataStore)) {
        stores.set(node._dataStore, create('bpmn:DataStore', { id: node._dataStore, name: node.name || '' }));
      }
      el.dataStoreRef = stores.get(node._dataStore);
    }
  }
  for (const assoc of associations) {
    if (assoc._access === 'read') {
      const step = flowNodeMap.get(assoc.target);
      const ref = flowNodeMap.get(assoc.source);
      // Not this process's step. A read/write whose ends no process holds is unreachable: resolveFields
      // puts the reference in the step's own container.
      if (!step || !ref) continue;
      const property = step.get('properties').find((p) => p.id === placeholderOf.get(assoc.target));
      const input = create('bpmn:DataInputAssociation', { id: assoc.id, targetRef: property });
      input.get('sourceRef').push(ref);
      step.get('dataInputAssociations').push(input);
      flowNodeMap.set(assoc.id, input);
    } else if (assoc._access === 'write') {
      const step = flowNodeMap.get(assoc.source);
      const ref = flowNodeMap.get(assoc.target);
      // Not this process's step. A read/write whose ends no process holds is unreachable: resolveFields
      // puts the reference in the step's own container.
      if (!step || !ref) continue;
      const output = create('bpmn:DataOutputAssociation', { id: assoc.id, targetRef: ref });
      step.get('dataOutputAssociations').push(output);
      flowNodeMap.set(assoc.id, output);
    }
  }
  return [...dataObjects.values()];
}

function buildLane(lane, nodes, flowNodeMap) {
  const laneEl = create('bpmn:Lane', { id: lane.id, name: lane.name || lane.id });
  // A lane formed from the assignments (design 11 a) says so, and by what and for whom: the marker
  // tells it from a drawn lane; a lane of the system view names its system (`system="…"`), every
  // other formed lane its actor. moddle writes extensionElements ahead of flowNodeRef, as the XSD wants.
  if (lane._derived === 'lane') {
    const keyAttr = lane._laneBy === 'system' ? 'system' : 'actor';
    laneEl.extensionElements = create('bpmn:ExtensionElements', { values: [
      moddle.createAny(`${EXTENSION_PREFIX}:derived`, EXTENSION_NS, { by: lane._laneBy, [keyAttr]: lane._laneActor, $body: 'lane' }),
    ] });
  }
  // Lane#flowNodeRef is typed FlowNode. Artifacts are not FlowNodes at all, and
  // data references are FlowElements but still not FlowNodes — listing either
  // makes the lane reference something it is not allowed to hold. Which lane an
  // annotation sits in visually is a geometry question, and geometry lives in
  // coordMap, not here.
  const refs = nodes
    .filter(n => n.lane === lane.id && FLOW_NODE_TYPES.has(n.type))
    .map(n => flowNodeMap.get(n.id)).filter(Boolean);
  for (const ref of refs) {
    laneEl.get('flowNodeRef').push(ref);
  }
  if (lane.children?.length) {
    const childLaneSet = create('bpmn:LaneSet');
    for (const child of lane.children) {
      childLaneSet.get('lanes').push(buildLane(child, nodes, flowNodeMap));
    }
    laneEl.childLaneSet = childLaneSet;
  }
  return laneEl;
}

/**
 * Build default flow map (`{ sourceId: edgeId }`) — from `resolveFlowSemantics`, the one place that
 * decides it, so the SVG's default slash and the XML's `default` attribute cannot disagree (#85).
 */
function buildDefaultFlowMap(proc) {
  return idMap(Object.fromEntries(resolveFlowSemantics(proc.nodes || [], proc.edges || []).defaultBySource));
}

// ═══════════════════════════════════════════════════════════════════════
// DI (Diagram Interchange) — BPMNDiagram, BPMNPlane, BPMNShape, BPMNEdge
// ═══════════════════════════════════════════════════════════════════════

function buildDI(lc, coordMap, processes, collaboration, allFlowNodeMaps, collapsedParticipants) {
  const { coords, laneCoords, poolCoords, edgeCoords } = coordMap;
  const edgeLabels = coordMap.edgeLabels || idMap();
  const isMultiPool = lc.pools && lc.pools.length > 0;
  const associations = lc.associations || [];
  const needsCollaboration = !!collaboration;

  const plane = create('bpmndi:BPMNPlane', {
    id: 'BPMNPlane_1',
    bpmnElement: needsCollaboration ? collaboration : processes[0],
  });
  const planeElements = [];

  // Pool shapes
  if (needsCollaboration) {
    const allParticipants = collaboration.get('participants');
    for (const part of allParticipants) {
      const procId = part.processRef?.id || part.id?.replace('Participant_', '');
      const pc = poolCoords[procId] || poolCoords['_singlePool'];
      if (!pc) continue;

      let px = pc.x, py = pc.y, pw = pc.w, ph = pc.h;

      // Recalculate from lanes if available
      const proc = (lc.pools || [lc]).find(p => p.id === procId);
      const lanes = proc?.lanes || [];
      if (lanes.length > 0) {
        const lcs = lanes.map(l => laneCoords[l.id]).filter(Boolean);
        if (lcs.length) {
          px = Math.min(...lcs.map(l => l.x)) - laneHeaderW(poolCoords, procId);
          py = Math.min(...lcs.map(l => l.y));
          pw = Math.max(...lcs.map(l => l.x + l.w)) - px;
          ph = Math.max(...lcs.map(l => l.y + l.h)) - py;
        }
      }

      const shape = create('bpmndi:BPMNShape', {
        id: `${part.id}_di`,
        bpmnElement: part,
        isHorizontal: true,
        bounds: create('dc:Bounds', { x: rn(px), y: rn(py), width: rn(pw), height: rn(ph) }),
      });
      planeElements.push(shape);

      // Lane DI
      if (proc?.lanes) {
        buildLaneDI(proc.lanes, laneCoords, planeElements, allFlowNodeMaps);
      }
    }
  }

  // Node shapes — recursive, at every nesting depth. See buildNodeShapeDI.
  for (const proc of (lc.pools || [lc])) {
    buildNodeShapeDI(proc.nodes, coords, edgeCoords, allFlowNodeMaps, planeElements, edgeLabels, coordMap.nodeLabels || idMap());
  }

  // Edge DI
  for (const proc of (lc.pools || [lc])) {
    buildSequenceFlowDI(proc.edges, coordMap, allFlowNodeMaps, planeElements);
  }

  // Message flow DI — direction-aware ports
  if (lc.messageFlows) {
    for (const mf of lc.messageFlows) {
      // Route comes from coordinates.js §5.4 — same source as the SVG, so the
      // two can no longer diverge.
      const mfKey = mf.id || `mf_${mf.source}_${mf.target}`;
      const pts = edgeCoords[mfKey] || [];
      // DI requires at least two waypoints; emitting fewer produces XML that no
      // tool can read. Better no DI edge than an invalid one.
      if (pts.length < 2) continue;
      const waypoints = pts.map(p => create('dc:Point', { x: rn(p.x), y: rn(p.y) }));
      const mfEl = create('bpmndi:BPMNEdge', {
        id: `${mf.id}_di`,
        bpmnElement: allFlowNodeMaps.get(mf.id) || mf.id,
        waypoint: waypoints,
      });
      // Without bounds bpmn-js centres the name on the flow's midpoint, across the line.
      const mfLabel = mf.name ? edgeLabels[mfKey] : null;
      if (mfLabel) {
        const b = labelBounds(edgeLabelBox(mfLabel), mfLabel.lines);
        mfEl.label = create('bpmndi:BPMNLabel', {
          bounds: create('dc:Bounds', { x: rn(b.x), y: rn(b.y), width: rn(b.w), height: rn(b.h) }),
        });
      }
      planeElements.push(mfEl);
    }
  }

  // Association DI — route from coordinates.js §5.4, clipped to both shapes.
  for (const assoc of associations) {
    const pts = edgeCoords[assoc.id] || [];
    if (pts.length < 2) continue;
    planeElements.push(create('bpmndi:BPMNEdge', {
      id: `${assoc.id}_di`,
      bpmnElement: allFlowNodeMaps.get(assoc.id) || assoc.id,
      waypoint: pts.map(p => create('dc:Point', { x: rn(p.x), y: rn(p.y) })),
    }));
  }

  // Assign planeElements
  for (const pe of planeElements) {
    plane.get('planeElement').push(pe);
  }

  return create('bpmndi:BPMNDiagram', { id: 'BPMNDiagram_1', plane });
}

/**
 * One `<bpmndi:BPMNEdge>` per sequence flow of a process, or of the container a sub-plane shows. The
 * flows of an expanded subprocess come with its shapes (buildNodeShapeDI).
 */
function buildSequenceFlowDI(edges, coordMap, allFlowNodeMaps, planeElements) {
  const { coords, edgeCoords, edgeLabels = idMap() } = coordMap;
  for (const edge of (edges || [])) {
    const eid = edge.id;
    const pts = edgeCoords[eid] || [];
    const waypoints = buildWaypoints(pts, coords, edge.source, edge.target);
    // DI requires at least two waypoints. Reachable when an endpoint has no
    // geometry at all — e.g. a boundary event whose attachedTo points nowhere.
    if (waypoints.length < 2) continue;
    const edgeEl = create('bpmndi:BPMNEdge', {
      id: `${eid}_di`,
      bpmnElement: allFlowNodeMaps.get(eid) || eid,
      waypoint: waypoints,
    });

    // Edge label — coordMap's, never recomputed here (geometry contract, CLAUDE.md "Do NOT");
    // labelBounds widens it about its centre to the width bpmn-js has to break its lines at.
    const label = edge.label ? edgeLabels[eid] : null;
    if (label) {
      const b = labelBounds(edgeLabelBox(label), label.lines);
      edgeEl.label = create('bpmndi:BPMNLabel', {
        bounds: create('dc:Bounds', { x: rn(b.x), y: rn(b.y), width: rn(b.w), height: rn(b.h) }),
      });
    }
    planeElements.push(edgeEl);
  }
}

/**
 * One `<bpmndi:BPMNDiagram>` per sub-plane (sub-planes.js): its plane names the collapsed container
 * and holds the shapes and flows of its content, as buildDI writes them for the main diagram.
 */
function buildSubPlaneDiagrams(subPlanes, allFlowNodeMaps) {
  return subPlanes.map(({ containerId, diagramId, planeId, lc, coordMap }) => {
    const planeElement = [];
    buildNodeShapeDI(lc.nodes, coordMap.coords, coordMap.edgeCoords, allFlowNodeMaps, planeElement, coordMap.edgeLabels, coordMap.nodeLabels);
    buildSequenceFlowDI(lc.edges, coordMap, allFlowNodeMaps, planeElement);
    const plane = create('bpmndi:BPMNPlane', { id: planeId, bpmnElement: allFlowNodeMaps.get(containerId), planeElement });
    return create('bpmndi:BPMNDiagram', { id: diagramId, plane });
  });
}

/**
 * One `<bpmndi:BPMNShape>` per node, at EVERY nesting depth, plus the BPMNEdge of every nested
 * sequence flow. The BPMNDI plane is flat — a nested node's shape is a sibling of a top-level
 * node's, not a child of it — so recursion here changes which shapes exist, never where they go.
 *
 * This was two loops before: one over the process's own nodes and a copy of it, one level down,
 * over `node.nodes`. The copy had drifted — it wrote `isMarkerVisible`, the colours and the label
 * bounds, but not `isExpanded`, and it did not recurse — so a container nested inside another
 * container was drawn collapsed however the author marked it, and a grandchild got no shape at all.
 * The single recursive walk is what makes the depth-0 and depth-N shape identical BY CONSTRUCTION;
 * that is the same reason CLAUDE.md gives for keeping geometry in one place.
 *
 * `isExpanded` keeps its `node.isExpanded && node.nodes` condition, and that is a decision, not an
 * oversight. Dropping the `node.nodes` half would make "expanded but empty" expressible in the DI —
 * `BPMNShape#isExpanded` in bpmndi.json has no child-count precondition — but the DI is not the
 * only thing that draws this model: `svg.js` gates the expanded frame on the SAME condition and
 * `layout.js` sizes a childless container as a task. Writing the attribute alone would leave the
 * two renderers disagreeing about one model, which is the failure CLAUDE.md's "never compute
 * geometry in a renderer" records three times over. The loss is recorded on the `isExpanded` row
 * instead, naming all three places a fix has to touch.
 */
function buildNodeShapeDI(nodes, coords, edgeCoords, allFlowNodeMaps, planeElements, edgeLabels = idMap(), nodeLabels = idMap()) {
  for (const node of (nodes || [])) {
    const c = coords[node.id];
    if (!c) continue;

    const shapeAttrs = {
      id: `${node.id}_di`,
      bpmnElement: allFlowNodeMaps.get(node.id) || node.id,
      bounds: create('dc:Bounds', { x: rn(c.x), y: rn(c.y), width: rn(c.w), height: rn(c.h) }),
    };
    if (node.type === 'exclusiveGateway') shapeAttrs.isMarkerVisible = true;
    if (node.isExpanded && node.nodes) shapeAttrs.isExpanded = true;

    // bioc color
    if (node.color) {
      if (node.color.stroke) shapeAttrs['bioc:stroke'] = node.color.stroke;
      if (node.color.fill) shapeAttrs['bioc:fill'] = node.color.fill;
    }

    const shape = create('bpmndi:BPMNShape', shapeAttrs);

    // External label — coordMap's box, never recomputed here (geometry contract, CLAUDE.md "Do NOT");
    // labelBounds widens it about its centre to the width bpmn-js has to break its lines at.
    const L = nodeLabels[node.id] && labelBounds(nodeLabels[node.id]);
    if (L) {
      shape.label = create('bpmndi:BPMNLabel', {
        bounds: create('dc:Bounds', { x: rn(L.x), y: rn(L.y), width: rn(L.w), height: rn(L.h) }),
      });
    }
    planeElements.push(shape);

    // Expanded container: its children's shapes and its own edges' BPMNEdges.
    if (node.isExpanded && node.nodes) {
      buildNodeShapeDI(node.nodes, coords, edgeCoords, allFlowNodeMaps, planeElements, edgeLabels, nodeLabels);
      for (const subEdge of (node.edges || [])) {
        const seid = subEdge.id;
        const spts = edgeCoords[seid] || [];
        const waypoints = buildWaypoints(spts, coords, subEdge.source, subEdge.target);
        const subEdgeEl = create('bpmndi:BPMNEdge', {
          id: `${seid}_di`,
          bpmnElement: allFlowNodeMaps.get(seid) || seid,
          waypoint: waypoints,
        });
        const subLabel = subEdge.label ? edgeLabels[seid] : null;
        if (subLabel) {
          const b = labelBounds(edgeLabelBox(subLabel), subLabel.lines);
          subEdgeEl.label = create('bpmndi:BPMNLabel', {
            bounds: create('dc:Bounds', { x: rn(b.x), y: rn(b.y), width: rn(b.w), height: rn(b.h) }),
          });
        }
        planeElements.push(subEdgeEl);
      }
    }
  }
}

function buildLaneDI(lanes, laneCoords, planeElements, allFlowNodeMaps) {
  for (const lane of lanes) {
    const lcc = laneCoords[lane.id];
    if (lcc) {
      planeElements.push(create('bpmndi:BPMNShape', {
        id: `${lane.id}_di`,
        bpmnElement: allFlowNodeMaps.get(lane.id) || lane.id,
        isHorizontal: true,
        bounds: create('dc:Bounds', { x: rn(lcc.x), y: rn(lcc.y), width: rn(lcc.w), height: rn(lcc.h) }),
      }));
    }
    if (lane.children?.length) {
      buildLaneDI(lane.children, laneCoords, planeElements, allFlowNodeMaps);
    }
  }
}

function buildWaypoints(pts, coords, sourceId, targetId) {
  if (pts.length >= 2) {
    return pts.map(p => create('dc:Point', { x: rn(p.x), y: rn(p.y) }));
  }
  const s = coords[sourceId], t = coords[targetId];
  if (s && t) {
    return [
      create('dc:Point', { x: rn(s.x + s.w / 2), y: rn(s.y + s.h / 2) }),
      create('dc:Point', { x: rn(t.x + t.w / 2), y: rn(t.y + t.h / 2) }),
    ];
  }
  return [];
}

function resolveMessageFlowRef(ref, processes, collapsedPools, participantMap) {
  for (const p of processes) {
    if (p.id === ref) return participantMap.get(ref);
  }
  for (const cp of (collapsedPools || [])) {
    if (cp.id === ref) return participantMap.get(ref);
  }
  // Must be a node id — return string (will be resolved from flowNodeMap)
  return ref;
}

// ═══════════════════════════════════════════════════════════════════════
// MAIN ENTRY POINT
// ═══════════════════════════════════════════════════════════════════════

/**
 * Public entry: fills MISSING edge ids on the caller's object (in place, idempotent, deterministic via
 * `assignEdgeIds`); `runPipeline` instead works on a copy.
 */
async function generateBpmnXml(lc, coordMap) {
  // A single process without an `id` gets the same deterministic one the pipeline gives it (#37).
  lc = withProcessId(lc);
  // Public entry: complete any id-less edge so geometry, XML and SVG all key on the same id (#64).
  assignEdgeIds(lc);
  const isMultiPool = lc.pools && lc.pools.length > 0;
  const processes = isMultiPool ? lc.pools : [lc];
  const collapsedPools = lc.collapsedPools || [];
  const associations = lc.associations || [];
  const hasAnyLanes = processes.some(p => (p.lanes || []).length > 0);
  const needsCollaboration = isMultiPool || hasAnyLanes || collapsedPools.length > 0;

  // 1. Top-level definitions
  const { elements: topLevelElements, markerMap: topLevelDefsMap } =
    buildTopLevelDefinitions(processes, lc.definitions);
  // 1b. One <bpmn:resource> per distinct role name (RootElements, like the definitions above).
  const { elements: resourceElements, byName: resourceByName } = buildResources(lc, processes);
  topLevelDefsMap.resources = resourceByName;
  // 1c. The root DataStores of format 2.1 store references, filled while the processes are built.
  topLevelDefsMap.dataStores = new Map();

  // 2. Build processes
  const allFlowNodeMaps = new Map();
  const processElements = [];
  // Per process (same index as processElements): every node it contains, at any depth.
  const processFlowNodeMaps = [];
  const categoryElements = [];
  for (const proc of processes) {
    // Need to infer gateway directions before building default flow map
    inferGatewayDirections(proc.nodes || [], proc.edges || []);
    const defaultFlowMap = buildDefaultFlowMap(proc);
    const { process: processEl, flowNodeMap, categories } = buildProcess(proc, defaultFlowMap, topLevelDefsMap, associations);
    // The steps a view hid from this process, in model order (any depth): `<bg:hidden ref="…"/>`.
    const hiddenIds = lc._reduction?.hidden?.get(proc.id) ?? [];
    if (hiddenIds.length > 0) {
      processEl.extensionElements = create('bpmn:ExtensionElements', {
        values: hiddenIds.map((ref) => moddle.createAny(`${EXTENSION_PREFIX}:hidden`, EXTENSION_NS, { ref })),
      });
    }
    processElements.push(processEl);
    processFlowNodeMaps.push(flowNodeMap);
    categoryElements.push(...categories);
    for (const [k, v] of flowNodeMap) allFlowNodeMaps.set(k, v);
    // Also register sequence flows
    for (const fe of processEl.get('flowElements')) {
      if (fe.$type === 'bpmn:SequenceFlow') allFlowNodeMaps.set(fe.id, fe);
    }
  }

  // 3. Collaboration
  let collaboration = null;
  const participantMap = new Map();
  if (needsCollaboration) {
    collaboration = create('bpmn:Collaboration', { id: 'Collaboration_1' });
    const participants = [];

    for (let i = 0; i < processes.length; i++) {
      const proc = processes[i];
      const part = create('bpmn:Participant', {
        id: `Participant_${proc.id}`,
        name: proc.name || '',
        processRef: processElements[i],
      });
      participants.push(part);
      participantMap.set(proc.id, part);
    }

    for (const cp of collapsedPools) {
      const part = create('bpmn:Participant', {
        id: `Participant_${cp.id}`,
        name: cp.name || '',
      });
      participants.push(part);
      participantMap.set(cp.id, part);
    }

    // Message flows
    if (lc.messageFlows) {
      const msgFlows = [];
      for (const mf of lc.messageFlows) {
        const srcRef = participantMap.get(mf.source) || allFlowNodeMaps.get(mf.source) || mf.source;
        const tgtRef = participantMap.get(mf.target) || allFlowNodeMaps.get(mf.target) || mf.target;
        const msgFlow = create('bpmn:MessageFlow', {
          id: mf.id,
          name: mf.name || '',
          sourceRef: srcRef,
          targetRef: tgtRef,
        });
        msgFlows.push(msgFlow);
        allFlowNodeMaps.set(mf.id, msgFlow);
      }
      collaboration.messageFlows = msgFlows;
    }

    collaboration.participants = participants;
  }

  // 4. Associations (at process level)
  for (const assoc of associations) {
    // A read or write of a format 2.1 step is a native data association of the step, built with
    // the process; only the link of an unrecorded access stays a plain association.
    if (assoc._access === 'read' || assoc._access === 'write') continue;
    // The first process whose TOP-LEVEL elements hold either end. Search flowElements AND
    // artifacts: an association's whole job is to tie an annotation to something, and annotations
    // live in artifacts. Looking in flowElements alone would drop exactly the associations that
    // matter.
    let owner = processElements.find((processEl) => {
      const owned = [...processEl.get('flowElements'), ...processEl.get('artifacts')];
      return owned.some(fe => fe.id === assoc.source || fe.id === assoc.target);
    });
    // Only when no process holds an end at its top level (both ends nested): the first process
    // that holds an end at any depth. The top-level lookup stays first, so an association with a
    // top-level end keeps the process it always had. Before this fallback such an association was
    // not written at all, while its BPMNEdge was, with `bpmnElement="undefined"`.
    if (!owner) {
      const index = processFlowNodeMaps.findIndex(m => m.has(assoc.source) || m.has(assoc.target));
      if (index >= 0) owner = processElements[index];
    }
    if (owner) {
      const dir = assoc.directed ? 'One' : undefined;
      const assocEl = create('bpmn:Association', {
        id: assoc.id,
        sourceRef: allFlowNodeMaps.get(assoc.source) || assoc.source,
        targetRef: allFlowNodeMaps.get(assoc.target) || assoc.target,
        associationDirection: dir,
      });
      owner.get('artifacts').push(assocEl);
      allFlowNodeMaps.set(assoc.id, assocEl);
    }
  }

  // 5. Register lane elements in allFlowNodeMaps (for DI bpmnElement refs)
  for (const proc of processes) {
    registerLaneRefs(proc.lanes || [], processElements, allFlowNodeMaps);
  }

  // 6. DI
  const diagram = buildDI(lc, coordMap, processElements, collaboration, allFlowNodeMaps, []);

  // 7. Assemble definitions
  const definitions = create('bpmn:Definitions', {
    id: 'Definitions_1',
    targetNamespace: 'http://bpmn.io/schema/bpmn',
  });
  // The origin of a 2.0 model (design 11 a): attributes, because tDefinitions has no
  // extensionElements but allows ##other attributes. `xmlns:bg` is declared explicitly — without
  // it moddle drops the attributes silently, and a model with no `bg:` element would not declare
  // it. No exporterVersion: `bg:modelVersion` names the format already.
  if (lc._modelInfo) {
    definitions.exporter = 'bpmn-generator';
    Object.assign(definitions.$attrs, {
      [`xmlns:${EXTENSION_PREFIX}`]: EXTENSION_NS,
      [`${EXTENSION_PREFIX}:modelVersion`]: lc._modelInfo.version,
      [`${EXTENSION_PREFIX}:view`]: lc._modelInfo.view,
      [`${EXTENSION_PREFIX}:catalog`]: lc._modelInfo.catalogFingerprint,
    });
  }
  // The language of the labels, after the origin attributes; only a valid tag is written, so a
  // model without one (or with an invalid one) is serialized exactly as before. No exporter: the
  // attribute is no origin marker.
  // `bg:marker="none"` on an event needs the declaration too; without such an event nothing is added.
  const language = languageTag(lc);
  // A view hid steps: the diagram lacks them (`bg:reduced`; the `bg:hidden` elements name them).
  const reduced = (lc._reduction?.hidden?.size ?? 0) > 0;
  if (reduced && !(`xmlns:${EXTENSION_PREFIX}` in definitions.$attrs)) definitions.$attrs[`xmlns:${EXTENSION_PREFIX}`] = EXTENSION_NS;
  if (reduced) definitions.$attrs[`${EXTENSION_PREFIX}:reduced`] = 'true';
  const xmlnsBg = `xmlns:${EXTENSION_PREFIX}`;
  if ((language !== null || anyMarkerNone(processes)) && !(xmlnsBg in definitions.$attrs)) {
    definitions.$attrs[xmlnsBg] = EXTENSION_NS;
  }
  if (language !== null) definitions.$attrs[`${EXTENSION_PREFIX}:language`] = language;
  // The rule set the model was judged by (set by runPipeline only); an importer reads past it.
  if (lc._rulesFingerprint) {
    if (!(xmlnsBg in definitions.$attrs)) definitions.$attrs[xmlnsBg] = EXTENSION_NS;
    definitions.$attrs[`${EXTENSION_PREFIX}:rules`] = lc._rulesFingerprint;
  }

  const rootElements = definitions.get('rootElements');

  // Top-level definitions first
  for (const el of topLevelElements) rootElements.push(el);

  // Resources next: a performer's resourceRef must resolve when the process is read. Empty for
  // every model without a `role`, so their output is unchanged.
  for (const el of resourceElements) rootElements.push(el);

  // DataStores (format 2.1) after the resources; empty for every model without a derived store.
  for (const el of topLevelDefsMap.dataStores.values()) rootElements.push(el);

  // Categories carry the Groups' labels and must be resolvable when the
  // Groups' categoryValueRef is read, so they go in ahead of the processes.
  for (const category of categoryElements) rootElements.push(category);

  // Collaboration before processes
  if (collaboration) rootElements.push(collaboration);

  // Processes
  for (const pe of processElements) rootElements.push(pe);

  // Diagrams: the main one first, then the sub-planes (only with layout.collapsedSubPlanes)
  definitions.get('diagrams').push(diagram, ...buildSubPlaneDiagrams(coordMap.subPlanes ?? [], allFlowNodeMaps));

  // 8. Serialize
  const { xml } = await moddle.toXML(definitions, { format: true, preamble: true });
  return xml;
}

function registerLaneRefs(lanes, processElements, allFlowNodeMaps) {
  for (const lane of lanes) {
    // Find the lane moddle element in the process
    for (const proc of processElements) {
      const laneSets = proc.get('laneSets');
      const found = findLaneInSets(laneSets, lane.id);
      if (found) {
        allFlowNodeMaps.set(lane.id, found);
        break;
      }
    }
    if (lane.children?.length) {
      registerLaneRefs(lane.children, processElements, allFlowNodeMaps);
    }
  }
}

function findLaneInSets(laneSets, laneId) {
  for (const ls of (laneSets || [])) {
    for (const lane of (ls.get('lanes') || [])) {
      if (lane.id === laneId) return lane;
      if (lane.childLaneSet) {
        const found = findLaneInSets([lane.childLaneSet], laneId);
        if (found) return found;
      }
    }
  }
  return null;
}

/**
 * Round-trip validate BPMN XML by parsing it back through moddle.
 * @param {string} xml - BPMN 2.0 XML string
 * @returns {Promise<{valid: boolean, warnings: string[]}>}
 */
async function validateBpmnXml(xml) {
  const { warnings } = await readWithModdle(moddle, xml);
  return {
    valid: warnings.length === 0,
    warnings: warnings.map(w => w.message || String(w)),
  };
}

export { generateBpmnXml, validateBpmnXml };
