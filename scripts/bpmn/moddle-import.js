/**
 * bpmn-moddle Import Adapter
 * Converts BPMN 2.0 XML → Logic-Core JSON using bpmn-moddle's typed object tree.
 *
 * Replaces the custom XML parser with a standards-compliant CMOF-derived parser
 * that preserves all attributes (including unknown/extension attributes via $attrs).
 */

import { BpmnModdle } from 'bpmn-moddle';
import {
  OMG_NODE_FIELD_SCOPE, MARKER_BY_EVENT_DEFINITION, isEvent, nodeTypeOfTag, isAdHocTag, isSubProcessTag,
} from './types.js';
import { DERIVED_JOIN_FLOW } from './derivations.js';
import { EXTENSION_NS } from '../shared/utils.js';
import { controlFromAttributes } from './control-xml.js';
import { MARKER_NONE } from './naming/markers.js';
import { collectDocumentIds } from './topology.js';
import { idMap } from '../shared/id-map.js';
import { readWithModdle } from '../shared/moddle-read.js';

const moddle = new BpmnModdle();

// The class set `isEventSubProcess`/`triggeredByEvent` is allowed on, read out of the field-scope
// table `bpmn-xml.js`'s writer already trusts — rather than restated as a fourth hand-written
// copy. See the "Adding a per-node field" note in CLAUDE.md and this fix's own report for why a
// restatement is exactly the failure mode being closed.
export const EVENT_SUBPROCESS_TYPES = OMG_NODE_FIELD_SCOPE.find(f => f.field === 'isEventSubProcess').allowed;

// Read from the same table, for the same reason, and closing the same shape of gap one field over.
// OMG grants `instantiate` to `ReceiveTask` as well as `EventBasedGateway` (BPMN 2.0.2 §10.3.3 — an
// instantiating Receive Task is how a process starts on an incoming message without a message start
// event), and this read said `eventBasedGateway` alone, as did `import.js` and the writer. So a
// `<bpmn:receiveTask instantiate="true">` written by any other tool was dropped on import, and one
// authored in Logic-Core never reached the XML to begin with — the field was unreachable from both
// ends at once, which is why no round-trip test could see it. The metamodel fence in types.test.js
// is what found it.
export const INSTANTIATE_TYPES = OMG_NODE_FIELD_SCOPE.find(f => f.field === 'instantiate').allowed;

const EVENT_DEF_MAP = Object.fromEntries(MARKER_BY_EVENT_DEFINITION);

/** The prefixes `attrs` binds to `EXTENSION_NS` (`xmlns:<prefix>`), any prefix. */
export function extensionPrefixes(attrs) {
  return Object.keys(attrs ?? {})
    .filter((name) => name.startsWith('xmlns:') && attrs[name] === EXTENSION_NS)
    .map((name) => name.slice('xmlns:'.length));
}

/**
 * The name of the attribute that marks an event as plain on purpose (`<prefix>:marker="none"`, a
 * prefix of `prefixes` or one the element binds itself), or `null`. The writer puts it only on an
 * event with `marker: "none"`; the importers read it only on an event without an event definition.
 */
export function markerNoneAttribute(attrs, prefixes) {
  const all = [...prefixes, ...extensionPrefixes(attrs)];
  return all.map((p) => `${p}:marker`).find((name) => attrs?.[name] === MARKER_NONE) ?? null;
}

/**
 * One sequence flow as a Logic-Core edge — at process level and inside a container alike, so a
 * nested flow keeps its condition and its default mark exactly as a top-level one does.
 * `siblings` is the flowElements of the flow's own container: the element naming it as `default`
 * is one of them.
 */
function edgeFromFlow(el, siblings = []) {
  const edge = {
    id: el.id,
    source: el.sourceRef?.id || el.sourceRef,
    target: el.targetRef?.id || el.targetRef,
  };
  if (el.name) edge.label = el.name;
  if (el.conditionExpression?.body) edge.condition = el.conditionExpression.body;
  if (siblings.some(other => other.default?.id === el.id || other.default === el.id)) edge.isDefault = true;
  return edge;
}

/**
 * The Logic-Core `role` of an Activity, read from its `resources` (ResourceRole list), or
 * `undefined`. The one form this generator writes and the only one read back: exactly one
 * `bpmn:Performer` or `bpmn:HumanPerformer`, without a `resourceAssignmentExpression`, whose
 * `resourceRef` names a resource with a non-empty `name`. `import.js`'s `readRoleFromDom` states
 * the same rule over the raw DOM; change both together.
 */
