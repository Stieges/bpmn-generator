/**
 * BPMN Coordinates — ELK Result → Coordinate Maps + Edge Clipping
 * Translates raw ELK layout output into absolute coordinates for rendering.
 */

import { isEvent, isGateway, isBoundaryEvent, isArtifact } from './types.js';
import { taskMarkerSpans } from './icons.js';
import { SHAPE, LANE_HEADER_W, LANE_PADDING, LABEL_DISTANCE, EXTERNAL_LABEL_H, POOL_GAP, MESSAGE_FLOW_FAN, ARTIFACT_GAP } from './constants.js';
import { CFG } from '../shared/utils.js';
import { identifyHappyPathNodes, resolveLaneId, assignEdgeIds, flattenLanes, hasNestedLanes, backEdgeIdsOf } from './topology.js';
import { clipStraight, segmentEntersBox, boxOverlap, LABEL_CROSS_DEPTH_PX } from '../shared/geometry.js';
import { layoutText, lineWidth } from '../shared/text-layout.js';
import { idMap } from '../shared/id-map.js';

/**
 * Public entry: fills MISSING edge ids on the caller's object (in place, idempotent, deterministic via
 * `assignEdgeIds`); `runPipeline` instead works on a copy. `relaid`: this is the second layout of a
 * diagram whose artifacts did not fit (artifactRoom), see placeArtifacts.
 */
function buildCoordinateMap(elkResult, lc, { relaid = false } = {}) {
  // Public entry: complete any id-less edge so geometry, XML and SVG all key on the same id (#64).
  assignEdgeIds(lc);
  const coords     = idMap();
  const laneCoords = idMap();
  const poolCoords = idMap();
  const edgeCoords = idMap();

  const allProcesses = lc.pools ? lc.pools : [lc];
  const allCollapsedPools = lc.collapsedPools || [];
  const allLaneIds = new Set();
  const allPoolIds = new Set();
  for (const p of allProcesses) {
    allPoolIds.add(p.id);
    for (const l of (p.lanes || [])) allLaneIds.add(l.id);
  }
  for (const cp of allCollapsedPools) allPoolIds.add(cp.id);

  // containerId → the band at the bottom of an expanded subprocess that layout.js kept free for
  // the artifacts it declares (see artifactReserveHeight there). placeArtifacts fills it.
  const artifactBands = idMap();
  // Steps whose ELK box is wider or longer than their shape (data references and reserved space,
  // layout.js `_dataPadX`, `_reserveBottom`): ELK ends their flows on the box, so §5.1 clips them onto
  // the shape at any depth.
  const dataPadded = new Set();

  const collectNodes = (node, offX = 0, offY = 0) => {
    const ax = (node.x || 0) + offX;
    const ay = (node.y || 0) + offY;

    if (node.id === 'collaboration' || node.id === 'root') {
      for (const c of node.children || []) collectNodes(c, ax, ay);
      for (const e of node.edges   || []) collectEdge(e, ax, ay);
      return;
    }

    if (allPoolIds.has(node.id)) {
      poolCoords[node.id] = { x: ax, y: ay, w: node.width, h: node.height, laneHeaderWidth: LANE_HEADER_W };
      for (const c of node.children || []) collectNodes(c, ax, ay);
      for (const e of node.edges   || []) collectEdge(e, ax, ay);
      return;
    }

    if (node.id === 'pool') {
      poolCoords['_singlePool'] = { x: ax, y: ay, w: node.width, h: node.height, laneHeaderWidth: LANE_HEADER_W };
      for (const c of node.children || []) collectNodes(c, ax, ay);
      for (const e of node.edges   || []) collectEdge(e, ax, ay);
      return;
    }

    if (allLaneIds.has(node.id)) {
      laneCoords[node.id] = { x: ax, y: ay, w: node.width, h: node.height };
      for (const c of node.children || []) collectNodes(c, ax, ay);
      for (const e of node.edges   || []) collectEdge(e, ax, ay);
      return;
    }

    // Regular node — use actual shape dimensions, not ELK dimensions
    // Exception: expanded subprocesses use ELK-computed dimensions
    // (ELK sizes compound nodes to encompass their children)
    // `_reserveBottom` (layout.js reserveAttachedSpace): the part of the box below the shape that is
    // kept for what hangs there; the shape sits above it, and its flows are clipped onto the shape.
    const reserved = node._reserveBottom || 0;
    if (reserved > 0) dataPadded.add(node.id);
    if (node._isExpanded) {
      coords[node.id] = { x: ax, y: ay, w: node.width, h: node.height - reserved };
      // 20 = the container's left/right/bottom ELK padding in layout.js, outside the band.
      artifactBands[node.id] = {
        x: ax + 20, y: ay + node.height - reserved - 20 - node._artifactReserve,
        w: node.width - 40, h: node._artifactReserve,
      };
    } else {
      const shapeH = node._shapeH || node.height;
      const lcNode = findNodeInAllProcesses(node.id, allProcesses);
      // The fallback also serves children two or more subprocesses deep, which the lookup does not reach.
      // `_shapeW` (layout.js): the shape's own width, where the box may be wider.
      const specSz = SHAPE[lcNode?.type] || { w: node._shapeW ?? node.width, h: shapeH };
      // Vertical center alignment: ELK centers BBOX centers, but bboxes for
      // nodes with external labels include label-height padding below the shape.
      // Result: the shape sits at the TOP of its bbox, so an event's shape-center
      // is above a task's shape-center in the same row by EXTERNAL_LABEL_H/2.
      // Fix: shift the shape down by half the label-height padding so the
      // shape-center coincides with the bbox-center, which is what ELK aligns.
      const bboxH = node.height - reserved;
      const yOffset = Math.max(0, (bboxH - specSz.h) / 2);
      // A step with data references has an ELK box as wide as their row (layout.js): the shape sits
      // in its middle, `_dataPadX` from the box's left edge.
      coords[node.id] = { x: ax + (node._dataPadX || 0), y: ay + yOffset, w: specSz.w, h: specSz.h };
      if (node._dataPadX) dataPadded.add(node.id);
    }

    for (const c of node.children || []) collectNodes(c, ax, ay);
    for (const e of node.edges   || []) collectEdge(e, ax, ay);
  };

  const collectEdge = (edge, offX = 0, offY = 0) => {
    const pts = [];
    for (const sec of edge.sections || []) {
      pts.push({ x: sec.startPoint.x + offX, y: sec.startPoint.y + offY });
      for (const bp of sec.bendPoints || []) pts.push({ x: bp.x + offX, y: bp.y + offY });
      pts.push({ x: sec.endPoint.x + offX, y: sec.endPoint.y + offY });
    }
    edgeCoords[edge.id] = pts;
  };

  collectNodes(elkResult);

  // §5.0-  Place everything ELK does not lay out.
  //
  //        ELK is a producer, not the geometry contract: its vocabulary is nodes
  //        and edges, BPMN's is larger. Boundary events ("attached to the border
  //        of") and artifacts (annotative — must not displace the flow) are
  //        therefore filtered out of the ELK graph in layout.js. Filtering them
  //        out is right; what was missing is putting them back. Without this,
  //        an element ends up semantically in the XML but without any DI, i.e.
  //        invisible in every BPMN tool.
  const boundaryHosts = placeBoundaryEvents(coords, allProcesses);
  placeArtifacts(coords, allProcesses, lc, artifactBands, relaid);
  growLanelessPools(coords, poolCoords, allProcesses);

  //        Their sequence flows were routed by ELK from the HOST, so the stored
  //        route starts at the wrong shape and keeps a backtracking bend.
  //        Drop it — §5.2 re-routes them cleanly from the boundary event.
  //        flattenProcessEdges, not proc.edges: a boundary event inside an
  //        expanded subprocess is just as attached to its host, and walking only
  //        the top level left those flows starting at the host shape.
  if (boundaryHosts.size > 0) {
    for (const proc of allProcesses) {
      for (const e of flattenProcessEdges(proc)) {
        if (boundaryHosts.has(e.source)) delete edgeCoords[e.id];
      }
    }
  }

  // §5.0  Compute lane bounds from node positions (flat layout approach)
  //       Since we use ELK partitioning, nodes are direct children of the pool.
  //       Lane bounds are computed by grouping nodes by their lane assignment
  //       and calculating the bounding box + padding for each group.
  for (const proc of allProcesses) {
    const lanes = proc.lanes || [];
    if (lanes.length === 0) continue;
    const procNodes = proc.nodes || [];

    // Flat lanes: every lane is a band, kept in laneCoords from the start. Nested lanes (some lane
    // has `children`): the bands are the leaf lanes in depth-first order, and a parent lane that
    // holds nodes of its own contributes an implicit first band under its own id, ahead of its
    // children. Those bands are measured and stacked in `bandCoords`; laneCoords is filled from
    // them below, once they are stacked — a parent's rectangle is the union of its bands.
    const nested = hasNestedLanes(proc);
    const bandCoords = nested ? idMap() : laneCoords;
    let bandLanes = lanes;
    if (nested) {
      const withOwnNodes = new Set(procNodes.filter(n => coords[n.id]).map(n => laneOfNode(n, proc)));
      const bandsOf = (ls) => ls.flatMap(l => (l.children?.length
        ? [...(withOwnNodes.has(l.id) ? [l] : []), ...bandsOf(l.children)]
        : [l]));
      bandLanes = bandsOf(lanes);
    }

    // Group nodes by lane
    const laneNodeGroups = idMap();
    for (const lane of bandLanes) laneNodeGroups[lane.id] = [];
    for (const n of procNodes) {
      const laneId = laneOfNode(n, proc);
      if (laneId && laneNodeGroups[laneId] && coords[n.id]) {
        laneNodeGroups[laneId].push(coords[n.id]);
      }
    }

    // Find the pool bounding box for x/width reference
    const poolC = poolCoords[proc.id] || poolCoords['_singlePool'];
    const poolX = poolC ? poolC.x : 0;
    const poolW = poolC ? poolC.w : Math.max(...Object.values(coords).map(c => c.x + c.w)) + LANE_PADDING;

    // Compute lane bounds from node positions
    for (const lane of bandLanes) {
      const nodeCoords = laneNodeGroups[lane.id];
      if (nodeCoords.length === 0) {
        // Empty lane — give it minimum height
        bandCoords[lane.id] = { x: poolX + LANE_HEADER_W, y: 0, w: poolW - LANE_HEADER_W, h: 60 };
        continue;
      }
      const minY = Math.min(...nodeCoords.map(c => c.y)) - LANE_PADDING;
      const maxY = Math.max(...nodeCoords.map(c => c.y + c.h)) + LANE_PADDING + EXTERNAL_LABEL_H;

      bandCoords[lane.id] = {
        x: poolX + LANE_HEADER_W,
        y: minY,
        w: poolW - LANE_HEADER_W,
        h: maxY - minY,
      };
    }

    // §5.0a  Stack the lane bands in the process's own lane order.
    //
    //        ELK lays out the flow (x = layers) but knows nothing about lanes:
    //        their y comes from where ELK happened to put the nodes. Left alone,
    //        the bands would appear in an arbitrary order and could overlap.
    //        So we take the vertical axis into our own hands: bands are stacked
    //        top-down in the declared order (topology.js has already sorted
    //        `proc.lanes` by flow), each node moves with its band, and only the
    //        edges whose two ends moved differently lose their ELK route — §5.2
    //        re-routes exactly those.
    const laneOrder = bandLanes.map(l => l.id).filter(id => bandCoords[id]);
    const laneDelta = idMap();
    let cursorY = Math.min(...laneOrder.map(id => bandCoords[id].y));

    for (const laneId of laneOrder) {
      const band = bandCoords[laneId];
      const delta = cursorY - band.y;
      laneDelta[laneId] = delta;
      if (delta !== 0) {
        band.y += delta;
        for (const n of procNodes) {
          if (laneOfNode(n, proc) !== laneId) continue;
          // An expanded subprocess carries its children and their edges with it:
          // collectNodes gave them their own ABSOLUTE entries, so moving only the
          // parent box would leave the children behind — a whole lane band away.
          for (const inner of flattenProcessNodes([n])) {
            if (coords[inner.id]) coords[inner.id].y += delta;
          }
          for (const inner of flattenProcessEdges(n)) {
            for (const p of (edgeCoords[inner.id] || [])) p.y += delta;
          }
        }
      }
      cursorY = band.y + band.h;
    }

    for (const e of (proc.edges || [])) {
      const pts = edgeCoords[e.id];
      if (!pts) continue;
      const srcNode = procNodes.find(n => n.id === e.source);
      const tgtNode = procNodes.find(n => n.id === e.target);
      const ds = laneDelta[laneOfNode(srcNode, proc)] ?? 0;
      const dt = laneDelta[laneOfNode(tgtNode, proc)] ?? 0;
      if (ds === dt) {
        if (ds !== 0) for (const p of pts) p.y += ds;
      } else {
        delete edgeCoords[e.id];   // geometry no longer valid — §5.2 re-routes
      }
    }

    // Nested lanes: every lane of the tree gets its rectangle from the stacked bands — a leaf lane
    // its band, a parent the union of its own implicit band and its children. The implicit band
    // has no laneCoords entry of its own: it is the part of the parent above its first child.
    if (nested) {
      const place = (ls) => {
        for (const l of ls) {
          if (!l.children?.length) { laneCoords[l.id] = bandCoords[l.id]; continue; }
          place(l.children);
          const parts = [bandCoords[l.id], ...l.children.map(ch => laneCoords[ch.id])].filter(Boolean);
          const y = Math.min(...parts.map(b => b.y));
          laneCoords[l.id] = { x: parts[0].x, y, w: parts[0].w, h: Math.max(...parts.map(b => b.y + b.h)) - y };
        }
      };
      place(lanes);
    }

    // Equalize all lane widths (top-level lanes; child lanes are inset from them below)
    const allLcs = lanes.map(l => laneCoords[l.id]).filter(Boolean);
    if (allLcs.length > 0) {
      const maxW = Math.max(...allLcs.map(l => l.w));
      const minX = Math.min(...allLcs.map(l => l.x));
      for (const lc_ of allLcs) {
        lc_.x = minX;
        lc_.w = maxW;
      }

      // Recalculate pool bounds from lane bounds
      const poolKey = proc.id;
      const pc = poolCoords[poolKey] || poolCoords['_singlePool'];
      if (pc) {
        pc.x = minX - LANE_HEADER_W;
        pc.y = Math.min(...allLcs.map(l => l.y));
        pc.w = maxW + LANE_HEADER_W;
        pc.h = Math.max(...allLcs.map(l => l.y + l.h)) - pc.y;
      }
    }
    if (nested) insetChildLanes(lanes, laneCoords);
  }

  // §5.0b  Equalize pool widths across entire collaboration (BPMN convention)
  const allPoolCoordValues = Object.values(poolCoords);
  if (allPoolCoordValues.length > 1) {
    const maxPoolW = Math.max(...allPoolCoordValues.map(p => p.w));
    const minPoolX = Math.min(...allPoolCoordValues.map(p => p.x));
    for (const pc of allPoolCoordValues) {
      pc.x = minPoolX;
      pc.w = maxPoolW;
    }
    // Also extend lanes to match pool width
    for (const lc_ of Object.values(laneCoords)) {
      lc_.w = maxPoolW - LANE_HEADER_W;
    }
    // That width is a top-level lane's: child lanes take their inset per level again.
    for (const proc of allProcesses) {
      if (hasNestedLanes(proc)) insetChildLanes(proc.lanes, laneCoords);
    }
  }

  widenPoolsForArtifacts(coords, poolCoords, laneCoords, allProcesses);

  // §5.0b2  Re-stack all participants vertically, using their FINAL heights.
  //         layout.js already stacks them, but §5.0 recomputes pool bounds from
  //         the node positions and a pool can end up taller than the height ELK
  //         reserved for it — the next pool would then overlap it.  Restacking
  //         here, after every height has settled, is what makes the result
  //         collision-free for any number of participants.  Expanded pools keep
  //         their declared order, black-box participants go below them.
  const byId = new Map([
    ...allProcesses.map(p => [p.id, { id: p.id, proc: p }]),
    ...allCollapsedPools.map(cp => [cp.id, { id: cp.id, proc: null }]),
  ]);
  // Order from topology.js: partners adjacent, expanded and black-box
  // participants interleaved. Falls back to declaration order.
  const participantOrder = (lc._participantOrder ?? [...byId.keys()])
    .map(id => byId.get(id))
    .filter(e => e && poolCoords[e.id]);

  if (participantOrder.length > 1) {
    const shiftParticipant = (entry, delta) => {
      if (!delta) return;
      poolCoords[entry.id].y += delta;
      if (!entry.proc) return;   // black box has no content
      for (const lane of flattenLanes(entry.proc.lanes)) {
        if (laneCoords[lane.id]) laneCoords[lane.id].y += delta;
      }
      for (const n of flattenProcessNodes(entry.proc.nodes)) {
        if (coords[n.id]) coords[n.id].y += delta;
      }
      for (const e of flattenProcessEdges(entry.proc)) {
        for (const p of (edgeCoords[e.id] || [])) p.y += delta;
      }
    };

    let nextY = poolCoords[participantOrder[0].id].y;
    for (const entry of participantOrder) {
      const pc = poolCoords[entry.id];
      shiftParticipant(entry, nextY - pc.y);
      nextY = pc.y + pc.h + POOL_GAP;
    }
  }

  // §5.0c  Happy-Path Y-Leveling (align happy-path nodes to median Y per lane)
  if (CFG.layout?.happyPathLeveling) {
    for (const proc of allProcesses) {
      const happyIds = identifyHappyPathNodes(proc.nodes || [], proc.edges || []);
      if (happyIds.size === 0) continue;
      const lanes = proc.lanes || [];
      if (lanes.length > 0) {
        for (const lane of flattenLanes(lanes)) {
          const laneHappyNodes = (proc.nodes || [])
            .filter(n => n.lane === lane.id && happyIds.has(n.id))
            .map(n => n.id)
            .filter(id => coords[id]);
          if (laneHappyNodes.length < 2) continue;
          const ys = laneHappyNodes.map(id => coords[id].y + coords[id].h / 2);
          ys.sort((a, b) => a - b);
          const medianY = ys[Math.floor(ys.length / 2)];
          for (const id of laneHappyNodes) {
            coords[id].y = medianY - coords[id].h / 2;
          }
        }
      } else {
        const happyNodeIds = [...happyIds].filter(id => coords[id]);
        if (happyNodeIds.length >= 2) {
          const ys = happyNodeIds.map(id => coords[id].y + coords[id].h / 2);
          ys.sort((a, b) => a - b);
          const medianY = ys[Math.floor(ys.length / 2)];
          for (const id of happyNodeIds) {
            coords[id].y = medianY - coords[id].h / 2;
          }
        }
      }
    }
  }

  // §5.0d  Fan-out alignment: when an exclusive gateway fans out to 3+ targets,
  //        snap those targets to the same x-column, and their direct successors
  //        (typically end events) to a second aligned x-column.
  //        This prevents ELK's slight horizontal offsets on parallel branches.
  //        Only the branch HEADS are parallel: a target that another target leads to
  //        (without passing the gateway again) lies further down that branch — the join
  //        of a split whose branches have different lengths, with one flow straight from
  //        the gateway. Aligning it with the heads moved a head onto the join's column and
  //        the join, as the head's successor, onto the column of the task after it: the
  //        join was drawn hidden under that task (DI12). Such a target keeps ELK's place,
  //        and so does every node that is itself a target in the successor column.
  //        The step moves single boxes: children, boundary events and artifacts of a moved node would
  //        stay behind (DI06: the children outside their subprocess). A fan-out with such a node
  //        therefore keeps ELK's places. (Moving everything along was worse: a container then left its
  //        pool and nodes came to lie on foreign flows.)
  //        Branches of different lengths have their heads, or the steps behind them, in different ELK
  //        layers: one column for them can put a step on another one, past a step it leads to, or
  //        outside the pool. Such a fan-out keeps ELK's places as a whole (alignmentHarms).
  const carrying = carryingNodes(allProcesses, lc.associations);
  for (const proc of allProcesses) {
    const edges = proc.edges || [];
    const nodes = proc.nodes || [];
    const outgoing = idMap();
    for (const e of edges) (outgoing[e.source] ||= []).push(e.target);
    // Is `to` reachable from `from` without passing `gateway`? (Loops back to the gateway are not branches.)
    const reaches = (from, to, gateway) => {
      const seen = new Set([gateway, from]);
      const stack = [from];
      while (stack.length) {
        for (const next of outgoing[stack.pop()] || []) {
          if (next === to) return true;
          if (!seen.has(next)) { seen.add(next); stack.push(next); }
        }
      }
      return false;
    };

    for (const node of nodes) {
      if (node.type !== 'exclusiveGateway') continue;
      const all = (outgoing[node.id] || []).filter(id => coords[id]);
      if (all.length < 3) continue;
      const targets = all.filter(id => !all.some(other => other !== id && reaches(other, id, node.id)));
      if (targets.length < 2) continue;

      const succs = targets.flatMap(id => (outgoing[id] || []).filter(s => coords[s] && !all.includes(s)));
      if ([...targets, ...succs].some(id => carrying.has(id))) continue;

      // Targets to the rightmost target's x, their successors (end events) to a second column.
      const column = (ids) => {
        const x = Math.max(...ids.map(id => coords[id].x));
        return ids.map(id => [id, { ...coords[id], x }]);
      };
      const aligned = idMap(Object.fromEntries([...column(targets), ...(succs.length >= 2 ? column(succs) : [])]));
      if (alignmentHarms(aligned, coords, proc, poolCoords[proc.id] || poolCoords['_singlePool'])) continue;
      for (const [id, box] of Object.entries(aligned)) coords[id].x = box.x;
    }
  }

  // §5.0e  Edge route compaction: replace extreme ELK detour routes.
  //        ELK sometimes routes loop-back edges far outside pool bounds.
  //        Detect these and replace with simple orthogonal routes.
  for (const proc of allProcesses) {
    const procEdges = proc.edges || [];
    const poolC = poolCoords[proc.id] || poolCoords['_singlePool'];
    if (!poolC) continue;

    const margin = 120;
    const poolMinY = poolC.y - margin;
    const poolMaxY = poolC.y + poolC.h + margin;
    const poolMinX = poolC.x - margin;
    const poolMaxX = poolC.x + poolC.w + margin;

    for (const edge of procEdges) {
      const pts = edgeCoords[edge.id];
      if (!pts || pts.length < 3) continue;

      // Check if any waypoint is outside pool bounds + margin
      const hasDetour = pts.some(p =>
        p.y < poolMinY || p.y > poolMaxY || p.x < poolMinX || p.x > poolMaxX
      );
      if (!hasDetour) continue;

      const srcC = coords[edge.source];
      const tgtC = coords[edge.target];
      if (!srcC || !tgtC) continue;

      edgeCoords[edge.id] = orthogonalConnect(srcC, tgtC, {
        hostC: coords[boundaryHosts.get(edge.source)],
      });
    }
  }

  // §5.0f  Cross-lane edge deconfliction: detect overlapping horizontal segments
  //         of cross-lane edges and nudge them apart to reduce visual confusion.
  if (CFG.layout?.crossLaneDeconflict !== false) {
    // Build set of lane-id per node for cross-lane detection
    const nodeLane = idMap();
    for (const proc of allProcesses) {
      for (const lane of (proc.lanes || [])) {
        for (const nid of (lane.nodeIds || [])) nodeLane[nid] = lane.id;
        // Format A: node.lane
        for (const n of (proc.nodes || [])) {
          if (n.lane && !nodeLane[n.id]) nodeLane[n.id] = n.lane;
        }
      }
    }

    // Collect cross-lane edges that have orthogonal routes with horizontal segments
    const crossLaneEdges = [];
    for (const proc of allProcesses) {
      for (const edge of (proc.edges || [])) {
        const pts = edgeCoords[edge.id];
        if (!pts || pts.length < 3) continue;
        const srcLane = nodeLane[edge.source];
        const tgtLane = nodeLane[edge.target];
        if (!srcLane || !tgtLane || srcLane === tgtLane) continue;

        // Find horizontal segments (same Y)
        const hSegments = [];
        for (let i = 0; i < pts.length - 1; i++) {
          if (Math.abs(pts[i].y - pts[i + 1].y) < 1) {
            const minX = Math.min(pts[i].x, pts[i + 1].x);
            const maxX = Math.max(pts[i].x, pts[i + 1].x);
            hSegments.push({ y: pts[i].y, minX, maxX, ptIdx: i, edgeId: edge.id });
          }
        }
        if (hSegments.length) crossLaneEdges.push({ edge, hSegments });
      }
    }

    // Compare all pairs for overlap
    const nudgeOffset = 12;
    const nudged = new Set();
    for (let i = 0; i < crossLaneEdges.length; i++) {
      for (let j = i + 1; j < crossLaneEdges.length; j++) {
        for (const segA of crossLaneEdges[i].hSegments) {
          for (const segB of crossLaneEdges[j].hSegments) {
            // Overlapping Y within threshold and overlapping X range?
            if (Math.abs(segA.y - segB.y) < 8 &&
                segA.minX < segB.maxX && segA.maxX > segB.minX) {
              // Nudge the second edge's segment
              if (!nudged.has(segB.edgeId)) {
                const pts = edgeCoords[segB.edgeId];
                pts[segB.ptIdx].y += nudgeOffset;
                pts[segB.ptIdx + 1].y += nudgeOffset;
                nudged.add(segB.edgeId);
              }
            }
          }
        }
      }
    }
  }

  // §5.1  Orthogonal edge endpoint clipping
  //
  // ELK produces orthogonal routes (90° bends). We must preserve this when
  // clipping endpoints to the actual (smaller) shape boundaries.
  // Strategy: detect whether the first/last segment is horizontal or vertical,
  // then project the endpoint onto the shape boundary along that axis only.
  //
  const allProcessNodes = allProcesses.flatMap(p => p.nodes || []);
  // Flattened, so that §5.2 can also re-route a boundary flow nested inside an
  // expanded subprocess. Edges that already carry an ELK route are skipped
  // there, so widening this set is a no-op for everything except the routes
  // §5.0- just deleted.
  const allProcessEdges = allProcesses.flatMap(p => flattenProcessEdges(p));
  // A nested node is looked up only when its box was widened for data references: a nested 1.x
  // node's ELK box is its shape, and its flows were never clipped here.
  const paddedNode = (id) => (dataPadded.has(id) ? allProcesses.flatMap(p => flattenProcessNodes(p.nodes)).find(n => n.id === id) : undefined);
  for (const edge of allProcessEdges) {
    const eid = edge.id;
    const pts = edgeCoords[eid];
    if (!pts || pts.length < 2) continue;

    const srcCoord = coords[edge.source];
    const tgtCoord = coords[edge.target];
    const srcNode  = allProcessNodes.find(n => n.id === edge.source) ?? paddedNode(edge.source);
    const tgtNode  = allProcessNodes.find(n => n.id === edge.target) ?? paddedNode(edge.target);

    if (srcCoord && srcNode) {
      pts[0] = clipOrthogonal(srcCoord, srcNode.type, pts[0], pts[1], 'source');
    }
    if (tgtCoord && tgtNode) {
      const last = pts.length - 1;
      pts[last] = clipOrthogonal(tgtCoord, tgtNode.type, pts[last], pts[last - 1], 'target');
    }
  }

  // §5.2  Synthetic routing for edges without ELK routing data
  //        (cross-lane edges in rectpacking mode have no sections)
  for (const edge of allProcessEdges) {
    const eid = edge.id;
    const pts = edgeCoords[eid];
    if (pts && pts.length >= 2) continue;  // already routed

    const srcC = coords[edge.source];
    const tgtC = coords[edge.target];
    if (!srcC || !tgtC) continue;

    edgeCoords[eid] = orthogonalConnect(srcC, tgtC, {
      hostC: coords[boundaryHosts.get(edge.source)],
      // This section has always exited right and entered left, whatever the
      // direction — see orthogonalConnect's doc for why that is preserved.
      directionalHorizontal: false,
    });
  }

  // §5.3  Force orthogonal: any remaining diagonal segments get converted
  //        to horizontal-then-vertical (or vice versa) dog-legs.
  for (const eid of Object.keys(edgeCoords)) {
    const pts = edgeCoords[eid];
    if (!pts || pts.length < 2) continue;
    edgeCoords[eid] = enforceOrthogonal(pts);
  }

  // §5.4  Association routing.
  //       Associations connect an artifact to the element it annotates. ELK
  //       never saw either end (both are filtered out of the graph), so like
  //       message flows they used to be improvised at render time — by svg.js
  //       and bpmn-xml.js independently, both drawing centre-to-centre, which
  //       runs the line into the middle of both shapes. Here they get a route
  //       clipped to the shape borders, from the same source both renderers read.
  //       A step that reads and writes one data item (format 2.1, `_access`) has two links
  //       between the same two shapes: they get parallel routes (associationRoute).
  const dataPairs = dataLinkPairs(lc.associations);
  for (const assoc of (lc.associations || [])) {
    const s = coords[assoc.source];
    const t = coords[assoc.target];
    if (!s || !t) continue;
    edgeCoords[assoc.id] = associationRoute(assoc, coords, dataPairs);
  }

  // §5.5  Final zigzag cleanup: detect and replace routes that zigzag excessively.
  //        Runs AFTER clipping (§5.1) + orthogonal enforcement (§5.3) because those
  //        steps can introduce zigzags when ELK routes start far from the source node
  //        (common for cross-lane edges).
  //        Skip happy-path edges — ELK's layout for these is usually correct.
  //        Skip boundary flows too: leaving away from the host and coming back
  //        round is long with a wide Y-range by construction, which is exactly
  //        what the zigzag test looks for, so this section would undo the
  //        detour that keeps the flow out of its own host.
  for (const proc of allProcesses) {
    for (const edge of (proc.edges || [])) {
      if (edge.isHappyPath) continue;
      if (boundaryHosts.has(edge.source)) continue;

      const pts = edgeCoords[edge.id];
      if (!pts || pts.length < 3) continue;

      const srcC = coords[edge.source];
      const tgtC = coords[edge.target];
      if (!srcC || !tgtC) continue;

      const srcCx = srcC.x + srcC.w / 2;
      const srcCy = srcC.y + srcC.h / 2;
      const tgtCx = tgtC.x + tgtC.w / 2;
      const tgtCy = tgtC.y + tgtC.h / 2;

      // Criterion 1: route length vs direct Manhattan distance
      let routeLength = 0;
      for (let i = 1; i < pts.length; i++) {
        routeLength += Math.abs(pts[i].x - pts[i - 1].x) + Math.abs(pts[i].y - pts[i - 1].y);
      }
      const directDist = Math.abs(tgtCx - srcCx) + Math.abs(tgtCy - srcCy);

      // Criterion 2: Y-range exceedance
      const routeYs = pts.map(p => p.y);
      const routeYRange = Math.max(...routeYs) - Math.min(...routeYs);
      const nodeYRange = Math.abs(tgtCy - srcCy);

      const isZigzag =
        (directDist > 20 && routeLength > 3 * directDist) ||
        (routeYRange > nodeYRange + 200);

      if (!isZigzag) continue;

      edgeCoords[edge.id] = orthogonalConnect(srcC, tgtC);
    }
  }

  // §5.6  Edge label boxes — see placeEdgeLabel. Every depth: a subprocess child's flow is
  //        drawn by both renderers too.
  const edgeLabels = idMap();
  const laneLines = innerLaneLines({ laneCoords }, lc);

  // Sequence-flow labels
  for (const proc of allProcesses) {
    for (const e of flattenProcessEdges(proc)) {
      const label = computeSequenceFlowLabel(e, edgeCoords[e.id], coords, { laneLines });
      if (label) edgeLabels[e.id] = label;
    }
  }

  // Message-flow routes and labels are NOT computed here — see routeMessageFlows(),
  // which runs after visual refinement because it depends on final participant
  // geometry.

  // §5.7  Node label boxes — see placeNodeLabels. A pass that moves a node afterwards
  //        (lane compaction) re-derives them; layout-stage.js does so once, after the last one.
  const nodeLabels = placeNodeLabels(coords, lc);

  return { coords, laneCoords, poolCoords, edgeCoords, edgeLabels, nodeLabels };
}

