/**
 * BPMN Topology — Gateway Direction Inference, Topological Sort, Lane Ordering
 * Pre-processing steps before ELK layout.
 */

import { isEvent, isActivity, isGateway, isBoundaryEvent, edgeFieldSpec, isArtifact } from './types.js';
import { idMap } from '../shared/id-map.js';

/**
 * Infer gateway directions (Diverging/Converging/Mixed) based on edge counts.
 * OMG spec §10.6.1
 *
 * The counts decide wherever they are unambiguous: several incoming and at most one outgoing flow
 * is Converging, at most one incoming and several outgoing is Diverging, several of both is Mixed.
 * The `has_join` hint decides only when neither side has more than one flow (a one-in, one-out
 * gateway, or one without flows): `true` is Converging, anything else Diverging. A hint that
 * disagrees with the counts is overruled, so a join written without `has_join` is Converging
 * (idea from #136).
 */
export function inferGatewayDirections(nodes, edges) {
  const dirs = gatewayDirections(nodes, edges);
  for (const n of nodes) if (dirs.has(n.id)) n._direction = dirs.get(n.id);
}

/** The direction `inferGatewayDirections` would assign, per gateway id — without writing it. */
function gatewayDirections(nodes, edges) {
  const outCount = idMap(), inCount = idMap();
  for (const e of edges) {
    outCount[e.source] = (outCount[e.source] || 0) + 1;
    inCount[e.target]  = (inCount[e.target]  || 0) + 1;
  }
  const dirs = new Map();
  for (const n of nodes) {
    if (!isGateway(n.type)) continue;
    const outs = outCount[n.id] || 0;
    const ins  = inCount[n.id]  || 0;

    if (outs > 1 && ins > 1) {
      dirs.set(n.id, 'Mixed');
    } else if (ins > 1) {
      dirs.set(n.id, 'Converging');
    } else if (outs > 1) {
      dirs.set(n.id, 'Diverging');
    } else if (n.has_join) {
      dirs.set(n.id, 'Converging');
    } else {
      dirs.set(n.id, 'Diverging');
    }
  }
  return dirs;
}

/**
 * Which sequence flows of ONE flow-element container — a process, or an expanded or collapsed
 * subprocess at any depth — the BPMN XML marks as their source's `default`, and
 * which carry a `<bpmn:conditionExpression>` (with its body) — the one place both are decided.
 *
 * `bpmn-xml.js` writes exactly this, and `svg.js` draws its default slash and conditional diamond
 * from exactly this, so the two renderers cannot disagree about a flow's semantics (#84, #85). They
 * used to: the serialiser inferred a default for an unmarked diverging XOR/OR gateway that the SVG
 * never drew, and the SVG drew a conditional diamond from `isConditional` for which the XML carried
 * no condition.
 *
 * Two inferences live here, both pre-existing serialiser behaviour (removal is queued as plan
 * "Root fix", backlog item 7, in the edge-field rows of `types.js`):
 *   - a diverging or mixed exclusive/inclusive gateway with more than one outgoing flow and none marked
 *     `isDefault` gets its LAST outgoing flow WITHOUT an authored condition as default (none when
 *     every outgoing flow has one);
 *   - every other outgoing flow of such a gateway gets a condition, its body `condition` or else
 *     `label` (or empty). A gateway's lone outgoing flow never gets an empty one: without a
 *     `condition` or `label` there is nothing to write (idea from #136).
 * An explicit `condition` gives any flow a condition. A flow marked `isConditional` with a `label`
 * but no `condition` gets the label as its condition body (owner decision on #84): the author said
 * "conditional" and named the condition, and OMG has no conditional flow without an expression. An
 * `isConditional` flow with neither gets none — there is nothing to write. An explicit `isDefault`
 * makes the flow its source's default, whatever the source (the last one wins, as in the
 * serialiser it replaces).
 *
 * Two limits on conditions, both OMG's (review of #84):
 *   - only a flow leaving an Activity or an exclusive, inclusive or complex Gateway gets one
 *     (§8.4.13; the `condition` row's `allowed`) — a parallel or event-based gateway's flows and an
 *     event's flows get none, whatever was authored;
 *   - a default flow gets none: its condition is ignored (§10.6), so the default wins — which can
 *     only happen for an AUTHORED `isDefault`, because the inferred default is chosen only among
 *     flows without an authored condition, and is not inferred at all when every flow has one.
 * S15 reports an authored condition either limit drops.
 *
 * Pure: gateway directions are computed, not read from or written to `_direction`.
 * Called once per container with that container's own nodes and edges — the process in
 * `buildProcess`, every subprocess in `buildFlowNode`'s child branch, and the same two levels in
 * `svg.js` — so a flow's semantics do not depend on its nesting depth.
 *
 * @returns {{ defaultBySource: Map<string,string>, conditionById: Map<string,string> }}
 */
