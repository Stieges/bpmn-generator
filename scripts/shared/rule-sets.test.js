import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { loadSetChain, findSet, RuleSetRejectedError, RULESET_LIMITS } from './rule-sets.js';
import { ProfileRejectedError } from './rule-profile.js';
import { rulesetsDirPath } from './resource-paths.js';
import { writeSetTree, kx } from '../../tests/support/ruleset-tree.mjs';

const BASE = ['generator-bpmn', 'generator-dmn', 'generator-cross', 'controls'];
const names = (chain) => chain.map((c) => c.set.set);
const W01 = { id: 'KX-W01', title: { de: 'Länge' }, category: 'wording', notation: 'BPMN', layer: 'style', runsIn: 'main',
  severity: 'WARNING', description: { de: 'Höchstens 40 Zeichen.' }, check: { nameLength: { max: 40 } },
  messages: { default: { de: 'Name von {id} ist zu lang.' } },
  tests: [{ element: { type: 'task', name: 'Medium mit sehr langem Namen über vierzig Zeichen' }, expect: 'hit' }, { element: { type: 'task', name: 'Medium prüfen' }, expect: 'ok' }] };
const withRule = (rule, over = {}) => ({ 'kunde-x/set.json': kx({ idPrefix: 'KX', rules: ['rules/KX-W01.json'], ...over }), 'kunde-x/rules/KX-W01.json': rule });
const load = (files, given = 'kunde-x', opts = {}) => loadSetChain(given, { rulesDirs: [writeSetTree(files)], ...opts });

