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

describe('DMN CLI', () => {
  test('takes a set and refuses one with exit 1', () => {
    expect(cli('../dmn/pipeline.js', [dmn, 'decision', '--rules=kunde-x', `--rules-dir=${dir}`]).status).toBe(0);
    const bad = cli('../dmn/pipeline.js', [dmn, 'decision-bad', '--rules=bad', `--rules-dir=${dir}`]);
    expect([bad.status, bad.stderr]).toEqual([1, expect.stringMatching(/^✗ rule set "bad" is not accepted: .*\n$/)]);
    expect(existsSync(join(out, 'decision-bad.dmn'))).toBe(false);
  });
});

test.each(['./pipeline.js', '../dmn/pipeline.js'])('%s --help names both flags', (file) => {
  const { stdout } = cli(file, ['--help']);
  expect(stdout).toContain('--rules=<name|path/to/set.json>');
  expect(stdout).toContain('--rules-dir=<dir>');
});
