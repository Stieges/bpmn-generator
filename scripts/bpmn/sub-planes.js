/**
 * Sub-planes: a diagram of its own for every collapsed container with children.
 *
 * The main diagram draws a collapsed subprocess as one box, so its children have no diagram
 * interchange and an editor shows an empty level when the reader drills down. `layoutSubPlanes`
 * lays the content of each such container out as a model of its own, with the passes and options of
 * the main diagram (layoutStage); bpmn-xml.js writes one more `BPMNDiagram` per entry.
 */
import { collectDocumentIds } from './topology.js';
import { isArtifact } from './types.js';
import { mintId } from './derivations.js';
import { layoutStage } from './layout-stage.js';
import { checkDiagramIntegrity } from './di-check.js';

/**
 * Every node with children that is drawn collapsed, in document order (a container before its own
 * content) and at any depth: also inside an expanded and inside another collapsed container.
 */
export function collapsedContainers(lc) {
  const found = [];
  const walk = (nodes) => {
    for (const node of nodes ?? []) {
      if (!node.nodes?.length) continue;
      if (!node.isExpanded) found.push(node);
      walk(node.nodes);
    }
  };
  for (const proc of lc.pools ?? [lc]) walk(proc.nodes);
  return found;
}

/**
 * The content of a container as a single-process model: a copy, without the lanes of the main diagram
 * and without the artifacts (notes, groups, data references) inside a container collapsed further in.
 * Such an artifact is drawn in the plane of its own container; `placeArtifacts` would give it a place
 * here as well, and the diagram checks would judge a place nothing is drawn at.
 */
function containerModel(container) {
  const { nodes, edges = [] } = JSON.parse(JSON.stringify({ nodes: container.nodes, edges: container.edges }));
  const drawnHere = (list, inCollapsed) => {
    const kept = inCollapsed ? list.filter((node) => !isArtifact(node.type)) : list;
    for (const node of kept) {
      delete node.lane;
      if (node.nodes) node.nodes = drawnHere(node.nodes, inCollapsed || !node.isExpanded);
    }
    return kept;
  };
  return { id: container.id, name: container.name, nodes: drawnHere(nodes, false), edges };
}

/**
 * Lay out one plane per collapsed container. `lc` is the model runPipeline lays out, after validation,
 * derivations and label breaks; it is not changed, and the content is not validated again.
 * `elkWrapping` stays with the main diagram: it is never handed down into a subprocess.
 * @returns {Promise<Array<{ containerId: string, diagramId: string, planeId: string, lc: object, coordMap: object }>>}
 */
export async function layoutSubPlanes(lc, opts) {
  // Every id the file can hold: those of the document, what the writer derives from one (`<id>_di` for
  // the DI element, `<id>_do` for a data object), the main diagram's.
  const used = collectDocumentIds(lc);
  for (const id of [...used]) used.add(`${id}_di`).add(`${id}_do`);
  used.add('BPMNDiagram_1').add('BPMNPlane_1');

  const planes = [];
  for (const container of collapsedContainers(lc)) {
    const sub = containerModel(container);
    const { coordMap } = await layoutStage(sub, { ...opts, elkWrapping: 'off' });
    planes.push({
      containerId: container.id,
      diagramId: mintId(used, `BPMNDiagram_${container.id}`),
      planeId: mintId(used, `BPMNPlane_${container.id}`),
      lc: sub,
      coordMap,
    });
  }
  return planes;
}

/**
 * The diagram checks (DI01–DI12) of every sub-plane. A finding names its plane at the head of the
 * message and as the last element, because `DiagnosticIssue` has no field for it.
 */
export function subPlaneDiagnostics(subPlanes, alongOutlineMinPx) {
  return subPlanes.flatMap(({ planeId, lc, coordMap }) => checkDiagramIntegrity(coordMap, lc, { alongOutlineMinPx }).issues
    .map((issue) => ({ ...issue, message: `[${planeId}] ${issue.message}`, elements: [...issue.elements, planeId] })));
}
