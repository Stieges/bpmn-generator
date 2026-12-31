/**
 * Hiding steps in a view (format 2.x): `reduceView` takes the intermediate form after `formLanes`
 * and leaves out the steps a view's `hide` names, bridging their sequence flows; `checkReduction`
 * asserts that the result keeps the flow of what is drawn. Pure: neither argument is changed.
 *
 * Which steps are looked at: a property selector (`automatic`, `types`) looks at the top level of
 * each process and at the children of expanded subprocesses at any depth (event subprocesses
 * included), never inside a collapsed subprocess; an id selector (`steps`) names any flow node.
 * A step stays visible with hint H22 when the first reason that applies is found, in this order:
 *
 *   kind (silent for a property selector): a start event, an end event, a boundary event, a
 *   gateway, a subprocess or transaction, a compensation activity, a link event, a step inside a
 *   collapsed subprocess;
 *   flow (H22 for both kinds): a boundary event is attached to it, no sequence flow enters it, no
 *   sequence flow leaves it, more than one leaves it, its leaving flow carries a label, a condition
 *   or a default mark, a flow entering it comes from an event-based gateway, a flow entering it
 *   comes from its successor (hiding it would make a self-loop), or more than one flow enters it
 *   and its successor is a parallel, inclusive or complex gateway.
 *
 * The remaining candidates are hidden one by one in model order on the current flows: every
 * entering flow keeps its id and facts, ends at the successor and is marked
 * `_derived: 'bridgedFlow'`; the leaving flow is dropped. A message flow of a hidden step moves to
 * the step's pool (H23) and `moved` names, per end, the drawn neighbours the step was bridged
 * between (its predecessors, then its successor, each followed past other hidden steps), so the
 * layout can dock the flow there instead of at the middle of the pool; its data references and
 * their `_access` associations go; an association to it goes, and a text annotation left with no association goes too (H23). A lane that holds no
 * drawn node goes (a parent lane only when all its leaf lanes go), and the artefacts are placed
 * again by `formLanes`' rule. A gateway whose branches all lead to one node only after hiding stays
 * drawn with H24.
 */

import { isAutomaticStep, processesOf, allLanes, isFlowNode, placeArtefacts } from './model-v2.js';
import { isGateway, isBoundaryEvent, isLinkThrowEvent, isLinkCatchEvent, linkPairs } from './types.js';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => JSON.parse(JSON.stringify(v));
// A step without a name (none, empty as an importer reads an unnamed element, or blank) reads by its
// id alone, as the C09 notes of model-v2.js name one.
const nodeLabel = (n) => (typeof n.name === 'string' && n.name.trim() ? `"${n.name}" (${n.id})` : `"${n.id}"`);
const isExpanded = (n) => n.isExpanded === true && Array.isArray(n.nodes) && n.nodes.length > 0;
const JOIN_KIND = new Map([['parallelGateway', 'parallel'], ['inclusiveGateway', 'inclusive'], ['complexGateway', 'complex']]);

/**
 * Every flow node of the document in model order (depth-first, a container before its children),
 * with the container whose `nodes` and `edges` hold it, its process and its nearest collapsed
 * ancestor (null when every ancestor is expanded).
 */
function flowNodeIndex(lc) {
  const entries = [];
  for (const proc of processesOf(lc)) {
    const walk = (container, collapsed) => {
      for (const n of container.nodes ?? []) {
        if (!isPlainObject(n)) continue;
        if (isFlowNode(n)) entries.push({ node: n, container, proc, collapsed });
        if (Array.isArray(n.nodes) && n.nodes.length > 0) walk(n, isExpanded(n) ? collapsed : n);
      }
    };
    walk(proc.container, null);
  }
  return entries;
}

