/**
 * Derivations: elements a view adds to the output without changing the author's model.
 *
 * `applyDerivations(lc, derivations)` works on a JSON copy (never structuredClone — see CLAUDE.md,
 * Known Limitations) and returns it together with one entry per derived element, so later steps
 * can mark the elements in the XML and drop them again on import. A view switches each
 * derivation on by name (`derivations` in references/view-schema.json); the registry below is
 * the one list of what exists.
 */
import { isActivity, isGateway } from './types.js';
import { collectDocumentIds, resolveLaneId } from './topology.js';

/**
 * The `<bg:derived>` values the writer puts on a derived join gateway, on a join split off a mixed
 * gateway, and on the onward flow of either.
 */
export const DERIVED_JOIN = 'joinGateway';
export const DERIVED_MIXED_JOIN = 'mixedGatewayJoin';
export const DERIVED_JOIN_FLOW = 'joinGatewayFlow';

/**
 * The type of the join split off a mixed gateway, per type of that gateway. Merging works the same
 * way as in the mixed gateway: an exclusive one passes every token on, a parallel or an inclusive one
 * waits; an event-based gateway merges like an exclusive one. A complex gateway is missing on
 * purpose: its activation condition covers both sides, so it cannot be split.
 */
export const MIXED_JOIN_TYPE = Object.freeze({
  exclusiveGateway: 'exclusiveGateway',
  inclusiveGateway: 'inclusiveGateway',
  parallelGateway: 'parallelGateway',
  eventBasedGateway: 'exclusiveGateway',
});

