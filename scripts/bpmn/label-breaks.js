/**
 * Break points for words that cannot fit their box.
 *
 * `applyLabelBreaks` runs on the pipeline's internal copy of the model, before layout. In every
 * text with a fixed box (the table below) it adds U+00AD at the hyphenation points of each word
 * that does not fit its line, so the layout (shared/text-layout.js `wordBreaks`) can break it
 * there instead of cutting it. Words that fit, and every text of a model whose language is not
 * exactly 'de' or 'en', are not touched. A text whose break points would not cut fewer words
 * than the text as written keeps its text, so it is drawn as without a language. The caller
 * reduces a language tag ('de-AT' -> 'de'); this module accepts only the two primary tags themselves.
 *
 * It returns the original text of every element it changed, so `withOriginalText` can give the
 * XML writer and the hints the names the author wrote: the soft hyphens exist only for the
 * layout and the SVG.
 *
 * Element kinds and boxes, as the renderers (svg.js) draw them:
 *   activity that is not an expanded subprocess  SYM.embeddedText font, CFG.shape[type].w - 2 * padding
 *   event, gateway, data object, data store      edge-label text style (edgeLabelTextStyle)
 *   group                                        SYM.externalText font, edge-label wrap width
 *   sequence flow `label`, message flow `name`   edge-label text style
 *   text annotation                              textAnnotationTextStyle(): maxWidth - 2 * padding
 *   expanded subprocess title, lane, pool        not touched (box known only after layout)
 */
import { isActivity, isEvent, isGateway } from './types.js';
import { SHAPE, SYM } from './constants.js';
import { edgeLabelTextStyle, textAnnotationTextStyle, flattenProcessNodes, flattenProcessEdges } from './coordinates.js';
import { assignEdgeIds } from './topology.js';
import { hyphenationPoints } from '../shared/hyphenate.js';
import { lineWidth, layoutText } from '../shared/text-layout.js';

const SHY = '\u00AD';
// A word is split into fragments after each of these; the delimiter stays with its fragment.
const FRAGMENT = /[^-/\u00AD]+[-/\u00AD]?|[-/\u00AD]/g;
const isSupported = (language) => language === 'de' || language === 'en';

/** Does `text` fit a line of `wrapWidth` px? The test of text-layout.js (`width < round(wrapWidth)`). */
const fits = (text, fontSize, wrapWidth) => lineWidth(text, fontSize) < Math.round(wrapWidth);

/** One word: U+00AD at the hyphenation points of each fragment that does not fit as drawn at a line end. */
function breakableWord(word, { fontSize, wrapWidth }, language) {
  if (fits(word, fontSize, wrapWidth)) return word;
  return word.replace(FRAGMENT, (fragment) => {
    const delimiter = /[-/\u00AD]$/.test(fragment) ? fragment.slice(-1) : '';
    const core = delimiter ? fragment.slice(0, -1) : fragment;
    // The fragment as drawn at a line end: the last one as it is, one ending in '/' with the '/',
    // one ending in '-' or U+00AD with a '-'.
    const drawn = !delimiter ? core : delimiter === '/' ? fragment : `${core}-`;
    if (fits(drawn, fontSize, wrapWidth)) return fragment;
    const points = hyphenationPoints(core, language);
    let out = '';
    for (let i = 0; i < core.length; i++) out += (points.includes(i) ? SHY : '') + core[i];
    return out + delimiter;
  });
}

/**
 * `text` with U+00AD added: each word (a run without blank) that does not fit its line is split
 * at '-', '/' and an author's U+00AD; each fragment that does not fit as drawn at a line end
 * gets U+00AD at its hyphenation points. The same string (`===`) when nothing is added, and for
 * a language other than 'de' or 'en'.
 * @param {string} text
 * @param {{ fontSize: number, wrapWidth: number }} box the font size and the line width in px
 * @param {string} [language] exactly 'de' or 'en'
 */
export function breakableText(text, { fontSize, wrapWidth }, language) {
  if (!isSupported(language) || typeof text !== 'string' || !text) return text;
  const out = text.replace(/\S+/g, (word) => breakableWord(word, { fontSize, wrapWidth }, language));
  return out === text ? text : out;
}

/**
 * Do the added break points help, laid out the way the renderers lay a text out (`wordBreaks`)?
 * Only when they cut fewer words than the text as written and no added U+00AD stays inside a
 * drawn line. When a cut remains, the layout keeps the Text.js result of the hyphenated text,
 * which draws the added U+00AD and moves the cut: such a text is left as written, so it is drawn
 * exactly as without a language (and H16 names its cut).
 */
