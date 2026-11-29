/*
 * textJsLayout and semanticShorten port diagram-js 15.3.0 `lib/util/Text.js` (`layoutNext`,
 * `semanticShorten`). Copyright (c) 2014-present Camunda Services GmbH, MIT license — see
 * THIRD_PARTY_NOTICES.md.
 */

/**
 * Text layout without a DOM — the one place both notations measure and break text.
 *
 * bpmn.io (bpmn-js, dmn-js) lays text out with diagram-js's `Text.js`, measuring each candidate line
 * in the DOM. We cannot measure, so `lineWidth` sums Arial advance widths instead, and `layoutText`
 * breaks lines by Text.js's own rule. With the style key `wordBreaks` (set by BPMN's
 * `edgeLabelLayout`, never by `dmn/`), a text Text.js would cut inside a word or break at a soft
 * hyphen is laid out again by a greedy breaker that keeps words whole where they fit; the second
 * result is taken only when it cuts fewer words (see layoutText). Moved here from
 * `bpmn/coordinates.js` (which keeps its `edgeLabelLayout` as a thin wrapper) so `dmn/` can lay out
 * text the same way without depending on `bpmn/`. Format-independent: no CFG, no notation. A soft
 * hyphen (U+00AD) measures zero width, for DMN text as well.
 */

/**
 * Advance widths of Arial (Helvetica-, Liberation Sans- and Arimo-compatible), 1/1000 em, for
 * printable ASCII 32–126 in code-point order. Identical to what Chrome measures. No kerning, so
 * the estimate is never narrower than what a browser draws.
 */
const ARIAL_ASCII_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const ARIAL_EXTRA_WIDTHS = { '→': 1000, '…': 1000, '–': 556, '—': 1000, 'ß': 611 };

function arialCharWidth(ch) {
  const c = ch.codePointAt(0);
  if (c >= 32 && c <= 126) return ARIAL_ASCII_WIDTHS[c - 32];
  if (ARIAL_EXTRA_WIDTHS[ch] !== undefined) return ARIAL_EXTRA_WIDTHS[ch];
  // Accented Latin letters: the base letter's advance (ä = a, Ö = O, …).
  const b = ch.normalize('NFD').codePointAt(0);
  if (b >= 32 && b <= 126) return ARIAL_ASCII_WIDTHS[b - 32];
  return 1000;
}

const SHY = '\u00AD';

/**
 * Rendered width of one line, px. Leading/trailing blanks collapse in SVG and do not count; a soft
 * hyphen (U+00AD) is invisible inside a line and has no width.
 */
export function lineWidth(text, fontSize) {
  let w = 0;
  for (const ch of String(text).trim()) if (ch !== SHY) w += arialCharWidth(ch);
  return (w * fontSize) / 1000;
}

/** bpmn-js Text.js `semanticShorten`: cut a line at a blank, hyphen or soft hyphen. */
function semanticShorten(line, maxLength) {
  const parts = line.split(/(\s|-|\u00AD)/g);
  const kept = [];
  let length = 0;
  if (parts.length > 1) {
    let part;
    while ((part = parts.shift())) {
      if (part.length + length < maxLength) {
        kept.push(part);
        length += part.length;
      } else {
        if (part === '-' || part === SHY) kept.pop();
        break;
      }
    }
  }
  if (kept[kept.length - 1] === SHY) kept[kept.length - 1] = '-';
  return kept.join('');
}

/**
 * Text.js `layoutNext` over the whole text, plus `softHyphenBreak`: whether a line ends at a soft
 * hyphen that `semanticShorten` drew as "-". Its `cuts` carry no U+00AD by construction: a word
 * ends at the first blank, hyphen or soft hyphen.
 */
function textJsLayout(text, { fontSize, lineHeight, wrapWidth }) {
  const pending = String(text ?? '').split(/\u00AD?\r?\n/);
  const lines = [];
  const cuts = [];
  let w = 0;
  let softHyphenBreak = false;
  // The entry of `cuts` whose word goes on in the line `pending` holds next (a cut inside a word).
  let open = null;
  while (pending.length) {
    const original = pending.shift();
    const lead = original.trimStart().split(/[\s\-\u00AD]/)[0];
    const cont = open;
    open = null;
    let cutHere = null;
    let fit = original;
    for (;;) {
      const fw = fit ? lineWidth(fit, fontSize) : 0;
      // A line of blanks and soft hyphens only (fw === 0) is accepted: in a box under 0.5 px wide
      // it could never fit, and the loop would not end.
      if (fit === ' ' || fit === '' || fw === 0 || fw < Math.round(wrapWidth) || fit.length < 2) {
        if (fit.length < original.length) pending.unshift(original.slice(fit.length).trim());
        // `fit` is a prefix of `original`, except that semanticShorten draws a final U+00AD as "-".
        if (fit.endsWith('-') && original[fit.length - 1] === SHY) softHyphenBreak = true;
        lines.push(fit.trim());
        w = Math.max(w, fw);
        if (cutHere && fit.length < original.length) open = cutHere;
        break;
      }
      const length = Math.max(fit.length * (wrapWidth / fw), 1);
      const shortened = semanticShorten(fit, length);
      if (shortened) { fit = shortened; continue; }
      const cutAt = Math.max(Math.round(length - 1), 1);
      const lead0 = fit.length - fit.trimStart().length;
      if (!cutHere && cutAt > lead0 && cutAt < lead0 + fit.trimStart().split(/[\s\-\u00AD]/)[0].length) {
        cutHere = cont ?? { word: lead };
        if (!cont) cuts.push(cutHere);
      }
      fit = fit.slice(0, cutAt);
    }
  }
  const h = Math.ceil(lines.length * fontSize * lineHeight);
  return { lines, w, h, cuts: [...new Set(cuts.map(c => c.word))], softHyphenBreak };
}

