#!/usr/bin/env node
/**
 * visual-diff.mjs
 *
 * Where and how did the diagrams change? A reviewer tool for a change that moves layout (a hash in
 * tests/bench/default-output-hashes.json or tests/bench/v2-output-hashes.json changes): instead of
 * looking at whole diagrams, look at the elements that moved and at crops of the regions that did.
 *
 * Two phases, so each code version runs its own pipeline:
 *
 *   node bench/visual-diff.mjs emit --root <checkout> --out <dir>
 *     Imports <checkout>/scripts/bench/output-hashes.mjs (its FIXTURES, MODES and OFF) and
 *     <checkout>/scripts/bpmn/pipeline.js dynamically and writes, for every fixture × mode the hash
 *     bench covers, `<base>.bpmn` and `<base>.svg` into <dir>, plus `manifest.json` with the layout
 *     metrics of <checkout>/scripts/bench/layout-metrics.mjs (`summarize` + `summarizeDirection` of
 *     `measureLayout`) per entry. One mode more than the hash bench: `shipped`, the plain
 *     `runPipeline(lc)` with every switch at its configured default — the hash modes switch the
 *     opt-in layout passes off, so a change of a default would otherwise never show. When the
 *     checkout has bench/v2-output-hashes.mjs, its V2_PAIRS are emitted too (via its `generateV2`).
 *     Depends on nothing else in <checkout>, so it works on a checkout that predates this tool.
 *
 *   node bench/visual-diff.mjs compare <beforeDir> <afterDir> --out <dir>
 *     Skips byte-identical pairs, lists added and removed outputs, and for every changed one writes
 *     the BPMN-DI diff (visual-diff-di.mjs: moved / added / removed shapes, edges with bends before
 *     and after and their largest displacement, labels; displacements relative to a global
 *     translation when most shapes share one), the metric deltas, and — when the optional renderer
 *     (@resvg/resvg-wasm, scripts/shared/png.js) is installed — an overlay PNG (grey unchanged, red
 *     only before, green only after) and enlarged before | after crops of the changed regions
 *     (visual-diff-pixels.mjs). The renders are aligned on their shared content: bpmn/svg.js draws
 *     from the content bounds, so the candidates are no shift, the SVG origin difference, the global
 *     translation plus it, and the translation alone; the one with the fewest changed pixels wins.
 *     Region positions are reported in DI coordinates of the before diagram. Reports: index.html (gallery, largest change first), summary.json,
 *     summary.md (the compact text an LLM reviewer reads first).
 *
 *   node bench/visual-diff.mjs refs <baseRef> <headRef> --out <dir> [--work <dir>]
 *     Both phases for two git refs of this repository: detached worktrees under --work (default: the
 *     OS temp directory), node_modules linked from this checkout when the ref's lockfile is identical
 *     and installed with `npm ci` otherwise, emit into <out>/before and <out>/after, compare into
 *     <out>; the worktrees are removed afterwards.
 *
 * Bench only: not part of the package (`files` in scripts/package.json has no bench/) and not run by
 * `npm test`; its pure parts are fenced by visual-diff-di.test.js and visual-diff-pixels.test.js.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, lstatSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { isMainModule } from '../shared/entry-point.js';
import { loadPngRenderer, encodePng, cropRgba, svgSize, previewScale, PNG_PREVIEW } from '../shared/png.js';
import { parseDi, diffDi, describeDiChanges, diIsEmpty, svgOrigin, alignmentOffsets } from './visual-diff-di.mjs';
import { bestAlignment, clusterChanges, padBox, upscale, sideBySide, strokeRect, zoomFor, PIXEL_DIFF_DEFAULTS } from './visual-diff-pixels.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TOOL_ROOT = resolve(__dirname, '..', '..');

/** The extra mode next to the hash bench's: every switch at its configured default. */
export const SHIPPED_MODE = 'shipped';
const MANIFEST = 'manifest.json';
/** Crop margin around a changed region, in diagram units (multiplied by the render scale). */
const CROP_MARGIN_UNITS = 16;
/** A changed region larger than this share of the image gets no crop of its own. */
const WHOLE_DIAGRAM_SHARE = 0.5;

// ───────────────────────────────────────────────────────────────── emit