function reducesCuts(text, original, { fontSize, lineHeight, wrapWidth }) {
  const style = { fontSize, lineHeight, wrapWidth, wordBreaks: true };
  const before = layoutText(original, style);
  const after = layoutText(text, style);
  const drawnShy = ({ lines }) => lines.join('').split(SHY).length - 1;
  return after.cuts.length < before.cuts.length && drawnShy(after) <= drawnShy(before);
}

/** The box of a node's text, or null when the node's text is not touched. */
function nodeBox(node) {
  if (isActivity(node.type)) {
    if (node.isExpanded && node.nodes && node.nodes.length > 0) return null;
    const { fontSize, lineHeight, padding } = SYM.embeddedText;
    return { fontSize, lineHeight, wrapWidth: (SHAPE[node.type] || SHAPE.task).w - 2 * padding };
  }
  const edge = edgeLabelTextStyle();
  if (isEvent(node.type) || isGateway(node.type) || node.type === 'dataObjectReference' || node.type === 'dataStoreReference') {
    return { fontSize: edge.fontSize, lineHeight: edge.lineHeight, wrapWidth: edge.wrapWidth };
  }
  if (node.type === 'group') return { fontSize: SYM.externalText.fontSize, lineHeight: SYM.externalText.lineHeight, wrapWidth: edge.wrapWidth };
  if (node.type === 'textAnnotation') {
    const { fontSize, lineHeight, padding, maxWidth } = textAnnotationTextStyle();
    return { fontSize, lineHeight, wrapWidth: maxWidth - 2 * padding };
  }
  return null;
}

/**
 * Every text the renderers draw into a fixed box: `{ kind, key, owner, field, box }`, `owner[field]`
 * being the text. `kind` is 'nodes' (key: id), 'edges' (key: id) or 'messageFlows' (key: index).
 */
function* labelTexts(lc) {
  for (const proc of lc.pools ?? [lc]) {
    for (const node of flattenProcessNodes(proc.nodes)) {
      const box = nodeBox(node);
      if (box && typeof node.name === 'string') yield { kind: 'nodes', key: node.id, owner: node, field: 'name', box };
    }
    for (const edge of flattenProcessEdges(proc)) {
      if (typeof edge.label === 'string' && edge.id) yield { kind: 'edges', key: edge.id, owner: edge, field: 'label', box: edgeLabelTextStyle() };
    }
  }
  for (const [index, mf] of (lc.messageFlows ?? []).entries()) {
    if (typeof mf.name === 'string') yield { kind: 'messageFlows', key: index, owner: mf, field: 'name', box: edgeLabelTextStyle() };
  }
}

/**
 * Add the break points to `lc` in place (see the header) and return the original text of every
 * element changed: `{ nodes: Map<id, string>, edges: Map<id, string>, messageFlows: Map<index,
 * string> }`. Nothing changes, and the maps are empty, unless `language` is exactly 'de' or 'en'.
 * An edge without an id is given one first (`assignEdgeIds`, as every consumer of the model does).
 */
export function applyLabelBreaks(lc, language) {
  const originals = { nodes: new Map(), edges: new Map(), messageFlows: new Map() };
  if (!isSupported(language)) return originals;
  assignEdgeIds(lc);
  // An id that occurs twice would get one restored text for two elements: such elements are left alone.
  const seen = new Map();
  for (const { kind, key } of labelTexts(lc)) seen.set(`${kind}:${key}`, (seen.get(`${kind}:${key}`) ?? 0) + 1);
  for (const { kind, key, owner, field, box } of labelTexts(lc)) {
    if (seen.get(`${kind}:${key}`) > 1) continue;
    const text = breakableText(owner[field], box, language);
    if (text === owner[field] || !reducesCuts(text, owner[field], box)) continue;
    originals[kind].set(key, owner[field]);
    owner[field] = text;
  }
  return originals;
}

/** A `structuredClone` of `lc` with the original texts of `originals` restored; `lc` is not touched. */
export function withOriginalText(lc, originals) {
  const clone = structuredClone(lc);
  for (const { kind, key, owner, field } of labelTexts(clone)) {
    if (originals[kind].has(key)) owner[field] = originals[kind].get(key);
  }
  return clone;
}