// ─────────────────────────────────────────────────────────────────────
// Edge labels — one geometry source for both renderers
// ─────────────────────────────────────────────────────────────────────
//
// An edge label's whole box lives in coordMap.edgeLabels[id] = { text, x, y, w, h, lines, side }:
// (x, y) is the box centre, `lines` the text broken like bpmn-js Text.js but between words first (a cut word differs), `side` where the box
// sits relative to the segment it labels. bpmn-xml.js writes the box as the BPMNLabel bounds
// (labelBounds: a whole pixel wider for one line, the 90 px wrap width for several, same centre);
// svg.js draws `lines` into it. Neither computes a label position.
//
// Why the text layout copies bpmn-js: on import bpmn-js 18 draws an external label into its
// BPMNLabel bounds as they stand (BpmnRenderer renderExternalLabel → diagram-js Text.js: Arial
// 11 px, line height 1.2, lines centred, first line at the top) and breaks a line wherever it is
// wider than the bounds, inside a word too. It re-sizes the box to its own layout, wrapped at 90 px,
// only when the label's text is edited (TextRenderer#getExternalLabelBounds). So our lines are
// broken like that 90 px layout, and the bounds give bpmn-js the width that makes it break them the
// same way on import (labelBounds): bpmn.io draws the same lines on import and keeps them on an
// edit — and a label that wraps there but not here hangs down across the very flow it names.

// The Arial advance widths, `lineWidth` and the bpmn-js line breaking live in
// ../shared/text-layout.js since the DMN renderers measure text the same way (DMN keeps Text.js's
// own breaking, without `wordBreaks`); dmn/ must not depend on bpmn/.

function edgeLabelTextStyle() {
  const t = CFG.layout?.edgeLabelText ?? {};
  return { fontSize: t.fontSize ?? 11, lineHeight: t.lineHeight ?? 1.2, wrapWidth: t.wrapWidth ?? 90 };
}

/**
 * An edge label's text layout: its lines (Text.js `layoutNext`'s rule with Arial widths instead of
 * a DOM measurement, and with `wordBreaks`: where Text.js would cut a word or break at a soft
 * hyphen, between words first and at soft hyphens second, so the lines of a cut word differ from
 * bpmn-js's; the box sizes follow bpmn-js) and the box they
 * need, `w` × `h` px. `style` defaults to the edge-label style; artifactSize passes a text
 * annotation's. Every BPMN text is laid out here. See layoutText in ../shared/text-layout.js.
 */
function edgeLabelLayout(text, style = edgeLabelTextStyle()) {
  return layoutText(text, { ...style, wordBreaks: true });
}

// ─────────────────────────────────────────────────────────────────────
// Artifact size — one source for layout.js and placeArtifacts
// ─────────────────────────────────────────────────────────────────────

/** Text style of a text annotation, `layout.textAnnotationText` — bpmn-js's defaults for it. */
function textAnnotationTextStyle() {
  const t = CFG.layout?.textAnnotationText ?? {};
  return {
    fontSize: t.fontSize ?? 12, lineHeight: t.lineHeight ?? 1.2, padding: t.padding ?? 7,
    maxWidth: t.maxWidth ?? 180, measureSlack: t.measureSlack ?? 2,
  };
}

/**
 * Shape size of an artifact node, `{ w, h }` — plus `lines` for a text annotation, its text as it
 * is drawn into that box. Artifacts are kept out of the ELK graph, so two places have to size them:
 * layout.js (the band an expanded subprocess keeps free for them) and placeArtifacts here. One
 * function, so the reserved band and the placed shapes cannot disagree.
 *
 * Every artifact type has the fixed size of `config.json → shape[type]`, except a text annotation:
 * its box grows to fit its text. The text is laid out for the box bpmn-js gives a TextAnnotation
 * (edgeLabelLayout's line breaking, at `layout.textAnnotationText`: Arial 12 px, line height
 * 1.2, 7 px padding — BpmnRenderer's values), so the DI bounds are a box bpmn.io's own text fits
 * into, and svg.js draws `lines` without measuring anything. Width: the configured shape width as
 * a floor, so a short annotation keeps today's 100 × 30; wider up to `maxWidth` when the text needs
 * it; wrapped at `maxWidth` beyond that. Height: the configured shape height as a floor, else the
 * lines plus padding.
 */
function artifactSize(node) {
  const base = SHAPE[node.type];
  if (!base) throw new Error(`no shape size for artifact type "${node.type}" in config.json`);
  if (node.type !== 'textAnnotation') return base;
  const { fontSize, lineHeight, padding, maxWidth, measureSlack } = textAnnotationTextStyle();
  const text = String(node.name ?? '');
  // The width the text needs unwrapped (explicit line breaks kept), plus the slack that keeps
  // bpmn-js's strict `width < maxWidth` test from wrapping a line our metrics say just fits.
  const natural = Math.max(0, ...text.split(/\u00AD?\r?\n/).map(l => lineWidth(l, fontSize)));
  const w = Math.max(base.w, Math.min(maxWidth, Math.ceil(natural) + measureSlack + 2 * padding));
  const { lines } = edgeLabelLayout(text, { fontSize, lineHeight, wrapWidth: w - 2 * padding });
  const h = Math.max(base.h, Math.ceil(2 * padding + lines.length * fontSize * lineHeight));
  return { w, h, lines };
}

/**
 * The box an edge label occupies, from its `coordMap.edgeLabels` entry (centre + size). An entry
 * without a size — a hand-built one in a unit test — gets the size of its text.
 */
function edgeLabelBox(label) {
  const { w, h } = label.w !== undefined && label.h !== undefined ? label : edgeLabelLayout(label.text);
  return { x: label.x - w / 2, y: label.y - h / 2, w, h };
}

/** Slack on top of the whole pixel labelBounds rounds a single-line label's width up to. */
const LABEL_BOUNDS_SLACK_PX = 1;

/**
 * The BPMNLabel bounds bpmn-xml.js writes for an external label box `{ x, y, w, h }` (top-left
 * based: a coordMap.nodeLabels entry, or edgeLabelBox of an edge label), about the same centre-x,
 * y and h unchanged. `lines` are the label's drawn lines (default `box.lines`); without them a box
 * taller than one line of the edge-label style counts as several lines.
 *   - one line: the width rounded up to a whole pixel plus LABEL_BOUNDS_SLACK_PX;
 *   - several lines: the wrap width our layout broke the lines at (`edgeLabelTextStyle().wrapWidth`,
 *     90 px), not the width of the widest line.
 *
 * Why: on import bpmn-js draws the text into the bounds as they stand and wraps at their width
 * (see "Edge labels" above). A line fits when it measures narrower than that width, so for one line
 * the bounds must be a little wider than the text: written with rn() to 0.1 px the exact width is
 * rounded down as often as up — "Start" is 23.23 px wide in Chromium, the bounds said 23.2 — and
 * bpmn.io drew "Star" over "t". The whole pixel covers the rounding, the slack a browser measuring a
 * few hundredths wider.
 *
 * Several lines need the wrap width itself, because Text.js does not wrap greedily: for a line too
 * wide it estimates the cut as `line.length * maxWidth / width` characters and cuts at the last
 * blank or hyphen before that estimate (shortenLine → semanticShorten), then tries again. The
 * estimate depends on maxWidth, so a narrower maxWidth — the width of our widest line — moves it
 * and cuts at an earlier blank: "Is the form complete?", laid out as "Is the form" / "complete?" at
 * 90 px, becomes "Is the" / "form" / "complete?" in bounds 53 px wide, one line more than the bounds
 * are tall, hanging below them across the flow the label names. With maxWidth equal to the width
 * the lines were broken at, Text.js makes the same estimates and draws the same lines.
 *
 * Only the DI changes: both renderers centre the lines in the box, so the text stays where it is,
 * and every layout pass, the SVG and hint H18 keep the text box — the added width is empty space
 * no reader sees, so it moves no label and makes no collision.
 */
function labelBounds(box, lines = box.lines) {
  const { fontSize, lineHeight, wrapWidth } = edgeLabelTextStyle();
  const multiLine = lines ? lines.length > 1 : box.h > Math.ceil(fontSize * lineHeight);
  const w = multiLine ? wrapWidth : Math.ceil(box.w) + LABEL_BOUNDS_SLACK_PX;
  return { x: box.x - (w - box.w) / 2, y: box.y, w, h: box.h };
}

// ─────────────────────────────────────────────────────────────────────
// Node labels — one geometry source for both renderers
// ─────────────────────────────────────────────────────────────────────
//
// An external node label — the name of an event (boundary events included), a gateway, a data
// object or a data store, drawn below its shape rather than inside it — lives in
// coordMap.nodeLabels[nodeId] = { x, y, w, h, lines }: (x, y) is the box's top-left corner, like
// coords, and `lines` the text as drawn. bpmn-xml.js writes the box as the shape's BPMNLabel
// bounds (labelBounds: a whole pixel wider for one line, the 90 px wrap width for several, same
// centre); svg.js draws `lines` into it. Neither computes a label position (CLAUDE.md, "Never
// compute geometry in a renderer").

/**
 * The external label box of one node at `c`, or null when it has none. Laid out like an edge label
 * (edgeLabelLayout: the box size of bpmn-js's text layout, Arial 11 px, line height 1.2, wrapped at 90 px),
 * because bpmn-js treats both the same: on import it draws the text into the BPMNLabel bounds,
 * centred, from their top, and on an edit it re-sizes the box to that layout about its centre-x
 * and top. So the box is centred below the shape, its top `layout.labelDistance`
 * px under an event or a gateway and `layout.dataLabelDistance` px under a data object or store.
 */
function nodeLabelBox(node, c, hostC = null) {
  if (!node.name) return null;
  let gap;
  if (isEvent(node.type) || isGateway(node.type)) gap = LABEL_DISTANCE;
  else if (node.type === 'dataObjectReference' || node.type === 'dataStoreReference') gap = CFG.layout?.dataLabelDistance ?? 5;
  else return null;
  const { lines, w, h } = edgeLabelLayout(node.name);
  // A boundary event on its host's top edge (placeBoundaryEvents): below it is the host's body.
  if (onHostTop(c, hostC)) return { x: c.x + c.w / 2 - w / 2, y: c.y - gap - h, w, h, lines };
  return { x: c.x + c.w / 2 - w / 2, y: c.y + c.h + gap, w, h, lines };
}

/** Does the boundary event at `c` sit on the top edge of its host `hostC`? */
function onHostTop(c, hostC) {
  return !!(c && hostC) && c.y + c.h / 2 < hostC.y + hostC.h / 2;
}

/**
 * Every external node label of `lc` at the node positions in `coords`, at every depth (a subprocess
 * child's label is drawn by both renderers too). Pure: a node moved later gets its label re-derived
 * by calling this again, never by moving the box on its own.
 */