/** `<base>`, else `<base>_2`, `<base>_3`, ... — the first one not in `used`, which it joins. */
export function mintId(used, base) {
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}_${n}`;
  used.add(id);
  return id;
}

/** The `nodeIds` list (nested `children` walked) that holds `nodeId`, or undefined. */
function laneListHolding(lanes, nodeId) {
  for (const lane of lanes || []) {
    if (Array.isArray(lane.nodeIds) && lane.nodeIds.includes(nodeId)) return lane.nodeIds;
    const inner = laneListHolding(lane.children, nodeId);
    if (inner) return inner;
  }
  return undefined;
}

/**
 * An explicit join in front of every non-gateway node that two or more sequence flows
 * enter, per container: each process (single process or each pool) and, inside it, every
 * subprocess at any depth, expanded or collapsed — a child's gateway and onward flow are children
 * of the same subprocess. The incoming flows keep their ids and now end at the gateway; one new
 * flow leads on to the node, on the happy path when one of the gathered flows is (`isHappyPath`).
 * A complete set of branches from one parallel fork gets a parallel join. Ambiguous parallel
 * merges stay as written and are reported. Other merges keep an exclusive join.
 * Message flows do not count, and a node an event-based gateway leads to gets no join. Ids are
 * unique across the document. Entries come per process, a container's own joins before those of
 * the subprocesses it holds.
 */
function deriveJoinGateways(lc, derived, ambiguousJoins) {
  const used = collectDocumentIds(lc);
  const processes = lc.pools ? lc.pools.map(p => [p, p.id]) : [[lc, null]];
  for (const [proc, processId] of processes) deriveJoinsIn(proc, proc.lanes, processId, used, derived, ambiguousJoins);
}

/**
 * Put the join `{ id, type, mark }` in front of `target`: its lane is the target's, every flow into
 * the target now ends at the join, and one new flow leads on.
 * @returns the `derived` entry
 */
function insertJoin(container, lanes, processId, used, target, { id, type, mark }) {
  const gateway = { id, type };
  if (target.lane) gateway.lane = target.lane;
  else laneListHolding(lanes, target.id)?.push(id);
  gateway.has_join = true;
  gateway._derived = mark;
  container.nodes.splice(container.nodes.indexOf(target), 0, gateway);

  let onHappyPath = false;
  for (const edge of container.edges) {
    if (edge.target !== target.id) continue;
    edge.target = id;
    if (edge.isHappyPath === true) onHappyPath = true;
  }
  const edgeId = mintId(used, `flow_${id}_${target.id}`);
  const onward = { id: edgeId, source: id, target: target.id };
  // The layout reads isHappyPath per flow: the path through the join stays the happy path.
  if (onHappyPath) onward.isHappyPath = true;
  onward._derived = DERIVED_JOIN_FLOW;
  container.edges.push(onward);
  return { kind: mark, id, target: target.id, edge: edgeId, process: processId };
}

/** A branch that runs through a chain of activities back to a parallel fork. */
function linearBranch(edge, target, { incoming, outgoing, forks, attached, types }) {
  const seen = new Set([target]);
  while (!seen.has(edge.source)) {
    const id = edge.source;
    if (forks.has(id)) return edge;
    const before = incoming.get(id);
    if (!isActivity(types.get(id)) || attached.has(id) || before?.length !== 1 || outgoing.get(id)?.length !== 1
      || edge.condition || (edge.isConditional && edge.label)) return null;
    seen.add(id);
    edge = before[0];
  }
  return null;
}

/** Find parallel provenance where a safe join cannot be proved from linear branches. */
function sharesParallelFork(inputs, target, { incoming, forks, types, hostOf }) {
  const firstBranch = new Map(), pending = [...inputs], seen = new Set();
  while (pending.length) {
    const edge = pending.pop();
    const id = edge.source;
    if (id === target || seen.has(edge)) continue;
    seen.add(edge);
    if (forks.has(id)) {
      if (firstBranch.has(id) && firstBranch.get(id) !== edge) return true;
      firstBranch.set(id, edge);
    }
    const before = incoming.get(hostOf.get(id) ?? id) ?? [];
    // An earlier parallel join already synchronised the branches that lead to it.
    if (types.get(id) !== 'parallelGateway' || before.length < 2) {
      for (const previous of before) pending.push(previous);
    }
  }
  return false;
}

function joinType(target, inputs, graph) {
  if (!graph.forks.size) return 'exclusiveGateway';
  const branches = inputs.map((edge) => linearBranch(edge, target, graph));
  const fork = branches[0]?.source;
  if (fork !== undefined && graph.outgoing.get(fork).length === inputs.length
    && branches.every((edge) => edge?.source === fork) && new Set(branches).size === inputs.length) {
    return 'parallelGateway';
  }
  return sharesParallelFork(inputs, target, graph) ? null : 'exclusiveGateway';
}

/** The joins of one container (`lanes`: the lane tree of its process), then of its subprocesses. */
function deriveJoinsIn(container, lanes, processId, used, derived, ambiguousJoins) {
  if (!Array.isArray(container.nodes)) return;
  if (Array.isArray(container.edges)) {
    const incoming = new Map(), outgoing = new Map();
    for (const edge of container.edges) {
      if (!incoming.has(edge.target)) incoming.set(edge.target, []);
      if (!outgoing.has(edge.source)) outgoing.set(edge.source, []);
      incoming.get(edge.target).push(edge);
      outgoing.get(edge.source).push(edge);
    }
    const types = new Map(container.nodes.map(node => [node.id, node.type]));
    const forks = new Set(container.nodes.filter(node =>
      node.type === 'parallelGateway' && (outgoing.get(node.id)?.length ?? 0) > 1).map(node => node.id));
    const hostOf = new Map(container.nodes.filter(node => node.attachedTo).map(node => [node.id, node.attachedTo]));
    const graph = { incoming, outgoing, types, forks, hostOf, attached: new Set(hostOf.values()) };
    // An event an event-based gateway leads to stays right behind that gateway.
    const targets = container.nodes.filter(node => !isGateway(node.type) && (incoming.get(node.id)?.length ?? 0) >= 2
      && !incoming.get(node.id).some(edge => types.get(edge.source) === 'eventBasedGateway'));
    // Decide every join before redirecting edges in the container.
    const plans = targets.map(target => ({ target, type: joinType(target.id, incoming.get(target.id), graph) }));
    for (const { target, type } of plans) {
      if (type === null) {
        ambiguousJoins.push({ target: target.id, process: processId });
        continue;
      }
      const join = { id: mintId(used, `gw_join_${target.id}`), type, mark: DERIVED_JOIN };
      derived.push(insertJoin(container, lanes, processId, used, target, join));
    }
  }
  for (const node of container.nodes) deriveJoinsIn(node, lanes, processId, used, derived, ambiguousJoins);
}

/**
 * A mixed gateway (two or more sequence flows in, two or more out) becomes a join of the fitting type
 * (`MIXED_JOIN_TYPE`) and the gateway itself, which keeps its id, name and outgoing flows and only
 * splits. Same containers, ids, lane, happy path and onward flow as for the joins above; the join is
 * called `gw_mixed_<gateway>`.
 */
function deriveMixedGateways(lc, derived) {
  const used = collectDocumentIds(lc);
  const processes = lc.pools ? lc.pools.map(p => [p, p.id]) : [[lc, null]];
  for (const [proc, processId] of processes) deriveMixedIn(proc, proc.lanes, processId, used, derived);
}

/** The mixed gateways of one container, then of its subprocesses. */
function deriveMixedIn(container, lanes, processId, used, derived) {
  if (!Array.isArray(container.nodes)) return;
  if (Array.isArray(container.edges)) {
    const targets = container.nodes.filter(node => Object.hasOwn(MIXED_JOIN_TYPE, node.type)
      && container.edges.filter(edge => edge.target === node.id).length >= 2
      && container.edges.filter(edge => edge.source === node.id).length >= 2);
    for (const target of targets) {
      const join = { id: mintId(used, `gw_mixed_${target.id}`), type: MIXED_JOIN_TYPE[target.type], mark: DERIVED_MIXED_JOIN };
      derived.push(insertJoin(container, lanes, processId, used, target, join));
    }
  }
  for (const node of container.nodes) deriveMixedIn(node, lanes, processId, used, derived);
}

const DERIVATIONS = { joinGateways: deriveJoinGateways, mixedGateways: deriveMixedGateways };

/**
 * @param {object} lc - Logic-Core (single process or collaboration); never changed
 * @param {object} [derivations] - `{ <name>: true }` switches a derivation on
 * @returns {{ lc: object, derived: Array<{ kind: 'joinGateway' | 'mixedGatewayJoin', id: string, target: string,
 *   edge: string, process: string | null }>, ambiguousJoins: Array<{ target: string, process: string | null }> }}
 */
export function applyDerivations(lc, derivations) {
  const copy = JSON.parse(JSON.stringify(lc));
  const derived = [], ambiguousJoins = [];
  for (const [name, derive] of Object.entries(DERIVATIONS)) {
    if (derivations?.[name] === true) derive(copy, derived, ambiguousJoins);
  }
  return { lc: copy, derived, ambiguousJoins };
}

// What a derived join gateway and its onward flow carry when they come back exactly as the
// writer left them — after applyDerivations, and after either importer read the XML. Any other
// key (documentation, a colour, a label, a condition, a default mark, a foreign attribute) is an
// edit a person made, and an edited element is theirs. So is another lane than the target's (`inLaneOfTarget`).
const UNTOUCHED_JOIN_KEYS = new Set(['id', 'type', 'name', 'lane', 'has_join', '_derived']);
const UNTOUCHED_ONWARD_KEYS = new Set(['id', 'source', 'target', 'isHappyPath']);
const onlyKeys = (obj, allowed) => Object.keys(obj).every(key => allowed.has(key));

/**
 * Whether `gateway` with its one `onward` flow is a join the derivation could have produced in
 * `container`: at least one flow enters it, and the onward flow ends at a node of the same
 * container that is not a gateway. Removing anything else would change what the process does — an
 * XOR merge in front of a parallel join folded into that join deadlocks — or re-point the incoming
 * flows at an id that is not there.
 */
function isDerivableJoin(container, edges, gateway, onward) {
  const target = container.nodes.find(node => node.id === onward.target);
  return target !== undefined && !isGateway(target.type)
    && edges.some(edge => edge.target === gateway.id);
}

/**
 * Whether `join` with its one `onward` flow is a join `mixedGateways` could have split off: at least
 * two flows enter it, and the onward flow is the only one into a gateway that splits and whose type
 * gives a join of this type. Folding any other pair back would change what the process does.
 */
function isMixedJoin(container, edges, join, onward) {
  const target = container.nodes.find(node => node.id === onward.target);
  return target !== undefined && Object.hasOwn(MIXED_JOIN_TYPE, target.type) && MIXED_JOIN_TYPE[target.type] === join.type
    && edges.filter(edge => edge.target === target.id).length === 1
    && edges.filter(edge => edge.source === target.id).length >= 2
    && edges.filter(edge => edge.target === join.id).length >= 2;
}

/** Whether `node` is what the derivation marked `kind` writes; false for an unknown marker. */
function isUneditedJoin(kind, container, edges, node, onward) {
  // A parallel join changes token synchronisation and must stay explicit on import.
  if (kind === DERIVED_JOIN) return node.type === 'exclusiveGateway' && isDerivableJoin(container, edges, node, onward);
  return kind === DERIVED_MIXED_JOIN && isMixedJoin(container, edges, node, onward);
}

/**
 * Whether `join` lies in the lane of the node it leads to, where the derivation puts it (both in none
 * counts: children of a subprocess). In any other lane a person moved one of the two.
 */
function inLaneOfTarget(container, lanes, join, onward) {
  const target = container.nodes.find(node => node.id === onward.target);
  return target !== undefined && resolveLaneId({ lanes }, join) === resolveLaneId({ lanes }, target);
}

/** Drop `id` from every `nodeIds` list in a lane tree. */
function dropFromLanes(lanes, id) {
  for (const lane of lanes || []) {
    if (Array.isArray(lane.nodeIds)) lane.nodeIds = lane.nodeIds.filter(x => x !== id);
    dropFromLanes(lane.children, id);
  }
}

/**
 * Remove the untouched derived elements of one container (a process, a pool or a subprocess,
 * nested containers first) and unmark the rest, nodes and edges alike. `lanes` is the enclosing
 * process's lane tree.
 */
function removeDerivedIn(container, lanes, referenced) {
  if (!Array.isArray(container.nodes)) return;
  for (const node of container.nodes) removeDerivedIn(node, lanes, referenced);
  const edges = Array.isArray(container.edges) ? container.edges : [];
  // An edge's marker only ever confirms its gateway's: read here, then gone from every edge. The
  // importers never set it — they check the onward flow's marker in the XML themselves.
  const edgeMarks = new Map();
  for (const edge of edges) {
    if (!('_derived' in edge)) continue;
    edgeMarks.set(edge, edge._derived);
    delete edge._derived;
  }

  for (const node of [...container.nodes]) {
    if (!('_derived' in node)) continue;
    const kind = node._derived;
    delete node._derived;
    const outgoing = edges.filter(edge => edge.source === node.id);
    const [onward] = outgoing;
    const untouched = !node.name && onlyKeys(node, UNTOUCHED_JOIN_KEYS)
      && outgoing.length === 1 && onlyKeys(onward, UNTOUCHED_ONWARD_KEYS)
      && (edgeMarks.get(onward) ?? DERIVED_JOIN_FLOW) === DERIVED_JOIN_FLOW
      && !referenced.has(node.id) && !referenced.has(onward.id)
      && inLaneOfTarget(container, lanes, node, onward)
      && isUneditedJoin(kind, container, edges, node, onward);
    if (!untouched) continue;

    for (const edge of edges) if (edge.target === node.id) edge.target = onward.target;
    edges.splice(edges.indexOf(onward), 1);
    container.nodes.splice(container.nodes.indexOf(node), 1);
    dropFromLanes(lanes, node.id);
  }
}

/**
 * The inverse of applyDerivations, for a model read back from XML: every derived element still as
 * the writer left it is removed — a join gateway's incoming flows end at the onward flow's target
 * again, the gateway, the onward flow and the gateway's lane `nodeIds` entries go. Only what the
 * derivations can produce is removed (`isDerivableJoin`, `isMixedJoin`): imported XML is untrusted, and removing
 * anything else could change what the process does. A derived element a person edited stays and
 * loses its marker. No node and no edge of the result, in any process, pool or subprocess, carries
 * a `_derived` key (references/input-schema.json allows no unknown node key).
 *
 * @param {object} lc - Logic-Core (single process or collaboration); never changed
 * @returns {object} a copy without derived elements
 */
export function removeDerivedElements(lc) {
  const copy = JSON.parse(JSON.stringify(lc));
  // An association or message flow that ends at the gateway or at its onward flow was drawn by a
  // person: removing either would leave it pointing at nothing.
  const referenced = new Set();
  for (const link of [...(copy.associations || []), ...(copy.messageFlows || [])]) {
    referenced.add(link.source);
    referenced.add(link.target);
  }
  for (const proc of copy.pools || [copy]) removeDerivedIn(proc, proc.lanes, referenced);
  return copy;
}
