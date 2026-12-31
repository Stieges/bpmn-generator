/**
 * The layout passes of one diagram: from the Logic-Core to the coordinate map the writers draw —
 * ELK graph, coordinates, edge routing, lane compaction, label placement and message flows.
 *
 * `lc` must be what runPipeline prepared: a normalized copy (every edge has its id), validated,
 * with the gateway directions set. It is changed in place: `logicCoreToElk` sorts `proc.nodes`,
 * and the caller reads that order afterwards.
 */

import { CFG } from '../shared/utils.js';
import { logicCoreToElk, runElkLayout } from './layout.js';
import { buildCoordinateMap, alignSameLaneChains, artifactRoom, placeNodeLabels, placeNodeLabelsAvoidingFlows, routeMessageFlows, repairMessageFlowLabels, growParticipantGapsForLabels, computeSequenceFlowLabel, flattenProcessEdges, flattenProcessNodes, edgeLabelBox, labelHitsRoute, messageFlowKey } from './coordinates.js';
import { sequenceFlowDefects, checkDiagramIntegrity } from './di-check.js';
import { isArtifact } from './types.js';
import { simplifyAllEdges, repairCrossings, guardAgainstLegacy, reclipStuckEnds, reclipOptionsFor, repairRemainingFlowDefects, centreCornerDocks, rerouteAfterCompaction, snapGatewayTips } from './edge-simplify.js';
import { applyBendRule, bendCount, sideBendBudgetOf } from './bend-rule.js';
import { backEdgeIdsOf } from './topology.js';
import { compactLanes, repairEdgeLabels, resolveRefinement, innerLaneLines, laneLabelFloor } from './visual-refinement.js';
import { layoutClashes, addsClash } from './layout-clashes.js';
import { idMap } from '../shared/id-map.js';

/** Most further layouts for artifacts that do not fit their subprocess (artifactRoom). */
const MAX_ROOM_RUNS = 2;

/**
 * Re-derive the label of every edge whose route `beforeRoutes` → `coordMap.edgeCoords` replaced.
 * Route passes return the same array for an edge they left alone, so reference inequality is the
 * "moved" test. Labels are placed on a route's first horizontal leg (coordinates.js §5.6); a pass
 * that changes the route without this leaves the label on a leg that no longer exists.
 * A pass that moves route points in place passes `{}` as `beforeRoutes`: every label is refreshed.
 * `laneLines` (innerLaneLines of the current geometry) keeps a refreshed label off lane separators.
 * `avoidOtherRoutes` keeps it off every other route too, where a candidate allows (placeEdgeLabel's
 * `avoidRoutes`) — the bend rule's refresh only, so every other pass places labels as before.
 */
function refreshMovedLabels(coordMap, edges, beforeRoutes, laneLines = [], { avoidOtherRoutes = false } = {}) {
  for (const e of edges) {
    if (beforeRoutes[e.id] === coordMap.edgeCoords[e.id]) continue;
    const avoidRoutes = avoidOtherRoutes
      ? Object.entries(coordMap.edgeCoords).filter(([id]) => id !== e.id).map(([, pts]) => pts)
      : [];
    const label = computeSequenceFlowLabel(e, coordMap.edgeCoords[e.id], coordMap.coords, { laneLines, avoidRoutes });
    if (label) coordMap.edgeLabels[e.id] = label;
  }
}

/**
 * Re-place the label of every edge whose own route stayed the same (by reference, as above) but whose
 * label a route that moved now runs through.
 */
function replaceLabelsUnderMovedRoutes(coordMap, edges, beforeRoutes, laneLines = []) {
  const moved = edges.filter(e => beforeRoutes[e.id] !== coordMap.edgeCoords[e.id]).map(e => coordMap.edgeCoords[e.id]);
  for (const e of edges) {
    const label = coordMap.edgeLabels[e.id];
    if (!label || beforeRoutes[e.id] !== coordMap.edgeCoords[e.id]) continue;
    const box = edgeLabelBox(label);
    if (!moved.some(pts => labelHitsRoute(box, pts))) continue;
    const avoidRoutes = Object.entries(coordMap.edgeCoords).filter(([id]) => id !== e.id).map(([, pts]) => pts);
    const placed = computeSequenceFlowLabel(e, coordMap.edgeCoords[e.id], coordMap.coords, { laneLines, avoidRoutes });
    if (placed) coordMap.edgeLabels[e.id] = placed;
  }
}