function readRole(resourceRoles) {
  const roles = resourceRoles ?? [];
  if (roles.length !== 1) return undefined;
  const [r] = roles;
  if (r.$type !== 'bpmn:Performer' && r.$type !== 'bpmn:HumanPerformer') return undefined;
  if (r.resourceAssignmentExpression) return undefined;
  const name = r.resourceRef?.name;
  return typeof name === 'string' && name !== '' ? name : undefined;
}

// What the writer puts on a derived gateway and on its onward flow (bpmn-xml.js). Own enumerable
// keys of the moddle element: bpmn-moddle keeps references (incoming, outgoing, sourceRef,
// targetRef, default) and `$attrs`/`$parent` off that list. Anything else — documentation, a
// condition, a second extension element, a foreign attribute — is a person's edit, including the
// edits neither importer reads into Logic-Core. `import.js` states the same rule over the raw DOM;
// change both together.
const WRITTEN_DERIVED_KEYS = new Set(['$type', 'id', 'name', 'gatewayDirection', 'extensionElements']);
const WRITTEN_ONWARD_KEYS = new Set(['$type', 'id', 'name', 'extensionElements']);
const noForeignAttrs = (el) => Object.keys(el.$attrs ?? {}).length === 0;
const localName = (el) => el.$type?.split(':').pop();
const markerBody = (v) => (typeof v?.$body === 'string' ? v.$body.trim() : '');

/** True when `flow`'s extensionElements hold exactly the flow marker and nothing else. */
function carriesOnlyFlowMarker(flow) {
  const values = flow.extensionElements?.values ?? [];
  return values.length === 1 && localName(values[0]) === 'derived' && markerBody(values[0]) === DERIVED_JOIN_FLOW
    && noForeignAttrs(flow.extensionElements);
}

/**
 * The `<bg:derived>` marker of `el` (its trimmed text), or `undefined` when there is none or when
 * the element or its one onward flow carries anything the writer does not write — an edited
 * derived element is the person's and comes back unmarked — and so does one an association of
 * the same container ends at (at it or at its onward flow). The onward flow must carry the flow
 * marker (`joinGatewayFlow`) as its only extension element; a flow's marker is never read into
 * the result, so no edge carries `_derived`.
 */
function readDerivedMarker(el) {
  const values = el.extensionElements?.values ?? [];
  const markerEl = values.find(v => localName(v) === 'derived');
  const marker = markerBody(markerEl);
  if (!marker) return undefined;
  if (values.length !== 1 || !noForeignAttrs(el) || !noForeignAttrs(el.extensionElements)) return undefined;
  if (!Object.keys(el).every(key => WRITTEN_DERIVED_KEYS.has(key))) return undefined;
  const outgoing = (el.$parent?.flowElements ?? [])
    .filter(f => f.$type === 'bpmn:SequenceFlow' && (f.sourceRef?.id ?? f.sourceRef) === el.id);
  if (outgoing.length !== 1) return undefined;
  const [onward] = outgoing;
  if (onward.name || !noForeignAttrs(onward)) return undefined;
  if (!Object.keys(onward).every(key => WRITTEN_ONWARD_KEYS.has(key))) return undefined;
  if (!carriesOnlyFlowMarker(onward)) return undefined;
  // An association in the same container that ends at the gateway or at its onward flow was drawn
  // by a person. removeDerivedElements sees it too, since associations are read at any depth; the
  // marker is still refused here, so the reader alone never hands it on.
  const own = new Set([el.id, onward.id]);
  const endOf = (ref) => ref?.id ?? ref;
  if ((el.$parent?.artifacts ?? []).some(a => a.$type === 'bpmn:Association'
    && (own.has(endOf(a.sourceRef)) || own.has(endOf(a.targetRef))))) return undefined;
  return marker;
}

/**
 * The BPMNShapes of every BPMNDiagram, in document order. A file can hold several, e.g. one more
 * plane for the content of a collapsed sub-process. An element drawn in more than one of them keeps
 * the shapes of the first. The twin of `diagramShapes` in import.js.
 */
function diagramShapesOf(definitions) {
  const seen = new Set();
  const out = [];
  const keyOf = (s) => s.bpmnElement?.id ?? s.bpmnElement;
  for (const diagram of definitions.diagrams ?? []) {
    const shapes = (diagram.plane?.planeElement ?? [])
      .filter(s => s.$type === 'bpmndi:BPMNShape' && keyOf(s) && !seen.has(keyOf(s)));
    for (const s of shapes) {
      seen.add(keyOf(s));
      out.push(s);
    }
  }
  return out;
}

