/**
 * BPMN DI Integrity Check — post-layout sanity pass on the produced geometry.
 *
 * The rule engine (rules.js) reasons about the Logic-Core graph: it can prove a
 * process is sound and still say nothing about whether the diagram is readable,
 * because it never sees a coordinate. A layout defect therefore passes
 * validation green and only shows up when a human opens the .bpmn.
 *
 * This pass closes that gap. It checks the finished coordinate map for the
 * defects that make a diagram unusable regardless of how correct the semantics
 * are: participants stacked on top of each other, pools overlapping, nodes
 * sitting outside the pool they belong to, a sequence-flow arrow that no
 * longer starts or ends on the shape it's attached to, a sequence flow
 * whose first or last segment lies on its own endpoint's outline, a
 * message flow running through a shape that is not one of its endpoints,
 * and two flow nodes drawn on top of each other.
 *
 * Findings are diagnostics, not rule violations — they are reported under
 * `diagnostics` in the pipeline result, separate from `validation`.
 */

import { isArtifact } from './types.js';
import { hasNestedLanes, leafLaneBands } from './topology.js';
import { idMap } from '../shared/id-map.js';

const DEFAULT_TOLERANCE = 1;
const DEFAULT_ALONG_MIN_PX = 5; // bpmn-js arrowhead length — see DI08; the pipeline passes layout.alongOutlineMinPx

/**
 * @param coordMap  result of buildCoordinateMap ({ coords, laneCoords, poolCoords, ... })
 * @param lc        Logic-Core
 * @param opts.tolerance  overlap slack in px (default 1) — abutting edges are fine
 * @param opts.alongOutlineMinPx  DI08 threshold in px (default 5); config `layout.alongOutlineMinPx`,
 *        passed in by the caller so this pass reads no config (its only import is types.js)
 * @returns { ok, issues: [{ code, severity, message, elements }] }
 */