const importFrom = (file) => import(pathToFileURL(file).href);
async function tryImport(file) {
  if (!existsSync(file)) return null;
  try { return await importFrom(file); } catch (err) { console.error(`visual-diff: cannot load ${file}: ${err.message}`); return null; }
}

/** File-name base of one output: `simple-approval__refine-wrap`, `v2-bestellung__rollen`. */
export function outputBase(fixture, mode) {
  const f = fixture.replace(/\.json$/, '').replace(/[^\w.-]+/g, '-');
  return `${f}__${mode.replace(/[^\w.-]+/g, '-')}`;
}

function gitHead(root) {
  const r = spawnSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

async function measure(metricsMod, lc, opts) {
  if (!metricsMod?.measureLayout || !metricsMod?.summarize) return null;
  try {
    const m = await metricsMod.measureLayout(lc, opts);
    if (!m) return null;
    return { ...metricsMod.summarize(m), ...(metricsMod.summarizeDirection?.(m) ?? {}) };
  } catch (err) {
    return { error: String(err.message || err) };
  }
}

/** Phase 1: run <root>'s pipeline over the hash bench's fixtures × modes (+ shipped, + v2 pairs). */
export async function emit({ root = TOOL_ROOT, out, v2 = true, log = console.error } = {}) {
  root = resolve(root);
  const s = join(root, 'scripts');
  const hashes = await importFrom(join(s, 'bench', 'output-hashes.mjs'));
  const { runPipeline } = await importFrom(join(s, 'bpmn', 'pipeline.js'));
  if (!hashes.FIXTURES || !hashes.MODES || typeof runPipeline !== 'function')
    throw new Error(`${root}: bench/output-hashes.mjs must export FIXTURES and MODES, bpmn/pipeline.js runPipeline`);
  const OFF = hashes.OFF ?? {};
  const metricsMod = await tryImport(join(s, 'bench', 'layout-metrics.mjs'));
  const fixturesDir = join(root, 'tests', 'fixtures');
  mkdirSync(out, { recursive: true });
  const modes = Object.fromEntries([
    ...Object.entries(hashes.MODES).map(([m, o]) => [m, { ...o, ...OFF }]),
    [SHIPPED_MODE, {}],
  ]);
  const entries = [];
  const write = (fixture, mode, r, metrics) => {
    const base = outputBase(fixture, mode);
    writeFileSync(join(out, `${base}.bpmn`), r.bpmnXml);
    writeFileSync(join(out, `${base}.svg`), r.svg);
    entries.push({ key: `${fixture} × ${mode}`, fixture, mode, base, metrics });
  };
  for (const fixture of hashes.FIXTURES) {
    const raw = readFileSync(join(fixturesDir, fixture), 'utf8');
    for (const [mode, opts] of Object.entries(modes)) {
      let r;
      try { r = await runPipeline(JSON.parse(raw), { ...opts }); } catch (err) {
        entries.push({ key: `${fixture} × ${mode}`, fixture, mode, error: String(err.message || err) });
        continue;
      }
      if (!r.coordMap) { entries.push({ key: `${fixture} × ${mode}`, fixture, mode, blocked: true }); continue; }
      write(fixture, mode, r, await measure(metricsMod, JSON.parse(raw), { ...opts }));
    }
  }
  const v2Mod = v2 ? await tryImport(join(s, 'bench', 'v2-output-hashes.mjs')) : null;
  if (v2Mod?.V2_PAIRS && v2Mod.generateV2) {
    const catalogMod = await tryImport(join(s, 'shared', 'catalog.js'));
    const viewMod = await tryImport(join(s, 'shared', 'view.js'));
    for (const [name, viewName] of v2Mod.V2_PAIRS) {
      const fixture = `v2/${name}`;
      let r;
      try { r = await v2Mod.generateV2(name, viewName); } catch (err) {
        entries.push({ key: `${fixture} × ${viewName}`, fixture, mode: viewName, error: String(err.message || err) });
        continue;
      }
      let metrics = null;
      if (catalogMod?.loadCatalog && viewMod?.loadNamedView && v2Mod.FIXTURES_V2_DIR) {
        try {
          const model = JSON.parse(readFileSync(join(v2Mod.FIXTURES_V2_DIR, name), 'utf8'));
          const catalog = catalogMod.loadCatalog(join(v2Mod.FIXTURES_V2_DIR, model.catalog));
          metrics = await measure(metricsMod, model, { catalog, view: viewMod.loadNamedView(viewName) });
        } catch (err) { metrics = { error: String(err.message || err) }; }
      }
      write(fixture, viewName, r, metrics);
    }
  }
  const manifest = { root, commit: gitHead(root), createdAt: new Date().toISOString(), modes, entries };
  writeFileSync(join(out, MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  log(`visual-diff emit: ${entries.filter((e) => e.base).length} outputs (${entries.filter((e) => e.blocked).length} blocked, ${entries.filter((e) => e.error).length} failed) -> ${out}`);
  return manifest;
}

// ──────────────────────────────────────────────────────────────── compare

function readManifest(dir) {
  const p = join(dir, MANIFEST);
  if (!existsSync(p)) throw new Error(`${dir} has no ${MANIFEST}: run \`visual-diff.mjs emit\` into it first`);
  return JSON.parse(readFileSync(p, 'utf8'));
}

/** Per metric before, after and delta; `changed` holds only the metrics whose value differs. */
export function metricDeltas(before, after) {
  if (!before && !after) return null;
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])];
  const all = {};
  const changed = {};
  for (const k of keys) {
    const b = before?.[k] ?? null, a = after?.[k] ?? null;
    const row = { before: b, after: a, delta: typeof a === 'number' && typeof b === 'number' ? Math.round((a - b) * 10) / 10 : null };
    all[k] = row;
    if (JSON.stringify(a) !== JSON.stringify(b)) changed[k] = row;
  }
  return { all, changed };
}