export function resolveFlowSemantics(nodes = [], edges = []) {
  const dirs = gatewayDirections(nodes, edges);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // Several flows in change nothing about the flows out: a Mixed gateway splits like a Diverging one.
  const isConditionalSplit = (n) => !!n
    && (n.type === 'exclusiveGateway' || n.type === 'inclusiveGateway')
    && (dirs.get(n.id) === 'Diverging' || dirs.get(n.id) === 'Mixed');

  // A condition the AUTHOR wrote: `condition`, or `isConditional` with a label.
  const authoredCondition = (e) => !!(e.condition || (e.isConditional && e.label));

  const defaultBySource = new Map();
  for (const e of edges) {
    if (e.isDefault) defaultBySource.set(e.source, e.id);
  }
  // The inferred default is chosen only among flows WITHOUT an authored condition — the last one,
  // as before, when it is unconditioned, else the last unconditioned one, else none. An inferred
  // default never overrides a condition the author wrote; "the default wins" is reserved for an
  // authored `isDefault` (review of #84: two fully conditioned branches lost the second condition).
  for (const n of nodes) {
    if (!isConditionalSplit(n) || defaultBySource.has(n.id)) continue;
    const outs = edges.filter((e) => e.source === n.id);
    if (outs.length < 2) continue;
    const free = outs.filter((e) => !authoredCondition(e));
    if (free.length > 0) defaultBySource.set(n.id, free[free.length - 1].id);
  }

  const defaultIds = new Set(defaultBySource.values());
  const conditionSources = edgeFieldSpec('condition').allowed;
  const outCount = new Map();
  for (const e of edges) outCount.set(e.source, (outCount.get(e.source) || 0) + 1);
  const conditionById = new Map();
  for (const e of edges) {
    const source = byId.get(e.source);
    if (!source || !conditionSources.has(source.type) || defaultIds.has(e.id)) continue;
    const needsCondition = authoredCondition(e) || isConditionalSplit(source);
    if (!needsCondition) continue;
    const body = e.condition || e.label || '';
    if (body === '' && isGateway(source.type) && outCount.get(source.id) === 1) continue;
    conditionById.set(e.id, body);
  }
  return { defaultBySource, conditionById };
}

/**
 * Activities and events whose BPMN would have more than one unconditional, non-default outgoing
 * sequence flow. The edges of `lc` already have ids (normalizeEdgeIds).
 */
export function implicitParallelSplits(lc) {
  const splits = [];
  const containers = [...(lc.pools ?? [lc])].reverse();
  while (containers.length) {
    const { nodes = [], edges = [] } = containers.pop();
    const { defaultBySource, conditionById } = resolveFlowSemantics(nodes, edges);
    const unconditionalOut = new Map();
    for (const edge of edges) {
      if (defaultBySource.get(edge.source) === edge.id || conditionById.has(edge.id)) continue;
      unconditionalOut.set(edge.source, (unconditionalOut.get(edge.source) ?? 0) + 1);
    }
    for (const node of nodes) {
      if ((isActivity(node.type) || isEvent(node.type)) && (unconditionalOut.get(node.id) ?? 0) > 1) splits.push(node.id);
    }
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (nodes[i].nodes?.length) containers.push(nodes[i]);
    }
  }
  return splits;
}

/**
 * Sort nodes in topological happy-path order.
 * ELK's Sugiyama respects input order for layer assignment (model order).
 */