function checkDiagramIntegrity(coordMap, lc, opts = {}) {
  const tol = opts.tolerance ?? DEFAULT_TOLERANCE;
  const alongMinPx = opts.alongOutlineMinPx ?? DEFAULT_ALONG_MIN_PX;
  const issues = [];
  const { coords = idMap(), poolCoords = idMap(), laneCoords = idMap() } = coordMap || {};

  const participants = Object.entries(poolCoords)
    .filter(([id]) => id !== '_singlePool')
    .map(([id, c]) => ({ id, ...c }))
    .filter(p => Number.isFinite(p.x) && Number.isFinite(p.y));

  // DI01 — two participants at identical coordinates.
  // The cheapest possible regression guard: this is what an id collision or a
  // dropped x-offset looks like in the output.
  for (let i = 0; i < participants.length; i++) {
    for (let j = i + 1; j < participants.length; j++) {
      const a = participants[i], b = participants[j];
      if (Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol) {
        issues.push({
          code: 'DI01',
          severity: 'ERROR',
          message: `Participants "${a.id}" and "${b.id}" share the same position (${a.x}, ${a.y}).`,
          elements: [a.id, b.id],
        });
      }
    }
  }

  // DI02 — participant shapes overlapping each other.
  for (let i = 0; i < participants.length; i++) {
    for (let j = i + 1; j < participants.length; j++) {
      const a = participants[i], b = participants[j];
      if (issues.some(x => x.code === 'DI01' && x.elements.includes(a.id) && x.elements.includes(b.id))) continue;
      const ov = overlapArea(a, b, tol);
      if (ov > 0) {
        issues.push({
          code: 'DI02',
          severity: 'ERROR',
          message: `Participants "${a.id}" and "${b.id}" overlap by ${Math.round(ov)} px².`,
          elements: [a.id, b.id],
        });
      }
    }
  }

  // DI03 — a node sitting outside the participant it belongs to.
  for (const proc of (lc.pools || [lc])) {
    // '_singlePool' is the key used when a laned process is laid out standalone
    const pc = poolCoords[proc.id] || poolCoords['_singlePool'];
    if (!pc || !Number.isFinite(pc.x)) continue;
    for (const node of flattenNodes(proc.nodes)) {
      const nc = coords[node.id];
      if (!nc || !Number.isFinite(nc.x)) continue;
      if (!contains(pc, nc, tol)) {
        issues.push({
          code: 'DI03',
          severity: 'ERROR',
          message: `Node "${node.id}" lies outside its participant "${proc.id}".`,
          elements: [node.id, proc.id],
        });
      }
    }
  }

  // DI04 — lane bands overlapping inside a participant.
  // The vertical axis is ours, not ELK's (coordinates.js §5.0a): if two bands
  // intersect, a node's lane can no longer be read off the diagram.
  for (const proc of (lc.pools || [lc])) {
    // Nested lanes: the leaf bands are compared — a parent's rectangle encloses its children.
    const bands = (hasNestedLanes(proc)
      ? leafLaneBands(proc, laneCoords)
      : (proc.lanes || []).map(l => ({ id: l.id, ...laneCoords[l.id] })))
      .filter(b => Number.isFinite(b.x) && Number.isFinite(b.y));
    for (let i = 0; i < bands.length; i++) {
      for (let j = i + 1; j < bands.length; j++) {
        if (overlapArea(bands[i], bands[j], tol) > 0) {
          issues.push({
            code: 'DI04',
            severity: 'ERROR',
            message: `Lanes "${bands[i].id}" and "${bands[j].id}" overlap in participant "${proc.id}".`,
            elements: [bands[i].id, bands[j].id],
          });
        }
      }
    }
  }

  // DI06 — a child of an expanded subprocess outside its parent's box.
  // DI03 only knows participants, so a subprocess whose children stayed behind
  // when the parent moved passed the check while rendering a lane band away.
  for (const proc of (lc.pools || [lc])) {
    for (const parent of flattenNodes(proc.nodes)) {
      if (!parent.isExpanded || !parent.nodes?.length) continue;
      const pc = coords[parent.id];
      if (!pc || !Number.isFinite(pc.x)) continue;
      for (const child of flattenNodes(parent.nodes)) {
        const cc = coords[child.id];
        if (!cc || !Number.isFinite(cc.x)) continue;
        if (!contains(pc, cc, tol)) {
          issues.push({
            code: 'DI06',
            severity: 'ERROR',
            message: `Node "${child.id}" lies outside its expanded subprocess "${parent.id}".`,
            elements: [child.id, parent.id],
          });
        }
      }
    }
  }

  // DI07 — a sequence-flow endpoint not sitting on its own node's shape.
  // This is the invariant a geometry pass has to preserve and the one that
  // slipped: a pass that moves a node without moving the edge attached to it
  // (or the reverse) leaves an arrow that visibly starts or ends in mid-air.
  // Sequence flows only — message flows and associations live outside
  // proc.edges and are covered by DI05 / the geometry-contract tests instead.
  for (const proc of (lc.pools || [lc])) {
    for (const edge of flattenEdges(proc)) {
      const pts = (coordMap.edgeCoords || idMap())[edge.id];
      if (!pts || pts.length < 2) continue;
      const srcC = coords[edge.source];
      const tgtC = coords[edge.target];
      if (srcC && Number.isFinite(srcC.x) && !touchesShape(srcC, pts[0], tol)) {
        issues.push({
          code: 'DI07',
          severity: 'ERROR',
          message: `Sequence flow "${edge.id}" does not start on its source "${edge.source}".`,
          elements: [edge.id, edge.source],
        });
      }
      const last = pts[pts.length - 1];
      if (tgtC && Number.isFinite(tgtC.x) && !touchesShape(tgtC, last, tol)) {
        issues.push({
          code: 'DI07',
          severity: 'ERROR',
          message: `Sequence flow "${edge.id}" does not end on its target "${edge.target}".`,
          elements: [edge.id, edge.target],
        });
      }
    }
  }

  // DI08, DI09, DI11 — the readability of a sequence flow against the shapes: sequenceFlowIssues.
  issues.push(...sequenceFlowIssues(lc, coordMap, { tol, alongMinPx }));

  // DI12 — two flow nodes of the same container on top of each other.
  // WARNING, like DI08–DI11: the model is fine, but one shape hides (part of) the other — a join
  // gateway drawn inside the task after it reads as three arrows ending on the task. Compared:
  // the flow nodes of one container (a process or pool, or one expanded subprocess), by their
  // bounds with the 1 px tolerance of DI02/DI04, so shapes that only abut are silent. Not counted:
  // a boundary event on its own host (that is where it belongs), a node with the subprocess it
  // lies in (different containers) and artifacts — data references, annotations and groups are
  // placed next to or around flow nodes by design (coordinates.js placeArtifacts, a group is drawn
  // to be overlapped), so their overlaps are a different question this check leaves open.
  for (const proc of (lc.pools || [lc])) {
    const containers = [proc.nodes || []];
    for (const n of flattenNodes(proc.nodes)) if (n.nodes?.length) containers.push(n.nodes);
    for (const members of containers) {
      const shapes = members
        .filter(n => !isArtifact(n.type) && coords[n.id] && Number.isFinite(coords[n.id].x))
        .map(n => ({ id: n.id, host: n.attachedTo, ...coords[n.id] }));
      for (let i = 0; i < shapes.length; i++) {
        for (let j = i + 1; j < shapes.length; j++) {
          const a = shapes[i], b = shapes[j];
          if (a.host === b.id || b.host === a.id) continue;
          if (overlapArea(a, b, tol) <= 0) continue;
          const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
          const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
          issues.push({
            code: 'DI12',
            severity: 'WARNING',
            message: `Flow nodes "${a.id}" and "${b.id}" overlap by ${Math.round(w)} × ${Math.round(h)} px; one hides the other.`,
            elements: [a.id, b.id],
          });
        }
      }
    }
  }

  // DI05 — a message flow crossing a participant it does not involve.
  // WARNING, not ERROR: with a communication cycle across three or more
  // participants a linear stack cannot avoid it, so this reports rather than
  // blocks. It is the metric that shows whether the participant ordering
  // (topology.js) did its job.
  const participantOf = idMap();
  for (const proc of (lc.pools || [])) {
    for (const n of (proc.nodes || [])) participantOf[n.id] = proc.id;
  }
  for (const p of participants) participantOf[p.id] ??= p.id;

  for (const mf of (lc.messageFlows || [])) {
    const pts = (coordMap.edgeCoords || idMap())[mf.id || `mf_${mf.source}_${mf.target}`];
    if (!pts || pts.length < 2) continue;
    const involved = new Set([participantOf[mf.source], participantOf[mf.target]]);
    const ys = pts.map(p => p.y);
    const lo = Math.min(...ys), hi = Math.max(...ys);
    const crossed = participants
      .filter(p => !involved.has(p.id) && p.y > lo + tol && p.y + p.h < hi - tol)
      .map(p => p.id);
    if (crossed.length) {
      issues.push({
        code: 'DI05',
        severity: 'WARNING',
        message: `Message flow "${mf.id}" crosses ${crossed.length} uninvolved participant(s): ${crossed.join(', ')}.`,
        elements: [mf.id, ...crossed],
      });
    }
  }

  // DI10 — a message flow running through a shape that is not one of its endpoints.
  // WARNING: the flow is attached and the model is fine, but the line reads as touching a task it
  // has nothing to do with. Not counted: a group (drawn to be overlapped) and a box containing an
  // endpoint (the expanded subprocess a flow starts or ends in — unavoidable). Interior hits only,
  // 1 px inset, the definition of scripts/bench/layout-metrics.mjs's messageFlowThroughNodes.
  const groupIds = new Set((lc.pools || [lc]).flatMap(p => flattenNodes(p.nodes)).filter(n => n.type === 'group').map(n => n.id));
  for (const mf of (lc.messageFlows || [])) {
    const id = mf.id || `mf_${mf.source}_${mf.target}`;
    const segs = nonZeroSegments((coordMap.edgeCoords || idMap())[id] || []);
    if (!segs.length) continue;
    const src = coords[mf.source], tgt = coords[mf.target];
    for (const [nodeId, b] of Object.entries(coords)) {
      if (nodeId === mf.source || nodeId === mf.target || groupIds.has(nodeId)) continue;
      if ((src && contains(b, src, 0)) || (tgt && contains(b, tgt, 0))) continue;
      const hit = segs.some(([a, z]) => Math.max(a.x, z.x) > b.x + 1 && Math.min(a.x, z.x) < b.x + b.w - 1
        && Math.max(a.y, z.y) > b.y + 1 && Math.min(a.y, z.y) < b.y + b.h - 1);
      if (hit) {
        issues.push({ code: 'DI10', severity: 'WARNING',
          message: `Message flow "${id}" runs through "${nodeId}".`, elements: [id, nodeId] });
      }
    }
  }

  // `ok` means "no blocking geometry defect" — warnings are reported but do not
  // fail the gate.
  return { ok: !issues.some(i => i.severity === 'ERROR'), issues };
}

