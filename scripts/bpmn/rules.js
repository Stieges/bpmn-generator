/**
 * BPMN Fachliches Regelwerk — Modulare Regel-Engine
 *
 * The BPMN rule set's `main` partition: S01–S17, M01–M13, P01–P03, WF01–WF03, O01–O04 (SC01/SC06
 * belong to the same rule set but run in the scenario pipeline, scripts/bpmn/scenario-rules.js).
 * Each entry here carries id, description, ref, scope and check — never layer or defaultSeverity:
 * those come from references/ontology.jsonld via buildRuleCatalog (scripts/shared/rule-catalog.js),
 * which aborts this module's import when code and ontology disagree.
 *
 * Quellen:
 *   - OMG BPMN 2.0.2 (ISO/IEC 19510:2013)
 *   - 7PMG (Mendling/Reijers/van der Aalst, 2010)
 *   - Bruce Silver: BPMN Method & Style
 *   - modeling-guidelines.org
 *   - BEF4LLM (Kourani et al., 2025)
 */

import { loadRuleProfile, isRuleEnabled, getEffectiveSeverity, auditProfile, assertRuleProfile, carryProvenance, ProfileRejectedError } from '../shared/rule-profile.js';
import { buildRuleCatalog, profileContext } from '../shared/rule-catalog.js';
import {
  isEvent, isGateway, isBoundaryEvent, isArtifact, isContainerNode, CONTAINER_TYPES, TASK_TYPES,
  isActivity, isInteractionNode, isSequenceFlowExempt, isLinkThrowEvent, isLinkCatchEvent, linkPairs,
  OMG_NODE_FIELD_SCOPE, isFieldOutOfScope, isFieldWrongType, resolveDefinitionRef,
  edgeFieldSpec, writesIsInterrupting,
} from './types.js';
import { resolveFlowSemantics, resolveLaneId, emptyLeafLanes } from './topology.js';
import { checkWorkflowNetSoundness, validateWorkflowNetOptions } from './workflow-net.js';
import { runOptimizationAnalysis } from './optimize.js';
import { CFG } from '../shared/utils.js';
import { markerOf } from './icons.js';
import { modelLanguage, namingFor, namingMessage } from './naming/index.js';
import { MARKER_NONE, allowsMarkerNone } from './naming/markers.js';

/** How a finding names an edge: its id, or `source→target` for an edge that has none yet. */
function edgeRef(e) {
  return e.id || `${e.source}→${e.target}`;
}

// ═══════════════════════════════════════════════════════════════════════
// Helpers (internal)
// ═══════════════════════════════════════════════════════════════════════

function buildAdjacency(edges, fromKey, toKey) {
  const adj = {};
  for (const e of edges) {
    if (!adj[e[fromKey]]) adj[e[fromKey]] = [];
    adj[e[fromKey]].push(e);
  }
  return adj;
}

function countIncoming(nodeId, incomingMap) {
  return (incomingMap[nodeId] || []).length;
}

/**
 * Every node, at every nesting level, across every pool of a Logic-Core document — or of the
 * single process, when there are no pools — indexed by id.
 *
 * One walk, shared by the three message-flow rules (S10, S12, S14) that all ask the same
 * question of the same graph. They had grown three private copies of it; S12's and S14's were
 * byte-identical, and the copies are how the three came to disagree about what "a node" is (S12
 * gained the `isExpanded` fix that S10 did not have). A rule object that only needs to *look
 * something up* loses nothing by not restating the walk; the ones carrying real judgment (S05's
 * `starvedParallelJoins`, S13's container-scoped collect) keep theirs, because there the walk
 * IS the rule.
 *
 * Returns the node objects, not just their types: S14 has to ask `isContainerNode`, which reads
 * `nodes` as well as `type`.
 *
 * Recursion is unconditional on `n.nodes` — not gated on `isExpanded`, a BPMNShape attribute
 * (BPMNDI.xsd:55, BPMNDI.cmof:34) with no semantic counterpart, and not gated on the container's
 * declared type either, matching every other descent in the repo. Gating on `isExpanded` made a
 * collapsed container's children invisible for purely graphical reasons.
 *
 * Deliberately NOT `redesign-core.js`'s `collectIds`: that one also returns pool, lane and edge
 * ids. S10 admits pool ids separately and on purpose (a Participant IS an InteractionNode,
 * BPMN20.cmof:863); a lane or an edge id is an endpoint no reading of the standard allows, and
 * folding them into the same set would silently accept both.
 *
 * @param {object} lc - Logic-Core document (pools, or a single process)
 * @returns {Map<string, object>} node id → node
 */
function nodesById(lc) {
  const byId = new Map();
  const collectFrom = (container) => {
    for (const n of (container.nodes || [])) {
      byId.set(n.id, n);
      if (n.nodes) collectFrom(n);
    }
  };
  for (const p of (lc.pools || [lc])) collectFrom(p);
  return byId;
}

/**
 * The four definition-reference rows of `OMG_NODE_FIELD_SCOPE`, with the definition kind each one
 * points at. Derived from the table, so S16/S17 and the serialiser cannot disagree about which
 * classes may carry which reference.
 */
const DEFINITION_REF_ROWS = OMG_NODE_FIELD_SCOPE
  .filter((f) => f.shape === 'eventDefinition' && /^\w+Ref$/.test(f.field))
  .map((spec) => ({
    kind: spec.field.replace(/Ref$/, ''), field: spec.field, attr: spec.attr, allowed: spec.allowed, scope: spec.scope,
  }));

/** Every node of the document in document order, at every nesting level, across all pools. */
function everyNode(lc) {
  const out = [];
  const walk = (nodes) => { for (const n of (nodes || [])) { out.push(n); walk(n.nodes); } };
  for (const p of (lc.pools || [lc])) walk(p.nodes);
  return out;
}

/**
 * Link catch events that share a link name on one level, as S04 findings — at EVERY level of the
 * process, each subprocess (expanded or collapsed, event subprocesses and transactions included)
 * on its own.
 *
 * A link name names one target: a `LinkEventDefinition` has any number of `source` but at most
 * one `target` (Semantic.xsd, tLinkEventDefinition: `target` maxOccurs="1"; OMG §10.4.5), so
 * several throw events may lead to one catch event, never one throw event to several. `linkPairs`
 * pairs by name and so leads a throw event to every catch event of its name; with two of them the
 * model is ambiguous, the written XML is still XSD-valid, and nothing else reports it.
 *
 * Why every level when the rest of S04 looks at the top level only ("Nicht rekursiv",
 * references/fachliches-regelwerk.md): the level IS the scope of a link name — a pair never
 * crosses a container boundary — so each level is judged by itself, the way `linkPairs` matches.
 * A nameless catch event has no link name to share; S04 reports it as unreached already.
 */
function duplicateLinkCatches(proc) {
  const msgs = [];
  const visit = (container, where) => {
    const nodes = container.nodes || [];
    const { nameOf } = linkPairs(nodes);
    const byName = new Map();
    for (const n of nodes) {
      const name = isLinkCatchEvent(n) && nameOf.get(n.id);
      if (name) byName.set(name, [...(byName.get(name) || []), n.id]);
    }
    for (const [name, ids] of byName) {
      if (ids.length < 2) continue;
      msgs.push(`Link catch events ${ids.map(id => `"${id}"`).join(', ')} share the link name "${name}" on one level (${where}) — `
        + 'a link name has one target only, so a link throw event with that name has no single continuation.');
    }
    for (const n of nodes) if (n.nodes) visit(n, `subprocess "${n.id}"`);
  };
  visit(proc, 'the process');
  return msgs;
}

function traceReachable(startId, outgoing, nodeMap, maxDepth = 50) {
  const visited = new Set();
  const queue = [startId];
  let depth = 0;
  while (queue.length > 0 && depth < maxDepth) {
    const current = queue.shift();
    if (visited.has(current)) continue;
    visited.add(current);
    for (const edge of (outgoing[current] || [])) {
      if (!visited.has(edge.target)) queue.push(edge.target);
    }
    depth++;
  }
  visited.delete(startId);
  return visited;
}

function isReachableWithout(from, to, outgoing, exclude, nodeMap, maxDepth = 50) {
  const visited = new Set(exclude);
  const queue = [from];
  let depth = 0;
  while (queue.length > 0 && depth < maxDepth) {
    const current = queue.shift();
    if (current === to) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const edge of (outgoing[current] || [])) {
      if (!visited.has(edge.target)) queue.push(edge.target);
    }
    depth++;
  }
  return false;
}

/**
 * Every node reachable from one branch of a split gateway, the branch's own
 * first node included.
 *
 * The split itself is never expanded: a loop running back to it would otherwise
 * make one branch look as if it could reach the other, which is exactly how a
 * real deadlock would disappear from view.
 */
function reachFromBranch(branchStart, splitId, outgoing) {
  const visited = new Set();
  const queue = [branchStart];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (visited.has(cur) || cur === splitId) continue;
    visited.add(cur);
    for (const edge of (outgoing[cur] || [])) {
      if (!visited.has(edge.target)) queue.push(edge.target);
    }
  }
  return visited;
}

/** Human-readable handle for a sequence flow — its id, or its endpoints. */
function flowRef(edge) {
  return edge.id || `${edge.source}→${edge.target}`;
}

/** Outgoing and incoming adjacency of one process, keyed by node id. */
function processAdjacency(proc) {
  const edges = proc.edges || [];
  return { outgoing: buildAdjacency(edges, 'source', 'target'), incoming: buildAdjacency(edges, 'target', 'source') };
}

/**
 * S05/S06 — parallel joins that a mutually exclusive split can starve.
 *
 * Both rules used to ask *"do two branches of this split reach the AND-join?"*.
 * That is a reachability question, not a token question, and it rejects sound
 * models: two branches that re-converge at a merge **before** the parallel block
 * both reach the join, yet by then the choice is resolved, a single token enters
 * the AND-fork and forks into exactly the tokens the join waits for. There is no
 * deadlock, and S05 blocked generation entirely (severity ERROR ⇒ no output).
 *
 * The question that actually identifies a deadlock is asked per **incoming flow**
 * of the join, because a parallel join fires only once every incoming flow
 * carries a token:
 *
 *   1. for each incoming flow, collect which branches of the split can supply it
 *      — either by reaching its source, or by BEING that branch's own edge (the
 *      split may flow straight into the join; see the `suppliers` comment);
 *   2. ignore the flows no branch can supply (`influenced` below) — those are fed
 *      from outside this split's subgraph, typically by a concurrent thread of an
 *      enclosing AND block, and no choice at the split can starve them;
 *   3. if all remaining flows agree on their supplying-branch set, then every
 *      choice either feeds all of them or none of them — no starvation;
 *   4. if two of them disagree, some branch supplies one but never the other, and
 *      the join waits for a token this run can no longer produce.
 *
 * Step 4 is strictly stronger than "two incoming flows have *disjoint* supplying
 * branches": with three branches A/B/C where A feeds only flow 1, C only flow 2
 * and B both, no pair of flows is disjoint, yet choosing A still deadlocks. See
 * the "no two arms are exclusive" test in pipeline.test.js.
 *
 * Deliberately conservative in one place: a flow counts as suppliable by a branch
 * as soon as its SOURCE node is reachable from that branch, without proving the
 * flow itself can still fire. That over-approximates the supplying sets, which
 * makes them more likely to agree — so the residual error is a missed deadlock,
 * never a fabricated one. The exhaustive check is WF03 (opt-in, workflow_net
 * layer); this rule is the cheap always-on guard and must not cry wolf.
 *
 * @param {object} proc - one process (pool) of a Logic-Core document
 * @param {string} splitType - 'exclusiveGateway' or 'inclusiveGateway'
 * @param {string} label - how the split is named in the message ('XOR'/'Inclusive')
 * @param {{outgoing: object, incoming: object}} [adj] - adjacency maps, built once by the caller
 * @returns {string[]} one message per (split, join) pair that can starve
 */