/**
 * Find a converted Logic-Core node by id ANYWHERE in a node tree, not only at the top level.
 *
 * The DI plane is FLAT: `buildDI` pushes a `<bpmndi:BPMNShape>` for a nested container's children
 * into the same `<bpmndi:BPMNPlane>` as a top-level node's, so a DI read that walks the plane sees
 * every shape at every depth — and then has to be able to reach the node the shape names. The
 * previous `(pool.nodes || []).find(...)` could not: it looked only at depth 0, so a coloured node
 * inside a subProcess or transaction came back with no `color` at all while the attribute sat in
 * the XML. Shared by both importers (`import.js` imports it) because both had the identical
 * top-level-only lookup and a second copy is what let the first one go unnoticed.
 *
 * @param {Array<object>|undefined} nodes
 * @param {string} id
 * @returns {object|undefined}
 */
export function findNodeDeep(nodes, id) {
  for (const n of nodes || []) {
    if (n.id === id) return n;
    const hit = findNodeDeep(n.nodes, id);
    if (hit) return hit;
  }
  return undefined;
}

/** The node types a native data association may name as its data end. */
const DATA_REFERENCE_TYPES = new Set(['dataObjectReference', 'dataStoreReference']);

/** Ids of every data object or data store reference in `pools`, at any depth. */
export function dataReferenceIds(pools) {
  const ids = new Set();
  const visit = (nodes) => {
    for (const n of nodes || []) {
      if (DATA_REFERENCE_TYPES.has(n.type) && typeof n.id === 'string') ids.add(n.id);
      visit(n.nodes);
    }
  };
  for (const pool of pools) visit(pool.nodes);
  return ids;
}

/**
 * The entries one native data association contributes, as directed 1.x associations — the rule
 * both importers share (each walks its own tree and hands over the plain values).
 *
 * `kind` 'input': one entry per `sourceRefs` id that names a data reference, from the reference
 * to `owner`. 'output': `targetRef` must name a data reference; one entry from `owner` to it.
 * The first entry keeps `id`; a later one gets `<id>_<n>` (n ≥ 2), with suffixes skipping every id
 * in `used` (which gains each minted id), as `assignEdgeIds` does. `used` holds the ids of the
 * import result plus the ids of all data associations the reader keeps — not every id in the XML
 * (a property or a DataObject id is not in it). An element without an id is
 * skipped (it could carry no DI), and so is a ref that names no data reference (a property, an
 * ioSpecification data input).
 */
export function dataAssociationEntries({ kind, id, owner, sourceRefs = [], targetRef }, dataRefIds, used) {
  if (!id || !owner) return [];
  const ends = kind === 'input'
    ? sourceRefs.filter(ref => dataRefIds.has(ref)).map(ref => ({ source: ref, target: owner }))
    : (dataRefIds.has(targetRef) ? [{ source: owner, target: targetRef }] : []);
  let n = 2;
  return ends.map((end, i) => {
    let entryId = id;
    if (i > 0) {
      while (used.has(`${id}_${n}`)) n++;
      entryId = `${id}_${n}`;
      used.add(entryId);
      n++;
    }
    return { id: entryId, source: end.source, target: end.target, directed: true };
  });
}

/**
 * The plain associations of a moddle process into `out`: the process's own `artifacts` first, then
 * those of each subprocess or transaction among its `flowElements`, in document order, at any depth
 * — the containers whose children `convertProcess` reads. bpmn-moddle keeps a container's
 * associations in its own `artifacts`, which the process-level read alone never reached: one an
 * editor drew inside a subprocess was dropped on import without a word. All of them land in the
 * model's one `associations` list, since Logic-Core has no per-container one (the writer puts each
 * back at process level, with its DI). The twin of `readAssociations` in import.js.
 */
function readAssociations(container, out) {
  for (const art of container.artifacts || []) {
    if (art.$type !== 'bpmn:Association') continue;
    out.push({
      id: art.id,
      source: art.sourceRef?.id || art.sourceRef,
      target: art.targetRef?.id || art.targetRef,
      directed: art.associationDirection === 'One',
    });
  }
  for (const el of container.flowElements || []) {
    if (isSubProcessTag(shortType(el.$type))) readAssociations(el, out);
  }
  return out;
}

/**
 * The native data associations of a moddle process, read as directed associations: every flow node
 * the importer reads (subprocess and transaction children too), in document order, a node before
 * its children, and per node its inputs before its outputs.
 */