/**
 * The DI08, DI09 and DI11 findings of every sequence flow, in the order checkDiagramIntegrity reports
 * them: all DI08, then all DI09, then all DI11, each in edge order.
 */
function sequenceFlowIssues(lc, coordMap, { tol, alongMinPx }) {
  const issues = [];
  const { coords = idMap() } = coordMap || {};

  // DI08 — a sequence flow's first or last segment lies on its own endpoint's outline (#52).
  // WARNING: the edge is attached (DI07 holds) and the model is fine, but the line covers the
  // shape's border and the arrowhead sits on it. Counted only beyond 5 px — bpmn-js's arrowhead
  // length (marker 'M 1 5 L 11 10 L 1 15 Z' at scale 0.5), shorter overlap hides under it — with
  // ±tol collinearity, the same definition as scripts/bench/layout-metrics.mjs's
  // edgeEndsAlongBorder, restated here because the bench must not be a runtime dependency. For a circle or
  // a diamond the side is a tangent of its bounds; the line still visibly misses the shape.
  for (const proc of (lc.pools || [lc])) {
    for (const edge of flattenEdges(proc)) {
      const segs = nonZeroSegments((coordMap.edgeCoords || idMap())[edge.id] || []);
      if (!segs.length) continue;
      const ends = [['starts', segs[0], edge.source], ['ends', segs[segs.length - 1], edge.target]];
      for (const [verb, seg, nodeId] of ends) {
        const box = coords[nodeId];
        if (!box || !Number.isFinite(box.x)) continue;
        const { side, length } = alongSide(seg, box, tol);
        if (length > alongMinPx) {
          issues.push({
            code: 'DI08',
            severity: 'WARNING',
            message: `Sequence flow "${edge.id}" ${verb} along the ${side} side of "${nodeId}" for ${Math.round(length)} px.`,
            elements: [edge.id, nodeId],
          });
        }
      }
    }
  }

  // DI09 — a sequence flow running through its own source or target shape (a design decision, 2026-10-11).
  // Every other check exempts an edge's own endpoints; this one is about exactly them. WARNING:
  // the flow is attached, but it visibly starts or ends somewhere else. The shape is the drawn
  // one — a circle for an event, a rhombus for a gateway (type-name suffix, kept
  // from before types.js was imported here), the box for everything else; 1 px inset.
  // Axis-parallel segments only: segmentEntersShape's nearest-point maths holds for those alone (a
  // diagonal would be judged by its bounding box). The pipeline routes every sequence flow
  // orthogonally; a diagonal one is hand-made or detached, and the detached case is DI07's.
  const typeOfNode = idMap();
  for (const proc of (lc.pools || [lc])) for (const n of flattenNodes(proc.nodes)) typeOfNode[n.id] = n.type;
  const shapeOfNode = (id) => (/Event$/.test(typeOfNode[id] || '') ? 'circle'
    : /Gateway$/.test(typeOfNode[id] || '') ? 'diamond' : 'rect');
  for (const proc of (lc.pools || [lc])) {
    for (const edge of flattenEdges(proc)) {
      const segs = nonZeroSegments((coordMap.edgeCoords || idMap())[edge.id] || [])
        .filter(([a, z]) => Math.abs(a.x - z.x) < 1e-6 || Math.abs(a.y - z.y) < 1e-6);
      if (!segs.length) continue;
      for (const [role, nodeId] of [['source', edge.source], ['target', edge.target]]) {
        const box = coords[nodeId];
        if (!box || !Number.isFinite(box.x)) continue;
        if (!segs.some(s => segmentEntersShape(s, box, shapeOfNode(nodeId)))) continue;
        issues.push({
          code: 'DI09',
          severity: 'WARNING',
          message: `Sequence flow "${edge.id}" runs through its own ${role} "${nodeId}".`,
          elements: [edge.id, nodeId],
        });
      }
    }
  }

  // DI11 — a sequence flow running through a shape that is neither its source nor its target.
  // WARNING: the flow is attached and the model is fine, but the line reads as passing through a
  // task, event or gateway it has nothing to do with. Not counted: artifacts (data references,
  // annotations, groups — not obstacles in the BPMN reading; a group is drawn to be overlapped)
  // and a box containing an endpoint (the expanded subprocess a flow lives in).
  // A boundary event attached to the flow's own source or target IS counted, and the message says
  // so: it is a known case (a flow leaving its host across the host's own boundary event) but
  // still a readability defect. Shapes are the drawn ones, as in DI09; axis-parallel segments
  // only; segmentEntersShape's 1 px inset keeps a corner touch from counting as "through".
  const hostOfNode = idMap();
  for (const proc of (lc.pools || [lc])) for (const n of flattenNodes(proc.nodes)) if (n.attachedTo) hostOfNode[n.id] = n.attachedTo;
  for (const proc of (lc.pools || [lc])) {
    for (const edge of flattenEdges(proc)) {
      const segs = nonZeroSegments((coordMap.edgeCoords || idMap())[edge.id] || [])
        .filter(([a, z]) => Math.abs(a.x - z.x) < 1e-6 || Math.abs(a.y - z.y) < 1e-6);
      if (!segs.length) continue;
      const src = coords[edge.source], tgt = coords[edge.target];
      for (const [nodeId, b] of Object.entries(coords)) {
        if (nodeId === edge.source || nodeId === edge.target) continue;
        // Artifacts (data references, annotations, groups) are not flow nodes, so a sequence flow
        // crossing one reads fine. DI10 excludes only groups: a message flow through a data object
        // is a separate question, left as it was.
        if (!(nodeId in typeOfNode) || isArtifact(typeOfNode[nodeId]) || !Number.isFinite(b.x)) continue;
        if ((src && contains(b, src, 0)) || (tgt && contains(b, tgt, 0))) continue;
        if (!segs.some(s => segmentEntersShape(s, b, shapeOfNode(nodeId)))) continue;
        const host = hostOfNode[nodeId];
        const note = host === edge.source ? ` (a boundary event of its own source "${host}")`
          : host === edge.target ? ` (a boundary event of its own target "${host}")`
          : hostOfNode[edge.source] === nodeId ? ' (the host of its own boundary-event source)'
          : hostOfNode[edge.target] === nodeId ? ' (the host of its own boundary-event target)' : '';
        issues.push({
          code: 'DI11',
          severity: 'WARNING',
          message: `Sequence flow "${edge.id}" runs through "${nodeId}"${note}, which is neither its source nor its target.`,
          elements: [edge.id, nodeId],
        });
      }
    }
  }

  return issues;
}