function starvedParallelJoins(proc, splitType, label, adj) {
  const nodes = proc.nodes || [];
  const { outgoing, incoming } = adj || processAdjacency(proc);
  const msgs = [];

  for (const split of nodes) {
    if (split.type !== splitType) continue;
    // A gateway diverges when it has more than one outgoing flow. `has_join` is
    // only a direction *hint* (input-schema.json) and says nothing about the
    // outgoing side — a Mixed gateway (BPMN 2.0.2, Gateway::gatewayDirection)
    // merges and splits at once and is still a split.
    const branchEdges = outgoing[split.id] || [];
    if (branchEdges.length < 2) continue;

    // One branch per outgoing flow: a gateway activates its flows as alternatives.
    const branches = branchEdges.map(be => ({
      parts: [{ edge: be, reach: reachFromBranch(be.target, split.id, outgoing) }],
    }));

    for (const join of nodes) {
      if (join.type !== 'parallelGateway') continue;
      const joinIn = incoming[join.id] || [];
      const witness = findStarvationWitness(joinIn, branches);
      if (!witness) continue;

      // The branch is named by its own outgoing flow AND its target: naming only
      // the target reads as nonsense when that target IS the join (the skip-path
      // shape `gx --no--> gj`), and naming only the flow is unhelpful for the
      // ordinary case where the reader is looking for a node.
      const branchEdge = branchEdges[witness.branch];
      msgs.push(
        `Deadlock: ${label}-split "${split.id}" feeds AND-join "${join.id}" on mutually exclusive paths — ` +
        `its branch "${flowRef(branchEdge)}" → "${branchEdge.target}" supplies incoming flow ` +
        `"${flowRef(joinIn[witness.fed])}" but never "${flowRef(joinIn[witness.starved])}", ` +
        `so the join never receives all its tokens.`
      );
    }
  }
  return msgs;
}

/**
 * The witness search shared by S05 and S06 (see starvedParallelJoins above).
 *
 * A branch is `{ parts: [{ edge, reach }] }`: the outgoing flows that start together and the nodes
 * reachable from each. A branch supplies an incoming flow `e` of the join when it reaches the
 * flow's source, or when `e` itself is one of its outgoing flows (matched by object identity, not
 * by endpoints — see the comment in the loop). For a gateway every branch has exactly one part.
 *
 * @returns {{branch: number, fed: number, starved: number}|null} indices into `branches` / `joinIn`
 */
function findStarvationWitness(joinIn, branches) {
  if (joinIn.length < 2) return null;
  const suppliers = joinIn.map(e => {
    const set = new Set();
    for (let i = 0; i < branches.length; i++) {
      // Two ways a branch supplies an incoming flow. Reaching its source is
      // the ordinary one. The second is easy to lose: when the split's own
      // branch edge IS the incoming flow (`gx --no--> gj`, the everyday skip
      // path), its source is the split, and `reachFromBranch` deliberately
      // never puts the split in any reach set — so without this the flow
      // would look unsupplied, be discarded as "fed from outside" and take a
      // real deadlock with it.
      //
      // Matched by object identity, not by endpoints: a split may carry two
      // separate flows to the same join (`gx --yes--> gj`, `gx --no--> gj`),
      // and those are two different branches. Comparing `e.source`/`e.target`
      // would credit both branches with both flows, make the supplying sets
      // agree, and lose that deadlock too.
      if (branches[i].parts.some(p => p.edge === e || p.reach.has(e.source))) set.add(i);
    }
    return set;
  });
  const influenced = joinIn.map((_, i) => i).filter(i => suppliers[i].size > 0);
  if (influenced.length < 2) return null;

  // A witness: one branch, one flow it supplies, one flow it never supplies.
  for (let a = 0; a < influenced.length; a++) {
    for (let b = a + 1; b < influenced.length; b++) {
      const [ia, ib] = [influenced[a], influenced[b]];
      const onlyA = [...suppliers[ia]].find(x => !suppliers[ib].has(x));
      if (onlyA !== undefined) return { branch: onlyA, fed: ia, starved: ib };
      const onlyB = [...suppliers[ib]].find(x => !suppliers[ia].has(x));
      if (onlyB !== undefined) return { branch: onlyB, fed: ib, starved: ia };
    }
  }
  return null;
}

/**
 * S05 — boundary events as splits of their host.
 *
 * An interrupting boundary event is an exclusive choice: the token that would have enabled the
 * host enables the event instead (the workflow net models it that way), so the normal exit of the
 * host and the path of each interrupting event are mutually exclusive. Per host: one branch for the
 * host (all its outgoing flows) and one per interrupting event (all its outgoing flows). Several
 * flows of one activity or event start together (an implicit AND fork), so they are one branch.
 *
 * A non-interrupting event runs beside the host, but only if it fires: the join cannot count on
 * its path. It is modelled as two branches, "not fired" (the host parts, which is the host branch
 * itself) and "fired" (host parts plus event parts), so the same witness search reports a join that
 * needs the event path. An event path that ends in an end event supplies no flow and gives no
 * finding. Compensation boundary events are neither and are skipped.
 *
 * The host is never expanded in a reach set, as for a gateway split. Known limits, both left to
 * WF03: a path that escapes an enclosing AND block, and nested scopes (an expanded subProcess is
 * not looked into, as for XOR).
 *
 * @param {object} proc - one process (pool) of a Logic-Core document
 * @param {{outgoing: object, incoming: object}} [adj] - adjacency maps, built once by the caller
 * @returns {string[]} one message per (host, join) pair that can starve
 */
function starvedJoinsAfterBoundary(proc, adj) {
  const nodes = proc.nodes || [];
  const { outgoing, incoming } = adj || processAdjacency(proc);
  const msgs = [];
  const partsOf = (id, hostId) =>
    (outgoing[id] || []).map(edge => ({ edge, reach: reachFromBranch(edge.target, hostId, outgoing) }));

  const eventsOf = new Map();
  for (const n of nodes) {
    if (n.type !== 'boundaryEvent' || n.marker === 'compensation' || !n.attachedTo) continue;
    if (!eventsOf.has(n.attachedTo)) eventsOf.set(n.attachedTo, []);
    eventsOf.get(n.attachedTo).push(n);
  }
  const joins = nodes.filter(n => n.type === 'parallelGateway');

  for (const host of nodes) {
    const events = eventsOf.get(host.id);
    if (!events) continue;
    const hostParts = partsOf(host.id, host.id);
    const branches = [{ owner: null, parts: hostParts, ownParts: hostParts }];
    for (const ev of events) {
      const ownParts = partsOf(ev.id, host.id);
      branches.push(ev.cancelActivity === false
        ? { owner: ev, nonInterrupting: true, parts: [...hostParts, ...ownParts], ownParts }
        : { owner: ev, parts: ownParts, ownParts });
    }
    const supplies = (b, flow) => b.parts.some(p => p.edge === flow || p.reach.has(flow.source));

    for (const join of joins) {
      const joinIn = incoming[join.id] || [];
      const witness = findStarvationWitness(joinIn, branches);
      if (!witness) continue;

      const w = branches[witness.branch];
      const fedFlow = joinIn[witness.fed];
      const starvedFlow = joinIn[witness.starved];
      // Name the event that takes part: the witness branch itself, or — when the witness is the
      // host — the first event branch that supplies the flow the host never supplies.
      const owner = w.owner || branches.find(b => b.owner && supplies(b, starvedFlow)).owner;
      let supplier;
      const own = w.ownParts.find(p => p.edge === fedFlow || p.reach.has(fedFlow.source));
      if (w.owner && own) {
        supplier = `its path "${flowRef(own.edge)}" → "${own.edge.target}"`;
      } else {
        supplier = `the normal exit of "${host.id}"`;
      }
      const kind = owner.cancelActivity === false ? 'non-interrupting' : 'interrupting';
      const tail = owner.cancelActivity === false
        ? 'so the join never receives all its tokens whenever that event does not fire.'
        : 'so the join never receives all its tokens.';
      msgs.push(
        `Deadlock: ${kind} boundary event "${owner.id}" on "${host.id}" feeds AND-join "${join.id}" on mutually exclusive paths — ` +
        `${supplier} supplies incoming flow "${flowRef(fedFlow)}" but never "${flowRef(starvedFlow)}", ` + tail
      );
    }
  }
  return msgs;
}

// ═══════════════════════════════════════════════════════════════════════
// Schicht 1 — Strukturelle Soundness (ERROR)
// ═══════════════════════════════════════════════════════════════════════

