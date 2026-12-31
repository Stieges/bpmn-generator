/**
 * strictFindings(result): the verdict of the CLI's `--strict` as a pure function of a runPipeline
 * result. Two halves: the CLI and the function agree on real inputs (exit 0 exactly when the list is
 * empty, and the count the CLI prints is the count of that channel), and each channel follows the
 * CLI's rules on hand-made results (what is fatal without --strict, what --strict adds, what it
 * never counts).
 */
import { describe, test, expect, afterAll } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runPipeline } from './pipeline.js';
import { strictFindings } from './strict-verdict.js';
import { loadCatalog } from '../shared/catalog.js';
import { loadNamedView } from '../shared/view.js';

const here = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(here, '..', '..');
const PIPELINE = join(here, 'pipeline.js');
const work = mkdtempSync(join(tmpdir(), 'strict-verdict-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

// Five inputs, one per way the CLI ends: clean (exit 0), a rule warning, a blocked pipeline (deadlock),
// three DI05 on a 1.x model, and a format 2.0 model whose DI05 hint H15 names (reported, not counted).
const CASES = [
  { name: 'multi-pool-collaboration', file: 'tests/fixtures/multi-pool-collaboration.json' },
  { name: 'simple-approval', file: 'tests/fixtures/simple-approval.json' },
  { name: 'deadlock-process', file: 'tests/fixtures/deadlock-process.json' },
  { name: 'bpmn-generator-pipeline', file: 'docs/bpmn-generator-pipeline.json' },
  { name: 'message-hub (2.0, view rollen)', file: 'tests/fixtures-v2/message-hub.json', view: 'rollen' },
];

// The kind word of each `✗ --strict: N <kind>` line, per channel.
const KIND = { rules: 'warning', di: 'diagram diagnostic', net: 'Petri-net diagnostic', xml: 'serialisation warning' };

describe('strictFindings agrees with the CLI', () => {
  test.each(CASES)('$name', async ({ file, view }) => {
    const path = join(REPO, file);
    const res = spawnSync(process.execPath, [PIPELINE, path, join(work, file.replace(/[/.]/g, '_')), '--strict',
      ...(view ? [`--view=${view}`] : [])], { encoding: 'utf8', timeout: 50000 });
    const model = JSON.parse(readFileSync(path, 'utf8'));
    const catalog = model.catalog ? loadCatalog(join(dirname(path), model.catalog)) : undefined;
    const result = await runPipeline(model, { mode: 'document', ...(catalog ? { catalog } : {}), ...(view ? { view: loadNamedView(view) } : {}) });
    const findings = strictFindings(result);

    // 0 or 1 with the CLI's own message: a crash or a timeout is no agreement.
    expect(res.status).toBe(findings.length === 0 ? 0 : 1);
    // The count the CLI gives for the channel it stops on is the count of that channel's --strict findings.
    const m = /✗ --strict: (\d+) (warning|diagram diagnostic|Petri-net diagnostic|serialisation warning)\(s\)/.exec(res.stderr);
    if (!result.bpmnXml) {
      expect(res.stderr).toContain('✗ Errors (pipeline blocked)');
    } else if (findings.length) {
      expect(m).not.toBeNull();
      const channel = Object.keys(KIND).find((k) => KIND[k] === m[2]);
      expect(findings.filter((f) => f.channel === channel && !f.fatal)).toHaveLength(Number(m[1]));
    }
  }, 60000);

  test('the five inputs cover exit 0, a rule warning, a blocked pipeline, DI05 and a DI05 named by H15 (premise)', async () => {
    const verdict = async ({ file, view }) => {
      const path = join(REPO, file);
      const model = JSON.parse(readFileSync(path, 'utf8'));
      const catalog = model.catalog ? loadCatalog(join(dirname(path), model.catalog)) : undefined;
      const r = await runPipeline(model, { mode: 'document', ...(catalog ? { catalog } : {}), ...(view ? { view: loadNamedView(view) } : {}) });
      return { r, f: strictFindings(r) };
    };
    const results = [];
    for (const c of CASES) results.push(await verdict(c)); // one after the other, as the CLI would
    const [clean, warned, blocked, di05, hub] = results;
    expect(clean.f).toEqual([]);
    expect(warned.f.map((f) => f.channel)).toEqual(['rules']);
    expect(blocked.r.bpmnXml).toBeNull();
    expect(blocked.f.length).toBeGreaterThan(0);
    expect(blocked.f.every((f) => f.channel === 'rules' && f.fatal)).toBe(true);
    expect(di05.f.map((f) => f.code)).toEqual(['DI05', 'DI05', 'DI05']);
    expect(hub.r.diagnostics.issues.some((i) => i.code === 'DI05')).toBe(true);
    expect(hub.r.validation.hints.some((h) => h.code === 'H15')).toBe(true);
    expect(hub.f).toEqual([]);
  }, 60000);
});

// A laid-out result with nothing to report; each test adds one finding.
const clean = () => ({
  bpmnXml: '<x/>', svg: '<svg/>', coordMap: {},
  diagnostics: { ok: true, issues: [] }, netDiagnostics: { ok: true, issues: [] },
  validation: { errors: [], warnings: [], infos: [], hints: [], xmlWarnings: [] },
});

describe('strictFindings per channel', () => {
  test('a clean result has no finding', () => {
    expect(strictFindings(clean())).toEqual([]);
  });

  test('a blocked result: its errors, fatal without --strict', () => {
    const r = { ...clean(), bpmnXml: null, svg: null, coordMap: null, diagnostics: null, netDiagnostics: null };
    r.validation = { errors: ['[P] Deadlock: …'], warnings: ['[P] a warning'], hints: [] };
    expect(strictFindings(r)).toEqual([{ channel: 'rules', code: null, severity: 'ERROR', fatal: true, message: '[P] Deadlock: …' }]);
  });

  test('rule warnings count under --strict; rule infos do not', () => {
    const r = clean();
    r.validation.warnings = ['w1', 'w2'];
    r.validation.infos = ['i1'];
    expect(strictFindings(r)).toEqual([
      { channel: 'rules', code: null, severity: 'WARNING', fatal: false, message: 'w1' },
      { channel: 'rules', code: null, severity: 'WARNING', fatal: false, message: 'w2' },
    ]);
  });

  test('a rule warning takes its code from the 2.x findings, else from a registered [code] prefix', () => {
    const r = clean();
    r.validation.warnings = ['Task "x" has no verb', '[C10] lane note'];
    r.validation.findings = [{ code: 'M05', severity: 'WARNING', message: 'Task "x" has no verb' }];
    expect(strictFindings(r).map((f) => f.code)).toEqual(['M05', 'C10']);
  });

  test('DI: an ERROR is fatal, any other finding counts under --strict, a DI05 that H15 names does not count', () => {
    const r = clean();
    r.diagnostics.issues = [
      { code: 'DI01', severity: 'ERROR', message: 'e', elements: ['a'] },
      { code: 'DI11', severity: 'WARNING', message: 'w', elements: ['f1', 't1'] },
      { code: 'DI05', severity: 'WARNING', message: 'm4', elements: ['m4'] },
      { code: 'DI05', severity: 'WARNING', message: 'm5', elements: ['m5'] },
    ];
    r.validation.hints = [{ code: 'H15', message: 'h', elements: ['m4'] }];
    expect(strictFindings(r)).toEqual([
      { channel: 'di', code: 'DI01', severity: 'ERROR', fatal: true, message: 'e', elements: ['a'] },
      { channel: 'di', code: 'DI11', severity: 'WARNING', fatal: false, message: 'w', elements: ['f1', 't1'] },
      { channel: 'di', code: 'DI05', severity: 'WARNING', fatal: false, message: 'm5', elements: ['m5'] },
    ]);
  });

  test('NC: an ERROR is fatal, a WARNING counts under --strict, an INFO never does', () => {
    const r = clean();
    r.netDiagnostics.issues = [
      { code: 'NC06', severity: 'ERROR', message: 'e' },
      { code: 'NC02', severity: 'WARNING', message: 'w' },
      { code: 'NC05', severity: 'INFO', message: 'i' },
    ];
    expect(strictFindings(r)).toEqual([
      { channel: 'net', code: 'NC06', severity: 'ERROR', fatal: true, message: 'e' },
      { channel: 'net', code: 'NC02', severity: 'WARNING', fatal: false, message: 'w' },
    ]);
  });

  test('XML: a duplicate id is fatal, any other serialisation warning counts under --strict', () => {
    const r = clean();
    r.validation.xmlWarnings = ['unknown attribute <foo>', 'unparsable content <x> detected; nested error: duplicate ID <a>'];
    expect(strictFindings(r)).toEqual([
      { channel: 'xml', code: null, severity: 'WARNING', fatal: false, message: 'unknown attribute <foo>' },
      { channel: 'xml', code: null, severity: 'WARNING', fatal: true, message: 'unparsable content <x> detected; nested error: duplicate ID <a>' },
    ]);
  });

  test('pure: the result is not changed', () => {
    const r = clean();
    r.validation.warnings = ['w'];
    r.diagnostics.issues = [{ code: 'DI11', severity: 'WARNING', message: 'w', elements: ['f'] }];
    const before = JSON.stringify(r);
    strictFindings(r);
    expect(JSON.stringify(r)).toBe(before);
  });
});
