/** --rules and --rules-dir of the BPMN and the DMN CLI. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';
import { writeSetTree, kx } from '../../tests/support/ruleset-tree.mjs';

const path = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const bpmn = path('../../tests/fixtures/simple-approval.json');
const dmn = path('../../tests/fixtures/dmn/claim-approval.json');
const out = mkdtempSync(join(tmpdir(), 'rules-cli-'));
const cli = (file, args) => spawnSync(process.execPath, [path(file), ...args], { encoding: 'utf8', cwd: out });

const dir = writeSetTree({
  'kunde-x/set.json': kx({ generatorVersion: '4.0', off: ['P03'] }),
  'bad/set.json': kx({ set: 'bad', off: ['S01'] }),
  'texte/set.json': kx({ set: 'texte', idPrefix: 'KX', rules: ['rules/KX-1.json'] }),
  'texte/rules/KX-1.json': { id: 'KX-1', title: { de: 'L' }, category: 'wording', notation: 'BPMN', layer: 'style', runsIn: 'main', severity: 'WARNING', description: { de: 'x' },
    check: { nameLength: { max: 1 } }, messages: { default: { de: '{id} zu lang', en: '{id} too long' } },
    tests: [{ element: { type: 'task', name: 'ab' }, expect: 'hit' }, { element: { type: 'task', name: 'a' }, expect: 'ok' }] },
});
const second = writeSetTree({ 'kunde-y/set.json': kx({ set: 'kunde-y', extends: ['kunde-x'] }) });
const FINGERPRINT = /bg:rules="(sha256:[0-9a-f]{64})"/;

describe('BPMN CLI', () => {
  test('--rules by name and by path judge alike; --rules-dir may be given more than once', () => {
    const runs = [
      ['name', ['--rules=kunde-x', `--rules-dir=${dir}`]],
      ['path', [`--rules=${join(dir, 'kunde-x', 'set.json')}`]],
      ['last', ['--rules=nope', '--rules=kunde-x', `--rules-dir=${dir}`]],
      ['two', ['--rules=kunde-y', `--rules-dir=${dir}`, `--rules-dir=${second}`]],
    ].map(([base, args]) => {
      const r = cli('./pipeline.js', [bpmn, base, ...args]);
      expect([r.status, r.stderr]).toEqual([0, expect.not.stringContaining('✗')]);
      return FINGERPRINT.exec(readFileSync(join(out, `${base}.bpmn`), 'utf8'))[1];
    });
    expect(runs[1]).toBe(runs[0]);
    expect(runs[2]).toBe(runs[0]);
    expect(runs[3]).not.toBe(runs[0]);
  });

  test('a refused set is one line on stderr and exit 1, and writes nothing', () => {
    const r = cli('./pipeline.js', [bpmn, 'refused', `--rules-dir=${dir}`, '--rules=bad']);
    expect([r.status, r.stderr]).toEqual([1, expect.stringMatching(/^✗ rule set "bad" is not accepted: .*\n$/)]);
    expect(cli('./pipeline.js', [bpmn, 'refused', '--rules=nope']).stderr).toMatch(/^✗ rule set "nope" not found .*\n$/);
    expect(cli('./pipeline.js', [bpmn, 'refused', '--rules=']).status).toBe(1);
    expect(existsSync(join(out, 'refused.bpmn'))).toBe(false);
  });

  test('a view may name a set from --rules-dir; one that is refused ends the same way', () => {
    const view = (ruleProfile) => {
      const file = join(out, `${ruleProfile}-view.json`);
      writeFileSync(file, JSON.stringify({ view: 'v', version: '1.0', ruleProfile }));
      return `--view=${file}`;
    };
    expect(cli('./pipeline.js', [bpmn, 'by-view', view('kunde-x'), `--rules-dir=${dir}`]).status).toBe(0);
    expect(readFileSync(join(out, 'by-view.bpmn'), 'utf8')).toMatch(FINGERPRINT);
    const bad = cli('./pipeline.js', [bpmn, 'by-view-bad', view('bad'), `--rules-dir=${dir}`]);
    expect([bad.status, bad.stderr]).toEqual([1, expect.stringMatching(/^✗ rule set "bad" is not accepted: .*\n$/)]);
  });

  test('the value belongs to the flag: a bare --rules or --rules-dir is an unknown flag, an empty folder is refused', () => {
    const bare = cli('./pipeline.js', [bpmn, '--rules', 'kunde-x']);
    expect([bare.status, bare.stderr]).toEqual([2, expect.stringContaining('unknown flag --rules; did you mean --rules=?')]);
    expect(cli('./pipeline.js', [bpmn, '--rules-dir', dir]).stderr).toContain('unknown flag --rules-dir; did you mean --rules-dir=?');
    const empty = cli('./pipeline.js', [bpmn, 'empty', '--rules-dir=']);
    expect([empty.status, empty.stderr]).toEqual([1, '✗ --rules-dir needs a folder\n']);
  });
});

describe('BPMN CLI, a result with errors', () => {
  // simple-approval without a language and with an edge to nowhere, under a set of two languages (H30 per language).
  const brokenModel = () => {
    const lc = JSON.parse(readFileSync(bpmn, 'utf8'));
    delete lc.language;
    (lc.pools ? lc.pools[0] : lc).edges[0].target = 'nowhere';
    const file = join(out, 'broken.json');
    writeFileSync(file, JSON.stringify(lc));
    return file;
  };
  const two = writeSetTree({ 'zwei/set.json': kx({ set: 'zwei', languages: ['de', 'en'] }) });

  test.each([['the single diagram', []], ['--drill-down', ['--drill-down']]])('%s prints the hints of the set and exits 1', (_, flags) => {
    const r = cli('./pipeline.js', [brokenModel(), 'blocked', '--rules=zwei', `--rules-dir=${two}`, ...flags]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('pipeline blocked');
    expect(r.stdout.match(/^ℹ \[H30\] /gm)).toHaveLength(2);
    expect(existsSync(join(out, 'blocked.bpmn'))).toBe(false);
  });

  test('without a set the same call prints no hint', () => {
    const r = cli('./pipeline.js', [brokenModel(), 'blocked', '--drill-down']);
    expect([r.status, r.stdout]).toEqual([1, expect.not.stringContaining('ℹ [H')]);
  });
});

describe('--message-language', () => {
  test('picks the language of the messages of a set', () => {
    const said = (...args) => cli('./pipeline.js', [bpmn, 'texte', '--rules=texte', `--rules-dir=${dir}`, ...args]).stderr;
    expect(said()).toContain('zu lang');
    expect(said('--message-language=en')).toContain('too long');
    expect(said('--message-language=en', '--message-language=de')).toContain('zu lang');
  });
  test.each([['./pipeline.js', bpmn], ['../dmn/pipeline.js', dmn]])('%s takes a language tag and nothing else', (file, input) => {
    expect(cli(file, [input, 'sprache', '--message-language=en-GB']).status).toBe(0);
    const bad = cli(file, [input, 'sprache-bad', '--message-language=English']);
    expect([bad.status, bad.stderr]).toEqual([1, '✗ --message-language takes a language tag such as de or en-GB, not "English"\n']);
    const long = cli(file, [input, 'sprache-bad', `--message-language=de${'-abcdefgh'.repeat(4)}`]);
    expect([long.status, long.stderr]).toEqual([1, expect.stringMatching(/^✗ --message-language takes a language tag such as de or en-GB, not "de-abcdefgh/)]);
    expect(cli(file, [input, '--message-language', 'en']).stderr).toContain('unknown flag --message-language; did you mean --message-language=?');
  });
});

describe('DMN CLI', () => {
  test('takes a set and refuses one with exit 1', () => {
    expect(cli('../dmn/pipeline.js', [dmn, 'decision', '--rules=kunde-x', `--rules-dir=${dir}`]).status).toBe(0);
    const bad = cli('../dmn/pipeline.js', [dmn, 'decision-bad', '--rules=bad', `--rules-dir=${dir}`]);
    expect([bad.status, bad.stderr]).toEqual([1, expect.stringMatching(/^✗ rule set "bad" is not accepted: .*\n$/)]);
    expect(existsSync(join(out, 'decision-bad.dmn'))).toBe(false);
  });
});

test.each(['./pipeline.js', '../dmn/pipeline.js'])('%s --help names the flags', (file) => {
  const { stdout } = cli(file, ['--help']);
  expect(stdout).toContain('--rules=<name|path/to/set.json>');
  expect(stdout).toContain('--rules-dir=<dir>');
  expect(stdout).toContain('--message-language=<tag>');
});