function placeNodeLabels(coords, lc) {
  const nodeLabels = idMap();
  for (const proc of (lc.pools ? lc.pools : [lc])) {
    for (const node of flattenProcessNodes(proc.nodes)) {
      const c = coords[node.id];
      const box = c && nodeLabelBox(node, c, node.attachedTo ? coords[node.attachedTo] : null);
      if (box) nodeLabels[node.id] = box;
    }
  }
  return nodeLabels;
}

// ─────────────────────────────────────────────────────────────────────
// Node labels that keep clear of flows (layout.nodeLabelsAvoidFlows, on by default)
// ─────────────────────────────────────────────────────────────────────

/** Px between a boundary event's label beside it and the event, and between that label and the host. */
const BESIDE_GAP = 4;

/**
 * Where an event's or a gateway's label may go, in order of preference: below (the default box of
 * nodeLabelBox), above, right-below, left-below. Right-/left-below hang `layout.labelDistance` px
 * beside the node's vertical centre line, which is where a flow leaving or entering through the
 * bottom runs. A boundary event on its host's bottom edge has two more, left and right: beside its
 * lower half, right under the host, where a lane border or a flow turning off just below the event
 * does not reach; they are marked `lastResort` (placeNodeLabelsAvoidingFlows). Same box format as
 * nodeLabelBox. Empty for a node without an external label, and for a data object or store, whose
 * label never moves.
 */
function nodeLabelCandidates(node, c, hostC = null) {
  if (!c || !(isEvent(node.type) || isGateway(node.type))) return [];
  const below = nodeLabelBox(node, c);
  if (!below) return [];
  const { w, h, lines } = below;
  const cx = c.x + c.w / 2;
  // A boundary event on its host's top edge: the label goes above it by default, or beside that,
  // never below — that is the host's body.
  if (onHostTop(c, hostC)) {
    const aboveY = c.y - LABEL_DISTANCE - h;
    return [
      { side: 'above', box: { x: cx - w / 2, y: aboveY, w, h, lines } },
      { side: 'right-above', box: { x: cx + LABEL_DISTANCE, y: aboveY, w, h, lines } },
      { side: 'left-above', box: { x: cx - LABEL_DISTANCE - w, y: aboveY, w, h, lines } },
    ];
  }
  return [
    { side: 'below', box: below },
    { side: 'above', box: { x: cx - w / 2, y: c.y - LABEL_DISTANCE - h, w, h, lines } },
    { side: 'right-below', box: { x: cx + LABEL_DISTANCE, y: below.y, w, h, lines } },
    { side: 'left-below', box: { x: cx - LABEL_DISTANCE - w, y: below.y, w, h, lines } },
    ...(hostC ? [
      { side: 'left', lastResort: true, box: { x: c.x - BESIDE_GAP - w, y: hostC.y + hostC.h + BESIDE_GAP, w, h, lines } },
      { side: 'right', lastResort: true, box: { x: c.x + c.w + BESIDE_GAP, y: hostC.y + hostC.h + BESIDE_GAP, w, h, lines } },
    ] : []),
  ];
}

