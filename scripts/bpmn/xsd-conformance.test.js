import { describe, test, expect } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bpmnXsdStatus, xsdDir } from '../../.github/scripts/fetch-bpmn-xsd.mjs';
import { runPipeline } from './pipeline.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../..');
const FIXTURES = join(ROOT, 'tests/fixtures');
const FIXTURES_V2 = join(ROOT, 'tests/fixtures-v2');
const VIEW = join(ROOT, 'views/explicit-joins-view.json');
const FIX_HINT = 'node .github/scripts/fetch-bpmn-xsd.mjs';
const BATCH = 50;
// Floors for the corpus, so it cannot shrink silently (a fixture that stopped generating is
// skipped, not failed). Currently 67 generated (32 models plain and with explicit-joins, 3 with sub-planes) + 24 committed in
// tests/fixtures (.expected.bpmn, .refined.bpmn) + 5 committed in
// tests/fixtures-v2 = 96. To update after adding fixtures: raise a floor
// to the new count of that folder (temporarily set a floor too high: the failure message shows the real count).
// Never lower a floor to make a run pass.
const MIN_GENERATED = 67;
const MIN_COMMITTED_FIXTURES = 24;
const MIN_COMMITTED_FIXTURES_V2 = 5;

const status = bpmnXsdStatus();

/** Files of `dir` (absolute) whose name ends in one of `suffixes`; a missing dir yields none. */
function committed(dir, suffixes) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => suffixes.some((s) => f.endsWith(s)))
    .sort()
    .map((f) => join(dir, f));
}

/** The models with a collapsed subprocess that has children; also generated with a diagram for each (sub-planes). */
const SUB_PLANE_FIXTURES = ['subprocess-collapsed-children', 'bibliothek-ausleihe-ausweis', 'sichten/bibliothek-ausleihe-tief'];

/** Every file to validate, written into `out`: generated XML (no view / explicit-joins / sub-planes) and committed XML. */
async function buildCorpus(out) {
  const files = [];
  for (const path of committed(FIXTURES, ['.json'])) {
    const name = path.slice(FIXTURES.length + 1, -'.json'.length);
    const model = JSON.parse(readFileSync(path, 'utf8'));
    for (const [label, opts] of [['plain', {}], ['joins', { view: VIEW }]]) {
      let bpmnXml;
      try {
        ({ bpmnXml } = await runPipeline(JSON.parse(JSON.stringify(model)), opts));
      } catch {
        continue; // models that do not generate (invalid on purpose) are not part of the corpus
      }
      if (!bpmnXml) continue;
      const file = join(out, `${name}.${label}.bpmn`);
      writeFileSync(file, bpmnXml);
      files.push(file);
    }
  }
  for (const name of SUB_PLANE_FIXTURES) {
    const model = JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
    const { bpmnXml } = await runPipeline(model, { collapsedSubPlanes: true });
    const file = join(out, `${name.replace('/', '-')}.subplanes.bpmn`);
    writeFileSync(file, bpmnXml);
    files.push(file);
  }
  files.push(...committed(FIXTURES, ['.expected.bpmn', '.refined.bpmn']));
  files.push(...committed(FIXTURES_V2, ['.expected.bpmn']));
  return files;
}

function validateBatch(files) {
  try {
    execFileSync('xmllint', ['--noout', '--schema', join(xsdDir(), 'BPMN20.xsd'), ...files], { encoding: 'utf8', stdio: 'pipe' });
    return [];
  } catch (e) {
    const out = `${e.stdout ?? ''}${e.stderr ?? ''}`;
    const lines = out.split('\n').filter((l) => l.trim());
    const failed = lines.filter((l) => l.includes('fails to validate')).map((l) => l.replace(/ fails to validate.*$/, ''));
    // Besides the failing files: every other error line (parser errors, files xmllint could not load). Per-file detail
    // of a listed file and the "validates" lines are left out.
    const other = lines.filter((l) => !l.includes('fails to validate') && !l.includes('Schemas validity error') && !/ validates$/.test(l));
    const found = [...failed, ...other.map((l) => `xmllint: ${l}`)];
    return found.length ? found : [`xmllint error: ${out.slice(0, 500) || e.message}`];
  }
}

