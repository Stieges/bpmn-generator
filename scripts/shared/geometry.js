/**
 * Straight-line shape clipping — shared between notations — and the label box predicates the BPMN
 * label check and the node label placement share.
 *
 * Lives in shared/, not bpmn/, because a second notation (DMN's DRD) now needs it too: DMN
 * requirement connections (information/knowledge/authority) are, like a BPMN Association, unstyled
 * straight lines between two shape borders — no orthogonal routing. shared/ takes what a second
 * notation demonstrably imports, not everything that could be phrased format-independently. The three
 * orthogonal-routing helpers (clipOrthogonal and its BPMN-shape-specific siblings) stay in
 * scripts/bpmn/coordinates.js — see the comment there for why they did not travel with these two.
 *
 * Moved verbatim from scripts/bpmn/coordinates.js (lines 777-795), where they were private. Pure
 * functions, no config, no notation knowledge — every coordinate here is `{x,y,w,h}` or `{x,y}`,
 * never `{x,y,width,height}` (that shape is DI-only; see CLAUDE.md's Conventions section).
 */

/**
 * Straight connection between two shapes, clipped to both borders.
 * Associations are drawn as straight lines in BPMN, so this is a plain
 * centre-to-centre segment cut back to where it meets each rectangle.
 */
export function clipStraight(a, b) {
  const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
  const bc = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  return [clipToRect(ac, bc, a), clipToRect(bc, ac, b)];
}

/** Move `from` (a shape centre) onto the border of `rect`, along from→towards. */
export function clipToRect(from, towards, rect) {
  const dx = towards.x - from.x;
  const dy = towards.y - from.y;
  if (dx === 0 && dy === 0) return { x: from.x, y: from.y };
  const halfW = rect.w / 2;
  const halfH = rect.h / 2;
  const scale = Math.min(
    dx === 0 ? Infinity : halfW / Math.abs(dx),
    dy === 0 ? Infinity : halfH / Math.abs(dy),
  );
  return { x: from.x + dx * scale, y: from.y + dy * scale };
}

// ─────────────────────────────────────────────────────────────────────
// Label box predicates
// ─────────────────────────────────────────────────────────────────────
//
// segmentEntersBox and LABEL_CROSS_DEPTH_PX are shared by bpmn/label-check.js (hint H18, which
// re-exports them) and bpmn/coordinates.js (placeNodeLabelsAvoidingFlows), so the check and the
// placement trigger judge a crossing alike; boxOverlap is used by the placement trigger only. They
// live here because label-check.js imports coordinates.js.

/**
 * A route has to reach this far into a label box, on both axes, to cross it. A route that only
 * grazes the outline (touching, or one pixel in) is no crossing: the text is centred in the box and
 * its first and last pixel rows are blank.
 */
export const LABEL_CROSS_DEPTH_PX = 2;

/**
 * Does the segment p–q pass through the box shrunk by `depth` on every side? Strictly inside: a
 * segment along the shrunk outline does not count. Liang–Barsky clipping, so diagonal segments too.
 */
export function segmentEntersBox(p, q, box, depth = LABEL_CROSS_DEPTH_PX) {
  const x0 = box.x + depth, x1 = box.x + box.w - depth;
  const y0 = box.y + depth, y1 = box.y + box.h - depth;
  if (!(x0 < x1 && y0 < y1)) return false;
  const dx = q.x - p.x, dy = q.y - p.y;
  let t0 = 0, t1 = 1;
  const clip = (den, num) => {
    // p + t·d on the inner side of one boundary: den·t ≤ num
    if (den === 0) return num > 0;
    const t = num / den;
    if (den > 0) { if (t < t1) t1 = t; } else if (t > t0) t0 = t;
    return t0 <= t1;
  };
  if (!clip(-dx, p.x - x0) || !clip(dx, x1 - p.x) || !clip(-dy, p.y - y0) || !clip(dy, y1 - p.y)) return false;
  if (t1 - t0 > 1e-9) return true;
  // A single point (a degenerate segment, or a corner touch): strictly inside only.
  const x = p.x + t0 * dx, y = p.y + t0 * dy;
  return x > x0 && x < x1 && y > y0 && y < y1;
}

/** The size `{ w, h }` of the intersection of two boxes; null when they only touch or lie apart. */
export function boxOverlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? { w, h } : null;
}
