/**
 * visual-diff-pixels.mjs
 *
 * The pixel half of visual-diff.mjs: two rendered diagrams (tightly packed RGBA, as
 * `renderRgba` of scripts/shared/png.js returns them) in, an overlay and the changed regions out.
 * Pure functions over typed arrays; rendering and PNG encoding stay with the caller.
 *
 *  - `placePair` puts both images on one canvas, the after image shifted by an offset (a
 *    whole-diagram translation found in the DI), padded white to the common size.
 *  - `pixelDiff` classifies every pixel: unchanged (drawn light grey on the overlay when it has
 *    ink), only-before (red: ink that went away) or only-after (green: ink that arrived).
 *  - `clusterChanges` groups changed pixels into boxes on a coarse cell grid, so a moved flow is
 *    one region, not a hundred specks; tiny clusters (antialiasing) are dropped.
 *  - `sideBySide` / `upscale` / `strokeRect` build the enlarged before | after crops.
 */

/** Overlay colours. */
export const COLORS = Object.freeze({
  onlyBefore: [214, 39, 40],
  onlyAfter: [30, 150, 50],
  box: [31, 119, 180],
  separator: [120, 120, 120],
});

/** Defaults: channel difference that counts as a change, cluster grid, and the crop cap. */
export const PIXEL_DIFF_DEFAULTS = Object.freeze({
  tolerance: 48,
  cell: 8,
  gap: 4,
  minPixels: 6,
  maxBoxes: 12,
});

const ink = (p, i) => 255 - (0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]);

/**
 * Both images on one white canvas. `offset` is how far the after image's content moved relative
 * to the before image's, in px; the after image is placed `-offset` from the before image so equal
 * content lands on equal pixels.
 *
 * @returns {{ width, height, before: Uint8Array, after: Uint8Array, beforeAt: {x,y}, afterAt: {x,y} }}
 */
export function placePair(before, after, offset = { x: 0, y: 0 }) {
  const ox = Math.round(offset.x), oy = Math.round(offset.y);
  const beforeAt = { x: Math.max(0, ox), y: Math.max(0, oy) };
  const afterAt = { x: Math.max(0, -ox), y: Math.max(0, -oy) };
  const width = Math.max(beforeAt.x + before.width, afterAt.x + after.width);
  const height = Math.max(beforeAt.y + before.height, afterAt.y + after.height);
  return {
    width, height, beforeAt, afterAt,
    before: placeOn(before, width, height, beforeAt),
    after: placeOn(after, width, height, afterAt),
  };
}

function placeOn(img, width, height, at) {
  const out = new Uint8Array(width * height * 4).fill(255);
  const row = img.width * 4;
  for (let y = 0; y < img.height; y++) {
    out.set(img.rgba.subarray(y * row, y * row + row), ((at.y + y) * width + at.x) * 4);
  }
  return out;
}

/**
 * Classify every pixel of two same-size RGBA images.
 *
 * @returns {{ mask: Uint8Array, overlay: Uint8Array, changed: number, onlyBefore: number, onlyAfter: number }}
 *   `mask` per pixel: 0 unchanged, 1 only-before (red), 2 only-after (green).
 */
export function pixelDiff(before, after, width, height, { tolerance = PIXEL_DIFF_DEFAULTS.tolerance } = {}) {
  const n = width * height;
  if (before.length !== n * 4 || after.length !== n * 4) throw new RangeError(`pixelDiff: both images must be ${width} × ${height} RGBA`);
  const mask = new Uint8Array(n);
  const overlay = new Uint8Array(n * 4);
  let onlyBefore = 0, onlyAfter = 0;
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const d = Math.max(Math.abs(before[i] - after[i]), Math.abs(before[i + 1] - after[i + 1]), Math.abs(before[i + 2] - after[i + 2]));
    let c;
    if (d > tolerance) {
      if (ink(before, i) >= ink(after, i)) { mask[p] = 1; onlyBefore++; c = COLORS.onlyBefore; } else { mask[p] = 2; onlyAfter++; c = COLORS.onlyAfter; }
    } else {
      const g = Math.round(255 - Math.max(ink(before, i), ink(after, i)) * 0.25);
      c = [g, g, g];
    }
    overlay[i] = c[0]; overlay[i + 1] = c[1]; overlay[i + 2] = c[2]; overlay[i + 3] = 255;
  }
  return { mask, overlay, changed: onlyBefore + onlyAfter, onlyBefore, onlyAfter };
}

/**
 * Try each candidate offset (see alignmentOffsets in visual-diff-di.mjs) and keep the alignment
 * with the fewest changed pixels; ties keep the earlier candidate.
 *
 * @returns {{ offset, placed, diff, tried: Array<{x, y, why?, changed}> }}
 */
export function bestAlignment(before, after, offsets, opts) {
  let best = null;
  const tried = [];
  for (const offset of offsets) {
    const placed = placePair(before, after, offset);
    const diff = pixelDiff(placed.before, placed.after, placed.width, placed.height, opts);
    tried.push({ ...offset, changed: diff.changed });
    if (!best || diff.changed < best.diff.changed) best = { offset, placed, diff };
  }
  return { ...best, tried };
}