if (status.mismatch) {
  describe('BPMN XSD conformance', () => {
    test('BPMN XSD files carry the pinned SHA-256', () => {
      throw new Error(`BPMN XSD file has the wrong SHA-256 — run ${FIX_HINT} to replace it (${status.reason})`);
    });
  });
} else if (!status.available && process.env.CI) {
  describe('BPMN XSD conformance', () => {
    test('BPMN XSD files and xmllint are present in CI', () => {
      throw new Error(`BPMN XSD files or xmllint missing in CI — run ${FIX_HINT} (${status.reason})`);
    });
  });
} else if (!status.available) {
  const text = `skipped: xmllint or BPMN XSD missing (${FIX_HINT})`;
  console.warn(`BPMN XSD conformance ${text}: ${status.reason}`);
  describe.skip(`BPMN XSD conformance — ${text}`, () => {
    test('generated and committed BPMN XML validates against BPMN20.xsd', () => {});
  });
} else {
  describe('BPMN XSD conformance', () => {
    test('validateBatch reports files that fail and any other xmllint error line', () => {
      const dir = mkdtempSync(join(tmpdir(), 'bpmn-xsd-batch-'));
      try {
        const broken = join(dir, 'broken.bpmn');
        const invalid = join(dir, 'invalid.bpmn');
        writeFileSync(broken, '<a');
        writeFileSync(invalid, '<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"><x/></definitions>');
        const result = validateBatch([broken, invalid]);
        expect(result).toContain(invalid);
        expect(result.some((l) => l.includes(`${broken}:`) && l.includes('parser error'))).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test('an event with marker "none" (bg:marker on the event) validates', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'bpmn-xsd-none-'));
      try {
        const lc = { id: 'P', name: 'P', nodes: [
          { id: 's', type: 'startEvent', name: 'Frist abgelaufen', marker: 'none' },
          { id: 'th', type: 'intermediateThrowEvent', name: 'Eskalation erfasst', marker: 'none' },
          { id: 'e', type: 'endEvent', name: 'Fehler aufgetreten', marker: 'none' }],
          edges: [{ source: 's', target: 'th' }, { source: 'th', target: 'e' }] };
        const { bpmnXml } = await runPipeline(lc);
        expect(bpmnXml.match(/bg:marker="none"/g)).toHaveLength(3);
        const file = join(dir, 'none.bpmn');
        writeFileSync(file, bpmnXml);
        expect(validateBatch([file])).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test.each([true, false])('notes, groups and data in a subprocess validate, expanded: %s', async (isExpanded) => {
      const dir = mkdtempSync(join(tmpdir(), 'bpmn-xsd-sub-'));
      try {
        const sub = { id: 'sub', type: 'subProcess', name: 'Ausweis prüfen', isExpanded, nodes: [
          { id: 'n', type: 'textAnnotation', name: 'Nur mit gültigem Ausweis' }, { id: 'g', type: 'group', name: 'Theke' },
          { id: 'd', type: 'dataObjectReference', name: 'Leserkonto' }, { id: 'ds', type: 'dataStoreReference', name: 'Katalog' },
          { id: 'i', type: 'startEvent', name: 'Ausweis vorgelegt' }, { id: 't', type: 'userTask', name: 'Ausweis prüfen' },
          { id: 'o', type: 'endEvent', name: 'Ausweis geprüft' }],
          edges: [{ id: 'f1', source: 'i', target: 't' }, { id: 'f2', source: 't', target: 'o' }] };
        const lc = { id: 'P', name: 'Ausleihe', nodes: [{ id: 's', type: 'startEvent', name: 'Wunsch erfasst' }, sub, { id: 'e', type: 'endEvent', name: 'Medium ausgeliehen' }],
          edges: [{ id: 'f3', source: 's', target: 'sub' }, { id: 'f4', source: 'sub', target: 'e' }],
          associations: [{ id: 'a1', source: 'n', target: 't' }, { id: 'a2', source: 'd', target: 't' }] };
        const file = join(dir, 'sub.bpmn');
        writeFileSync(file, (await runPipeline(lc)).bpmnXml);
        expect(validateBatch([file])).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test('generated and committed BPMN XML validates against BPMN20.xsd', async () => {
      const out = mkdtempSync(join(tmpdir(), 'bpmn-xsd-'));
      try {
        const files = await buildCorpus(out);
        const generated = files.filter((f) => f.startsWith(out)).length;
        const inDir = (dir) => files.filter((f) => f.startsWith(`${dir}/`)).length;
        const counts = { generated, fixtures: inDir(FIXTURES), fixturesV2: inDir(FIXTURES_V2) };
        expect(counts.generated).toBeGreaterThanOrEqual(MIN_GENERATED);
        expect(counts.fixtures).toBeGreaterThanOrEqual(MIN_COMMITTED_FIXTURES);
        expect(counts.fixturesV2).toBeGreaterThanOrEqual(MIN_COMMITTED_FIXTURES_V2);
        const failed = [];
        for (let i = 0; i < files.length; i += BATCH) failed.push(...validateBatch(files.slice(i, i + BATCH)));
        expect({ checked: files.length, failed }).toEqual({ checked: files.length, failed: [] });
      } finally {
        rmSync(out, { recursive: true, force: true });
      }
    }, 180000);
  });
}