describe('loadSetChain', () => {
  test('base sets first, then extends left to right, the given set last', () => {
    const chain = load({ 'a/set.json': kx({ set: 'a' }), 'b/set.json': kx({ set: 'b', extends: ['a'] }), 'c/set.json': kx({ set: 'c', extends: ['b', 'a'] }) }, 'c');
    expect(names(chain)).toEqual([...BASE, 'a', 'b', 'c']);
    expect(chain.map((c) => c.shipped)).toEqual([true, true, true, true, false, false, false]);
  });
  test('extends: [] still has the base sets; extends on a base set changes nothing', () => {
    expect(names(load({ 'a/set.json': kx({ set: 'a', extends: [] }) }, 'a'))).toEqual([...BASE, 'a']);
    expect(names(load({ 'a/set.json': kx({ set: 'a', extends: ['generator-dmn'] }) }, 'a'))).toEqual([...BASE, 'a']);
    expect(names(loadSetChain('generator-dmn'))).toEqual(BASE);
  });
  test('a cycle, an unknown set and a reserved name are errors', () => {
    const root = writeSetTree({ 'a/set.json': kx({ set: 'a', extends: ['b'] }), 'b/set.json': kx({ set: 'b', extends: ['a'] }), 'me/set.json': kx({ set: 'me', extends: ['me'] }),
      'generator-dmn/set.json': kx({ set: 'generator-dmn' }), 'controls/set.json': kx({ set: 'controls' }) });
    expect(() => loadSetChain('a', { rulesDirs: [root] })).toThrow('extends cycle: a → b → a');
    expect(() => loadSetChain('me', { rulesDirs: [root] })).toThrow('extends cycle: me → me');
    expect(() => loadSetChain('nope', { rulesDirs: [root] })).toThrow(/rule set "nope" not found \(searched: .*\)/);
    for (const name of ['generator-dmn', 'controls']) expect(() => findSet(name, { rulesDirs: [root] })).toThrow(`rule set name "${name}" is reserved for a shipped set; ${join(root, name)} cannot shadow it`);
    expect(() => loadSetChain(kx({ set: 'generator-bpmn' }))).toThrow(/reserved for a shipped set/);
    // By path too, whatever the folder is called.
    const byPath = writeSetTree({ 'controls/set.json': kx({ set: 'controls' }), 'mine/set.json': kx({ set: 'controls' }) });
    for (const folder of ['controls', 'mine']) {
      const path = join(byPath, folder, 'set.json');
      expect(() => loadSetChain(path)).toThrow(`rule set name "controls" is reserved for a shipped set; ${path} cannot shadow it`);
    }
    expect(() => loadSetChain(kx({ extends: ['generator-dmn'] }), { rulesDirs: [root] })).toThrow(/reserved for a shipped set/);
  });
  test('extends nests at most 8 deep', () => {
    const line = (n) => Object.fromEntries(Array.from({ length: n + 1 }, (_, i) => [`s${i}/set.json`, kx({ set: `s${i}`, extends: i < n ? [`s${i + 1}`] : [] })]));
    expect(names(load(line(8), 's0'))).toHaveLength(BASE.length + 9);
    expect(() => load(line(9), 's0')).toThrow('extends of rule set "s0" is deeper than 8');
  });
  test('a path names the file; its sibling folders are searched for extends', () => {
    const root = writeSetTree({ 'a/set.json': kx({ set: 'a' }), 'b/set.json': kx({ set: 'b', extends: ['a'] }) });
    expect(names(loadSetChain(join(root, 'b', 'set.json')))).toEqual([...BASE, 'a', 'b']);
    // the same folder reached as sibling and as search folder is one place, not two
    expect(names(loadSetChain(join(root, 'b', 'set.json'), { rulesDirs: [root, realpathSync(root)] }))).toEqual([...BASE, 'a', 'b']);
    expect(() => loadSetChain(join(root, 'c', 'set.json'))).toThrow(/not found/);
    expect(names(loadSetChain(join(rulesetsDirPath(), 'generator-dmn', 'set.json')))).toEqual(BASE);
  });
  test('the same name in two folders is an error; so is a folder whose set.json names another set', () => {
    const r1 = writeSetTree({ 'a/set.json': kx({ set: 'a' }) }); const r2 = writeSetTree({ 'a/set.json': kx({ set: 'a' }) });
    expect(() => findSet('a', { rulesDirs: [r1, r2] })).toThrow(`rule set "a" is found in two places: ${join(r1, 'a')} and ${join(r2, 'a')}`);
    expect(() => load({ 'a/set.json': kx({ set: 'b' }) }, 'a')).toThrow('the folder of rule set "a" holds the set "b"');
  });
  test('channels: HTTP takes objects extending shipped sets only; MCP takes names only', () => {
    expect(() => loadSetChain(kx({ extends: ['werkzeugkasten'] }), { channel: 'http' })).toThrow('over HTTP, extends may name shipped rule sets only ("werkzeugkasten")');
    expect(names(loadSetChain(kx({ extends: ['generator-bpmn'] }), { channel: 'http' }))).toEqual([...BASE, 'kunde-x']);
    expect(() => loadSetChain('kunde-x', { channel: 'http' })).toThrow('over HTTP, a rule set is an inline object; "kunde-x" is a name');
    for (const given of ['./kunde-x/set.json', '../kunde-x', 'custom/strict', kx()]) {
      expect(() => loadSetChain(given, { channel: 'mcp' })).toThrow('the MCP argument rules is a rule set name, not a path');
    }
    expect(names(load({ 'kunde-x/set.json': kx() }, 'kunde-x', { channel: 'mcp' }))).toEqual([...BASE, 'kunde-x']);
    expect(() => loadSetChain('generator-bpmn', { channel: 'HTTP' })).toThrow('unknown rule set channel "HTTP"');
  });
  test('over HTTP no search folder is ever read', () => {
    const root = writeSetTree({ 'a/set.json': kx({ set: 'a' }) });
    expect(() => loadSetChain(kx({ extends: ['a'] }), { channel: 'http', rulesDirs: [root] })).toThrow(/shipped rule sets only/);
  });
  test('the error is a ProfileRejectedError, so HTTP answers 400 profile_error', () => {
    expect(new RuleSetRejectedError('x')).toBeInstanceOf(ProfileRejectedError);
    expect(new RuleSetRejectedError('x')).toMatchObject({ code: 'PROFILE_REJECTED', name: 'RuleSetRejectedError' });
  });
});

describe('findSet for a view', () => {
  test('finds profiles the way loadNamedRuleProfile does: strict, custom/<name>, rules/ prefix', () => {
    const root = writeSetTree({ 'strict-profile.json': {}, 'custom/x.json': {}, 'a/set.json': kx({ set: 'a' }) });
    expect(findSet('strict', { viewProfileDir: root })).toEqual({ kind: 'profile', path: join(root, 'strict-profile.json') });
    expect(findSet('custom/x', { viewProfileDir: root })).toEqual({ kind: 'profile', path: join(root, 'custom', 'x.json') });
    expect(findSet('rules/strict', { viewProfileDir: root }).kind).toBe('profile');
    expect(findSet('a', { rulesDirs: [root], viewProfileDir: root })).toEqual({ kind: 'set', dir: join(root, 'a') });
    expect(() => findSet('strict', { rulesDirs: [root] })).toThrow(/not found/);
  });
  test('a name that is both a profile and a set is an error', () => {
    const root = writeSetTree({ 'strict-profile.json': {}, 'strict/set.json': kx({ set: 'strict' }) });
    expect(() => findSet('strict', { rulesDirs: [root], viewProfileDir: root })).toThrow(/rule set "strict" is found in two places/);
  });
  test('a profile that is a symlink out of its folder is refused', () => {
    const root = writeSetTree({ 'rules/a.json': {}, 'evil.json': {} });
    symlinkSync(join(root, 'evil.json'), join(root, 'rules', 'strict.json'));
    expect(() => findSet('strict', { viewProfileDir: join(root, 'rules') })).toThrow(RuleSetRejectedError);
  });
});

