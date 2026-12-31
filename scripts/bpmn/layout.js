/**
 * BPMN Layout — ELK Graph Construction
 * Converts Logic-Core JSON to ELK graph structure for auto-layout.
 */

import { isEvent, isGateway, isBoundaryEvent, isArtifact } from './types.js';
import { SHAPE, LANE_HEADER_W, LANE_PADDING, EXTERNAL_LABEL_H, POOL_GAP, COLLAB_PADDING, ARTIFACT_GAP } from './constants.js';
import { artifactSize, artifactPartners, dataRefSlot } from './coordinates.js';
import { CFG } from '../shared/utils.js';
import { boundText } from '../shared/safe-text.js';
import ELK from 'elkjs/lib/elk.bundled.js';
import { preprocessLogicCore, assignEdgeIds, flattenLanes, laneNestingDepth, resolveLaneId } from './topology.js';
import { idMap } from '../shared/id-map.js';

/**
 * Public entry: fills MISSING edge ids on the caller's object (in place, idempotent, deterministic via
 * `assignEdgeIds`); `runPipeline` instead works on a copy.
 */
function logicCoreToElk(lc, opts = {}) {
  // Public entry: complete any id-less edge so geometry, XML and SVG all key on the same id (#64).
  assignEdgeIds(lc);
  // Pre-process: sort nodes topologically, order lanes by flow,
  // order participants by who talks to whom
  preprocessLogicCore(lc, { poolOrder: opts.poolOrder });

  // Decide if wrapping should be applied at the current subgraph level
  const wrappingOpts = resolveWrappingOpts(lc, opts);
  const layered = layeredOverrides(opts);
  const crossLaneSinkOrdering = opts.crossLaneSinkOrdering === true;

  const graph = lc.pools && lc.pools.length > 0
    ? buildMultiPoolElk(lc, wrappingOpts, dataRowsOf(lc), layered, crossLaneSinkOrdering)
    : buildSingleProcessElk(lc, wrappingOpts, dataRowsOf(lc), layered, crossLaneSinkOrdering);
  // Under the key, what hangs under a child is in that child's box, so the band only holds the rest.
  if (opts.reserveAttachedSpace === true) reserveAttachedSpace(graph, lc);
  else if (opts.shareBands !== false) shareArtifactBands(graph, lc);
  if (opts.containerRoom?.size > 0) addContainerRoom(graph, opts.containerRoom);
  return graph;
}

/**
 * What hangs off the nodes of the ELK graph but is not in it: the artifacts linked to a node
 * (placeArtifacts stacks them below it) and its boundary events (placeBoundaryEvents puts them on its
 * border, half outside).
 *
 * @param {object} lc
 * @param {Set<string>} inGraph - ids of the ELK graph's nodes
 * @returns {{ space: Map<string, { w: number, below: number }>, anchored: Set<string> }} per node the
 *   width of the widest artifact, centred on the shape, and the px below the shape's bottom edge: the
 *   artifact stack or the lower half of a boundary event with what is linked to that event, whichever is
 *   longer, for both start at that edge. `anchored`: the artifacts linked directly to a node or to one of
 *   its boundary events, i.e. those sure to be placed there.
 */
function attachedSpaceOf(lc, inGraph) {
  const nodes = new Map(); // without the content of a collapsed subprocess: it takes no place
  const walk = (ns) => { for (const n of ns || []) { nodes.set(n.id, n); if (n.isExpanded) walk(n.nodes); } };
  for (const p of lc.pools || [lc]) walk(p.nodes);
  const eventsOf = new Map();
  for (const n of nodes.values()) {
    if (!isBoundaryEvent(n) || !inGraph.has(n.attachedTo)) continue;
    if (!eventsOf.has(n.attachedTo)) eventsOf.set(n.attachedTo, []);
    eventsOf.get(n.attachedTo).push(n);
  }

  const partnerOf = artifactPartners(lc.associations);
  const carries = (id) => inGraph.has(id) || inGraph.has(nodes.get(id)?.attachedTo);
  const stacks = new Map(); // node or boundary event -> { w, h } of the artifacts below it
  const anchored = new Set();
  for (const n of nodes.values()) {
    // The data references of a format 2.1 step have their own reservation (dataRowsOf).
    if (!isArtifact(n.type) || n._dataRef) continue;
    if (carries(partnerOf[n.id])) anchored.add(n.id);
    // An artifact linked to another artifact ends up below that one, so below the same node.
    let anchor = partnerOf[n.id];
    for (const seen = new Set([n.id]); isArtifact(nodes.get(anchor)?.type) && !seen.has(anchor); anchor = partnerOf[anchor]) seen.add(anchor);
    if (!carries(anchor)) continue;
    const size = artifactSize(n);
    const stack = stacks.get(anchor) ?? { w: 0, h: 0 };
    stacks.set(anchor, { w: Math.max(stack.w, size.w), h: stack.h + size.h + ARTIFACT_GAP });
  }

  const space = new Map();
  for (const id of inGraph) {
    let { w, h: below } = stacks.get(id) ?? { w: 0, h: 0 };
    const events = eventsOf.get(id) ?? [];
    events.forEach((ev, i) => {
      const own = stacks.get(ev.id);
      below = Math.max(below, SHAPE[ev.type].h / 2 + (own?.h ?? 0));
      // Off the shape's middle, by its slot in the even spread. placeBoundaryEvents may move it off a
      // marker afterwards; that is not counted here.
      const offCentre = Math.abs((i + 1) / (events.length + 1) - 0.5) * (SHAPE[nodes.get(id)?.type] ?? SHAPE.task).w;
      if (own) w = Math.max(w, own.w + 2 * offCentre);
    });
    if (below > 0) space.set(id, { w, below });
  }
  return { space, anchored };
}