/** Do two boxes share interior? Touching edges do not count. */
function boxesOverlap(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/**
 * Re-place the label of every event and gateway that one of its own sequence flows or message flows
 * leaves or enters through the bottom — the side the label sits on — or runs through on its way
 * out or in (a gateway's flow docked on a lower facet, turning down), or whose default box is
 * crossed by any other sequence or message flow or lies on a foreign shape: a flow at least
 * LABEL_CROSS_DEPTH_PX (2 px) inside the box (`segmentEntersBox`, the crossing test of hint H18 in
 * label-check.js), or a shape other than the node and other than a container (expanded subprocess
 * with children, group) overlapping it by more than 2 px on both axes. The label goes to the first FREE candidate of
 * nodeLabelCandidates: no route runs through it, it overlaps no shape and no other label (node or
 * edge label), it crosses no inner lane separator and stays inside its participant's content area.
 * A shape counts as in the way unless it is a container of the node (expanded subprocess, group)
 * that wraps the candidate whole; a boundary event's host therefore always does. No free candidate:
 * the default box stays, so the result is never worse than without the pass.
 * The `lastResort` candidates are offered in a second pass, to the labels that found no free one
 * among the others after every label had its turn, so that they take no place from a later label.
 *
 * Runs after routeMessageFlows (layout-stage.js), because a message flow's port at a node's bottom is
 * only known then. That does not break "message flows last": a label box is not route geometry and
 * nothing routes around node labels after this point; only the two renderers read them.
 *
 * Deterministic: nodes in placeNodeLabels' order; each candidate is judged against the other
 * labels as they stand at that moment. Pure: returns a new nodeLabels object when a label moved,
 * `coordMap.nodeLabels` itself otherwise.
 */
function placeNodeLabelsAvoidingFlows(coordMap, lc) {
  const { coords = idMap(), edgeCoords = idMap(), edgeLabels = idMap(), poolCoords = idMap() } = coordMap;
  const current = coordMap.nodeLabels ?? idMap();
  const processes = lc.pools ? lc.pools : [lc];

  // Which flows end on which node: sequence flows at every depth, message flows.
  const ends = idMap();                               // nodeId -> [{ pts, at: 'start' | 'end' }]
  const flowKeys = new Set();                         // sequence and message flows, not associations
  const addEnd = (id, key, at) => {
    if (edgeCoords[key]) { (ends[id] ??= []).push({ pts: edgeCoords[key], at }); flowKeys.add(key); }
  };
  for (const proc of processes) {
    for (const e of flattenProcessEdges(proc)) { if (e.id) { addEnd(e.source, e.id, 'start'); addEnd(e.target, e.id, 'end'); } }
  }
  for (const mf of (lc.messageFlows || [])) { const k = messageFlowKey(mf); addEnd(mf.source, k, 'start'); addEnd(mf.target, k, 'end'); }
  // The first trigger: one of the node's own flows docks at its bottom, or runs through the label below
  // it — ELK docks a gateway's second flow on the diamond's lower facet, not at its bottom vertex,
  // and that flow then turns down through the label just the same. With layout.gatewayTips on,
  // snapGatewayTips (edge-simplify.js) has moved such a flow onto the bottom vertex, where the first
  // test catches it; the second stays for a flow it left on the facet (more flows than vertices).
  // `labelSideY` is the y of the side the default label sits on: the bottom, or the top for a
  // boundary event on its host's top edge.
  const flowAtLabel = (id, c, below, labelSideY) => (ends[id] || []).some(({ pts, at }) => {
    const p = at === 'start' ? pts[0] : pts[pts.length - 1];
    return (p && Math.abs(p.y - labelSideY) < 1 && p.x >= c.x - 1 && p.x <= c.x + c.w + 1)
      || entersInterior(pts, below);
  });

  const routes = Object.values(edgeCoords).filter(pts => pts && pts.length >= 2);
  const edgeBoxes = Object.values(edgeLabels).map(edgeLabelBox);
  const laneLines = innerLaneLines(coordMap, lc);
  const shapes = Object.entries(coords);
  const regionOf = (proc) => {
    const pc = lc.pools ? poolCoords[proc.id] : poolCoords._singlePool;
    if (!pc) return null;
    const head = pc.laneHeaderWidth ?? LANE_HEADER_W;
    return { x: pc.x + head, y: pc.y, w: pc.w - head, h: pc.h };
  };

  // A child of an expanded subprocess keeps inside its container's area below the title band
  // (layout.subProcessTitleBand, the top padding layout.js gives ELK) — a label above the child
  // would otherwise leave the subprocess or cover its title. Innermost container wins.
  const containerOf = idMap();
  const containers = new Set();                       // never "a foreign shape" for the trigger
  const mapChildren = (nodes, parent) => {
    for (const n of nodes || []) {
      if (parent) containerOf[n.id] = parent;
      if ((n.isExpanded && n.nodes) || n.type === 'group') containers.add(n.id);
      if (n.nodes?.length) mapChildren(n.nodes, n.isExpanded && coords[n.id] ? n.id : parent);
    }
  };
  for (const proc of processes) mapChildren(proc.nodes, null);
  const band = CFG.layout.subProcessTitleBand;
  const innerArea = (region, spId) => {
    const sp = coords[spId];
    const inner = { x: sp.x, y: sp.y + band, w: sp.w, h: sp.h - band };
    if (!region) return inner;
    const x = Math.max(region.x, inner.x), y = Math.max(region.y, inner.y);
    return { x, y, w: Math.min(region.x + region.w, inner.x + inner.w) - x, h: Math.min(region.y + region.h, inner.y + inner.h) - y };
  };

  // The second trigger, on the default box: any sequence or message flow (the node's own included)
  // crossing it 2 px deep — H18's crossing test, associations not counted as H18 does not count
  // them — or a foreign non-container shape on it more than 2 px deep on both axes (H18's depth; no
  // H18 case looks at shapes). A route that only grazes the box, or a shape that only touches it,
  // moves nothing.
  const flowRoutes = [...flowKeys].map(k => edgeCoords[k]).filter(pts => pts.length >= 2);
  const crossedOrCovered = (id, box) =>
    flowRoutes.some(pts => pts.some((p, k) => k > 0 && segmentEntersBox(pts[k - 1], p, box, LABEL_CROSS_DEPTH_PX)))
    || shapes.some(([sid, s]) => {
      if (sid === id || containers.has(sid)) return false;
      const o = boxOverlap(s, box);
      return !!o && o.w > LABEL_CROSS_DEPTH_PX && o.h > LABEL_CROSS_DEPTH_PX;
    });

  let out = current;
  const move = (id, box) => {
    if (out === current) out = idMap(current);
    out[id] = box;
  };
  const stuck = [];                                   // labels with last-resort places still to try
  for (const proc of processes) {
    const procRegion = regionOf(proc);
    for (const node of flattenProcessNodes(proc.nodes)) {
      const region = containerOf[node.id] ? innerArea(procRegion, containerOf[node.id]) : procRegion;
      const c = coords[node.id];
      const hostC = node.attachedTo ? coords[node.attachedTo] : null;
      const candidates = nodeLabelCandidates(node, c, hostC);
      if (!candidates.length || !current[node.id]) continue;
      const labelSideY = onHostTop(c, hostC) ? c.y : c.y + c.h;
      if (!flowAtLabel(node.id, c, candidates[0].box, labelSideY) && !crossedOrCovered(node.id, candidates[0].box)) continue;
      const free = (box) =>
        (!region || boxWithin(region, box))
        && !boxCrossesLines(box, laneLines)
        && !routes.some(pts => entersInterior(pts, box))
        && !shapes.some(([id, s]) => boxesOverlap(s, box) && !(id !== node.id && boxWithin(s, c) && boxWithin(s, box)))
        && !Object.entries(out).some(([id, L]) => id !== node.id && boxesOverlap(L, box))
        && !edgeBoxes.some(b => boxesOverlap(b, box));
      const pick = candidates.find(k => !k.lastResort && free(k.box));
      if (!pick) stuck.push({ id: node.id, free, places: candidates.filter(k => k.lastResort) });
      else if (pick !== candidates[0]) move(node.id, pick.box);
    }
  }
  for (const { id, free, places } of stuck) {
    const pick = places.find(k => free(k.box));
    if (pick) move(id, pick.box);
  }
  return out;
}

/** Does a label box reach into its own route? Touching it does not count. */
function labelHitsRoute(box, pts) {
  return !!pts && pts.length >= 2 && entersInterior(pts, box);
}

/**
 * The smallest distance from a box to any segment of a route, each segment measured by its
 * bounding box (exact for the axis-parallel segments labels are placed beside, a lower bound for a
 * diagonal one); 0 when the box touches or crosses the route, Infinity without a route.
 */
function routeClearance(box, pts) {
  let d = Infinity;
  for (let i = 0; i + 1 < (pts?.length ?? 0); i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = Math.max(0, Math.min(a.x, b.x) - (box.x + box.w), box.x - Math.max(a.x, b.x));
    const dy = Math.max(0, Math.min(a.y, b.y) - (box.y + box.h), box.y - Math.max(a.y, b.y));
    d = Math.min(d, Math.hypot(dx, dy));
  }
  return d;
}

/**
 * Does `outer` wrap the whole of `inner`? A container (expanded subprocess, group) that wraps a
 * label box entirely is not in its way. One definition, shared by placeEdgeLabel and the bench's
 * edgeLabelHits so the placement rule and its measure cannot drift apart.
 */
function boxWithin(outer, inner) {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
}

/** Does a box lie across one of `lines` (`{ y, x0, x1 }`)? Touching a line does not count. */
function boxCrossesLines(box, lines) {
  return lines.some(L => box.y < L.y && L.y < box.y + box.h && box.x < L.x1 && L.x0 < box.x + box.w);
}

/**
 * Child lanes sit one header strip inside their parent, level by level: `x = parent.x +
 * LANE_HEADER_W`, `w = parent.w - LANE_HEADER_W`. Called after every step that sets the x or the
 * width of the top-level lanes (§5.0, §5.0b). In place.
 */
function insetChildLanes(lanes, laneCoords) {
  for (const lane of lanes || []) {
    const parent = laneCoords[lane.id];
    if (!parent) continue;
    for (const child of lane.children || []) {
      const cc = laneCoords[child.id];
      if (cc) { cc.x = parent.x + LANE_HEADER_W; cc.w = parent.w - LANE_HEADER_W; }
    }
    insetChildLanes(lane.children, laneCoords);
  }
}

/**
 * Inner lane separators of every participant: the top edge of each top-level band below the
 * first, spanning that band. With nested lanes: the top edge of every lane of the tree that does
 * not start at the top of the lane stack, spanning that lane — a child lane's line is shorter than
 * its parent's by the header strip.
 */
function innerLaneLines(coordMap, process) {
  const out = [];
  for (const pool of (process.pools ?? [process])) {
    if (hasNestedLanes(pool)) {
      const all = flattenLanes(pool.lanes).map(l => coordMap.laneCoords?.[l.id]).filter(Boolean);
      const top = Math.min(...all.map(b => b.y));
      for (const band of all) if (band.y > top) out.push({ y: band.y, x0: band.x, x1: band.x + band.w });
      continue;
    }
    const bands = (pool.lanes ?? []).map(l => coordMap.laneCoords?.[l.id]).filter(Boolean).sort((a, b) => a.y - b.y);
    for (const band of bands.slice(1)) out.push({ y: band.y, x0: band.x, x1: band.x + band.w });
  }
  return out;
}

/**
 * Centre of a `w` × `h` label box beside the axis-parallel segment `[a, b]`, `gap` px clear of it on
 * `side` ('above' | 'below' | 'right' | 'left'), shifted `along` px along the segment from its
 * midpoint. The one formula for "beside its segment", shared by placeEdgeLabel and
 * repairMessageFlowLabels.
 */
function besideSegment(a, b, side, w, h, gap, along = 0) {
  const mx = (a.x + b.x) / 2 + along, my = (a.y + b.y) / 2 + along;
  switch (side) {
    case 'above': return { x: mx, y: a.y - gap - h / 2, side, seg: [a, b] };
    case 'below': return { x: mx, y: a.y + gap + h / 2, side, seg: [a, b] };
    case 'right': return { x: a.x + gap + w / 2, y: my, side, seg: [a, b] };
    default:      return { x: a.x - gap - w / 2, y: my, side, seg: [a, b] };
  }
}

/**
 * Place a label beside its route — above a horizontal segment, right of a vertical one, its box
 * `layout.edgeLabelGap` px clear of the line, never across it.
 *
 * Candidates in order: beside `preferred` (a segment `[a, b]`, when the caller knows the leg that
 * should carry the label), above every horizontal segment, right of every vertical one, then below
 * resp. left of them. The first whose box keeps `layout.edgeLabelGap` from every segment of the
 * route wins — a short leg next to a turn can put the box over the route's next segment, or a
 * pixel short of it. When no candidate keeps the gap, the first whose box stays off the route
 * wins, as before the gap was required. A route with neither kind of segment (or fewer than two
 * points) labels the anchor `fallback` instead, box above it.
 *
 * `avoidLines` (inner lane separators, `{ y, x0, x1 }` — see innerLaneLines): when the winner's box
 * lies across one, the other side of the same segment is tried first, then the remaining
 * candidates in order; each must stay off the route, off every line and off every box in
 * `obstacles` (node shapes). If none does, the winner stays — the line rule never trades a
 * separator for a label across its own route or over a shape.
 *
 * `avoidRoutes` (other flows' routes, empty by default): when given, the first candidate clear of
 * its own route AND off every one of them wins, then the first off its own route and off them, and
 * the lane-line retry keeps the rule that decided; only when no candidate is off all of them does
 * the choice fall back to its own route alone (clear of it, then off it). The bend rule's
 * label refresh passes it — a re-routed flow's label lands beside its new leg, where a sibling
 * flow out of the same gateway may run (urlaubsantrag, "Resturlaub ausreichend?").
 */
function placeEdgeLabel(text, pts, { preferred = null, fallback = null, avoidLines = [], obstacles = [], avoidRoutes = [] } = {}) {
  const { lines, w, h } = edgeLabelLayout(text);
  const gap = CFG.layout?.edgeLabelGap ?? 4;
  const beside = (a, b, side) => besideSegment(a, b, side, w, h, gap);
  const OTHER_SIDE = { above: 'below', below: 'above', right: 'left', left: 'right' };
  const isH = (a, b) => Math.abs(b.y - a.y) < 1 && Math.abs(b.x - a.x) >= 1;
  const isV = (a, b) => Math.abs(b.x - a.x) < 1 && Math.abs(b.y - a.y) >= 1;
  const segs = [];
  for (let i = 0; i < (pts?.length ?? 0) - 1; i++) segs.push([pts[i], pts[i + 1]]);

  const cands = [];
  if (preferred) {
    const [a, b] = preferred;
    if (isH(a, b)) cands.push(beside(a, b, 'above'));
    else if (isV(a, b)) cands.push(beside(a, b, 'right'));
  }
  for (const [a, b] of segs) if (isH(a, b)) cands.push(beside(a, b, 'above'));
  for (const [a, b] of segs) if (isV(a, b)) cands.push(beside(a, b, 'right'));
  for (const [a, b] of segs) if (isH(a, b)) cands.push(beside(a, b, 'below'));
  for (const [a, b] of segs) if (isV(a, b)) cands.push(beside(a, b, 'left'));

  const boxOf = (c) => ({ x: c.x - w / 2, y: c.y - h / 2, w, h });
  const offOwn = (c) => !labelHitsRoute(boxOf(c), pts);
  // Off the route is not enough: beside a short leg next to a turn the box can end a pixel or two
  // before the next leg, closer than the gap without crossing it. `clearOwn` asks for the gap to
  // every segment of the own route (idea from #138); the candidate's own segment is `gap` away by
  // construction, so the tolerance only absorbs float error.
  const clearOwn = (c) => offOwn(c) && routeClearance(boxOf(c), pts) >= gap - 1e-6;
  const offOthers = (c) => !avoidRoutes.some(r => labelHitsRoute(boxOf(c), r));
  // The first rule some candidate meets decides, strictest first; the last two are the rules as
  // they were before the gap, so the gap never picks a candidate those would have rejected.
  const rules = avoidRoutes.length > 0
    ? [(c) => clearOwn(c) && offOthers(c), (c) => offOwn(c) && offOthers(c), clearOwn, offOwn]
    : [clearOwn, offOwn];
  const offRoute = rules.find(rule => cands.some(rule)) ?? offOwn;
  let pick = cands.find(offRoute) ?? cands[0];
  if (pick && avoidLines.length && boxCrossesLines(boxOf(pick), avoidLines)) {
    // A container (expanded subprocess, group) that wraps the whole box is not in its way — the same
    // rule as the bench's edgeLabelHits (boxWithin).
    const clearOf = (b) => !obstacles.some(o => !boxWithin(o, b) && b.x < o.x + o.w && o.x < b.x + b.w && b.y < o.y + o.h && o.y < b.y + b.h);
    const ok = (c) => offRoute(c) && !boxCrossesLines(boxOf(c), avoidLines) && clearOf(boxOf(c));
    const twin = beside(pick.seg[0], pick.seg[1], OTHER_SIDE[pick.side]);
    pick = (ok(twin) ? twin : cands.find(ok)) ?? pick;
  }
  if (!pick) {
    if (!fallback) return null;
    pick = { x: fallback.x, y: fallback.y - gap - h / 2, side: 'above' };
  }
  return { text, x: pick.x, y: pick.y, w, h, lines, side: pick.side };
}

/**
 * Where a sequence flow's label sits, given its route. Returns null when the
 * edge has no label (or the fallback has nothing to work with).
 *
 * Extracted from §5.6 so that a pass which re-routes an edge after
 * buildCoordinateMap has returned can refresh that edge's label instead of
 * leaving it stranded on a segment the route no longer has — see
 * layout-stage.js's refreshMovedLabels.
 */
function computeSequenceFlowLabel(edge, pts, coords, { laneLines = [], avoidRoutes = [] } = {}) {
  const obstacles = laneLines.length ? Object.values(coords) : [];
  if (!edge.label) return null;
  if (!pts || pts.length < 2) {
    // Fallback: midpoint between source and target node centers
    const s = coords[edge.source], t = coords[edge.target];
    if (!s || !t) return null;
    return placeEdgeLabel(edge.label, null, { fallback: {
      x: (s.x + s.w / 2 + t.x + t.w / 2) / 2,
      y: (s.y + s.h / 2 + t.y + t.h / 2) / 2,
    } });
  }
  // A route with no axis-parallel segment: 30% from source.
  const p0 = pts[0], p1 = pts[pts.length - 1];
  return placeEdgeLabel(edge.label, pts, { avoidLines: laneLines, obstacles, avoidRoutes, fallback: {
    x: p0.x + (p1.x - p0.x) * 0.3,
    y: p0.y + (p1.y - p0.y) * 0.3,
  } });
}

/**
 * Force all segments in a polyline to be either horizontal or vertical.
 * Diagonal segments are converted to L-shaped dog-legs:
 *   - If the segment is more horizontal than vertical: go horizontal first, then vertical
 *   - If more vertical: go vertical first, then horizontal
 */
function enforceOrthogonal(pts) {
  if (pts.length < 2) return pts;
  const result = [pts[0]];

  for (let i = 1; i < pts.length; i++) {
    const prev = result[result.length - 1];
    const cur  = pts[i];
    const dx   = Math.abs(cur.x - prev.x);
    const dy   = Math.abs(cur.y - prev.y);

    // Already orthogonal (within tolerance)
    if (dx < 1 || dy < 1) {
      // Snap to exact axis
      if (dx < 1) {
        result.push({ x: prev.x, y: cur.y });
      } else {
        result.push({ x: cur.x, y: prev.y });
      }
      continue;
    }

    // Diagonal — insert a bend point to make it orthogonal
    // Prefer horizontal-first for left→right flow direction
    if (dx >= dy) {
      // Go horizontal to target x, then vertical to target y
      result.push({ x: cur.x, y: prev.y });
      result.push(cur);
    } else {
      // Go vertical to target y, then horizontal to target x
      result.push({ x: prev.x, y: cur.y });
      result.push(cur);
    }
  }
  return result;
}

/**
 * What each end of an association is linked to: id → the other end of its first association. An
 * association may point either way; an artifact's partner is whichever end is not the artifact itself.
 */
function artifactPartners(associations) {
  const partnerOf = idMap();
  for (const a of associations || []) {
    partnerOf[a.source] ??= a.target;
    partnerOf[a.target] ??= a.source;
  }
  return partnerOf;
}

/** Ids of the nodes something is placed in, on or against: children, boundary events, linked artifacts. */
function carryingNodes(allProcesses, associations) {
  const partnerOf = artifactPartners(associations);
  const out = new Set();
  for (const n of allProcesses.flatMap(p => flattenProcessNodes(p.nodes))) {
    if (n.nodes?.length) out.add(n.id);
    if (isBoundaryEvent(n)) out.add(n.attachedTo);
    if (isArtifact(n.type)) out.add(partnerOf[n.id]);
  }
  return out;
}

/** Overlap up to this many px counts as touching, as in the diagram check (di-check.js, DI03 and DI12). */
const TOUCH_PX = 1;

/**
 * Whether the fan-out alignment (§5.0d) would do harm: a moved box comes to lie on another flow node or
 * outside the pool, or it passes a node it has a flow with, so that the flow turns round.
 * `aligned`: { id: box } of the nodes of the two columns; `coords` still holds the places before.
 */
function alignmentHarms(aligned, coords, proc, pool) {
  const after = (id) => aligned[id] ?? coords[id];
  const nodes = (proc.nodes || []).filter(n => coords[n.id] && !isArtifact(n.type));
  for (const [id, box] of Object.entries(aligned)) {
    if (box.x === coords[id].x) continue;
    if (pool && box.x + box.w > pool.x + pool.w + TOUCH_PX) return true;
    if (nodes.some(n => n.id !== id && overlapsBeyondTouch(box, after(n.id)))) return true;
  }
  const direction = (a, b) => Math.sign((b.x + b.w / 2) - (a.x + a.w / 2));
  return (proc.edges || []).some(({ source, target }) => coords[source] && coords[target]
    && direction(coords[source], coords[target]) * direction(after(source), after(target)) < 0);
}

function overlapsBeyondTouch(a, b) {
  return Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > TOUCH_PX
    && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > TOUCH_PX;
}

const CHAIN_Y_SPAN = 40;
const CHAIN_CLEARANCE = 4;
const centreY = (box) => box.y + box.h / 2;

/** Align nearby forward chains within one lane, with ports outside the chain held fixed. */
function alignSameLaneChains(coordMap, lc) {
  const { coords, laneCoords } = coordMap;
  const processes = lc.pools ?? [lc];
  const fixed = carryingNodes(processes, lc.associations);
  for (const link of [...(lc.associations ?? []), ...(lc.messageFlows ?? [])]) {
    fixed.add(link.source);
    fixed.add(link.target);
  }
  const groups = new Set((lc.groups ?? []).map(group => group.id));
  for (const proc of processes) {
    for (const node of flattenProcessNodes(proc.nodes ?? [])) if (node.type === 'group') groups.add(node.id);
  }

  const returnFlows = backEdgeIdsOf(lc);
  let routes = coordMap.edgeCoords;
  for (const proc of processes) {
    const lane = new Map((proc.nodes ?? []).filter(node =>
      coords[node.id] && !isBoundaryEvent(node) && !isArtifact(node.type))
      .map(node => [node.id, resolveLaneId(proc, node)]));
    const edges = proc.edges ?? [];
    const inCount = new Map(), outCount = new Map();
    for (const { source, target } of edges) {
      inCount.set(target, (inCount.get(target) ?? 0) + 1);
      outCount.set(source, (outCount.get(source) ?? 0) + 1);
    }
    const next = new Map(), previous = new Set();
    for (const edge of edges) {
      const { id, source, target } = edge;
      const from = coords[source], to = coords[target], band = lane.get(source);
      if (!band || band !== lane.get(target) || !laneCoords[band] || !routes[id]
        || returnFlows.has(id) || outCount.get(source) !== 1 || inCount.get(target) !== 1
        || from.x + from.w + CHAIN_CLEARANCE >= to.x || Math.abs(centreY(from) - centreY(to)) > CHAIN_Y_SPAN) continue;
      next.set(source, edge);
      previous.add(target);
    }

    for (const head of next.keys()) {
      if (previous.has(head)) continue;
      const path = [], ids = [head];
      for (let edge = next.get(head); edge; edge = next.get(edge.target)) {
        path.push(edge);
        ids.push(edge.target);
      }
      const tail = ids.at(-1);
      const pinned = ids.filter(id => fixed.has(id)
        || (id === head && inCount.has(id)) || (id === tail && outCount.has(id)));
      const centres = ids.map(id => centreY(coords[id])).sort((a, b) => a - b);
      if (centres.at(-1) - centres[0] > CHAIN_Y_SPAN) continue;
      const y = pinned.length ? centreY(coords[pinned[0]]) : centres[Math.floor(centres.length / 2)];
      if (pinned.some(id => Math.abs(centreY(coords[id]) - y) > 1e-6)) continue;
      const moved = new Map(ids.filter(id => !pinned.includes(id) && centreY(coords[id]) !== y)
        .map(id => [id, { ...coords[id], y: y - coords[id].h / 2 }]));
      if (!moved.size) continue;

      const band = laneCoords[lane.get(head)];
      const owned = new Set(path.map(edge => edge.id));
      const foreignRoutes = Object.entries(routes).filter(([id]) => !owned.has(id)).map(([, pts]) => pts);
      const foreignLabels = Object.entries(coordMap.edgeLabels ?? {}).filter(([id]) => !owned.has(id))
        .map(([, label]) => edgeLabelBox(label));
      const shapes = Object.entries(coords).filter(([id]) => !groups.has(id))
        .map(([id, box]) => [id, moved.get(id) ?? box]);
      const hits = (pts, box) => pts?.some((point, i) => i > 0 && segmentEntersBox(pts[i - 1], point, box, 0.25));
      if ([...moved].some(([id, box]) => box.y < band.y + CHAIN_CLEARANCE
        || box.y + box.h > band.y + band.h - CHAIN_CLEARANCE
        || shapes.some(([other, shape]) => other !== id && overlapsBeyondTouch(box, shape))
        || foreignRoutes.some(pts => hits(pts, box)) || foreignLabels.some(label => overlapsBeyondTouch(box, label)))) continue;

      const replacements = path.map(({ id, source, target }) => {
        const x1 = coords[source].x + coords[source].w, x2 = coords[target].x;
        return { id, source, target, pts: [{ x: x1, y }, { x: x2, y }], band: { x: x1, y: y - 1, w: x2 - x1, h: 2 } };
      });
      if (replacements.some(({ source, target, pts, band: corridor }) =>
        shapes.some(([id, box]) => id !== source && id !== target && hits(pts, box))
        || foreignLabels.some(box => hits(pts, box))
        || foreignRoutes.some(route => hits(route, corridor)))) continue;

      for (const [id, box] of moved) coords[id].y = box.y;
      if (routes === coordMap.edgeCoords) routes = idMap(routes);
      for (const { id, pts } of replacements) routes[id] = pts;
    }
  }
  return routes;
}

/**
 * Place artifacts (text annotations, data objects, data stores, groups).
 *
 * They are kept out of the ELK graph on purpose: an artifact without an
 * association is disconnected, and ELK then hands it the first layer — measured
 * on a test graph, an unattached data store pushed the start event 184 px to the
 * right. So they are positioned here instead, against the element they annotate,
 * which is also where BPMN convention puts them.
 *
 * Anchor: the associated element, stacked below it. Below rather than above,
 * because §5.0 derives the lane band from node positions afterwards and grows
 * it downwards — placing an artifact above its anchor would push it out of the
 * top of the pool. Artifacts without any association go below their OWN
 * process, left-aligned, in declaration order, in the lane of the process's
 * lowest node — unless an expanded subprocess declares them: then they go into
 * the band layout.js kept free at that subprocess's bottom, so they stay inside
 * the container that owns them (DI06). Stacking below the whole collaboration
 * put them outside both the subprocess and the participant, and stacking them
 * below every process at once put them under the LAST participant whichever
 * one owned them (#86). An artifact that an expanded subprocess declares but that is
 * linked to something outside it goes into that band too, unless the place below its anchor
 * happens to lie inside the subprocess.
 *
 * An artifact inside a collapsed subprocess gets no coordinates, like the steps beside it: it is in no
 * drawing, and a place would only make the diagram larger and give DI03 or DI06 for nothing visible.
 */
function placeArtifacts(coords, allProcesses, lc, artifactBands = idMap(), relaid = false) {
  const partnerOf = artifactPartners(lc.associations);

  const stackBelow = idMap(); // anchorId → px already taken below it by stacked artifacts
  const orphans = [];
  const bandOrphans = [];   // unassociated artifacts that go into their container's band

  // Which subprocess, if any, directly declares each node, and what lies inside a collapsed one.
  const containerOf = idMap();
  const hidden = new Set();
  const indexContainers = (nodes, containerId, isHidden = false) => {
    for (const n of nodes || []) {
      if (containerId) containerOf[n.id] = containerId;
      if (isHidden) hidden.add(n.id);
      if (n.nodes?.length) indexContainers(n.nodes, n.id, isHidden || !n.isExpanded);
    }
  };
  for (const proc of allProcesses) indexContainers(proc.nodes, null);
  const isWithin = (id, containerId) => {
    for (let c = containerOf[id]; c; c = containerOf[c]) if (c === containerId) return true;
    return false;
  };

  const dataRows = new Map(); // anchorId → the data references a step's dataAccess derived (format 2.1)
  for (const proc of allProcesses) {
    for (const node of flattenProcessNodes(proc.nodes)) {
      if (!isArtifact(node.type) || coords[node.id] || hidden.has(node.id)) continue;
      const sz = artifactSize(node);
      const anchor = coords[partnerOf[node.id]];
      const containerId = containerOf[node.id];
      if (node._dataRef) {
        // A derived data reference goes in a row below its step, after the 1.x stack (below). Its
        // step inside a collapsed subprocess has no coordinates: then it has none either. It stays
        // in the XML semantics, with no shape, no edge and nothing in the SVG.
        if (!anchor) continue;
        const anchorId = partnerOf[node.id];
        node.lane ??= laneOfNode(proc.nodes.find(n => n.id === anchorId), proc);
        if (!dataRows.has(anchorId)) dataRows.set(anchorId, { containerId, refs: [] });
        dataRows.get(anchorId).refs.push({ node, sz });
        continue;
      }
      if (!anchor && artifactBands[containerId]) { bandOrphans.push({ node, sz, containerId }); continue; }
      if (!anchor) { orphans.push({ node, sz, proc }); continue; }

      const anchorId = partnerOf[node.id];
      const container = coords[containerId];
      const below = {
        x: anchor.x + anchor.w / 2 - sz.w / 2, y: anchor.y + anchor.h + ARTIFACT_GAP + (stackBelow[anchorId] ?? 0), w: sz.w, h: sz.h,
      };
      if (artifactBands[containerId] && !isWithin(anchorId, containerId) && !fitsIn(container, below)) {
        bandOrphans.push({ node, sz, containerId });
        continue;
      }
      // An artifact belongs to the lane of what it annotates. Without this it
      // has no lane at all, so §5.0 leaves it out of the band's bounding box and
      // §5.0a does not move it when the band shifts — it stays at the anchor's
      // OLD position, up to a full band away from it.
      node.lane ??= laneOfNode(proc.nodes.find(n => n.id === anchorId), proc);
      // A running cursor, not `slot * height`: stacked artifacts can differ in height (a wrapped
      // annotation, a data object), and the next one starts where the previous one ends.
      stackBelow[anchorId] = (stackBelow[anchorId] ?? 0) + sz.h + ARTIFACT_GAP;
      coords[node.id] = withLines(below, sz);
    }
  }

  if (dataRows.size > 0) placeDataRows(coords, allProcesses, dataRows, stackBelow);

  // Band artifacts last: an associated artifact whose anchor sits near the container's bottom
  // hangs into the band, so the band's free slots are only known once every anchored one is down.
  // Row by row, left to right, skipping anything already there. The band holds one row per
  // artifact the container declares, so it has room for every one of them.
  const cursor = idMap();     // containerId → { x, y, rowH }
  // In a second layout an artifact that encloses the slot is a collision, and so is a node's label. In a
  // first one they are not, a flaw kept because mending it would move artifacts in diagrams that have no
  // finding.
  const relaidNodes = relaid ? allProcesses.flatMap(p => flattenProcessNodes(p.nodes)).filter(n => coords[n.id] || isArtifact(n.type)) : [];
  const artifactIds = new Set(relaidNodes.filter(n => isArtifact(n.type)).map(n => n.id));
  const onLabel = (r) => relaidNodes.some(n => {
    const l = coords[n.id] && nodeLabelBox(n, coords[n.id], coords[n.attachedTo]);
    return l && r.x < l.x + l.w && l.x < r.x + r.w && r.y < l.y + l.h && l.y < r.y + r.h;
  });
  const collides = (r) => onLabel(r) || Object.entries(coords).some(([id, c]) =>
    r.x < c.x + c.w && c.x < r.x + r.w && r.y < c.y + c.h && c.y < r.y + r.h
    // a container (the band's own subprocess and its ancestors) encloses the slot — not a collision
    && !(!artifactIds.has(id) && c.x <= r.x && c.y <= r.y && c.x + c.w >= r.x + r.w && c.y + c.h >= r.y + r.h));
  for (const { node, sz, containerId } of bandOrphans) {
    const band = artifactBands[containerId];
    const cur = cursor[containerId] ??= { x: band.x, y: band.y + ARTIFACT_GAP, rowH: 0 };
    let slot;
    for (let guard = 0; guard < 1000; guard++) {
      if (cur.x > band.x && cur.x + sz.w > band.x + band.w) {
        cur.x = band.x; cur.y += Math.max(cur.rowH, sz.h) + ARTIFACT_GAP; cur.rowH = 0;
      }
      const candidate = { x: cur.x, y: cur.y, w: sz.w, h: sz.h };
      // A band without height has no room yet: the place only tells artifactRoom how much is missing.
      if (band.h === 0 || !collides(candidate)) { slot = candidate; break; }
      cur.x += ARTIFACT_GAP;
    }
    coords[node.id] = withLines(slot ?? { x: cur.x, y: cur.y, w: sz.w, h: sz.h }, sz);
    cur.x += sz.w + ARTIFACT_GAP;
    cur.rowH = Math.max(cur.rowH, sz.h);
  }

  if (orphans.length === 0) return;
  // Per process: below that process's own content, in the lane of its lowest node, so §5.0 grows
  // that lane's band around them (with lanes) or growLanelessPools grows the participant (without).
  for (const proc of allProcesses) {
    const own = orphans.filter(o => o.proc === proc);
    if (own.length === 0) continue;
    const placedNodes = flattenProcessNodes(proc.nodes).filter(n => coords[n.id] && !own.some(o => o.node === n));
    const placed = placedNodes.map(n => coords[n.id]);
    let x = placed.length ? Math.min(...placed.map(c => c.x)) : 0;
    const y = (placed.length ? Math.max(...placed.map(c => c.y + c.h)) : 0) + ARTIFACT_GAP;
    const lowest = placedNodes.filter(n => (proc.nodes || []).includes(n))
      .sort((a, b) => (coords[b.id].y + coords[b.id].h) - (coords[a.id].y + coords[a.id].h))[0];
    const lane = lowest ? laneOfNode(lowest, proc) : null;
    for (const { node, sz } of own) {
      if (lane) node.lane ??= lane;
      coords[node.id] = withLines({ x, y, w: sz.w, h: sz.h }, sz);
      x += sz.w + ARTIFACT_GAP;
    }
  }
}

/**
 * The box a derived data reference's row needs per reference, `{ slotW, rowH }`: the wider of shape
 * and label plus `ARTIFACT_GAP`, and shape + `layout.dataLabelDistance` + label + `ARTIFACT_GAP`.
 * One function for placeDataRows here and the band layout.js keeps free in an expanded subprocess.
 */
function dataRefSlot(node) {
  const sz = artifactSize(node);
  const label = node.name ? edgeLabelLayout(node.name) : { w: 0, h: 0 };
  const gap = CFG.layout?.dataLabelDistance ?? 5;
  return { slotW: Math.max(sz.w, label.w) + ARTIFACT_GAP, rowH: sz.h + (node.name ? gap + label.h : 0) + ARTIFACT_GAP };
}

/**
 * Place the data references a format 2.1 step's dataAccess derived (`_dataRef`): those of one step
 * in one row below it, below any 1.x artifacts stacked there. Each reference gets a slot as wide as
 * the wider of its shape and its label (dataRefSlot); the row is centred under the step. layout.js
 * gave the step an ELK box as wide as the row, so ELK already kept the columns apart.
 *
 * The rest is a safety net, for what ELK does not see: a node below the step in the same lane, the
 * label of an event or gateway, a 1.x artifact, the row of a step in the same column. A row is free
 * when no shape or label box of it overlaps any of those (another row kept at least half
 * `ARTIFACT_GAP` away), no line from the step to one of its references runs through one, and no
 * earlier row's line runs through it. Only what shares the step's process, container and lane
 * counts: lanes are moved apart afterwards (§5.0a), so a node of another lane says nothing yet. The
 * row stays within the x-range of its process's content and, inside an expanded subprocess, within
 * the subprocess above its bottom padding (layout.js reserves one row height per step there).
 * Search: sideways in 10 px steps up to half the row's width, then one row height lower, up to 8
 * rows. Nothing free: the same check again below the lowest box under the row's span, with a reach
 * of the row's width plus two tasks to either side, up to 4 rows; still nothing: centred there.
 */
function placeDataRows(coords, allProcesses, dataRows, stackBelow) {
  const step = 10;
  const half = ARTIFACT_GAP / 2;
  const encloses = (c, r) => c.x <= r.x && c.y <= r.y && c.x + c.w >= r.x + r.w && c.y + c.h >= r.y + r.h;
  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  // node id → { key: process | container | lane of its top-level ancestor, proc }
  const where = new Map();
  const range = new Map(); // process id → x-range of its placed content (references excluded)
  for (const proc of allProcesses) {
    const walk = (nodes, containerId, lane) => {
      for (const n of nodes || []) {
        const ownLane = containerId ? lane : laneOfNode(n, proc);
        where.set(n.id, { node: n, key: `${proc.id}\u0000${containerId ?? ''}\u0000${ownLane ?? ''}`, proc });
        const c = coords[n.id];
        if (c && !n._dataRef) {
          const r = range.get(proc.id) ?? { min: Infinity, max: -Infinity };
          range.set(proc.id, { min: Math.min(r.min, c.x), max: Math.max(r.max, c.x + c.w) });
        }
        if (n.nodes?.length) walk(n.nodes, n.id, ownLane);
      }
    };
    walk(proc.nodes, null, null);
  }

  // What is already there, by key: every placed node's box (a container enclosing a candidate is
  // skipped below) and the label box of each event and gateway.
  const obstacles = new Map();
  const add = (key, o) => { if (!obstacles.has(key)) obstacles.set(key, []); obstacles.get(key).push(o); };
  for (const [id, c] of Object.entries(coords)) {
    const w = where.get(id);
    if (!w) continue;
    add(w.key, { id, box: c });
    const n = w.node;
    const label = isEvent(n.type) || isGateway(n.type) ? nodeLabelBox(n, c) : null;
    if (label) add(w.key, { id, box: label });
  }
  const placedLines = new Map(); // key → lines of the rows placed so far

  for (const [anchorId, { containerId, refs }] of dataRows) {
    const anchor = coords[anchorId];
    const { key, proc } = where.get(anchorId);
    if (!obstacles.has(key)) obstacles.set(key, []);
    const own = obstacles.get(key);
    const lines = placedLines.get(key) ?? [];
    const slots = refs.map(({ node }) => dataRefSlot(node));
    const total = slots.reduce((s, x) => s + x.slotW, 0);
    const rowH = Math.max(...slots.map(x => x.rowH));
    const baseY = anchor.y + anchor.h + ARTIFACT_GAP + (stackBelow[anchorId] ?? 0);
    const container = containerId ? coords[containerId] : null;
    const xr = range.get(proc.id);
    const build = (x0, y) => {
      let x = x0;
      return refs.map(({ node, sz }, i) => {
        const box = { x: x + (slots[i].slotW - sz.w) / 2, y, w: sz.w, h: sz.h };
        x += slots[i].slotW;
        return { node, sz, box, label: nodeLabelBox(node, box), line: clipStraight(anchor, box) };
      });
    };
    const blocks = (o, b) => o.id !== anchorId && !encloses(o.box, b)
      // another step's row keeps half a gap away, so the two rows do not read as one
      && overlaps(o.row ? { x: o.box.x - half, y: o.box.y - half, w: o.box.w + 2 * half, h: o.box.h + 2 * half } : o.box, b);
    const free = (row) => {
      const boxes = row.flatMap(r => [r.box, r.label].filter(Boolean));
      if (container) {
        const inner = { x: container.x + 20, y: container.y, w: container.w - 40, h: container.h - 20 };
        if (!boxes.every(b => encloses(inner, b))) return false;
      } else if (xr && total <= xr.max - xr.min) {
        if (row[0].box.x - (slots[0].slotW - row[0].sz.w) / 2 < xr.min) return false;
        const last = row[row.length - 1];
        if (last.box.x + last.sz.w + (slots[row.length - 1].slotW - last.sz.w) / 2 > xr.max) return false;
      }
      for (const b of boxes) if (own.some(o => blocks(o, b))) return false;
      for (const r of row) {
        const [p, q] = r.line;
        // 2 px clear of a node, a label or another row: a line grazing a corner reads as crossing it
        if (own.some(o => o.id !== anchorId && !encloses(o.box, anchor) && segmentCrossesBox(p, q, o.box, 2))) return false;
        for (const other of row) {
          if (other === r) continue;
          if ([other.box, other.label].some(b => b && segmentCrossesBox(p, q, b))) return false;
        }
      }
      for (const pts of lines) {
        if (boxes.some(b => segmentCrossesBox(pts[0], pts[1], b))) return false;
      }
      return true;
    };
    const centred = anchor.x + anchor.w / 2 - total / 2;
    const search = (fromY, levels, reach) => {
      for (let level = 0; level < levels; level++) {
        const y = fromY + level * rowH;
        for (let k = 0; k * step <= reach; k++) {
          for (const dx of k === 0 ? [0] : [k * step, -k * step]) {
            const candidate = build(centred + dx, y);
            if (free(candidate)) return candidate;
          }
        }
      }
      return null;
    };
    let row = search(baseY, 8, total / 2);
    if (!row) {
      // Below what lies under the row's span in its lane (a node beside it does not count), with
      // the full check, lines included, and a wider reach: a boundary event on the step's bottom
      // border, for one, crosses the middle line of every row centred under the step.
      const x0 = xr && total <= xr.max - xr.min ? Math.min(Math.max(centred, xr.min), xr.max - total) : centred;
      const span = { x: Math.min(x0, centred) - ARTIFACT_GAP, w: total + Math.abs(x0 - centred) + 2 * ARTIFACT_GAP };
      const under = own.filter(o => !encloses(o.box, anchor) && o.box.x < span.x + span.w && span.x < o.box.x + o.box.w);
      const lowest = Math.max(baseY - ARTIFACT_GAP, ...under.map(o => o.box.y + o.box.h));
      row = search(lowest + ARTIFACT_GAP, 4, total + 2 * (SHAPE.task?.w ?? 100))
        // nothing free even there: below the span, where no box can be in the way
        ?? build(x0, lowest + ARTIFACT_GAP);
    }
    for (const r of row) {
      coords[r.node.id] = withLines(r.box, r.sz);
      add(key, { id: r.node.id, box: r.box, row: true });
      if (r.label) add(key, { id: r.node.id, box: r.label, row: true });
      lines.push(r.line);
    }
    placedLines.set(key, lines);
  }
}

/**
 * The read and write links (format 2.1, `_access`) that join the same step and data reference:
 * read link id → 'read', write link id → 'write', for pairs only. Plain associations and an
 * unrecorded link never appear (beside a read or write of the same item it is C16).
 */
function dataLinkPairs(associations = []) {
  const byPair = new Map();
  for (const a of associations) {
    if (a._access !== 'read' && a._access !== 'write') continue;
    const key = [a.source, a.target].sort().join('\u0000');
    if (!byPair.has(key)) byPair.set(key, []);
    byPair.get(key).push(a);
  }
  const out = new Map();
  for (const links of byPair.values()) {
    if (links.length !== 2) continue;
    for (const a of links) out.set(a.id, a._access);
  }
  return out;
}

/**
 * The route of one association, clipped to both shapes. A read or write link that has a partner in
 * `dataPairs` runs parallel to the centre line, `layout.dataLinkPairGap` px from its partner: the
 * read line first in reading order (for a reference below its step: the read line on the left on
 * screen, the write line on the right).
 * Every other association: the straight centre-to-centre line (clipStraight).
 */
function associationRoute(a, coords, dataPairs) {
  const s = coords[a.source];
  const t = coords[a.target];
  const access = dataPairs.get(a.id);
  if (!access) return clipStraight(s, t);
  const [stepC, refC] = access === 'read' ? [t, s] : [s, t];
  const sc = { x: stepC.x + stepC.w / 2, y: stepC.y + stepC.h / 2 };
  const rc = { x: refC.x + refC.w / 2, y: refC.y + refC.h / 2 };
  const len = Math.hypot(rc.x - sc.x, rc.y - sc.y) || 1;
  const d = { x: (rc.x - sc.x) / len, y: (rc.y - sc.y) / len };
  // the normal (-d.y, d.x) points to screen-left for a reference below its step (y grows down)
  const half = (CFG.layout?.dataLinkPairGap ?? 8) / 2 * (access === 'read' ? 1 : -1);
  const off = { x: -d.y * half, y: d.x * half };
  const a0 = { x: sc.x + off.x, y: sc.y + off.y };
  const b0 = { x: rc.x + off.x, y: rc.y + off.y };
  const fromStep = exitPoint(a0, d, stepC);
  const atRef = exitPoint(b0, { x: -d.x, y: -d.y }, refC);
  return access === 'read' ? [atRef, fromStep] : [fromStep, atRef];
}

/** Where the ray from `p` (inside `rect`) along unit vector `d` leaves `rect`. */
function exitPoint(p, d, rect) {
  const ts = [];
  if (d.x > 0) ts.push((rect.x + rect.w - p.x) / d.x);
  if (d.x < 0) ts.push((rect.x - p.x) / d.x);
  if (d.y > 0) ts.push((rect.y + rect.h - p.y) / d.y);
  if (d.y < 0) ts.push((rect.y - p.y) / d.y);
  const t = ts.length ? Math.max(0, Math.min(...ts)) : 0;
  return { x: p.x + d.x * t, y: p.y + d.y * t };
}

/**
 * Does the segment p→q run through box `r` grown by `pad` px on every side? The default -1 shrinks it,
 * so a touch is no cross; a positive `pad` keeps the segment that far away.
 */
function segmentCrossesBox(p, q, r0, pad = -1) {
  const r = { x: r0.x - pad, y: r0.y - pad, w: r0.w + 2 * pad, h: r0.h + 2 * pad };
  if (r.w <= 0 || r.h <= 0) return false;
  let t0 = 0, t1 = 1;
  const dx = q.x - p.x, dy = q.y - p.y;
  for (const [pp, qq] of [[-dx, p.x - r.x], [dx, r.x + r.w - p.x], [-dy, p.y - r.y], [dy, r.y + r.h - p.y]]) {
    if (pp === 0) { if (qq < 0) return false; continue; }
    const t = qq / pp;
    if (pp < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return t0 < t1;
}

/**
 * Grow a participant without lanes around everything it owns (#86).
 *
 * Its box is ELK's, and ELK never saw the artifacts — placeArtifacts puts them below their anchors
 * (or below the process) afterwards. A participant WITH lanes is re-derived from its lane bands in
 * §5.0, which already grow around every node of the lane, artifacts included; a lane-less one had
 * no such step, so a data object stacked under a task in a one-row pool landed below the pool
 * (DI03). Grows only, and only around the artifacts — right and bottom, with the padding and label
 * room a lane band gets — so a participant whose content already fits is left exactly as ELK made it. §5.0b2 restacks the
 * participants afterwards, so a taller one cannot overlap the next.
 */
function growLanelessPools(coords, poolCoords, allProcesses) {
  for (const proc of allProcesses) {
    if ((proc.lanes || []).length > 0) continue;
    const pc = poolCoords[proc.id];
    if (!pc) continue;
    // The process's own artifacts only: everything else ELK sized the participant for already (an
    // artifact inside an expanded subprocess lives in the band layout.js reserved there), and
    // measuring it again with lane-band padding would grow participants that were never broken.
    const boxes = (proc.nodes || []).filter(n => isArtifact(n.type)).map(n => coords[n.id]).filter(Boolean);
    if (boxes.length === 0) continue;
    const bottom = Math.max(...boxes.map(c => c.y + c.h)) + LANE_PADDING + EXTERNAL_LABEL_H;
    const right = Math.max(...boxes.map(c => c.x + c.w)) + LANE_PADDING;
    if (bottom > pc.y + pc.h) pc.h = bottom - pc.y;
    if (right > pc.x + pc.w) pc.w = right - pc.x;
  }
}

/** How far a shape may reach over its container's border before DI03 and DI06 report it (di-check.js). */
const BORDER_TOLERANCE = 1;

/** Does `box` lie inside `container`, as DI03 and DI06 judge it? */
function fitsIn(container, box) {
  const t = BORDER_TOLERANCE;
  return box.x >= container.x - t && box.y >= container.y - t
    && box.x + box.w <= container.x + container.w + t && box.y + box.h <= container.y + container.h + t;
}

/**
 * The room the expanded subprocesses of a laid out diagram lack for the artifacts they declare:
 * container id → px to add at its left, right and bottom, or null when every artifact lies inside.
 * An artifact gets the padding every node of a subprocess has (20 px) to the border it crossed.
 * A subprocess without a step inside gets its height from its band in the next layout (addContainerRoom),
 * so what is missing at its bottom counts only after that.
 *
 * @param {object} coords
 * @param {object} lc
 * @param {Map} [given] - the room the layout already had; the result includes it
 */
function artifactRoom(coords, lc, given = new Map()) {
  const room = new Map(given);
  let missing = false;
  for (const container of (lc.pools || [lc]).flatMap(p => flattenProcessNodes(p.nodes))) {
    const box = coords[container.id];
    if (!container.isExpanded || !box) continue;
    const { left = 0, right = 0, bottom = 0 } = given.get(container.id) ?? {};
    const add = { left: 0, right: 0, bottom: 0 };
    const bandDecides = given.size === 0 && (container.nodes || []).every(n => isArtifact(n.type));
    for (const n of container.nodes || []) {
      const c = coords[n.id];
      if (!isArtifact(n.type) || !c || fitsIn(box, c)) continue;
      missing = true;
      const need = (over) => (over > BORDER_TOLERANCE ? over + 20 : 0);
      add.left = Math.max(add.left, need(box.x - c.x));
      add.right = Math.max(add.right, need(c.x + c.w - box.x - box.w));
      if (!bandDecides) add.bottom = Math.max(add.bottom, need(c.y + c.h - box.y - box.h));
    }
    room.set(container.id, { left: left + add.left, right: right + add.right, bottom: bottom + add.bottom });
  }
  return missing ? room : null;
}

/**
 * Widen the participants to the right when an artifact of a process reaches beyond its own (DI03): one
 * centred under the last step of a lane, wider than the room ELK left there. All participants and lanes
 * by the same amount, since they share one width by now (§5.0b). growLanelessPools does the same
 * earlier for a participant without lanes.
 */
function widenPoolsForArtifacts(coords, poolCoords, laneCoords, allProcesses) {
  let widen = 0;
  for (const proc of allProcesses) {
    const pc = poolCoords[proc.id] || poolCoords['_singlePool'];
    if (!pc) continue;
    for (const n of proc.nodes || []) {
      const c = isArtifact(n.type) ? coords[n.id] : null;
      const over = c ? c.x + c.w - pc.x - pc.w : 0;
      if (over > BORDER_TOLERANCE) widen = Math.max(widen, over + 20);
    }
  }
  if (widen === 0) return;
  for (const c of [...Object.values(poolCoords), ...Object.values(laneCoords)]) c.w += widen;
}

/**
 * A text annotation's coordMap entry carries its `lines` next to the box: the box height is the line
 * count's, so the two are computed together and travel together. svg.js draws them; bpmn-xml.js
 * writes only the box. Every other artifact's entry stays `{ x, y, w, h }`.
 */
function withLines(box, sz) {
  return sz.lines ? { ...box, lines: sz.lines } : box;
}

// clipStraight/clipToRect moved to scripts/shared/geometry.js — a second notation (DMN's DRD)
// needs the same straight-line clip. See that file's header comment for the shared/ boundary rule.

/** The key of a message flow in `coordMap.edgeCoords` and `coordMap.edgeLabels`: its id, else source and target. */
function messageFlowKey(mf) {
  return mf.id || `mf_${mf.source}_${mf.target}`;
}

/**
 * Spread the flows sharing a corridor evenly across it, so their horizontal legs
 * do not coincide.
 *
 * `total` is counted up front rather than assigned as flows arrive: an
 * incremental ±step saturates against the POOL_GAP bound, and from the sixth
 * flow in one corridor the offsets started repeating — legs coincided again,
 * which is exactly what this is here to prevent. With the count known, the
 * spacing simply shrinks to fit.
 */
function fanOut(corridorY, index, total) {
  if (total <= 1) return corridorY;
  const span = POOL_GAP - MESSAGE_FLOW_FAN;             // usable width, gap edges kept clear
  const step = Math.min(MESSAGE_FLOW_FAN, span / (total - 1));
  return corridorY + (index - (total - 1) / 2) * step;
}

/**
 * The gap between the participant the flow leaves and the next one in the direction of travel, as
 * `{ top, bottom }`, or null when none can be identified (single participant, or a flow that stays
 * inside one band).
 */
function participantGap(fromY, toY, poolCoords) {
  const bands = Object.values(poolCoords)
    .filter(p => Number.isFinite(p.y) && Number.isFinite(p.h))
    .map(p => ({ top: p.y, bottom: p.y + p.h }))
    .sort((a, b) => a.top - b.top);

  const downward = toY > fromY;
  const idx = bands.findIndex(b => fromY >= b.top - 1 && fromY <= b.bottom + 1);
  if (idx === -1) return null;

  const neighbour = downward ? bands[idx + 1] : bands[idx - 1];
  if (!neighbour) return null;

  return downward
    ? { top: bands[idx].bottom, bottom: neighbour.top }
    : { top: neighbour.bottom, bottom: bands[idx].top };
}

/**
 * y of the gap between the participant the flow leaves and the next one in the
 * direction of travel. Falls back to the midpoint when no gap can be identified
 * (single participant, or a flow that stays inside one band).
 */
function participantGapY(fromY, toY, poolCoords) {
  const g = participantGap(fromY, toY, poolCoords);
  return g ? (g.top + g.bottom) / 2 : (fromY + toY) / 2;
}

/**
 * Lane a node belongs to, across both Logic-Core lane formats.
 * A boundary event inherits the lane of the activity it is attached to — it has
 * no lane of its own and must never drift into a different band than its host.
 */
function laneOfNode(node, proc) {
  if (!node) return undefined;
  const direct = resolveLaneId(proc, node);
  if (direct) return direct;
  if (node.attachedTo) {
    const host = (proc.nodes || []).find(n => n.id === node.attachedTo);
    if (host) return resolveLaneId(proc, host);
  }
  return undefined;
}

function flattenProcessNodes(nodes) {
  const out = [];
  for (const n of nodes || []) {
    out.push(n);
    if (n.nodes) out.push(...flattenProcessNodes(n.nodes));
  }
  return out;
}

function flattenProcessEdges(proc) {
  const out = [...(proc.edges || [])];
  for (const n of flattenProcessNodes(proc.nodes)) {
    if (n.edges) out.push(...n.edges);
  }
  return out;
}

/**
 * Does this polyline pass through the OPEN interior of a box?
 *
 * Strict on purpose: a segment lying exactly on an edge of the box only touches
 * it. That distinction is what lets a boundary event's flow run along its
 * host's outline (fine, and the common case) while catching a flow that cuts
 * across the host's body (not fine — see orthogonalConnect).
 */
function entersInterior(pts, box) {
  if (!box) return false;
  const EPS = 1e-9;
  // Does [lo,hi] reach into the OPEN interval (min,max)? A zero-length span —
  // which is what an axis-aligned segment gives on its constant axis — counts
  // only when the point itself lies strictly between min and max.
  const overlapsOpen = (lo, hi, min, max) => (hi - lo < EPS)
    ? (lo > min + EPS && lo < max - EPS)
    : (Math.max(lo, min) < Math.min(hi, max) - EPS);

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const insideX = overlapsOpen(Math.min(a.x, b.x), Math.max(a.x, b.x), box.x, box.x + box.w);
    const insideY = overlapsOpen(Math.min(a.y, b.y), Math.max(a.y, b.y), box.y, box.y + box.h);
    if (insideX && insideY) return true;
  }
  return false;
}

/**
 * Which way is "away from the host" for a boundary event sitting on its outline?
 * The side of the host the event's centre lies nearest to: placeBoundaryEvents
 * puts an event on the bottom edge or — target above, #91 — the top edge, and
 * spreads several along it. Comparing the two centres instead would call an
 * event near the end of a wide host's edge 'left' or 'right'.
 */
function outwardFromHost(evC, hostC) {
  const cx = evC.x + evC.w / 2;
  const cy = evC.y + evC.h / 2;
  const dist = {
    up: Math.abs(cy - hostC.y),
    down: Math.abs(cy - (hostC.y + hostC.h)),
    left: Math.abs(cx - hostC.x),
    right: Math.abs(cx - (hostC.x + hostC.w)),
  };
  return Object.keys(dist).reduce((a, b) => (dist[b] < dist[a] ? b : a));
}

/**
 * The orthogonal connection used wherever a route has to be built from scratch:
 * leave the source, cross over on a mid-line, enter the target. Three sections
 * (§5.0e detour compaction, §5.2 synthetic routing, §5.5 zigzag cleanup) all
 * need this, and all three used to carry their own copy of it.
 *
 * @param {object} srcC   source box {x,y,w,h}
 * @param {object} tgtC   target box
 * @param {object} [opts]
 * @param {object} [opts.hostC]  host box, when the source is a boundary event
 * @param {number} [opts.clearance]  how far past the event to run before
 *   turning. Must stay BELOW visual-refinement.js's LANE_COMPACT_PADDING:
 *   `compactLanes` shrinks a lane to its content plus that padding and pins any
 *   waypoint caught in the vanishing strip to the new edge, while the nodes
 *   move by the full delta. A corridor further out than the padding is exactly
 *   such a waypoint, and the route would be left hanging off its own source.
 * @param {boolean} [opts.directionalHorizontal=true]  leave from the side that
 *   faces the target. §5.2 passes false because it has always exited right and
 *   entered left regardless of direction; that asymmetry predates this helper
 *   and changing it would move edges in fixtures that have golden files, so it
 *   is preserved deliberately rather than quietly "fixed" here.
 */
function orthogonalConnect(srcC, tgtC, opts = {}) {
  const {
    hostC = null,
    clearance = CFG.layout?.boundaryExitClearance ?? 12,
    directionalHorizontal = true,
  } = opts;

  const srcCx = srcC.x + srcC.w / 2;
  const srcCy = srcC.y + srcC.h / 2;
  const tgtCx = tgtC.x + tgtC.w / 2;
  const tgtCy = tgtC.y + tgtC.h / 2;

  const dx = Math.abs(tgtCx - srcCx);
  const dy = Math.abs(tgtCy - srcCy);

  let route;
  if (dy > dx) {
    const srcExit  = { x: srcCx, y: srcCy > tgtCy ? srcC.y : srcC.y + srcC.h };
    const tgtEntry = { x: tgtCx, y: srcCy > tgtCy ? tgtC.y + tgtC.h : tgtC.y };
    const midY = (srcExit.y + tgtEntry.y) / 2;
    route = [srcExit, { x: srcCx, y: midY }, { x: tgtCx, y: midY }, tgtEntry];
  } else {
    const goRight = directionalHorizontal ? tgtCx > srcCx : true;
    const srcExit  = { x: goRight ? srcC.x + srcC.w : srcC.x, y: srcCy };
    const tgtEntry = { x: goRight ? tgtC.x : tgtC.x + tgtC.w, y: tgtCy };
    const midX = (srcExit.x + tgtEntry.x) / 2;
    route = [srcExit, { x: midX, y: srcCy }, { x: midX, y: tgtCy }, tgtEntry];
  }

  // A boundary event straddles its host's outline, so half of it is inside the
  // host. The side-choice above only asks where the target is, which for a
  // target on the far side of the host means leaving through the host's body —
  // the flow then reads as if it came out of the activity itself. Only rebuild
  // when that actually happened: running ALONG the outline is normal, and the
  // space directly outward is often occupied by the host's own artifacts.
  if (hostC && entersInterior(route, hostC)) {
    route = boundaryOutwardRoute(srcC, tgtC, hostC, clearance);
  }
  return route;
}

/**
 * Leave the boundary event on the side facing away from its host, then work
 * back towards the target.
 *
 * Only the vertical case is built out, because `placeBoundaryEvents` puts every
 * boundary event on its host's bottom or top edge (#91: top when the target lies
 * above); `outwardFromHost` derives which, so the corridor runs below or above
 * the host accordingly. A left or right edge would need its own case here.
 */
function boundaryOutwardRoute(srcC, tgtC, hostC, clearance) {
  const srcCx = srcC.x + srcC.w / 2;
  const tgtCx = tgtC.x + tgtC.w / 2;
  const tgtCy = tgtC.y + tgtC.h / 2;
  const down = outwardFromHost(srcC, hostC) !== 'up';

  const exitY = down ? srcC.y + srcC.h : srcC.y;
  const corridorY = down ? exitY + clearance : exitY - clearance;

  // Target on the same side we just left towards: one turn is enough.
  if (down ? tgtCy > corridorY : tgtCy < corridorY) {
    const entryX = tgtCx >= srcCx ? tgtC.x : tgtC.x + tgtC.w;
    return [{ x: srcCx, y: exitY }, { x: srcCx, y: tgtCy }, { x: entryX, y: tgtCy }];
  }

  // Target lies back past the host. Coming straight back up would re-enter the
  // host — and when the target sits directly above the event the "detour" would
  // collapse into a line retracing itself. Step clear of the host sideways
  // first. Only needed while the return column still overlaps the host.
  const overlapsHost = tgtCx > hostC.x && tgtCx < hostC.x + hostC.w;
  const entryY = down ? tgtC.y + tgtC.h : tgtC.y;
  if (!overlapsHost) {
    return [
      { x: srcCx, y: exitY },
      { x: srcCx, y: corridorY },
      { x: tgtCx, y: corridorY },
      { x: tgtCx, y: entryY },
    ];
  }

  const viaLeft = tgtCx <= hostC.x + hostC.w / 2;
  const columnX = viaLeft ? hostC.x - clearance : hostC.x + hostC.w + clearance;
  const entryX = viaLeft ? tgtC.x : tgtC.x + tgtC.w;
  return [
    { x: srcCx, y: exitY },
    { x: srcCx, y: corridorY },
    { x: columnX, y: corridorY },
    { x: columnX, y: tgtCy },
    { x: entryX, y: tgtCy },
  ];
}

function findNodeInAllProcesses(nodeId, processes) {
  for (const p of processes) {
    for (const n of (p.nodes || [])) {
      if (n.id === nodeId) return n;
      // Search inside expanded subprocesses (1 level)
      if (n.isExpanded && n.nodes) {
        const child = n.nodes.find(c => c.id === nodeId);
        if (child) return child;
      }
    }
  }
  return null;
}

/** Minimum free space (px) between two boundary events side by side on a host's edge. */
const BOUNDARY_EVENT_GAP = 4;

/** Px a boundary event may reach into a marker without hiding any of it: touching edges. */
const MARKER_TOUCH = 1;

/** Px of the marker `{ x0, x1 }` hidden by events `width` px wide centred on `centres`. */
function hiddenPx({ x0, x1 }, centres, width) {
  const parts = centres.map(x => [Math.max(x - width / 2, x0), Math.min(x + width / 2, x1)])
    .filter(([from, to]) => to - from > MARKER_TOUCH)
    .sort((a, b) => a[0] - b[0]);
  let sum = 0, end = -Infinity;
  for (const [from, to] of parts) {
    sum += Math.max(0, to - Math.max(from, end));
    end = Math.max(end, to);
  }
  return sum;
}

/**
 * Where the events on a host's bottom edge go, as fractions of its width `hostW`, ascending or as
 * `evenly` has them. `markers` are the host's (taskMarkerSpans), `eventW` the widest event's width.
 * Tried are `target`, the slots towards the events' targets, and their mirror image; acceptable is
 * one on which the events stand side by side, no marker gets more px hidden than with `evenly` and
 * fewer are hidden in all. The acceptable one that hides least wins, `target` on a tie; with none,
 * `evenly` itself is returned.
 */
function slotsClearOfMarkers(markers, evenly, target, hostW, eventW) {
  const hidden = (slots) => markers.map(m => hiddenPx(m, slots.map(s => (s - 0.5) * hostW), eventW));
  const total = (px) => px.reduce((a, b) => a + b, 0);
  const EPS = 1e-6;
  const now = hidden(evenly);
  let best = evenly, least = total(now);
  for (const slots of [target, target.map(s => 1 - s).reverse()]) {
    const then = hidden(slots);
    if (slots.every((s, i) => i === 0 || (s - slots[i - 1]) * hostW >= eventW + BOUNDARY_EVENT_GAP)
      && then.every((px, i) => px <= now[i] + EPS)
      && total(then) < least - EPS) {
      best = slots;
      least = total(then);
    }
  }
  return best;
}

/**
 * Position boundary events on the border of their host activity.
 *
 * ELK never sees boundary events (layout.js filters them out and re-anchors
 * their sequence flows on the host), so nothing has assigned them coordinates
 * yet. They straddle the host's bottom edge — BPMN convention and bpmn.io's own
 * default — unless the target of the event's outgoing flow lies ABOVE the host:
 * then the top edge, so that the flow leaves towards its target instead of
 * running down, round the host and back up past whatever stands beside it (#91:
 * realistic-collaboration's timer flow to "Send reminder" in the lane above ran
 * through the gateway next to its host). "Above" is decided once, here, in the
 * order the bands will have after §5.0a: a target in another lane of the same
 * process is above when its lane comes first in `proc.lanes` (the order §5.0a
 * stacks; with nested lanes the lane tree depth-first, a parent's own nodes
 * ahead of its child lanes); in the same lane, or in a process without lanes,
 * when its whole ELK box lies above the host's top. Same band, to the side or
 * below: bottom, as before. So is every case the lane order cannot decide —
 * host or target without a lane in a process that has lanes — because ELK's
 * positions there predate the restacking. An event without an outgoing
 * flow stays at the bottom. Several events
 * on one host are spread evenly across their side, each side on its own. Where
 * that hides markers the host draws on its bottom edge (taskMarkerSpans), the
 * bottom takes the slots of the top edge or their mirror image instead, where
 * that hides less of them (slotsClearOfMarkers).
 *
 * Mutates `coords` in place. Hosts without coordinates are skipped, which
 * leaves the boundary event unplaced rather than placing it at (0,0).
 *
 * @returns Map of each placed boundary event's id to its host's id
 */

function placeBoundaryEvents(coords, allProcesses) {
  const byHost = idMap();
  const procOf = idMap();
  const collect = (nodes, proc) => {
    for (const n of nodes || []) {
      if (isBoundaryEvent(n) && n.attachedTo) { (byHost[n.attachedTo] ||= []).push(n); procOf[n.id] = proc; }
      if (n.nodes) collect(n.nodes, proc);
    }
  };
  for (const p of allProcesses) collect(p.nodes, p);

  // The first outgoing flow of each node decides; a boundary event has one in every fixture.
  const targetOf = idMap();
  for (const p of allProcesses) {
    for (const e of flattenProcessEdges(p)) if (targetOf[e.source] === undefined) targetOf[e.source] = e.target;
  }
  const nodeById = idMap();
  for (const p of allProcesses) for (const n of flattenProcessNodes(p.nodes || [])) nodeById[n.id] = n;

  const sideFor = (ev, host) => {
    const tgtId = targetOf[ev.id];
    const tgt = coords[tgtId];
    if (!tgt) return 'bottom';
    const proc = procOf[ev.id];
    const order = flattenLanes(proc.lanes).map(l => l.id);
    if (order.length) {
      // A process with lanes: §5.0a will restack the bands, so ELK's y says nothing across bands.
      // Both must be in a band (the lane tree depth-first is the band order); anything else (a
      // subprocess child without a lane) keeps the bottom edge rather than guess from pre-restack
      // positions.
      const hi = order.indexOf(laneOfNode(nodeById[ev.attachedTo], proc));
      const ti = order.indexOf(laneOfNode(nodeById[tgtId], proc));
      if (hi < 0 || ti < 0) return 'bottom';
      if (hi !== ti) return ti < hi ? 'top' : 'bottom';
    }
    // Same band, or no lanes at all: both move together from here on, so ELK's y decides.
    return tgt.y + tgt.h <= host.y ? 'top' : 'bottom';
  };

  // Where the events on a host's top edge go, as fractions of its width, in `events` order (which
  // this sorts by target x, so their flows do not cross each other on the way up). The middle of
  // the top edge is where a flow coming down into the host docks (§5.2 enters a target at the
  // middle of the side facing its source), so no event goes there: all targets to the right (or
  // straight above) — spread over the right half; all to the left — the left half; mixed, or when
  // the half is too narrow for the events side by side — over the whole edge on n + 2 slots, the
  // one nearest the middle left out.
  const topEdgeSlots = (events, host) => {
    const cx = host.x + host.w / 2;
    const tx = (ev) => { const t = coords[targetOf[ev.id]]; return t ? t.x + t.w / 2 : cx; };
    events.sort((a, b) => tx(a) - tx(b));
    const n = events.length;
    const widest = Math.max(...events.map(ev => (SHAPE[ev.type] || { w: 36 }).w));
    const fits = (slots) => slots.every((s, i) => i === 0 || (s - slots[i - 1]) * host.w >= widest + BOUNDARY_EVENT_GAP);
    const half = (from) => events.map((_, i) => from + 0.5 * (i + 1) / (n + 1));
    const all = Array.from({ length: n + 1 }, (_, k) => (k + 1) / (n + 2));
    const whole = all.sort((a, b) => Math.abs(b - 0.5) - Math.abs(a - 0.5)).slice(0, n).sort((a, b) => a - b);
    if (events.every(ev => tx(ev) >= cx) && fits(half(0.5))) return half(0.5);
    if (events.every(ev => tx(ev) < cx) && fits(half(0))) return half(0);
    return whole;
  };

  // The bottom edge: `evenly`, or the places slotsClearOfMarkers picks among the top edge's slots
  // and their mirror image. `events` is left as it is; other slots come with the order they are
  // meant for, by target x, so that the flows do not cross.
  const clearOfMarkers = (events, evenly, host, node) => {
    const markers = node ? taskMarkerSpans(node) : [];
    const order = [...events];
    const target = topEdgeSlots(order, host);
    const widest = Math.max(...events.map(ev => (SHAPE[ev.type] || { w: 36 }).w));
    const slots = slotsClearOfMarkers(markers, evenly, target, host.w, widest);
    return slots === evenly ? { order: events, slots } : { order, slots };
  };

  // Maps each placed event to its host. A Set of ids would be enough to know
  // WHICH routes to discard, but routing them again also needs to know what to
  // stay out of, so the host travels with the id.
  const placed = new Map();
  for (const [hostId, events] of Object.entries(byHost)) {
    const host = coords[hostId];
    if (!host) continue;
    const sides = { top: [], bottom: [] };
    for (const ev of events) sides[sideFor(ev, host)].push(ev);
    for (const [side, onSide] of Object.entries(sides)) {
      let order = onSide;
      let slots = onSide.map((_, i) => (i + 1) / (onSide.length + 1));
      if (side === 'top') slots = topEdgeSlots(onSide, host);
      else ({ order, slots } = clearOfMarkers(onSide, slots, host, nodeById[hostId]));
      order.forEach((ev, i) => {
        const sz = SHAPE[ev.type] || { w: 36, h: 36 };
        coords[ev.id] = {
          x: host.x + host.w * slots[i] - sz.w / 2,
          y: (side === 'top' ? host.y : host.y + host.h) - sz.h / 2,
          w: sz.w,
          h: sz.h,
        };
        placed.set(ev.id, hostId);
      });
    }
  }
  return placed;
}

// clipOrthogonal and its three helpers below (clipCircleOrthogonal, clipDiamondOrthogonal,
// clipRectOrthogonal) stay here rather than moving to shared/geometry.js with clipStraight and
// clipToRect, even though they know no more about BPMN's semantics than those two did — the
// dispatcher branches on isEvent(type)/isGateway(type), but the three helpers it dispatches to are
// themselves plain shape maths. They stay anyway: shared/ takes what a second notation
// demonstrably imports, not everything that could be phrased format-independently. DMN's
// requirement connections are straight lines (DMN 1.3 §6.2.2 prescribes arrowheads and line style,
// not routing), so DMN only ever needed the straight clip. A diamond is, in this repository, a
// BPMN gateway and nothing else — DMN has none, ArchiMate has none — so under the broader rule
// clipDiamondOrthogonal would sit in shared/ unused forever.

/**
 * Orthogonal clipping: project endpoint onto shape boundary while keeping
 * the segment axis (horizontal or vertical) intact.
 *
 * @param shape   {x,y,w,h} of the actual BPMN shape
 * @param type    BPMN element type
 * @param edgePt  the endpoint to clip (start or end of the path)
 * @param nextPt  the adjacent point (determines segment direction)
 * @param role    'source' or 'target'
 */
function clipOrthogonal(shape, type, edgePt, nextPt, role) {
  const cx = shape.x + shape.w / 2;
  const cy = shape.y + shape.h / 2;

  // Determine if segment is horizontal or vertical
  const dx = Math.abs(nextPt.x - edgePt.x);
  const dy = Math.abs(nextPt.y - edgePt.y);
  const isHorizontal = dx >= dy;

  if (isEvent(type)) {
    const r = shape.w / 2;
    return clipCircleOrthogonal(cx, cy, r, nextPt, isHorizontal);
  }
  if (isGateway(type)) {
    return clipDiamondOrthogonal(shape, nextPt, isHorizontal);
  }
  // Activity / rectangle
  return clipRectOrthogonal(shape, nextPt, isHorizontal);
}

/**
 * Circle: for horizontal approach, place point at cx ± r on the y-level of nextPt.
 * For vertical approach, place at cy ± r on the x-level of nextPt.
 */
function clipCircleOrthogonal(cx, cy, r, nextPt, isHorizontal) {
  if (isHorizontal) {
    // Horizontal segment: keep y from nextPt, compute x on circle boundary
    const y = nextPt.y;
    const dyc = y - cy;
    // Clamp: if nextPt.y is outside the circle, snap to center height
    if (Math.abs(dyc) >= r) {
      return { x: nextPt.x > cx ? cx + r : cx - r, y: cy };
    }
    const xOffset = Math.sqrt(r * r - dyc * dyc);
    const x = nextPt.x > cx ? cx + xOffset : cx - xOffset;
    return { x, y };
  } else {
    // Vertical segment: keep x from nextPt, compute y on circle boundary
    const x = nextPt.x;
    const dxc = x - cx;
    if (Math.abs(dxc) >= r) {
      return { x: cx, y: nextPt.y > cy ? cy + r : cy - r };
    }
    const yOffset = Math.sqrt(r * r - dxc * dxc);
    const y = nextPt.y > cy ? cy + yOffset : cy - yOffset;
    return { x, y };
  }
}

/**
 * Diamond: for horizontal approach, find x where the diamond edge crosses the y-level.
 * For vertical, find y where the diamond edge crosses the x-level.
 * Diamond with center (cx,cy) and half-widths (hw,hh):
 *   |x-cx|/hw + |y-cy|/hh = 1
 */
function clipDiamondOrthogonal(shape, nextPt, isHorizontal) {
  const cx = shape.x + shape.w / 2;
  const cy = shape.y + shape.h / 2;
  const hw = shape.w / 2, hh = shape.h / 2;

  if (isHorizontal) {
    const y = nextPt.y;
    const dyc = Math.abs(y - cy);
    if (dyc >= hh) {
      // Outside diamond vertically, snap to tip
      return { x: cx, y: nextPt.y > cy ? cy + hh : cy - hh };
    }
    const xOffset = hw * (1 - dyc / hh);
    const x = nextPt.x > cx ? cx + xOffset : cx - xOffset;
    return { x, y };
  } else {
    const x = nextPt.x;
    const dxc = Math.abs(x - cx);
    if (dxc >= hw) {
      return { x: nextPt.x > cx ? cx + hw : cx - hw, y: cy };
    }
    const yOffset = hh * (1 - dxc / hw);
    const y = nextPt.y > cy ? cy + yOffset : cy - yOffset;
    return { x, y };
  }
}

/**
 * Rectangle: for horizontal approach, x = left or right edge, y stays.
 * For vertical, y = top or bottom edge, x stays.
 */
function clipRectOrthogonal(shape, nextPt, isHorizontal) {
  if (isHorizontal) {
    const y = nextPt.y;
    // Clamp y to be within the rect
    const clampedY = Math.max(shape.y, Math.min(shape.y + shape.h, y));
    const x = nextPt.x > shape.x + shape.w / 2 ? shape.x + shape.w : shape.x;
    return { x, y: clampedY };
  } else {
    const x = nextPt.x;
    const clampedX = Math.max(shape.x, Math.min(shape.x + shape.w, x));
    const y = nextPt.y > shape.y + shape.h / 2 ? shape.y + shape.h : shape.y;
    return { x: clampedX, y };
  }
}

/**
 * Pick natural endpoint ports for a message flow based on the relative position
 * of source and target shapes. Returns { sx, sy, ex, ey } in absolute coords.
 *
 * Convention (matching bpmn.io):
 * - If source is ABOVE target: exit source bottom, enter target top (downward)
 * - If source is BELOW target: exit source top, enter target bottom (upward)
 *
 * Used by message-flow rendering in svg.js and bpmn-xml.js, and by
 * coordinates.js for message-flow label positioning. Falling back to the
 * legacy bottom→top behavior would be wrong for upward flows (e.g., a
 * service-pool merge gateway sending a response back to a customer pool).
 */
export function messageFlowPorts(srcCoord, tgtCoord) {
  const sCenterY = (srcCoord.y || 0) + (srcCoord.h || 0) / 2;
  const tCenterY = (tgtCoord.y || 0) + (tgtCoord.h || 0) / 2;
  const sxCenter = (srcCoord.x || 0) + (srcCoord.w || 0) / 2;
  const exCenter = (tgtCoord.x || 0) + (tgtCoord.w || 0) / 2;
  const downward = sCenterY < tCenterY;
  return {
    sx: sxCenter,
    sy: downward ? (srcCoord.y || 0) + (srcCoord.h || 0) : (srcCoord.y || 0),
    ex: exCenter,
    ey: downward ? (tgtCoord.y || 0) : (tgtCoord.y || 0) + (tgtCoord.h || 0),
  };
}

// ─── Message flows and the shapes they pass ────────────────────────────────
// Tunables in config.json → layout.messageFlowAvoidance. The clearance is config.json →
// layout.shapeClearance, the same one edge-simplify.js keeps for sequence flows (NODE_PADDING).
const MF_AVOID = {
  portInset: CFG.layout?.messageFlowAvoidance?.portInset ?? 10,
  columnStep: CFG.layout?.messageFlowAvoidance?.columnStep ?? 10,
  detourReach: CFG.layout?.messageFlowAvoidance?.detourReach ?? 600,
};
const MF_CLEARANCE = CFG.layout?.shapeClearance ?? 4;

/**
 * Shapes a message flow must not run through: every node box but its own two endpoints, except a
 * group (drawn to be overlapped) and a box containing an endpoint (the expanded subprocess a flow
 * starts or ends in — entering it is unavoidable).
 */
function messageFlowObstacles(mf, coords, srcCoord, tgtCoord, typeOf) {
  const contains = (o, i) => !!i && o.x <= i.x && o.y <= i.y && o.x + o.w >= i.x + i.w && o.y + o.h >= i.y + i.h;
  return Object.entries(coords)
    .filter(([id, b]) => id !== mf.source && id !== mf.target && typeOf[id] !== 'group'
      && !contains(b, srcCoord) && !contains(b, tgtCoord))
    .map(([, b]) => b);
}

function verticalClear(x, y0, y1, obstacles) {
  const lo = Math.min(y0, y1), hi = Math.max(y0, y1);
  return obstacles.every(b =>
    x <= b.x - MF_CLEARANCE || x >= b.x + b.w + MF_CLEARANCE || hi <= b.y || lo >= b.y + b.h);
}

/**
 * Port x positions on a shape's top/bottom edge, centre first, then outward one step at a time.
 * Only an activity offers more than its centre: on a circle or a diamond any other x is off the
 * outline. A participant endpoint (no entry in `coords`) offers its whole band only with
 * `layout.alignParticipantPorts` on; off, it keeps its centre, as before.
 */
function portColumns(x0, shape, movable) {
  const out = [x0];
  if (!movable) return out;
  const lo = shape.x + MF_AVOID.portInset;
  const hi = shape.x + shape.w - MF_AVOID.portInset;
  for (let k = 1; x0 - k * MF_AVOID.columnStep >= lo || x0 + k * MF_AVOID.columnStep <= hi; k++) {
    for (const x of [x0 - k * MF_AVOID.columnStep, x0 + k * MF_AVOID.columnStep]) {
      if (x >= lo && x <= hi) out.push(x);
    }
  }
  return out;
}

/** Nearest x to x0 (left first at equal distance) whose span y0..y1 is clear, or null. */
function nearestClearColumn(x0, y0, y1, obstacles) {
  for (let d = 0; d <= MF_AVOID.detourReach; d += MF_AVOID.columnStep) {
    for (const x of (d === 0 ? [x0] : [x0 - d, x0 + d])) {
      if (verticalClear(x, y0, y1, obstacles)) return x;
    }
  }
  return null;
}

function horizontalClear(y, x0, x1, obstacles) {
  const lo = Math.min(x0, x1), hi = Math.max(x0, x1);
  return obstacles.every(b =>
    y <= b.y - MF_CLEARANCE || y >= b.y + b.h + MF_CLEARANCE || hi <= b.x || lo >= b.x + b.w);
}

/**
 * A leg from a port at (px, py) to farY that no port column clears, because a shape of the flow's
 * own participant sits in every column (the task in the next lane below the sender). Step to
 * halfway between the port and that shape, across to the nearest column clear from there to
 * farY, then on. Returns the leg's points (the last one at farY) or null. The jog lies inside the
 * endpoint's own participant by construction: the first blocking shape is the nearest one.
 */
function jogLeg(px, py, farY, obstacles) {
  const dir = Math.sign(farY - py);
  const blockers = obstacles.filter(b => px > b.x - MF_CLEARANCE && px < b.x + b.w + MF_CLEARANCE
    && Math.max(py, farY) > b.y && Math.min(py, farY) < b.y + b.h);
  if (!blockers.length) return null;
  const first = dir > 0 ? Math.min(...blockers.map(b => b.y)) : Math.max(...blockers.map(b => b.y + b.h));
  const jogY = (py + first) / 2;
  if ((jogY - py) * dir <= 0 || !verticalClear(px, py, jogY, obstacles)) return null;
  for (let d = MF_AVOID.columnStep; d <= MF_AVOID.detourReach; d += MF_AVOID.columnStep) {
    for (const x of [px - d, px + d]) {
      if (horizontalClear(jogY, px, x, obstacles) && verticalClear(x, jogY, farY, obstacles)) {
        return [{ x: px, y: py }, { x: px, y: jogY }, { x, y: jogY }, { x, y: farY }];
      }
    }
  }
  return null;
}

/**
 * Where a message flow's legs go, before fan-out. A point on a corridor carries `corridor`
 * (its un-fanned y) instead of `y`; routeMessageFlows resolves it once every flow's corridors are
 * known.
 *  - straight and clear: one vertical segment, as before;
 *  - otherwise out of the source in the first port column that clears the source leg, across in
 *    the corridor next to the source's participant, into the target in the first column that
 *    clears the target leg;
 *  - if no target column clears it, the leg crosses a shape of a participant in between: detour —
 *    across to the nearest clear column, down to the corridor next to the TARGET's participant,
 *    across, and in. Both horizontal legs lie in participant gaps, never in a pool body;
 *  - a leg that no column clears because of a shape in the endpoint's OWN participant jogs inside
 *    that participant (jogLeg) — the one place a horizontal leg may lie in a pool body;
 *  - a leg nothing clears keeps today's centre column (not made worse; the bench reports it).
 *
 * `align` (`layout.alignParticipantPorts`, set only when exactly one endpoint is a participant):
 * the participant's port is not the middle of its band but level with the other end — first a
 * straight vertical in any of the shape's port columns the participant can take, else the corridor
 * route with the participant's port in the column the shape's leg actually uses, so the corridor
 * leg does not bend for nothing. `align.free(x, end)` clamps x to the band and moves it off the
 * ports earlier flows took on the same band edge.
 */
function planMessageFlow(mf, srcCoord, tgtCoord, poolCoords, obstacles, movable, align = null) {
  let { sx, sy, ex, ey } = messageFlowPorts(srcCoord, tgtCoord);
  // An aligned flow without a corridor leg has nothing to carry its label: `labelSeg` is the stretch
  // of its vertical at x in the gap next to the source's participant, where the corridor leg would
  // have been.
  const gapSeg = (x) => {
    const g = align && participantGap(sy, ey, poolCoords);
    return g && g.bottom > g.top ? { labelSeg: [{ x, y: g.top }, { x, y: g.bottom }] } : {};
  };
  const straight = (x) => ({ corridors: [], points: [{ x, y: sy }, { x, y: ey }], ...gapSeg(x) });
  if (align) {
    const [end, x0, shape, mov] = align.target
      ? ['target', sx, srcCoord, movable.source] : ['source', ex, tgtCoord, movable.target];
    const x = portColumns(x0, shape, mov).find(x => align.free(x, end) === x && verticalClear(x, sy, ey, obstacles));
    if (x !== undefined) return straight(x);
    if (align.target) ex = align.free(sx, 'target');
    else sx = align.free(ex, 'source');
  }
  if (Math.abs(sx - ex) < 2 && verticalClear(sx, sy, ey, obstacles)) {
    return { corridors: [], points: [{ x: sx, y: sy }, { x: ex, y: ey }] };
  }
  const c = participantGapY(sy, ey, poolCoords);
  if (align?.source) {
    // The participant's leg drops straight to the corridor: put it in the target's first clear column.
    const tCol = portColumns(ex, tgtCoord, movable.target).find(x => verticalClear(x, c, ey, obstacles));
    if (tCol !== undefined) sx = align.free(tCol, 'source');
  }
  const sCols = portColumns(sx, srcCoord, movable.source);
  const sCol = sCols.find(x => verticalClear(x, sy, c, obstacles));
  let head;
  if (sCol !== undefined) head = [{ x: sCol, y: sy }, { x: sCol, corridor: c }];
  else {
    const jog = sCols.map(x => jogLeg(x, sy, c, obstacles)).find(Boolean);
    head = jog
      ? [...jog.slice(0, -1), { x: jog[jog.length - 1].x, corridor: c }]
      : [{ x: sx, y: sy }, { x: sx, corridor: c }];
  }
  // The participant's port follows the column the source's leg actually took.
  if (align?.target) ex = align.free(head[head.length - 1].x, 'target');
  const tCols = portColumns(ex, tgtCoord, movable.target);
  const direct = tCols.find(x => verticalClear(x, c, ey, obstacles));
  if (direct !== undefined) {
    // Down one column (a centre-aligned pair that a shifted port column clears): the corridor
    // point is collinear and drops out, so the flow takes no fan slot in the corridor.
    const straight = Math.abs(head[head.length - 1].x - direct) < 1e-6;
    return { corridors: straight ? [] : [c], points: [...head, { x: direct, corridor: c }, { x: direct, y: ey }],
      ...(straight ? gapSeg(direct) : {}) };
  }
  const t = participantGapY(ey, sy, poolCoords);
  if (Math.abs(t - c) > 1) {
    const tCol = tCols.find(x => verticalClear(x, t, ey, obstacles));
    const dx = tCol === undefined ? null : nearestClearColumn(tCol, c, t, obstacles);
    if (dx !== null) {
      return { corridors: [c, t], points: [...head,
        { x: dx, corridor: c }, { x: dx, corridor: t }, { x: tCol, corridor: t }, { x: tCol, y: ey }] };
    }
  }
  // The target's own participant blocks every column between the corridor next to the source and
  // the target (or the detour corridor and the target): jog inside the target's participant.
  const jogFrom = Math.abs(t - c) > 1 ? t : c;
  const tailJog = tCols.map(x => jogLeg(x, ey, jogFrom, obstacles)).find(Boolean);
  if (tailJog) {
    const back = tailJog.slice().reverse();                      // from jogFrom down to the port
    const entry = { x: back[0].x, corridor: jogFrom };
    if (jogFrom === c) return { corridors: [c], points: [...head, entry, ...back.slice(1)] };
    const dx = nearestClearColumn(back[0].x, c, jogFrom, obstacles);
    if (dx !== null) {
      return { corridors: [c, jogFrom], points: [...head, { x: dx, corridor: c }, { x: dx, corridor: jogFrom }, entry, ...back.slice(1)] };
    }
  }
  return { corridors: [c], points: [...head, { x: ex, corridor: c }, { x: ex, y: ey }] };
}

/**
 * Where the message flows a view moved from a hidden step to its pool dock (view-reduce.js, H23;
 * `lc._reduction.moved`): only a flow whose both ends are now participants (the hidden step's pool
 * and a black box, or two pools) — one with a drawn shape at its other end docks level with that
 * shape (routeMessageFlows). The port lies between the drawn neighbours the hidden step was bridged
 * between (the centres of the leftmost and rightmost of them); the flows sharing those neighbours on
 * one pool are spread evenly over that span, in lc.messageFlows order, or, when the span is too
 * narrow, side by side around its middle one label width plus `layout.edgeLabelGap` on either side
 * apart. Last, the columns of one pool are taken from left to right and each is pushed right until it
 * keeps that distance from the one before, so two groups side by side do not run into each other.
 * When both ends of a flow were moved, the source end's neighbours decide. Returns flow key → x,
 * unclamped (routeMessageFlows keeps it inside each band). Empty when nothing was moved, so every
 * other diagram is routed as before.
 */
function movedFlowColumns(lc, coords, isParticipant) {
  const moved = lc._reduction?.moved;
  const columns = new Map();
  if (!(moved instanceof Map) || moved.size === 0) return columns;
  const gap = CFG.layout?.edgeLabelGap ?? 4;
  const groups = new Map();
  for (const mf of (lc.messageFlows || [])) {
    const ends = moved.get(mf.id);
    if (!ends || !isParticipant(mf.source) || !isParticipant(mf.target)) continue;
    const [pool, near] = ends.source ? [mf.source, ends.source] : [mf.target, ends.target];
    const xs = near.filter((id) => coords[id]).map((id) => coords[id].x + coords[id].w / 2);
    if (!xs.length) continue;
    const lo = Math.min(...xs), hi = Math.max(...xs);
    const key = `${pool}|${lo}|${hi}`;
    if (!groups.has(key)) groups.set(key, { pool, lo, hi, flows: [] });
    groups.get(key).flows.push(mf);
  }
  const perPool = new Map();
  for (const { pool, lo, hi, flows } of groups.values()) {
    const n = flows.length;
    const width = Math.max(0, ...flows.map((mf) => (mf.name ? edgeLabelLayout(mf.name).w : 0)));
    const minStep = Math.max(MF_AVOID.columnStep, width + 2 * gap);
    const even = (hi - lo) / (n + 1);
    if (!perPool.has(pool)) perPool.set(pool, []);
    flows.forEach((mf, i) => {
      const x = even >= minStep ? lo + (i + 1) * even : (lo + hi) / 2 + (i - (n - 1) / 2) * minStep;
      perPool.get(pool).push({ key: messageFlowKey(mf), x, minStep });
    });
  }
  for (const list of perPool.values()) {
    list.sort((a, b) => a.x - b.x);   // stable: equal x keep lc.messageFlows order
    list.forEach((c, i) => {
      if (i > 0) c.x = Math.max(c.x, list[i - 1].x + list[i - 1].minStep);
      columns.set(c.key, c.x);
    });
  }
  return columns;
}

/** Drops repeated points and the middle one of three collinear points. */
function withoutRedundantPoints(pts) {
  const same = (a, b) => Math.abs(a - b) < 1e-6;
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && same(last.x, p.x) && same(last.y, p.y)) continue;
    if (out.length >= 2) {
      const a = out[out.length - 2];
      if ((same(a.x, last.x) && same(last.x, p.x)) || (same(a.y, last.y) && same(last.y, p.y))) out.pop();
    }
    out.push(p);
  }
  return out;
}

