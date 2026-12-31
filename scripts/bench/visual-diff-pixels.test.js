/**
 * The pixel half of the visual diff (visual-diff-pixels.mjs) on tiny RGBA arrays: alignment,
 * classification, clustering, crops. The last block renders two small SVGs with the optional
 * renderer of scripts/shared/png.js and is skipped, with a note, when the renderer is not installed.
 */
import { describe, test, expect } from '@jest/globals';
import { placePair, pixelDiff, bestAlignment, clusterChanges, padBox, upscale, sideBySide, strokeRect, zoomFor, COLORS } from './visual-diff-pixels.mjs';
import { loadPngRenderer } from '../shared/png.js';

/** A white `w × h` RGBA image with the given pixels black. */
function img(w, h, black = []) {
  const rgba = new Uint8Array(w * h * 4).fill(255);
  for (const [x, y] of black) rgba.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3);
  return { rgba, width: w, height: h };
}
const px = (rgba, w, x, y) => Array.from(rgba.subarray((y * w + x) * 4, (y * w + x) * 4 + 4));

describe('placePair', () => {
  test('pads both images white to the common size', () => {
    const p = placePair(img(2, 1, [[0, 0]]), img(3, 2, [[2, 1]]));
    expect([p.width, p.height]).toEqual([3, 2]);
    expect(px(p.before, 3, 0, 0)).toEqual([0, 0, 0, 255]);
    expect(px(p.before, 3, 2, 1)).toEqual([255, 255, 255, 255]);
    expect(px(p.after, 3, 2, 1)).toEqual([0, 0, 0, 255]);
  });

  test('an offset puts equal content on equal pixels', () => {
    // The after image shows the same dot one pixel further right and down.
    const p = placePair(img(3, 3, [[0, 0]]), img(3, 3, [[1, 1]]), { x: 1, y: 1 });
    expect([p.width, p.height]).toEqual([4, 4]);
    expect(p.beforeAt).toEqual({ x: 1, y: 1 });
    expect(p.afterAt).toEqual({ x: 0, y: 0 });
    expect(pixelDiff(p.before, p.after, p.width, p.height).changed).toBe(0);
  });
});

describe('bestAlignment', () => {
  test('keeps the candidate with the fewest changed pixels and reports every try', () => {
    // Same content, drawn 2 px further right in the after image (its SVG origin moved).
    const b = img(6, 2, [[1, 0], [2, 1]]);
    const a = img(6, 2, [[3, 0], [4, 1]]);
    const r = bestAlignment(b, a, [{ x: 0, y: 0, why: 'none' }, { x: 2, y: 0, why: 'origin' }]);
    expect(r.offset.why).toBe('origin');
    expect(r.diff.changed).toBe(0);
    expect(r.tried.map((t) => t.changed)).toEqual([4, 0]);
  });

  test('a tie keeps the earlier candidate', () => {
    const b = img(2, 1), a = img(2, 1);
    expect(bestAlignment(b, a, [{ x: 0, y: 0, why: 'none' }, { x: 1, y: 0, why: 'origin' }]).offset.why).toBe('none');
  });
});

describe('pixelDiff', () => {
  test('red for ink only before, green for ink only after, grey for shared ink, white for none', () => {
    const b = img(4, 1, [[0, 0], [1, 0]]);
    const a = img(4, 1, [[1, 0], [2, 0]]);
    const d = pixelDiff(b.rgba, a.rgba, 4, 1);
    expect(Array.from(d.mask)).toEqual([1, 0, 2, 0]);
    expect([d.changed, d.onlyBefore, d.onlyAfter]).toEqual([2, 1, 1]);
    expect(px(d.overlay, 4, 0, 0)).toEqual([...COLORS.onlyBefore, 255]);
    expect(px(d.overlay, 4, 2, 0)).toEqual([...COLORS.onlyAfter, 255]);
    const [g] = px(d.overlay, 4, 1, 0);
    expect(g).toBeGreaterThan(150); // light grey, not black
    expect(g).toBeLessThan(255);
    expect(px(d.overlay, 4, 3, 0)).toEqual([255, 255, 255, 255]);
  });

  test('differences within the tolerance (antialiasing) are unchanged', () => {
    const b = img(1, 1), a = img(1, 1);
    a.rgba.fill(220, 0, 3);
    expect(pixelDiff(b.rgba, a.rgba, 1, 1).changed).toBe(0);
    expect(pixelDiff(b.rgba, a.rgba, 1, 1, { tolerance: 10 }).changed).toBe(1);
  });

  test('refuses images of another size', () => {
    expect(() => pixelDiff(new Uint8Array(4), new Uint8Array(8), 1, 1)).toThrow(RangeError);
  });
});