export function sortNodesTopologically(proc) {
  const nodes = proc.nodes || [];
  const edges = proc.edges || [];
  if (nodes.length === 0) return;

  const outgoing = idMap();
  for (const e of edges) {
    if (!outgoing[e.source]) outgoing[e.source] = [];
    outgoing[e.source].push(e);
  }

  const visited = new Set();
  const sorted = [];
  const queue = [];

  for (const n of nodes) {
    if (n.type === 'startEvent') queue.push(n.id);
  }

  while (queue.length > 0) {
    const id = queue.shift();
    if (visited.has(id)) continue;
    visited.add(id);
    sorted.push(id);

    const outs = (outgoing[id] || []).sort((a, b) => {
      if (a.isHappyPath && !b.isHappyPath) return -1;
      if (!a.isHappyPath && b.isHappyPath) return 1;
      return 0;
    });
    for (const e of outs) {
      if (!visited.has(e.target)) queue.push(e.target);
    }
  }

  for (const n of nodes) {
    if (!visited.has(n.id)) sorted.push(n.id);
  }

  const nodeMap = idMap(Object.fromEntries(nodes.map(n => [n.id, n])));
  proc.nodes = sorted.map(id => nodeMap[id]).filter(Boolean);
}

/**
 * The reading order of ONE container's nodes (a process, a pool, or a subprocess's children):
 * Kahn's topological order of its sequence flows with the back edges of `findBackEdges` left out;
 * among the ready nodes the one with the smallest index in `nodes` comes first. A boundary event
 * counts as a successor of its host (an edge host → boundary event for this order only), so it
 * comes after its host, and the nodes reached only from it come after it by the same rule. Edges
 * whose source or target is not in `nodes` are ignored. Child containers are not entered.
 *
 * The depth-first search for back edges visits each host before its boundary events, so the edge
 * host → boundary event is never the one left out, even without a start event or with a flow from
 * the boundary path back to the host. In a cycle with several entries (`s→a`, `s→b`, `a→b`,
 * `b→a`) the edge left out, and so the order inside the cycle, follows the search, which takes the
 * flows in their listed order (`s, a, b` here).
 *
 * Pure: returns a new array of the same node objects; neither argument is changed, and no view or
 * derivation takes part. Unlike `sortNodesTopologically` (breadth-first, edge order and happy path
 * first, for ELK), a node comes after every node with a forward flow into it.
 */
export function topologicalFlowOrder(nodes = [], edges = []) {
  const index = new Map();
  nodes.forEach((n, i) => { if (!index.has(n.id)) index.set(n.id, i); });
  const flows = (edges ?? []).filter((e) => index.has(e.source) && index.has(e.target));
  const realCount = flows.length;
  for (const n of nodes) {
    if (isBoundaryEvent(n) && index.has(n.attachedTo) && n.attachedTo !== n.id) flows.push({ source: n.attachedTo, target: n.id });
  }
  const boundaryCount = flows.length - realCount;
  // the search order: each host directly followed by its boundary events
  const attached = new Map();
  for (const e of flows.slice(flows.length - boundaryCount)) {
    if (!attached.has(e.source)) attached.set(e.source, []);
    attached.get(e.source).push(nodes[index.get(e.target)]);
  }
  const searchOrder = [];
  const placed = new Set();
  const place = (n) => {
    if (placed.has(n)) return;
    placed.add(n);
    searchOrder.push(n);
    for (const b of attached.get(n.id) ?? []) place(b);
  };
  for (const n of nodes) if (!(isBoundaryEvent(n) && index.has(n.attachedTo) && n.attachedTo !== n.id)) place(n);
  for (const n of nodes) place(n);
  const back = findBackEdges(searchOrder, flows);
  const indegree = nodes.map(() => 0);
  const successors = nodes.map(() => []);
  for (const e of flows) {
    if (back.has(e)) continue;
    const s = index.get(e.source);
    const t = index.get(e.target);
    successors[s].push(t);
    indegree[t] += 1;
  }
  const ready = [];
  nodes.forEach((n, i) => { if (indegree[i] === 0) ready.push(i); });
  const done = new Set();
  const out = [];
  while (ready.length > 0) {
    let at = 0;
    for (let k = 1; k < ready.length; k += 1) if (ready[k] < ready[at]) at = k;
    const i = ready.splice(at, 1)[0];
    done.add(i);
    out.push(nodes[i]);
    for (const t of successors[i]) {
      indegree[t] -= 1;
      if (indegree[t] === 0) ready.push(t);
    }
  }
  // removing the back edges of a depth-first search leaves no cycle; this keeps every node regardless
  nodes.forEach((n, i) => { if (!done.has(i)) out.push(n); });
  return out;
}

