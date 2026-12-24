/** The control overview at the end of the process document: approval steps with a `risk`. */
import { describe, expect, test } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OVERVIEW_LIMITS } from './controls-doc.js';
import { controlContextOf, wholeModelContext } from './controls.js';
import { resolveFields } from './model-v2.js';
import { generateProcessDoc } from './pipeline.js';

const at = (path) => fileURLToPath(new URL(`../../tests/${path}`, import.meta.url));
const read = (path) => JSON.parse(readFileSync(at(path), 'utf8'));
const order = () => read('fixtures/controls/bestellung-freigabe.json');
const approve = (lc) => lc.nodes.find((n) => n.id === 'freigeben');
const withControl = (control) => { const lc = order(); Object.assign(approve(lc).control, control); return lc; };
const overview = (doc) => doc.split('\n').slice(doc.split('\n').indexOf('## Kontrollübersicht'));
const rows = (doc) => overview(doc).slice(4);
const cells = (row) => row.slice(2, -2).split(' | ');

describe('the overview', () => {
  test('a control with risk shows up in the control overview', () => {
    const doc = generateProcessDoc(order());
    expect(doc).toContain('\n\n## Kontrollübersicht\n\n| Kontrolle | Risiko | abgesicherte Schritte | Durchführende | Freigeber | Ausgleichskontrolle |\n|');
    expect(doc).toContain('| Bestellung freigeben | Fehlbestellung | Bestellung erfassen | Einkauf | Einkauf | – |');
    expect(rows(doc)).toHaveLength(1);
  });

  test('without risk the document is unchanged', () => {
    const plain = order(); delete approve(plain).control.risk;
    const none = order(); delete approve(none).control;
    expect(generateProcessDoc(plain)).toBe(generateProcessDoc(none));
    expect(generateProcessDoc(order()).startsWith(`${generateProcessDoc(none)}\n`)).toBe(true);
  });

  test('several steps, each performer once, the compensating control', () => {
    const lc = withControl({ secures: ['erfassen', 'pruefen', 'melden'], sameRoleAllowed: true, compensatingControl: 'Stichprobe' });
    lc.nodes.push({ id: 'pruefen', type: 'task', name: 'Bestellung prüfen', lane: 'L2' }, { id: 'melden', type: 'task', name: 'Bestellung melden', lane: 'L1' });
    expect(rows(generateProcessDoc(lc))).toEqual(['| Bestellung freigeben | Fehlbestellung | Bestellung erfassen, Bestellung prüfen, Bestellung melden | Einkauf, Leitung | Einkauf | Stichprobe |']);
  });

  test('approvals of every pool and depth in one table at the end; the id where a name is missing', () => {
    const task = (id, lane, more) => ({ id, type: 'task', lane, ...more });
    const control = { type: 'approval', secures: ['a'], risk: 'R' };
    const lc = { pools: [
      { id: 'A', name: 'Shop', lanes: [{ id: 'l1', name: 'Verkauf' }], nodes: [task('a', 'l1'), { id: 's', type: 'subProcess', lane: 'l1', nodes: [task('b', undefined, { control })], edges: [] }], edges: [] },
      { id: 'B', name: 'Lager', lanes: [{ id: 'l2', name: 'Lagerist' }], nodes: [task('c', 'l2', { control })], edges: [] },
    ] };
    const doc = generateProcessDoc(lc);
    expect(rows(doc)).toEqual(['| b | R | a | Verkauf | Verkauf | – |', '| c | R | a | Verkauf | Lagerist | – |']);
    expect(doc.indexOf('## Kontrollübersicht')).toBeGreaterThan(doc.indexOf('## Lager'));
  });

  test('what cannot be determined says so instead of looking empty', () => {
    const open = withControl({ secures: ['x'] }); delete approve(open).lane;
    expect(cells(rows(generateProcessDoc(open))[0])).toEqual(['Bestellung freigeben', 'Fehlbestellung', 'nicht bestimmbar', 'nicht bestimmbar', 'nicht bestimmbar', '–']);
    const partly = withControl({ secures: ['erfassen', 'x'] });
    expect(cells(rows(generateProcessDoc(partly))[0]).slice(2, 4)).toEqual(['Bestellung erfassen, weitere nicht bestimmbar', 'Einkauf, weitere nicht bestimmbar']);
    const nobody = withControl({ secures: ['erfassen', 's2'] }); nobody.nodes.push({ id: 's2', type: 'task', name: 'Lager fragen' });
    expect(cells(rows(generateProcessDoc(nobody))[0]).slice(2, 4)).toEqual(['Bestellung erfassen, Lager fragen', 'Einkauf, weitere nicht bestimmbar']);
  });

  test('two roles of one name in a row are told apart by their path, else the name is enough', () => {
    const task = (id, lane, more) => ({ id, type: 'task', name: id, lane, ...more });
    const control = (...secures) => ({ control: { type: 'approval', secures, risk: 'R' } });
    const department = (id, name, child = 'Leitung') => ({ id, name, children: [{ id: `${id}1`, name: child }] });
    const roles = (lc) => rows(generateProcessDoc(lc)).map((r) => cells(r).slice(3, 5));
    const nested = { id: 'P', name: 'P', lanes: [department('A', 'Ausleihe'), department('B', 'Erwerbung'), department('C', 'Magazin', 'Lager')], edges: [],
      nodes: [task('a', 'A1'), task('c', 'C1'), task('f', 'B1', control('a', 'c')), task('g', 'B1', control('c'))] };
    expect(roles(nested)).toEqual([['Ausleihe / Leitung, Lager', 'Erwerbung / Leitung'], ['Lager', 'Leitung']]);
    const pool = (name, lanes, nodes) => ({ id: name, name, lanes, nodes, edges: [] });
    const pools = { pools: [
      pool('Hauptstelle', [{ id: 'h', name: 'Leitung' }, { id: 'k', name: 'Kasse' }], [task('a', 'h'), task('b', 'k')]),
      pool('Zweigstelle', [{ id: 'z', name: 'Leitung' }], [task('f', 'z', control('a', 'b')), task('g', 'z', control('b'))]),
    ] };
    expect(roles(pools)).toEqual([['Hauptstelle / Leitung, Kasse', 'Zweigstelle / Leitung'], ['Kasse', 'Leitung']]);
  });

  test('a path is cut to its ten innermost lanes', () => {
    const lanes = (top, depth) => { let lane = { id: `${top}0`, name: 'Leitung' }; for (let i = 1; i < depth; i++) lane = { id: `${top}${i}`, name: i === 1 ? top : 'x', children: [lane] }; return lane; };
    const lc = { id: 'P', name: 'P', lanes: [lanes('A', 40), lanes('B', 40)], edges: [], nodes: [{ id: 'a', type: 'task', lane: 'A0' }, { id: 'f', type: 'task', lane: 'B0', control: { type: 'approval', secures: ['a'], risk: 'R' } }] };
    expect(cells(rows(generateProcessDoc(lc))[0]).slice(3, 5)).toEqual(['A', 'B'].map((top) => `… / ${'x / '.repeat(8)}${top} / Leitung`));
  });

  test('an empty risk is none', () => {
    expect(generateProcessDoc(withControl({ risk: ' \n' }))).not.toContain('Kontrollübersicht');
  });
});