/**
 * Route message flows and place their labels. MUTATES coordMap.
 *
 * Deliberately NOT part of buildCoordinateMap: a message flow's horizontal leg
 * has to lie in the gap between two participants, and that gap is only final
 * once every pass that moves participants has run — including the opt-in
 * visual-refinement ones. Routed any earlier, a later pass silently invalidates
 * the invariant: measured with lane compaction on, three of eight legs ended up
 * inside a pool body.
 *
 * Message flows depend on final participant and node geometry, and nothing
 * except the two renderers depends on them. They are a leaf of the dependency
 * chain, so they belong at its end.
 *
 * It also keeps a flow out of the shapes of the participants it passes — see planMessageFlow.
 *
 * A message flow a view moved from a hidden step to its pool (`lc._reduction.moved`) does not dock
 * at the middle of the pool: between two participants at the column movedFlowColumns gives it (on
 * both ends, so the line runs straight), with a drawn shape at its other end level with that shape,
 * as `layout.alignParticipantPorts` docks every such flow. Its ports keep `columnStep` from the
 * other ports taken on the same band edge.
 */
function routeMessageFlows(coordMap, lc, { alignParticipantPorts = CFG.layout?.alignParticipantPorts !== false } = {}) {
  const { coords, poolCoords, edgeCoords, edgeLabels } = coordMap;

  // Fall back to poolCoords: a message flow may end on a black-box participant,
  // which has no entry in `coords`.
  const shapes = (mf) => [
    coords[mf.source] || poolCoords[mf.source],
    coords[mf.target] || poolCoords[mf.target],
  ];
  const typeOf = idMap();
  for (const proc of (lc.pools || [lc])) {
    for (const n of flattenProcessNodes(proc.nodes)) typeOf[n.id] = n.type;
  }
  const movable = (id) => !!coords[id] && !!typeOf[id] && !isEvent(typeOf[id]) && !isGateway(typeOf[id]);
  // A participant endpoint: a black-box pool, or an expanded pool named as an endpoint.
  const isParticipant = (id) => !coords[id] && !!poolCoords[id];
  // layout.alignParticipantPorts: ports already taken per participant band edge ("id|y"), in
  // lc.messageFlows order — a later flow's port keeps columnStep from them.
  const taken = new Map();
  const clampToBand = (x, band) =>
    Math.min(Math.max(x, band.x + MF_AVOID.portInset), band.x + band.w - MF_AVOID.portInset);
  const freePort = (x0, band, used) => {
    const x = clampToBand(x0, band);
    const isFree = (c) => used.every(u => Math.abs(c - u) >= MF_AVOID.columnStep);
    if (isFree(x)) return x;
    for (let k = 1; k * MF_AVOID.columnStep <= band.w; k++) {
      for (const c of [x - k * MF_AVOID.columnStep, x + k * MF_AVOID.columnStep]) {
        if (c === clampToBand(c, band) && isFree(c)) return c;
      }
    }
    return x;
  };

  // First pass: every flow's plan and the corridors it uses — needed before routing, so that the
  // fan-out spacing can shrink to fit instead of saturating. A detoured flow uses two corridors.
  const plans = new Map();
  const perCorridor = {};
  const movedColumns = movedFlowColumns(lc, coords, isParticipant);
  const movedFlows = lc._reduction?.moved instanceof Map ? lc._reduction.moved : new Map();
  // A flow between two participants that was not moved docks at the middle of both bands: the
  // moved ones keep off those ports too.
  if (movedColumns.size > 0) {
    for (const mf of (lc.messageFlows || [])) {
      const [s, t] = shapes(mf);
      if (!s || !t || movedColumns.has(messageFlowKey(mf)) || !isParticipant(mf.source) || !isParticipant(mf.target)) continue;
      const { sx, sy, ex, ey } = messageFlowPorts(s, t);
      for (const [k, x] of [[`${mf.source}|${sy}`, sx], [`${mf.target}|${ey}`, ex]]) taken.set(k, [...(taken.get(k) ?? []), x]);
    }
  }
  for (const mf of (lc.messageFlows || [])) {
    const [s, t] = shapes(mf);
    if (!s || !t) continue;
    const key = messageFlowKey(mf);
    const end = { source: isParticipant(mf.source), target: isParticipant(mf.target) };
    if (movedColumns.has(key)) {
      // A moved flow between two participants: both ports in its column, each kept in its band and
      // off the ports taken on that band edge.
      const { sy, ey } = messageFlowPorts(s, t);
      const sKey = `${mf.source}|${sy}`, tKey = `${mf.target}|${ey}`;
      const sx = freePort(movedColumns.get(key), s, taken.get(sKey) ?? []);
      const ex = freePort(sx, t, taken.get(tKey) ?? []);
      taken.set(sKey, [...(taken.get(sKey) ?? []), sx]);
      taken.set(tKey, [...(taken.get(tKey) ?? []), ex]);
      const plan = planMessageFlow(mf, { ...s, x: sx, w: 0 }, { ...t, x: ex, w: 0 }, poolCoords,
        messageFlowObstacles(mf, coords, s, t, typeOf), { source: false, target: false });
      plans.set(key, plan);
      for (const c of plan.corridors) (perCorridor[Math.round(c)] ??= []).push(key);
      continue;
    }
    let align = null;
    if ((alignParticipantPorts || movedFlows.has(mf.id)) && end.source !== end.target) {
      const { sy, ey } = messageFlowPorts(s, t);
      const edgeKey = end.target ? `${mf.target}|${ey}` : `${mf.source}|${sy}`;
      const band = end.target ? t : s;
      align = { source: end.source, target: end.target,
        free: (x) => freePort(x, band, taken.get(edgeKey) ?? []), edgeKey };
    }
    const plan = planMessageFlow(mf, s, t, poolCoords,
      messageFlowObstacles(mf, coords, s, t, typeOf),
      { source: movable(mf.source) || !!align?.source, target: movable(mf.target) || !!align?.target }, align);
    if (align) {
      const p = align.target ? plan.points[plan.points.length - 1] : plan.points[0];
      taken.set(align.edgeKey, [...(taken.get(align.edgeKey) ?? []), p.x]);
    }
    plans.set(key, plan);
    for (const c of plan.corridors) (perCorridor[Math.round(c)] ??= []).push(key);
  }
  const fanned = (y, key) => {
    // A flow not in the group (a straight plan whose corridor point is collinear) keeps the
    // un-fanned y — indexOf's -1 would put it, and its label, below the first slot.
    const group = perCorridor[Math.round(y)];
    const i = group ? group.indexOf(key) : -1;
    return i >= 0 ? fanOut(y, i, group.length) : y;
  };
  const resolve = (p, key) => ('corridor' in p ? { x: p.x, y: fanned(p.corridor, key) } : p);
  const laneLines = innerLaneLines(coordMap, lc);
  const relabel = [];

  for (const mf of (lc.messageFlows || [])) {
    const key = messageFlowKey(mf);
    const plan = plans.get(key);
    if (!plan) continue;
    const pts = withoutRedundantPoints(plan.points.map(p => resolve(p, key)));
    edgeCoords[key] = pts;

    if (!mf.name) continue;
    // Label on the first leg that runs along a corridor. Deriving it from the shapes instead (and
    // without the poolCoords fallback) used to drop every black-box flow's label at the same
    // phantom position, far from the flow it belongs to.
    const k = plan.points.findIndex((p, i) => 'corridor' in p && plan.points[i + 1]
      && 'corridor' in plan.points[i + 1] && plan.points[i + 1].corridor === p.corridor);
    // An aligned flow without a corridor leg (plan.labelSeg; its corridor points, if any, are
    // collinear — a zero-length leg): beside its stretch in the participant gap.
    const gapLabel = plan.labelSeg && (k < 0 || plan.points[k].x === plan.points[k + 1].x);
    const [a, b] = gapLabel ? plan.labelSeg
      : k >= 0 ? [resolve(plan.points[k], key), resolve(plan.points[k + 1], key)]
        : [pts[0], pts[pts.length - 1]];
    const place = (extra) => placeEdgeLabel(mf.name, pts, {
      preferred: k >= 0 || gapLabel ? [a, b] : null,
      fallback: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      ...extra,
    });
    const label = place();
    if (label) edgeLabels[key] = label;
    if (label && laneLines.length && boxCrossesLines(edgeLabelBox(label), laneLines)) relabel.push([key, place]);
  }
  // A message-flow label across a lane separator is placed again once every label exists, so the
  // new spot can keep clear of the shapes and of every other label, not only those placed before it.
  for (const [key, place] of relabel) {
    const others = Object.entries(edgeLabels).filter(([id]) => id !== key).map(([, L]) => edgeLabelBox(L));
    const label = place({ avoidLines: laneLines, obstacles: [...Object.values(coords), ...others] });
    if (label) edgeLabels[key] = label;
  }

  return coordMap;
}