/**
 * Which sequence flows have a DI08, DI09 or DI11 finding, and which of the three: the very findings
 * checkDiagramIntegrity reports, as a map. layout-stage.js asks it at the end of the routing chain and
 * hands the answer to repairRemainingFlowDefects (edge-simplify.js).
 *
 * @param lc        Logic-Core
 * @param coordMap  { coords, edgeCoords }
 * @param opts      `tolerance` and `alongOutlineMinPx`, as for checkDiagramIntegrity
 * @returns {Map<string, Set<'DI08'|'DI09'|'DI11'>>} flow id -> codes; a flow without a finding is absent
 */
function sequenceFlowDefects(lc, coordMap, opts = {}) {
  const defects = new Map();
  for (const { code, elements: [flow] } of sequenceFlowIssues(lc, coordMap, {
    tol: opts.tolerance ?? DEFAULT_TOLERANCE, alongMinPx: opts.alongOutlineMinPx ?? DEFAULT_ALONG_MIN_PX,
  })) {
    if (!defects.has(flow)) defects.set(flow, new Set());
    defects.get(flow).add(code);
  }
  return defects;
}

function overlapArea(a, b, tol) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) - tol;
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) - tol;
  return w > 0 && h > 0 ? w * h : 0;
}

function contains(outer, inner, tol) {
  return inner.x >= outer.x - tol
      && inner.y >= outer.y - tol
      && inner.x + inner.w <= outer.x + outer.w + tol
      && inner.y + inner.h <= outer.y + outer.h + tol;
}