/** The kind reason (1–8) a step is never hidden for, else null. */
function kindReason({ node: n, collapsed }) {
  if (n.type === 'startEvent') return 'a start event is never hidden';
  if (n.type === 'endEvent') return 'an end event is never hidden';
  if (isBoundaryEvent(n)) return 'a boundary event is never hidden';
  if (isGateway(n.type)) return 'a gateway is never hidden';
  if (n.type === 'subProcess') return 'a subprocess is never hidden';
  if (n.type === 'transaction') return 'a transaction is never hidden';
  if (n.isCompensation === true) return 'a compensation activity is never hidden';
  if (isLinkThrowEvent(n) || isLinkCatchEvent(n)) return 'a link event is never hidden';
  if (collapsed) return `it is inside the collapsed subprocess "${collapsed.id}"`;
  return null;
}

const carriesFacts = (f) => (typeof f.label === 'string' && f.label !== '') || f.condition !== undefined
  || f.isConditional === true || f.isDefault === true;

/** The flow reason (10–17) a step stays visible for on the current flows, else null. */
function flowReason({ node: n, container }) {
  const edges = container.edges ?? [];
  const nodeOf = (id) => container.nodes.find((x) => isPlainObject(x) && x.id === id);
  if (container.nodes.some((x) => isPlainObject(x) && x.attachedTo === n.id)) return 'a boundary event is attached to it';
  const into = edges.filter((f) => f.target === n.id);
  const out = edges.filter((f) => f.source === n.id);
  if (into.length === 0) return 'no sequence flow enters it';
  if (out.length === 0) return 'no sequence flow leaves it';
  if (out.length > 1) return `${out.length} sequence flows leave it`;
  const [leave] = out;
  if (carriesFacts(leave)) return `its leaving flow "${leave.id}" has a label, a condition or a default mark`;
  const eventGateway = into.map((f) => nodeOf(f.source)).find((s) => s?.type === 'eventBasedGateway');
  if (eventGateway) return `it follows the event-based gateway "${eventGateway.id}"`;
  const succ = leave.target;
  if (into.some((f) => f.source === succ)) return `hiding it would make a flow from "${succ}" to itself`;
  const kind = JOIN_KIND.get(nodeOf(succ)?.type);
  if (into.length > 1 && kind) return `hiding it would lead ${into.length} flows into the ${kind} gateway "${succ}"`;
  return null;
}

/** Removes the nodes of `ids` from every container of the document (any depth). */
function removeNodes(lc, ids) {
  const walk = (container) => {
    if (!Array.isArray(container.nodes)) return;
    container.nodes = container.nodes.filter((n) => !(isPlainObject(n) && ids.has(n.id)));
    for (const n of container.nodes) if (isPlainObject(n)) walk(n);
  };
  for (const proc of processesOf(lc)) walk(proc.container);
}

/**
 * Hides the steps a view's `hide` (`{ automatic?, types?, steps? }`) names in the intermediate form
 * `lc` after `formLanes`; `resolved` is the `resolveFields` result of the model. Neither argument
 * is changed.
 * @returns {{ lc: object, hints: object[], notDrawn: Set<string>, prunedLanes: Set<string>, hidden: Map<string, string[]>, moved: Map<string, { source?: string[], target?: string[] }> }}
 *   `hints`: H22 per named step that stays (model order), H22 per unknown id (view order), H23 in
 *   the order they arise, H24 per gateway (model order). `notDrawn`: the hidden steps and their
 *   data references. `prunedLanes`: the lanes removed, parents included. `hidden`: the hidden
 *   step ids per process (pool) id, in model order. `moved`: per message flow moved to a pool (in
 *   the order they arise), per moved end the drawn nodes the hidden step lay between — its drawn
 *   predecessors in flow order, then its drawn successor; all on the hidden step's own level.
 */