/**
 * Every participant's box as both renderers draw it: an expanded pool spans its top-level lane bands
 * plus its header strip (svg.js renderPoolSvg), else its poolCoords entry; a black-box participant
 * is its poolCoords entry. A single process gets a pool only when it has lanes. `head` is the header
 * strip width (laneHeaderWidth, else LANE_HEADER_W); `bands` the lane bands, `proc` the process
 * (null for a black box).
 */
function participantBoxes(coordMap, lc) {
  const { poolCoords = idMap(), laneCoords = idMap() } = coordMap;
  const out = [];
  const procs = lc.pools ? lc.pools.map(p => [p, p.id]) : [[lc, '_singlePool']];
  for (const [proc, key] of procs) {
    const pc = poolCoords[key];
    const head = pc?.laneHeaderWidth ?? LANE_HEADER_W;
    const bands = (proc.lanes || []).map(l => laneCoords[l.id]).filter(Boolean);
    if (bands.length) {
      const x = Math.min(...bands.map(b => b.x)) - head, y = Math.min(...bands.map(b => b.y));
      out.push({ id: proc.id ?? key, proc, head, bands, x, y,
        w: Math.max(...bands.map(b => b.x + b.w)) - x, h: Math.max(...bands.map(b => b.y + b.h)) - y });
    } else if (lc.pools && pc) {
      out.push({ id: proc.id, proc, head, bands, x: pc.x, y: pc.y, w: pc.w, h: pc.h });
    }
  }
  for (const cp of (lc.collapsedPools || [])) {
    const pc = poolCoords[cp.id];
    if (pc) out.push({ id: cp.id, proc: null, head: pc.w, bands: [], x: pc.x, y: pc.y, w: pc.w, h: pc.h });
  }
  return out;
}