describe('clusterChanges', () => {
  const mask = (w, h, on) => { const m = new Uint8Array(w * h); for (const [x, y] of on) m[y * w + x] = 1; return m; };

  test('nearby changes join, distant ones stay apart, largest first', () => {
    // 40 × 20 grid, cell 4, gap 1: a 3-pixel blob at the left, a 5-pixel blob at the right.
    const m = mask(40, 20, [[1, 1], [2, 1], [5, 2], [34, 10], [35, 10], [36, 11], [37, 12], [38, 12]]);
    const { boxes, total } = clusterChanges(m, 40, 20, { cell: 4, gap: 1, minPixels: 1 });
    expect(total).toBe(2);
    expect(boxes).toEqual([
      { x: 32, y: 8, w: 8, h: 8, pixels: 5 },
      { x: 0, y: 0, w: 8, h: 4, pixels: 3 },
    ]);
  });

  test('a gap wider than `gap` cells splits a line into two regions', () => {
    const m = mask(40, 4, [[0, 0], [1, 0], [30, 0], [31, 0]]);
    expect(clusterChanges(m, 40, 4, { cell: 4, gap: 1, minPixels: 1 }).total).toBe(2);
    expect(clusterChanges(m, 40, 4, { cell: 4, gap: 7, minPixels: 1 }).total).toBe(1);
  });

  test('specks under minPixels are dropped; the list is capped at maxBoxes', () => {
    const on = [];
    for (let i = 0; i < 5; i++) on.push([i * 10, 0], [i * 10 + 1, 0]);
    on.push([60, 0]);
    const m = mask(64, 2, on);
    const r = clusterChanges(m, 64, 2, { cell: 2, gap: 0, minPixels: 2, maxBoxes: 3 });
    expect(r.total).toBe(5);
    expect(r.boxes).toHaveLength(3);
  });

  test('box edges are clamped to the image', () => {
    const { boxes } = clusterChanges(mask(10, 10, [[9, 9]]), 10, 10, { cell: 8, gap: 0, minPixels: 1 });
    expect(boxes).toEqual([{ x: 8, y: 8, w: 2, h: 2, pixels: 1 }]);
  });
});

describe('crops', () => {
  test('padBox grows and clamps', () => {
    expect(padBox({ x: 2, y: 2, w: 4, h: 4 }, 3, 8, 20)).toEqual({ x: 0, y: 0, w: 8, h: 9 });
  });

  test('upscale repeats pixels', () => {
    const { rgba } = img(2, 1, [[1, 0]]);
    const up = upscale(rgba, 2, 1, 2);
    expect(up.length).toBe(4 * 2 * 4);
    expect(px(up, 4, 1, 1)).toEqual([255, 255, 255, 255]);
    expect(px(up, 4, 2, 0)).toEqual([0, 0, 0, 255]);
    expect(px(up, 4, 3, 1)).toEqual([0, 0, 0, 255]);
    expect(upscale(rgba, 2, 1, 1)).toBe(rgba);
  });

  test('sideBySide puts panels next to each other with a separator', () => {
    const a = img(2, 1).rgba, b = img(2, 1, [[0, 0], [1, 0]]).rgba;
    const s = sideBySide([a, b], 2, 1, 1);
    expect([s.width, s.height]).toEqual([5, 1]);
    expect(px(s.rgba, 5, 1, 0)).toEqual([255, 255, 255, 255]);
    expect(px(s.rgba, 5, 2, 0)).toEqual([...COLORS.separator, 255]);
    expect(px(s.rgba, 5, 3, 0)).toEqual([0, 0, 0, 255]);
  });

  test('strokeRect draws outside the box and never out of bounds', () => {
    const { rgba } = img(6, 6);
    strokeRect(rgba, 6, 6, { x: 2, y: 2, w: 2, h: 2 }, [1, 2, 3], 1);
    expect(px(rgba, 6, 1, 1)).toEqual([1, 2, 3, 255]);
    expect(px(rgba, 6, 2, 2)).toEqual([255, 255, 255, 255]);
    expect(() => strokeRect(rgba, 6, 6, { x: 0, y: 0, w: 6, h: 6 })).not.toThrow();
  });

  test('zoomFor brings small crops near the target and never shrinks', () => {
    expect(zoomFor(100, 50)).toBe(4);
    expect(zoomFor(200, 50)).toBe(2);
    expect(zoomFor(2000, 50)).toBe(1);
  });
});

const renderer = await loadPngRenderer().catch((err) => {
  console.warn(`visual-diff-pixels.test.js: renderer tests skipped — ${err.message}`);
  return null;
});

(renderer ? describe : describe.skip)('with the renderer', () => {
  const svg = (x) => `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40" viewBox="0 0 80 40"><rect width="80" height="40" fill="#fff"/><rect x="${x}" y="10" width="10" height="10" fill="#000"/></svg>`;

  test('a moved square is one red and one green region; an unchanged render is no change', () => {
    const b = renderer.renderRgba(svg(10), 1);
    const a = renderer.renderRgba(svg(50), 1);
    const p = placePair(b, a);
    const d = pixelDiff(p.before, p.after, p.width, p.height);
    expect(d.onlyBefore).toBeGreaterThanOrEqual(90);
    expect(d.onlyAfter).toBeGreaterThanOrEqual(90);
    const { boxes } = clusterChanges(d.mask, p.width, p.height, { cell: 4, gap: 1 });
    expect(boxes).toHaveLength(2);
    expect(boxes.map((x) => x.x).sort((u, v) => u - v)).toEqual([8, 48]);
    const same = pixelDiff(b.rgba, renderer.renderRgba(svg(10), 1).rgba, b.width, b.height);
    expect(same.changed).toBe(0);
  });
});