/**
 * `layout.reserveAttachedSpace`: grow the ELK box of every node that carries something (attachedSpaceOf),
 * so ELK keeps the neighbouring branches and columns clear of it. The shape stays at the top of the box
 * (coordinates.js, `_reserveBottom`), in the middle of its width (`_dataPadX`). ELK spreads the docks over
 * the longer side of the box; edge-simplify.js centreCornerDocks brings back those the clip onto the shape
 * leaves at its corners. An expanded subprocess, whose size ELK computes, gets the room as bottom
 * padding; the artifacts its children carry are reserved at the children, so they leave the band
 * artifactReserveHeight keeps for the artifacts of the container.
 *
 * The room is always below the shape. A boundary event on the host's top edge (placeBoundaryEvents: when
 * its target lies above) is not reserved for: that side is only known once ELK has placed the target, and
 * the event's upper half fits into the distance ELK keeps between two boxes anyway.
 */
function reserveAttachedSpace(graph, lc) {
  const inGraph = new Set();
  const collect = (g) => { for (const c of g.children || []) { inGraph.add(c.id); collect(c); } };
  collect(graph);
  const { space, anchored } = attachedSpaceOf(lc, inGraph);
  const dataRows = dataRowsOf(lc);
  const containers = new Map();
  const walk = (ns) => { for (const n of ns || []) { if (n.nodes) { containers.set(n.id, n); walk(n.nodes); } } };
  for (const p of lc.pools || [lc]) walk(p.nodes);

  const visit = (g) => {
    const need = space.get(g.id);
    // coordinates.js needs the shape's own width where it does not find the node's type.
    if (g._shapeH && !g._isExpanded) g._shapeW = g.width - 2 * (g._dataPadX || 0);
    if (g._isExpanded) {
      g._artifactReserve = artifactReserveHeight(containers.get(g.id).nodes.filter(n => !anchored.has(n.id)), dataRows);
      g._reserveBottom = need?.below ?? 0;
      g.properties['elk.padding'] = expandedPadding(g._artifactReserve + g._reserveBottom);
    } else if (need) {
      // The box of an event or a gateway already holds its label's height, half of it below the shape.
      g._reserveBottom = Math.max(0, need.below - (g.height - g._shapeH) / 2);
      g.height += g._reserveBottom;
      if (need.w > g.width) {
        g._dataPadX = (g._dataPadX || 0) + (need.w - g.width) / 2;
        g.width = need.w;
      }
    }
    for (const c of g.children || []) visit(c);
  };
  visit(graph);
}

/** Padding of an expanded subprocess, with `reserve` px kept free at its bottom and `left`/`right` px at its sides. */
function expandedPadding(reserve, { left = 0, right = 0 } = {}) {
  return `[top=${CFG.layout.subProcessTitleBand},left=${20 + left},bottom=${20 + reserve},right=${20 + right}]`;
}

/**
 * A further layout of a diagram whose artifacts do not fit their subprocess (layout-stage.js): give each
 * container in `room` that much more space. The space at the bottom joins the band for artifacts.
 *
 * @param {object} graph
 * @param {Map<string, { left: number, right: number, bottom: number }>} room - coordinates.js artifactRoom
 */
function addContainerRoom(graph, room) {
  for (const g of graph.children || []) {
    const extra = room.get(g.id);
    if (extra && g._isExpanded) { // one with nothing inside is a plain box
      const reserve = g._artifactReserve + (g._reserveBottom ?? 0);
      // Without a step inside, ELK takes the box as it is and ignores the padding. It is wide enough.
      if (g.children.length === 0) {
        g.height = Math.max(g.height, CFG.layout.subProcessTitleBand + reserve + 20) + extra.bottom;
      }
      g._artifactReserve += extra.bottom;
      g.properties['elk.padding'] = expandedPadding(reserve + extra.bottom, extra);
    }
    addContainerRoom(g, room);
  }
}

/** View value of `layout.cycleBreaking` → ELK's cycle breaking strategy. */
const CYCLE_BREAKING = Object.freeze({ 'model-order-greedy': 'GREEDY_MODEL_ORDER', 'depth-first': 'DEPTH_FIRST' });
const LAYER_SPACING_MIN = 20;
const LAYER_SPACING_MAX = 400;