/** Every lane of a lane tree, depth-first: a parent before its `children`. */
export function flattenLanes(lanes) {
  return (lanes || []).flatMap(l => [l, ...flattenLanes(l.children)]);
}

/** Does some lane of the process have child lanes? The gate of every nested-lane rule. */
export function hasNestedLanes(proc) {
  return (proc?.lanes || []).some(l => l.children?.length > 0);
}

/** Levels of the lane tree: 0 without lanes, 1 for flat lanes, 2 for lanes with child lanes, … */
export function laneNestingDepth(proc) {
  const depth = (lanes) => ((lanes || []).length ? 1 + Math.max(...lanes.map(l => depth(l.children))) : 0);
  return depth(proc?.lanes);
}

/**
 * The bands of a process as `{ id, x, y, w, h }`, depth-first: the `laneCoords` rectangle of every
 * leaf lane, and for a parent lane that holds nodes of its own the implicit first band — the part
 * of its rectangle above its topmost child, as wide as its children — under the parent's id. A
 * parent's own rectangle encloses its children and is no band. Lanes without a rectangle are left
 * out. For flat lanes: one band per lane.
 */
export function leafLaneBands(proc, laneCoords = {}) {
  const out = [];
  const walk = (lanes) => {
    for (const l of lanes || []) {
      const own = laneCoords[l.id];
      if (!l.children?.length) {
        if (own) out.push({ id: l.id, ...own });
        continue;
      }
      const kids = l.children.map(c => laneCoords[c.id]).filter(Boolean);
      if (own && kids.length) {
        const top = Math.min(...kids.map(k => k.y));
        if (top > own.y) out.push({ id: l.id, x: kids[0].x, y: own.y, w: kids[0].w, h: top - own.y });
      }
      walk(l.children);
    }
  };
  walk(proc?.lanes);
  return out;
}

/**
 * Reorder lanes based on process flow position. With nested lanes a parent's score and start count
 * are taken over the nodes of all its descendants, and every sibling set is sorted on its own.
 */
export function orderLanesByFlow(proc) {
  const lanes = proc.lanes || [];
  const nodes = proc.nodes || [];
  // A data reference a step's dataAccess derived (format 2.1, `_dataRef`) is appended after the
  // flow nodes and takes its step's lane: counted, it would pull that lane towards the end. Only
  // these are skipped; a 1.x artifact still counts, so 1.x output keeps its lane order.
  const counts = (n) => !n._dataRef;
  if (hasNestedLanes(proc)) {
    const nodeIndex = idMap();
    nodes.forEach((n, i) => { nodeIndex[n.id] = i; });
    const measure = (lane) => {
      const ids = new Set(flattenLanes([lane]).map(l => l.id));
      const own = nodes.filter(n => counts(n) && ids.has(n.lane));
      return {
        score: own.length ? own.reduce((s, n) => s + (nodeIndex[n.id] || 0), 0) / own.length : 9999,
        starts: own.filter(n => n.type === 'startEvent').length,
      };
    };
    const sortSiblings = (siblings) => {
      const m = new Map(siblings.map(l => [l, measure(l)]));
      const sorted = [...siblings].sort((a, b) => {
        if (m.get(a).starts > 0 && m.get(b).starts === 0) return -1;
        if (m.get(b).starts > 0 && m.get(a).starts === 0) return 1;
        return m.get(a).score - m.get(b).score;
      });
      for (const l of sorted) if (l.children?.length) l.children = sortSiblings(l.children);
      return sorted;
    };
    proc.lanes = sortSiblings(lanes);
    return;
  }
  if (lanes.length <= 1) return;

  const nodeIndex = idMap();
  nodes.forEach((n, i) => { nodeIndex[n.id] = i; });

  const laneScores = idMap();
  const laneStartCount = idMap();

  for (const lane of lanes) {
    const laneNodes = nodes.filter(n => counts(n) && n.lane === lane.id);
    if (laneNodes.length === 0) {
      laneScores[lane.id] = 9999;
      laneStartCount[lane.id] = 0;
      continue;
    }
    laneScores[lane.id] = laneNodes.reduce((s, n) => s + (nodeIndex[n.id] || 0), 0) / laneNodes.length;
    laneStartCount[lane.id] = laneNodes.filter(n => n.type === 'startEvent').length;
  }

  proc.lanes = [...lanes].sort((a, b) => {
    if (laneStartCount[a.id] > 0 && laneStartCount[b.id] === 0) return -1;
    if (laneStartCount[b.id] > 0 && laneStartCount[a.id] === 0) return 1;
    return laneScores[a.id] - laneScores[b.id];
  });
}