/**
 * Group the changed pixels of `mask` into boxes: count changed pixels per `cell`×`cell` cell, join
 * changed cells no more than `gap` cells apart (Chebyshev) into one component, drop components
 * under `minPixels` changed pixels, sort by changed pixels (largest first) and keep `maxBoxes`.
 *
 * @returns {{ boxes: Array<{x, y, w, h, pixels}>, total: number }} `total` before the cap
 */
export function clusterChanges(mask, width, height, opts = {}) {
  const { cell, gap, minPixels, maxBoxes } = { ...PIXEL_DIFF_DEFAULTS, ...opts };
  const gw = Math.ceil(width / cell), gh = Math.ceil(height / cell);
  const counts = new Uint32Array(gw * gh);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const cy = Math.floor(y / cell) * gw;
    for (let x = 0; x < width; x++) if (mask[row + x]) counts[cy + Math.floor(x / cell)]++;
  }
  const seen = new Uint8Array(gw * gh);
  const comps = [];
  for (let start = 0; start < counts.length; start++) {
    if (!counts[start] || seen[start]) continue;
    seen[start] = 1;
    const stack = [start];
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1, pixels = 0;
    while (stack.length) {
      const c = stack.pop();
      const cx = c % gw, cy = (c - cx) / gw;
      pixels += counts[c];
      x0 = Math.min(x0, cx); x1 = Math.max(x1, cx); y0 = Math.min(y0, cy); y1 = Math.max(y1, cy);
      for (let ny = Math.max(0, cy - gap); ny <= Math.min(gh - 1, cy + gap); ny++) {
        for (let nx = Math.max(0, cx - gap); nx <= Math.min(gw - 1, cx + gap); nx++) {
          const k = ny * gw + nx;
          if (counts[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
        }
      }
    }
    if (pixels < minPixels) continue;
    const x = x0 * cell, y = y0 * cell;
    comps.push({ x, y, w: Math.min(width, (x1 + 1) * cell) - x, h: Math.min(height, (y1 + 1) * cell) - y, pixels });
  }
  comps.sort((a, b) => b.pixels - a.pixels || a.y - b.y || a.x - b.x);
  return { boxes: comps.slice(0, maxBoxes), total: comps.length };
}

/** `box` grown by `margin` on every side and clamped to the image. */
export function padBox(box, margin, width, height) {
  const x = Math.max(0, box.x - margin), y = Math.max(0, box.y - margin);
  return { x, y, w: Math.min(width, box.x + box.w + margin) - x, h: Math.min(height, box.y + box.h + margin) - y };
}

/** Nearest-neighbour enlargement by an integer factor. */
export function upscale(rgba, width, height, k) {
  if (k === 1) return rgba;
  const W = width * k;
  const out = new Uint8Array(W * height * k * 4);
  for (let y = 0; y < height * k; y++) {
    const sy = Math.floor(y / k);
    for (let x = 0; x < W; x++) {
      const s = (sy * width + Math.floor(x / k)) * 4;
      const d = (y * W + x) * 4;
      out[d] = rgba[s]; out[d + 1] = rgba[s + 1]; out[d + 2] = rgba[s + 2]; out[d + 3] = rgba[s + 3];
    }
  }
  return out;
}

/** Images of equal height next to each other, `gap` px of separator colour between them. */
export function sideBySide(images, width, height, gap = 6) {
  const W = images.length * width + (images.length - 1) * gap;
  const out = new Uint8Array(W * height * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = COLORS.separator[0]; out[i + 1] = COLORS.separator[1]; out[i + 2] = COLORS.separator[2]; out[i + 3] = 255;
  }
  images.forEach((img, k) => {
    const x0 = k * (width + gap);
    for (let y = 0; y < height; y++) out.set(img.subarray(y * width * 4, (y + 1) * width * 4), (y * W + x0) * 4);
  });
  return { rgba: out, width: W, height };
}

/** Draw a rectangle outline `thickness` px wide into an RGBA image, in place. */
export function strokeRect(rgba, width, height, { x, y, w, h }, color = COLORS.box, thickness = 2) {
  const put = (px, py) => {
    if (px < 0 || py < 0 || px >= width || py >= height) return;
    const i = (py * width + px) * 4;
    rgba[i] = color[0]; rgba[i + 1] = color[1]; rgba[i + 2] = color[2]; rgba[i + 3] = 255;
  };
  for (let t = 0; t < thickness; t++) {
    for (let px = x - t; px < x + w + t; px++) { put(px, y - 1 - t); put(px, y + h + t); }
    for (let py = y - 1 - t; py <= y + h + t; py++) { put(x - 1 - t, py); put(x + w + t, py); }
  }
}

/** Integer zoom that brings the longer side of a crop near `targetPx`, between 1 and `maxZoom`. */
export function zoomFor(w, h, targetPx = 480, maxZoom = 4) {
  return Math.max(1, Math.min(maxZoom, Math.floor(targetPx / Math.max(w, h))));
}