function flattenNodes(nodes) {
  const out = [];
  for (const n of nodes || []) {
    out.push(n);
    if (n.nodes) out.push(...flattenNodes(n.nodes));
  }
  return out;
}

// Sequence flows, including ones nested inside an expanded subprocess.
// Deliberately local rather than imported from coordinates.js — di-check.js
// checks the layout and must not share code with what it checks; its only import is types.js.
function flattenEdges(proc) {
  const out = [...(proc.edges || [])];
  for (const n of flattenNodes(proc.nodes)) {
    if (n.edges) out.push(...n.edges);
  }
  return out;
}

function touchesShape(box, pt, tol) {
  return contains(box, { x: pt.x, y: pt.y, w: 0, h: 0 }, tol);
}

function nonZeroSegments(pts) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6) continue;
    out.push([a, b]);
  }
  return out;
}

function overlap1d(a0, a1, b0, b1) {
  return Math.max(0, Math.min(Math.max(a0, a1), b1) - Math.max(Math.min(a0, a1), b0));
}

/** Longest stretch a segment runs collinear (±tol) with one side of `box`, and which side. */
function alongSide([a, b], box, tol) {
  let best = { side: null, length: 0 };
  const consider = (side, length) => { if (length > best.length) best = { side, length }; };
  if (Math.abs(a.x - b.x) <= tol) {
    if (Math.abs(a.x - box.x) <= tol) consider('left', overlap1d(a.y, b.y, box.y, box.y + box.h));
    if (Math.abs(a.x - (box.x + box.w)) <= tol) consider('right', overlap1d(a.y, b.y, box.y, box.y + box.h));
  }
  if (Math.abs(a.y - b.y) <= tol) {
    if (Math.abs(a.y - box.y) <= tol) consider('top', overlap1d(a.x, b.x, box.x, box.x + box.w));
    if (Math.abs(a.y - (box.y + box.h)) <= tol) consider('bottom', overlap1d(a.x, b.x, box.x, box.x + box.w));
  }
  return best;
}

