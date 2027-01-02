/**
 * BPMN Import Module — Round-Tripping
 * Converts BPMN 2.0 XML → Logic-Core JSON for editing and re-generation.
 *
 * Usage:
 *   node import.js input.bpmn [output.json]
 *   cat input.bpmn | node import.js - output.json
 *
 * Supports: processes, collaborations, lanes, message flows,
 *           collapsed pools, gateways, all task/event types,
 *           boundary events, loop/MI markers, data objects, associations,
 *           data input/output associations (read as directed associations).
 */

import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import {
  moddleParse, moddleToLogicCore, EVENT_SUBPROCESS_TYPES, INSTANTIATE_TYPES, findNodeDeep, extensionPrefixes, markerNoneAttribute,
  dataReferenceIds, dataAssociationEntries,
} from './moddle-import.js';
import { collectDocumentIds } from './topology.js';
import {
  isBpmnArtifact, isEvent, EVENT_DEFINITION_BY_MARKER, ACTIVITY_TYPES, CONTAINER_TYPES, nodeTypeOfTag, isAdHocTag, isSubProcessTag,
} from './types.js';
import { MARKER_NONE } from './naming/markers.js';
import { isMainModule } from '../shared/entry-point.js';
import { removeDerivedElements, DERIVED_JOIN_FLOW } from './derivations.js';
import { EXTENSION_NS } from '../shared/utils.js';
import { LANGUAGE_TAG } from './naming/index.js';
import { controlFromAttributes, securedDataToSteps } from './control-xml.js';
import { idMap } from '../shared/id-map.js';
import { quoteForMessage } from '../shared/safe-text.js';

// ═══════════════════════════════════════════════════════════════
// Simple XML parser (no dependencies, handles BPMN subset)
// ═══════════════════════════════════════════════════════════════

const withoutDeclaration = (xml) => xml.replace(/<\?xml[^?]*\?>/g, '');

const escapeXmlText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/**
 * `xml` without comments and with each CDATA section as escaped text, so that `parseElement`, which knows
 * neither, reads the content of a section as text. A processing instruction stays as it is: a comment mark
 * in it opens no comment. Linear in the length: once a closing mark is missing, it is not looked for again
 * (a lazy regular expression scans to the end for every opening mark).
 */
function withoutCommentsAndCdata(xml) {
  const opening = /<!--|<!\[CDATA\[|<\?/g;
  const missing = new Set();
  let out = '';
  let from = 0;
  for (let m = opening.exec(xml); m; m = opening.exec(xml)) {
    const closing = m[0] === '<!--' ? '-->' : m[0] === '<?' ? '?>' : ']]>';
    if (missing.has(closing)) continue;
    const start = opening.lastIndex;
    const end = xml.indexOf(closing, start);
    if (end === -1) { missing.add(closing); continue; }
    // An instruction is not cut out here: the next cut copies it along with what stands before it.
    if (closing === '?>') { opening.lastIndex = end + closing.length; continue; }
    out += xml.slice(from, m.index) + (closing === ']]>' ? escapeXmlText(xml.slice(start, end)) : '');
    from = end + closing.length;
    opening.lastIndex = from;
  }
  return out + xml.slice(from);
}

function parseXml(xml) {
  // In this order: what a CDATA section holds is text by then, so it does not read as a declaration.
  xml = withoutDeclaration(withoutCommentsAndCdata(xml)).trim();
  return parseElement(xml, 0).element;
}

function parseElement(xml, pos) {
  // Skip whitespace
  while (pos < xml.length && /\s/.test(xml[pos])) pos++;
  if (xml[pos] !== '<') return { element: null, pos };

  // Parse tag name
  const tagStart = pos;
  pos++; // skip <
  let tagName = '';
  while (pos < xml.length && !/[\s/>]/.test(xml[pos])) { tagName += xml[pos]; pos++; }

  // Parse attributes
  const attrs = idMap();
  while (pos < xml.length && xml[pos] !== '>' && !(xml[pos] === '/' && xml[pos+1] === '>')) {
    while (pos < xml.length && /\s/.test(xml[pos])) pos++;
    if (xml[pos] === '>' || (xml[pos] === '/' && xml[pos+1] === '>')) break;
    // A stray `/` is skipped. It is the one character that neither the name nor the value branch below
    // consumes, so that every turn of this loop moves `pos` on.
    if (xml[pos] === '/') { pos++; continue; }
    let attrName = '';
    while (pos < xml.length && xml[pos] !== '=' && !/[\s/>]/.test(xml[pos])) { attrName += xml[pos]; pos++; }
    if (xml[pos] === '=') {
      pos++; // skip =
      const quote = xml[pos]; pos++; // skip quote
      let attrVal = '';
      while (pos < xml.length && xml[pos] !== quote) { attrVal += xml[pos]; pos++; }
      pos++; // skip closing quote
      attrs[attrName] = decodeXmlEntities(attrVal);
    }
  }

  // Self-closing?
  if (xml[pos] === '/' && xml[pos+1] === '>') {
    return { element: { tag: tagName, attrs, children: [], text: '' }, pos: pos + 2 };
  }
  pos++; // skip >

  // Parse children and text content
  const children = [];
  let text = '';
  while (pos < xml.length) {
    // Check for closing tag
    if (xml[pos] === '<' && xml[pos+1] === '/') {
      // Skip closing tag
      while (pos < xml.length && xml[pos] !== '>') pos++;
      pos++; // skip >
      break;
    }
    if (xml[pos] === '<') {
      const child = parseElement(xml, pos);
      if (child.element) children.push(child.element);
      pos = child.pos;
    } else {
      text += xml[pos];
      pos++;
    }
  }

  return { element: { tag: tagName, attrs, children, text: decodeXmlEntities(text.trim()) }, pos };
}

/**
 * Decode XML character data in ONE pass: the five predefined entities plus decimal and hex
 * character references. One pass is what keeps `&amp;lt;` as the text `&lt;` (a chain of
 * replaces would turn it into `<`). A reference outside the Unicode range, or a surrogate, is
 * left as written instead of throwing from `String.fromCodePoint`.
 */
function decodeXmlEntities(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return s.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e[0] !== '#') return named[e];
    const code = (e[1] === 'x' || e[1] === 'X') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    if (!Number.isFinite(code) || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF)) return m;
    return String.fromCodePoint(code);
  });
}