/**
 * ELK options one call sets over `config.json -> elk.layered`, on EVERY layered graph: the process
 * or pool and each expanded subprocess in it (wrapping, by contrast, is top level only). Only the
 * given keys appear, so without any the graphs stay as they were.
 *
 * @param {{ cycleBreaking?: 'model-order-greedy'|'depth-first', layerSpacing?: number }} [options]
 *   `layerSpacing`: px between two layers, 20 to 400
 * @returns {Object} layout properties (possibly empty)
 */
function layeredOverrides({ cycleBreaking, layerSpacing } = {}) {
  const out = {};
  if (cycleBreaking !== undefined) {
    if (!Object.hasOwn(CYCLE_BREAKING, cycleBreaking)) {
      throw new TypeError(`cycleBreaking must be one of ${Object.keys(CYCLE_BREAKING).join(', ')} (got ${JSON.stringify(cycleBreaking)})`);
    }
    out['elk.layered.cycleBreaking.strategy'] = CYCLE_BREAKING[cycleBreaking];
  }
  if (layerSpacing !== undefined) {
    if (!Number.isFinite(layerSpacing)) {
      throw new TypeError(`layerSpacing must be a number (got ${JSON.stringify(layerSpacing)})`);
    }
    if (layerSpacing < LAYER_SPACING_MIN || layerSpacing > LAYER_SPACING_MAX) {
      throw new RangeError(`layerSpacing must be ${LAYER_SPACING_MIN} to ${LAYER_SPACING_MAX} px (got ${layerSpacing})`);
    }
    out['elk.layered.spacing.nodeNodeBetweenLayers'] = String(layerSpacing);
  }
  return out;
}

const WRAPPING_MODES = new Set(['off', 'auto', 'always']);
const WRAPPING_PREFIX = 'elk.layered.wrapping.';

/**
 * ELK wrapping mode for one call: the option when given, else `config.json -> layout.elkWrapping`
 * (default 'off'). `true`/`false` are shorthands for 'auto'/'off'. Independent of visual
 * refinement: wrapping trades width for height and changes every route of a long chain, so it is
 * asked for on its own.
 *
 * @param {boolean|'off'|'auto'|'always'} [option]
 * @returns {'off'|'auto'|'always'}
 */
function resolveElkWrapping(option) {
  const value = option ?? CFG.layout?.elkWrapping ?? 'off';
  if (value === true) return 'auto';
  if (value === false) return 'off';
  if (WRAPPING_MODES.has(value)) return value;
  throw new TypeError(`elkWrapping must be 'off', 'auto' or 'always' (got ${JSON.stringify(value)})`);
}

/** Nodes that take part in the ELK graph: boundary events and artifacts are placed afterwards. */
function countElkNodes(nodes) {
  return (nodes ?? []).filter(n => !isBoundaryEvent(n) && !isArtifact(n.type)).length;
}

/**
 * `elk.layered.wrapping.strategy: MULTI_EDGE` properties for the top-level layered layout, or
 * `{}`. 'auto' wraps only above `layout.elkWrappingNodeThreshold` nodes of the ELK graph
 * (default 20).
 *
 * @param {Object} lc    - Logic-Core
 * @param {Object} opts  - { elkWrapping }
 * @returns {Object}     - layout property overrides (possibly empty)
 */
function resolveWrappingOpts(lc, opts) {
  const mode = resolveElkWrapping(opts.elkWrapping);
  if (mode === 'off') return {};

  const threshold = CFG.layout?.elkWrappingNodeThreshold ?? 20;
  const nodeCount = countElkNodes(lc.nodes ?? (lc.pools ?? []).flatMap(p => p.nodes ?? []));

  if (mode === 'auto' && nodeCount <= threshold) return {};

  return {
    'elk.layered.wrapping.strategy': 'MULTI_EDGE',
    'elk.layered.wrapping.additionalEdgeSpacing': '40',
  };
}

function buildSingleProcessElk(proc, wrappingOpts = {}, dataRows = dataRowsOf(proc), layered = {}, crossLaneSinkOrdering = false) {
  const nodes = proc.nodes || [];
  const edges = proc.edges || [];
  const lanes = proc.lanes || [];

  const hasPools = lanes.length > 0;

  if (hasPools) {
    return buildLanedProcessElk(proc, wrappingOpts, dataRows, layered, crossLaneSinkOrdering);
  }

  return {
    id: 'root',
    properties: { ...elkDefaults(), ...layered, ...wrappingOpts },
    children: nodes.filter(n => !isBoundaryEvent(n) && !isArtifact(n.type))
                   .map(n => buildElkNode(n, dataRows, layered)),
    edges: buildElkEdges(nodes, edges),
  };
}