/** Does an axis-parallel segment enter the drawn shape's interior? Same maths as
 *  scripts/bench/layout-metrics.mjs's segmentEntersShape. */
function segmentEntersShape([a, z], box, shape) {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const nx = Math.max(Math.min(a.x, z.x), Math.min(Math.max(a.x, z.x), cx));
  const ny = Math.max(Math.min(a.y, z.y), Math.min(Math.max(a.y, z.y), cy));
  if (shape === 'circle') return Math.hypot(nx - cx, ny - cy) < box.w / 2 - 1;
  if (shape === 'diamond') return Math.abs(nx - cx) / (box.w / 2) + Math.abs(ny - cy) / (box.h / 2) < 1 - 2 / Math.min(box.w, box.h);
  return Math.max(a.x, z.x) > box.x + 1 && Math.min(a.x, z.x) < box.x + box.w - 1
      && Math.max(a.y, z.y) > box.y + 1 && Math.min(a.y, z.y) < box.y + box.h - 1;
}

/**
 * Up to this many participants `classifyUnavoidableDi05` searches for the order with the fewest
 * crossings; above it the answer is "unknown" and every DI05 stays as it is. The search is a
 * dynamic programme over the subsets of participants, 2^n · n steps: 16 participants take a few
 * milliseconds, and the bound keeps a pathological input far below a second.
 */
const UNAVOIDABLE_DI05_MAX_PARTICIPANTS = 16;

/** Appended to the message of a DI05 that `classifyUnavoidableDi05` marks unavoidable. */
const UNAVOIDABLE_DI05_CLAUSE = ' No order of the participants avoids every crossing.';

/**
 * The fewest participant crossings any vertical order of `n` stacked participants can have:
 * min over orders of Σ weight[i][j] · (|pos(i) − pos(j)| − 1) over the pairs i < j, with
 * `weight[i][j]` the number of message flows between i and j (symmetric, zero diagonal). That is
 * DI05's count in a full-width column: a flow crosses every participant between its two ends.
 *
 * Σ w·|Δ| is the sum, over the n − 1 gaps of the order, of the weight that spans the gap, which is
 * the cut between the participants above the gap and the rest. f(S), the least such sum for the
 * set S placed first, is min over v in S of f(S \ v) + cut(S). Exact; 2^n · n steps.
 */
function minimumCrossings(n, weight) {
  const size = 1 << n;
  const degree = weight.map((row) => row.reduce((s, w) => s + w, 0));
  const flows = degree.reduce((s, d) => s + d, 0) / 2;
  const cut = new Float64Array(size);
  const best = new Float64Array(size);
  for (let set = 1; set < size; set++) {
    const v = 31 - Math.clz32(set & -set);
    const rest = set ^ (1 << v);
    let inner = 0;
    for (let r = rest; r; r &= r - 1) inner += weight[v][31 - Math.clz32(r & -r)];
    cut[set] = cut[rest] + degree[v] - 2 * inner;
    let min = Infinity;
    for (let r = set; r; r &= r - 1) {
      const prev = best[set ^ (r & -r)];
      if (prev < min) min = prev;
    }
    best[set] = min + cut[set];
  }
  return best[size - 1] - flows;
}

