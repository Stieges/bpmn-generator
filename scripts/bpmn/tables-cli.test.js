/**
 * CLI `--tables`: the responsibility matrix and the data access table written beside the diagram.
 * Spawns the real CLI in a temp dir; a call without `--tables` is byte-identical to before.
 */

import { describe, test, expect } from '@jest/globals';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { buildTables, formatTablesMarkdown } from './pipeline.js';
import { loadCatalog } from '../shared/catalog.js';
import { V2_PAIRS, goldenBase } from '../bench/v2-output-hashes.mjs';

const execFileP = promisify(execFile);
const FIX = resolve('../tests/fixtures-v2');
const PIPELINE = resolve('bpmn/pipeline.js');

// Runs the CLI in a fresh temp dir; the output base is `<dir>/out`. Returns status, streams, the
// written files by extension and the directory listing.
async function run(args, { cwd } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tables-cli-'));
  try {
    const out = join(dir, 'out');
    let status = 0;
    let stdout = '';
    let stderr = '';
    try {
      ({ stdout, stderr } = await execFileP(process.execPath, [PIPELINE, ...args.map((a) => (a === '<out>' ? out : a))], { encoding: 'utf8', cwd: cwd ?? dir }));
    } catch (e) {
      status = e.code;
      stdout = e.stdout;
      stderr = e.stderr;
    }
    const read = (ext) => (existsSync(`${out}.${ext}`) ? readFileSync(`${out}.${ext}`, 'utf8') : null);
    return { status, stdout, stderr, out, bpmn: read('bpmn'), svg: read('svg'), tables: read('tables.md'), files: readdirSync(dir).sort() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const BESTELLUNG_DATEN = join(FIX, 'bestellung-daten.json');
const DATEN_CATALOG = join(FIX, 'bestellung-daten-catalog.json');

describe('CLI --tables', () => {
  test('a model with language de: the file is in German', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tables-cli-de-'));
    try {
      const model = { ...JSON.parse(readFileSync(BESTELLUNG_DATEN, 'utf8')), language: 'de' };
      delete model.catalog;
      writeFileSync(join(dir, 'model.json'), JSON.stringify(model));
      const res = await run([join(dir, 'model.json'), '<out>', '--view=rollen', '--strict', '--tables', `--catalog=${DATEN_CATALOG}`]);
      expect(res.status).toBe(0);
      expect(res.tables).toBe(formatTablesMarkdown(buildTables(model, { catalog: loadCatalog(DATEN_CATALOG) }).tables));
      expect(res.tables).toContain('\n## Datenzugriff\n');
      expect(res.tables).toContain('\nL = lesen, S = schreiben, ? = Zugriff nicht erhoben\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test('--view=rollen --tables on the data fixture writes the Markdown beside the diagram', async () => {
    const res = await run([BESTELLUNG_DATEN, '<out>', '--view=rollen', '--strict', '--tables', `--catalog=${DATEN_CATALOG}`]);
    expect(res.status).toBe(0);
    const model = JSON.parse(readFileSync(BESTELLUNG_DATEN, 'utf8'));
    const expected = formatTablesMarkdown(buildTables(model, { catalog: loadCatalog(DATEN_CATALOG) }).tables);
    expect(res.tables).toBe(expected);
    expect(res.tables.startsWith('# Bestellung abwickeln\n')).toBe(true);
    expect(res.stdout).toContain(`✓ Tables → ${res.out}.tables.md\n`);
    expect(res.files).toEqual(['out.bpmn', 'out.svg', 'out.tables.md']);
    // after the SVG, before the summary
    expect(res.stdout.indexOf('✓ SVG preview')).toBeLessThan(res.stdout.indexOf('✓ Tables'));
    expect(res.stdout.indexOf('✓ Tables')).toBeLessThan(res.stdout.indexOf('📊 Summary'));
  }, 60_000);

  test('--tables=unit writes the unit level', async () => {
    const res = await run([BESTELLUNG_DATEN, '<out>', '--view=rollen', '--tables=unit', `--catalog=${DATEN_CATALOG}`]);
    expect(res.status).toBe(0);
    expect(res.tables).toContain('(by unit)');
  }, 60_000);

  test('--tables=role equals --tables', async () => {
    const [a, b] = await Promise.all([
      run([BESTELLUNG_DATEN, '<out>', '--view=rollen', '--tables', `--catalog=${DATEN_CATALOG}`]),
      run([BESTELLUNG_DATEN, '<out>', '--view=rollen', '--tables=role', `--catalog=${DATEN_CATALOG}`]),
    ]);
    expect(a.tables).not.toBeNull();
    expect(b.tables).toBe(a.tables);
  }, 60_000);

  describe.each(V2_PAIRS)('%s with --view=%s', (name, view) => {
    test('the diagram is byte-identical with and without --tables, and equals the committed golden', async () => {
      const args = [join(FIX, name), '<out>', `--view=${view}`, '--strict'];
      const [without, withTables] = await Promise.all([run(args), run([...args, '--tables'])]);
      expect(without.status).toBe(0);
      expect(withTables.status).toBe(0);
      expect(without.tables).toBeNull();
      expect(without.files).toEqual(['out.bpmn', 'out.svg']);
      expect(withTables.tables).not.toBeNull();
      expect(withTables.bpmn).toBe(without.bpmn);
      expect(withTables.svg).toBe(without.svg);
      // stdout differs only by the Tables line (output paths normalised)
      const norm = (r) => r.stdout.split(r.out).join('<out>');
      expect(norm(withTables)).toBe(norm(without).replace('\n📊 Summary', '✓ Tables → <out>.tables.md\n\n📊 Summary'));
      const golden = join(FIX, goldenBase(name, view));
      expect(withTables.bpmn).toBe(readFileSync(`${golden}.expected.bpmn`, 'utf8'));
      expect(withTables.svg).toBe(readFileSync(`${golden}.expected.svg`, 'utf8'));
    }, 120_000);
  });

  test('--strict failing (an unnamed gateway): exit 1 and no tables file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tables-cli-model-'));
    try {
      const model = JSON.parse(readFileSync(join(FIX, 'bestellung.json'), 'utf8'));
      const gw = model.nodes.find((n) => n.id === 'gw');
      delete gw.name;
      const file = join(dir, 'unnamed-gateway.json');
      writeFileSync(file, JSON.stringify(model));
      const res = await run([file, '<out>', '--view=rollen', '--strict', '--tables', `--catalog=${join(FIX, 'bestellung-catalog.json')}`]);
      expect(res.status).toBe(1);
      expect(res.tables).toBeNull();
      expect(res.files).toEqual([]);
      expect(res.stdout).not.toContain('✓ Tables');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test('a 1.x model refuses --tables: exit 1, the message, no files', async () => {
    const res = await run([resolve('../tests/fixtures/simple-approval.json'), '<out>', '--tables']);
    expect(res.status).toBe(1);
    expect(res.stderr).toBe('✗ --tables applies to format 2.x models only\n');
    expect(res.files).toEqual([]);
  }, 30_000);

  test('--tables=person is refused before the input is read: exit 1, the message, no files', async () => {
    // the input path does not exist: a refusal after reading would name the file instead
    const res = await run([join(FIX, 'does-not-exist.json'), '<out>', '--tables=person']);
    expect(res.status).toBe(1);
    expect(res.stderr).toBe('✗ --tables takes role or unit, not "person"\n');
    expect(res.files).toEqual([]);
  }, 30_000);

  test('--tables= (empty value) is refused too', async () => {
    const res = await run([BESTELLUNG_DATEN, '<out>', '--tables=']);
    expect(res.status).toBe(1);
    expect(res.stderr).toBe('✗ --tables takes role or unit, not ""\n');
    expect(res.files).toEqual([]);
  }, 30_000);

  test('a repeated --tables flag is refused before the input is read', async () => {
    for (const args of [['--tables', '--tables'], ['--tables=unit', '--tables=role'], ['--tables', '--tables=unit']]) {
      const res = await run([join(FIX, 'does-not-exist.json'), '<out>', ...args]);
      expect(res.status).toBe(1);
      expect(res.stderr).toBe('✗ --tables given more than once\n');
      expect(res.files).toEqual([]);
    }
  }, 30_000);

  test('--tables with --import-dot is refused before the input is read', async () => {
    const res = await run([join(FIX, 'does-not-exist.json'), '<out>', '--import-dot', '--tables']);
    expect(res.status).toBe(1);
    expect(res.stderr).toBe('✗ --tables needs a diagram; --import-dot writes Logic-Core JSON only\n');
    expect(res.files).toEqual([]);
  }, 30_000);

  test('the usage text names the flag', async () => {
    const res = await run([]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('[--tables[=role|unit]]');
  }, 30_000);
});