// ═══════════════════════════════════════════════════════════════
// BPMN XML → Logic-Core Converter
// ═══════════════════════════════════════════════════════════════

/**
 * Import BPMN XML → Logic-Core JSON (async, uses bpmn-moddle).
 * Falls back to legacy parser on moddle failure.
 *
 * Derived elements are removed OUTSIDE the `try`: the bare `catch` exists for files moddle cannot
 * read, and a defect in removeDerivedElements must surface instead of quietly switching readers.
 */
async function bpmnToLogicCore(xml) {
  let raw;
  try {
    const { rootElement } = await moddleParse(xml);
    raw = moddleToLogicCore(rootElement);
  } catch {
    return bpmnToLogicCoreLegacy(xml);
  }
  return withModelLanguage(securedDataToSteps(removeDerivedElements(raw)), xml);
}

/** Legacy sync parser (custom XML parser, kept for fallback/comparison). */
function bpmnToLogicCoreLegacy(xml) {
  return withModelLanguage(securedDataToSteps(removeDerivedElements(readLegacy(xml))), xml);
}

/** `result` with `language` as its last key when the XML carries a valid `bg:language`; else unchanged. */
function withModelLanguage(result, xml) {
  const language = readModelLanguage(xml);
  if (language !== null) result.language = language;
  return result;
}