/**
 * Marks the DI05 findings no participant order could avoid (`checkDiagramIntegrity`'s issues,
 * mutated: each DI05 message gains UNAVOIDABLE_DI05_CLAUSE). Every participant is stacked in one
 * column at full width, so a message flow crosses exactly the participants between its two ends,
 * and a crossing-free order exists only when every participant has at most two message partners
 * and the partners form no cycle (each group of partners is then a chain that fits a column).
 *
 * The findings are marked when (1) the layout is that column and the order read from it explains
 * every DI05 exactly, and (2) no order of all participants is crossing-free (an exact search, up
 * to UNAVOIDABLE_DI05_MAX_PARTICIPANTS participants; above it the answer is unknown). Then every
 * DI05 of the chosen order is marked, also where another order would have fewer crossings (for
 * example under `poolOrder: "declared"`): the model cannot be drawn without one. Any other case
 * returns null and changes nothing: a crossing-free order the layout missed is a layout defect,
 * not an unavoidable crossing. A participant's nodes are its top-level nodes, as DI05 maps them,
 * so the crossings counted are DI05's; a flow to or from a node inside a subprocess has no
 * participant there and the answer is unknown.
 *
 * @returns {{ flows: string[], hubs: Array<{ id: string, partners: number }>, cycle: string[]|null }|null}
 *   the marked flows (in issue order), the participants with more than two partners, or, without
 *   such a participant, the participants of a cycle of partners
 */
function classifyUnavoidableDi05(coordMap, lc, issues, opts = {}) {
  const maxParticipants = opts.maxParticipants ?? UNAVOIDABLE_DI05_MAX_PARTICIPANTS;
  const tol = opts.tolerance ?? DEFAULT_TOLERANCE;
  const di05 = (issues || []).filter((i) => i.code === 'DI05');
  if (!di05.length) return null;

  const participants = Object.entries(coordMap?.poolCoords || {})
    .filter(([id]) => id !== '_singlePool')
    .map(([id, c]) => ({ id, ...c }))
    .filter((p) => [p.x, p.y, p.w, p.h].every(Number.isFinite));
  const n = participants.length;
  if (n < 3 || n > maxParticipants) return null;
  if (participants.some((p) => Math.abs(p.x - participants[0].x) > tol || Math.abs(p.w - participants[0].w) > tol)) return null;
  participants.sort((a, b) => a.y - b.y);
  const position = new Map(participants.map((p, i) => [p.id, i]));

  // DI05's mapping, exactly: a pool's top-level nodes, then each participant itself.
  const ownerOf = idMap();
  for (const proc of (lc.pools || [])) for (const node of (proc.nodes || [])) ownerOf[node.id] = proc.id;
  for (const p of participants) ownerOf[p.id] ??= p.id;

  const reported = new Map(di05.map((i) => [i.elements[0], new Set(i.elements.slice(1))]));
  const explained = new Set();
  const weight = participants.map(() => new Array(n).fill(0));
  for (const mf of (lc.messageFlows || [])) {
    const id = mf.id || `mf_${mf.source}_${mf.target}`;
    const pts = (coordMap.edgeCoords || idMap())[id];
    // DI05 skips an unrouted flow too, so it has no finding to explain. Leaving it out of `weight`
    // is sound: one flow fewer can only lower the fewest crossings, so a positive minimum without
    // it is a positive minimum with it, and the marked findings are all explained by routed flows.
    if (!pts || pts.length < 2) continue;
    const a = position.get(ownerOf[mf.source]);
    const b = position.get(ownerOf[mf.target]);
    if (a === undefined || b === undefined) return null;
    const between = participants.slice(Math.min(a, b) + 1, Math.max(a, b)).map((p) => p.id);
    const seen = reported.get(id) ?? new Set();
    if (seen.size !== between.length || between.some((p) => !seen.has(p))) return null;
    explained.add(id);
    if (a === b) continue;
    weight[a][b]++;
    weight[b][a]++;
  }
  if ([...reported.keys()].some((id) => !explained.has(id))) return null;
  if (minimumCrossings(n, weight) === 0) return null;

  const partners = weight.map((row) => row.filter((w) => w > 0).length);
  const hubs = participants.map((p, i) => ({ id: p.id, partners: partners[i] })).filter((h) => h.partners > 2);
  let cycle = null;
  if (!hubs.length) {
    // Every participant has at most two partners: a group of partners is a chain or a cycle, and
    // a group with as many partner pairs as participants is a cycle.
    const root = participants.map((_, i) => i);
    const find = (i) => (root[i] === i ? i : (root[i] = find(root[i])));
    const pairs = [];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (weight[i][j] > 0) pairs.push([i, j]);
    for (const [i, j] of pairs) root[find(i)] = find(j);
    const members = new Map();
    for (let i = 0; i < n; i++) (members.get(find(i)) ?? members.set(find(i), []).get(find(i))).push(i);
    const pairsIn = new Map();
    for (const [i] of pairs) pairsIn.set(find(i), (pairsIn.get(find(i)) || 0) + 1);
    const closed = [...members].find(([r, m]) => m.length > 2 && (pairsIn.get(r) || 0) >= m.length);
    if (!closed) return null; // unreachable: chains alone fit a column, the minimum would be 0
    cycle = closed[1].map((i) => participants[i].id);
  }

  for (const issue of di05) issue.message += UNAVOIDABLE_DI05_CLAUSE;
  return { flows: di05.map((i) => i.elements[0]), hubs, cycle };
}

