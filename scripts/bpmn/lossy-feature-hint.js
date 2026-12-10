/**
 * H25: an element uses a feature the BPMN XML does not carry (#87, #99); the SVG draws it, except
 * inside a collapsed subprocess, which draws no children.
 *
 * Two features are drawn in the preview and written as nothing: the ad-hoc tilde (`isAdHoc`; the
 * writer emits a plain `bpmn:subProcess`) and the event markers `multiple` and `parallelMultiple`
 * (no single `<bpmn:*EventDefinition>` expresses them, so the event is written without one). Both
 * pass every rule, so without this hint the loss shows only when the `.bpmn` is opened in an editor
 * or imported again.
 *
 * The features are read from the metadata that already records the loss, not from a list of our own:
 *   - the markers are the ontology's event markers with status `lossy` (`references/ontology.jsonld`);
 *   - the fields are the `OMG_NODE_FIELD_SCOPE` rows (`types.js`) of the node itself that nothing
 *     writes (`roundTrip: 'none'`), less `extensions`: the importer fills it from a foreign element's
 *     attributes, nothing draws it, and it is no feature an author sets.
 * The marker is the one the writer writes (`resolvedMarkerOf`), as in H17. Every nesting level
 * counts, a child of a collapsed subprocess included: it is written to the XML too, so the loss is
 * real. But nothing draws it — the SVG draws the children of an expanded subprocess only (the
 * condition of svg.js and layout.js), the DI has no shape for them and drill-down handles expanded
 * subprocesses only — so its message says nothing about the SVG.
 */
import { VOCABULARY } from '../shared/ontology.js';
import { resolvedMarkerOf } from './icons.js';
import { OMG_NODE_FIELD_SCOPE, isActivity, isEvent } from './types.js';

/** Fields the importer fills and nothing draws: not reported although nothing writes them. */
const NOT_AUTHORED = new Set(['extensions']);

/** The event markers the writer cannot express (ontology status `lossy`). */
export const LOSSY_MARKERS = Object.freeze(VOCABULARY.markerNames(['lossy']));

/** The node fields nothing serialises (`roundTrip: 'none'` on the node itself), less NOT_AUTHORED. */
export const UNWRITTEN_FIELDS = Object.freeze(OMG_NODE_FIELD_SCOPE
  .filter((row) => row.on === 'self' && row.roundTrip === 'none' && !NOT_AUTHORED.has(row.field))
  .map((row) => row.field));

const LOSSY = new Set(LOSSY_MARKERS);

const named = (node) => (typeof node.name === 'string' && node.name !== '' ? ` ("${node.name}")` : '');
// `startEvent` → `start event`, `callActivity` → `call activity`; `subProcess` reads `subprocess`.
const kindOf = (node) => (node.type === 'subProcess' ? 'subprocess' : String(node.type).replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`));

/** Where a collapsed subprocess stops the drawing: svg.js and layout.js draw children only here. */
const drawsChildren = (node) => Boolean(node.isExpanded && node.nodes && node.nodes.length > 0);

const IN_COLLAPSED = ' (it sits inside a collapsed subprocess, so no diagram draws it)';

/** `drawn`: the SVG draws the node (no collapsed subprocess above it). */
function fieldMessage(node, field, drawn) {
  const who = `The ${kindOf(node)} "${node.id}"${named(node)}`;
  if (field === 'isAdHoc') {
    // svg.js draws the tilde on a drawn activity only; the XML loses the field on every node.
    const tilde = drawn && isActivity(node.type) ? 'the SVG draws the tilde, but ' : '';
    return `${who} is ad-hoc (isAdHoc): ${tilde}the .bpmn writes no ad-hoc marker, so BPMN editors and a re-import lose it${drawn ? '' : IN_COLLAPSED}.`;
  }
  return `${who} sets "${field}": the .bpmn does not carry it, so BPMN editors and a re-import lose it${drawn ? '' : IN_COLLAPSED}.`;
}

function markerMessage(node, marker, drawn) {
  const who = `The ${kindOf(node)} "${node.id}"${named(node)} has the marker "${marker}"`;
  if (drawn) return `${who}: the SVG draws it, but the .bpmn writes a plain event without an event definition, so BPMN editors and a re-import lose the marker.`;
  return `${who}: the .bpmn writes a plain event without an event definition, so BPMN editors and a re-import lose the marker${IN_COLLAPSED}.`;
}

/**
 * One H25 per element that uses such a feature, in document order (depth first, pool by pool).
 * An element with more than one gets one hint naming them all; `elements` is `[id]`.
 */
export function lossyFeatureHints(lc) {
  const pools = lc.pools && lc.pools.length > 0 ? lc.pools : [lc];
  const hints = [];
  const walk = (nodes, drawn) => {
    for (const node of nodes || []) {
      const messages = UNWRITTEN_FIELDS
        .filter((field) => Boolean(node[field]))   // truthy, as svg.js draws it
        .map((field) => fieldMessage(node, field, drawn));
      if (isEvent(node.type)) {
        const marker = resolvedMarkerOf(node);
        if (LOSSY.has(marker)) messages.push(markerMessage(node, marker, drawn));
      }
      if (messages.length > 0) hints.push({ code: 'H25', message: messages.join(' '), elements: [node.id] });
      walk(node.nodes, drawn && drawsChildren(node));
    }
  };
  for (const pool of pools) walk(pool.nodes, true);
  return hints;
}