function readLegacy(xml) {
  const root = parseXml(xml);
  if (!root) throw new Error('Failed to parse BPMN XML');

  const defs = root; // <definitions>

  // Find collaboration
  const collab = findChild(defs, 'collaboration');
  const processes = findChildren(defs, 'process');
  const participants = collab ? findChildren(collab, 'participant') : [];
  const xmlMessageFlows = collab ? findChildren(collab, 'messageFlow') : [];

  // Build participant → process mapping
  const partMap = idMap();
  for (const p of participants) {
    partMap[p.attrs.id] = {
      processRef: p.attrs.processRef || null,
      name: p.attrs.name || '',
      id: p.attrs.id,
    };
  }

  // Identify collapsed pools (participants without processRef or without matching process)
  const processIds = new Set(processes.map(p => p.attrs.id));
  const expandedParts = participants.filter(p => p.attrs.processRef && processIds.has(p.attrs.processRef));
  const collapsedParts = participants.filter(p => !p.attrs.processRef || !processIds.has(p.attrs.processRef));

  const isMultiPool = expandedParts.length > 1 || collapsedParts.length > 0;

  // A Group's label lives in a CategoryValue held by a top-level Category, which
  // the Group references. Flatten them to id → value so convertProcess can
  // resolve categoryValueRef without walking back up to the root.
  const categoryValues = idMap();
  for (const child of defs.children) {
    if (stripNs(child.tag) !== 'category') continue;
    for (const cv of findChildren(child, 'categoryValue')) {
      if (cv.attrs.id) categoryValues[cv.attrs.id] = cv.attrs.value || '';
    }
  }

  // `<bpmn:resource>` RootElements, id → name, for the `role` read (a performer's resourceRef).
  const resourcesById = idMap();
  for (const child of defs.children) {
    if (stripNs(child.tag) === 'resource' && child.attrs.id) resourcesById[child.attrs.id] = child.attrs.name || '';
  }

  // Open-vs-collapsed is a DI property (BPMNShape.isExpanded), not something to
  // infer from a subprocess having content — see the same collection in
  // moddle-import.js.
  const expandedIds = new Set();
  const shapes = diagramShapes(defs);
  for (const shape of shapes) {
    if (shape.attrs.isExpanded === 'true') expandedIds.add(shape.attrs.bpmnElement);
  }

  // Convert each process; `prefixes` are those `definitions` binds to the extension namespace.
  const prefixes = extensionPrefixes(defs.attrs);
  const pools = [];
  for (const proc of processes) {
    const pool = convertProcess(proc, partMap, categoryValues, expandedIds, resourcesById, prefixes);
    pools.push(pool);
  }

  // Build collapsed pools
  const collapsedPools = collapsedParts.map(p => ({
    id: p.attrs.processRef || p.attrs.id.replace('Participant_', ''),
    name: p.attrs.name || '',
  }));

  // Build message flows
  const messageFlows = xmlMessageFlows.map(mf => ({
    id: mf.attrs.id,
    name: mf.attrs.name || '',
    source: resolveParticipantRef(mf.attrs.sourceRef, partMap),
    target: resolveParticipantRef(mf.attrs.targetRef, partMap),
  }));

  // Extract top-level definitions (error, message, signal, escalation) — OMG spec §8.4, §10.5.5
  const topLevelDefs = [];
  const defTags = { 'error': 'error', 'message': 'message', 'signal': 'signal', 'escalation': 'escalation' };
  for (const child of defs.children) {
    const tag = stripNs(child.tag);
    if (Object.hasOwn(defTags, tag)) {
      const def = { type: tag, id: child.attrs.id, name: child.attrs.name || '' };
      if (tag === 'error' && child.attrs.errorCode) def.errorCode = child.attrs.errorCode;
      if (tag === 'escalation' && child.attrs.escalationCode) def.escalationCode = child.attrs.escalationCode;
      topLevelDefs.push(def);
    }
  }

  // Build associations (from all processes, and from the subprocesses inside them at any depth)
  const associations = [];
  for (const proc of processes) readAssociations(proc, associations);
  // Then the native data associations of every process, read as directed associations.
  const dataRefIds = dataReferenceIds(pools);
  const usedIds = collectDocumentIds({ pools, collapsedPools, messageFlows, associations, definitions: topLevelDefs });
  for (const proc of processes) collectDataAssociationIds(proc, usedIds);
  for (const proc of processes) associations.push(...readDataAssociations(proc, dataRefIds, usedIds));

  // Parse bioc: color attributes from DI shapes
  for (const shape of shapes) {
    const bpmnElement = shape.attrs.bpmnElement;
    const biocStroke = shape.attrs['bioc:stroke'];
    const biocFill = shape.attrs['bioc:fill'];
    if (biocStroke || biocFill) {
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

  // Output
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

/**
 * The shapes of every BPMNDiagram, in document order. A file can hold several, e.g. one more plane
 * for the content of a collapsed sub-process. An element drawn in more than one of them keeps the
 * shapes of the first. The twin of `diagramShapesOf` in moddle-import.js.
 */
function diagramShapes(defs) {
  const seen = new Set();
  const out = [];
  for (const diagram of findChildren(defs, 'BPMNDiagram')) {
    const shapes = findChildren(findChild(diagram, 'BPMNPlane'), 'BPMNShape')
      .filter(s => s.attrs.bpmnElement && !seen.has(s.attrs.bpmnElement));
    for (const s of shapes) {
      seen.add(s.attrs.bpmnElement);
      out.push(s);
    }
  }
  return out;
}

/**
 * The plain `<association>` elements of a DOM process into `out`: the process's own first, then
 * those of each subprocess or transaction, in document order, at any depth — the containers whose
 * children `convertProcess` reads. All of them land in the model's one `associations` list, since
 * Logic-Core has no per-container one (the writer puts each back at process level, with its DI).
 * The twin of `readAssociations` in moddle-import.js, in the same order.
 */
function readAssociations(container, out) {
  for (const assoc of findChildren(container, 'association')) {
    out.push({
      id: assoc.attrs.id,
      source: assoc.attrs.sourceRef,
      target: assoc.attrs.targetRef,
      directed: assoc.attrs.associationDirection === 'One',
    });
  }
  for (const child of container.children) {
    if (isSubProcessTag(stripNs(child.tag))) readAssociations(child, out);
  }
  return out;
}

/**
 * Where the BPMN schema allows a data association: an input on an Activity or a ThrowEvent, an
 * output on an Activity or a CatchEvent. bpmn-moddle keeps them only there (it drops one on a
 * gateway, an input on a start event, an output on an end event), so the raw reader keeps them
 * only there too, or the two readers would disagree.
 */
const DATA_INPUT_OWNERS = new Set([...ACTIVITY_TYPES, 'intermediateThrowEvent', 'endEvent']);
const DATA_OUTPUT_OWNERS = new Set([...ACTIVITY_TYPES, 'startEvent', 'intermediateCatchEvent', 'boundaryEvent']);
/** An element's own data associations of one kind, if the schema allows them on its tag. */
function ownDataAssociations(element, tag, kind) {
  if (kind === 'input') return DATA_INPUT_OWNERS.has(tag) ? findChildren(element, 'dataInputAssociation') : [];
  return DATA_OUTPUT_OWNERS.has(tag) ? findChildren(element, 'dataOutputAssociation') : [];
}

/**
 * The native data associations of a DOM process, read as directed associations — the twin of
 * `readDataAssociations` in moddle-import.js over the raw DOM, with the shared rule in
 * `dataAssociationEntries`. A known difference: the `sourceRef`/`targetRef` text is taken as this
 * parser trims it, while bpmn-moddle resolves it as written, so a ref padded with whitespace may
 * be read here and missed there.
 */
function readDataAssociations(proc, dataRefIds, used) {
  const out = [];
  const visit = (container) => {
    for (const child of container.children) {
      const tag = stripNs(child.tag);
      if (!nodeTypeOfTag(tag)) continue;
      for (const da of ownDataAssociations(child, tag, 'input')) {
        out.push(...dataAssociationEntries({
          kind: 'input', id: da.attrs.id, owner: child.attrs.id,
          sourceRefs: findChildren(da, 'sourceRef').map(ref => ref.text),
        }, dataRefIds, used));
      }
      for (const da of ownDataAssociations(child, tag, 'output')) {
        out.push(...dataAssociationEntries({
          kind: 'output', id: da.attrs.id, owner: child.attrs.id, targetRef: findChild(da, 'targetRef')?.text,
        }, dataRefIds, used));
      }
      if (isSubProcessTag(tag)) visit(child);
    }
  };
  visit(proc);
  return out;
}

/**
 * The ids of the data associations of a DOM process into `used`: from the same places the moddle
 * twin collects them (allowed owners, in every flow-element container at any depth).
 */
function collectDataAssociationIds(container, used) {
  for (const child of container.children || []) {
    const tag = stripNs(child.tag);
    for (const kind of ['input', 'output']) {
      for (const da of ownDataAssociations(child, tag, kind)) if (da.attrs.id) used.add(da.attrs.id);
    }
    // Every container bpmn-moddle holds `flowElements` in (a call activity has no children to visit).
    if (CONTAINER_TYPES.has(tag)) collectDataAssociationIds(child, used);
  }
}

/**
 * One `<sequenceFlow>` as a Logic-Core edge — at process level and inside a container alike, so a
 * nested flow keeps its condition and its default mark exactly as a top-level one does.
 * `siblings` is the children of the flow's own container: the element naming it as `default` is
 * one of them.
 */
function edgeFromSeqFlow(sf, siblings = []) {
  const edge = { id: sf.attrs.id, source: sf.attrs.sourceRef, target: sf.attrs.targetRef };
  if (sf.attrs.name) edge.label = sf.attrs.name;
  const condExpr = findChild(sf, 'conditionExpression');
  if (condExpr?.text) edge.condition = condExpr.text;
  if (siblings.some(n => n.attrs?.default === sf.attrs.id)) edge.isDefault = true;
  return edge;
}

function convertProcess(proc, partMap, categoryValues = {}, expandedIds = new Set(), resourcesById = {}, prefixes = []) {
  const processId = proc.attrs.id;
  // Same order as moddle-import.js: the participant (pool header), then the process's own name, then the id.
  const processName = findPartNameForProcess(processId, partMap) || proc.attrs.name || processId;

  // Documentation
  const docEl = findChild(proc, 'documentation');
  const documentation = docEl?.text || undefined;

  // Lanes
  const laneSet = findChild(proc, 'laneSet');
  const lanes = [];
  const nodeLaneMap = idMap();

  if (laneSet) {
    parseLanes(laneSet, lanes, nodeLaneMap);
  }

  // Flow nodes
  const nodes = [];

  // Every <bpmn:dataObject> in this process, at any depth, keyed by id.
  //
  // Document-wide rather than per-container because `xsd:ID` is document-unique, so an id resolves
  // the same wherever it is looked up — and because a nested data object lives in its subprocess's
  // flowElements while the reference to it may be read from any level. Built once instead of
  // rescanning per reference.
  const dataObjectsById = idMap();
  (function indexDataObjects(element) {
    for (const c of (element.children || [])) {
      if (stripNs(c.tag) === 'dataObject' && c.attrs.id) dataObjectsById[c.attrs.id] = c;
      indexDataObjects(c);
    }
  })(proc);

  // One raw element → one Logic-Core node, recursively. Mirrors nodeFromElement
  // in moddle-import.js and buildFlowNode in bpmn-xml.js: subprocess children
  // must be read with the same field set as top-level nodes, or the round trip
  // drops data on the way back in.
  const nodeFromChild = (child, siblings) => {
    const tag = stripNs(child.tag);

    const node = {
      id: child.attrs.id,
      type: nodeTypeOfTag(tag),
      name: child.attrs.name || '',
    };

    // Artifacts keep their label somewhere other than `name`, which they are not
    // allowed to have at all. Logic-Core folds all of them back into `name`; the
    // attribute stays as the fallback for files written before that was fixed.
    if (tag === 'textAnnotation') {
      node.name = findChild(child, 'text')?.text || node.name;
    } else if (tag === 'group' && child.attrs.categoryValueRef) {
      node.name = categoryValues[child.attrs.categoryValueRef] ?? node.name;
    }

    // Lane assignment
    if (nodeLaneMap[node.id]) node.lane = nodeLaneMap[node.id];

    // Documentation
    const nodeDoc = findChild(child, 'documentation');
    if (nodeDoc?.text) node.documentation = nodeDoc.text;

    // Gateway direction → has_join
    if (child.attrs.gatewayDirection === 'Converging') node.has_join = true;

    // Non-interrupting start event (event subprocess) — only `false` is ever written (#83)
    if (tag === 'startEvent' && child.attrs.isInterrupting === 'false') node.isInterrupting = false;

    // Boundary event
    if (child.attrs.attachedToRef) {
      node.attachedTo = child.attrs.attachedToRef;
      if (child.attrs.cancelActivity === 'false') node.cancelActivity = false;
    }

    // Event marker + event-definition details
    const markerInfo = detectEventMarkerFull(child);
    if (markerInfo.marker) node.marker = markerInfo.marker;
    // `bg:marker="none"`: a plain event on purpose, read only when the event has no event definition.
    const hasDefinition = child.children.some((c) => stripNs(c.tag).endsWith('EventDefinition'));
    if (isEvent(tag) && !hasDefinition && markerNoneAttribute(child.attrs, prefixes)) node.marker = MARKER_NONE;
    if (markerInfo.linkName) node.linkName = markerInfo.linkName;
    if (markerInfo.conditionExpression) node.conditionExpression = markerInfo.conditionExpression;
    if (markerInfo.timerExpression) node.timerExpression = markerInfo.timerExpression;
    // Definition reference (issue #53): the event definition's own IDREF, or — on a send/receive
    // task — the task's attribute.
    if (markerInfo.definitionRef) node[markerInfo.definitionRef.field] = markerInfo.definitionRef.id;
    if ((tag === 'sendTask' || tag === 'receiveTask') && child.attrs.messageRef) {
      node.messageRef = child.attrs.messageRef;
    }

    // isForCompensation (OMG spec §10.3)
    if (child.attrs.isForCompensation === 'true') node.isCompensation = true;

    // isCollection is read off the companion <bpmn:dataObject>, NOT off the reference.
    //
    // OMG puts `isCollection` on DataObject; DataObjectReference has only `dataObjectRef`. This
    // used to read `child.attrs.isCollection`, which matched what the serialiser wrote at the
    // time — and both were wrong, so the round trip "worked" while every file we produced carried
    // an attribute bpmn-moddle rejected. When the write was corrected to target the DataObject,
    // this read had to move with it or the field would round-trip on no path at all. That is the
    // four-places problem CLAUDE.md's "Adding a per-node field" section describes: the write and
    // the two reads have to move together.
    //
    // `dataObjectRef` first, `<id>_do` second: the reference is the standard link and the only one
    // that works for a file another tool wrote, while the naming convention is the fallback for
    // files this project emitted before it started writing the link.
    if (tag === 'dataObjectReference') {
      const companion = dataObjectsById[child.attrs.dataObjectRef]
        ?? dataObjectsById[`${node.id}_do`];
      if (companion?.attrs.isCollection === 'true') node.isCollection = true;
    }

    // CallActivity: calledElement (OMG spec §10.3.6)
    if (tag === 'callActivity' && child.attrs.calledElement) node.calledElement = child.attrs.calledElement;

    // ScriptTask: scriptFormat + script body (OMG spec §10.3.3)
    if (tag === 'scriptTask') {
      if (child.attrs.scriptFormat) node.scriptFormat = child.attrs.scriptFormat;
      const scriptEl = findChild(child, 'script');
      if (scriptEl?.text) node.script = scriptEl.text;
    }

    // ServiceTask/SendTask/ReceiveTask: implementation, messageRef (OMG spec §10.3.3)
    if (child.attrs.implementation && child.attrs.implementation !== '##WebService' && child.attrs.implementation !== '##unspecified') {
      node.implementation = child.attrs.implementation;
    }

    // decisionRef out of our own extensionElements. findChild strips the prefix,
    // so this reads regardless of which prefix the writer chose for the namespace.
    const decisionRefEl = findChild(findChild(child, 'extensionElements'), 'decisionRef');
    if (decisionRefEl?.text) node.decisionRef = decisionRefEl.text;

    // system — same extensionElements. The text node is already decoded by `parseElement`.
    const systemEl = findChild(findChild(child, 'extensionElements'), 'system');
    if (systemEl?.text) node.system = systemEl.text;

    // control — by namespace, as moddle-import.js reads it: under a prefix bound on `definitions` or
    // on the element itself.
    const controlEl = findChildren(findChild(child, 'extensionElements'), 'control')
      .find((c) => [...prefixes, ...extensionPrefixes(c.attrs)].includes(c.tag.split(':')[0]));
    if (controlEl) node.control = controlFromAttributes(controlEl.attrs);

    // derived — the view marker, read only while the element and its onward flow are as the
    // writer left them; see readDerivedMarkerFromDom.
    const derived = readDerivedMarkerFromDom(child, siblings);
    if (derived) node._derived = derived;

    // role — the same single form moddle-import.js's `readRole` reads, over the raw DOM.
    const roleName = readRoleFromDom(child, resourcesById);
    if (roleName) node.role = roleName;

    // EventBasedGateway: eventGatewayType (OMG spec §10.6.6). `instantiate` is read one line down
    // and NOT under this guard — OMG grants it to ReceiveTask too (§10.3.3); see
    // INSTANTIATE_TYPES's doc comment in moddle-import.js.
    if (tag === 'eventBasedGateway') {
      if (child.attrs.eventGatewayType && child.attrs.eventGatewayType !== 'Exclusive') node.eventGatewayType = child.attrs.eventGatewayType;
    }
    if (INSTANTIATE_TYPES.has(tag) && child.attrs.instantiate === 'true') node.instantiate = true;

    // Event SubProcess: triggeredByEvent (OMG spec §10.3.5), also a Transaction —
    // see EVENT_SUBPROCESS_TYPES's doc comment in moddle-import.js
    if (EVENT_SUBPROCESS_TYPES.has(node.type) && child.attrs.triggeredByEvent === 'true') node.isEventSubProcess = true;

    // An ad hoc subprocess is a `subProcess` node with `isAdHoc`; see nodeTypeOfTag in types.js.
    if (isAdHocTag(tag)) node.isAdHoc = true;

    // Loop / Multi-instance with details
    const slc = findChild(child, 'standardLoopCharacteristics');
    if (slc) {
      const loopCond = findChild(slc, 'loopCondition');
      if (loopCond?.text || slc.attrs.testBefore || slc.attrs.loopMaximum) {
        node.loopType = {};
        if (loopCond?.text) node.loopType.loopCondition = loopCond.text;
        if (slc.attrs.testBefore === 'true') node.loopType.testBefore = true;
        if (slc.attrs.loopMaximum) node.loopType.loopMaximum = parseInt(slc.attrs.loopMaximum, 10);
      } else {
        node.loopType = 'standard';
      }
    }
    const mi = findChild(child, 'multiInstanceLoopCharacteristics');
    if (mi) {
      const miType = mi.attrs.isSequential === 'true' ? 'sequential' : 'parallel';
      const loopCard = findChild(mi, 'loopCardinality');
      const completionCond = findChild(mi, 'completionCondition');
      if (loopCard?.text || completionCond?.text) {
        node.multiInstance = { type: miType };
        if (loopCard?.text) node.multiInstance.loopCardinality = loopCard.text;
        if (completionCond?.text) node.multiInstance.completionCondition = completionCond.text;
      } else {
        node.multiInstance = miType;
      }
    }

    // SubProcess content — read regardless of whether the shape is expanded, and
    // recursively, so nesting survives.
    if (isSubProcessTag(tag)) {
      if (child.children && child.children.length > 0) {
        const subFlowNodes = child.children.filter(c => nodeTypeOfTag(stripNs(c.tag)));
        const subSeqFlows = findChildren(child, 'sequenceFlow');
        if (subFlowNodes.length > 0) {
          node.nodes = subFlowNodes.map(c => nodeFromChild(c, child.children));
        }
        // `edges` is keyed off the FLOW-node children, not off `subFlowNodes`, which this DOM
        // parser also fills with artifacts (it has no `flowElements`-vs-`artifacts` split to go on).
        // Without the distinction a container holding only a textAnnotation came back with
        // `edges: []` here and with no `edges` key at all from moddle-import.js — a divergence the
        // `nodes` row's contract implicitly denies, and one no fence sample reaches.
        if (subFlowNodes.some(c => !isBpmnArtifact(stripNs(c.tag)))) {
          node.edges = subSeqFlows.map(sf => edgeFromSeqFlow(sf, child.children));
        }
      }
      // Gated on the container having content — see the same gate, and the same reason, in
      // moddle-import.js.
      if (node.nodes && expandedIds.has(child.attrs.id)) node.isExpanded = true;
    }

    return node;
  };

  for (const child of proc.children) {
    if (!nodeTypeOfTag(stripNs(child.tag))) continue;
    nodes.push(nodeFromChild(child, proc.children));
  }

  // Sequence flows
  const edges = [];
  for (const sf of findChildren(proc, 'sequenceFlow')) {
    edges.push(edgeFromSeqFlow(sf, proc.children));
  }

  const result = { id: processId, name: processName, nodes, edges, lanes };
  if (documentation) result.documentation = documentation;
  return result;
}

function parseLanes(laneSet, lanes, nodeLaneMap) {
  for (const lane of findChildren(laneSet, 'lane')) {
    const laneObj = { id: lane.attrs.id, name: lane.attrs.name || lane.attrs.id };
    // Nested lanes via childLaneSet (OMG spec §10.8)
    const childLaneSet = findChild(lane, 'childLaneSet');
    if (childLaneSet) {
      laneObj.children = [];
      parseLanes(childLaneSet, laneObj.children, nodeLaneMap);
    }
    lanes.push(laneObj);
    for (const ref of findChildren(lane, 'flowNodeRef')) {
      nodeLaneMap[ref.text] = lane.attrs.id;
    }
  }
}

// What the writer puts on a derived gateway and on its onward flow (bpmn-xml.js): attributes and
// child elements. Anything else is a person's edit, including edits this reader does not read into
// Logic-Core. The twin rule over the moddle tree is `readDerivedMarker` in moddle-import.js;
// change both together.
const WRITTEN_DERIVED_ATTRS = new Set(['id', 'name', 'gatewayDirection']);
const WRITTEN_DERIVED_CHILDREN = new Set(['incoming', 'outgoing', 'extensionElements']);
const WRITTEN_ONWARD_ATTRS = new Set(['id', 'sourceRef', 'targetRef', 'name']);

/**
 * The `<bg:derived>` marker of `element` (its text, trimmed by `parseElement`), or `undefined`
 * when there is none or when the element or its one onward flow among `siblings` carries anything
 * the writer does not write, or an association among `siblings` ends at either. The onward flow
 * must carry the flow marker (`joinGatewayFlow`) as its only extension element; a flow's marker
 * is never read into the result.
 */
function readDerivedMarkerFromDom(element, siblings = []) {
  const ext = findChild(element, 'extensionElements');
  const marker = findChild(ext, 'derived')?.text;
  if (!marker) return undefined;
  if (ext.children.length !== 1 || Object.keys(ext.attrs).length > 0) return undefined;
  if (!Object.keys(element.attrs).every(a => WRITTEN_DERIVED_ATTRS.has(a))) return undefined;
  if (!element.children.every(c => WRITTEN_DERIVED_CHILDREN.has(stripNs(c.tag)))) return undefined;
  if (findChildren(element, 'extensionElements').length !== 1) return undefined;
  const outgoing = siblings.filter(c => stripNs(c.tag) === 'sequenceFlow' && c.attrs.sourceRef === element.attrs.id);
  if (outgoing.length !== 1) return undefined;
  const [onward] = outgoing;
  if (onward.attrs.name) return undefined;
  if (!Object.keys(onward.attrs).every(a => WRITTEN_ONWARD_ATTRS.has(a))) return undefined;
  // The onward flow's one child is its extensionElements, holding the flow marker and nothing else.
  if (onward.children.length !== 1 || stripNs(onward.children[0].tag) !== 'extensionElements') return undefined;
  const [onwardExt] = onward.children;
  if (Object.keys(onwardExt.attrs).length > 0 || onwardExt.children.length !== 1) return undefined;
  const [flowMarker] = onwardExt.children;
  if (stripNs(flowMarker.tag) !== 'derived' || flowMarker.text !== DERIVED_JOIN_FLOW) return undefined;
  // An association in the same container that ends at the gateway or at its onward flow was drawn
  // by a person. removeDerivedElements sees it too, since associations are read at any depth; the
  // marker is still refused here, so the reader alone never hands it on.
  const own = new Set([element.attrs.id, onward.attrs.id]);
  if (siblings.some(c => stripNs(c.tag) === 'association' && (own.has(c.attrs.sourceRef) || own.has(c.attrs.targetRef)))) return undefined;
  return marker;
}

// The ResourceRole subclasses an Activity can carry (bpmn.json: ResourceRole, Performer,
// HumanPerformer, PotentialOwner). Counted together: "exactly one" means one of ANY of them.
const RESOURCE_ROLE_TAGS = new Set(['resourceRole', 'performer', 'humanPerformer', 'potentialOwner']);

/**
 * The `role` of an activity element, read over the raw DOM — the same single form
 * `moddle-import.js`'s `readRole` reads: exactly one ResourceRole child, a `performer` or
 * `humanPerformer`, without a `resourceAssignmentExpression`, whose `resourceRef` names a
 * resource with a non-empty `name`. Anything else is not read (see the `role` row in types.js).
 */
function readRoleFromDom(element, resourcesById) {
  const roles = (element.children || []).filter(c => RESOURCE_ROLE_TAGS.has(stripNs(c.tag)));
  if (roles.length !== 1) return undefined;
  const [r] = roles;
  const tag = stripNs(r.tag);
  if (tag !== 'performer' && tag !== 'humanPerformer') return undefined;
  if (findChild(r, 'resourceAssignmentExpression')) return undefined;
  const ref = findChild(r, 'resourceRef')?.text;
  const name = ref ? resourcesById[ref] : undefined;
  return name || undefined;
}

function detectEventMarkerFull(element) {
  const markerMap = Object.fromEntries([...EVENT_DEFINITION_BY_MARKER].map(
    ([marker, def]) => [def.slice('bpmn:'.length, 'bpmn:'.length + 1).toLowerCase() + def.slice('bpmn:'.length + 1), marker]));

  const result = { marker: null };

  for (const child of element.children) {
    const tag = stripNs(child.tag);
    if (!Object.hasOwn(markerMap, tag)) continue;
    result.marker = markerMap[tag];

    // Message / signal / error / escalation: the referenced top-level definition
    const refField = { message: 'messageRef', signal: 'signalRef', error: 'errorRef', escalation: 'escalationRef' }[result.marker];
    if (refField && child.attrs[refField]) result.definitionRef = { field: refField, id: child.attrs[refField] };

    // Link event: extract name
    if (tag === 'linkEventDefinition' && child.attrs.name) {
      result.linkName = child.attrs.name;
    }

    // Conditional event: extract condition expression
    if (tag === 'conditionalEventDefinition') {
      const condEl = findChild(child, 'condition');
      if (condEl?.text) result.conditionExpression = condEl.text;
    }

    // Timer event: extract time expression
    if (tag === 'timerEventDefinition') {
      const timeDate = findChild(child, 'timeDate');
      const timeDuration = findChild(child, 'timeDuration');
      const timeCycle = findChild(child, 'timeCycle');
      if (timeDate?.text) result.timerExpression = { type: 'date', value: timeDate.text };
      else if (timeDuration?.text) result.timerExpression = { type: 'duration', value: timeDuration.text };
      else if (timeCycle?.text) result.timerExpression = { type: 'cycle', value: timeCycle.text };
    }

    break;
  }
  return result;
}

function detectEventMarker(element) {
  return detectEventMarkerFull(element).marker;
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

// ═══════════════════════════════════════════════════════════════
// XML Helpers
// ═══════════════════════════════════════════════════════════════

function stripNs(tag) {
  const i = tag.lastIndexOf(':');
  return i >= 0 ? tag.slice(i + 1) : tag;
}

function findChild(element, localName) {
  if (!element?.children) return null;
  return element.children.find(c => stripNs(c.tag) === localName) || null;
}

function findChildren(element, localName) {
  if (!element?.children) return [];
  return element.children.filter(c => stripNs(c.tag) === localName);
}

// ═══════════════════════════════════════════════════════════════
// Origin marker of a diagram generated from a format 2.0 model
// ═══════════════════════════════════════════════════════════════

/**
 * Reported by every import entry point (CLI on stderr, MCP as a second text block, HTTP as
 * `notices`) when `readModelMarker` finds the origin attributes. The import never refuses.
 */
export const MODEL_V2_IMPORT_NOTICE = 'Diagram generated from a format 2.0 model. Changes belong in the model. '
  + 'Importing yields a format 1.x model; assignments and catalogue references are lost.';

/** The code of the import notice in `shared/message-codes.js`. */
export const MODEL_V2_IMPORT_NOTICE_CODE = 'N01';

/** Reported after N01 when the diagram is one of a view that hides or merges steps (`reduced: true`). */
export const MODEL_V2_REDUCED_NOTICE = 'Diagram of a view that hides or merges steps. '
  + 'An import lacks the hidden steps and reads merged steps as a subprocess.';

/** The code of the reduced-diagram notice in `shared/message-codes.js`. */
export const MODEL_V2_REDUCED_NOTICE_CODE = 'N02';

/** The code of the notice about an ad hoc subprocess that says more than the model holds. */
export const AD_HOC_LOSS_NOTICE_CODE = 'N03';

/**
 * The notices of an import, in order: N01 for a diagram with the origin marker, then N02 when that
 * marker says `reduced`, then one N03 per ad hoc subprocess with a setting the model has no field for.
 * An empty list when none applies. Shared by every import surface.
 */
export function importNotices(xml) {
  const notices = [];
  const marker = readModelMarker(xml);
  if (marker) notices.push({ code: MODEL_V2_IMPORT_NOTICE_CODE, message: MODEL_V2_IMPORT_NOTICE });
  if (marker?.reduced) notices.push({ code: MODEL_V2_REDUCED_NOTICE_CODE, message: MODEL_V2_REDUCED_NOTICE });
  notices.push(...adHocLossNotices(xml));
  return notices;
}

const NOTICE_TEXT_MAX = 80;

/**
 * One notice per ad hoc subprocess of `xml` whose `ordering`, `completionCondition` or
 * `cancelRemainingInstances` differs from the default (parallel, none, true), in document order.
 * Logic-Core has no field for them, so the import loses them. Never throws.
 */
function adHocLossNotices(xml) {
  if (typeof xml !== 'string' || !xml.includes('adHocSubProcess')) return [];
  const notices = [];
  const visit = (container) => {
    for (const child of container.children) {
      const tag = stripNs(child.tag);
      if (!isSubProcessTag(tag)) continue;
      if (isAdHocTag(tag)) {
        const lost = adHocSettings(child);
        const name = child.attrs.name ? ` (${quoteForMessage(child.attrs.name, NOTICE_TEXT_MAX)})` : '';
        if (lost.length > 0) {
          notices.push({
            code: AD_HOC_LOSS_NOTICE_CODE,
            message: `The ad hoc subprocess ${quoteForMessage(child.attrs.id ?? '', NOTICE_TEXT_MAX)}${name} sets ${lost.join(', ')}. `
              + 'The model has no field for this, so the import loses it; a file generated from the model does not have it.',
          });
        }
      }
      visit(child);
    }
  };
  try {
    for (const proc of findChildren(parseXml(xml), 'process')) visit(proc);
  } catch { return []; }
  return notices;
}

/** The settings of an `adHocSubProcess` element that differ from the default, as text. */
function adHocSettings(element) {
  const { ordering, cancelRemainingInstances: cancel } = element.attrs;
  const condition = findChild(element, 'completionCondition');
  const lost = [];
  if (ordering && ordering !== 'Parallel') lost.push(`the ordering ${quoteForMessage(ordering, NOTICE_TEXT_MAX)}`);
  if (condition?.text) lost.push(`the completion condition ${quoteForMessage(condition.text, NOTICE_TEXT_MAX)}`);
  if (cancel === 'false' || cancel === '0') lost.push('cancelRemainingInstances="false"');
  return lost;
}

/**
 * The origin attributes a format 2.0 model leaves on `bpmn:definitions` (`modelVersion`, `view`,
 * `catalog` in the namespace `EXTENSION_NS`), or `null` when there are none or the text cannot be
 * parsed. The prefix is found by its namespace URI, so any prefix works. A foreign tool may drop
 * the attributes on saving; the diagram then reads as plain 1.x output. Reads only: what the
 * importers return is the same with or without the marker.
 */
export function readModelMarker(xml) {
  const ext = definitionsExtension(xml);
  if (!ext) return null;
  const { attrs, prefixes } = ext;
  for (const prefix of prefixes) {
    const modelVersion = attrs[`${prefix}:modelVersion`];
    if (typeof modelVersion !== 'string') continue;
    const marker = {
      modelVersion,
      view: attrs[`${prefix}:view`] ?? null,
      catalog: attrs[`${prefix}:catalog`] ?? null,
    };
    // Only a diagram a view reduced says so; every other marker keeps its three keys.
    if (attrs[`${prefix}:reduced`] === 'true') marker.reduced = true;
    return marker;
  }
  return null;
}

/**
 * The attributes of the root `definitions` element and the prefixes bound there to
 * `EXTENSION_NS`, or `null` when the text cannot be parsed or its root is no `definitions`.
 */
function definitionsExtension(xml) {
  if (typeof xml !== 'string') return null;
  let root;
  try { root = parseXml(xml); } catch { return null; }
  const attrs = root?.attrs;
  if (!attrs || stripNs(root.tag) !== 'definitions') return null;
  const prefixes = Object.keys(attrs)
    .filter((name) => name.startsWith('xmlns:') && attrs[name] === EXTENSION_NS)
    .map((name) => name.slice('xmlns:'.length));
  return { attrs, prefixes };
}

/**
 * The language tag a model left on `bpmn:definitions` (`<prefix>:language` for a prefix bound to
 * `EXTENSION_NS`, any prefix), when it matches `LANGUAGE_TAG`; else `null`. Never throws. The
 * attribute is no origin marker: `readModelMarker` and the N01 notice ignore it.
 */
export function readModelLanguage(xml) {
  const ext = definitionsExtension(xml);
  if (!ext) return null;
  for (const prefix of ext.prefixes) {
    const tag = ext.attrs[`${prefix}:language`];
    if (typeof tag === 'string' && LANGUAGE_TAG.test(tag)) return tag;
  }
  return null;
}

// ═══════════════════════════════════════════════════════════════
// MAIN
// ═══════════════════════════════════════════════════════════════

async function main() {
  const args       = process.argv.slice(2);
  const inputArg   = args[0];
  const outputPath = args[1] || null;

  if (!inputArg) {
    console.error('Usage: node import.js <input.bpmn | -> [output.json]');
    process.exit(1);
  }

  let xmlInput;
  if (inputArg === '-') {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    xmlInput = Buffer.concat(chunks).toString();
  } else {
    xmlInput = readFileSync(resolve(inputArg), 'utf8');
  }

  console.log('✓ BPMN XML loaded');

  const logicCore = await bpmnToLogicCore(xmlInput);
  console.log('✓ Logic-Core extracted');

  const json = JSON.stringify(logicCore, null, 2);

  if (outputPath) {
    writeFileSync(outputPath, json, 'utf8');
    console.log(`✓ Logic-Core JSON → ${outputPath}`);
  } else {
    console.log(json);
  }

  // Summary
  const procs = logicCore.pools || [logicCore];
  const totalNodes = procs.reduce((s, p) => s + (p.nodes || []).length, 0);
  const totalEdges = procs.reduce((s, p) => s + (p.edges || []).length, 0);
  console.log(`\n📊 Import summary:`);
  console.log(`  Processes:  ${procs.length}`);
  if (logicCore.collapsedPools?.length) console.log(`  Black-Box:  ${logicCore.collapsedPools.length}`);
  console.log(`  Nodes:      ${totalNodes}`);
  console.log(`  Edges:      ${totalEdges}`);
  for (const n of importNotices(xmlInput)) console.error(`[${n.code}] ${n.message}`);
}

export { bpmnToLogicCore, bpmnToLogicCoreLegacy, parseXml };

// Only run CLI when executed directly (not imported)
const __filename = fileURLToPath(import.meta.url);
const isDirectRun = isMainModule(import.meta.url, process.argv[1]);
if (isDirectRun) {
  main().catch(err => { console.error('Import error:', err); process.exit(1); });
}