function readDataAssociations(proc, dataRefIds, used) {
  const out = [];
  const visit = (container) => {
    for (const el of container.flowElements || []) {
      const tag = shortType(el.$type);
      if (!nodeTypeOfTag(tag)) continue;
      for (const da of el.dataInputAssociations || []) {
        out.push(...dataAssociationEntries({
          kind: 'input', id: da.id, owner: el.id,
          sourceRefs: (da.sourceRef || []).map(ref => ref?.id ?? ref),
        }, dataRefIds, used));
      }
      for (const da of el.dataOutputAssociations || []) {
        out.push(...dataAssociationEntries({
          kind: 'output', id: da.id, owner: el.id, targetRef: da.targetRef?.id ?? da.targetRef,
        }, dataRefIds, used));
      }
      if (isSubProcessTag(tag)) visit(el);
    }
  };
  visit(proc);
  return out;
}

/** The ids of every native data association in a moddle process, at any depth, into `used`. */
function collectDataAssociationIds(proc, used) {
  const visit = (container) => {
    for (const el of container.flowElements || []) {
      for (const da of [...(el.dataInputAssociations || []), ...(el.dataOutputAssociations || [])]) {
        if (da.id) used.add(da.id);
      }
      visit(el);
    }
  };
  visit(proc);
}

/**
 * A `<bpmn:textAnnotation>` or `<bpmn:group>` element → its Logic-Core node, or `null` for
 * anything else in an `artifacts` list (an Association, which is read separately).
 *
 * Shared by the process-level artifact walk and the CONTAINER-level one, and that sharing is the
 * point: bpmn-moddle parks an Artifact in `artifacts`, never in `flowElements`, at every level. The
 * process-level walk was added when annotations and groups turned out to be dropped on import; the
 * container-level one was not, so the identical defect stayed alive one level down — a
 * `textAnnotation` inside a subProcess was written to the XML and never read back. One function
 * now, so the next level cannot diverge from this one.
 *
 * @param {object} el bpmn-moddle element from an `artifacts` list
 * @returns {object|null}
 */
function artifactFromElement(el) {
  const type = shortType(el.$type);
  if (type !== 'textAnnotation' && type !== 'group') return null;

  // Logic-Core keeps every label in `name`; BPMN splits it per artifact class.
  // The fallback reads $attrs because `name` is not in the Artifact descriptor:
  // moddle cannot map it onto the element and parks it there instead — the very
  // behaviour that let the old, invalid output pass unnoticed. Files written
  // before the fix are recovered through exactly that channel.
  let name = el.name || el.$attrs?.name || '';
  if (type === 'textAnnotation') name = el.text || name;
  if (type === 'group') name = el.categoryValueRef?.value || name;

  const node = { id: el.id, type, name };
  if (el.documentation?.[0]?.text) node.documentation = el.documentation[0].text;
  return node;
}

/**
 * Parse BPMN XML using bpmn-moddle.
 * @param {string} xml - BPMN 2.0 XML string
 * @returns {Promise<{rootElement: object, warnings: string[]}>}
 */
async function moddleParse(xml) {
  const { rootElement, warnings } = await readWithModdle(moddle, xml);
  return { rootElement, warnings: warnings.map(w => w.message || String(w)) };
}

/**
 * Convert bpmn-moddle root element to Logic-Core JSON.
 * @param {object} definitions - bpmn:Definitions moddle element
 * @returns {object} Logic-Core JSON
 */