const SOUNDNESS_CHECKS = [
  {
    id: 'S01',
    description: 'Jeder Prozess hat mindestens ein Start-Event',
    ref: { omg: '§10.4.2', pmg: 'G3' },
    scope: 'process',
    check: (proc) => {
      const starts = (proc.nodes || []).filter(n => n.type === 'startEvent');
      return starts.length >= 1
        ? { pass: true }
        : { pass: false, message: `Missing startEvent.` };
    }
  },
  {
    id: 'S02',
    description: 'Jeder Prozess hat mindestens ein End-Event',
    ref: { omg: '§10.4.2', pmg: 'G3' },
    scope: 'process',
    check: (proc) => {
      const ends = (proc.nodes || []).filter(n => n.type === 'endEvent');
      return ends.length >= 1
        ? { pass: true }
        : { pass: false, message: `Missing endEvent.` };
    }
  },
  {
    id: 'S03',
    description: 'Edge referential integrity — alle Quellen und Ziele existieren',
    ref: { omg: '§7.6.1' },
    scope: 'process',
    check: (proc) => {
      const nodeIds = new Set((proc.nodes || []).map(n => n.id));
      const msgs = [];
      for (const e of (proc.edges || [])) {
        if (!nodeIds.has(e.source)) msgs.push(`Edge "${edgeRef(e)}" unknown source: "${e.source}"`);
        if (!nodeIds.has(e.target)) msgs.push(`Edge "${edgeRef(e)}" unknown target: "${e.target}"`);
      }
      return msgs.length === 0
        ? { pass: true }
        : { pass: false, messages: msgs };
    }
  },
  {
    id: 'S04',
    description: 'Every node is reached by an incoming sequence flow — no isolated and no '
      + 'unreachable nodes; a link catch event is reached by a link throw event with its link name '
      + 'on the same level, and on every level at most one link catch event has a given link name '
      + '(Severity WARNING)',
    // The old citation was `{ pmg: 'G2' }`, and it did not survive scrutiny. 7PMG G2 is
    // "minimize the routing paths per element" — a complexity guideline about how many arcs are
    // incident on an element, which says nothing about an element having none, and therefore did
    // not support even the narrow reading of this rule. What does support it is the
    // connectedness requirement a workflow net is defined by: every node lies on a directed path
    // from the source to the sink, so a node nothing routes into lies on no such path and is
    // dead by construction. That is the same property WF01 checks exhaustively in the opt-in
    // workflow_net layer; S04 is its always-on, purely local approximation (no incoming flow at
    // all, rather than no path from the start event).
    //
    // No OMG clause is cited, and that absence is deliberate rather than an omission. Checked
    // against references/omg-spec/normative/BPMN-2.0.2-spec.pdf: §7.3.1 is "Basic BPMN Modeling
    // Elements", a shape catalogue that says nothing about connectivity. The Sequence Flow
    // Connection Rules are §7.6.1 / Table 7.3, and that clause governs which PAIRS may be
    // connected while stating in its own words that "the quantity of connections into and out of
    // an object is subject to various configuration dependencies [and] are not specified here" —
    // the spec expressly declines to require an incoming flow. So there is no clause to cite, and
    // citing one anyway would be the third S04 misattribution of this phase rather than the fix
    // for the second.
    ref: {
      wfnet: 'van der Aalst (1997), "Verification of Workflow Nets" — a WF-net requires every '
        + 'node to lie on a directed path from source to sink, so a node no sequence flow '
        + 'reaches lies on none. Exhaustively checked by WF01 (opt-in). S04 is the always-on '
        + 'local case. Deliberately no OMG clause: §7.6.1/Table 7.3 constrains which pairs may '
        + 'be connected and expressly leaves the quantity of connections unspecified.',
    },
    scope: 'process',
    check: (proc) => {
      const edges = proc.edges || [];
      // TARGETS only, not sources ∪ targets. The old set was the union, so a single OUTGOING
      // flow made a node count as "connected" — and S07 checks the opposite half — which left a
      // node with an outgoing flow and no incoming one named by no always-on rule at all. A
      // stranded `parallelGateway` is the everyday shape of it: unreachable itself, and every
      // node behind it dead. Strictly a superset of the old predicate, so nothing that was
      // flagged stops being flagged.
      const reached = new Set(edges.map(e => e.target));
      const hasOutgoing = new Set(edges.map(e => e.source));
      // A link catch event is reached by the link throw events with its link name on the same
      // level (`linkPairs`, types.js): the pair is an off-page connector, no sequence flow runs
      // between them. One without a partner is reported, and the message names what is missing.
      const links = linkPairs(proc.nodes);
      for (const [catchId, throwIds] of links.sourcesOf) if (throwIds.length) reached.add(catchId);
      const msgs = [];
      for (const n of (proc.nodes || [])) {
        // `isSequenceFlowExempt` (types.js) instead of the hand-rolled startEvent/boundary/
        // artifact triple this rule used to carry: a compensation activity and an event
        // subprocess are reached by a compensation association resp. their own start event, so
        // "no incoming sequence flow" is their normal, correct shape — and both are shapes
        // `references/prompt-template.md` actively recommends to the model.
        if (reached.has(n.id) || isSequenceFlowExempt(n)) continue;
        // Two messages, because the two cases are different mistakes. "Isolated" is simply
        // false about a node that has an outgoing flow — there the author wired the node up and
        // forgot only the way in, which is a different thing to go and look at.
        if (isLinkCatchEvent(n)) {
          const name = links.nameOf.get(n.id);
          msgs.push(`Link catch event "${n.id}" (${n.name || ''}) has no incoming flow and `
            + (name ? `no link throw event with link name "${name}" on its level` : 'no link name, so no link throw event leads to it')
            + ' — nothing reaches it, so it and everything downstream of it is dead.');
          continue;
        }
        msgs.push(hasOutgoing.has(n.id)
          ? `Node "${n.id}" (${n.name || ''}) has no incoming flow — nothing reaches it, so it and everything downstream of it is dead.`
          : `Node "${n.id}" (${n.name || ''}) appears isolated.`);
      }
      // A link name with two catch events: the throw events of that name have no single target.
      msgs.push(...duplicateLinkCatches(proc));
      return msgs.length === 0
        ? { pass: true }
        : { pass: false, messages: msgs };
    }
  },
  {
    id: 'S05',
    description: 'Deadlock: XOR-Split oder Randereignis darf keinen AND-Join auf exklusiven Pfaden speisen',
    ref: {
      omg: '§10.5 Gateways',
      // Cited by class rather than by page: an ExclusiveGateway activates exactly
      // one of its outgoing flows, a ParallelGateway join consumes one token from
      // every incoming flow. Combining the two on paths that are still mutually
      // exclusive at the join is the deadlock 7PMG G4 warns about.
      cmof: 'ExclusiveGateway superClass="Gateway", ParallelGateway superClass="Gateway", '
        + 'Gateway isAbstract superClass="FlowNode" with gatewayDirection : GatewayDirection '
        + '{Unspecified, Converging, Diverging, Mixed} — "Mixed" is why this rule tests the '
        + 'outgoing degree instead of trusting the has_join hint.',
      pmg: 'G4',
    },
    scope: 'process',
    // See starvedParallelJoins() above for why this is asked per incoming flow
    // and not per join node.
    check: (proc) => {
      const adj = processAdjacency(proc);
      const msgs = [
        ...starvedParallelJoins(proc, 'exclusiveGateway', 'XOR', adj),
        ...starvedJoinsAfterBoundary(proc, adj),
      ];
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'S06',
    description: 'Deadlock: Inclusive-Split darf keinen AND-Join auf exklusiven Pfaden speisen',
    // Same shape as S05: an InclusiveGateway may activate a single outgoing
    // flow, so any branch that can fire alone can starve the join exactly as an
    // exclusive branch does. What S06 does NOT cover is the opposite inclusive
    // hazard — several branches firing and re-converging at an XOR merge, which
    // puts several tokens into the parallel block. That is a boundedness /
    // proper-completion defect (WF02/WF03), not a deadlock.
    ref: {
      omg: '§10.5 Gateways',
      cmof: 'InclusiveGateway superClass="Gateway" with default : SequenceFlow — an inclusive '
        + 'split may activate a single outgoing flow, so one branch alone can starve a '
        + 'ParallelGateway superClass="Gateway" join downstream.',
    },
    scope: 'process',
    check: (proc) => {
      const msgs = starvedParallelJoins(proc, 'inclusiveGateway', 'Inclusive');
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'S07',
    description: 'Pfade terminieren — Nodes ohne ausgehende Kante (außer EndEvents; ein '
      + 'Link-Throw-Event wird vom Link-Catch-Event gleichen Namens auf derselben Ebene fortgesetzt)',
    ref: { omg: '§13.2', pmg: 'G3' },
    scope: 'process',
    check: (proc) => {
      const nodes = proc.nodes || [], edges = proc.edges || [];
      const outgoing = buildAdjacency(edges, 'source', 'target');
      // A link throw event is continued by the link catch event with its link name on the same
      // level (`linkPairs`, types.js) — no outgoing sequence flow is its correct shape.
      const links = linkPairs(nodes);
      const msgs = [];
      for (const n of nodes) {
        if (n.type === 'endEvent') continue;
        if ((outgoing[n.id] || []).length > 0) continue;
        if (isLinkThrowEvent(n)) {
          if (links.targetsOf.get(n.id).length) continue;
          const name = links.nameOf.get(n.id);
          msgs.push(`Link throw event "${n.id}" has no outgoing flow and `
            + (name ? `no link catch event with link name "${name}" on its level` : 'no link name, so no link catch event continues it')
            + ' — path may not terminate.');
          continue;
        }
        // `isSequenceFlowExempt` (types.js) replaces the literal list this rule carried
        // (boundary event, dataObjectReference, dataStoreReference, textAnnotation, startEvent).
        // The list forgot `group` — an artifact like the other three — and knew nothing of a
        // compensation activity or an event subprocess, both of which are entered and left
        // without any sequence flow and both of which `references/prompt-template.md` recommends
        // to the model, so the pipeline warned about shapes it had asked for.
        //
        // The predicate is phrased around the INCOMING direction (S04's question), and it is the
        // right set here too: every member is a node no sequence flow leads out of either. The
        // one that needs saying is `startEvent`, which of course should have an outgoing flow —
        // but S07 has always exempted it (a start event with no outgoing flow is S01/WF01's
        // finding about the process, not a per-node dead end), so nothing changes there.
        if (isSequenceFlowExempt(n)) continue;
        msgs.push(`Node "${n.id}" has no outgoing flow — path may not terminate.`);
      }
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'S08',
    description: 'Boundary-Event-Pfade müssen ein EndEvent erreichen',
    ref: { silver: 'M14' },
    scope: 'process',
    check: (proc) => {
      const nodes = proc.nodes || [], edges = proc.edges || [];
      const outgoing = buildAdjacency(edges, 'source', 'target');
      // A path continues across a link pair: throw event → its catch events (`linkPairs`).
      for (const [throwId, catchIds] of linkPairs(nodes).targetsOf) {
        for (const c of catchIds) (outgoing[throwId] ||= []).push({ source: throwId, target: c });
      }
      const msgs = [];
      for (const n of nodes) {
        if (!isBoundaryEvent(n)) continue;
        const out = outgoing[n.id] || [];
        if (out.length === 0) continue;
        const vis = new Set(); const q = out.map(e => e.target);
        let reachesEnd = false;
        while (q.length && !reachesEnd) {
          const c = q.shift();
          if (vis.has(c)) continue; vis.add(c);
          const cNode = nodes.find(nn => nn.id === c);
          if (cNode && cNode.type === 'endEvent') { reachesEnd = true; break; }
          for (const e of (outgoing[c] || [])) q.push(e.target);
        }
        if (!reachesEnd) msgs.push(`Boundary event "${n.id}" path does not reach an endEvent.`);
      }
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'S09',
    description: 'Message Flows nur zwischen Pools (nie innerhalb)',
    ref: { omg: '§7.6.2' },
    scope: 'global',
    check: (proc, lc) => {
      if (!lc.messageFlows || !lc.pools) return { pass: true };
      const nodePoolMap = {};
      for (const p of lc.pools) {
        for (const n of (p.nodes || [])) nodePoolMap[n.id] = p.id;
      }
      const msgs = [];
      for (const mf of lc.messageFlows) {
        const srcPool = nodePoolMap[mf.source] || mf.source;
        const tgtPool = nodePoolMap[mf.target] || mf.target;
        if (srcPool === tgtPool)
          msgs.push(`MessageFlow "${mf.id || ''}" is within pool "${srcPool}" — message flows must cross pool boundaries.`);
      }
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'S10',
    description: 'Message Flow referential integrity — the endpoint exists, and (where it is a '
      + 'node) it is an InteractionNode',
    ref: {
      omg: '§7.6.2',
      cmof: 'MessageFlow.sourceRef/targetRef type=InteractionNode. Per BPMN20.cmof the property '
        + 'is granted per class and never inherited: Task superClass="Activity InteractionNode", '
        + 'Event superClass="FlowNode InteractionNode", Participant superClass="InteractionNode '
        + 'BaseElement", ConversationNode likewise — and nothing else. TextAnnotation and Group '
        + 'are superClass="Artifact" (Artifact superClass="BaseElement"), i.e. not even '
        + 'FlowNodes, and DataObjectReference/DataStoreReference are FlowElements, not '
        + 'InteractionNodes. Same argument S14 makes for the Activity container classes; the '
        + 'class and superclass names are the reference, not line numbers into the untracked '
        + 'references/omg-spec/.',
    },
    scope: 'global',
    check: (proc, lc) => {
      if (!lc.messageFlows) return { pass: true };
      // `nodesById` walks every nesting level on purpose. A message flow may legally name a node
      // one or more levels down — a send/receive task or a message event inside a subprocess —
      // and that is precisely the endpoint S14 recommends when an author has aimed a flow at the
      // container instead. Collecting one level per pool reported such an endpoint as a dangling
      // reference, so the advice S14 gives would have walked the reader straight into a
      // different false ERROR. Pool ids are admitted below, deliberately and separately.
      const allNodeIds = nodesById(lc);
      const allPoolIds = new Set([
        ...(lc.pools || []).map(p => p.id),
        ...(lc.collapsedPools || []).map(cp => cp.id),
      ]);
      const msgs = [];
      for (const mf of lc.messageFlows) {
        for (const [role, id] of [['source', mf.source], ['target', mf.target]]) {
          const node = allNodeIds.get(id);
          if (!node) {
            // A pool id is legal here and is not a node at all — a Participant IS an
            // InteractionNode, but it lives in `lc.pools`/`lc.collapsedPools`, not in the
            // NodeType enum, which is exactly why `isInteractionNode` takes a type and leaves
            // this half to the caller (see its doc comment in types.js). This is the caller
            // doing it: resolve against nodes first, fall back to pools, and only classify
            // where the endpoint really did resolve to a node.
            if (!allPoolIds.has(id)) msgs.push(`MessageFlow "${mf.id || ''}" unknown ${role}: "${id}"`);
            continue;
          }
          if (isInteractionNode(node.type)) continue;
          // Two classes are deliberately NOT reported here, because another rule already owns
          // them and reporting twice would say the same thing at two severities: a Gateway is
          // S12's (ERROR), and a container — every non-Task Activity subclass — is S14's
          // (WARNING, so that models generating today keep generating; escalating containers to
          // ERROR here would silently overrule that decision). What is left over is the
          // artifact family, which no rule named at all: a `textAnnotation` endpoint passed
          // S09, S10, S12 and S14 alike. Written as "not an InteractionNode, minus what others
          // own" rather than as `isArtifact`, so a future NodeType that is neither fails safe.
          if (isGateway(node.type) || isContainerNode(node)) continue;
          // This string once had to avoid '; ' as a hard constraint, because `classifyResult`
          // split a rule's `message` on that separator: the semicolon that used to sit in this
          // very sentence became a second, id-less finding ("an Artifact is not even a FlowNode.
          // Point the flow at …"), doubling the error count for one bad endpoint. That is no
          // longer a constraint on the prose — this rule returns `messages: string[]` and
          // `classifyResult` no longer splits anything — but the wording is left as it is,
          // because one self-contained sentence per finding is the right shape regardless.
          msgs.push(`MessageFlow "${mf.id || ''}" ${role} "${id}" is a ${node.type} — not an `
            + 'InteractionNode. MessageFlow.sourceRef/targetRef are typed InteractionNode, which '
            + 'BPMN20.cmof grants per class to Task, Event, Participant and ConversationNode '
            + 'only. An Artifact is not even a FlowNode. Point the flow at a task, at a message '
            + 'event, or at a participant.');
        }
      }
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'S11',
    description: 'Expanded SubProcess muss Start- und End-Event haben',
    ref: { omg: '§10.2' },
    scope: 'process',
    check: (proc) => {
      const msgs = [];
      for (const node of (proc.nodes || [])) {
        if (node.isExpanded && node.nodes) {
          const subPrefix = `[SubProcess "${node.name || node.id}"] `;
          const subNodes = node.nodes || [];
          const subEdges = node.edges || [];
          if (!subNodes.some(n => n.type === 'startEvent'))
            msgs.push(`${subPrefix}Missing startEvent.`);
          if (!subNodes.some(n => n.type === 'endEvent'))
            msgs.push(`${subPrefix}Missing endEvent.`);
          const subIds = new Set(subNodes.map(n => n.id));
          for (const e of subEdges) {
            if (!subIds.has(e.source)) msgs.push(`${subPrefix}Edge "${edgeRef(e)}" unknown source: "${e.source}"`);
            if (!subIds.has(e.target)) msgs.push(`${subPrefix}Edge "${edgeRef(e)}" unknown target: "${e.target}"`);
          }
        }
      }
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'S12',
    description: 'Message Flow source/target darf kein Gateway sein (OMG §7.6.2 Table 7.4)',
    ref: { omg: '§7.6.2 Table 7.4', cmof: 'MessageFlow.sourceRef/targetRef type=InteractionNode; Gateway extends FlowNode (not InteractionNode)' },
    scope: 'global',
    check: (proc, lc) => {
      if (!lc.messageFlows) return { pass: true };
      // Every node at every nesting level — `nodesById`'s descent is not gated on `isExpanded`,
      // a BPMNShape attribute with no semantic counterpart, so a gateway one level down inside a
      // collapsed container can no longer be a message-flow endpoint and go unreported.
      const byId = nodesById(lc);
      // `isGateway` (types.js) rather than the local `type.toLowerCase().includes('gateway')`
      // this rule used to carry. Folded in because it is the same substring-vs-explicit-set
      // question Stage 1 settled inside types.js: the local form classifies by spelling, so any
      // future NodeType whose name happens to contain "gateway" without being one — or a
      // Gateway subclass named without it — silently gets the wrong verdict, with nothing to
      // catch it. `GATEWAY_TYPES` is fenced against `references/input-schema.json`'s NodeType
      // enum in types.test.js; a private predicate here is not, and the call site reads no worse.
      const msgs = [];
      for (const mf of lc.messageFlows) {
        const srcType = byId.get(mf.source)?.type;
        const tgtType = byId.get(mf.target)?.type;
        // mf.source may be a Pool id (Participant); only flag if it's a known Gateway node
        if (srcType && isGateway(srcType))
          msgs.push(`MessageFlow "${mf.id || ''}" source "${mf.source}" is a ${srcType} — Gateways cannot be MessageFlow sources (use a Task or Event instead).`);
        if (tgtType && isGateway(tgtType))
          msgs.push(`MessageFlow "${mf.id || ''}" target "${mf.target}" is a ${tgtType} — Gateways cannot be MessageFlow targets (use a Task or Event instead).`);
      }
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'S13',
    description: 'Boundary Event muss an einer existierenden Aktivität hängen (OMG §10.4.3)',
    ref: { omg: '§10.4.3 Table 10.86', cmof: 'BoundaryEvent.attachedToRef : Activity [1..1]' },
    scope: 'process',
    check: (proc) => {
      // attachedToRef is mandatory in the OMG schema. Without this check a
      // dangling reference produced a boundaryEvent with no attachedToRef, no DI
      // shape, and an outgoing flow with no waypoints — invalid BPMN that
      // validated green.
      // Every activity, and which container it sits in. The container matters:
      // BPMN requires a boundary event and its host to share one, so knowing
      // that the id exists somewhere is not enough. Collecting recursively while
      // only CHECKING the top level — the earlier shape of this rule — was
      // exactly backwards: it let a dangling boundary event one level down pass,
      // and accepted a top-level one reaching into a subprocess.
      const containerOf = new Map();
      const nodeOf = new Map();
      const collect = (container, containerId) => {
        for (const n of (container.nodes || [])) {
          containerOf.set(n.id, containerId);
          nodeOf.set(n.id, n);
          if (n.nodes) collect(n, n.id);
        }
      };
      collect(proc, proc.id ?? '(process)');

      const msgs = [];
      const check = (container, containerId) => {
        for (const n of (container.nodes || [])) {
          if (n.nodes) check(n, n.id);
          if (n.type !== 'boundaryEvent') continue;
          if (!n.attachedTo) {
            msgs.push(`Boundary Event "${n.id}" hat kein attachedTo — jedes Boundary Event muss an einer Aktivität hängen.`);
          } else if (!containerOf.has(n.attachedTo)) {
            msgs.push(`Boundary Event "${n.id}" verweist mit attachedTo auf "${n.attachedTo}" — dieser Knoten existiert nicht.`);
          } else if (containerOf.get(n.attachedTo) !== containerId) {
            msgs.push(`Boundary Event "${n.id}" liegt in "${containerId}", seine Aktivität "${n.attachedTo}" aber in "${containerOf.get(n.attachedTo)}" — beide müssen im selben Container liegen.`);
          } else if (!isActivity(nodeOf.get(n.attachedTo).type)) {
            // The class check the rule's own `ref` (BoundaryEvent.attachedToRef : Activity
            // [1..1]) and its own messages ("Aktivität") always claimed, and never made: until
            // now a gateway, an event, another boundary event or a textAnnotation could be the
            // host and S13 passed. `isActivity` and not a task list — a boundary event legally
            // attaches to a subprocess, a transaction or a callActivity, all Activity subclasses.
            // The translation layer already refused these shapes (`wireBoundaryEvents` in
            // workflow-net.js gives such an event no transition, discloses it on `pn.skipped` as
            // `boundaryEventWithoutHost`, and declares the orphaned place on
            // `pn.unproducedPlaces`); the rule layer was the one calling the model clean.
            msgs.push(`Boundary Event "${n.id}" hängt an "${n.attachedTo}" (${nodeOf.get(n.attachedTo).type}) — attachedToRef ist im OMG-Schema auf Aktivität typisiert (Aufgabe, Sub-Prozess, Transaktion, Call-Activity), ein anderer Knotentyp kann kein Host sein.`);
          }
        }
      };
      check(proc, proc.id ?? '(process)');

      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'S14',
    description: 'Message Flow source/target darf kein Container sein — weder der Klasse nach '
      + '(SubProcess/Transaction/AdHocSubProcess/CallActivity) noch der Struktur nach (ein Knoten '
      + 'mit eigenem `nodes`-Array) (OMG §7.6.2 Table 7.4)',
    ref: {
      omg: '§7.6.2 Table 7.4',
      cmof: 'MessageFlow.sourceRef/targetRef type=InteractionNode (BPMN20.cmof:851-852). '
        + 'Task superClass="Activity InteractionNode" (:1191) and Event superClass="FlowNode '
        + 'InteractionNode" (:287) get it by an explicit second superclass; Participant is '
        + 'superClass="InteractionNode BaseElement" (:863). Activity is superClass="FlowNode" '
        + 'only (:1095), and SubProcess (:1147, superClass="Activity FlowElementsContainer"), '
        + 'CallActivity (:1188, superClass="Activity"), AdHocSubProcess (:1222, '
        + 'superClass="SubProcess") and Transaction (:1233, superClass="SubProcess") inherit '
        + 'from it — none of them is an InteractionNode. The line numbers are a convenience '
        + 'for a local copy of BPMN20.cmof (references/omg-spec/ is not tracked); the class '
        + 'and superclass names are the reference, and hold in any copy of the file. The rule '
        + 'also covers the structural case — a node of any type carrying its own `nodes` array, '
        + 'which `references/input-schema.json` permits and which `bpmnToPN` translates into an '
        + 'entry/exit pair, i.e. a container whatever it calls itself.',
    },
    scope: 'global',
    // Why WARNING and not ERROR: the soundness layer already carries WARNING-severity rules
    // (S04, S07, S08), so this is consistent with the layer rather than an exception to it; it
    // keeps every model that validates today generating; and `rules/strict-profile.json` is the
    // existing, documented way to escalate it for anyone who wants the build to stop.
    check: (proc, lc) => {
      if (!lc.messageFlows) return { pass: true };
      // `isContainerNode` (types.js) — by CLASS **or** by carrying a scope, and both legs matter:
      //   - the CLASS leg is why this is not `n.nodes?.length`. A collapsed subProcess carrying
      //     no `nodes` array, and a callActivity (which by its nature never carries children),
      //     are the same schema violation as an expanded subprocess. The CMOF argument is about
      //     the class, not about how much of it the author wrote down, and `isExpanded` says
      //     nothing here either (BPMNDI.xsd:55 / BPMNDI.cmof:34, a BPMNShape attribute).
      //   - the STRUCTURAL leg is why this is not `CONTAINER_TYPES.has(type)`, which is what this
      //     rule used to ask. `references/input-schema.json` declares `nodes` on every `Node`, so
      //     a `userTask` carrying a `nodes` array is schema-valid — and `bpmnToPN`'s own
      //     `isContainer` is purely structural, so such a node gets an entry/exit PAIR and a
      //     message flow naming it would double-send. `composeCollaboration`
      //     (`scripts/scenarios/collaboration.js`) already refused it (`reason: 'container'`) and
      //     silently dropped the synchronisation while this rule emitted nothing: the same
      //     two-layer disagreement the shared `CONTAINER_TYPES` closed in the other direction,
      //     arrived at through the leg that was not shared. Both layers now ask one predicate.
      const byId = nodesById(lc);

      const msgs = [];
      const complain = (mf, endpoint, node) => {
        // Never the literal word "subProcess": with the structural leg the offender may be any
        // node type at all, and telling a `userTask`'s author that "Activity extends FlowNode
        // only" would be an argument about a class their node is not in.
        const why = CONTAINER_TYPES.has(node.type)
          ? `is a ${node.type} — not an InteractionNode (BPMN20.cmof: Activity extends FlowNode `
            + 'only, unlike Task and Event)'
          : `is a ${node.type} that carries its own \`nodes\` — a container in everything but its `
            + 'declared type. Only Activity subclasses may contain a scope, and none of those is '
            + 'an InteractionNode (BPMN20.cmof: Activity extends FlowNode only, unlike Task and '
            + 'Event)';
        msgs.push(`MessageFlow "${mf.id || ''}" ${endpoint} "${node.id}" ${why}. `
          + 'Point the flow at a black-box participant, at a send/receive task inside the '
          + 'container, or at a message start/end event inside it. Collapsing the container does '
          + 'not help — isExpanded is a BPMNShape attribute.');
      };
      for (const mf of lc.messageFlows) {
        const src = byId.get(mf.source);
        const tgt = byId.get(mf.target);
        if (src && isContainerNode(src)) complain(mf, 'source', src);
        if (tgt && isContainerNode(tgt)) complain(mf, 'target', tgt);
      }
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'S15',
    description: 'A per-node or per-edge field must sit where OMG defines it — isForCompensation '
      + 'is an Activity attribute, implementation belongs to the five invoking Task types, '
      + 'triggeredByEvent to SubProcess and its Transaction specialization, calledElement to '
      + 'CallActivity, scriptFormat and the script body to ScriptTask, isCollection to '
      + 'DataObjectReference, cancelActivity to BoundaryEvent, eventGatewayType to '
      + 'EventBasedGateway, instantiate to EventBasedGateway and ReceiveTask, loop and '
      + 'multi-instance characteristics to an Activity, a role (performer) to an Activity, a '
      + 'system (generator extension) to a Task, and decisionRef to a businessRuleTask; '
      + 'isInterrupting means something only on the start event of an event subprocess, a '
      + 'sequence-flow condition only on a non-default flow leaving an Activity or an exclusive, '
      + 'inclusive or complex Gateway, and marker "none" (a plain event) only on an end or '
      + 'intermediate throw event and a start event outside an event subprocess',
    ref: {
      omg: '§10.2 (Activity), §10.2.2/§10.2.3 (Task attributes), §10.2.5 (SubProcess), §10.2.6 (CallActivity), '
        + '§10.3.1 (Sequence Flow conditionExpression), §10.3.5 (StartEvent isInterrupting in an Event '
        + 'Sub-Process), §10.5 (a default flow\'s condition is ignored)',
      cmof: 'Activity.isForCompensation (BPMN20.cmof:1095), SubProcess.triggeredByEvent (:1147, '
        + 'inherited by Transaction :1233), '
        + 'CallActivity.calledElement (:1188), ScriptTask.scriptFormat (:1251), '
        + 'DataObjectReference.isCollection (:641), ScriptTask.script (:1251), '
        + 'BoundaryEvent.cancelActivity (:301), EventBasedGateway.eventGatewayType (:1015), '
        + '`instantiate` granted per class to EventBasedGateway (:1015) and ReceiveTask (:1214), '
        + 'Activity.loopCharacteristics (:1095), Activity.resources (the ResourceRole a `role` '
        + 'becomes), and `implementation` granted per class to '
        + 'UserTask (:1263), ServiceTask (:1240), SendTask (:1229), ReceiveTask (:1214) and '
        + 'BusinessRuleTask (:1177) — never inherited from Activity, which is why a plain Task, '
        + 'a scriptTask, a manualTask and every container may not carry it. The scopes live once '
        + 'in `OMG_NODE_FIELD_SCOPE` (types.js) and are shared with the serialiser.',
    },
    scope: 'process',
    // Why this rule exists at all, given that the serialiser now drops these fields: because the
    // serialiser now drops these fields. Before the guards, an out-of-scope field reached the XML
    // and bpmn-moddle's round trip reported it as `unknown attribute <…>` in `xmlWarnings` — ugly,
    // indirect, but present. Guarding made the output valid and the signal vanish with it: a
    // `{ type: 'startEvent', isCompensation: true }` wired normally into a flow produced NOTHING —
    // no rule finding, no serialisation warning, exit 0 — and the author never learned that what
    // they wrote was ignored. Dropping silently is precisely the failure mode CLAUDE.md's "Adding
    // a per-node field" section warns about. The serialiser is still right not to diagnose; that
    // makes the reporting this layer's job, and this rule is it.
    //
    // Not one rule per field, and not phrased as "an Activity attribute on a non-Activity" either:
    // `implementation`'s scope is NARROWER than Activity (five Task types, not every Activity), so
    // a single `isActivity` test would wrongly clear it on a subProcess. The per-field scopes are
    // the shared table's job; this rule only walks nodes past it.
    //
    // Why WARNING and not ERROR, in a layer whose default is ERROR: the emitted XML is valid — the
    // serialiser drops the field — so nothing downstream breaks. What happened is that something
    // the author wrote was ignored, which is worth saying and not worth refusing to build over.
    // It also keeps every model that generates today generating, the same reasoning S14 records
    // one rule up, and the soundness layer already carries WARNING rules (S04, S07, S08, S14) so
    // this is consistent with the layer rather than an exception to it. `strict-profile.json`
    // escalates it for anyone who wants the build to stop.
    check: (proc) => {
      const msgs = [];
      // Recursive, because `buildFlowNode` is: a subprocess child reaches the serialiser through
      // the same function and is dropped by the same guard, so a rule that only walked the top
      // level would be silent about exactly the nesting level CLAUDE.md says gets forgotten.
      const walk = (nodes, edges, parent) => {
        // The two scopes a class set cannot state (review of #84/#83), each dropped by the writer:
        // `isInterrupting` needs the parent to be an event subprocess (OMG §10.3.5), and a
        // condition needs a source that may carry one and a flow that is not its source's default
        // (OMG §10.3.1, §10.5). `resolveFlowSemantics` is the writer's own decision, so this
        // reports exactly what it drops.
        const byId = new Map((nodes || []).map((n) => [n.id, n]));
        const { defaultBySource } = resolveFlowSemantics(nodes || [], edges || []);
        const conditionSpec = edgeFieldSpec('condition');
        for (const e of (edges || [])) {
          const authored = e.condition ? `condition ${JSON.stringify(e.condition)}`
            : (e.isConditional && e.label) ? `isConditional with the label ${JSON.stringify(e.label)} as its condition` : null;
          const src = byId.get(e.source);
          if (!authored || !src) continue;
          if (!conditionSpec.allowed.has(src.type)) {
            msgs.push(`Flow "${e.id}" leaves "${src.id}", a ${src.type}, and carries ${authored}, but OMG `
              + `allows a conditionExpression only on a flow leaving ${conditionSpec.scope}. The condition `
              + 'is dropped when the BPMN is written, so it has no effect — remove it, or branch at a '
              + 'gateway that evaluates conditions.');
          } else if (e.isDefault && defaultBySource.get(e.source) === e.id) {
            // Authored defaults only: an inferred default is never chosen among flows with an
            // authored condition (resolveFlowSemantics), so it cannot collide with one.
            msgs.push(`Flow "${e.id}" is marked as the default flow of "${src.id}" and carries ${authored}, `
              + 'but OMG ignores the condition of a default flow — the default wins, and the condition '
              + 'is dropped when the BPMN is written. Remove the default mark or the condition.');
          }
        }
        for (const node of (nodes || [])) {
          if (node.isInterrupting === false && node.type === 'startEvent' && !writesIsInterrupting(node, parent)) {
            msgs.push(`Node "${node.id}" (${node.name || ''}) is a start event outside an event `
              + 'subprocess and carries "isInterrupting": false, but OMG gives isInterrupting meaning '
              + 'only on the start event of an event subprocess. The field is dropped when the BPMN is '
              + 'written, so it has no effect — remove it, or mark the enclosing subprocess '
              + '`isEventSubProcess`.');
          }
          // A boundary or intermediate catch event, or the start event of an event subprocess, without
          // a trigger has no meaning in OMG (§10.5, §10.5.2): `"none"` is written as asked (no
          // definition, `bg:marker`), and this says it is no plain event.
          if (node.marker === MARKER_NONE && isEvent(node.type) && !allowsMarkerNone(node, parent)) {
            const espStart = node.type === 'startEvent';
            msgs.push(`Node "${node.id}" (${node.name || ''}) is ${/^[aeiou]/i.test(node.type) ? 'an' : 'a'} ${node.type}${espStart ? ' of an event subprocess' : ''} `
              + 'and carries "marker": "none", but OMG requires '
              + (espStart ? 'the start event of an event subprocess' : 'a boundary event or an intermediate catch event')
              + ' to carry an event definition (its trigger). The event is written without one — set "marker" '
              + 'to its trigger, or use a start, end or intermediate throw event'
              + (espStart ? ' outside an event subprocess' : '') + ' for a plain event.');
          }
          // `enforcedBy: 'table'` and nothing else. The table now covers every `$defs.Node`
          // property, but this rule's message says the field "is dropped when the BPMN is written",
          // and that sentence is only TRUE for the rows whose write site actually consults
          // `spec.allowed` — see `bpmn-xml.js`'s `fieldAllowedOn`. Walking the rest would make the
          // rule claim a drop that does not happen (a textAnnotation's `name` really does survive,
          // as `<bpmn:text>`) or report a defect it is not the right layer to report (`nodes` on a
          // non-container is a crash, queued as its own stage, not a "your field was ignored").
          //
          // Deliberately NOT the wider "is `allowed` consulted at the write site" set, which also
          // contains `enforcedBy: 'convention'`. `decisionRef` is guarded exactly like these rows
          // and IS dropped — but its scope is this project's own contract, not OMG's, so this
          // rule's sentence ("OMG defines … only on …") would be quoting a spec that says nothing
          // about it. M11 already owns that field, in the style layer that owns our conventions.
          // Both rules firing on one field on one node is the two-sentences-about-one-mistake
          // problem `isFieldOutOfScope`'s own doc argues against, one level up.
          for (const spec of OMG_NODE_FIELD_SCOPE.filter((f) => f.enforcedBy === 'table')) {
            // Wrong class and wrong type are different mistakes with different remedies, so the
            // rule says one thing about a field, not two. Class first: if the node may not carry
            // the field at all, its value's type is beside the point.
            if (isFieldOutOfScope(node, spec)) {
              // An extension row (`system`) has an OMG-derived scope but no OMG element, so the
              // sentence names the generator as the one writing it, not OMG as defining it.
              const where = spec.shape === 'extension'
                ? `but the generator writes it (in its own extension namespace; BPMN has no element for it) only on ${spec.scope}`
                : `but OMG defines ${spec.attr} only on ${spec.scope}`;
              msgs.push(`Node "${node.id}" (${node.name || ''}) is a ${node.type} and carries `
                + `"${spec.field}", ${where}. The field is `
                + 'dropped when the BPMN is written, so it has no effect — remove it, or move it to '
                + 'a node whose class carries it.');
            } else if (isFieldWrongType(node, spec)) {
              // The serialiser drops a wrongly-typed value rather than coercing it — `!!'no'` is
              // `true`, so coercion would emit the opposite of what was written. Dropping without
              // saying so would recreate, for the value, exactly the silence S15 was added to
              // close for the class.
              // The "why not coerced" clause only earns its place on a boolean, where truthiness
              // would actively invert the meaning. On a string field it would be noise.
              const whyNotCoerced = spec.type === 'boolean'
                ? ' It is NOT coerced: "no" and "false" are both truthy, so guessing would risk '
                  + 'emitting the opposite of what was meant.'
                : '';
              msgs.push(`Node "${node.id}" (${node.name || ''}) carries "${spec.field}" as `
                + `${typeof node[spec.field]} (${JSON.stringify(node[spec.field])}), but `
                + (spec.shape === 'extension' ? `the generator types ${spec.field}` : `OMG types ${spec.attr}`)
                + ` as ${spec.type}. The value is dropped when the BPMN is written, so `
                + `it has no effect — write a real ${spec.type}.${whyNotCoerced}`);
            }
          }
          if (node.nodes) walk(node.nodes, node.edges, node);
        }
      };
      walk(proc.nodes, proc.edges, null);
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'S16',
    description: 'A definition reference (messageRef, signalRef, errorRef, escalationRef) must name '
      + 'a top-level definition of the matching type, on a node whose marker matches the field '
      + '(messageRef also on sendTask and receiveTask)',
    ref: {
      omg: '§8.4.3 (Message), §8.4.4 (Signal), §10.5.3 (Error, Escalation), §10.2.4 (SendTask, ReceiveTask)',
      cmof: 'MessageEventDefinition.messageRef, SignalEventDefinition.signalRef, '
        + 'ErrorEventDefinition.errorRef and EscalationEventDefinition.escalationRef are IDREFs to '
        + 'the matching root element; SendTask.messageRef and ReceiveTask.messageRef likewise '
        + '(bpmn-moddle bpmn.json). The domains live once in `OMG_NODE_FIELD_SCOPE` (types.js).',
    },
    scope: 'global',
    // ERROR, unlike S15: a reference the writer cannot honour is not "ignored but harmless" — the
    // author pointed an event at a specific message and the file would say something else (no
    // reference at all). Nothing is guessed in its place, so the model is wrong, not merely verbose.
    check: (_proc, lc) => {
      const msgs = [];
      const defs = lc.definitions || [];
      const language = modelLanguage(lc);
      for (const n of everyNode(lc)) {
        for (const spec of DEFINITION_REF_ROWS) {
          const value = n[spec.field];
          if (value === undefined || value === null) continue;
          const label = `Node "${n.id}" (${n.name || ''})`;
          if (typeof value !== 'string' || value === '') {
            msgs.push(`${label} carries "${spec.field}" as ${JSON.stringify(value)}, but it must be the id of a top-level ${spec.kind} definition.`);
            continue;
          }
          if (!spec.allowed.has(n.type)) {
            msgs.push(`${label} is a ${n.type} and carries "${spec.field}", but OMG defines ${spec.attr} only on ${spec.scope}. The reference is not written — remove it, or move it to a node that can carry it.`);
            continue;
          }
          if (isEvent(n.type)) {
            const marker = markerOf(n, language);
            if (marker !== spec.kind) {
              const is = marker ? `"${marker}"` : n.marker === MARKER_NONE ? `"${MARKER_NONE}" (a plain event)` : 'absent';
              msgs.push(`${label} carries "${spec.field}" ("${value}"), but its marker is ${is}, not "${spec.kind}". The reference is not written — set marker "${spec.kind}" or remove the field.`);
              continue;
            }
          }
          const { reason, found } = resolveDefinitionRef(n, spec.kind, defs);
          if (reason === 'dangling') {
            msgs.push(`${label} carries "${spec.field}" = "${value}", but no top-level definition has that id. Declare it in \`definitions\` (type "${spec.kind}") or correct the id.`);
          } else if (reason === 'wrong-type') {
            msgs.push(`${label} carries "${spec.field}" = "${value}", but that is a ${found.type} definition, not a ${spec.kind} definition.`);
          }
        }
      }
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'S17',
    description: 'An event with a message, signal, error or escalation marker and no definition '
      + 'reference is ambiguous when several top-level definitions of that type exist — no '
      + 'reference is written',
    ref: {
      omg: '§8.4.3, §8.4.4, §10.5.3 (the *Ref of an EventDefinition is optional, [0..1])',
      cmof: 'MessageEventDefinition.messageRef, SignalEventDefinition.signalRef, '
        + 'ErrorEventDefinition.errorRef, EscalationEventDefinition.escalationRef (multiplicity '
        + '0..1) — which is why the XML stays valid and the finding is a WARNING.',
    },
    scope: 'global',
    // WARNING: the file is valid and generates; what is lost is the link the author presumably
    // wanted. Before #53 the writer picked the LAST definition here, silently; it now refuses to
    // guess, and this rule is the place that says so. A single definition of the type is
    // unambiguous (it is referenced implicitly) and stays quiet. The CLI's `--strict` aborts on it.
    check: (_proc, lc) => {
      const defs = lc.definitions || [];
      const msgs = [];
      const language = modelLanguage(lc);
      for (const n of everyNode(lc)) {
        if (!isEvent(n.type)) continue;
        const marker = markerOf(n, language);
        const spec = DEFINITION_REF_ROWS.find((r) => r.kind === marker);
        if (!spec) continue;
        if (resolveDefinitionRef(n, marker, defs).reason !== 'ambiguous') continue;   // a chosen ref is S16's to judge
        const candidates = defs.filter((d) => d.type === marker);
        msgs.push(`Event "${n.id}" (${n.name || ''}) has marker "${marker}" but no ${spec.field}, and ${candidates.length} ${marker} definitions exist (${candidates.map((d) => d.id).join(', ')}). No reference is written — set ${spec.field} to one of them.`);
      }
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
];

// ═══════════════════════════════════════════════════════════════════════
// Schicht 2 — Method & Style (WARNING)
// ═══════════════════════════════════════════════════════════════════════

/** Lane and pool header names longer than this wrap (M10); formLanes (model-v2.js) reports formed lanes over it as H05. */
export const LANE_NAME_LIMIT = 25;

// M01 Objekt+Verb-Heuristik. Bewusst konservativ und nur WARNING — das ist KEIN
// echter POS-Tagger (Wortartanalyse: M05 und M06 mit deklarierter Sprache). Die
// deutsche BA-Konvention setzt das Verb ans Ende im Infinitiv ("Antrag prüfen");
// zusätzlich akzeptieren wir das englische Verb-first-Muster ("Review application")
// über eine kleine kuratierte Liste, um False-Positives zu vermeiden.
const M01_GERMAN_VERB_SUFFIX = /(en|eln|ern|ieren)$/i;
const M01_ENGLISH_VERBS = new Set([
  'review', 'approve', 'send', 'receive', 'check', 'create', 'update', 'delete',
  'reject', 'submit', 'notify', 'validate', 'process', 'archive', 'assign', 'verify',
  'confirm', 'record', 'issue', 'close', 'open', 'prepare', 'request', 'forward',
  'escalate', 'sign', 'evaluate', 'calculate', 'generate', 'publish', 'cancel',
  'release', 'collect', 'enter', 'add', 'remove', 'store', 'fetch', 'handle',
]);

// Returns true when a task label does NOT look like Objekt+Verb / Verb+Object.
function violatesVerbObject(name) {
  const cleaned = String(name)
    .replace(/\([^)]*\)/g, ' ')   // (meta) entfernen, z.B. "(CRM)"
    .replace(/\[[^\]]*\]/g, ' ')  // [meta] entfernen
    .replace(/[/\n]+/g, ' ')      // Slash/Newline → Leerzeichen ("erfassen/ändern")
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = cleaned ? cleaned.split(' ') : [];
  if (tokens.length < 2) return true;                       // Einzelwort → Verstoß
  const first = tokens[0].toLowerCase().replace(/[^a-zäöüß]/gi, '');
  if (M01_ENGLISH_VERBS.has(first)) return false;           // englisch: Verb zuerst
  const last = tokens[tokens.length - 1];
  if (last.length >= 4 && M01_GERMAN_VERB_SUFFIX.test(last)) return false; // deutsch: Infinitiv am Ende
  return true;
}

// M01 for a model without a (valid) language: the heuristic above on the process's own nodes.
// Reads no word list and no BPMN_NAMING.
function legacyM01(proc) {
  const msgs = [];
  for (const n of (proc.nodes || [])) {
    if (TASK_TYPES.has(n.type) && n.name && violatesVerbObject(n.name))
      msgs.push(`Task "${n.name}" folgt nicht der Objekt+Verb-Konvention (z.B. "Antrag prüfen"). Heuristik — exakte Wortartprüfung: M05/M06.`);
  }
  return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
}

const STYLE_CHECKS = [
  {
    id: 'M01',
    description: 'Activity-Labels: Objekt + Verb (Verb im Infinitiv)',
    ref: { silver: 'Ch.3', pmg: 'G6' },
    scope: 'process',
    check: (proc, lc) => {
      const language = modelLanguage(lc);
      if (language === null) return legacyM01(proc);
      const naming = namingFor(language);
      if (!naming) return { pass: true };
      const msgs = [];
      const walk = (nodes) => {
        for (const n of (nodes || [])) {
          if (n.name) {
            if (TASK_TYPES.has(n.type) && naming.taskName(n.name)) msgs.push(namingMessage(naming, 'task', n.name));
            else if (CONTAINER_TYPES.has(n.type) && naming.containerName(n.name)) msgs.push(namingMessage(naming, 'container', n.name, n.type));
          }
          walk(n.nodes);
        }
      };
      walk(proc.nodes);
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'M02',
    description: 'XOR-Gateway-Labels: Frageform (endet mit ?)',
    ref: { silver: 'Ch.3' },
    scope: 'process',
    check: (proc, lc) => {
      const language = modelLanguage(lc);
      const naming = language === null ? null : namingFor(language);
      const msgs = [];
      const edges = proc.edges || [];
      for (const n of (proc.nodes || [])) {
        if (n.type !== 'exclusiveGateway' || n.has_join) continue;
        const outCount = edges.filter(e => e.source === n.id).length;
        if (outCount <= 1) continue; // converging/merge gateway — no label needed
        if (naming ? !naming.isQuestion(n.name || '') : !(n.name || '').replace(/\n/g, ' ').includes('?'))
          msgs.push(`XOR gateway "${n.id}" should be a question (e.g. "Antrag gültig?").`);
      }
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'M03',
    description: 'Converging Gateway: keine Labels an ausgehenden Kanten',
    ref: { silver: 'Ch.4' },
    scope: 'process',
    check: (proc) => {
      const nodes = proc.nodes || [], edges = proc.edges || [];
      const msgs = [];
      for (const n of nodes) {
        if (isGateway(n.type) && n.has_join) {
          const outEdges = edges.filter(e => e.source === n.id);
          for (const e of outEdges) {
            if (e.label) msgs.push(`Converging gateway "${n.id}" has labeled outgoing edge "${e.label}" — labels belong on diverging gateways.`);
          }
        }
      }
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'M04',
    description: 'XOR-Gateway ausgehende Kanten müssen Labels haben',
    ref: { silver: 'Ch.4' },
    scope: 'process',
    check: (proc) => {
      const nodes = proc.nodes || [], edges = proc.edges || [];
      const msgs = [];
      for (const n of nodes) {
        if (n.type === 'exclusiveGateway' && !n.has_join) {
          const outEdges = edges.filter(e => e.source === n.id);
          if (outEdges.length > 1) {
            for (const e of outEdges) {
              if (!e.label) msgs.push(`Edge "${edgeRef(e)}" from XOR gateway "${n.id}" missing label.`);
            }
          }
        }
      }
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'M09',
    description: 'Lane-Node-Zuweisung: Format B (lane.nodeIds) ohne Format A (node.lane)',
    ref: {},
    scope: 'process',
    check: (proc) => {
      const lanes = proc.lanes || [], nodes = proc.nodes || [];
      if (lanes.length === 0) return { pass: true };
      const msgs = [];
      for (const lane of lanes) {
        if (!lane.nodeIds || lane.nodeIds.length === 0) continue;
        const missingFormatA = lane.nodeIds.filter(nid => {
          const node = nodes.find(n => n.id === nid);
          return node && node.lane !== lane.id;
        });
        if (missingFormatA.length > 0)
          msgs.push(`Lane "${lane.id}" uses nodeIds (Format B) but ${missingFormatA.length} node(s) lack node.lane (Format A): ${missingFormatA.slice(0, 3).join(', ')}${missingFormatA.length > 3 ? '...' : ''}`);
      }
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  // M05: under a declared language, message flow names are noun phrases; without one, nothing runs.
  {
    id: 'M05',
    description: 'Message-Flow-Labels: Nominalphrase (Sprache des Modells)',
    ref: { silver: 'Ch.5' },
    scope: 'global',
    check: (_proc, lc) => {
      const language = modelLanguage(lc);
      if (language === null) return { pass: true };
      const naming = namingFor(language);
      if (!naming || !Array.isArray(lc.messageFlows)) return { pass: true };
      const msgs = [];
      for (const mf of lc.messageFlows) {
        if (mf && typeof mf.name === 'string' && naming.messageName(mf.name)) msgs.push(namingMessage(naming, 'message', mf.name));
      }
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  // M06: under a declared language, event names are a state or a noun; without one, nothing runs.
  {
    id: 'M06',
    description: 'Event-Labels: Zustand oder Substantiv (Sprache des Modells)',
    ref: { silver: 'Ch.3' },
    scope: 'process',
    check: (proc, lc) => {
      const language = modelLanguage(lc);
      if (language === null) return { pass: true };
      const naming = namingFor(language);
      if (!naming) return { pass: true };
      const msgs = [];
      const walk = (nodes) => {
        for (const n of (nodes || [])) {
          if (isEvent(n.type) && typeof n.name === 'string' && naming.eventName(n.name)) msgs.push(namingMessage(naming, 'event', n.name));
          walk(n.nodes);
        }
      };
      walk(proc.nodes);
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'M07',
    description: 'Vermeide OR-Gateways (inclusive)',
    ref: { pmg: 'G5' },
    scope: 'process',
    check: (proc) => {
      const orGateways = (proc.nodes || []).filter(n => n.type === 'inclusiveGateway');
      return orGateways.length === 0
        ? { pass: true }
        : { pass: false, messages: orGateways.map(n => `Inclusive (OR) gateway "${n.id}" (${n.name || ''}) — OR-Gateways are error-prone, prefer XOR or AND.`) };
    }
  },
  {
    id: 'M08',
    description: 'Jeder XOR-Split hat einen Default-Flow',
    ref: { silver: 'Ch.4' },
    scope: 'process',
    check: (proc) => {
      const nodes = proc.nodes || [], edges = proc.edges || [];
      const outgoing = buildAdjacency(edges, 'source', 'target');
      const msgs = [];
      for (const n of nodes) {
        if (n.type !== 'exclusiveGateway' || n.has_join) continue;
        const outs = outgoing[n.id] || [];
        if (outs.length < 3) continue; // 2 mutual-exclusive paths (Ja/Nein) don't need a default
        const hasDefault = outs.some(e => e.isDefault);
        if (!hasDefault)
          msgs.push(`XOR gateway "${n.id}" (${n.name || ''}) has ${outs.length} outgoing flows but no default flow.`);
      }
      return msgs.length === 0 ? { pass: true } : { pass: false, messages: msgs };
    }
  },
  {
    id: 'M10',
    description: 'Lane and pool names should be ≤ 25 characters for readable swimlane headers',
    ref: { silver: '§4.2' },
    scope: 'global',
    check: (proc, lc) => {
      const offenders = [];
      const pools = lc.pools ?? [lc];
      for (const pool of pools) {
        if (pool.name && pool.name.length > LANE_NAME_LIMIT) {
          offenders.push(`pool "${pool.name}" (${pool.name.length} chars)`);
        }
        for (const lane of pool.lanes ?? []) {
          if (lane.name && lane.name.length > LANE_NAME_LIMIT) {
            offenders.push(`lane "${lane.name}" (${lane.name.length} chars)`);
          }
        }
      }
      // One finding per offender. This rule was the clearest case of the join-then-split trap:
      // it embedded '; ' as a LIST separator inside what it declared to be a single `message`,
      // so `classifyResult` tore it into an intelligible first entry and one bare, contextless
      // fragment per further offender ('lane "…" (31 chars)' with no verb and no threshold in
      // it). Naming each offender in its own complete sentence is what the rule meant all along.
      return offenders.length === 0
        ? { pass: true }
        : { pass: false, messages: offenders.map(o => `Name exceeds ${LANE_NAME_LIMIT} chars — shorten for readability: ${o}`) };
    }
  },
  {
    id: 'M11',
    description: 'decisionRef belongs on a businessRuleTask — that is the element that invokes a decision',
    // Our own convention, not Bruce Silver: `decisionRef` is a generator extension
    // (see EXTENSION_NS in utils.js) and BPMN has no attribute for it at all, which
    // is why the scope cannot come from OMG and this rule rather than S15 is the one
    // that reports it — see `OMG_NODE_FIELD_SCOPE`'s `decisionRef` row and its
    // `enforcedBy: 'convention'`.
    //
    // This comment used to end "putting it elsewhere is legal XML and round-trips
    // fine — it just does not mean anything". The first half is no longer true: the
    // serialiser now consults the same row and DROPS the field off a
    // businessRuleTask, so the message is not merely "this is meaningless" but
    // "this was ignored". Still WARNING, not ERROR, for the reason it always was:
    // the emitted file is valid, the modelling is not.
    ref: { omg: '§10.2.5 Business Rule Task', note: 'generator extension, no OMG attribute exists' },
    scope: 'process',
    check: (proc) => {
      const offenders = [];
      const walk = (container) => {
        for (const n of (container.nodes || [])) {
          if (n.nodes) walk(n);
          if (n.decisionRef && n.type !== 'businessRuleTask') {
            offenders.push(`"${n.id}" (${n.type})`);
          }
        }
      };
      walk(proc);
      return offenders.length === 0
        ? { pass: true }
        : { pass: false, message: 'decisionRef on a non-businessRuleTask has no meaning and is '
            + `dropped when the BPMN is written: ${offenders.join(', ')}` };
    }
  },
  {
    id: 'M12',
    description: 'Every lane holds at least one element at the top level of its process',
    // Our own convention. A lane is a role (OMG §10.8: lanes partition the flow nodes of a process);
    // a lane with nothing in it at the top level shows a role that does no work in the diagram. In
    // practice that is the work of the role hidden in a collapsed subprocess, or a role the model
    // names but forgot — found after an LLM extraction that every other check called fine.
    // In format 2.0 lanes come from assignments, not from the model (references/input-schema-v2.json):
    // the rules judge the lane-less form, so this check sees lanes only in a 1.x model.
    ref: { omg: '§10.8 Lanes', note: 'generator convention: a role without a step is a modelling gap' },
    scope: 'process',
    check: (proc) => {
      const empty = emptyLeafLanes(proc);
      return empty.length === 0
        ? { pass: true }
        : { pass: false, messages: empty.map(l => `Lane "${l.name ?? l.id}" has no element at the top level — its work is hidden in a subprocess or missing`) };
    }
  },
  {
    id: 'M13',
    description: 'In a process with lanes, every top-level step belongs to a declared lane',
    // The layout places a node by its lane. A node in an undeclared lane, or in none, lands in no
    // band and the diagram says nobody does it; a `lane` on a node of a process with no lanes is
    // dropped without a word. Artifacts are not steps, a boundary event goes with its host, and a
    // subprocess's children are not laned.
    ref: { omg: '§10.8 Lanes', note: 'generator convention: node.lane / lane.nodeIds must resolve to a declared lane' },
    scope: 'process',
    check: (proc) => {
      const steps = (proc.nodes || []).filter(n => !isArtifact(n.type) && !isBoundaryEvent(n));
      const lanes = proc.lanes || [];
      const messages = [];
      if (!lanes.length) {
        for (const n of steps) {
          if (n.lane) messages.push(`Node "${n.id}" names lane "${n.lane}", but the process declares no lanes — the assignment is dropped`);
        }
      } else {
        const declared = new Set();
        const walk = (ls) => { for (const l of ls) { declared.add(l.id); walk(l.children || []); } };
        walk(lanes);
        for (const n of steps) {
          const lane = resolveLaneId(proc, n);
          if (!lane) messages.push(`Node "${n.id}" belongs to no lane, although the process has lanes`);
          else if (!declared.has(lane)) messages.push(`Node "${n.id}" refers to lane "${lane}", which the process does not declare`);
        }
      }
      return messages.length === 0 ? { pass: true } : { pass: false, messages };
    }
  },
];

// ═══════════════════════════════════════════════════════════════════════
// Schicht 3 — Pragmatische Qualität (INFO)
// ═══════════════════════════════════════════════════════════════════════

const PRAGMATICS_CHECKS = [
  {
    id: 'P01',
    description: 'Modellgröße ≤ 50 Elemente pro Prozess',
    ref: { pmg: 'G1' },
    scope: 'process',
    check: (proc, lc, config) => {
      const threshold = config?.overrides?.P01?.threshold || 50;
      const count = (proc.nodes || []).length;
      return count <= threshold
        ? { pass: true }
        : { pass: false, message: `Process has ${count} elements (threshold: ${threshold}). Consider splitting into sub-processes.` };
    }
  },
  {
    id: 'P02',
    description: 'Gateway-Verschachtelungstiefe ≤ 3',
    ref: {},
    scope: 'process',
    check: (proc, lc, config) => {
      const threshold = config?.overrides?.P02?.threshold || 3;
      const nodes = proc.nodes || [], edges = proc.edges || [];
      const outgoing = buildAdjacency(edges, 'source', 'target');
      const isGw = id => { const nd = nodes.find(x => x.id === id); return nd && isGateway(nd.type); };
      let maxDepth = 0;
      function dfs(nodeId, depth, visited) {
        if (visited.has(nodeId)) return;
        visited.add(nodeId);
        const curDepth = isGw(nodeId) ? depth + 1 : depth;
        if (curDepth > maxDepth) maxDepth = curDepth;
        for (const e of (outgoing[nodeId] || [])) {
          dfs(e.target, curDepth, visited);
        }
      }
      const starts = nodes.filter(n => n.type === 'startEvent');
      for (const s of starts) dfs(s.id, 0, new Set());
      return maxDepth <= threshold
        ? { pass: true }
        : { pass: false, message: `Gateway nesting depth is ${maxDepth} (threshold: ${threshold}). Consider simplifying with sub-processes.` };
    }
  },
  {
    id: 'P03',
    description: 'Control-Flow Complexity Score (CFC)',
    ref: { pmg: 'Metrik' },
    scope: 'process',
    check: (proc, lc, config) => {
      const threshold = config?.overrides?.P03?.threshold || 30;
      const nodes = proc.nodes || [], edges = proc.edges || [];
      const outgoing = buildAdjacency(edges, 'source', 'target');
      let cfc = 0;
      for (const n of nodes) {
        const outs = (outgoing[n.id] || []).length;
        if (outs < 2) continue;
        if (n.type === 'exclusiveGateway' || n.type === 'eventBasedGateway') cfc += outs;
        else if (n.type === 'parallelGateway') cfc += 1;
        else if (n.type === 'inclusiveGateway') cfc += Math.pow(2, outs) - 1;
      }
      return cfc <= threshold
        ? { pass: true }
        : { pass: false, message: `Control-Flow Complexity (CFC) is ${cfc} (threshold: ${threshold}). Consider splitting into sub-processes.` };
    }
  },
];

// ═══════════════════════════════════════════════════════════════════════
// Schicht 4 — Workflow-Net Soundness (opt-in, formal verification)
// ═══════════════════════════════════════════════════════════════════════

const WORKFLOW_NET_CHECKS = [
  {
    id: 'WF01',
    description: 'Liveness — jede Transition feuert mindestens einmal',
    ref: { vdaalst: 'Soundness Def. 1' },
    scope: 'global',
    check: () => ({ pass: true }), // Handled by runWfNetRules
  },
  {
    id: 'WF02',
    description: '1-Boundedness — kein Place akkumuliert mehr als 1 Token',
    ref: { vdaalst: 'Soundness Def. 2' },
    scope: 'global',
    check: () => ({ pass: true }), // Handled by runWfNetRules
  },
  {
    id: 'WF03',
    description: 'Proper Completion — keine Deadlocks, Sink erreichbar',
    ref: { vdaalst: 'Soundness Def. 3' },
    scope: 'global',
    check: () => ({ pass: true }), // Handled by runWfNetRules
  },
];

// ═══════════════════════════════════════════════════════════════════════
// Schicht 5 — Process Optimization Advisory (opt-in, "Soll"/optimize mode)
// ═══════════════════════════════════════════════════════════════════════
// Registry entries only (severity/profile/documentation). The real graph
// analysis lives in optimize.js and runs via runOptimizationAnalysis() below,
// mirroring the Workflow-Net opt-in pattern. Sources: published Reijers &
// Limam Mansar (2005) + BABOK v3 §10.34 — never internal material.

const OPTIMIZATION_CHECKS = [
  {
    id: 'O01',
    description: 'Exception isolation — Ausnahmen vom Hauptfluss trennen',
    ref: { reijers: 'exception' }, tradeoff: { quality: '+' },
    scope: 'global', check: () => ({ pass: true }), // handled by runOptimizationAnalysis
  },
  {
    id: 'O02',
    description: 'Knock-out ordering — Prüfungen nach Aufwand/Wahrscheinlichkeit ordnen',
    ref: { reijers: 'knock-out' }, tradeoff: { cost: '−' },
    scope: 'global', check: () => ({ pass: true }),
  },
  {
    id: 'O03',
    description: 'Handoffs / task composition — Rollen-Übergaben reduzieren',
    ref: { reijers: 'task-composition', babok: '§10.34' }, tradeoff: { time: '−' },
    scope: 'global', check: () => ({ pass: true }),
  },
  {
    id: 'O04',
    description: 'Parallelism candidate — sequentielle Aufgaben ggf. parallelisieren',
    ref: { reijers: 'parallelism' }, tradeoff: { time: '−' },
    scope: 'global', check: () => ({ pass: true }),
  },
];

// ═══════════════════════════════════════════════════════════════════════
// Rule Registry + Runner
// ═══════════════════════════════════════════════════════════════════════

/** What this module implements, for buildRuleCatalog and the parity tests. */
const RULE_REGISTER = {
  module: 'scripts/bpmn/rules.js',
  partition: { ruleSet: 'BPMN', runsIn: 'main' },
  entries: [...SOUNDNESS_CHECKS, ...STYLE_CHECKS, ...PRAGMATICS_CHECKS, ...WORKFLOW_NET_CHECKS, ...OPTIMIZATION_CHECKS],
};

/** The checks above, each completed with `layer` and `defaultSeverity` from the ontology. */
const RULES = buildRuleCatalog(RULE_REGISTER);
const inLayer = (layer) => RULES.filter(r => r.layer === layer);
const SOUNDNESS_RULES = inLayer('soundness');
const STYLE_RULES = inLayer('style');
const PRAGMATICS_RULES = inLayer('pragmatics');
const WORKFLOW_NET_RULES = inLayer('workflow_net');
const OPTIMIZATION_RULES = inLayer('optimization');

// classifyResult routes ERROR/WARNING/INFO only; ADVISORY exists for the optimization layer, whose
// findings travel through validation.advisories. An ADVISORY override on any other rule would drop
// its findings silently, so the profile is refused instead.
const PROFILE_CONTEXT = { ...profileContext('BPMN'), severityOnlyFor: { ADVISORY: new Set(['optimization']) } };

/**
 * Refuse a profile the BPMN rule set cannot honour; returns the audit warnings, prints nothing.
 * The same check runRules applies, exported so a caller (the HTTP gate) can refuse before any work.
 * @param {object|null} profile
 * @returns {string[]} warnings
 * @throws {ProfileRejectedError}
 */
function checkRuleProfile(profile) {
  assertRuleProfile(profile);
  if (!profile) return [];
  const { warnings, errors } = auditProfile(profile, PROFILE_CONTEXT);
  if (errors.length) throw new ProfileRejectedError(errors.join('; '));
  return warnings;
}

/** Report what a profile says that the BPMN rule set cannot honour: warn, or refuse. */
function reportProfile(profile) {
  for (const w of checkRuleProfile(profile)) console.warn(`⚠ ${w}`);
}

// loadRuleProfile / isRuleEnabled / getEffectiveSeverity now live in
// rule-profile.js — nothing about them was BPMN-specific, and the DMN engine
// needs exactly the same three. They are re-exported below so every existing
// importer of rules.js keeps working.

/**
 * Derive a rule profile for a given mode. The "optimize"/"soll" mode enables the
 * opt-in Optimization Advisory layer on top of any base profile; "document"
 * (default) leaves the profile untouched.
 * @param {object|null} baseProfile
 * @param {string} [mode='document']
 * @returns {object|null}
 */
function profileForMode(baseProfile, mode = 'document') {
  assertRuleProfile(baseProfile);
  if (mode !== 'optimize' && mode !== 'soll') return baseProfile;
  const p = baseProfile ? carryProvenance(baseProfile, JSON.parse(JSON.stringify(baseProfile))) : {};
  p.layers = p.layers || {};
  p.layers.optimization = { ...(p.layers.optimization || {}), enabled: true };
  return p;
}

/**
 * The profile a run judges by: a path is read through the safe loader, an object is used as it is
 * (it passes assertRuleProfile in profileForMode), and the mode is applied. The one derivation for
 * runPipeline and the orchestrator's reviewer and compliance agents, so all three judge a model by
 * the same rules.
 */
function resolveRuleProfile(given = null, mode = 'document') {
  return profileForMode(typeof given === 'string' ? loadRuleProfile(given) : given, mode);
}

/**
 * Run all rules against a Logic-Core document.
 * @param {object} lc - Logic-Core JSON
 * @param {object|null} profile - Rule profile (or null for defaults)
 * @param {object[]} [catalog=RULES] - the rule catalog to walk; tests pass one built from a modified ontology
 * @param {{ withFindings?: boolean, workflowNet?: { maxStates?: number } }} [options] - `withFindings`: also
 *   return `findings`, every message as `{ code, severity, message }` in emission order (`code` the rule
 *   id, `WF_OR` and `WF_LIMIT` included), `message` the very string in its list. Format 2.x runs ask for
 *   it; without it the result has no `findings` key. `workflowNet.maxStates`: the state limit of the
 *   workflow-net search per process, an integer from 1 000 to 2 000 000 (default 10 000); checked
 *   even when the layer is off (TypeError, RangeError). A stopped search gives the INFO `WF_LIMIT`
 *   instead of WF01, and `metrics.workflowNet[process].truncated` is true
 * @returns {{ errors: string[], warnings: string[], infos: string[], advisories: object[], metrics: object,
 *   findings?: Array<{code: string, severity: 'ERROR'|'WARNING'|'INFO', message: string}> }}
 */
function runRules(lc, profile = null, catalog = RULES, { withFindings = false, workflowNet = {} } = {}) {
  const wfOptions = validateWorkflowNetOptions(workflowNet);
  reportProfile(profile);
  const errors = [], warnings = [], infos = [], advisories = [];
  const findings = withFindings ? [] : null;
  const metrics = {};
  const processes = lc.pools ? lc.pools : [lc];

  for (const rule of catalog) {
    if (!isRuleEnabled(rule, profile)) continue;
    const severity = getEffectiveSeverity(rule, profile);
    if (severity === 'OFF') continue;

    if (rule.scope === 'global') {
      // Run once for the whole model
      const result = rule.check(null, lc, profile);
      if (!result.pass) {
        classifyResult(result, severity, errors, warnings, infos, '', findings, rule.id);
      }
    } else {
      // Run per process
      for (const proc of processes) {
        const prefix = lc.pools ? `[${proc.name || proc.id}] ` : '';
        const result = rule.check(proc, lc, profile);
        if (!result.pass) {
          classifyResult(result, severity, errors, warnings, infos, prefix, findings, rule.id);
        }
      }
    }
  }

  // Workflow-Net rules (opt-in via profile)
  const wfNetEnabled = profile?.layers?.workflow_net?.enabled === true;
  if (wfNetEnabled) {
    const wfResult = checkWorkflowNetSoundness(lc, wfOptions);
    for (const issue of wfResult.issues) {
      // Map WF rule severity through profile overrides; WF_OR and WF_LIMIT have no catalogue entry
      // and keep their own severity (INFO)
      const wfRule = catalog.find(r => r.id === issue.rule);
      const severity = wfRule ? getEffectiveSeverity(wfRule, profile) : issue.severity;
      if (severity === 'OFF') continue;
      if (severity === 'ERROR') errors.push(issue.message);
      else if (severity === 'WARNING') warnings.push(issue.message);
      else if (severity === 'INFO') infos.push(issue.message);
      else continue;
      findings?.push({ code: issue.rule, severity, message: issue.message });
    }
    metrics.workflowNet = wfResult.stats;
  }

  // Optimization Advisory rules (opt-in via profile / "optimize" mode)
  const optimizationEnabled = profile?.layers?.optimization?.enabled === true;
  if (optimizationEnabled) {
    const optResult = runOptimizationAnalysis(lc, CFG.optimization || {});
    advisories.push(...optResult.advisories);
    metrics.optimization = optResult.metrics;
  }

  return findings ? { errors, warnings, infos, advisories, metrics, findings } : { errors, warnings, infos, advisories, metrics };
}

/**
 * Route one failing rule result onto the right severity channel, as 0..n findings.
 *
 * A rule that has several findings returns `messages: string[]` — one entry per finding. A rule
 * with one finding returns `message: string`, and that string is taken VERBATIM: it is one
 * finding even when it contains '; '.
 *
 * It did not used to be. The contract was implicit and unwritten: rules joined their findings
 * with '; ' and this function split on the same separator. A rule whose SINGLE message happened
 * to contain '; ' was therefore emitted as two findings — the second an unattributed fragment
 * with no id and no element in it — and that fragment propagated into `validation.errors`, the
 * HTTP response and `--strict`, inflating the error count for one defect. S10's message hit this
 * for real; rewording S10 fixed the instance and left the trap armed for the other 34 rules.
 *
 * A lint-style "no '; ' in a rule message" test cannot close it either: messages are built at
 * runtime from node and lane names, so a task named "Prüfen; freigeben" trips it from *data*,
 * where no test over the source can see it. Making the list explicit is the only fix that
 * actually closes it — with `messages`, a separator inside a finding is just a character.
 *
 * Purely additive at the rule level: `message` still works, it simply no longer splits.
 *
 * `findings` (runRules' `withFindings`) gets one `{ code, severity, message }` per pushed message.
 */
function classifyResult(result, severity, errors, warnings, infos, prefix, findings = null, code = null) {
  const msgs = Array.isArray(result.messages) ? result.messages : [result.message];
  // Fail loudly on a rule that reports a failure without saying what it is. The old `.split('; ')`
  // provided this by accident — it threw a TypeError on `undefined`, so a `{ pass: false }` with a
  // typo'd key ("mesage", "messages" on a rule that meant "message") blew up in the first test
  // that ran it. Removing the split removed that accident too, and without this check the typo
  // would instead push the literal string "undefined" into `validation.errors`, the HTTP response
  // and `--strict` — a finding that names no element and cannot be acted on, in the one channel
  // whose whole job is to be trustworthy. Deleting the split was right; inheriting its silence
  // was not. Checked explicitly rather than left to a downstream crash, so the message names the
  // rule's own mistake instead of surfacing somewhere unrelated.
  for (const msg of msgs) {
    if (typeof msg !== 'string') {
      // "every message" rather than "at least one": an explicitly empty `messages: []` is a rule
      // saying it found nothing to report, which is odd but not malformed, and is accepted
      // silently. What is malformed is a message that is not a string.
      throw new TypeError(
        'every message a failing rule reports must be a string: expected `message: string` or '
        + `\`messages: string[]\`, got ${JSON.stringify(result)}`);
    }
  }
  for (const msg of msgs) {
    const fullMsg = prefix + msg;
    if (severity === 'ERROR') errors.push(fullMsg);
    else if (severity === 'WARNING') warnings.push(fullMsg);
    else if (severity === 'INFO') infos.push(fullMsg);
    else continue;
    findings?.push({ code, severity, message: fullMsg });
  }
}

export { checkRuleProfile, RULES, RULE_REGISTER, SOUNDNESS_RULES, STYLE_RULES, PRAGMATICS_RULES, WORKFLOW_NET_RULES, OPTIMIZATION_RULES, loadRuleProfile, profileForMode, resolveRuleProfile, runRules, buildAdjacency, countIncoming, traceReachable, isReachableWithout };