describe('texts from outside', () => {
  test('pipes, line breaks and control characters leave the table whole', () => {
    const evil = 'a | b\r\n| c | `d` <script>\u202e\u0007\u2028e\u00ad\\';
    const lc = withControl({ risk: evil, compensatingControl: evil });
    approve(lc).name = evil; lc.lanes[0].name = evil; lc.nodes[1].name = evil;
    const table = overview(generateProcessDoc(lc));
    expect(table).toHaveLength(5);
    expect(table[4]).not.toMatch(/[\u0000-\u001f\u2028\u202e\u00ad]/);
    expect(cells(table[4])).toEqual(Array(6).fill('a \\| b \\| c \\| \\`d\\` \\<script>\\\\u202e\\\\u0007 e\\\\'));
  });

  test('texts are cut, steps and rows are counted beyond their limits', () => {
    const lc = withControl({ risk: 'r'.repeat(5000), compensatingControl: 'k'.repeat(5000) });
    const many = Array.from({ length: OVERVIEW_LIMITS.steps + 7 }, (_, i) => ({ id: `t${i}`, type: 'task', name: 'n'.repeat(5000), lane: 'L2' }));
    lc.nodes.push(...many);
    approve(lc).control.secures = many.map((n) => n.id);
    const [row] = rows(generateProcessDoc(lc));
    expect(row).toContain(', 7 weitere |');
    expect(row.length).toBeLessThan(OVERVIEW_LIMITS.steps * (OVERVIEW_LIMITS.name + 3) + 2 * OVERVIEW_LIMITS.text + 500);

    const wide = order();
    for (let i = 0; i < OVERVIEW_LIMITS.rows + 2; i++) wide.nodes.push({ id: `k${i}`, type: 'task', name: `K${i}`, lane: 'L2', control: { type: 'approval', secures: ['erfassen'], risk: 'R' } });
    const all = rows(generateProcessDoc(wide));
    expect(all.filter((l) => l.startsWith('|'))).toHaveLength(OVERVIEW_LIMITS.rows);
    expect(all.slice(-2)).toEqual(['', '… und 3 weitere Kontrollen.']);
  });

  test('20 000 approvals that each secure everything before them stay fast', () => {
    const n = 20_000;
    const nodes = Array.from({ length: n }, (_, i) => ({ id: `n${i}`, type: 'task', name: `N${i}`, lane: 'L', control: { type: 'approval', risk: 'R' } }));
    const edges = nodes.slice(1).map((node, i) => ({ source: `n${i}`, target: node.id }));
    const start = Date.now();
    expect(generateProcessDoc({ id: 'P', lanes: [{ id: 'L', name: 'L' }], nodes, edges })).toContain('Kontrollübersicht');
    expect(Date.now() - start).toBeLessThan(5000);
  });
});