export function reduceView(lc, resolved, { hide } = {}) {
  const out = clone(lc);
  const result = { lc: out, hints: [], notDrawn: new Set(), prunedLanes: new Set(), hidden: new Map(), moved: new Map() };
  if (hide === undefined) return result;

  const named = new Set(hide.steps ?? []);
  const types = new Set(hide.types ?? []);
  const entries = flowNodeIndex(out);
  const known = new Set(entries.map((e) => e.node.id));
  const byProperty = (e) => !e.collapsed && (types.has(e.node.type)
    || (hide.automatic === true && isAutomaticStep(e.node.type, e.node._assignments, resolved.performsType)));

  // the branch targets of every gateway before hiding (H24)
  const fullTargets = new Map();
  for (const e of entries) {
    if (!isGateway(e.node.type)) continue;
    fullTargets.set(e.node.id, new Set((e.container.edges ?? []).filter((f) => f.source === e.node.id).map((f) => f.target)));
  }

  const stays = [];
  const moved = [];
  const bridges = new Map();   // hidden step id → { preds, succ } on the flows when it was hidden
  const movedEnds = [];        // [flow id, end, hidden step id]
  const associations = () => (Array.isArray(out.associations) ? out.associations : []);
  for (const e of entries) {
    const n = e.node;
    const byId = named.has(n.id);
    if (!byId && !byProperty(e)) continue;
    const prefix = e.proc.prefix;
    const kind = kindReason(e);
    if (kind !== null) {
      if (byId) stays.push({ code: 'H22', message: `${prefix}Step ${nodeLabel(n)} stays visible: ${kind}.`, elements: [n.id] });
      continue;
    }
    const reason = flowReason(e);
    if (reason !== null) {
      stays.push({ code: 'H22', message: `${prefix}Step ${nodeLabel(n)} stays visible: ${reason}.`, elements: [n.id] });
      continue;
    }

    // bridge: the entering flows end at the successor, the leaving flow goes
    const { container } = e;
    const leave = container.edges.find((f) => f.source === n.id);
    bridges.set(n.id, { preds: container.edges.filter((f) => f.target === n.id).map((f) => f.source), succ: leave.target });
    for (const f of container.edges) {
      if (f.target !== n.id) continue;
      f.target = leave.target;
      f._derived = 'bridgedFlow';
    }
    container.edges = container.edges.filter((f) => f !== leave);

    // message flows move to the step's pool
    for (const m of out.messageFlows ?? []) {
      for (const [end, verb] of [['source', 'starts at'], ['target', 'ends at']]) {
        if (m[end] !== n.id) continue;
        m[end] = e.proc.id;
        movedEnds.push([m.id, end, n.id]);
        moved.push({ code: 'H23', message: `${prefix}Message flow "${m.id}" of step "${n.id}", which is not drawn, now ${verb} "${e.proc.id}".`, elements: [m.id, n.id, e.proc.id] });
      }
    }

    // its data references, then every association that touches what goes
    const gone = new Set([n.id]);
    for (const a of associations()) {
      if (a._access === undefined) continue;
      if (a.source === n.id) gone.add(a.target);
      else if (a.target === n.id) gone.add(a.source);
    }
    const ends = new Set([...gone, leave.id]);
    const before = associations();
    const touches = (a) => ends.has(a.source) || ends.has(a.target);
    if (before.some(touches)) {
      const touched = new Set();
      for (const a of before.filter(touches)) touched.add(a.source).add(a.target);
      out.associations = before.filter((a) => !touches(a));
      const left = new Set(out.associations.flatMap((a) => [a.source, a.target]));
      const orphans = new Set();
      for (const x of allNodesOf(out)) {
        if (x.type === 'textAnnotation' && touched.has(x.id) && !left.has(x.id)) orphans.add(x.id);
      }
      for (const id of orphans) {
        moved.push({ code: 'H23', message: `${prefix}Text annotation "${id}" belonged only to step "${n.id}", which is not drawn; it is left out.`, elements: [id, n.id] });
      }
      removeNodes(out, orphans);
    }
    removeNodes(out, gone);
    for (const id of gone) result.notDrawn.add(id);
    if (!result.hidden.has(e.proc.id)) result.hidden.set(e.proc.id, []);
    result.hidden.get(e.proc.id).push(n.id);
  }
  const unknown = [...named].filter((id) => !known.has(id))
    .map((id) => ({ code: 'H22', message: `The view names step "${id}" to hide; the model has no such step.`, elements: [id] }));

  // H24: a gateway whose branches all lead to one node only now
  const merged = [];
  for (const e of entries) {
    if (!fullTargets.has(e.node.id)) continue;
    const outs = (e.container.edges ?? []).filter((f) => f.source === e.node.id);
    const targets = new Set(outs.map((f) => f.target));
    if (outs.length >= 2 && targets.size === 1 && fullTargets.get(e.node.id).size > 1) {
      const [x] = targets;
      merged.push({ code: 'H24', message: `${e.proc.prefix}Gateway ${nodeLabel(e.node)} stays drawn: after hiding, all its branches lead to "${x}".`, elements: [e.node.id, x] });
    }
  }
  result.hints = [...stays, ...unknown, ...moved, ...merged];

  // the drawn neighbours of each moved end: a neighbour hidden later stands for its own neighbours
  const drawnPreds = (id, seen = new Set()) => bridges.get(id).preds.flatMap((p) => {
    if (!bridges.has(p)) return [p];
    if (seen.has(p)) return [];
    seen.add(p);
    return drawnPreds(p, seen);
  });
  const drawnSucc = (id) => {
    const seen = new Set([id]);
    let s = bridges.get(id).succ;
    while (bridges.has(s) && !seen.has(s)) {
      seen.add(s);
      s = bridges.get(s).succ;
    }
    return s;
  };
  for (const [flowId, end, step] of movedEnds) {
    const near = [...new Set([...drawnPreds(step), drawnSucc(step)])];
    if (!result.moved.has(flowId)) result.moved.set(flowId, {});
    result.moved.get(flowId)[end] = near;
  }

  if (result.hidden.size > 0) {
    for (const proc of processesOf(out)) {
      const laneList = proc.container.lanes;
      if (!Array.isArray(laneList) || laneList.length === 0) continue;
      const top = proc.container.nodes;
      const used = new Set(top.filter((n) => isFlowNode(n) && typeof n.lane === 'string').map((n) => n.lane));
      const prune = (list) => list.filter((l) => {
        if (Array.isArray(l.children) && l.children.length > 0) {
          l.children = prune(l.children);
          if (l.children.length > 0) return true;
        } else if (used.has(l.id)) return true;
        result.prunedLanes.add(l.id);
        return false;
      });
      proc.container.lanes = prune(laneList);
      const firstLeaf = allLanes(proc.container.lanes).find((l) => !(l.children?.length > 0));
      const flowLane = new Map(top.filter((n) => isFlowNode(n) && typeof n.lane === 'string').map((n) => [n.id, n.lane]));
      if (firstLeaf) placeArtefacts(top, associations(), flowLane, firstLeaf.id);
    }
  }

  checkReduction(lc, out, result.notDrawn);
  return result;
}