/** Above this participant count the exact search is replaced by a heuristic. */
const EXACT_MAX = 8;

/** Heap's algorithm — every permutation of `arr`, handed to `visit`. */
function permute(arr, visit, k = arr.length) {
  if (k === 1) { visit(arr); return; }
  for (let i = 0; i < k; i++) {
    permute(arr, visit, k - 1);
    const j = k % 2 === 0 ? i : 0;
    [arr[j], arr[k - 1]] = [arr[k - 1], arr[j]];
  }
}

/**
 * Order the participants of a collaboration so that the ones that talk to each
 * other end up next to each other.
 *
 * Participants are stacked vertically, so a message flow between participants
 * that are N apart in the stack has to cross N-1 uninvolved pools. Crossing a
 * pool reads as a participation that does not exist, so the sum of those
 * crossings is what we minimise:
 *
 *     cost(order) = Σ over message flows of max(0, |pos(a) - pos(b)| - 1)
 *
 * Expanded pools and black-box participants are ordered TOGETHER — keeping the
 * black boxes at the end (the previous behaviour) is what put an external
 * register 1140 px away from its only partner.
 *
 * Barycentre seed plus adjacent-swap local search. Deterministic: ties keep the
 * declared order, and the result is only adopted if it beats the declared one.
 * Writes the id order to `lc._participantOrder`; layout.js and coordinates.js
 * read it. Sorting the arrays themselves would not help, because expanded and
 * collapsed participants live in two of them.
 *
 * @param {object} lc Logic-Core (mutated)
 */
export function orderParticipantsByMessageFlow(lc) {
  const ids = [
    ...(lc.pools || []).map(p => p.id),
    ...(lc.collapsedPools || []).map(p => p.id),
  ];
  if (ids.length < 3) { lc._participantOrder = ids; return; }

  // Which participant owns a message flow endpoint? Endpoints are node ids for
  // expanded pools and the participant id itself for black boxes.
  const ownerOf = idMap();
  for (const p of (lc.pools || [])) {
    for (const n of (p.nodes || [])) ownerOf[n.id] = p.id;
  }
  for (const id of ids) ownerOf[id] ??= id;

  const links = [];
  for (const mf of (lc.messageFlows || [])) {
    const a = ownerOf[mf.source];
    const b = ownerOf[mf.target];
    if (a && b && a !== b) links.push([a, b]);
  }
  if (links.length === 0) { lc._participantOrder = ids; return; }

  const cost = (order) => {
    const pos = idMap();
    order.forEach((id, i) => { pos[id] = i; });
    return links.reduce((s, [a, b]) => s + Math.max(0, Math.abs(pos[a] - pos[b]) - 1), 0);
  };

  const declaredIndex = idMap();
  ids.forEach((id, i) => { declaredIndex[id] = i; });

  // Up to EXACT_MAX participants the optimum is simply searched for: 8! is
  // 40320 orders, a few milliseconds, and it is provably the best answer.
  // Local search was tried first and is not good enough here — on the
  // six-participant reference collaboration both neighbour swaps and
  // relocation moves settle at 4 crossings where 2 exists.
  let best = ids;
  let bestCost = cost(ids);
  let bestDrift = 0;

  const consider = (order) => {
    const c = cost(order);
    // Among equally good orders keep the one closest to the declared one, so
    // the result stays predictable for whoever wrote the model.
    const drift = order.reduce((s, id, i) => s + Math.abs(declaredIndex[id] - i), 0);
    if (c < bestCost || (c === bestCost && drift < bestDrift)) {
      best = [...order];
      bestCost = c;
      bestDrift = drift;
    }
  };
  bestDrift = 0;

  if (ids.length <= EXACT_MAX) {
    permute([...ids], consider);
  } else {
    // Larger collaborations: barycentre seed plus relocation moves.
    const partners = idMap();
    for (const [a, b] of links) {
      (partners[a] ??= []).push(b);
      (partners[b] ??= []).push(a);
    }
    const score = id => {
      const ps = partners[id];
      return ps?.length ? ps.reduce((s, p) => s + declaredIndex[p], 0) / ps.length : declaredIndex[id];
    };
    consider([...ids].sort((a, b) => (score(a) - score(b)) || (declaredIndex[a] - declaredIndex[b])));
    for (let pass = 0; pass < ids.length; pass++) {
      const before = bestCost;
      for (let i = 0; i < ids.length; i++) {
        for (let j = 0; j < ids.length; j++) {
          if (i === j) continue;
          const candidate = [...best];
          candidate.splice(j, 0, candidate.splice(i, 1)[0]);
          consider(candidate);
        }
      }
      if (bestCost === before) break;
    }
  }

  lc._participantOrder = best;
}