function firstDifferentLine(a, b) {
  const la = a.split('\n'), lb = b.split('\n');
  for (let i = 0; i < Math.max(la.length, lb.length); i++) {
    if (la[i] !== lb[i]) return { line: i + 1, before: (la[i] ?? '').trim().slice(0, 200), after: (lb[i] ?? '').trim().slice(0, 200) };
  }
  return null;
}

function writePng(path, rgba, width, height) { writeFileSync(path, encodePng(rgba, width, height)); }

/**
 * Render, align, diff, cluster and write the images of one changed pair. `dib`/`dia` are the
 * parsed DI of both sides, `di` their diff: together they give the alignment candidates (the SVG
 * origin moves with the content bounds, see svgOrigin) and the DI coordinates of each region.
 */
function pixelPart(renderer, svgB, svgA, { di, dib, dia }, imgDir, base) {
  const sb = svgSize(svgB), sa = svgSize(svgA);
  const scale = Math.min(
    sb ? previewScale(sb.width, sb.height) : PNG_PREVIEW.scale,
    sa ? previewScale(sa.width, sa.height) : PNG_PREVIEW.scale);
  const rb = renderer.renderRgba(svgB, scale);
  const ra = renderer.renderRgba(svgA, scale);
  const ob = svgOrigin(svgB, dib), oa = svgOrigin(svgA, dia);
  const { placed, diff, offset: off, tried } = bestAlignment(rb, ra, alignmentOffsets(di.translation, ob, oa, scale));
  const { width, height } = placed;
  const { boxes, total } = clusterChanges(diff.mask, width, height, { cell: Math.max(4, Math.round(PIXEL_DIFF_DEFAULTS.cell * scale / 2)) });
  const margin = Math.round(CROP_MARGIN_UNITS * scale);
  const regions = boxes.map((b, i) => {
    const r = padBox(b, margin, width, height);
    // DI coordinates of the BEFORE diagram (pixel -> SVG unit -> minus the SVG origin), so a region
    // can be matched against the bounds and waypoints in the DI change list.
    const diBox = {
      x: Math.round((r.x - placed.beforeAt.x) / scale - ob.x), y: Math.round((r.y - placed.beforeAt.y) / scale - ob.y),
      w: Math.round(r.w / scale), h: Math.round(r.h / scale),
    };
    // A region over most of the image is a reflowed layout: a crop would only repeat the full images.
    if (r.w * r.h > WHOLE_DIAGRAM_SHARE * width * height) return { file: null, wholeDiagram: true, pixels: b.pixels, zoom: 1, px: r, di: diBox };
    const k = zoomFor(r.w, r.h);
    const cb = upscale(cropRgba(placed.before, width, r), r.w, r.h, k);
    const ca = upscale(cropRgba(placed.after, width, r), r.w, r.h, k);
    const co = upscale(cropRgba(diff.overlay, width, r), r.w, r.h, k);
    const panel = sideBySide([cb, ca, co], r.w * k, r.h * k);
    const file = `${base}.region-${i + 1}.png`;
    writePng(join(imgDir, file), panel.rgba, panel.width, panel.height);
    return { file, pixels: b.pixels, zoom: k, px: r, di: diBox };
  });
  // Outlines only after the crops, so a crop's overlay panel shows the pixels, not the frame.
  for (const b of boxes) strokeRect(diff.overlay, width, height, b);
  writePng(join(imgDir, `${base}.overlay.png`), diff.overlay, width, height);
  writePng(join(imgDir, `${base}.before.png`), placed.before, width, height);
  writePng(join(imgDir, `${base}.after.png`), placed.after, width, height);
  return {
    scale, width, height, alignOffsetPx: off, alignTried: tried, svgOrigin: { before: ob, after: oa }, changed: diff.changed, onlyBefore: diff.onlyBefore, onlyAfter: diff.onlyAfter,
    regionsTotal: total, regions,
    overlay: `${base}.overlay.png`, before: `${base}.before.png`, after: `${base}.after.png`,
  };
}