/**
 * @param {object} lc - the Logic-Core to lay out (changed in place)
 * @param {object} opts - runPipeline's effective options (layout switches, `elkWrapping`, `poolOrder`, `cycleBreaking`, `layerSpacing`, `reserveAttachedSpace`, `sideBendBudget`)
 * @param {object} [refine] - the refinement passes to run (resolveRefinement)
 * @returns {Promise<{ coordMap: object, layoutInfos: string[] }>}
 */
export async function layoutStage(lc, opts, refine = resolveRefinement(opts.visualRefinement)) {
  // The side bend budget (bend-rule.js): the view key, else config.json. The back edges it leaves out are
  // read here, in the node order of the model, before logicCoreToElk sorts it.
  const sideBendBudget = sideBendBudgetOf(opts.sideBendBudget);
  const backEdgeIds = sideBendBudget > 0 ? backEdgeIdsOf(lc) : undefined;
  // placeArtifacts gives an artifact the lane of its step, which then counts in the order of the lanes:
  // every run starts without it. The order logicCoreToElk gives nodes and lanes is the same when repeated.
  const nodesOf = (model) => (model.pools ?? [model]).flatMap(p => flattenProcessNodes(p.nodes));
  const withoutLane = new Set(nodesOf(lc).filter(n => n.lane === undefined).map(n => n.id));
  const run = (model, shareBands) => layoutRun(model, opts, refine,
    { shareBands, sideBendBudget, backEdgeIds, withoutLane: nodesOf(model).filter(n => withoutLane.has(n.id)) });

  // Subprocesses share the room for artifacts under different steps (shareArtifactBands). The full ones
  // stay where the lower ones make a subprocess, a pool or the drawing higher (ELK may arrange what is
  // around a lower frame taller, or wrap it into a later row), or put something on something that the full ones keep clear, deeper on it, or further out of a frame.
  // The full ones are tried on a copy, so that `lc` stands as the run that counts left it.
  const shared = await run(lc, true);
  if (!shared.lowered) return shared;
  const copy = JSON.parse(JSON.stringify(lc)); // not structuredClone: under Jest it gives another realm
  if (lc._reduction) copy._reduction = lc._reduction; // Maps a view left, only read by the layout
  const full = await run(copy, false);
  const higher = risesAbove(shared.coordMap, full.coordMap, nodesOf(lc).filter(n => n.isExpanded));
  if (!higher && !addsClash(layoutClashes(lc, shared.coordMap), layoutClashes(copy, full.coordMap))) return shared;
  return run(lc, false);
}

/** Whether one of the subprocesses `frames`, a pool or the drawing as a whole is higher in `a` than in `b`. */
function risesAbove(a, b, frames) {
  const bottom = ({ coords, poolCoords, nodeLabels = {} }) => Math.max(...[coords, poolCoords, nodeLabels]
    .flatMap(boxes => Object.values(boxes)).map(box => box.y + box.h));
  return bottom(a) > bottom(b)
    || frames.some(n => a.coords[n.id]?.h > b.coords[n.id]?.h)
    || Object.entries(a.poolCoords).some(([id, pool]) => pool.h > b.poolCoords[id]?.h);
}

/**
 * The routes the message flows are about to get, taken from a trial run on copies: routeMessageFlows
 * runs after the edge label repair, and writes routes and labels only.
 */