/**
 * Build the ELK edge list for a node/edge set.
 *
 * Boundary events are not ELK children — they are placed on their host's border
 * after layout (coordinates.js §5.0e).  Their sequence flows must therefore be
 * re-anchored to the host activity, otherwise ELK rejects the graph with
 * "Referenced shape does not exist".  Anchoring on the host (instead of dropping
 * the edge) also keeps the escalation target in a layer after its host.
 * The edge keeps its own id, so its route lands under the real edge id and the
 * endpoint is clipped back onto the boundary event in §5.1.
 */
function buildElkEdges(nodes, edges) {
  const hostOf = idMap();
  for (const n of nodes) {
    if (isBoundaryEvent(n) && n.attachedTo) hostOf[n.id] = n.attachedTo;
  }
  const known = new Set(nodes.filter(n => !isBoundaryEvent(n) && !isArtifact(n.type)).map(n => n.id));

  return edges
    .map(e => {
      const source = hostOf[e.source] || e.source;
      const target = hostOf[e.target] || e.target;
      return source === target ? null : { ...e, source, target };
    })
    .filter(e => e && known.has(e.source) && known.has(e.target))
    .map((e, i) => buildElkEdge(e, i));
}

/**
 * Order a split's links by the visual lane of their targets in the ELK graph only.
 * The authored sequence-flow order still decides which flow is inferred to be the default.
 * A terminal flow node reached through a handoff into the last lane without a start can share
 * the last layer with end events. A node with an outgoing flow keeps ELK's normal layering.
 */
function crossLaneOrder(proc) {
  const lanes = flattenLanes(proc.lanes).filter(lane => !lane.children?.length);
  const nodes = proc.nodes ?? [];
  const laneRank = new Map(lanes.map((lane, index) => [lane.id, index]));
  const laneOf = new Map(nodes.map(node => [node.id, resolveLaneId(proc, node)]));
  const gateways = new Set(nodes.filter(node => isGateway(node.type)).map(node => node.id));
  const outgoing = new Map();
  for (const edge of proc.edges ?? []) {
    if (!outgoing.has(edge.source)) outgoing.set(edge.source, []);
    outgoing.get(edge.source).push(edge);
  }

  const rank = (edge) => laneRank.get(laneOf.get(edge.target)) ?? Infinity;
  const ordered = new Map();
  for (const [source, edges] of outgoing) {
    if (!gateways.has(source) || edges.length < 2) continue;
    ordered.set(source, [...edges].sort((a, b) => rank(a) - rank(b)
      || Number(Boolean(b.isHappyPath)) - Number(Boolean(a.isHappyPath))).values());
  }
  const edges = (proc.edges ?? []).map(edge => ordered.get(edge.source)?.next().value ?? edge);

  const last = new Set();
  const sinkLane = lanes.at(-1)?.id;
  if (sinkLane === undefined || nodes.some(node => node.type === 'startEvent' && laneOf.get(node.id) === sinkLane)) {
    return { edges, last };
  }
  const queue = (proc.edges ?? []).filter(({ source, target }) =>
    laneRank.has(laneOf.get(source)) && laneOf.get(source) !== sinkLane && laneOf.get(target) === sinkLane)
    .map(edge => edge.target);
  const visited = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i], outs = outgoing.get(id) ?? [];
    if (!outs.length) last.add(id);
    for (const { target } of outs) {
      if (laneOf.get(target) !== sinkLane || visited.has(target)) continue;
      visited.add(target);
      queue.push(target);
    }
  }
  return { edges, last };
}

function buildLanedProcessElk(proc, wrappingOpts = {}, dataRows = dataRowsOf(proc), layered = {}, crossLaneSinkOrdering = false) {
  const nodes = proc.nodes || [];
  const edges = proc.edges || [];
  const laneOrder = crossLaneSinkOrdering ? crossLaneOrder(proc) : null;

  // ═══════════════════════════════════════════════════════════════
  // FLAT LAYOUT APPROACH — one axis each:
  //   x (layers)  ← ELK, from the sequence flow
  //   y (bands)   ← us, from the lane order (coordinates.js §5.0a)
  //
  // ELK's `partitioning` feature is deliberately NOT used for lanes. In
  // elk.layered a partition is a LAYER group along the flow direction, not a
  // horizontal band: giving lane i partition i forces every node of the first
  // lane before every node of the second one. A lane that does its work in the
  // middle of the process (an approval that flows back into the main path) then
  // gets pushed past the end event and its outgoing flow runs backwards.
  // Lane bands are derived from node positions afterwards anyway, so ELK never
  // needed to know about lanes in the first place.
  // ═══════════════════════════════════════════════════════════════

  const flatChildren = nodes
    .filter(n => !isBoundaryEvent(n) && !isArtifact(n.type))
    .map(n => buildElkNode(n, dataRows, layered));

  // ALL edges (intra-lane + cross-lane) in one flat list
  const flatEdges = buildElkEdges(nodes, laneOrder?.edges ?? edges);
  if (laneOrder) {
    for (const child of flatChildren) {
      if (laneOrder.last.has(child.id)) child.properties['elk.layered.layerConstraint'] = 'LAST';
    }
  }

  return {
    id: 'pool',
    properties: {
      ...CFG.elk.layered,
      ...layered,
      // Left padding carries THREE things: the pool's own header strip, the
      // lane's header strip, and clearance for the first element. The lane strip
      // used to be missing from the budget, leaving 3 px between an event's
      // external label and the lane name — buildElkNode reserves height for
      // external labels but no width, so a 36 px event carries a 90 px label
      // that overhangs it by 27 px on each side and nothing accounts for it.
      // Nested lanes: one more lane strip per level of the lane tree (flat lanes: depth 1).
      'elk.padding': `[top=${LANE_PADDING},left=${LANE_PADDING + (1 + laneNestingDepth(proc)) * LANE_HEADER_W},bottom=${LANE_PADDING},right=${LANE_PADDING}]`,
      ...wrappingOpts,  // merge last so it wins on conflicts
    },
    children: flatChildren,
    edges: flatEdges,
  };
}