/**
 * Header strips of every participant as boxes: an expanded pool's header (left of its lanes, or of
 * its body when it has none), each lane's header inside its band (child lanes included), and a
 * black-box participant whole — its name sits in its middle. The same strips svg.js draws.
 */
function participantHeaders(coordMap, lc) {
  const out = [];
  for (const p of participantBoxes(coordMap, lc)) {
    if (!p.proc) { out.push({ x: p.x, y: p.y, w: p.w, h: p.h }); continue; }
    out.push({ x: p.x, y: p.y, w: p.head, h: p.h });
    const bands = hasNestedLanes(p.proc)
      ? flattenLanes(p.proc.lanes).map(l => coordMap.laneCoords?.[l.id]).filter(Boolean)
      : p.bands;
    for (const b of bands) out.push({ x: b.x, y: b.y, w: p.head, h: b.h });
  }
  return out;
}

/** Top and bottom outline of every participant (participantBoxes) as lines `{ y, x0, x1 }`. */
function participantOutlines(coordMap, lc) {
  return participantBoxes(coordMap, lc).flatMap(p => [
    { y: p.y, x0: p.x, x1: p.x + p.w }, { y: p.y + p.h, x0: p.x, x1: p.x + p.w }]);
}

/**
 * The judge of repairMessageFlowLabels, shared with growParticipantGapsForLabels so both call the
 * same label "clear". `keys`: the labelled message flows with a route, in lc.messageFlows order.
 * `staticClear(box)`: at least `layout.messageFlowLabelClearancePx` off every route, shape (a
 * container wrapping the box whole excepted), participant header, lane separator and participant
 * outline, and off every node label and non-message-flow edge label. `clear(k, box, labels)`: that, and off every other message-flow label in
 * `labels` (`offLabels(k, box, labels)`, the second half on its own).
 * `attributable(k, box)`: the route of every OTHER message flow (labelled or not; sequence flows and
 * associations do not count — they are drawn solid or dotted, not dashed) keeps
 * `layout.messageFlowLabelForeignClearancePx` from the box, by routeClearance. A label beside its own
 * line sits `layout.edgeLabelGap` off it, so a box that is clear can still have a foreign dashed
 * line as near as its own — beside a leg two flows share, or between two fanned legs — and then
 * nothing tells the reader which line it names. Always true when the key is 0 or absent. It reads
 * routes only, never a label: moving a label changes no other label's answer.
 */
