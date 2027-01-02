/**
 * H25: an element uses a feature the BPMN XML does not carry (#87, #99); the SVG draws it, except
 * inside a collapsed subprocess, which draws no children.
 *
 * Two features are drawn in the preview and written as nothing: the ad-hoc tilde of `isAdHoc` on a node
 * that is no `subProcess` (an ad hoc subprocess is written as `bpmn:adHocSubProcess`; BPMN has no
 * other ad hoc element) and the event markers `multiple` and `parallelMultiple`
 * (no single `<bpmn:*EventDefinition>` expresses them, so the event is written without one). Both
 * pass every rule, so without this hint the loss shows only when the `.bpmn` is opened in an editor
 * or imported again.
 *
 * The features are read from the metadata that already records the loss, not from a list of our own:
 *   - the markers are the ontology's event markers with status `lossy` (`references/ontology.jsonld`);
 *   - the fields are the `OMG_NODE_FIELD_SCOPE` rows (`types.js`) of the node itself that nothing
 *     writes (`roundTrip: 'none'`), less `extensions`: the importer fills it from a foreign element's
 *     attributes, nothing draws it, and it is no feature an author sets; and `isAdHoc`, which picks the
 *     element (`shape: 'elementClass'`) and is lost wherever `isAdHocSubProcess` says no.
 * The marker is the one the writer writes (`resolvedMarkerOf`), as in H17. Every nesting level
 * counts, a child of a collapsed subprocess included: it is written to the XML too, so the loss is
 * real. But nothing draws it — the SVG draws the children of an expanded subprocess only (the
 * condition of svg.js and layout.js), the DI has no shape for them and drill-down handles expanded
 * subprocesses only — so its message says nothing about the SVG. With `layout.collapsedSubPlanes`
 * a sub-plane of the `.bpmn` draws it, without the feature, and the message says that instead.
 */
import { VOCABULARY } from '../shared/ontology.js';
import { resolvedMarkerOf } from './icons.js';
import { OMG_NODE_FIELD_SCOPE, isActivity, isAdHocSubProcess, isEvent } from './types.js';

/** Fields the importer fills and nothing draws: not reported although nothing writes them. */
const NOT_AUTHORED = new Set(['extensions']);

/** The event markers the writer cannot express (ontology status `lossy`). */
export const LOSSY_MARKERS = Object.freeze(VOCABULARY.markerNames(['lossy']));

/** The node fields that are not written, or only on some nodes (`isWritten`), less NOT_AUTHORED. */
export const UNWRITTEN_FIELDS = Object.freeze(OMG_NODE_FIELD_SCOPE
  .filter((row) => row.on === 'self' && (row.roundTrip === 'none' || row.shape === 'elementClass') && !NOT_AUTHORED.has(row.field))
  .map((row) => row.field));

/** Does the XML carry `field` of this node after all? */
const isWritten = (node, field) => field === 'isAdHoc' && isAdHocSubProcess(node);

const LOSSY = new Set(LOSSY_MARKERS);

const named = (node) => (typeof node.name === 'string' && node.name !== '' ? ` ("${node.name}")` : '');
// `startEvent` → `start event`, `callActivity` → `call activity`; `subProcess` reads `subprocess`.
const kindOf = (node) => (node.type === 'subProcess' ? 'subprocess' : String(node.type).replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`));

/** Where a collapsed subprocess stops the drawing: svg.js and layout.js draw children only here. */
const drawsChildren = (node) => Boolean(node.isExpanded && node.nodes && node.nodes.length > 0);

const IN_COLLAPSED = ' (it sits inside a collapsed subprocess, so no diagram draws it)';
const IN_SUB_PLANE = ' (it sits inside a collapsed subprocess: only its sub-plane in the .bpmn draws it, without that)';

/** `undrawn`: '' when the SVG draws the node, else the clause that says what draws it (IN_COLLAPSED, IN_SUB_PLANE). */
function fieldMessage(node, field, undrawn) {
  const who = `The ${kindOf(node)} "${node.id}"${named(node)}`;
  if (field === 'isAdHoc') {
    // svg.js draws the tilde on a drawn activity only; the XML loses the field on every node.
    const tilde = undrawn === '' && isActivity(node.type) ? 'the SVG draws the tilde, but ' : '';
    return `${who} is ad-hoc (isAdHoc): ${tilde}the .bpmn writes no ad-hoc marker, so BPMN editors and a re-import lose it${undrawn}.`;
  }
  return `${who} sets "${field}": the .bpmn does not carry it, so BPMN editors and a re-import lose it${undrawn}.`;
}

function markerMessage(node, marker, undrawn) {
  const who = `The ${kindOf(node)} "${node.id}"${named(node)} has the marker "${marker}"`;
  if (undrawn === '') return `${who}: the SVG draws it, but the .bpmn writes a plain event without an event definition, so BPMN editors and a re-import lose the marker.`;
  return `${who}: the .bpmn writes a plain event without an event definition, so BPMN editors and a re-import lose the marker${undrawn}.`;
}

/**
 * One H25 per element that uses such a feature, in document order (depth first, pool by pool).
 * An element with more than one gets one hint naming them all; `elements` is `[id]`.
 * `subPlanes`: the `.bpmn` has a sub-plane for every collapsed subprocess.
 */
export function lossyFeatureHints(lc, { subPlanes = false } = {}) {
  const pools = lc.pools && lc.pools.length > 0 ? lc.pools : [lc];
  const hints = [];
  const inCollapsed = subPlanes ? IN_SUB_PLANE : IN_COLLAPSED;
  const walk = (nodes, undrawn) => {
    for (const node of nodes || []) {
      const messages = UNWRITTEN_FIELDS
        .filter((field) => Boolean(node[field]) && !isWritten(node, field))   // truthy, as svg.js draws it
        .map((field) => fieldMessage(node, field, undrawn));
      if (isEvent(node.type)) {
        const marker = resolvedMarkerOf(node);
        if (LOSSY.has(marker)) messages.push(markerMessage(node, marker, undrawn));
      }
      if (messages.length > 0) hints.push({ code: 'H25', message: messages.join(' '), elements: [node.id] });
      walk(node.nodes, undrawn === '' && drawsChildren(node) ? '' : inCollapsed);
    }
  };
  for (const pool of pools) walk(pool.nodes, '');
  return hints;
}