function buildMultiPoolElk(lc, wrappingOpts = {}, dataRows = dataRowsOf(lc), layered = {}, crossLaneSinkOrdering = false) {
  const pools = lc.pools || [];
  const collapsedPools = lc.collapsedPools || [];
  const poolElkChildren = [];

  for (const pool of pools) {
    const lanes = pool.lanes || [];
    if (lanes.length > 0) {
      poolElkChildren.push({
        // Spread FIRST: buildLanedProcessElk returns the literal id 'pool'
        // (it is also used as a standalone root). Spreading it after `id`
        // would give every laned pool the same ELK id and collapse them
        // onto identical coordinates.
        ...buildLanedProcessElk(pool, wrappingOpts, dataRows, layered, crossLaneSinkOrdering),
        id: pool.id,
        labels: [{ text: pool.name || pool.id }],
      });
    } else {
      const nodes = pool.nodes || [];
      const edges = pool.edges || [];
      poolElkChildren.push({
        id: pool.id,
        labels: [{ text: pool.name || pool.id }],
        properties: {
          ...elkDefaults(),
          ...layered,
          'elk.padding': `[top=${LANE_PADDING},left=${LANE_PADDING + LANE_HEADER_W},bottom=${LANE_PADDING},right=${LANE_PADDING}]`,
          ...wrappingOpts,  // merge wrapping into laneless pool's layered layout
        },
        children: nodes.filter(n => !isBoundaryEvent(n) && !isArtifact(n.type))
                       .map(n => buildElkNode(n, dataRows, layered)),
        edges: buildElkEdges(nodes, edges),
      });
    }
  }

  // Collapsed pools (black-box participants, no internal process)
  for (const cp of collapsedPools) {
    poolElkChildren.push({
      id: cp.id,
      labels: [{ text: cp.name || cp.id }],
      width:  SHAPE._collapsedPool.w,
      height: SHAPE._collapsedPool.h,
      properties: {},
    });
  }

  // Stack in the order preprocessLogicCore computed — expanded pools and black
  // boxes interleaved, so partners end up adjacent.
  const order = lc._participantOrder;
  if (order) {
    const rank = idMap();
    order.forEach((id, i) => { rank[id] = i; });
    poolElkChildren.sort((a, b) => (rank[a.id] ?? 1e9) - (rank[b.id] ?? 1e9));
  }

  return {
    id: 'collaboration',
    properties: {
      ...CFG.elk.rectpacking,
      'elk.spacing.nodeNode': `${POOL_GAP}`,
      'elk.padding': `[top=${COLLAB_PADDING},left=${COLLAB_PADDING},bottom=${COLLAB_PADDING},right=${COLLAB_PADDING}]`,
    },
    children: poolElkChildren,
    edges: [],
  };
}