/** Phase 2: compare two emitted directories and write the reports into `out`. */
export async function compare(beforeDir, afterDir, { out, renderer: rendererOpt, log = console.error, labels } = {}) {
  const mb = readManifest(beforeDir), ma = readManifest(afterDir);
  mkdirSync(join(out, 'img'), { recursive: true });
  let renderer = rendererOpt;
  let pixelNote = null;
  if (renderer === undefined) {
    try { renderer = await loadPngRenderer(); } catch (err) { renderer = null; pixelNote = `pixel diff skipped: ${err.message}`; log(`visual-diff: ${pixelNote}`); }
  }
  const byKey = (m) => new Map(m.entries.map((e) => [e.key, e]));
  const B = byKey(mb), A = byKey(ma);
  // One-sided entries, with their status: an output that exists on one side only, but also one
  // that is blocked or failed there — otherwise a new fixture that fails would be reported nowhere.
  const status = (e) => (e.base ? 'ok' : e.blocked ? 'blocked' : `failed: ${e.error}`);
  const added = [...A.keys()].filter((k) => !B.has(k)).map((key) => ({ key, status: status(A.get(key)) }));
  const removed = [...B.keys()].filter((k) => !A.has(k)).map((key) => ({ key, status: status(B.get(key)) }));
  const notComparable = [];
  const changed = [];
  let identical = 0;
  let blockedBoth = 0;
  for (const [key, eb] of B) {
    const ea = A.get(key);
    if (!ea) continue;
    if (!eb.base || !ea.base) {
      if (eb.blocked && ea.blocked) { blockedBoth++; continue; }
      notComparable.push({ key, before: eb.blocked ? 'blocked' : eb.error ?? 'ok', after: ea.blocked ? 'blocked' : ea.error ?? 'ok' });
      continue;
    }
    const xb = readFileSync(join(beforeDir, `${eb.base}.bpmn`), 'utf8'), xa = readFileSync(join(afterDir, `${ea.base}.bpmn`), 'utf8');
    const sb = readFileSync(join(beforeDir, `${eb.base}.svg`), 'utf8'), sa = readFileSync(join(afterDir, `${ea.base}.svg`), 'utf8');
    if (xb === xa && sb === sa) { identical++; continue; }
    const dib = parseDi(xb), dia = parseDi(xa);
    const di = diffDi(dib, dia);
    const entry = {
      key, fixture: ea.fixture, mode: ea.mode, base: ea.base,
      bpmnChanged: xb !== xa, svgChanged: sb !== sa,
      size: { before: svgSize(sb), after: svgSize(sa) },
      di, diLines: describeDiChanges(di),
      metrics: metricDeltas(eb.metrics, ea.metrics),
    };
    if (diIsEmpty(di)) entry.textOnly = { bpmn: xb === xa ? null : firstDifferentLine(xb, xa), svg: sb === sa ? null : firstDifferentLine(sb, sa) };
    if (renderer) {
      try { entry.pixels = pixelPart(renderer, sb, sa, { di, dib, dia }, join(out, 'img'), ea.base); } catch (err) { entry.pixelError = String(err.message || err); }
    }
    changed.push(entry);
    log(`visual-diff: ${key} changed`);
  }
  const diWeight = (e) => e.di.shapes.length + e.di.edges.length + e.di.labels.length + (e.di.translation ? 1 : 0);
  changed.sort((x, y) => (y.pixels?.changed ?? 0) - (x.pixels?.changed ?? 0) || diWeight(y) - diWeight(x) || x.key.localeCompare(y.key));
  const summary = {
    before: { dir: resolve(beforeDir), root: mb.root, commit: mb.commit, label: labels?.before },
    after: { dir: resolve(afterDir), root: ma.root, commit: ma.commit, label: labels?.after },
    compared: [...B.keys()].filter((k) => A.has(k)).length - blockedBoth,
    blockedBoth, identical, changedCount: changed.length, added, removed, notComparable, pixelNote,
    changed,
  };
  writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  writeFileSync(join(out, 'summary.md'), renderMarkdown(summary));
  writeFileSync(join(out, 'index.html'), renderHtml(summary));
  log(`visual-diff compare: ${changed.length} changed, ${identical} identical, ${added.length} added, ${removed.length} removed -> ${join(out, 'index.html')}`);
  return summary;
}