/**
 * Back edges of a depth-first search, as the edge objects of `edges`. An edge is a back edge when
 * it points to a node still on the current DFS path (a self-loop included). The search starts at
 * every startEvent in `nodes` order, or at `nodes[0]` when there is none. With
 * `restartFromUnvisited` it then restarts from every node the search has not reached, so cycles
 * without a path from a start are found too.
 * @returns {Set<object>}
 */
export function findBackEdges(nodes, edges, { restartFromUnvisited = true } = {}) {
  // Maps, not plain objects: a node id may equal an Object.prototype member (`constructor`, `__proto__`).
  const outMap = new Map();
  for (const e of edges) {
    if (!outMap.has(e.source)) outMap.set(e.source, []);
    outMap.get(e.source).push(e);
  }
  // Roots in order, each once (a loop, not a spread: a spread of a large array can exceed the argument limit).
  const roots = [];
  const queued = new Set();
  const addRoot = (id) => { if (!queued.has(id)) { queued.add(id); roots.push(id); } };
  for (const n of nodes) if (n.type === 'startEvent') addRoot(n.id);
  if (!roots.length && nodes[0]) addRoot(nodes[0].id);
  if (restartFromUnvisited) for (const n of nodes) addRoot(n.id);
  const state = new Map(); // absent=unvisited,1=on-stack,2=done
  const back = new Set();
  const dfs = (id) => {
    state.set(id, 1);
    for (const e of (outMap.get(id) || [])) {
      const t = e.target;
      if (state.get(t) === 1) back.add(e);
      else if (!state.get(t)) dfs(t);
    }
    state.set(id, 2);
  };
  for (const r of roots) if (!state.get(r)) dfs(r);
  return back;
}

/**
 * The ids of the back edges of a whole model: `findBackEdges` per container (the process or each
 * pool, and every subprocess with nodes, at any depth). An edge without an id counts under the one
 * `normalizeEdgeIds` gives it; `lc` is not changed.
 * @returns {Set<string>}
 */
export function backEdgeIdsOf(lc) {
  const model = normalizeEdgeIds(lc);
  const ids = new Set();
  const visit = (container) => {
    for (const e of findBackEdges(container.nodes ?? [], container.edges ?? [])) ids.add(e.id);
    for (const n of container.nodes ?? []) if (n.nodes?.length) visit(n);
  };
  for (const p of model.pools ?? [model]) visit(p);
  return ids;
}

/**
 * Identify nodes on the happy path (connected by isHappyPath edges).
 * Returns a Set of node IDs.
 */
export function identifyHappyPathNodes(nodes, edges) {
  const happyEdges = edges.filter(e => e.isHappyPath);
  if (happyEdges.length === 0) return new Set();
  const ids = new Set();
  for (const e of happyEdges) {
    ids.add(e.source);
    ids.add(e.target);
  }
  return ids;
}