function messageFlowLabelJudge(coordMap, lc) {
  const { coords = idMap(), edgeCoords = idMap(), nodeLabels = idMap() } = coordMap;
  const labels0 = coordMap.edgeLabels ?? idMap();
  const keys = (lc.messageFlows || []).map(messageFlowKey)
    .filter((k, i, all) => all.indexOf(k) === i && labels0[k] && edgeCoords[k]?.length >= 2);
  const mfKeys = new Set(keys);
  const lines = [...innerLaneLines(coordMap, lc), ...participantOutlines(coordMap, lc)];
  const headers = participantHeaders(coordMap, lc);
  const containers = new Set((lc.pools || [lc]).flatMap(p => flattenProcessNodes(p.nodes))
    .filter(n => (n.isExpanded && n.nodes?.length) || n.type === 'group').map(n => n.id));
  const shapes = Object.entries(coords);
  const nodeBoxes = Object.values(nodeLabels);
  const routes = Object.values(edgeCoords).filter(pts => pts && pts.length >= 2);
  const fixedLabels = Object.entries(labels0).filter(([id]) => !mfKeys.has(id)).map(([, L]) => edgeLabelBox(L));
  // Lines and shapes keep `layout.messageFlowLabelClearancePx` off the box: they are judged against
  // the box grown by it on every side. A line exactly that far away only touches the grown box, which
  // does not count — so the own segment the label sits beside at `layout.edgeLabelGap` still passes.
  const c = CFG.layout?.messageFlowLabelClearancePx ?? 0;
  const grow = (box) => ({ x: box.x - c, y: box.y - c, w: box.w + 2 * c, h: box.h + 2 * c });
  const staticClear = (box) => {
    const wide = grow(box);
    return !routes.some(pts => labelHitsRoute(wide, pts))
      && !shapes.some(([id, s]) => boxesOverlap(s, wide) && !(containers.has(id) && boxWithin(s, wide)))
      && !nodeBoxes.some(b => boxesOverlap(b, box))
      && !fixedLabels.some(b => boxesOverlap(b, box))
      && !headers.some(b => boxesOverlap(b, wide))
      && !boxCrossesLines(wide, lines);
  };
  const offLabels = (k, box, labels) => !keys.some(o => o !== k && labels[o] && boxesOverlap(edgeLabelBox(labels[o]), box));
  const clear = (k, box, labels) => staticClear(box) && offLabels(k, box, labels);
  const foreign = CFG.layout?.messageFlowLabelForeignClearancePx ?? 0;
  const flowRoutes = [...new Set((lc.messageFlows || []).map(messageFlowKey))]
    .filter(k => edgeCoords[k]?.length >= 2).map(k => [k, edgeCoords[k]]);
  const attributable = (k, box) => !(foreign > 0)
    || !flowRoutes.some(([o, pts]) => o !== k && routeClearance(box, pts) < foreign - 1e-6);
  return { keys, staticClear, offLabels, clear, attributable };
}

/** Message-flow labels of `coordMap.edgeLabels` that are not clear (messageFlowLabelJudge), in order. */
function unclearMessageFlowLabels(coordMap, lc) {
  const { keys, clear } = messageFlowLabelJudge(coordMap, lc);
  const labels = coordMap.edgeLabels ?? idMap();
  return keys.filter(k => !clear(k, edgeLabelBox(labels[k]), labels));
}

/**
 * Collision repair for message-flow labels (#88, `layout.messageFlowLabelRepair`, on by default).
 * routeMessageFlows places each label beside its corridor leg without looking at the labels placed
 * after it, and the sequence-flow label repair (visual-refinement.js repairEdgeLabels) runs before
 * message flows exist — so two fanned flows in one corridor put their labels on top of each other,
 * or one label on the other's line (realistic-collaboration mf2/mf5).
 *
 * A message-flow label is CLEAR (messageFlowLabelJudge) when its box reaches into no route (its own
 * or any other: sequence flow, message flow, association), overlaps no shape (a container —
 * expanded subprocess, group — that wraps the box whole is not in its way), no node label
 * (coordMap.nodeLabels), no other edge label and no participant header (participantHeaders), and
 * crosses no inner lane separator and no participant's top or bottom outline (participantOutlines) —
 * and keeps `layout.messageFlowLabelClearancePx` from every route, shape, header, separator and
 * outline. Only message-flow labels move; every other box is an obstacle.
 *
 * Candidates keep the placement rule of every edge label (besideSegment): the box beside one of its
 * own axis-parallel segments, `layout.edgeLabelGap` px clear of it, on either side (above/below a
 * horizontal segment, right/left a vertical one), at the midpoint or shifted along the segment by
 * ±`layout.messageFlowLabelSlidePx`, ±2×… while the centre stays on the segment, and at most
 * `layout.messageFlowLabelMaxMovePx` from where the label is now — so a label stays near the part
 * of its flow it named and never jumps to a far leg. They are tried nearest first: the smallest move
 * that clears it, so a label squeezed out of its corridor leg goes to the other side of that leg,
 * or to the stretch of the neighbouring leg — beside the participant, next to the gap — closest to
 * it. Ties: the segment the label sits beside now, then route order; the current side first.
 *
 * Order: repeatedly, the first label (in lc.messageFlows order) that is not clear and has a clear
 * candidate moves to its first one — labels that collide with something other than a message-flow
 * label first, so a label on another flow's line moves before the label it merely overlaps. A
 * move makes that label clear and makes no other one unclear (its new box overlaps no label), so
 * every move adds a clear label and the loop ends after at most one move per label. Deterministic,
 * and idempotent: at the end no unclear label has a clear candidate, so a second run moves nothing.
 * A label with no clear candidate stays where it is — never worse than without the pass. A label
 * stuck in a participant gap too narrow for it is growParticipantGapsForLabels' case.
 *
 * Second phase (`layout.messageFlowLabelForeignClearancePx`, 0 = off): a clear label must also be
 * ATTRIBUTABLE (messageFlowLabelJudge) — no other message flow's route nearer than that many px.
 * When no unclear label can move any more, the first label (in lc.messageFlows order) that is clear
 * but not attributable and has a candidate that is clear AND attributable moves to the nearest such
 * one — same candidates and order as above, and the same bound per move, so a label the first
 * phase moved and this one moves again can end up to twice `layout.messageFlowLabelMaxMovePx` from
 * where routing put it; in practice from beside a leg it shares
 * with another flow to the stretch only its own flow has, the fanned corridor leg. Then the first
 * phase gets its turn again (the move may have freed the spot an unclear label was waiting for),
 * and so on until neither phase moves anything. A label with no such candidate stays: one whose
 * route lies on another flow's from end to end has none, and nothing reports it. No route and no
 * participant moves for this, and unclearMessageFlowLabels does not ask for it, so
 * growParticipantGapsForLabels grows no gap for it.
 *
 * Termination: a first-phase move adds a clear label and takes none away; a second-phase move keeps
 * every label clear and adds one that is clear and attributable (attributability depends on routes
 * only, so no other label loses it; a first-phase move takes an unclear label, which was not
 * counted there). Neither count ever falls and every move raises one, so there are at most two
 * moves per label. Idempotent as before: at the end no unclear label has a clear candidate and no
 * unattributable one an attributable candidate.
 *
 * Pure: returns a new edgeLabels object when a label moved, `coordMap.edgeLabels` itself otherwise.
 */
function repairMessageFlowLabels(coordMap, lc) {
  const { edgeCoords = idMap() } = coordMap;
  const current = coordMap.edgeLabels ?? idMap();
  const { keys, staticClear, offLabels, attributable } = messageFlowLabelJudge(coordMap, lc);
  if (!keys.length) return current;

  const gap = CFG.layout?.edgeLabelGap ?? 4;
  const step = CFG.layout?.messageFlowLabelSlidePx ?? 10;
  const maxMove = CFG.layout?.messageFlowLabelMaxMovePx ?? Infinity;

  let out = current;
  const boxOf = (k) => edgeLabelBox(out[k]);

  const candidates = (k) => {
    const L = out[k];
    const { w, h } = edgeLabelBox(L);
    const pts = edgeCoords[k];
    const segs = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const [a, b] = [pts[i], pts[i + 1]];
      const horizontal = Math.abs(b.y - a.y) < 1 && Math.abs(b.x - a.x) >= 1;
      const vertical = Math.abs(b.x - a.x) < 1 && Math.abs(b.y - a.y) >= 1;
      if (!horizontal && !vertical) continue;
      const sides = horizontal ? ['above', 'below'] : ['right', 'left'];
      if (sides[1] === L.side) sides.reverse();
      const half = horizontal ? Math.abs(b.x - a.x) / 2 : Math.abs(b.y - a.y) / 2;
      const dist = besideDistance(L, a, b, horizontal);
      segs.push({ a, b, sides, half, dist, i });
    }
    // The segment the label sits beside now first; the rest in route order.
    const first = segs.reduce((best, s) => (!best || s.dist < best.dist ? s : best), null);
    const ordered = first ? [first, ...segs.filter(s => s !== first)] : [];
    const all = [];
    for (const s of ordered) {
      const offsets = [0];
      for (let d = step; step > 0 && d <= s.half; d += step) offsets.push(-d, d);
      for (const along of offsets) {
        for (const side of s.sides) {
          const c = besideSegment(s.a, s.b, side, w, h, gap, along);
          all.push({ x: c.x, y: c.y, side, box: { x: c.x - w / 2, y: c.y - h / 2, w, h } });
        }
      }
    }
    // Nearest to where the label is now first, within maxMove; generation order breaks ties.
    const dist = (c) => Math.hypot(c.x - L.x, c.y - L.y);
    return all.map((c, i) => ({ c, d: dist(c), i })).filter(p => p.d <= maxMove)
      .sort((p, q) => p.d - q.d || p.i - q.i).map(p => p.c);
  };

  const moveTo = (k, pick) => {
    if (out === current) out = idMap(current);
    out[k] = { ...out[k], x: pick.x, y: pick.y, side: pick.side };
  };
  // What can be said of a label, or of its candidates, without looking at the other labels —
  // staticClear and attributable read routes and shapes only — is worked out once per label
  // position (a move replaces the label object) and not again in every round. What is left per
  // round is the box test against the other labels, so a label with nowhere to go costs little.
  const judged = new Map();
  const here = (k) => {
    let j = judged.get(k);
    if (j?.at !== out[k]) {
      const box = boxOf(k);
      j = { at: out[k], box, static: staticClear(box), attributable: attributable(k, box), spots: null, own: null };
      judged.set(k, j);
    }
    return j;
  };
  const isClear = (k) => here(k).static && offLabels(k, here(k).box, out);
  /** The candidates of k that are staticClear, nearest first. */
  const clearSpots = (k) => (here(k).spots ??= candidates(k).filter(c => staticClear(c.box)));
  /** Those of them no foreign message flow is too near to. */
  const attributableSpots = (k) => (here(k).own ??= clearSpots(k).filter(c => attributable(k, c.box)));
  // First phase: the first unclear label with a clear candidate moves to it. No move of either
  // phase makes a clear label unclear, so only the labels found unclear last time are looked at.
  let waiting = keys;
  const clearOne = () => {
    const unclear = waiting = waiting.filter(k => !isClear(k));
    const ordered = [...unclear.filter(k => !here(k).static), ...unclear.filter(k => here(k).static)];
    for (const k of ordered) {
      const pick = clearSpots(k).find(c => offLabels(k, c.box, out));
      if (!pick) continue;
      moveTo(k, pick);
      return true;
    }
    return false;
  };
  // Second phase: the first clear label a foreign message flow is too near to moves to its nearest
  // clear candidate that none is.
  const attributeOne = () => {
    for (const k of keys) {
      if (here(k).attributable || !isClear(k)) continue;
      const pick = attributableSpots(k).find(c => offLabels(k, c.box, out));
      if (!pick) continue;
      moveTo(k, pick);
      return true;
    }
    return false;
  };
  for (let moves = 0; moves < 2 * keys.length; moves++) {
    if (!clearOne() && !attributeOne()) break;
  }
  return out;
}

/**
 * Move every participant from `index + 1` on (participantBoxes, sorted by y) down by `delta` px, with
 * everything it owns: its poolCoords and lane bands, its nodes (at every depth, artifacts
 * included) and their node labels, and its sequence flows and their labels. An association moves
 * with them when both its ends moved; when only one did (an artifact in one participant annotating
 * a node in another), its route is derived again from the two shapes the way §5.4 places every
 * association (clipStraight), so neither end comes loose. Message flows are not moved — the caller
 * routes them again. In place.
 */
function shiftParticipantsBelow(coordMap, lc, boxes, index, delta) {
  const { coords, laneCoords, poolCoords, edgeCoords, edgeLabels, nodeLabels } = coordMap;
  const down = (b) => (b ? { ...b, y: b.y + delta } : b);
  const downPts = (pts) => (pts ? pts.map(p => ({ ...p, y: p.y + delta })) : pts);
  const moved = new Set();
  for (const p of boxes.slice(index + 1)) {
    if (poolCoords[p.id]) poolCoords[p.id] = down(poolCoords[p.id]);
    if (!p.proc) continue;
    for (const { id } of flattenLanes(p.proc.lanes)) if (laneCoords[id]) laneCoords[id] = down(laneCoords[id]);
    for (const n of flattenProcessNodes(p.proc.nodes)) {
      moved.add(n.id);
      if (coords[n.id]) coords[n.id] = down(coords[n.id]);
      if (nodeLabels?.[n.id]) nodeLabels[n.id] = down(nodeLabels[n.id]);
    }
    for (const e of flattenProcessEdges(p.proc)) {
      if (edgeCoords[e.id]) edgeCoords[e.id] = downPts(edgeCoords[e.id]);
      if (edgeLabels[e.id]) edgeLabels[e.id] = down(edgeLabels[e.id]);
    }
  }
  const dataPairs = dataLinkPairs(lc.associations);
  // Associations once each, after every participant moved: an association between two moved
  // participants is shifted once, not once per participant.
  for (const a of (lc.associations || [])) {
    const both = moved.has(a.source) && moved.has(a.target);
    if (both) {
      if (edgeCoords[a.id]) edgeCoords[a.id] = downPts(edgeCoords[a.id]);
      if (edgeLabels[a.id]) edgeLabels[a.id] = down(edgeLabels[a.id]);
    } else if ((moved.has(a.source) || moved.has(a.target)) && coords[a.source] && coords[a.target]) {
      edgeCoords[a.id] = associationRoute(a, coords, dataPairs);
    }
  }
}

/**
 * Grow a participant gap for a message-flow label that has no clear spot (#88, part of
 * `layout.messageFlowLabelRepair`). Runs after repairMessageFlowLabels, on its result: for each label
 * still not clear, in lc.messageFlows order, the gap between two stacked participants that holds
 * its route's horizontal leg nearest to the label is grown by the label's height plus twice
 * `layout.edgeLabelGap`, or two such steps, … — the smallest that clears the label, capped at
 * `layout.messageFlowLabelMaxGapGrowthPx` per gap in total:
 * every participant below moves down rigidly (shiftParticipantsBelow), then message flows are
 * routed again (routeMessageFlows — they depend on participant geometry, so they follow it) and
 * their labels repaired again. The growth is kept only when that label is now clear and fewer labels
 * are unclear than before; otherwise everything is put back. Repeated until no growth is kept, so
 * the number of unclear labels strictly falls and the loop ends. Rigid shifts move no node relative
 * to its participant, so nothing computed before routeMessageFlows needs redoing.
 *
 * Only a collaboration (lc.pools) has gaps. Mutates coordMap; returns the gaps grown,
 * `[{ above, below, px }]` (participant ids).
 */
function growParticipantGapsForLabels(coordMap, lc, routeOpts = {}) {
  const maxGrow = CFG.layout?.messageFlowLabelMaxGapGrowthPx ?? 0;
  if (!lc.pools || !(maxGrow > 0)) return [];
  const gap = CFG.layout?.edgeLabelGap ?? 4;
  const grownPx = new Map();                           // "above|below" -> px grown so far
  const grown = [];
  const KEYS = ['coords', 'laneCoords', 'poolCoords', 'edgeCoords', 'edgeLabels', 'nodeLabels'];

  for (let guard = 0; guard <= (lc.messageFlows || []).length; guard++) {
    const unclear = unclearMessageFlowLabels(coordMap, lc);
    if (!unclear.length) break;
    let kept = false;
    for (const k of unclear) {
      const boxes = participantBoxes(coordMap, lc).sort((a, b) => a.y - b.y);
      const L = coordMap.edgeLabels[k];
      const pts = coordMap.edgeCoords[k];
      // The gap holding the horizontal leg nearest to the label.
      let best = null;
      for (let i = 0; i + 1 < pts.length; i++) {
        const [a, b] = [pts[i], pts[i + 1]];
        if (Math.abs(b.y - a.y) >= 1 || Math.abs(b.x - a.x) < 1) continue;
        const g = boxes.findIndex((p, j) => boxes[j + 1] && a.y > p.y + p.h && a.y < boxes[j + 1].y);
        if (g < 0) continue;
        const d = besideDistance(L, a, b, true);
        if (!best || d < best.d) best = { g, d };
      }
      if (!best) continue;
      const key = `${boxes[best.g].id}|${boxes[best.g + 1].id}`;
      const room = maxGrow - (grownPx.get(key) ?? 0);
      const step = L.h + 2 * gap;
      // Smallest growth that clears it: one step, two steps, … up to what the gap has left.
      const deltas = [];
      for (let d = Math.min(step, room); d > 0; d = Math.min(d + step, room)) {
        deltas.push(d);
        if (d >= room) break;
      }
      for (const delta of deltas) {
        const saved = Object.fromEntries(KEYS.map(n => [n, coordMap[n]]));
        for (const n of KEYS) coordMap[n] = idMap(coordMap[n]);
        shiftParticipantsBelow(coordMap, lc, boxes, best.g, delta);
        routeMessageFlows(coordMap, lc, routeOpts);
        coordMap.edgeLabels = repairMessageFlowLabels(coordMap, lc);
        const after = unclearMessageFlowLabels(coordMap, lc);
        if (!after.includes(k) && after.length < unclear.length) {
          grownPx.set(key, (grownPx.get(key) ?? 0) + delta);
          grown.push({ above: boxes[best.g].id, below: boxes[best.g + 1].id, px: delta, for: k });
          kept = true;
          break;
        }
        Object.assign(coordMap, saved);
      }
      if (kept) break;
    }
    if (!kept) break;
  }
  return grown;
}

/** Distance from a label's centre to the axis-parallel segment [a, b] (for "which leg is it beside"). */
function besideDistance(L, a, b, horizontal) {
  if (horizontal) {
    const dx = Math.max(Math.min(a.x, b.x) - L.x, 0, L.x - Math.max(a.x, b.x));
    return Math.hypot(dx, L.y - a.y);
  }
  const dy = Math.max(Math.min(a.y, b.y) - L.y, 0, L.y - Math.max(a.y, b.y));
  return Math.hypot(L.x - a.x, dy);
}

export { buildCoordinateMap, alignSameLaneChains, artifactRoom, artifactSize, artifactPartners, dataRefSlot, textAnnotationTextStyle, placeNodeLabels, placeNodeLabelsAvoidingFlows, nodeLabelCandidates, slotsClearOfMarkers, enforceOrthogonal, findNodeInAllProcesses, clipOrthogonal, routeMessageFlows, repairMessageFlowLabels, growParticipantGapsForLabels, unclearMessageFlowLabels, participantHeaders, participantOutlines, participantBoxes, computeSequenceFlowLabel, edgeLabelLayout, edgeLabelTextStyle, edgeLabelBox, labelBounds, placeEdgeLabel, labelHitsRoute, boxWithin, boxCrossesLines, innerLaneLines, flattenProcessNodes, flattenProcessEdges, messageFlowKey };