function moddleToLogicCore(definitions) {
  const collaboration = definitions.rootElements?.find(e => e.$type === 'bpmn:Collaboration');
  const processes = definitions.rootElements?.filter(e => e.$type === 'bpmn:Process') || [];

  // Build participant → process mapping
  const participants = collaboration?.participants || [];
  const partMap = idMap();
  for (const p of participants) {
    partMap[p.id] = {
      processRef: p.processRef?.id || null,
      name: p.name || '',
      id: p.id,
    };
  }

  // Identify collapsed/expanded pools
  const processIds = new Set(processes.map(p => p.id));
  const expandedParts = participants.filter(p => p.processRef && processIds.has(p.processRef.id));
  const collapsedParts = participants.filter(p => !p.processRef || !processIds.has(p.processRef.id));
  const isMultiPool = expandedParts.length > 1 || collapsedParts.length > 0;

  // Whether a subprocess is drawn open or collapsed is recorded in the DI, on
  // BPMNShape.isExpanded — not by whether it happens to contain flowElements.
  // Inferring it from content presence (the previous behaviour) turns every
  // legitimately collapsed-but-drillable subprocess into an expanded one on
  // re-import, and silently changes the diagram.
  const expandedIds = new Set();
  const shapes = diagramShapesOf(definitions);
  for (const diElement of shapes) {
    if (diElement.isExpanded === true) expandedIds.add(diElement.bpmnElement?.id ?? diElement.bpmnElement);
  }

  // Convert each process
  const prefixes = extensionPrefixes(definitions.$attrs);
  const pools = processes.map(proc => convertProcess(proc, partMap, expandedIds, prefixes));

  // Collapsed pools
  const collapsedPools = collapsedParts.map(p => ({
    id: p.processRef?.id || p.id.replace('Participant_', ''),
    name: p.name || '',
  }));

  // Message flows
  const messageFlows = (collaboration?.messageFlows || []).map(mf => ({
    id: mf.id,
    name: mf.name || '',
    source: resolveParticipantRef(mf.sourceRef?.id, partMap),
    target: resolveParticipantRef(mf.targetRef?.id, partMap),
  }));

  // Top-level definitions (error, message, signal, escalation)
  const topLevelDefs = [];
  for (const el of definitions.rootElements || []) {
    if (el.$type === 'bpmn:Error') {
      const def = { type: 'error', id: el.id, name: el.name || '' };
      if (el.errorCode) def.errorCode = el.errorCode;
      topLevelDefs.push(def);
    } else if (el.$type === 'bpmn:Message') {
      topLevelDefs.push({ type: 'message', id: el.id, name: el.name || '' });
    } else if (el.$type === 'bpmn:Signal') {
      topLevelDefs.push({ type: 'signal', id: el.id, name: el.name || '' });
    } else if (el.$type === 'bpmn:Escalation') {
      const def = { type: 'escalation', id: el.id, name: el.name || '' };
      if (el.escalationCode) def.escalationCode = el.escalationCode;
      topLevelDefs.push(def);
    }
  }

  // Associations (from all processes, and from the subprocesses inside them at any depth)
  const associations = [];
  for (const proc of processes) readAssociations(proc, associations);
  // Then the native data associations of every process, read as directed associations.
  const dataRefIds = dataReferenceIds(pools);
  const usedIds = collectDocumentIds({ pools, collapsedPools, messageFlows, associations, definitions: topLevelDefs });
  for (const proc of processes) collectDataAssociationIds(proc, usedIds);
  for (const proc of processes) associations.push(...readDataAssociations(proc, dataRefIds, usedIds));

  // Parse bioc: colors from DI
  for (const diElement of shapes) {
    const bpmnElement = diElement.bpmnElement?.id;
    // Read the PARSED properties first, `$attrs` only as a fallback — and that order is the
    // whole fix. bpmn-moddle ships the bpmn.io colour package as a registered extension
    // (`resources/bpmn-io/json/bioc.json`: `ColoredShape extends bpmndi:BPMNShape` with
    // `stroke` and `fill`), so a `bioc:`-prefixed attribute is a KNOWN property and moddle
    // materialises it under its local name on the shape itself. `$attrs` is the bag for
    // attributes moddle does not recognise, and it is therefore `{}` here — measured:
    // `Object.keys(shape)` is `$type,id,stroke,fill,bounds` and `$attrs` is empty, whether or
    // not the file declares `xmlns:bioc`. So the `$attrs`-only read could never match, and
    // `color` was lost on this path — the primary one — while `import.js`'s own DOM parser
    // (which sees raw attribute names) recovered it. The `$attrs` fallback stays for a file
    // written against some other colour namespace that moddle has no package for.
    const biocStroke = diElement.stroke ?? diElement.$attrs?.['bioc:stroke'];
    const biocFill = diElement.fill ?? diElement.$attrs?.['bioc:fill'];
    if (bpmnElement && (biocStroke || biocFill)) {
      for (const pool of pools) {
        const node = findNodeDeep(pool.nodes, bpmnElement);
        if (node) {
          node.color = {};
          if (biocStroke) node.color.stroke = biocStroke;
          if (biocFill) node.color.fill = biocFill;
          break;
        }
      }
    }
  }

  // Build output
  if (isMultiPool || pools.length > 1) {
    const result = { pools, collapsedPools, messageFlows };
    if (associations.length > 0) result.associations = associations;
    if (topLevelDefs.length > 0) result.definitions = topLevelDefs;
    return result;
  } else if (pools.length === 1) {
    const result = pools[0];
    if (associations.length > 0) result.associations = associations;
    if (topLevelDefs.length > 0) result.definitions = topLevelDefs;
    return result;
  }

  return { id: 'Process_1', name: 'Empty', nodes: [], edges: [], lanes: [] };
}