/** Every node of the document at any depth (flow nodes and artefacts). */
function allNodesOf(lc) {
  const found = [];
  const walk = (container) => {
    for (const n of container.nodes ?? []) {
      if (!isPlainObject(n)) continue;
      found.push(n);
      walk(n);
    }
  };
  for (const proc of processesOf(lc)) walk(proc.container);
  return found;
}

/** Every container level of the document: each process (pool) and each node with `nodes`, by id. */
function levelsOf(lc) {
  const levels = new Map();
  const walk = (container) => {
    for (const n of container.nodes ?? []) {
      if (isPlainObject(n) && Array.isArray(n.nodes)) { levels.set(n.id, n); walk(n); }
    }
  };
  for (const proc of processesOf(lc)) { levels.set(proc.id, proc.container); walk(proc.container); }
  return levels;
}

/** For one container level: node id → the set of flow nodes it reaches over sequence flows and link pairs. */
function reachability(container) {
  const nodes = (container.nodes ?? []).filter(isFlowNode);
  const succ = new Map(nodes.map((n) => [n.id, []]));
  for (const f of container.edges ?? []) succ.get(f.source)?.push(f.target);
  for (const [t, catches] of linkPairs(nodes).targetsOf) succ.get(t)?.push(...catches);
  const reach = new Map();
  for (const { id } of nodes) {
    const seen = new Set();
    const stack = [...succ.get(id)];
    while (stack.length) {
      const x = stack.pop();
      if (seen.has(x)) continue;
      seen.add(x);
      stack.push(...(succ.get(x) ?? []));
    }
    reach.set(id, seen);
  }
  return reach;
}

