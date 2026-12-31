/**
 * The fence around what bpmnlint (`bpmnlint:recommended`, no plugin) says about the generated
 * fixtures: every top-level fixture and every tests/fixtures-v2 model, without a view and under
 * the views `explicit-joins` and `lint-sauber`, against the pinned list tests/bench/bpmnlint-known-findings.json.
 * A new finding fails, and so does a pinned finding that no longer occurs — the list cannot rot.
 *
 * The linter runs in a child process (bench/bpmnlint-fixtures.mjs), one per setting, all at once:
 * bpmnlint is CommonJS and loads the ES module min-dash with require(). Node does that natively
 * from 20.19 and 22.12 on; on an older Node the comparison is skipped, except on CI (`CI` set),
 * where it runs and fails.
 */
import { describe, test, expect, beforeAll } from '@jest/globals';
import { execFile } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listModels } from './bpmnlint-fixtures.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(__dirname, 'bpmnlint-fixtures.mjs');
const PINNED_PATH = join(__dirname, '..', '..', 'tests', 'bench', 'bpmnlint-known-findings.json');
const pinned = JSON.parse(readFileSync(PINNED_PATH, 'utf8'));

/** Setting name in the pinned list -> arguments of the script. */
const SETTINGS = {
  default: [],
  'explicit-joins': ['--view=explicit-joins'],
  'lint-sauber': ['--view=lint-sauber'],
};
const CLASSES = ['model', 'generator'];

const [major, minor] = process.versions.node.split('.').map(Number);
const canRequireEsm = major >= 23 || (major === 22 && minor >= 12) || (major === 20 && minor >= 19);
// On CI the comparison always runs: there an old Node must fail the test, not skip it.
const runComparison = canRequireEsm || Boolean(process.env.CI);

/** Runs the script; resolves with its parsed JSON, rejects with its stderr. No timeout of its own: the test's applies. */
function runScript(args) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [SCRIPT, ...args], { cwd: join(__dirname, '..'), maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(`bpmnlint-fixtures.mjs ${args.join(' ')} failed: ${stderr || err.message}`));
        try {
          resolve(JSON.parse(stdout));
        } catch (e) {
          reject(new Error(`bpmnlint-fixtures.mjs ${args.join(' ')} printed no JSON: ${e.message}`));
        }
      });
  });
}

const keyOf = (f) => `${f.fixture} ${f.rule} ${f.id}`;