/**
 * Resolve which lane a node belongs to — READ-ONLY, understands BOTH assignment
 * formats. Format A (`node.lane`) wins when present; otherwise the lane objects'
 * `nodeIds` arrays (Format B) are searched. Multi-pool aware.
 *
 * This lives here, next to normalizeLaneAssignments(), because this module owns
 * the knowledge about the two lane-assignment formats. It must be the ONLY place
 * that resolves lane membership — otherwise the same metric gets two different
 * answers depending on which module asks (that was a real defect).
 *
 * It cannot live in redesign-core.js: optimize.js needs it too, and
 * redesign-core → rules → optimize already exists, so importing back from
 * redesign-core would close an import cycle.
 *
 * @param {object} container - Logic-Core, or a single process/pool
 * @param {object} node
 * @returns {string|undefined} lane id
 */
export function resolveLaneId(container, node) {
  if (node.lane) return node.lane;
  if (!container) return undefined;
  const procs = container.pools ? container.pools : [container];
  // Nested lanes (`children`) carry `nodeIds` too.
  const find = (lanes) => {
    for (const l of lanes || []) {
      if (Array.isArray(l.nodeIds) && l.nodeIds.includes(node.id)) return l.id;
      const inner = find(l.children);
      if (inner) return inner;
    }
    return undefined;
  };
  for (const p of procs) {
    const id = find(p.lanes);
    if (id) return id;
  }
  return undefined;
}

/**
 * Leaf lanes of a process (nested `children` walked) with no element at its top level — a lane is
 * a role, and one without a step shows a role that does nothing in the diagram. Membership through
 * resolveLaneId; artifacts do not count as steps. The one definition for rule M12 and the
 * extraction-quality comparison (robustness/reference-compare.js).
 * @returns {object[]} the empty lane objects, in declaration order
 */
export function emptyLeafLanes(proc) {
  const used = new Set((proc.nodes || []).filter(n => !isArtifact(n.type)).map(n => resolveLaneId(proc, n)).filter(Boolean));
  const empty = [];
  const walk = (lanes) => {
    for (const l of lanes || []) {
      if (l.children?.length) walk(l.children);
      else if (!used.has(l.id)) empty.push(l);
    }
  };
  walk(proc.lanes);
  return empty;
}

/**
 * Normalize lane assignments: convert Format B (lane.nodeIds) → Format A (node.lane).
 * Format A (node.lane) is what the layout engine reads for ELK partitioning.
 * Format B (lane.nodeIds) is what the LLM typically generates.
 * Existing node.lane values (Format A) are NOT overwritten.
 */
export function normalizeLaneAssignments(proc) {
  const lanes = proc.lanes || [];
  const nodes = proc.nodes || [];
  if (lanes.length === 0 || nodes.length === 0) return;

  const nodeIdToLane = idMap();
  for (const lane of flattenLanes(lanes)) {
    if (!lane.nodeIds) continue;
    for (const nodeId of lane.nodeIds) {
      nodeIdToLane[nodeId] = lane.id;
    }
  }

  for (const node of nodes) {
    if (!node.lane && nodeIdToLane[node.id]) {
      node.lane = nodeIdToLane[node.id];
    }
  }
}

/**
 * Every string `id` anywhere in a Logic-Core document (nodes, edges, pools, lanes, definitions,
 * message flows, associations, subprocess children) — the set a minted id must avoid.
 */
export function collectDocumentIds(lc) {
  const used = new Set();
  const collect = (v) => {
    if (Array.isArray(v)) { v.forEach(collect); return; }
    if (v && typeof v === 'object') {
      if (typeof v.id === 'string') used.add(v.id);
      for (const k of Object.keys(v)) collect(v[k]);
    }
  };
  collect(lc);
  return used;
}

