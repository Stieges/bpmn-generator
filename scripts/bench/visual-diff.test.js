/**
 * The driver of the visual diff (visual-diff.mjs): argument parsing, file names, metric deltas, and
 * `compare` end to end over two hand-written emit directories, without the renderer (the pixel half
 * is fenced in visual-diff-pixels.test.js).
 */
import { describe, test, expect, beforeAll, afterAll } from '@jest/globals';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseArgs, outputBase, metricDeltas, compare } from './visual-diff.mjs';

describe('parseArgs / outputBase', () => {
  test('positionals, --flag value, --flag=value, --no-v2', () => {
    expect(parseArgs(['compare', 'a', 'b', '--out', 'o'])).toEqual({ cmd: 'compare', pos: ['a', 'b'], flags: { out: 'o' } });
    expect(parseArgs(['emit', '--root=/x', '--out', 'o', '--no-v2'])).toEqual({ cmd: 'emit', pos: [], flags: { root: '/x', out: 'o', v2: false } });
    expect(() => parseArgs(['emit', '--out'])).toThrow('--out needs a value');
  });

  test('file names are safe and keep fixture and mode apart', () => {
    expect(outputBase('simple-approval.json', 'refine+wrap')).toBe('simple-approval__refine-wrap');
    expect(outputBase('v2/bestellung.json', 'rollen')).toBe('v2-bestellung__rollen');
  });
});

describe('metricDeltas', () => {
  test('every metric with before, after and delta; changed holds the differing ones', () => {
    const d = metricDeltas({ crossings: 2, along: 0, x: 'a' }, { crossings: 1, along: 0, x: 'b', y: 3 });
    expect(d.changed).toEqual({
      crossings: { before: 2, after: 1, delta: -1 },
      x: { before: 'a', after: 'b', delta: null },
      y: { before: null, after: 3, delta: null },
    });
    expect(d.all.along).toEqual({ before: 0, after: 0, delta: 0 });
    expect(metricDeltas(null, undefined)).toBeNull();
  });
});

describe('compare', () => {
  let tmp;
  beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'visual-diff-')); });
  afterAll(() => { rmSync(tmp, { recursive: true, force: true }); });

  const bpmn = (x) => `<definitions><process id="p"><task id="t" name="Do"/></process><bpmndi:BPMNDiagram><bpmndi:BPMNPlane bpmnElement="p">`
    + `<bpmndi:BPMNShape bpmnElement="t"><dc:Bounds x="${x}" y="0" width="100" height="80"/></bpmndi:BPMNShape></bpmndi:BPMNPlane></bpmndi:BPMNDiagram></definitions>`;
  const svg = (x) => `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><rect x="${x}" width="100" height="80"/></svg>`;
  function emitDir(name, outputs, extra = []) {
    const dir = join(tmp, name);
    mkdirSync(dir, { recursive: true });
    const entries = [];
    for (const [fixture, mode, x, metrics] of outputs) {
      const base = outputBase(fixture, mode);
      writeFileSync(join(dir, `${base}.bpmn`), bpmn(x));
      writeFileSync(join(dir, `${base}.svg`), svg(x));
      entries.push({ key: `${fixture} × ${mode}`, fixture, mode, base, metrics });
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ root: `/${name}`, commit: name, entries: [...entries, ...extra] }));
    return dir;
  }

  test('skips identical pairs, lists added and removed, and reports the DI change and metric delta', async () => {
    const blocked = { key: 'dead.json × default', fixture: 'dead.json', mode: 'default', blocked: true };
    const newBlocked = { key: 'new-dead.json × default', fixture: 'new-dead.json', mode: 'default', blocked: true };
    const newFailed = { key: 'new-bad.json × default', fixture: 'new-bad.json', mode: 'default', error: 'boom' };
    const goneFailed = { key: 'old-bad.json × default', fixture: 'old-bad.json', mode: 'default', error: 'old boom' };
    const b = emitDir('before', [['same.json', 'default', 0, { crossings: 0 }], ['moved.json', 'default', 0, { crossings: 2 }], ['gone.json', 'default', 0]], [blocked, goneFailed]);
    const a = emitDir('after', [['same.json', 'default', 0, { crossings: 0 }], ['moved.json', 'default', 50, { crossings: 1 }], ['new.json', 'default', 0]], [blocked, newBlocked, newFailed]);
    const out = join(tmp, 'out');
    const s = await compare(b, a, { out, renderer: null, log: () => {} });
    expect([s.compared, s.identical, s.changedCount, s.blockedBoth]).toEqual([2, 1, 1, 1]);
    expect(s.added).toEqual([
      { key: 'new.json × default', status: 'ok' },
      { key: 'new-dead.json × default', status: 'blocked' },
      { key: 'new-bad.json × default', status: 'failed: boom' },
    ]);
    expect(s.removed).toEqual([{ key: 'gone.json × default', status: 'ok' }, { key: 'old-bad.json × default', status: 'failed: old boom' }]);
    const [e] = s.changed;
    expect(e.key).toBe('moved.json × default');
    expect(e.di.shapes).toEqual([expect.objectContaining({ id: 't', change: 'moved', dx: 50 })]);
    expect(e.metrics.changed).toEqual({ crossings: { before: 2, after: 1, delta: -1 } });
    const md = readFileSync(join(out, 'summary.md'), 'utf8');
    expect(md).toContain('## 1. moved.json × default');
    expect(md).toContain('metrics: crossings 2→1 (-1)');
    expect(md).toContain('shape t "Do" [task]: moved dx=50 dy=0');
    expect(md).toContain('- added: new.json × default\n');
    expect(md).toContain('- added: new-dead.json × default (blocked)');
    expect(md).toContain('- added: new-bad.json × default (failed: boom)');
    expect(md).toContain('- removed: old-bad.json × default (failed: old boom)');
    expect(readFileSync(join(out, 'index.html'), 'utf8')).toContain('moved.json');
    expect(JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8')).changedCount).toBe(1);
    expect(existsSync(join(out, 'img'))).toBe(true);
  });

  test('a directory without a manifest is refused with the remedy', async () => {
    mkdirSync(join(tmp, 'empty'), { recursive: true });
    await expect(compare(join(tmp, 'empty'), join(tmp, 'empty'), { out: join(tmp, 'o2'), renderer: null, log: () => {} }))
      .rejects.toThrow(/run `visual-diff.mjs emit`/);
  });
});