// Listed here on its own, not through the script: a filter that goes wrong there must not go unnoticed.
const FIXTURES = join(__dirname, '..', '..', 'tests', 'fixtures');
const FIXTURES_V2 = join(__dirname, '..', '..', 'tests', 'fixtures-v2');
const MODEL_NAMES = [
  ...readdirSync(FIXTURES, { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith('.json'))
    .map((d) => d.name.slice(0, -'.json'.length)),
  ...readdirSync(FIXTURES_V2).filter((f) => f.endsWith('.json') && !f.endsWith('-catalog.json'))
    .map((f) => `v2/${f.slice(0, -'.json'.length)}`),
].sort();

describe('the models', () => {
  test('the script lists every top-level fixture and every tests/fixtures-v2 model', () => {
    expect(listModels().map((m) => m.name).sort()).toEqual(MODEL_NAMES);
    expect(MODEL_NAMES.filter((n) => !n.startsWith('v2/')).length).toBe(33);
    expect(MODEL_NAMES.filter((n) => n.startsWith('v2/')).length).toBe(7);
  });
});

describe('the pinned list itself', () => {
  test('every entry has a fixture that exists, a rule, an id, known settings, a class and a reason', () => {
    const names = new Set(listModels().map((m) => m.name));
    const problems = [];
    for (const [i, e] of pinned.findings.entries()) {
      const at = `findings[${i}] (${keyOf(e)})`;
      if (!names.has(e.fixture)) problems.push(`${at}: unknown fixture`);
      for (const k of ['rule', 'id', 'reason']) {
        if (typeof e[k] !== 'string' || e[k].trim() === '') problems.push(`${at}: "${k}" missing`);
      }
      if (typeof e.reason === 'string' && e.reason.includes('\n')) problems.push(`${at}: "reason" is more than one line`);
      if (!CLASSES.includes(e.class)) problems.push(`${at}: "class" must be one of ${CLASSES.join(', ')}`);
      if (!Array.isArray(e.settings) || e.settings.length === 0) problems.push(`${at}: "settings" missing`);
      else if (new Set(e.settings).size !== e.settings.length) problems.push(`${at}: a setting is named twice`);
      for (const s of Array.isArray(e.settings) ? e.settings : []) {
        if (!Object.hasOwn(SETTINGS, s)) problems.push(`${at}: unknown setting "${s}"`);
      }
    }
    expect(problems).toEqual([]);
  });

  test('lint-sauber: no finding of class generator, the 7 model findings in 3 fixtures (spec 5.4)', () => {
    const under = pinned.findings.filter((e) => e.settings.includes('lint-sauber'));
    expect(under.filter((e) => e.class === 'generator')).toEqual([]);
    expect(under.map((e) => `${e.fixture} ${e.rule} ${e.id}`).sort()).toEqual([
      'all-element-classes superfluous-gateway g',
      'subprocess-collapsed-children end-event-required B', 'subprocess-collapsed-children no-implicit-end b_task2',
      'subprocess-collapsed-children no-implicit-start b_task1', 'subprocess-collapsed-children start-event-required B',
      'subprocess-merge-fanout no-implicit-split batch', 'subprocess-merge-fanout single-blank-start-event batch']);
  });
});

// RF4: a view of one's own with lanes and the keys of lint-sauber, on a 2.x model outside the listed ones.
(runComparison ? describe : describe.skip)('a model named with --model', () => {
  const own = { view: 'rollen-lint', version: '1.0', lanes: 'role', derivations: { joinGateways: true, mixedGateways: true }, layout: { collapsedSubPlanes: true } };

  test('RF4: a 2.x model under lanes and the lint-sauber keys has no finding', async () => {
    const r = await runScript(['--model=../tests/fixtures-v2/sichten/bestellung-rechnung-zugeklappt.json',
      '--inline-view=' + JSON.stringify(own), 'extra/bestellung-rechnung-zugeklappt']);
    expect(r.view).toBe('rollen-lint');
    expect(r.models).toEqual(['extra/bestellung-rechnung-zugeklappt']);
    expect(r.skipped).toEqual([]);
    expect(r.parseWarnings).toEqual([]);
    expect(r.findings).toEqual([]);
  }, 120000);
});

(runComparison ? test : test.skip)('the Miragon profile runs alongside the recommended rules', async () => {
  const result = await runScript(['--miragon', 'simple-approval']);
  expect(result.parseWarnings).toEqual([]);
  expect(result.findings.map((finding) => finding.rule)).toEqual(expect.arrayContaining([
    '@miragon/rules/flow-connection-side', 'fake-join',
  ]));
}, 120000);

(runComparison ? describe : describe.skip)('bpmnlint findings on the generated fixtures', () => {
  const results = {};

  beforeAll(async () => {
    const runs = await Promise.all(Object.values(SETTINGS).map(runScript));
    Object.keys(SETTINGS).forEach((name, i) => { results[name] = runs[i]; });
  }, 600000); // ~4 s per child alone (35 pipeline runs each); the headroom is for a loaded CI runner

  test.each(Object.keys(SETTINGS))('%s: every model is linted, with the pinned linter, and parses clean', (setting) => {
    const r = results[setting];
    expect(r.linter).toBe(pinned.linter);
    expect(r.skipped).toEqual(pinned.skipped);
    expect(r.view).toBe(SETTINGS[setting].length ? setting : null);
    expect(r.config).toEqual({ extends: 'bpmnlint:recommended' });
    expect([...r.models, ...r.skipped].sort()).toEqual(MODEL_NAMES);
    expect(r.parseWarnings).toEqual([]);
  });

  test.each(Object.keys(SETTINGS))('%s: the findings are exactly the pinned ones', (setting) => {
    const expected = pinned.findings.filter((e) => e.settings.includes(setting)).map(keyOf);
    const actual = results[setting].findings.map(keyOf);
    const text = new Map(results[setting].findings.map((f) => [keyOf(f), `${keyOf(f)} [${f.category}] ${f.message}`]));
    // Multisets: when a rule reports one element twice, the list has to hold the entry twice.
    const count = (list) => list.reduce((m, k) => m.set(k, (m.get(k) || 0) + 1), new Map());
    const [want, got] = [count(expected), count(actual)];
    const unexpected = [...got].filter(([k, n]) => n > (want.get(k) || 0)).map(([k]) => text.get(k));
    const gone = [...want].filter(([k, n]) => n > (got.get(k) || 0)).map(([k]) => k);
    // New: fix the generator or the fixture, or pin the finding with a class and a reason.
    // Gone: remove the entry (or the setting) from tests/bench/bpmnlint-known-findings.json.
    expect({ 'new findings (not pinned)': unexpected, 'pinned findings that no longer occur': gone })
      .toEqual({ 'new findings (not pinned)': [], 'pinned findings that no longer occur': [] });
  });
});