/**
 * Give every sequence-flow edge without an id a deterministic one, in place.
 *
 * `flow_<source>_<target>`; on a collision with any id anywhere in the document (nodes, edges,
 * pools, lanes, definitions, message flows, associations) or with an id generated earlier in this
 * run, `_2`, `_3`, ... in document order. An id the author gave is never touched. Edges whose
 * source/target are not strings are left alone for validation to report.
 *
 * Idempotent. This is the only fallback for a MISSING edge id (other code mints ids for edges it
 * creates itself): layout, serialisation and rendering all read `edge.id` as-is, so a missing id
 * downstream is a bug, not a case to handle (#64).
 * Message flows and associations require an `id` in the schema and need no such step.
 */
export function assignEdgeIds(lc) {
  const used = collectDocumentIds(lc);
  // The ids the writer derives from private carriers of a format 2.1 data reference or step (the
  // shared DataObject, the DataStore, the placeholder property) are taken too. A model without
  // them carries none of these keys, so its set, and every id minted from it, stays as it was.
  (function collectCarriers(v) {
    if (Array.isArray(v)) { v.forEach(collectCarriers); return; }
    if (!v || typeof v !== 'object') return;
    for (const key of ['_dataObject', '_dataStore', '_dataProperty']) if (typeof v[key] === 'string') used.add(v[key]);
    for (const k of Object.keys(v)) collectCarriers(v[k]);
  })(lc);

  const assign = (v) => {
    if (Array.isArray(v)) { v.forEach(assign); return; }
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v.edges)) {
      for (const e of v.edges) {
        if (!e || typeof e !== 'object') continue;
        if (e.id !== undefined && e.id !== null && e.id !== '') continue;
        if (typeof e.source !== 'string' || typeof e.target !== 'string') continue;
        const base = `flow_${e.source}_${e.target}`;
        let id = base;
        for (let n = 2; used.has(id); n++) id = `${base}_${n}`;
        used.add(id);
        e.id = id;
      }
    }
    for (const k of Object.keys(v)) if (k !== 'edges') assign(v[k]);
  };
  assign(lc);
  return lc;
}

/**
 * Give a single-process Logic-Core (no `pools`) that has no `id` a deterministic one, in place.
 *
 * The schema's `SingleProcess` branch makes `id` optional, unlike `Pool`; everything downstream
 * (the process element, `Participant_<id>`/`processRef`, the plane's `bpmnElement`, lane
 * coordinates, DOT cluster names, the scenario pool label) reads `proc.id` as-is, and a missing
 * one surfaced as the string "undefined" in six places (#37). `Process_1`, then `Process_2`, ...
 * on a collision with any id in the document. A pooled document is left alone (a `Pool`
 * requires its id). Idempotent; like `assignEdgeIds` the only fallback — downstream code has none.
 */
export function assignProcessId(lc) {
  if (!lc || typeof lc !== 'object' || lc.pools) return lc;
  if (typeof lc.id === 'string' && lc.id !== '') return lc;
  const used = collectDocumentIds(lc);
  let id = 'Process_1';
  for (let n = 2; used.has(id); n++) id = `Process_${n}`;
  lc.id = id;
  return lc;
}

/**
 * Pure form of `assignProcessId` for the public entries that take a Logic-Core directly
 * (`generateBpmnXml`, `logicCoreToDot`): the caller's object is returned untouched when it needs
 * nothing, and otherwise a shallow copy carries the id.
 */
export function withProcessId(lc) {
  if (!lc || typeof lc !== 'object' || lc.pools || (typeof lc.id === 'string' && lc.id !== '')) return lc;
  return assignProcessId({ ...lc });
}

/** Pure form of `assignEdgeIds`: returns a deep copy, the caller's object is not touched. */
export function normalizeEdgeIds(lc) {
  return assignEdgeIds(JSON.parse(JSON.stringify(lc)));
}

/**
 * Pre-process a Logic-Core before ELK graph construction.
 */
export function preprocessLogicCore(lc, opts = {}) {
  const processes = lc.pools ? lc.pools : [lc];
  for (const proc of processes) {
    normalizeLaneAssignments(proc);
    sortNodesTopologically(proc);
    orderLanesByFlow(proc);
  }
  if (opts.poolOrder === 'declared') {
    lc._participantOrder = [
      ...(lc.pools || []).map(p => p.id),
      ...(lc.collapsedPools || []).map(p => p.id),
    ];
  } else {
    orderParticipantsByMessageFlow(lc);
  }
}