// ──────────────────────────────────────────────────────────────── reports

const side = (s) => `${s.label ? `${s.label} ` : ''}${s.commit ? `@ ${s.commit} ` : ''}(${s.root})`;
const fmtDelta = (v) => (v === null ? '' : v > 0 ? ` (+${v})` : ` (${v})`);
const fmtVal = (v) => (v === null || v === undefined ? '–' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function metricLine(m) {
  if (!m) return 'metrics: not measured';
  const rows = Object.entries(m.changed);
  if (!rows.length) return 'metrics: unchanged';
  return `metrics: ${rows.map(([k, r]) => `${k} ${fmtVal(r.before)}→${fmtVal(r.after)}${fmtDelta(r.delta)}`).join(', ')}`;
}

function sizeLine(e) {
  const { before: b, after: a } = e.size;
  if (!b || !a || (b.width === a.width && b.height === a.height)) return null;
  return `diagram size ${b.width}×${b.height} → ${a.width}×${a.height}`;
}

/** summary.md: the compact text an LLM reviewer reads first. */
export function renderMarkdown(s) {
  const L = [];
  L.push('# Visual diff', '');
  L.push(`- before: ${side(s.before)}`, `- after: ${side(s.after)}`);
  L.push(`- ${s.compared} outputs compared: ${s.identical} identical, ${s.changedCount} changed; ${s.added.length} added, ${s.removed.length} removed; ${s.blockedBoth} blocked in both`);
  if (s.pixelNote) L.push(`- ${s.pixelNote}`);
  const oneSided = (e) => `${e.key}${e.status === 'ok' ? '' : ` (${e.status})`}`;
  for (const e of s.added) L.push(`- added: ${oneSided(e)}`);
  for (const e of s.removed) L.push(`- removed: ${oneSided(e)}`);
  for (const n of s.notComparable) L.push(`- not comparable: ${n.key} (before ${n.before}, after ${n.after})`);
  L.push('');
  if (!s.changed.length) L.push('No diagram changed.');
  s.changed.forEach((e, i) => {
    const px = e.pixels ? `, ${e.pixels.changed} px changed in ${e.pixels.regionsTotal} region(s)` : '';
    L.push(`## ${i + 1}. ${e.key}${px}`, '');
    const size = sizeLine(e);
    if (size) L.push(`- ${size}`);
    L.push(`- ${metricLine(e.metrics)}`);
    const c = e.di.counts;
    L.push(`- DI: ${c.shapesMoved} shapes moved, ${c.shapesAdded} added, ${c.shapesRemoved} removed; ${c.edgesChanged} edges changed (+${c.edgesAdded}/-${c.edgesRemoved}); bends total ${c.bendsBefore}→${c.bendsAfter}; ${c.labelsChanged} labels changed`);
    for (const line of e.diLines) L.push(`  - ${line}`);
    if (e.textOnly) {
      L.push('- no geometric change in the DI; first differing line:');
      for (const [k, d] of Object.entries(e.textOnly)) if (d) L.push(`  - ${k} line ${d.line}: \`${d.before}\` → \`${d.after}\``);
    }
    if (e.pixels?.regions.length) {
      L.push(`- regions (DI coordinates of the before diagram): ${e.pixels.regions.map((r, j) => `#${j + 1} x=${r.di.x} y=${r.di.y} ${r.di.w}×${r.di.h} (${r.pixels} px) ${r.file ? `img/${r.file}` : 'most of the diagram, no crop: the layout reflowed'}`).join('; ')}`);
    }
    if (e.pixels) {
      const o = e.pixels.alignOffsetPx;
      L.push(`- pixel alignment: ${o.why} (${Math.round(o.x)}, ${Math.round(o.y)}) px; SVG origin from ${e.pixels.svgOrigin.before.source}/${e.pixels.svgOrigin.after.source}`);
    }
    if (e.pixelError) L.push(`- pixel diff failed: ${e.pixelError}`);
    L.push('');
  });
  return L.join('\n') + '\n';
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** index.html: self-contained gallery, images by relative path, largest change first. */
export function renderHtml(s) {
  const H = [];
  H.push('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Visual diff</title><style>',
    'body{font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;margin:24px;color:#1d1d1f;background:#fafafa}',
    'h1{margin:0 0 8px}h2{margin:32px 0 6px;font-size:18px}section{background:#fff;border:1px solid #ddd;border-radius:8px;padding:12px 16px;margin:16px 0}',
    'table{border-collapse:collapse;margin:6px 0}td,th{border:1px solid #ddd;padding:2px 8px;text-align:right}th:first-child,td:first-child{text-align:left}',
    '.up{color:#b00}.down{color:#070}.meta{color:#555}ul.di{font-family:ui-monospace,Menlo,monospace;font-size:12px;margin:4px 0;padding-left:18px}',
    'img{max-width:100%;border:1px solid #ccc;background:#fff;image-rendering:pixelated}.regions img{display:block;margin:8px 0}',
    '.legend span{display:inline-block;width:12px;height:12px;margin:0 4px 0 12px;vertical-align:middle}nav a{margin-right:10px;white-space:nowrap}',
    '</style></head><body>');
  H.push('<h1>Visual diff</h1>');
  H.push(`<div class="meta">before: ${esc(side(s.before))}<br>after: ${esc(side(s.after))}<br>`,
    `${s.compared} outputs compared: ${s.identical} identical, <b>${s.changedCount} changed</b>; ${s.added.length} added, ${s.removed.length} removed`,
    s.pixelNote ? `<br>${esc(s.pixelNote)}` : '', '</div>');
  H.push('<p class="legend">Overlay:<span style="background:#ccc"></span>unchanged<span style="background:rgb(214,39,40)"></span>only before<span style="background:rgb(30,150,50)"></span>only after<span style="background:rgb(31,119,180)"></span>changed region. Region crops: before | after | overlay.</p>');
  if (s.added.length || s.removed.length || s.notComparable.length) {
    H.push('<ul>', ...s.added.map((e) => `<li>added: ${esc(e.key)}${e.status === 'ok' ? '' : ` (${esc(e.status)})`}</li>`),
      ...s.removed.map((e) => `<li>removed: ${esc(e.key)}${e.status === 'ok' ? '' : ` (${esc(e.status)})`}</li>`),
      ...s.notComparable.map((n) => `<li>not comparable: ${esc(n.key)} (before ${esc(n.before)}, after ${esc(n.after)})</li>`), '</ul>');
  }
  if (s.changed.length) H.push('<nav>', ...s.changed.map((e, i) => `<a href="#d${i + 1}">${i + 1}. ${esc(e.key)}</a>`), '</nav>');
  s.changed.forEach((e, i) => {
    H.push(`<section id="d${i + 1}"><h2>${i + 1}. ${esc(e.fixture)} <span class="meta">× ${esc(e.mode)}</span></h2>`);
    const facts = [];
    if (e.pixels) facts.push(`${e.pixels.changed} px changed, ${e.pixels.regionsTotal} region(s), render scale ${Math.round(e.pixels.scale * 100) / 100}`);
    const size = sizeLine(e);
    if (size) facts.push(size);
    if (e.di.translation) facts.push(`global translation dx=${e.di.translation.dx} dy=${e.di.translation.dy}`);
    if (facts.length) H.push(`<div class="meta">${facts.map(esc).join(' · ')}</div>`);
    if (e.metrics) {
      const rows = Object.entries(e.metrics.changed);
      if (rows.length) {
        H.push('<table><tr><th>metric</th><th>before</th><th>after</th><th>Δ</th></tr>');
        for (const [k, r] of rows) {
          const cls = r.delta > 0 ? 'up' : r.delta < 0 ? 'down' : '';
          H.push(`<tr><td>${esc(k)}</td><td>${esc(fmtVal(r.before))}</td><td>${esc(fmtVal(r.after))}</td><td class="${cls}">${r.delta === null ? '' : esc(r.delta > 0 ? `+${r.delta}` : r.delta)}</td></tr>`);
        }
        H.push('</table>');
      } else H.push('<div class="meta">metrics unchanged</div>');
    }
    const lines = e.diLines;
    if (lines.length) {
      const list = `<ul class="di">${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;
      H.push(lines.length > 12 ? `<details><summary>DI: ${lines.length} changes</summary>${list}</details>` : `<div>DI changes:</div>${list}`);
    }
    if (e.textOnly) {
      H.push('<div>No geometric change in the DI; first differing line:</div><ul class="di">');
      for (const [k, d] of Object.entries(e.textOnly)) if (d) H.push(`<li>${esc(k)} line ${d.line}: ${esc(d.before)} → ${esc(d.after)}</li>`);
      H.push('</ul>');
    }
    if (e.pixels) {
      H.push(`<div><img loading="lazy" src="img/${encodeURI(e.pixels.overlay)}" alt="overlay"></div>`);
      if (e.pixels.regions.length) {
        H.push('<div class="regions">');
        e.pixels.regions.forEach((r, j) => H.push(r.file
          ? `<div class="meta">region ${j + 1}: DI x=${r.di.x} y=${r.di.y} ${r.di.w}×${r.di.h}, ${r.pixels} px, zoom ${r.zoom}×</div><img loading="lazy" src="img/${encodeURI(r.file)}" alt="region ${j + 1}">`
          : `<div class="meta">region ${j + 1}: DI x=${r.di.x} y=${r.di.y} ${r.di.w}×${r.di.h}, ${r.pixels} px: most of the diagram, the layout reflowed; no crop (see the DI list and the full images)</div>`));
        H.push('</div>');
      }
      H.push(`<details><summary>full before / after</summary><p>before</p><img loading="lazy" src="img/${encodeURI(e.pixels.before)}" alt="before"><p>after</p><img loading="lazy" src="img/${encodeURI(e.pixels.after)}" alt="after"></details>`);
    }
    if (e.pixelError) H.push(`<div class="up">pixel diff failed: ${esc(e.pixelError)}</div>`);
    H.push('</section>');
  });
  H.push('</body></html>');
  return H.join('\n') + '\n';
}

// ──────────────────────────────────────────────────────────────── refs

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) {
    // A child stopped by Ctrl-C or a kill carries the signal, so the caller exits with 130 or 143.
    throw Object.assign(new Error(`${cmd} ${args.join(' ')} failed (exit ${r.status ?? r.signal})`), { signal: r.signal ?? undefined });
  }
}

/** Exit code of a process stopped by `signal` (128 + its number), for the two this tool handles. */
const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143 };

/**
 * Both phases for two refs of this repository, in temporary detached worktrees.
 *
 * The worktrees are removed on success, on an error, and on SIGINT/SIGTERM: Node skips `finally`
 * when a signal ends the process, so a handler runs the same cleanup and exits with 130/143. The
 * children run synchronously and a signal handler only runs when the event loop turns, so the loop
 * yields after every child. Cleanup ends with `git worktree prune`, which also drops the record of
 * a worktree whose removal failed or whose `worktree add` was interrupted.
 */
export async function refs(baseRef, headRef, { out, work = tmpdir(), log = console.error } = {}) {
  const ownLock = readFileSync(join(TOOL_ROOT, 'scripts', 'package-lock.json'));
  const tmp = mkdtempSync(join(resolve(work), 'visual-diff-'));
  const trees = [];
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    for (const dir of trees) {
      const nm = join(dir, 'scripts', 'node_modules');
      try { if (lstatSync(nm).isSymbolicLink()) unlinkSync(nm); } catch { /* not there */ }
      if (existsSync(dir)) spawnSync('git', ['-C', TOOL_ROOT, 'worktree', 'remove', '--force', dir], { stdio: 'inherit' });
    }
    rmSync(tmp, { recursive: true, force: true });
    spawnSync('git', ['-C', TOOL_ROOT, 'worktree', 'prune'], { stdio: 'inherit' });
  };
  const onSignal = (signal) => {
    log(`visual-diff: ${signal}, removing the temporary worktrees`);
    cleanup();
    process.exit(SIGNAL_EXIT[signal]);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const letSignalsIn = () => new Promise((r) => setImmediate(r));
  try {
    for (const [label, ref] of [['before', baseRef], ['after', headRef]]) {
      const dir = join(tmp, label);
      trees.push(dir);
      run('git', ['-C', TOOL_ROOT, 'worktree', 'add', '--detach', dir, ref]);
      await letSignalsIn();
      const scripts = join(dir, 'scripts');
      const lock = join(scripts, 'package-lock.json');
      if (existsSync(lock) && readFileSync(lock).equals(ownLock) && existsSync(join(TOOL_ROOT, 'scripts', 'node_modules'))) {
        symlinkSync(join(TOOL_ROOT, 'scripts', 'node_modules'), join(scripts, 'node_modules'), 'dir');
      } else {
        log(`visual-diff: ${ref} has its own lockfile, running npm ci`);
        run('npm', ['ci', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: scripts });
        await letSignalsIn();
      }
      // A child process per ref: each checkout's modules load into a fresh module graph.
      run(process.execPath, [fileURLToPath(import.meta.url), 'emit', '--root', dir, '--out', join(out, label)]);
      await letSignalsIn();
    }
    return await compare(join(out, 'before'), join(out, 'after'), { out, log, labels: { before: baseRef, after: headRef } });
  } finally {
    cleanup();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

// ──────────────────────────────────────────────────────────────── CLI

const USAGE = `usage:
  node bench/visual-diff.mjs emit [--root <checkout>] --out <dir> [--no-v2]
  node bench/visual-diff.mjs compare <beforeDir> <afterDir> --out <dir>
  node bench/visual-diff.mjs refs <baseRef> <headRef> --out <dir> [--work <dir>]`;

export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const pos = [];
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--no-v2') flags.v2 = false;
    else if (a.startsWith('--')) {
      const [k, v] = a.includes('=') ? a.slice(2).split(/=(.*)/s) : [a.slice(2), rest[++i]];
      if (v === undefined) throw new Error(`--${k} needs a value`);
      flags[k] = v;
    } else pos.push(a);
  }
  return { cmd, pos, flags };
}

async function main(argv) {
  let args;
  try { args = parseArgs(argv); } catch (err) { console.error(`${err.message}\n${USAGE}`); return 2; }
  const { cmd, pos, flags } = args;
  if (!flags.out || !['emit', 'compare', 'refs'].includes(cmd) || (cmd !== 'emit' && pos.length !== 2)) {
    console.error(USAGE);
    return 2;
  }
  const out = resolve(flags.out);
  if (cmd === 'emit') await emit({ root: flags.root ?? TOOL_ROOT, out, v2: flags.v2 !== false });
  else if (cmd === 'compare') await compare(pos[0], pos[1], { out });
  else await refs(pos[0], pos[1], { out, work: flags.work });
  console.log(join(out, cmd === 'emit' ? MANIFEST : 'index.html'));
  return 0;
}

if (isMainModule(import.meta.url, process.argv[1])) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => {
    console.error(err.signal ? `visual-diff: stopped by ${err.signal}; the temporary worktrees are removed` : err.stack || err);
    process.exitCode = SIGNAL_EXIT[err.signal] ?? 1;
  });
}