function buildElkNode(node, dataRows = NO_DATA_ROWS, layered = {}) {
  const needsExternalLabel = isEvent(node.type) || isGateway(node.type);
  const props = {
    'elk.nodeLabels.placement': 'INSIDE V_CENTER H_CENTER',
    'elk.portConstraints': 'FREE',
  };

  // Layer constraints: start events → first layer, end events → last layer
  if (node.type === 'startEvent') {
    props['elk.layered.layerConstraint'] = 'FIRST';
  } else if (node.type === 'endEvent') {
    props['elk.layered.layerConstraint'] = 'LAST';
  }

  // Expanded SubProcess: hierarchical compound node with children + edges
  if (node.isExpanded && node.nodes && node.nodes.length > 0) {
    const minSz = SHAPE._expandedSubProcess || { w: 350, h: 200 };
    const childNodes = node.nodes.filter(n => !isBoundaryEvent(n) && !isArtifact(n.type))
                                 .map(n => buildElkNode(n, dataRows, layered));
    const childEdges = buildElkEdges(node.nodes, node.edges || []);
    const artifactReserve = artifactReserveHeight(node.nodes, dataRows);
    return {
      id: node.id,
      width: minSz.w,
      height: minSz.h,
      labels: [{ text: node.name || node.id }],
      properties: {
        ...props,
        ...elkDefaults(),
        ...layered,
        'elk.padding': expandedPadding(artifactReserve),
      },
      children: childNodes,
      edges: childEdges,
      _shapeH: minSz.h,
      _isExpanded: true,
      _artifactReserve: artifactReserve,
    };
  }

  const sz = SHAPE[node.type] || SHAPE.task;
  // A step with data references (format 2.1): its ELK box is as wide as the row below it, so ELK
  // spaces the columns for the row; coordinates.js centres the shape in the box (`_dataPadX`).
  const rowW = dataRows.has(node.id) ? dataRows.get(node.id).reduce((w, ref) => w + dataRefSlot(ref).slotW, 0) : 0;
  if (rowW > sz.w) {
    return {
      id: node.id,
      width: rowW,
      height: sz.h + (needsExternalLabel ? EXTERNAL_LABEL_H : 0),
      labels: [{ text: node.name || node.id }],
      properties: props,
      _shapeH: sz.h,
      _dataPadX: (rowW - sz.w) / 2,
      // For a child two or more subprocesses deep, whose type coordinates.js does not look up.
      _shapeW: sz.w,
    };
  }
  return {
    id: node.id,
    width:  sz.w,
    height: sz.h + (needsExternalLabel ? EXTERNAL_LABEL_H : 0),
    labels: [{ text: node.name || node.id }],
    properties: props,
    _shapeH: sz.h,
  };
}

const NO_DATA_ROWS = new Map();

/**
 * The data references a format 2.1 step's dataAccess derived, by step: step id → its reference
 * nodes (`_dataRef`), from the links that carry `_access` (a write runs step → reference, a read
 * and an unrecorded link reference → step). Empty for every model without data.
 */
function dataRowsOf(lc) {
  const links = (lc?.associations || []).filter(a => a._access);
  if (links.length === 0) return NO_DATA_ROWS;
  const byId = new Map();
  const walk = (nodes) => { for (const n of nodes || []) { byId.set(n.id, n); walk(n.nodes); } };
  for (const p of lc.pools || [lc]) walk(p.nodes);
  const rows = new Map();
  for (const a of links) {
    const [step, refId] = a._access === 'write' ? [a.source, a.target] : [a.target, a.source];
    const ref = byId.get(refId);
    if (!ref?._dataRef) continue;
    if (!rows.has(step)) rows.set(step, []);
    if (!rows.get(step).includes(ref)) rows.get(step).push(ref);
  }
  return rows;
}

/** Height the name under a data object or data store adds below its shape; a note's text is inside its box. */
function nameBelow(node) {
  return node.type === 'textAnnotation' ? 0 : dataRefSlot(node).rowH - artifactSize(node).h - ARTIFACT_GAP;
}

/**
 * Lower the band of every expanded subprocess from one row per artifact (artifactReserveHeight) to what
 * the associations ask for: notes under different steps hang side by side (placeArtifacts), so only what
 * is stacked under one step adds up (sharedBandHeight). Never raises it.
 *
 * Nothing is shared in a diagram with an artifact that is linked into an expanded subprocess from outside:
 * it hangs out of that frame, and a lower frame anywhere around moves the flows docked at half its height,
 * which do not avoid artifacts.
 */
function shareArtifactBands(graph, lc) {
  const nodes = new Map();
  const framesOf = new Map(); // id -> the expanded subprocesses around it
  const walk = (ns, frames) => {
    for (const n of ns || []) {
      nodes.set(n.id, n);
      framesOf.set(n.id, frames);
      walk(n.nodes, n.isExpanded ? [...frames, n.id] : frames);
    }
  };
  for (const p of lc.pools || [lc]) walk(p.nodes, []);
  const partnerOf = artifactPartners(lc.associations);
  const stacks = new Map(); // id -> { h, hang }: the artifacts linked to it, whoever declares them, and the
                            // longest name under one of them (the lowest one's ends the stack)
  const chained = [];       // artifacts linked to another artifact
  for (const n of nodes.values()) {
    const partner = partnerOf[n.id];
    if (!isArtifact(n.type) || n._dataRef || !partner) continue;
    if (framesOf.get(partner)?.some(f => !framesOf.get(n.id).includes(f))) return;
    const { h, hang } = stacks.get(partner) ?? { h: 0, hang: 0 };
    stacks.set(partner, { h: h + artifactSize(n).h + ARTIFACT_GAP, hang: Math.max(hang, nameBelow(n)) });
    if (isArtifact(nodes.get(partner)?.type)) chained.push(partner);
  }
  if (stacks.size === 0) return;
  const dataRows = dataRowsOf(lc);

  const visit = (g) => {
    if (g._isExpanded) {
      const height = sharedBandHeight(nodes.get(g.id), { partnerOf, stacks, chained, dataRows });
      if (height !== null && height < g._artifactReserve) {
        g._artifactReserve = height;
        graph._sharedBands = true;
        g.properties['elk.padding'] = expandedPadding(height);
      }
    }
    for (const c of g.children || []) visit(c);
  };
  visit(graph);
}