/**
 * The text of a line made of `segs` (see greedyLayout): every soft hyphen removed, except one that
 * ends the line, which is drawn as "-"; outer blanks trimmed.
 */
function drawnLine(segs) {
  const text = segs.join('');
  const end = text.endsWith(SHY) ? '-' : '';
  return (text.replaceAll(SHY, '') + end).trim();
}

/**
 * The second breaker: greedy, pixel-exact with Text.js's fit test (`lineWidth < round(wrapWidth)`
 * or fewer than 2 characters). A line may break after a run of blanks (dropped), after "-", after
 * "/" and at a soft hyphen (drawn "-" when taken, removed otherwise). Words come first: a word
 * that does not fit the rest of the line starts the next one; only a word too wide for a line of
 * its own is broken inside, at its latest break point that fits; failing that, its first fragment
 * is cut after its longest proper prefix that fits, as Text.js's last resort (the hard cut, named
 * in `cuts` without U+00AD and without the break character that ends it).
 */
function greedyLayout(text, { fontSize, lineHeight, wrapWidth }) {
  const limit = Math.round(wrapWidth);
  const fits = (s) => s.length < 2 || lineWidth(s, fontSize) < limit;
  const lines = [];
  const cuts = [];
  for (const para of String(text ?? '').split(/\u00AD?\r?\n/)) {
    // Segments: each ends at a break opportunity (or the paragraph's end); words: runs of segments
    // that end at a blank.
    const segs = para.match(/[^\s\-/\u00AD]*(?:\s+|[-/\u00AD]|$)/g).filter(Boolean);
    const paraWords = [];
    let word = [];
    for (const seg of segs) {
      word.push(seg);
      if (/\s$/.test(seg)) { paraWords.push(word); word = []; }
    }
    if (word.length) paraWords.push(word);

    const first = lines.length;
    let line = [];
    for (const wd of paraWords) {
      if (line.length && fits(drawnLine([...line, ...wd]))) { line.push(...wd); continue; }
      if (line.length) lines.push(drawnLine(line));
      let rest = wd;
      // The fragment `rest[0]` is the rest of, once it has been cut (named once, whole).
      let cutWord = null;
      while (!fits(drawnLine(rest))) {
        let k = rest.length - 1;
        while (k > 0 && !fits(drawnLine(rest.slice(0, k)))) k--;
        if (k > 0) {
          lines.push(drawnLine(rest.slice(0, k)));
          rest = rest.slice(k);
          cutWord = null;
          continue;
        }
        // No break point fits: cut the first fragment inside, after its longest proper prefix that
        // fits (as Text.js's last resort).
        const seg = rest[0];
        const core = seg.replace(/(?:\s+|[-/\u00AD])$/, '');
        let n = Math.max(core.length - 1, 1);
        while (n > 1 && !fits(core.slice(0, n))) n--;
        if (cutWord === null) {
          cutWord = core;
          if (!cuts.includes(core)) cuts.push(core);
        }
        lines.push(core.slice(0, n).trim());
        rest = [seg.slice(n), ...rest.slice(1)];
      }
      line = rest;
    }
    if (line.length || lines.length === first) lines.push(drawnLine(line));
  }
  const w = Math.max(0, ...lines.map((l) => lineWidth(l, fontSize)));
  return { lines, w, h: Math.ceil(lines.length * fontSize * lineHeight), cuts };
}

/**
 * Text.js `layoutNext` over the whole text: its lines (Text.js's rule, or with `wordBreaks` the word-first
 * breaker below), Arial widths instead of a DOM measurement, and the box they need, `w` × `h` px.
 *
 * `cuts` lists every word the breaking had to cut inside — a run of characters with no blank,
 * hyphen or soft hyphen in it that is wider than the line (the hard cut, last line of Text.js
 * `layoutNext`'s fallback) — each once, in text order, as typed but without U+00AD (a word cut over
 * several lines is one entry). Nothing else about the layout depends on it.
 *
 * `wordBreaks` (BPMN sets it, DMN does not): where Text.js cuts a word or breaks a line at a soft
 * hyphen, a second, greedy breaker lays the text out again (see greedyLayout); its result replaces
 * Text.js's only if it cuts fewer words, or neither cuts any. So a word that fits its line is no
 * longer cut by Text.js's character-count estimate, and an unavoidable cut stays exactly where
 * Text.js puts it. Without `wordBreaks` the result is Text.js's.
 *
 * @param {string} text
 * @param {{ fontSize: number, lineHeight: number, wrapWidth: number, wordBreaks?: boolean }} style
 * @returns {{ lines: string[], w: number, h: number, cuts: string[] }}
 */
export function layoutText(text, { fontSize, lineHeight, wrapWidth, wordBreaks = false }) {
  const style = { fontSize, lineHeight, wrapWidth };
  const { softHyphenBreak, ...port } = textJsLayout(text, style);
  if (!wordBreaks || (!port.cuts.length && !softHyphenBreak)) return port;
  const greedy = greedyLayout(text, style);
  if (greedy.cuts.length < port.cuts.length || (!port.cuts.length && !greedy.cuts.length)) return greedy;
  return port;
}