/**
 * Asserts that `reduced` is a sound reduction of `full` that leaves out `notDrawn`; throws
 * `Error('reduceView internal error: <what>')` on a violation, a bug of reduceView, never a finding
 * about the model:
 *   - per container level, the flow nodes are those of `full` without `notDrawn`, every flow end
 *     is one of them, no flow is a self-loop that `full` lacks, and reachability among them over
 *     sequence flows plus one edge from each link throw event to each of its catch events equals
 *     that of `full`;
 *   - no node of `notDrawn` is in the document;
 *   - every message flow end is a drawn node or a pool id; both ends of every association are
 *     drawn (text annotations, groups and the `_access` associations of data references included);
 *   - every lane of a drawn top-level node names a leaf lane of its process.
 */
export function checkReduction(full, reduced, notDrawn) {
  const fail = (what) => { throw new Error(`reduceView internal error: ${what}`); };
  const fullLevels = levelsOf(full);
  const reducedLevels = levelsOf(reduced);
  for (const [id, fullLevel] of fullLevels) {
    if (notDrawn.has(id)) continue;
    const level = reducedLevels.get(id);
    if (!level) fail(`container "${id}" is missing`);
    const expected = (fullLevel.nodes ?? []).filter(isFlowNode).map((n) => n.id).filter((x) => !notDrawn.has(x));
    const drawn = new Set((level.nodes ?? []).filter(isFlowNode).map((n) => n.id));
    if (expected.length !== drawn.size || expected.some((x) => !drawn.has(x))) fail(`the flow nodes of "${id}" are not those of the model without the hidden steps`);
    const fullLoops = new Set((fullLevel.edges ?? []).filter((f) => f.source === f.target).map((f) => f.id));
    for (const f of level.edges ?? []) {
      if (!drawn.has(f.source) || !drawn.has(f.target)) fail(`flow "${f.id}" of "${id}" ends at a node that is not drawn there`);
      if (f.source === f.target && !fullLoops.has(f.id)) fail(`flow "${f.id}" is a self-loop`);
    }
    const before = reachability(fullLevel);
    const after = reachability(level);
    for (const u of drawn) {
      for (const v of drawn) {
        if (before.get(u).has(v) !== after.get(u).has(v)) fail(`"${u}" ${before.get(u).has(v) ? 'no longer reaches' : 'now reaches'} "${v}"`);
      }
    }
  }

  const nodes = allNodesOf(reduced);
  const present = new Set(nodes.map((n) => n.id));
  for (const id of notDrawn) if (present.has(id)) fail(`"${id}" is not drawn but still in the document`);
  const pools = new Set([...(reduced.pools ?? []), ...(reduced.collapsedPools ?? [])].filter(isPlainObject).map((p) => p.id));
  for (const m of reduced.messageFlows ?? []) {
    for (const end of [m.source, m.target]) if (!present.has(end) && !pools.has(end)) fail(`message flow "${m.id}" ends at "${end}", which is not drawn`);
  }
  const flows = new Set();
  for (const level of reducedLevels.values()) for (const f of level.edges ?? []) flows.add(f.id);
  for (const a of reduced.associations ?? []) {
    for (const end of [a.source, a.target]) if (!present.has(end) && !flows.has(end)) fail(`association "${a.id}" ends at "${end}", which is not drawn`);
  }

  for (const proc of processesOf(reduced)) {
    const laneList = proc.container.lanes;
    if (!Array.isArray(laneList) || laneList.length === 0) continue;
    const leaves = new Set(allLanes(laneList).filter((l) => !(l.children?.length > 0)).map((l) => l.id));
    for (const n of proc.container.nodes ?? []) {
      if (isPlainObject(n) && typeof n.lane === 'string' && !leaves.has(n.lane)) fail(`node "${n.id}" is in lane "${n.lane}", which is not drawn`);
    }
  }
}
