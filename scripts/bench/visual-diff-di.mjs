/**
 * visual-diff-di.mjs
 *
 * The structural half of visual-diff.mjs: read the BPMN-DI of two versions of one diagram and say,
 * per element id, what moved. Pure functions over XML strings, no dependency.
 *
 * The DI is the primary signal because it is immune to the two things that make a pixel diff noisy:
 * a whole-diagram shift (one new pixel of margin moves every pixel) and antialiasing. A global
 * translation is detected first (the offset most shapes share) and every displacement is then
 * reported relative to it, so "everything moved 10 px right" reads as one line, not two hundred.
 *
 * The XML is the generator's own output, so a tag scanner is enough: elements are matched by local
 * name (BPMNPlane, BPMNShape, BPMNEdge, BPMNLabel, Bounds, waypoint) whatever their prefix.
 */

/** A coordinate change at or below this many px is not a move (rounding to 0.1 in the writer). */
export const MOVE_TOLERANCE_PX = 1;

const TAG = /<(\/?)(?:[\w.-]+:)?([\w.-]+)((?:\s+[^\s=>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
const ATTR = /([^\s=>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function attrs(text) {
  const out = {};
  for (const m of text.matchAll(ATTR)) if (!m[1].includes(':')) out[m[1]] = m[2] ?? m[3];
  return out;
}

const unescapeXml = (s) => s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (_, e) => {
  const map = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
  if (map[e.toLowerCase()]) return map[e.toLowerCase()];
  return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
});

const num = (v) => (v === undefined ? NaN : Number(v));
const bounds = (a) => ({ x: num(a.x), y: num(a.y), w: num(a.width), h: num(a.height) });

/**
 * Parse the BPMN-DI of a document.
 *
 * Elements are keyed by `bpmnElement`; an element drawn on a second diagram plane (a collapsed
 * subprocess's own plane) gets `@<plane bpmnElement>` appended, so the two never collide.
 *
 * @param {string} xml
 * @returns {{ shapes: Map<string, {bounds, label?}>, edges: Map<string, {points, label?}>,
 *             names: Map<string, {name?: string, type: string}> }}
 */
export function parseDi(xml) {
  const shapes = new Map();
  const edges = new Map();
  const names = new Map();
  let plane = null;
  let planeCount = 0;
  let cur = null; // { kind, key, rec }
  let inLabel = false;
  let inDiagram = false;
  const keyOf = (el) => (planeCount > 1 ? `${el}@${plane}` : el);
  for (const m of String(xml).matchAll(TAG)) {
    const [, close, local, attrText, selfClose] = m;
    if (close) {
      if (local === 'BPMNShape' || local === 'BPMNEdge') cur = null;
      else if (local === 'BPMNLabel') inLabel = false;
      else if (local === 'BPMNDiagram') inDiagram = false;
      continue;
    }
    if (local === 'BPMNDiagram') { inDiagram = true; continue; }
    const a = attrs(attrText);
    if (!inDiagram) {
      if (a.id && local !== 'definitions') {
        const entry = { type: local };
        if (a.name !== undefined) entry.name = unescapeXml(a.name);
        if (!names.has(a.id)) names.set(a.id, entry);
      }
      continue;
    }
    if (local === 'BPMNPlane') { plane = a.bpmnElement ?? a.id; planeCount++; continue; }
    if (local === 'BPMNShape' && a.bpmnElement) {
      cur = { kind: 'shape', rec: { bounds: null } };
      shapes.set(keyOf(a.bpmnElement), cur.rec);
      if (selfClose) cur = null;
      continue;
    }
    if (local === 'BPMNEdge' && a.bpmnElement) {
      cur = { kind: 'edge', rec: { points: [] } };
      edges.set(keyOf(a.bpmnElement), cur.rec);
      if (selfClose) cur = null;
      continue;
    }
    if (!cur) continue;
    if (local === 'BPMNLabel') { inLabel = !selfClose; continue; }
    if (local === 'Bounds') {
      if (inLabel) cur.rec.label = bounds(a);
      else if (cur.kind === 'shape') cur.rec.bounds = bounds(a);
      continue;
    }
    if (local === 'waypoint' && cur.kind === 'edge' && !inLabel) cur.rec.points.push({ x: num(a.x), y: num(a.y) });
  }
  return { shapes, edges, names };
}

/** Direction changes along a polyline; collinear interior points and zero-length legs do not count. */
export function countBends(points) {
  const dirs = [];
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) continue;
    const len = Math.hypot(dx, dy);
    dirs.push([dx / len, dy / len]);
  }
  let bends = 0;
  for (let i = 1; i < dirs.length; i++) {
    const cross = dirs[i - 1][0] * dirs[i][1] - dirs[i - 1][1] * dirs[i][0];
    const dot = dirs[i - 1][0] * dirs[i][0] + dirs[i - 1][1] * dirs[i][1];
    if (Math.abs(cross) > 1e-6 || dot < 0) bends++;
  }
  return bends;
}

function polylineLength(points) {
  let len = 0;
  for (let i = 1; i < points.length; i++) len += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  return len;
}

function pointSegmentDistance(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function pointPolylineDistance(p, pts) {
  if (pts.length === 1) return Math.hypot(p.x - pts[0].x, p.y - pts[0].y);
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) d = Math.min(d, pointSegmentDistance(p, pts[i - 1], pts[i]));
  return d;
}

/**
 * How far a route moved: with the same number of waypoints the largest displacement of one
 * waypoint; otherwise the symmetric Hausdorff distance of the two polylines (vertices against the
 * other line), which is what "how far did the line move" means when points were added or dropped.
 * `t` is subtracted from the after route first.
 */
export function routeDisplacement(before, after, t = { dx: 0, dy: 0 }) {
  const shifted = after.map((p) => ({ x: p.x - t.dx, y: p.y - t.dy }));
  if (!before.length || !shifted.length) return 0;
  if (before.length === shifted.length) {
    let d = 0;
    for (let i = 0; i < before.length; i++) d = Math.max(d, Math.hypot(before[i].x - shifted[i].x, before[i].y - shifted[i].y));
    return d;
  }
  let d = 0;
  for (const p of before) d = Math.max(d, pointPolylineDistance(p, shifted));
  for (const p of shifted) d = Math.max(d, pointPolylineDistance(p, before));
  return d;
}

const round1 = (v) => Math.round(v * 10) / 10;

/**
 * The offset most shapes share: the most frequent (dx, dy) of the shapes present in both versions,
 * rounded to whole px. Reported only when it is not (0, 0) and a strict majority of the common
 * shapes (and at least two) moved by exactly it — otherwise null, so a 50/50 split never picks an
 * offset by element order.
 */
export function globalTranslation(before, after) {
  const counts = new Map();
  let common = 0;
  for (const [id, b] of before.shapes) {
    const a = after.shapes.get(id);
    if (!a?.bounds || !b.bounds) continue;
    common++;
    const k = `${Math.round(a.bounds.x - b.bounds.x)},${Math.round(a.bounds.y - b.bounds.y)}`;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  let best = null;
  for (const [k, n] of counts) if (!best || n > best.n) best = { k, n };
  if (!best || best.k === '0,0' || best.n < 2 || best.n * 2 <= common) return null;
  const [dx, dy] = best.k.split(',').map(Number);
  return { dx, dy, share: round1(best.n / common), shapes: best.n, of: common };
}

function boxDelta(b, a, t) {
  return {
    dx: round1(a.x - b.x - t.dx), dy: round1(a.y - b.y - t.dy),
    dw: round1(a.w - b.w), dh: round1(a.h - b.h),
  };
}

const boxMoved = (d) => Math.max(Math.abs(d.dx), Math.abs(d.dy), Math.abs(d.dw), Math.abs(d.dh)) > MOVE_TOLERANCE_PX;

function labelChange(bl, al, t) {
  if (!bl && !al) return null;
  if (!bl) return { change: 'added', after: al };
  if (!al) return { change: 'removed', before: bl };
  const d = boxDelta(bl, al, t);
  return boxMoved(d) ? { change: 'moved', ...d } : null;
}

/**
 * Element-level diff of two DI documents (strings or `parseDi` results).
 *
 * @returns {{
 *   translation: {dx, dy, share, shapes, of} | null,
 *   shapes: Array<{ id, name?, type?, change: 'moved'|'added'|'removed', dx?, dy?, dw?, dh?, dist? }>,
 *   edges: Array<{ id, name?, type?, change, bendsBefore?, bendsAfter?, pointsBefore?, pointsAfter?,
 *                  maxDisplacement?, lengthDelta? }>,
 *   labels: Array<{ id, name?, owner: 'shape'|'edge', change, dx?, dy?, dw?, dh? }>,
 *   counts: { shapesMoved, shapesAdded, shapesRemoved, edgesChanged, edgesAdded, edgesRemoved,
 *             bendsBefore, bendsAfter, labelsChanged },
 * }}
 * Every list is sorted by size of change, largest first.
 */
export function diffDi(beforeXml, afterXml) {
  const before = typeof beforeXml === 'string' ? parseDi(beforeXml) : beforeXml;
  const after = typeof afterXml === 'string' ? parseDi(afterXml) : afterXml;
  const translation = globalTranslation(before, after);
  const t = translation ?? { dx: 0, dy: 0 };
  const describe = (id) => {
    const n = after.names.get(id.split('@')[0]) ?? before.names.get(id.split('@')[0]);
    const out = { id };
    if (n?.type) out.type = n.type;
    if (n?.name) out.name = n.name;
    return out;
  };
  const shapes = [];
  const edges = [];
  const labels = [];
  for (const [id, b] of before.shapes) {
    const a = after.shapes.get(id);
    if (!a) { shapes.push({ ...describe(id), change: 'removed', before: b.bounds }); continue; }
    if (b.bounds && a.bounds) {
      const d = boxDelta(b.bounds, a.bounds, t);
      if (boxMoved(d)) shapes.push({ ...describe(id), change: 'moved', ...d, dist: round1(Math.hypot(d.dx, d.dy) + Math.abs(d.dw) + Math.abs(d.dh)) });
    }
    const l = labelChange(b.label, a.label, t);
    if (l) labels.push({ ...describe(id), owner: 'shape', ...l });
  }
  for (const [id, a] of after.shapes) if (!before.shapes.has(id)) shapes.push({ ...describe(id), change: 'added', after: a.bounds });
  let bendsBefore = 0, bendsAfter = 0;
  for (const [id, b] of before.edges) {
    const bb = countBends(b.points);
    bendsBefore += bb;
    const a = after.edges.get(id);
    if (!a) { edges.push({ ...describe(id), change: 'removed', bendsBefore: bb, pointsBefore: b.points.length }); continue; }
    const ba = countBends(a.points);
    const disp = round1(routeDisplacement(b.points, a.points, t));
    if (disp > MOVE_TOLERANCE_PX || ba !== bb) {
      edges.push({
        ...describe(id), change: 'moved', bendsBefore: bb, bendsAfter: ba,
        pointsBefore: b.points.length, pointsAfter: a.points.length, maxDisplacement: disp,
        lengthDelta: round1(polylineLength(a.points) - polylineLength(b.points)),
      });
    }
    const l = labelChange(b.label, a.label, t);
    if (l) labels.push({ ...describe(id), owner: 'edge', ...l });
  }
  for (const [id, a] of after.edges) {
    const ba = countBends(a.points);
    bendsAfter += ba;
    if (!before.edges.has(id)) edges.push({ ...describe(id), change: 'added', bendsAfter: ba, pointsAfter: a.points.length });
  }
  const weight = (e) => (e.change === 'moved' ? (e.dist ?? e.maxDisplacement ?? Math.hypot(e.dx, e.dy) + Math.abs(e.dw) + Math.abs(e.dh)) + 1000 * Math.abs((e.bendsAfter ?? 0) - (e.bendsBefore ?? 0)) : 1e6);
  for (const list of [shapes, edges, labels]) list.sort((x, y) => weight(y) - weight(x) || x.id.localeCompare(y.id));
  return {
    translation,
    shapes, edges, labels,
    counts: {
      shapesMoved: shapes.filter((s) => s.change === 'moved').length,
      shapesAdded: shapes.filter((s) => s.change === 'added').length,
      shapesRemoved: shapes.filter((s) => s.change === 'removed').length,
      edgesChanged: edges.filter((e) => e.change === 'moved').length,
      edgesAdded: edges.filter((e) => e.change === 'added').length,
      edgesRemoved: edges.filter((e) => e.change === 'removed').length,
      bendsBefore, bendsAfter,
      labelsChanged: labels.length,
    },
  };
}

/** Margin bpmn/svg.js puts around the content bounds; the SVG origin is `min - SVG_PADDING`. */
export const SVG_PADDING = 50;

/**
 * Smallest x and y of the DI content: shape bounds and waypoints, with `labels` also label bounds.
 * null for a document without geometry.
 */
export function diBounds(di, { labels = false } = {}) {
  let minX = Infinity, minY = Infinity;
  const box = (b) => { if (b) { minX = Math.min(minX, b.x); minY = Math.min(minY, b.y); } };
  for (const s of di.shapes.values()) { box(s.bounds); if (labels) box(s.label); }
  for (const e of di.edges.values()) { for (const p of e.points) box(p); if (labels) box(e.label); }
  return Number.isFinite(minX) ? { minX, minY } : null;
}

/**
 * Where DI coordinates land in the SVG: `svg = di + origin`. bpmn/svg.js draws everything shifted
 * by `SVG_PADDING - min(content)`, so two versions whose content bounds differ are drawn with
 * different origins even where nothing moved.
 *
 * Read from the SVG itself where possible: every `<g data-element-id="X"><rect …>` (a `<title>` tooltip from the node's
 * documentation may come first) whose size equals
 * the DI bounds of X is an anchor, and the offset most anchors agree on wins (`source: 'anchor'`).
 * Without an anchor (an SVG from a checkout that predates the element ids, a diagram without a
 * rectangle) it is derived from the DI content bounds (`source: 'bounds'`), which svg.js computes
 * from nearly the same point set (it leaves edge labels out).
 *
 * @returns {{ x: number, y: number, source: 'anchor'|'bounds'|'none', anchors?: number }}
 */
export function svgOrigin(svg, di) {
  const counts = new Map();
  for (const m of String(svg).matchAll(/<g data-element-id="([^"]+)">\s*(?:<title>[^<]*<\/title>\s*)?<rect\b([^>]*)>/g)) {
    const b = di.shapes.get(m[1])?.bounds;
    if (!b) continue;
    const a = attrs(m[2]);
    const x = num(a.x), y = num(a.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(num(a.width) - b.w) > 0.5 || Math.abs(num(a.height) - b.h) > 0.5) continue;
    const k = `${round1(x - b.x)},${round1(y - b.y)}`;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  let best = null;
  for (const [k, n] of counts) if (!best || n > best.n) best = { k, n };
  if (best) {
    const [x, y] = best.k.split(',').map(Number);
    return { x, y, source: 'anchor', anchors: best.n };
  }
  const bounds = diBounds(di);
  if (!bounds) return { x: 0, y: 0, source: 'none' };
  return { x: SVG_PADDING - bounds.minX, y: SVG_PADDING - bounds.minY, source: 'bounds' };
}

/**
 * Candidate pixel offsets of the after render against the before render, best first in no
 * particular order: none; the origin difference alone (content bounds moved, nothing else did);
 * the global translation plus the origin difference (the real shift of the shared content); and
 * the translation alone. Duplicates removed. The caller tries each and keeps the one with the
 * fewest changed pixels.
 */
export function alignmentOffsets(translation, originBefore, originAfter, scale) {
  const t = translation ?? { dx: 0, dy: 0 };
  const o = { x: originAfter.x - originBefore.x, y: originAfter.y - originBefore.y };
  const raw = [
    { x: 0, y: 0, why: 'none' },
    { x: o.x * scale, y: o.y * scale, why: 'origin' },
    { x: (t.dx + o.x) * scale, y: (t.dy + o.y) * scale, why: 'translation+origin' },
    { x: t.dx * scale, y: t.dy * scale, why: 'translation' },
  ];
  const seen = new Set();
  return raw.filter((c) => {
    const k = `${Math.round(c.x)},${Math.round(c.y)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** True when the diff found nothing (the files may still differ in bytes, e.g. a non-DI attribute). */
export function diIsEmpty(d) {
  return !d.translation && !d.shapes.length && !d.edges.length && !d.labels.length;
}

const fmt = (v) => (v > 0 ? `+${v}` : `${v}`);
const who = (e) => (e.name ? `${e.id} "${e.name.replace(/\s+/g, ' ')}"` : e.id);

/** One line of text per change, for summary.md and the gallery. */
export function describeDiChanges(d, { limit = 40 } = {}) {
  const lines = [];
  if (d.translation) lines.push(`global translation dx=${d.translation.dx} dy=${d.translation.dy} (${d.translation.shapes}/${d.translation.of} shapes); offsets below are relative to it`);
  for (const s of d.shapes) {
    if (s.change === 'moved') {
      const parts = [];
      if (s.dx || s.dy) parts.push(`moved dx=${s.dx} dy=${s.dy}`);
      if (s.dw || s.dh) parts.push(`resized dw=${fmt(s.dw)} dh=${fmt(s.dh)}`);
      lines.push(`shape ${who(s)}${s.type ? ` [${s.type}]` : ''}: ${parts.join(', ')}`);
    } else lines.push(`shape ${who(s)}${s.type ? ` [${s.type}]` : ''}: ${s.change}`);
  }
  for (const e of d.edges) {
    if (e.change === 'moved') {
      const bend = e.bendsBefore === e.bendsAfter ? `bends ${e.bendsAfter}` : `bends ${e.bendsBefore}->${e.bendsAfter}`;
      lines.push(`edge ${who(e)}${e.type ? ` [${e.type}]` : ''}: ${bend}, max displacement ${e.maxDisplacement}px, length ${fmt(e.lengthDelta)}px, points ${e.pointsBefore}->${e.pointsAfter}`);
    } else lines.push(`edge ${who(e)}${e.type ? ` [${e.type}]` : ''}: ${e.change}`);
  }
  for (const l of d.labels) {
    if (l.change === 'moved') lines.push(`label of ${l.owner} ${who(l)}: moved dx=${l.dx} dy=${l.dy}${l.dw || l.dh ? `, resized dw=${fmt(l.dw)} dh=${fmt(l.dh)}` : ''}`);
    else lines.push(`label of ${l.owner} ${who(l)}: ${l.change}`);
  }
  if (lines.length > limit) return [...lines.slice(0, limit), `… ${lines.length - limit} more`];
  return lines;
}