function convertProcess(proc, partMap, expandedIds = new Set(), prefixes = []) {
  const processId = proc.id;
  // The pool header first: an editor renames a pool on its participant and leaves the process's
  // own name as it was. The process name serves a process without a named participant (a single
  // process without lanes has none), the id the rest.
  const processName = findPartNameForProcess(processId, partMap) || proc.name || processId;
  const documentation = proc.documentation?.[0]?.text || undefined;

  // Lanes (recursive)
  const lanes = [];
  const nodeLaneMap = idMap();
  if (proc.laneSets?.length) {
    for (const laneSet of proc.laneSets) {
      parseLanes(laneSet, lanes, nodeLaneMap);
    }
  }

  // Flow nodes
  const nodes = [];

  // Every DataObject in this process, at any depth, keyed by id — the fallback path for a file
  // that carries no `dataObjectRef`. See the twin index in import.js.
  const dataObjectsById = idMap();
  (function indexDataObjects(container) {
    for (const el of (container.flowElements || [])) {
      if (shortType(el.$type) === 'dataObject' && el.id) dataObjectsById[el.id] = el;
      indexDataObjects(el);
    }
  })(proc);

  /**
   * One moddle flow element → one Logic-Core node, recursively.
   *
   * The mirror image of buildFlowNode in bpmn-xml.js, and it exists for the same
   * reason: the child branch here used to read back only {id, type, name, marker},
   * so documentation, loop/multi-instance, script, calledElement and attachedTo
   * were dropped on import even once the exporter emitted them. Export and import
   * have to agree field for field, or the round trip loses data in one direction
   * while both sides individually look fine.
   */
  const nodeFromElement = (el) => {
    const tag = shortType(el.$type);
    const type = nodeTypeOfTag(tag);
    const node = { id: el.id, type, name: el.name || '' };

    // Lane assignment
    if (nodeLaneMap[node.id]) node.lane = nodeLaneMap[node.id];

    // Documentation
    if (el.documentation?.[0]?.text) node.documentation = el.documentation[0].text;

    // Gateway direction
    if (el.gatewayDirection === 'Converging') node.has_join = true;

    // Non-interrupting start event (event subprocess) — only `false` is ever written (#83)
    if (el.$type === 'bpmn:StartEvent' && el.isInterrupting === false) node.isInterrupting = false;

    // Boundary event
    if (el.attachedToRef) {
      node.attachedTo = el.attachedToRef.id || el.attachedToRef;
      if (el.cancelActivity === false) node.cancelActivity = false;
    }

    // Event markers + details
    const markerInfo = detectEventMarkerModdle(el);
    if (markerInfo.marker) node.marker = markerInfo.marker;
    // `bg:marker="none"`: a plain event on purpose. An event definition wins over the attribute
    // (a foreign tool may have given the event a trigger and kept the attribute); either way the
    // attribute is no foreign attribute, so the legacy importer and this one give the same model.
    const noneAttr = isEvent(type) ? markerNoneAttribute(el.$attrs, prefixes) : null;
    if (noneAttr && !(el.eventDefinitions?.length)) node.marker = MARKER_NONE;
    if (markerInfo.linkName) node.linkName = markerInfo.linkName;
    if (markerInfo.conditionExpression) node.conditionExpression = markerInfo.conditionExpression;
    if (markerInfo.timerExpression) node.timerExpression = markerInfo.timerExpression;
    // Definition reference (issue #53): the event definition's own IDREF, or — on a send/receive
    // task — the task's. bpmn-moddle resolves the IDREF into the definition element.
    if (markerInfo.definitionRef) node[markerInfo.definitionRef.field] = markerInfo.definitionRef.id;
    if ((type === 'sendTask' || type === 'receiveTask') && el.messageRef) {
      node.messageRef = el.messageRef.id || el.messageRef;
    }

    // isForCompensation
    if (el.isForCompensation === true) node.isCompensation = true;

    // isCollection is read off the companion DataObject, NOT off the reference — OMG puts the
    // attribute there, and the serialiser writes it there. See the twin comment in import.js for
    // why the read had to move when the write did.
    //
    // bpmn-moddle RESOLVES `dataObjectRef` into the DataObject object itself rather than leaving
    // an id string, so the first branch reads the element directly. The `<id>_do` fallback goes
    // through the id index for files written before the link was emitted.
    if (type === 'dataObjectReference') {
      const companion = el.dataObjectRef ?? dataObjectsById[`${node.id}_do`];
      if (companion?.isCollection === true) node.isCollection = true;
    }

    // CallActivity: calledElement
    if (type === 'callActivity' && el.calledElement) node.calledElement = el.calledElement;

    // ScriptTask: scriptFormat + script body
    if (type === 'scriptTask') {
      if (el.scriptFormat) node.scriptFormat = el.scriptFormat;
      if (el.script) node.script = el.script;
    }

    // Implementation (skip defaults)
    if (el.implementation && el.implementation !== '##WebService' && el.implementation !== '##unspecified') {
      node.implementation = el.implementation;
    }

    // decisionRef out of our own extensionElements. Matched on the local name so
    // a file written with a different prefix for the same namespace still reads.
    const decisionRefEl = (el.extensionElements?.values ?? [])
      .find(v => v.$type?.split(':').pop() === 'decisionRef');
    if (decisionRefEl?.$body) node.decisionRef = decisionRefEl.$body;

    // system — same extensionElements, same local-name match.
    const systemEl = (el.extensionElements?.values ?? [])
      .find(v => v.$type?.split(':').pop() === 'system');
    if (systemEl?.$body) node.system = systemEl.$body;

    // control — the marking of an approval. By namespace, not by local name alone: "control" is a
    // name other tools use for elements of their own.
    const controlEl = (el.extensionElements?.values ?? [])
      .find(v => localName(v) === 'control' && v.$descriptor?.ns?.uri === EXTENSION_NS);
    if (controlEl) node.control = controlFromAttributes(controlEl);

    // derived — the marker a view's element carries (bpmn-xml.js), read only while the element and
    // its onward flow are still as the writer left them. removeDerivedElements in derivations.js
    // reads it and never lets it into an import result.
    const derived = readDerivedMarker(el);
    if (derived) node._derived = derived;

    // role — exactly ONE performer or humanPerformer whose resourceRef resolves to a resource with
    // a name. bpmn-moddle has already resolved the IDREF to the Resource element. Other forms a
    // foreign file may use (a resourceAssignmentExpression, several performers, a nameless
    // resource, a potentialOwner) are not read: Logic-Core holds one role per activity, and
    // guessing which of several is "the" role would invent a fact. See the `role` row in types.js.
    const roleName = readRole(el.resources);
    if (roleName) node.role = roleName;

    // EventBasedGateway. `eventGatewayType` really is this one class's attribute; `instantiate` is
    // not, and reading them together is what hid that for as long as it did.
    if (type === 'eventBasedGateway') {
      if (el.eventGatewayType && el.eventGatewayType !== 'Exclusive') node.eventGatewayType = el.eventGatewayType;
    }
    if (INSTANTIATE_TYPES.has(type) && el.instantiate === true) node.instantiate = true;

    // Event SubProcess (also a Transaction — see EVENT_SUBPROCESS_TYPES above)
    if (EVENT_SUBPROCESS_TYPES.has(type) && el.triggeredByEvent === true) node.isEventSubProcess = true;

    // An ad hoc subprocess is a `subProcess` node with `isAdHoc`; see nodeTypeOfTag in types.js.
    if (isAdHocTag(tag)) node.isAdHoc = true;

    // Loop / Multi-instance
    if (el.loopCharacteristics) {
      const lc = el.loopCharacteristics;
      if (lc.$type === 'bpmn:StandardLoopCharacteristics') {
        const loopCond = lc.loopCondition?.body;
        if (loopCond || lc.testBefore || lc.loopMaximum != null) {
          node.loopType = {};
          if (loopCond) node.loopType.loopCondition = loopCond;
          if (lc.testBefore === true) node.loopType.testBefore = true;
          if (lc.loopMaximum != null) node.loopType.loopMaximum = parseInt(lc.loopMaximum, 10);
        } else {
          node.loopType = 'standard';
        }
      } else if (lc.$type === 'bpmn:MultiInstanceLoopCharacteristics') {
        const miType = lc.isSequential === true ? 'sequential' : 'parallel';
        const loopCard = lc.loopCardinality?.body;
        const completionCond = lc.completionCondition?.body;
        if (loopCard || completionCond) {
          node.multiInstance = { type: miType };
          if (loopCard) node.multiInstance.loopCardinality = loopCard;
          if (completionCond) node.multiInstance.completionCondition = completionCond;
        } else {
          node.multiInstance = miType;
        }
      }
    }

    // SubProcess content — read whether or not the shape is expanded, and
    // recursively, so a subprocess inside a subprocess keeps its own children.
    if (isSubProcessTag(tag)) {
      // The container's own artifacts, read from `artifacts` and NOT from `flowElements` — the
      // same split bpmn-moddle applies at process level. Appended after the flow-node children so
      // the order matches what `buildFlowNode` writes (flow elements, then artifacts).
      const subArtifacts = (el.artifacts || []).map(artifactFromElement).filter(Boolean);

      const subFlowNodes = (el.flowElements || []).filter(c => nodeTypeOfTag(shortType(c.$type)));
      const subSeqFlows = (el.flowElements || []).filter(c => c.$type === 'bpmn:SequenceFlow');
      if (subFlowNodes.length > 0 || subArtifacts.length > 0) {
        node.nodes = [...subFlowNodes.map(nodeFromElement), ...subArtifacts];
      }
      if (subFlowNodes.length > 0) {
        node.edges = subSeqFlows.map(sf => edgeFromFlow(sf, el.flowElements));
      }
      // Gated on the container having content, mirroring the write side exactly: `bpmn-xml.js`
      // emits `isExpanded` only for a container with children (`node.isExpanded && node.nodes`), so
      // a childless one never carries the attribute to read back. Ungating this read alone would
      // recover nothing our own writer produces — see the `isExpanded` row in `types.js` for the
      // three places that loss actually lives.
      if (node.nodes && expandedIds.has(el.id)) node.isExpanded = true;
    }

    // Preserve unknown extension attributes for round-trip (Phase B)
    // The `bg:marker` attribute read above is the marker, not an unknown attribute.
    const foreignAttrs = Object.fromEntries(Object.entries(el.$attrs ?? {}).filter(([name]) => name !== noneAttr));
    if (Object.keys(foreignAttrs).length > 0) {
      if (!node.extensions) node.extensions = {};
      node.extensions.$attrs = foreignAttrs;
    }

    return node;
  };

  for (const el of proc.flowElements || []) {
    if (!nodeTypeOfTag(shortType(el.$type))) continue;
    nodes.push(nodeFromElement(el));
  }

  // Artifacts. bpmn-moddle parks TextAnnotation and Group in proc.artifacts, not
  // in proc.flowElements — they are Artifacts, not FlowElements — so the loop
  // above never sees them. Skipping this dropped every annotation and group on
  // import and left their associations pointing at ids that no longer existed.
  for (const el of proc.artifacts || []) {
    const node = artifactFromElement(el);
    if (!node) continue;
    if (nodeLaneMap[node.id]) node.lane = nodeLaneMap[node.id];
    nodes.push(node);
  }

  // Sequence flows
  const edges = [];
  for (const el of proc.flowElements || []) {
    if (el.$type !== 'bpmn:SequenceFlow') continue;
    edges.push(edgeFromFlow(el, proc.flowElements));
  }

  const result = { id: processId, name: processName, nodes, edges, lanes };
  if (documentation) result.documentation = documentation;
  return result;
}