describe('the rules a set brings', () => {
  test('are read from its folder or taken from the set, each with the name of its set', () => {
    const fromFile = load(withRule(W01)).at(-1).entries;
    expect(fromFile).toEqual([{ ...W01, set: 'kunde-x' }]);
    expect(loadSetChain(kx({ idPrefix: 'KX', rules: [W01] }), { channel: 'http' }).at(-1).entries).toEqual(fromFile);
    expect(() => loadSetChain(kx({ idPrefix: 'KX', rules: ['rules/KX-W01.json'] }))).toThrow('rule set "kunde-x" is given inline and has no folder; "rules/KX-W01.json" must be the rule itself');
  });
  test('no external code; ids carry the prefix', () => {
    expect(() => load(withRule({ ...W01, check: { impl: 'M01' } }))).toThrow('rule set "kunde-x": only the generator brings code checks (rule KX-W01 has check.impl)');
    expect(() => load(withRule({ ...W01, id: 'M01' }))).toThrow('rule set "kunde-x": rule "M01" must start with its idPrefix "KX-"');
    expect(() => load(withRule(W01, { idPrefix: undefined }))).toThrow('rule set "kunde-x" has rules but no idPrefix');
  });
  test('a rule that does not match its schema is refused with its place', () => {
    expect(() => load(withRule({ ...W01, severity: 'FATAL' }))).toThrow(/rule file "rules\/KX-W01\.json" of rule set "kunde-x" does not match the rule schema: "\/severity" must be one of/);
    expect(() => loadSetChain(kx({ idPrefix: 'KX', rules: [{ ...W01, severity: 'FATAL' }] }))).toThrow(/rule 1 of rule set "kunde-x" does not match the rule schema/);
  });
  test('at most 500 rules', () => {
    const rules = Array.from({ length: RULESET_LIMITS.rulesPerSet + 1 }, (_, i) => ({ ...W01, id: `KX-${i}`, tests: [], messages: {} }));
    expect(() => loadSetChain(kx({ idPrefix: 'KX', rules }))).toThrow('rule set "kunde-x" has more than 500 rules');
  });
  test('namePattern: a broken pattern is refused at load; over HTTP every pattern is', () => {
    const rule = (namePattern) => ({ ...W01, check: { namePattern } });
    expect(names(load(withRule(rule({ pattern: '^[A-Z]', flags: 'u' }))))).toContain('kunde-x');
    for (const p of [{ pattern: '(' }, { pattern: 'a', flags: 'ii' }, { pattern: 'a', byLanguage: { de: '[' } }]) {
      expect(() => load(withRule(rule(p)))).toThrow('rule set "kunde-x": rule KX-W01 has a namePattern that is not a valid regular expression');
    }
    expect(() => loadSetChain(kx({ idPrefix: 'KX', rules: [rule({ pattern: '(a+)+$' })] }), { channel: 'http' })).toThrow('over HTTP, a rule cannot use namePattern (rule KX-W01)');
  });
});