/**
 * The band an expanded subprocess needs when the place of each of its artifacts is plain: the highest
 * stack under any of its nodes (what hangs deeper is in a nested frame; from a boundary event half that
 * event lower, for it sits on its host's border). null, and the worst case stays: an artifact without a link, which placeArtifacts starts at the
 * top of the band and moves down by its own height until it is free, not by the stacks'; an artifact
 * linked to something that is not a flow node inside (a collapsed subprocess's content has no place) or
 * to another artifact; data reference rows, which look for free room above the bottom padding
 * (placeDataRows).
 */
function sharedBandHeight(container, { partnerOf, stacks, chained, dataRows }) {
  const own = container.nodes.filter(n => isArtifact(n.type) && !n._dataRef);
  if (own.length === 0 || container.nodes.some(n => dataRows.has(n.id))) return null;
  const direct = new Map(container.nodes.map(n => [n.id, n]));
  if (chained.some(id => direct.has(id))) return null;

  // Without a link there is no partner, and `direct` has none either. A link to a node deeper inside comes
  // from outside its frame, which shareArtifactBands has ruled out.
  if (own.some(n => !direct.has(partnerOf[n.id]) || isArtifact(direct.get(partnerOf[n.id]).type))) return null;
  let hanging = 0;
  for (const [id, n] of direct) {
    const stack = stacks.get(id);
    if (stack) hanging = Math.max(hanging, stack.h + stack.hang + (isBoundaryEvent(n) ? SHAPE[n.type].h / 2 : 0));
  }
  return hanging;
}

/**
 * Height an expanded subprocess keeps free below its children for the artifacts it declares
 * directly (nested containers reserve for their own).
 *
 * Artifacts are not in the ELK graph, so without this ELK sizes the container as if they did not
 * exist, and coordinates.js then has nowhere inside it to put them: an unassociated one has no anchor
 * at all, and an associated one hangs below its anchor and overflows whenever that anchor sits near
 * the bottom. This is the worst case, every artifact stacked under one anchor: the associations are a
 * collaboration-level list that buildElkNode never sees, so shareArtifactBands lowers the band afterwards
 * where they are plain. Over-reserving costs whitespace; under-reserving puts a shape outside its
 * container (DI06).
 */
function artifactReserveHeight(nodes, dataRows = NO_DATA_ROWS) {
  // The data references a step's dataAccess derived (format 2.1, `_dataRef`) take one row per step,
  // as tall as its tallest reference with its label (dataRefSlot), so a label cannot end below the
  // bottom padding. coordinates.js placeDataRows puts each row below its step.
  const artifacts = nodes.filter(n => isArtifact(n.type) && !n._dataRef);
  const dataReserve = nodes.filter(n => dataRows.has(n.id))
    .reduce((sum, n) => sum + Math.max(...dataRows.get(n.id).map(ref => dataRefSlot(ref).rowH)), 0);
  if (artifacts.length === 0) return dataReserve;
  const tallest = Math.max(...artifacts.map(n => artifactSize(n).h));
  return artifacts.length * (tallest + ARTIFACT_GAP) + dataReserve;
}

function buildElkEdge(edge, idx) {
  const props = {
    'elk.priority': edge.isHappyPath ? '10' : '1',
  };
  if (edge.isHappyPath) {
    props['elk.layered.priority.straightness'] = '10';
    props['elk.layered.priority.direction'] = '10';
  }
  return {
    id: edge.id,
    sources: [edge.source],
    targets: [edge.target],
    labels: edge.label ? [{ text: edge.label }] : [],
    properties: props,
  };
}

function elkDefaults() {
  return { ...CFG.elk.layered };
}

/**
 * Stack collaboration participants in a single vertical column.
 *
 * ELK's rectpacking opens a second column as soon as the aspect ratio suggests
 * it (4+ participants).  BPMN pools are conventionally stacked vertically, and
 * the DI post-processing in coordinates.js §5.0b assumes exactly that: it
 * equalizes all pools to one x.  A second column therefore collapses onto the
 * first.  We resolve the contradiction on the DI side and lay the participants
 * out deterministically: same x, y accumulated from height + POOL_GAP.
 *
 * Runs on the ELK result, where each pool's children are still relative to
 * their pool — moving the pool moves its whole content.
 */
function stackCollaborationVertically(layouted) {
  if (layouted.id !== 'collaboration') return layouted;
  const children = layouted.children || [];
  if (children.length === 0) return layouted;

  const pad = COLLAB_PADDING;
  let y = pad;
  for (const c of children) {
    c.x = pad;
    c.y = y;
    y += (c.height || 0) + POOL_GAP;
  }
  layouted.width  = pad * 2 + Math.max(...children.map(c => c.width || 0));
  layouted.height = y - POOL_GAP + pad;
  return layouted;
}