/**
 * DI05 findings grouped by the participant each flow leaves (#43). Presentation only: the per-flow
 * `issues` stay the machine contract (HTTP, MCP, tests). Largest group first, then participant id.
 */
function groupDi05BySource(issues, lc) {
  const participantOf = idMap();
  for (const proc of (lc.pools || [])) for (const n of flattenNodes(proc.nodes)) participantOf[n.id] = proc.id;
  const sourceOf = idMap();
  for (const mf of (lc.messageFlows || [])) sourceOf[mf.id || `mf_${mf.source}_${mf.target}`] = mf.source;
  const groups = new Map();
  for (const i of issues) {
    if (i.code !== 'DI05') continue;
    const [flow, ...crossed] = i.elements;
    const participant = participantOf[sourceOf[flow]] ?? sourceOf[flow] ?? '(unknown)';
    if (!groups.has(participant)) groups.set(participant, []);
    groups.get(participant).push({ flow, crossed });
  }
  return [...groups].map(([participant, flows]) => ({ participant, flows }))
    .sort((a, b) => (b.flows.length - a.flows.length) || a.participant.localeCompare(b.participant));
}

/**
 * Human-readable lines for the WARNING-severity diagnostics. Up to `groupThreshold` DI05 findings
 * print one line each, as always; above it they collapse to one line per source participant with
 * a histogram of bands crossed per flow and the worst flows named — at 28 lines the flat list
 * stopped carrying signal (#43); when some of them carry UNAVOIDABLE_DI05_CLAUSE the first line
 * says so, and how many when not all. Every other code prints one line per finding.
 */
function formatDiWarnings(issues, lc, { groupThreshold = 5 } = {}) {
  const warnings = issues.filter(i => i.severity !== 'ERROR');
  const di05 = warnings.filter(i => i.code === 'DI05');
  const grouped = di05.length > groupThreshold;
  const lines = warnings.filter(i => !(grouped && i.code === 'DI05')).map(i => `${i.code} ${i.message}`);
  if (!grouped) return lines;
  // The grouped line prints no message, so the clause of a marked DI05 would be lost: say it here.
  const marked = di05.filter(i => i.message.endsWith(UNAVOIDABLE_DI05_CLAUSE)).length;
  const why = !marked ? ''
    : marked === di05.length ? ' (no order of the participants avoids them; see H15)'
    : ` (no order of the participants avoids ${marked} of them; see H15)`;
  lines.push(`DI05 ${di05.length} message flows cross uninvolved participants${why} — by source participant:`);
  for (const g of groupDi05BySource(di05, lc)) {
    const hist = {};
    for (const f of g.flows) hist[f.crossed.length] = (hist[f.crossed.length] || 0) + 1;
    const bands = Object.keys(hist).map(Number).sort((a, b) => a - b)
      .map(n => `${hist[n]}× ${n} band${n === 1 ? '' : 's'}`).join(', ');
    const worst = Math.max(...g.flows.map(f => f.crossed.length));
    const worstFlows = g.flows.filter(f => f.crossed.length === worst).map(f => f.flow).join(', ');
    lines.push(`    ${g.participant}: ${g.flows.length} flow${g.flows.length === 1 ? '' : 's'} (${bands}); most bands (${worst}): ${worstFlows}`);
  }
  return lines;
}

export {
  checkDiagramIntegrity, sequenceFlowDefects, groupDi05BySource, formatDiWarnings,
  classifyUnavoidableDi05, minimumCrossings, UNAVOIDABLE_DI05_MAX_PARTICIPANTS, UNAVOIDABLE_DI05_CLAUSE,
};