describe('a set is untrusted input', () => {
  test('a rule file outside the set folder is refused, also through a symlink', () => {
    const root = writeSetTree({ 'kunde-x/set.json': kx({ idPrefix: 'KX', rules: ['rules/KX-W01.json'] }), 'evil.json': W01 });
    mkdirSync(join(root, 'kunde-x', 'rules'));
    symlinkSync(join(root, 'evil.json'), join(root, 'kunde-x', 'rules', 'KX-W01.json'));
    expect(() => loadSetChain('kunde-x', { rulesDirs: [root] })).toThrow('rule file "rules/KX-W01.json" of rule set "kunde-x" lies outside the set folder');
    for (const path of ['rules/../../evil.json', '../evil.json', join(root, 'evil.json')]) {
      writeFileSync(join(root, 'kunde-x', 'set.json'), JSON.stringify(kx({ idPrefix: 'KX', rules: [path] })));
      expect(() => loadSetChain('kunde-x', { rulesDirs: [root] })).toThrow(RuleSetRejectedError);
    }
  });
  test('a rules folder that is a symlink to a sibling whose name starts alike is outside', () => {
    const root = writeSetTree({ 'kunde-x/set.json': kx({ idPrefix: 'KX', rules: ['rules/KX-W01.json'] }), 'kunde-xy/KX-W01.json': W01 });
    symlinkSync(join(root, 'kunde-xy'), join(root, 'kunde-x', 'rules'));
    expect(() => loadSetChain('kunde-x', { rulesDirs: [root] })).toThrow(/lies outside the set folder/);
  });
  test('a set found by name must lie in its search folder', () => {
    const outside = writeSetTree({ 'kunde-x/set.json': kx() });
    const root = writeSetTree({ 'readme.txt': '' });
    symlinkSync(join(outside, 'kunde-x'), join(root, 'kunde-x'));
    expect(() => loadSetChain('kunde-x', { rulesDirs: [root] })).toThrow(`rule set "kunde-x" points outside ${root}`);
  });
  test('extends names sets, never paths', () => {
    for (const name of ['../a', '/etc', 'a/set.json', '__proto__']) expect(() => load({ 'a/set.json': kx({ set: 'a' }), 'kunde-x/set.json': kx({ extends: [name] }) })).toThrow(/does not match the rule set schema/);
  });
  test('prototype keys are neither set names nor lookups', () => {
    for (const name of ['constructor', 'tostring', '__proto__']) expect(() => loadSetChain(name)).toThrow(`rule set "${name}" not found`);
    expect(() => loadSetChain(JSON.parse(`{"__proto__": {"set": "x"}, "set": "kunde-x", "title": {"de": "x"}, "version": "1", "languages": ["de"]}`))).toThrow(/unknown key "__proto__"/);
    expect({}.set).toBeUndefined();
  });
  test('size and depth are bounded, inline and in files', () => {
    const big = 'x'.repeat(RULESET_LIMITS.fileBytes);
    expect(() => load({ 'kunde-x/set.json': kx({ version: big }) })).toThrow('rule set "kunde-x" is larger than 256 KiB');
    expect(() => loadSetChain(kx({ version: big }))).toThrow('rule set "kunde-x" is larger than 256 KiB');
    expect(() => load(withRule({ ...W01, title: { de: big } }))).toThrow('rule file "rules/KX-W01.json" of rule set "kunde-x" is larger than 256 KiB');
    let deep = 1; for (let i = 0; i < 9; i++) deep = { a: deep };
    expect(() => load({ 'kunde-x/set.json': kx({ params: { P01: deep } }) })).toThrow('rule set "kunde-x" is nested deeper than 8 levels');
    const loop = kx(); loop.params = { P01: loop };
    expect(() => loadSetChain(loop)).toThrow(/nested deeper than 8 levels|larger than/);
  });
  test('what is no set: other types, no JSON, no regular file', () => {
    for (const given of [null, undefined, 7, [kx()], new Map()]) expect(() => loadSetChain(given)).toThrow(RuleSetRejectedError);
    expect(() => loadSetChain(kx({ params: { P01: { threshold: () => 1 } } }))).toThrow('rule set "kunde-x" holds a value that is no JSON');
    expect(() => load({ 'kunde-x/set.json': '{ "secret" ' })).toThrow(/^rule set "kunde-x" is not valid JSON at line 1, column \d+$/);
    const root = writeSetTree({ 'readme.txt': '' });
    mkdirSync(join(root, 'kunde-x'));
    execFileSync('mkfifo', [join(root, 'kunde-x', 'set.json')]);
    expect(() => loadSetChain('kunde-x', { rulesDirs: [root] })).toThrow('rule set "kunde-x" is not a regular file');
  });
  test("the caller's object is copied, not kept", () => {
    const given = kx({ params: { P01: { threshold: 40 } } });
    const top = loadSetChain(given).at(-1).set;
    given.params.P01.threshold = 1;
    expect(top.params.P01.threshold).toBe(40);
  });
});

test('a name from a view without rules/ (an npm install): the refusal says that profiles need a checkout', () => {
  const note = 'named rule profiles need a repository checkout; pass none or use the CLI with a file';
  for (const name of ['strict', 'custom/team']) {
    expect(() => findSet(name, { viewProfileDir: null, showPaths: false })).toThrow(new RuleSetRejectedError(`rule profile or rule set "${name}" not found; ${note}`));
    expect(() => findSet(name, { viewProfileDir: null })).toThrow(`(searched: ${rulesetsDirPath()}); ${note}`);
  }
  // Without a view there is no profile to look for.
  expect(() => findSet('strict', { showPaths: false })).toThrow(new RuleSetRejectedError('rule set "strict" not found'));
});

test('dirname of the shipped sets is where findSet finds them', () => {
  expect(dirname(findSet('generator-cross').dir)).toBe(rulesetsDirPath());
});