/** Remove every wrapping property from an ELK graph, recursively. Returns how many were removed. */
function stripWrapping(node) {
  let removed = 0;
  for (const key of Object.keys(node.properties ?? {})) {
    if (key.startsWith(WRAPPING_PREFIX)) { delete node.properties[key]; removed++; }
  }
  for (const child of node.children ?? []) removed += stripWrapping(child);
  return removed;
}

/** The error ELK's post-compaction throws for two centred labels on parallel flows (see below). */
const HITBOX_ERROR = /Invalid hitboxes for scanline constraint calculation/;

/**
 * Every labelled edge after the first between the same two nodes (either direction), in every
 * graph node of `node`. Cycle breaking turns a labelled flow back into a parallel one, so the pair
 * is unordered.
 */
function parallelLabelledEdges(node) {
  const found = [];
  const seen = new Set();
  for (const e of node.edges ?? []) {
    if (!e.labels?.length) continue;
    const pair = JSON.stringify([e.sources[0], e.targets[0]].sort());
    if (seen.has(pair)) found.push(e);
    else seen.add(pair);
  }
  for (const child of node.children ?? []) found.push(...parallelLabelledEdges(child));
  return found;
}

/** Put the labels of every parallel labelled edge but the first at the edge's source end. */
function placeParallelLabelsAtTail(node) {
  for (const e of parallelLabelledEdges(node)) {
    e.labels = e.labels.map(l => ({ ...l, properties: { ...l.properties, 'elk.edgeLabels.placement': 'TAIL' } }));
  }
}

/**
 * Run ELK on a graph built by `logicCoreToElk`.
 *
 * MULTI_EDGE wrapping can throw inside elkjs on some models (more than 20 nodes plus a back
 * edge). When it does, the layout is retried once without any wrapping property, and the result
 * carries `layoutInfos` naming the fallback so a caller sees that wrapping was skipped. When no
 * retry applies or every retry fails, the last error is thrown (the first one if no retry ran).
 *
 * ELK's post-compaction throws HITBOX_ERROR when two flows between the same two nodes both carry
 * a label and the nodes are of the same size (two gateways, two tasks, two events): the centred
 * label dummies of both flows end up with hitboxes it cannot order. Only after that error, the
 * layout is retried with the labels of all but the first such flow at the source end (no centre
 * dummy). ELK's label positions are not used (coordinates.js places every label), so both labels
 * stay; only the routes can differ, and only for a graph that could not be laid out before.
 *
 * @returns {Promise<Object>} the laid-out graph; `layoutInfos` (string[]) is set only on fallback
 */
async function runElkLayout(elkGraph) {
  const wrapping = hasWrapping(elkGraph);
  const parallel = parallelLabelledEdges(elkGraph).length > 0;
  // elkjs may mutate its input, so keep a pristine copy to retry from. A JSON round trip is enough:
  // the graph is plain data (layout-stage.js copies coordMap.edgeCoords with structuredClone for the
  // same reason, and either works on plain data).
  const pristine = wrapping || parallel ? JSON.stringify(elkGraph) : null;
  const retries = [];
  if (wrapping) retries.push({ strip: true, tail: false });
  if (parallel) retries.push({ strip: false, tail: true });
  if (parallel && wrapping) retries.push({ strip: true, tail: true });

  let layouted;
  let firstError;
  let lastError;
  let used;
  try {
    layouted = await new ELK().layout(elkGraph);
  } catch (err) {
    firstError = lastError = err;
  }
  for (const retry of retries) {
    if (layouted) break;
    if (retry.tail && !HITBOX_ERROR.test(String(lastError?.message ?? lastError))) continue;
    const graph = JSON.parse(pristine);
    // No wrapping property to remove: that retry would repeat the failed run, so skip it.
    if (retry.strip && stripWrapping(graph) === 0) continue;
    if (retry.tail) placeParallelLabelsAtTail(graph);
    try {
      // A fresh instance: the one that threw may hold half-built state from the failed run.
      layouted = await new ELK().layout(graph);
      used = retry;
    } catch (err) {
      lastError = err;
    }
  }
  if (!layouted) throw lastError;
  const result = stackCollaborationVertically(layouted);
  if (used?.strip) {
    result.layoutInfos = [`ELK wrapping skipped: layout failed with wrapping on (${boundText(firstError?.message ?? firstError, 200)}); laid out without it`];
  }
  return result;
}

function hasWrapping(node) {
  return Object.keys(node.properties ?? {}).some(k => k.startsWith(WRAPPING_PREFIX))
    || (node.children ?? []).some(hasWrapping);
}

export { CYCLE_BREAKING, layeredOverrides, resolveElkWrapping, runElkLayout, logicCoreToElk, buildSingleProcessElk, buildLanedProcessElk, buildMultiPoolElk, buildElkNode, buildElkEdge, elkDefaults };