function parseLanes(laneSet, lanes, nodeLaneMap) {
  for (const lane of laneSet.lanes || []) {
    const laneObj = { id: lane.id, name: lane.name || lane.id };
    // Nested lanes via childLaneSet
    if (lane.childLaneSet) {
      laneObj.children = [];
      parseLanes(lane.childLaneSet, laneObj.children, nodeLaneMap);
    }
    lanes.push(laneObj);
    for (const ref of lane.flowNodeRef || []) {
      const refId = ref.id || ref;
      nodeLaneMap[refId] = lane.id;
    }
  }
}

function detectEventMarkerModdle(element) {
  const result = { marker: null };
  const eventDefs = element.eventDefinitions || [];
  if (eventDefs.length === 0) return result;

  const def = eventDefs[0];
  const marker = EVENT_DEF_MAP[def.$type];
  if (!marker) return result;

  result.marker = marker;

  // Message / signal / error / escalation: the referenced top-level definition
  const refField = { message: 'messageRef', signal: 'signalRef', error: 'errorRef', escalation: 'escalationRef' }[marker];
  const refTarget = refField && def[refField];
  if (refTarget) result.definitionRef = { field: refField, id: refTarget.id || refTarget };

  // Link event: extract name
  if (def.$type === 'bpmn:LinkEventDefinition' && def.name) {
    result.linkName = def.name;
  }

  // Conditional event: extract condition
  if (def.$type === 'bpmn:ConditionalEventDefinition' && def.condition?.body) {
    result.conditionExpression = def.condition.body;
  }

  // Timer event: extract time expression
  if (def.$type === 'bpmn:TimerEventDefinition') {
    if (def.timeDate?.body) result.timerExpression = { type: 'date', value: def.timeDate.body };
    else if (def.timeDuration?.body) result.timerExpression = { type: 'duration', value: def.timeDuration.body };
    else if (def.timeCycle?.body) result.timerExpression = { type: 'cycle', value: def.timeCycle.body };
  }

  return result;
}

function resolveParticipantRef(ref, partMap) {
  if (partMap[ref]) {
    return partMap[ref].processRef || ref.replace('Participant_', '');
  }
  return ref;
}

function findPartNameForProcess(processId, partMap) {
  for (const p of Object.values(partMap)) {
    if (p.processRef === processId) return p.name;
  }
  return null;
}

function shortType(moddleType) {
  // 'bpmn:UserTask' → 'userTask'
  const name = moddleType.replace(/^bpmn:/, '');
  return name.charAt(0).toLowerCase() + name.slice(1);
}

export { moddleParse, moddleToLogicCore };