function messageRoutesAhead(coordMap, lc, routeOpts) {
  const trial = { ...coordMap, edgeCoords: idMap(coordMap.edgeCoords), edgeLabels: idMap(coordMap.edgeLabels) };
  routeMessageFlows(trial, lc, routeOpts);
  return (lc.messageFlows ?? []).map(mf => trial.edgeCoords[messageFlowKey(mf)]).filter(Boolean);
}

/** One layout of the diagram, every pass of it; `lowered` tells whether a frame got less than its full band. */
async function layoutRun(lc, opts, refine, { shareBands, sideBendBudget, backEdgeIds, withoutLane }) {
  const allProcesses = lc.pools ? lc.pools : [lc];
  // poolOrder: 'auto' (default) orders participants so that the ones exchanging
  // messages sit next to each other; 'declared' keeps the input order.
  const poolOrder = opts.poolOrder ?? CFG.layout?.poolOrder ?? 'auto';

  const { elkWrapping, cycleBreaking, layerSpacing } = opts;
  const reserveAttachedSpace = opts.reserveAttachedSpace === true;
  const allNodes = allProcesses.flatMap(p => flattenProcessNodes(p.nodes));
  let lowered = false;
  const layOut = async (containerRoom) => {
    for (const n of withoutLane) delete n.lane;
    const graph = logicCoreToElk(lc,
      { elkWrapping, poolOrder, cycleBreaking, layerSpacing, reserveAttachedSpace, containerRoom, shareBands });
    lowered ||= graph._sharedBands === true;
    const elkResult = await runElkLayout(graph);
    return { elkResult, coordMap: buildCoordinateMap(elkResult, lc, { relaid: containerRoom !== undefined }) };
  };
  const artifacts = new Set(allNodes.filter(n => isArtifact(n.type)).map(n => n.id));
  const artifactErrors = (map) => checkDiagramIntegrity(map, lc).issues
    .filter(({ code, elements }) => (code === 'DI03' || code === 'DI06') && artifacts.has(elements[0])).length;
  let { elkResult, coordMap } = await layOut();
  // ELK does not know the artifacts, so one centred under a step near the border of an expanded
  // subprocess can reach beyond it (DI06). Only then: lay the diagram out again with the missing room in
  // that subprocess. One more run is the rule; a second one where the band turns out to be taken.
  let room = artifactRoom(coordMap.coords, lc);
  let best = { room: undefined, errors: room ? artifactErrors(coordMap) : 0 };
  let last = best;
  for (let run = 0; room && run < MAX_ROOM_RUNS; run++) {
    ({ elkResult, coordMap } = await layOut(room));
    last = { room, errors: artifactErrors(coordMap) };
    if (last.errors < best.errors) best = last;
    room = artifactRoom(coordMap.coords, lc, room);
  }
  // More room must not leave more errors than there were: then the better run counts, once more.
  if (last !== best) ({ elkResult, coordMap } = await layOut(best.room));
  const layoutInfos = elkResult.layoutInfos ?? [];

  // Edge simplification: collapse ELK's layer-column jogs into clean L-shapes
  // where node-bbox collision allows it — never an L that would lie on an
  // endpoint's outline (#52). Reduces cross-lane zigzag.
  // flattenProcessEdges, not proc.edges: a subprocess child's edges must reach
  // simplifyAllEdges/repairCrossings too, or a nested crossing is invisible to
  // both passes (see the coordinates.js §5.0- comment for the same pattern).
  const allEdges = allProcesses.flatMap(p => flattenProcessEdges(p));
  // Associations are already clipped to both shapes (coordinates.js §5.4) and
  // must not be simplified — clearance here is checked against nodes only.
  const skipSimplify = new Set((lc.associations || []).map(a => a.id));
  const elkRoutes = coordMap.edgeCoords;
  coordMap.edgeCoords = simplifyAllEdges(elkRoutes, coordMap.coords, allEdges, skipSimplify);
  // Lane separators a refreshed label must not lie across; re-derived once compaction moves them.
  let laneLines = innerLaneLines(coordMap, lc);
  refreshMovedLabels(coordMap, allEdges, elkRoutes, laneLines);

  // Crossing repair: the routes coordinates.js deletes and rebuilds (§5.0a,
  // §5.2, §5.0e, §5.5) pick their axis by |dy| > |dx| alone, so they can cross
  // an edge that ELK had routed around. Runs after simplifyAllEdges because
  // that pass rewrites routes too. A no-op unless a crossing actually exists.
  // Sequence flows through a foreign shape (#91): the stuck-end pass re-routes them too — see
  // reclipStuckEnds' `foreignShapes`. On by default (config.json -> layout.foreignShapeRepair); per
  // call `foreignShapeRepair`, CLI --no-foreign-shape-repair / --foreign-shape-repair.
  const foreignShapes = opts.foreignShapeRepair ?? (CFG.layout?.foreignShapeRepair === true);
  const maxGridPoints = CFG.layout?.orthogonalRouterMaxGridPoints;
  const repairOpts = {
    maxPasses: CFG.layout?.crossingRepairMaxPasses ?? 2,
    orthogonalRouter: CFG.layout?.orthogonalRouterEnabled !== false,
    orthogonalRouterMaxGridPoints: maxGridPoints,
  };
  if (CFG.layout?.crossingRepair !== false) {
    // #52 guard: a new route must not cost a crossing the pre-#52 routes did not have — see
    // guardAgainstLegacy. Reverts single edges only; a no-op unless the count went up.
    if (CFG.layout?.crossingGuard !== false) {
      const legacyRoutes = simplifyAllEdges(elkRoutes, coordMap.coords, allEdges, skipSimplify, { legacy: true });
      const preGuard = coordMap.edgeCoords;
      coordMap.edgeCoords = guardAgainstLegacy(preGuard, legacyRoutes, coordMap.coords,
        allEdges, skipSimplify, repairOpts).routes;
      // A reverted edge has its legacy route now; its label must follow it.
      refreshMovedLabels(coordMap, allEdges, preGuard, laneLines);
    }
    const beforeRepair = coordMap.edgeCoords;
    coordMap.edgeCoords = repairCrossings(beforeRepair, coordMap.coords, allEdges, skipSimplify, repairOpts);
    // Labels were placed on the pre-repair geometry (coordinates.js §5.6).
    // Refresh only the ones whose route actually moved — repairCrossings keeps
    // the original array reference for everything it left alone.
    if (coordMap.edgeCoords !== beforeRepair) {
      refreshMovedLabels(coordMap, allEdges, beforeRepair, laneLines);
    }
  }

  // Stuck ends: an edge that still ends along an outline or runs through its
  // own source/target after simplification and repair may move an endpoint to another side's
  // midpoint — see reclipStuckEnds. A boundary event's endpoint never moves: its place on the host
  // is placeBoundaryEvents' contract.
  if (CFG.layout?.endpointReclip !== false) {
    const reclipOpts = { ...reclipOptionsFor(allProcesses.flatMap(p => flattenProcessNodes(p.nodes || []))), foreignShapes, maxGridPoints };
    const beforeReclip = coordMap.edgeCoords;
    coordMap.edgeCoords = reclipStuckEnds(beforeReclip, coordMap.coords, allEdges, skipSimplify, reclipOpts);
    refreshMovedLabels(coordMap, allEdges, beforeReclip, laneLines);
  }

  // Visual Refinement (post-layout coordinate transforms)
  if (refine.laneCompaction) {
    const preCompaction = idMap(structuredClone(coordMap.edgeCoords));
    // bpmn-js wraps a lane label against the lane height, so a lane compacted below its
    // longest word shows that word broken mid-word in bpmn.io and Camunda Modeler.
    const laneNameOf = new Map(allProcesses.flatMap(p => p.lanes || []).map(l => [l.id, l.name]));
    compactLanes(coordMap, lc, {
      minLaneHeight: CFG.visualRefinement?.minLaneHeight ?? 80,
      minLaneHeightFor: CFG.visualRefinement?.laneLabelFloor === false ? undefined : (id) => laneLabelFloor(laneNameOf.get(id)),
    });
    laneLines = innerLaneLines(coordMap, lc);
    // compactLanes moves route points in place and shifts each label on its own, so a route whose
    // points land in different lanes ends up with its label off its leg — or across it. The
    // routes are the same arrays, so the reference test cannot see them: refresh every label.
    refreshMovedLabels(coordMap, allEdges, idMap(), laneLines);
    // compactLanes moves waypoints but never re-routes: re-run the routing chain for the flows it
    // bent and keep their legs off the lane separators (rerouteAfterCompaction), then the stuck-end
    // pass again — both on the compacted geometry. Message flows are routed later, as always.
    const beforeReroute = coordMap.edgeCoords;
    coordMap.edgeCoords = rerouteAfterCompaction(beforeReroute, preCompaction, coordMap.coords, allEdges, skipSimplify, {
      laneLines,
      laneLineClearance: CFG.visualRefinement?.laneLineClearance ?? 10,
      guard: CFG.layout?.crossingRepair !== false && CFG.layout?.crossingGuard !== false,
      repair: CFG.layout?.crossingRepair !== false,
      repairOpts,
    });
    if (CFG.layout?.endpointReclip !== false) {
      const reclipOpts = { ...reclipOptionsFor(allProcesses.flatMap(p => flattenProcessNodes(p.nodes || []))), foreignShapes, maxGridPoints };
      coordMap.edgeCoords = reclipStuckEnds(coordMap.edgeCoords, coordMap.coords, allEdges, skipSimplify, reclipOpts);
    }
    refreshMovedLabels(coordMap, allEdges, beforeReroute, laneLines);
  }

  // Check the final lane geometry after compaction before aligning any plain chains.
  if (opts.sameLaneChainAlign === true) {
    const beforeAlign = coordMap.edgeCoords;
    coordMap.edgeCoords = alignSameLaneChains(coordMap, lc);
    if (coordMap.edgeCoords !== beforeAlign) {
      refreshMovedLabels(coordMap, allEdges, beforeAlign, laneLines, { avoidOtherRoutes: true });
    }
  }

  // Node labels follow their node: buildCoordinateMap placed them, lane compaction may have moved
  // nodes since. Re-derived here, after the last pass that moves a node and before anything
  // reads them (the bend rule; routeMessageFlows moves no node), rather than shifted pass by pass —
  // placeNodeLabels is a pure function of the final node boxes, so re-deriving cannot drift from them.
  coordMap.nodeLabels = placeNodeLabels(coordMap.coords, lc);

  // Bend rule (bend-rule.js): fewest bends, then enter activities and events from the left. After
  // every pass that moves a shape or a route, so it judges the final geometry and nothing re-routes
  // its choice; before edge-label repair and routeMessageFlows. On by default (config.json ->
  // layout.bendRule); per call `bendRule`, CLI --no-bend-rule / --bend-rule.
  // One memo for both runs of the rule (this one and the rerun after snapGatewayTips): the rerun
  // searches again only the flows the snap moved and those near them (bend-rule.js, applyBendRule).
  const bendMemo = {};
  // The budget counts from the bends before the first run, for both runs. The rule always gets the
  // budget of this call, 0 included: left out, it would read the configured one again and an explicit
  // 0 would not switch a project-wide budget off.
  const bendRuleOpts = { edges: allEdges, skipIds: skipSimplify, memo: bendMemo, limits: { sideBendBudget }, ...(sideBendBudget > 0 && {
    backEdgeIds,
    baseBends: new Map(allEdges.map((e) => [e.id, bendCount(coordMap.edgeCoords[e.id] ?? [])])),
  }) };
  if (opts.bendRule ?? (CFG.layout?.bendRule === true)) {
    const beforeBend = coordMap.edgeCoords;
    coordMap.edgeCoords = applyBendRule(coordMap, lc, bendRuleOpts);
    refreshMovedLabels(coordMap, allEdges, beforeBend, laneLines, { avoidOtherRoutes: true });
  }

  // Gateway tips (snapGatewayTips): every sequence flow of a gateway docks on a vertex of the
  // diamond, one flow per vertex — ELK spreads two flows of one side over that side and §5.1 clips
  // them onto the facet. After the bend rule, so it judges the routes as they will be drawn. Two
  // passes still move a route afterwards: the rerun of that rule below, which keeps one flow per
  // vertex, and the repair of flows with a finding left (repairRemainingFlowDefects), which docks on
  // a vertex too but may share it with another flow. Before edge-label repair, which then sees the
  // final routes. On by default (config.json -> layout.gatewayTips); per call `gatewayTips`
  // (runPipeline only).
  if (opts.gatewayTips ?? (CFG.layout?.gatewayTips !== false)) {
    const { shapeOf, isFlowNode } = reclipOptionsFor(allProcesses.flatMap(p => flattenProcessNodes(p.nodes || [])));
    const beforeTips = coordMap.edgeCoords;
    coordMap.edgeCoords = snapGatewayTips(beforeTips, coordMap.coords, allEdges, skipSimplify, { shapeOf, isFlowNode });
    if (coordMap.edgeCoords !== beforeTips) {
      refreshMovedLabels(coordMap, allEdges, beforeTips, laneLines, { avoidOtherRoutes: true });
      // A route moved onto a vertex can now run through the label of a flow that stayed put (two
      // flows on one side, one moved to the vertex 12.5 px closer to the other): re-place that label.
      replaceLabelsUnderMovedRoutes(coordMap, allEdges, beforeTips, laneLines);
      // The bend rule once more on the new docks: a vertex can open a route with fewer bends, and the
      // final routes stay a fixed point of the rule. It keeps every vertex — a diamond's ports are
      // its vertices and the current end — and its shared-port guard lets no flow share more ports
      // than it does now.
      if (opts.bendRule ?? (CFG.layout?.bendRule === true)) {
        const beforeBend = coordMap.edgeCoords;
        coordMap.edgeCoords = applyBendRule(coordMap, lc, bendRuleOpts);
        refreshMovedLabels(coordMap, allEdges, beforeBend, laneLines, { avoidOtherRoutes: true });
      }
    }
  }

  // Flows that still have a DI08, DI09 or DI11 finding now that every pass had its turn
  // (repairRemainingFlowDefects): a second search with artifacts as a cost instead of an obstacle.
  // Here and not in reclipStuckEnds, because the passes in between still clear findings; no pass
  // after it moves a sequence flow against the shapes. Judged by di-check's own measure, so a diagram
  // without such a finding is left exactly as it is. Part of layout.foreignShapeRepair, and like the
  // first search off with layout.endpointReclip: false, because it moves ends too.
  // With reserveAttachedSpace it also takes the boundary flows drawn along their host's edge, which no
  // DI code reports: below the host there is room for them then.
  if (foreignShapes && CFG.layout?.endpointReclip !== false) {
    const defects = sequenceFlowDefects(lc, coordMap, { alongOutlineMinPx: CFG.layout?.alongOutlineMinPx });
    const beforeRemaining = coordMap.edgeCoords;
    coordMap.edgeCoords = repairRemainingFlowDefects(beforeRemaining, coordMap.coords, allEdges, skipSimplify,
      { ...reclipOptionsFor(allProcesses.flatMap(p => flattenProcessNodes(p.nodes || []))), defects, maxGridPoints,
        hostRuns: reserveAttachedSpace, pools: Object.values(coordMap.poolCoords) });
    if (coordMap.edgeCoords !== beforeRemaining) {
      refreshMovedLabels(coordMap, allEdges, beforeRemaining, laneLines, { avoidOtherRoutes: true });
      replaceLabelsUnderMovedRoutes(coordMap, allEdges, beforeRemaining, laneLines);
    }
  }
  // With reserveAttachedSpace ELK docks flows on a box that is longer than the shape, and the clip onto
  // the shape (coordinates.js §5.1) leaves some of them at its lower corners: move those along the side, and
  // part a flow in and a flow out that dock on one point.
  if (reserveAttachedSpace) {
    const nodeOpts = reclipOptionsFor(allProcesses.flatMap(p => flattenProcessNodes(p.nodes || [])));
    const beforeCentring = coordMap.edgeCoords;
    coordMap.edgeCoords = centreCornerDocks(beforeCentring, coordMap.coords, allEdges, skipSimplify, nodeOpts);
    if (coordMap.edgeCoords !== beforeCentring) {
      refreshMovedLabels(coordMap, allEdges, beforeCentring, laneLines, { avoidOtherRoutes: true });
      replaceLabelsUnderMovedRoutes(coordMap, allEdges, beforeCentring, laneLines);
    }
  }
  // Of the message flows, routed below: see there.
  const routeOpts = { alignParticipantPorts: opts.alignParticipantPorts ?? (CFG.layout?.alignParticipantPorts !== false) };
  if (refine.edgeLabelCollisionRepair) {
    repairEdgeLabels(coordMap, {
      maxShift: CFG.visualRefinement?.edgeLabelMaxShift ?? 25,
      laneLines,
      frames: new Set(allNodes.filter(n => n.isExpanded || n.type === 'group').map(n => n.id)),
      laterRoutes: messageRoutesAhead(coordMap, lc, routeOpts),
    });
  }

  // Message flows LAST: their horizontal leg has to sit in the gap between two
  // participants, so every pass that can still move a participant must be done.
  // layout.alignParticipantPorts (on by default): a flow to or from a participant docks level with
  // its other end instead of at the middle of the participant's band; `false` (option, view
  // `centered-ports` or config.json) gives the middle docking back.
  routeMessageFlows(coordMap, lc, routeOpts);

  // Message-flow label repair (repairMessageFlowLabels, #88): routeMessageFlows placed each label
  // without the ones after it, and the edge-label repair above ran before any message flow existed.
  // A label that overlaps a route, a shape, a node or edge label, a participant header or crosses a
  // lane separator moves beside one of its own segments. Labels only — every route is final here.
  // BEFORE node-label avoidance, so edge labels are settled when node labels choose: that pass treats
  // every edge label as an obstacle and never moves one, and this one treats every node label as one
  // and never moves one — neither can undo the other, and a node label moved afterwards lands only
  // on a spot clear of the repaired boxes. On by default (config.json ->
  // layout.messageFlowLabelRepair); per call `messageFlowLabelRepair`.
  if (opts.messageFlowLabelRepair ?? (CFG.layout?.messageFlowLabelRepair === true)) {
    coordMap.edgeLabels = repairMessageFlowLabels(coordMap, lc);
    // A label no spot beside its flow can take, because the gap between two participants is too
    // narrow: grow that gap (participants below move down rigidly), route message flows again and
    // repair again — inside growParticipantGapsForLabels, so message flows still follow the last
    // pass that moves a participant. Kept only where it clears the label.
    growParticipantGapsForLabels(coordMap, lc, routeOpts);
  }

  // Node labels away from flows (placeNodeLabelsAvoidingFlows): an event's or a gateway's label
  // leaves the bottom when a flow leaves or enters the node there. After routeMessageFlows on
  // purpose — a message flow's port is only known now — and that keeps "message flows last": a
  // label box is not route geometry, and from here on only the two renderers read node labels.
  // On by default (config.json -> layout.nodeLabelsAvoidFlows); per call `nodeLabelsAvoidFlows`,
  // CLI --no-label-avoidance / --label-avoidance.
  if (opts.nodeLabelsAvoidFlows ?? (CFG.layout?.nodeLabelsAvoidFlows === true)) {
    coordMap.nodeLabels = placeNodeLabelsAvoidingFlows(coordMap, lc);
  }

  return { coordMap, layoutInfos, lowered };
}