describe('format 2.x', () => {
  const model = () => {
    const m = { ...read('fixtures-v2/bestellung-daten.json'), $schemaVersion: '2.2' };
    m.nodes.find((n) => n.id === 'zahlen').control = { type: 'approval', secures: 'd_register', risk: 'Falsche Zahlung' };
    return m;
  };
  const catalog = () => read('fixtures-v2/bestellung-daten-catalog.json');
  const nameOf = (id) => catalog().actors.find((a) => a.id === id).name;
  const row = () => `| Zahlung anweisen | Falsche Zahlung | Auftrag prüfen | ${nameOf('sb_einkauf')} | ${nameOf('zahlung')} | – |`;

  test('performers by their names in the catalogue, steps by data access', () => {
    const { lc, resolved, errors } = resolveFields(model(), { catalog: catalog() });
    expect(errors).toEqual([]);
    expect(rows(generateProcessDoc(model(), wholeModelContext(lc, controlContextOf(model(), resolved))))).toEqual([row()]);
  });

  test('the command line passes them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'controls-doc-'));
    try {
      writeFileSync(join(dir, 'm.json'), JSON.stringify(model()));
      writeFileSync(join(dir, 'bestellung-daten-catalog.json'), JSON.stringify(catalog()));
      execFileSync(process.execPath, [fileURLToPath(new URL('./pipeline.js', import.meta.url)), join(dir, 'm.json'), join(dir, 'out'), '--doc'], { stdio: 'pipe' });
      expect(rows(readFileSync(join(dir, 'out.md'), 'utf8'))).toEqual([row()]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);
});
