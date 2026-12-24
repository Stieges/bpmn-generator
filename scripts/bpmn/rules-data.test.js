/** The data rules of a rule set in runRules: findings, language, markers, and how much they may say. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runRules } from './rules.js';
import { generateDiagramSet, runPipeline } from './pipeline.js';
import { validateModel } from './validate.js';
import { orchestrate } from '../orchestrator.js';
import { resolveRuleSet } from '../shared/rule-sets.js';
import { writeSetTree, kx } from '../../tests/support/ruleset-tree.mjs';

const W01 = { id: 'BIB-W01', title: { de: 'Verb am Ende' }, category: 'wording', notation: 'BPMN', layer: 'style', runsIn: 'main', severity: 'WARNING',
  description: { de: 'Aufgaben enden mit einem Bibliotheksverb.' }, appliesTo: ['task', 'userTask'],
  check: { nameEndsWith: { list: 'bibliothekVerben' } }, messages: { default: { de: 'Aufgabe „{name}“ endet nicht mit einem Bibliotheksverb.' } },
  tests: [{ element: { type: 'task', name: 'Medium vorgemerkt' }, language: 'de', expect: 'hit' }, { element: { type: 'task', name: 'Medium vormerken' }, language: 'de', expect: 'ok' }] };
const files = { 'bibliothek/set.json': kx({ set: 'bibliothek', idPrefix: 'BIB', rules: ['rules/BIB-W01.json'] }),
  'bibliothek/rules/BIB-W01.json': W01, 'bibliothek/lang/de.json': { language: 'de', version: '1.0', add: { bibliothekVerben: ['vormerken', 'ausleihen'] } } };
const lc = { pools: [{ id: 'P', name: 'Ausleihe', nodes: [{ id: 't1', type: 'task', name: 'Medium vorgemerkt' }, { id: 't2', type: 'task', name: 'Medium ausleihen' }], edges: [] }] };

/** An inline set with these rules; each gets what the schema asks for. */
const inline = (rules, over = {}) => resolveRuleSet(kx({ set: 'bibliothek', idPrefix: 'BIB', ...over, rules: rules.map((r) => ({ ...W01, appliesTo: undefined, ...r })) }));
const required = { check: { nameRequired: true }, messages: { default: { de: '{id} ohne Namen' } },
  tests: [{ element: { type: 'task' }, expect: 'hit' }, { element: { type: 'task', name: 'a' }, expect: 'ok' }] };
const run = (model, profile, options) => runRules(model, profile, undefined, { withFindings: true, ...options });
const own = (r) => r.findings.filter((f) => f.code.startsWith('BIB-'));

afterEach(() => { delete process.env.BPMN_NAMING; });

test('a data rule reports per element, with the pool prefix and its code', () => {
  const r = run(lc, resolveRuleSet('bibliothek', { rulesDirs: [writeSetTree(files)] }));
  expect(r.warnings).toContain('[Ausleihe] Aufgabe „Medium vorgemerkt“ endet nicht mit einem Bibliotheksverb.');
  expect(r.findings).toContainEqual({ code: 'BIB-W01', severity: 'WARNING', message: '[Ausleihe] Aufgabe „Medium vorgemerkt“ endet nicht mit einem Bibliotheksverb.' });
  expect(own(r)).toHaveLength(1); // S04 names the other task too, because nothing is connected
});
test('a failing self-test refuses the set', () => {
  const broken = { ...files, 'bibliothek/rules/BIB-W01.json': { ...W01, tests: [W01.tests[0], { ...W01.tests[1], expect: 'hit' }] } };
  expect(() => resolveRuleSet('bibliothek', { rulesDirs: [writeSetTree(broken)] })).toThrow('rule set "bibliothek": rule BIB-W01: test 2 expects hit, got ok');
});
test('over HTTP, namePattern is refused', () => {
  const set = { ...kx({ set: 'bibliothek', idPrefix: 'BIB' }), rules: [{ ...W01, check: { namePattern: { pattern: '^[A-Z]' } } }] };
  expect(() => resolveRuleSet(set, { channel: 'http' })).toThrow('over HTTP, a rule cannot use namePattern (rule BIB-W01)');
});

describe('what is looked at', () => {
  const nested = { id: 'p', nodes: [{ id: 'sub', type: 'subProcess', name: 'S', nodes: [{ id: 'inner', type: 'task' }], edges: [] }, { id: 'g', type: 'exclusiveGateway' }], edges: [] };
  test('elements at every level, filtered by appliesTo; no prefix without pools', () => {
    expect(own(run(nested, inline([required]))).map((f) => f.message)).toEqual(['inner ohne Namen', 'g ohne Namen']);
    expect(own(run(nested, inline([{ ...required, appliesTo: ['task'] }]))).map((f) => f.message)).toEqual(['inner ohne Namen']);
  });
  test('switches, severity and parameters of the set', () => {
    const params = { grenze: { type: 'integer', default: 5, description: { de: 'x' } } };
    const rule = { ...required, params, messages: { default: { de: '{id}: {param.grenze}' } } };
    expect(own(run(nested, inline([rule], { severity: { 'BIB-W01': 'ERROR' }, params: { 'BIB-W01': { grenze: 7 } } })))[1]).toEqual({ code: 'BIB-W01', severity: 'ERROR', message: 'g: 7' });
    expect(own(run(nested, inline([rule])))[1].message).toBe('g: 5');
    expect(own(run(nested, inline([rule], { off: ['BIB-W01'] })))).toEqual([]);
    expect(own(run(nested, inline([rule], { layers: { style: { enabled: false } } })))).toEqual([]);
  });
  test('the marker of an event as the XML has it, and that it was read from the name', async () => {
    const rule = { check: { elementsAllowed: { eventMarkers: ['message'] } }, messages: { default: { de: '{id} gesetzt' }, markerFromName: { de: '{id} aus dem Namen' } },
      tests: [{ element: { type: 'endEvent', marker: 'timer' }, expect: 'hit' }, { element: { type: 'endEvent' }, expect: 'ok' }] };
    const model = { id: 'p', nodes: [{ id: 's', type: 'startEvent', name: 'Start' }, { id: 'c', type: 'intermediateCatchEvent', name: 'Frist abgelaufen' },
      { id: 'd', type: 'intermediateCatchEvent', name: 'Frist', marker: 'timer' }, { id: 'n', type: 'endEvent', name: 'Timer', marker: 'none' }],
    edges: [{ source: 's', target: 'c' }, { source: 'c', target: 'd' }, { source: 'd', target: 'n' }] };
    const expected = ['c aus dem Namen', 'd gesetzt'];
    for (const language of [undefined, 'de']) {
      const m = { ...model, ...(language && { language }) };
      expect(own(run(m, inline([rule]))).map((f) => f.message)).toEqual(expected);
      const { validation, bpmnXml } = await runPipeline(m, { rules: inline([rule]) });
      expect(validation.warnings.filter((w) => expected.includes(w))).toEqual(expected);
      expect(bpmnXml.match(/timerEventDefinition/g)).toHaveLength(2);
    }
  });
});

describe('the language', () => {
  const words = (over = {}) => inline([W01], { lang: { de: files['bibliothek/lang/de.json'] }, ...over });
  const hintsOf = (model, profile) => { const hints = []; const r = run(model, profile, { hints }); return [own(r).length, hints.filter((h) => h.message.includes('BIB-')).map((h) => `${h.code} ${h.message}`)]; };
  test('H30 and H31 as for the naming rules', () => {
    expect(hintsOf(lc, words())).toEqual([1, []]);
    expect(hintsOf(lc, words({ languages: ['de', 'en'] }))).toEqual([0, ['H30 The model declares no language, and rule set "bibliothek" has several (de, en): rule BIB-W01 is not checked.']]);
    expect(hintsOf({ ...lc, language: 'fr' }, words())).toEqual([0, ['H31 Rule set "bibliothek" has no language pack for "fr": rule BIB-W01 is not checked.']]);
  });
  test('H31 for a language whose word lists lack the list', () => {
    expect(hintsOf({ ...lc, language: 'en-GB' }, words())).toEqual([0, ['H31 Rule set "bibliothek" has no word list "bibliothekVerben" for "en": rule BIB-W01 is not checked.']]);
  });
  // A pattern needs no word list, so a language without a pack is no obstacle: the pattern of that
  // language, else the general one. With no language to go by (H30) it does not run, as before.
  test('a pattern rule with byLanguage runs for a language without a pack; a word rule beside it does not', () => {
    const pattern = { id: 'BIB-W02', check: { namePattern: { pattern: '^Buch ', byLanguage: { de: '^Medium ausleihen$', it: '^Medium ' } } },
      messages: { default: { de: '{id} passt nicht' } },
      tests: [{ element: { type: 'task', name: 'Medium vorgemerkt' }, language: 'de', expect: 'hit' }, { element: { type: 'task', name: 'Medium ausleihen' }, language: 'de', expect: 'ok' }] };
    const both = (over) => inline([W01, pattern], { lang: { de: files['bibliothek/lang/de.json'] }, ...over });
    const of = (model, profile) => { const hints = []; const r = run(model, profile, { hints }); return [own(r).map((f) => f.code), hints.map((h) => `${h.code} ${h.message}`).filter((m) => m.includes('BIB-'))]; };
    const noPack = (language) => `H31 Rule set "bibliothek" has no language pack for "${language}": rule BIB-W01 is not checked.`;
    expect(of({ ...lc, language: 'de' }, both())).toEqual([['BIB-W01', 'BIB-W02'], []]);
    expect(of({ ...lc, language: 'fr' }, both())).toEqual([['BIB-W02', 'BIB-W02'], [noPack('fr')]]);
    expect(of({ ...lc, language: 'it-CH' }, both())).toEqual([[], [noPack('it')]]);
    expect(of(lc, both({ languages: ['de', 'en'] }))[1]).toEqual(['BIB-W01', 'BIB-W02'].map((id) =>
      `H30 The model declares no language, and rule set "bibliothek" has several (de, en): rule ${id} is not checked.`));
  });
  test('a rule that depends on no language runs in every one', () => {
    expect(hintsOf({ pools: [{ id: 'P', nodes: [{ id: 't', type: 'task' }] }], language: 'fr' }, inline([required]))).toEqual([1, []]);
  });
  test('a language of its own needs no naming data', () => {
    const fr = { ...W01, messages: { default: { fr: '« {name} »' } }, tests: W01.tests.map((t) => ({ ...t, language: undefined, element: { type: 'task', name: t.expect === 'ok' ? 'Livre réserver' : 'Livre' } })) };
    const profile = inline([fr], { languages: ['fr'], lang: { fr: { language: 'fr', version: '1.0', add: { bibliothekVerben: ['Réserver'] } } } });
    expect(own(run({ ...lc, language: 'fr-CA' }, profile)).map((f) => f.message)).toEqual(['[Ausleihe] « Medium vorgemerkt »', '[Ausleihe] « Medium ausleihen »']);
  });
  test('the words the operator adds through BPMN_NAMING count', () => {
    const rule = { ...W01, check: { nameEndsWith: { list: 'verbs' } }, tests: [{ element: { type: 'task', name: 'Medium' }, expect: 'hit' }, { element: { type: 'task', name: 'Medium prüfen' }, expect: 'ok' }] };
    const model = { id: 'p', nodes: [{ id: 't', type: 'task', name: 'Medium xyzen' }], edges: [] };
    expect(own(run(model, inline([rule])))).toHaveLength(1);
    const file = join(writeSetTree({}), 'naming.json');
    writeFileSync(file, JSON.stringify({ languages: { de: { add: { verbs: ['xyzen'] } } } }));
    process.env.BPMN_NAMING = file;
    expect(own(run(model, inline([rule])))).toEqual([]);
  });
});

describe('how much the rules of a set may say', () => {
  const many = (n) => ({ pools: [{ id: 'P', name: 'x'.repeat(5000), nodes: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, type: 'task', name: '' })), edges: [] }] });
  const flat = (n) => ({ id: 'p', nodes: many(n).pools[0].nodes, edges: [] }); // no pool, no prefix
  test('per rule the first 200 findings are written out, the rest counted with the same severity', () => {
    const r = run(many(500), inline([required], { severity: { 'BIB-W01': 'ERROR' } }));
    expect(own(r)).toHaveLength(201);
    expect(own(r).at(-1)).toEqual({ code: 'BIB-W01', severity: 'ERROR', message: 'Rule BIB-W01: 300 more findings are not listed.' });
    expect(r.errors.at(-1)).toBe(own(r).at(-1).message);
    expect(own(r)[0].message.length).toBeLessThan(250);
  });
  test('one more finding reads as one', () => {
    expect(own(run(many(201), inline([required]))).at(-1).message).toBe('Rule BIB-W01: 1 more finding is not listed.');
  });
  test('all rules together keep to a budget, and every rule still has its verdict', () => {
    const long = { ...required, messages: { default: { de: 'x'.repeat(500) } } };
    const rules = Array.from({ length: 50 }, (_, i) => ({ ...long, id: `BIB-${i}` }));
    const found = own(run(many(300), inline(rules)));
    expect(new Set(found.map((f) => f.code)).size).toBe(50);
    expect(found.reduce((n, f) => n + f.message.length, 0)).toBeLessThan(140 * 1024);
    expect(found.at(-1).message).toBe('Rule BIB-49: 299 more findings are not listed.');
  });
  test('every rule with a hit writes out at least one finding', () => {
    const rules = Array.from({ length: 50 }, (_, i) => ({ ...required, messages: { default: { de: 'x'.repeat(500) } }, id: `BIB-${i}` }));
    const found = own(run(many(300), inline(rules)));
    const listed = found.filter((f) => f.message.includes('x'.repeat(500)));
    expect(new Set(listed.map((f) => f.code)).size).toBe(50);
    expect(own(run(many(1), inline(rules)))).toHaveLength(50); // nothing to count, no line for it
  });
  test('with the budget spent, the first finding of a rule is cut; the rules with ERROR come before that', () => {
    const nameLength = { nameLength: { max: 1 } };
    const tests = [{ element: { type: 'task', name: 'ab' }, expect: 'hit' }, { element: { type: 'task', name: 'a' }, expect: 'ok' }];
    const rules = Array.from({ length: 400 }, (_, i) => ({ ...required, id: `BIB-${i}`, severity: i === 399 ? 'ERROR' : 'WARNING', check: nameLength, tests, messages: { default: { de: '{name}'.repeat(5) } } }));
    const model = { id: 'p', nodes: [{ id: 't', type: 'task', name: 'y'.repeat(300) }], edges: [] };
    const found = own(run(model, inline(rules)));
    expect(found.map((f) => f.code)).toEqual(rules.map((r) => r.id));
    expect(found[399].message.length).toBeGreaterThan(900);
    expect(found[398].message).toBe(`${'y'.repeat(200)}…`);
    expect(found.reduce((n, f) => n + f.message.length, 0)).toBeLessThan(128 * 1024 + 400 * 201);
  });
  test('with the budget spent, a long pool name gives way before the text of the rule', () => {
    const rules = Array.from({ length: 250 }, (_, i) => ({ ...required, id: `BIB-${i}`, messages: { default: { de: `Regel ${i}: ${'z'.repeat(480)}` } } }));
    const pool = (name) => ({ pools: [{ id: 'P', name, nodes: [{ id: 't', type: 'task', name: '' }], edges: [] }] });
    const last = own(run(pool('x'.repeat(5000)), inline(rules))).at(-1).message;
    expect(last.startsWith(`[${'x'.repeat(59)}…] Regel 249: zzz`)).toBe(true);
    expect(last.length).toBeLessThanOrEqual(201);
    expect(own(run(pool('Bibliothek'), inline(rules))).at(-1).message.startsWith('[Bibliothek] Regel 249: zzz')).toBe(true);
  });
  test('the budget serves ERROR, then WARNING, then INFO; the findings stay in the order of the set', () => {
    const rules = ['INFO', 'INFO', 'INFO', 'INFO', 'WARNING', 'WARNING', 'ERROR', 'ERROR'].map((severity, i) => ({ ...required, id: `BIB-${i}`, severity, messages: { default: { de: 'x'.repeat(500) } } }));
    const found = own(run(flat(300), inline(rules)));
    const listed = Object.fromEntries(rules.map(({ id }) => [id, found.filter((f) => f.code === id && !f.message.startsWith('Rule ')).length]));
    expect(listed).toEqual({ ...Object.fromEntries(rules.map(({ id }) => [id, 1])), 'BIB-6': 200, 'BIB-7': expect.any(Number) });
    expect(listed['BIB-7']).toBeGreaterThan(20);
    expect([...new Set(found.map((f) => f.code))]).toEqual(rules.map((r) => r.id));
  });
  test('the severity the set gives counts for the budget', () => {
    const rules = [0, 1, 2].map((i) => ({ ...required, id: `BIB-${i}`, messages: { default: { de: 'x'.repeat(500) } } }));
    const found = own(run(flat(300), inline(rules, { severity: { 'BIB-0': 'INFO', 'BIB-2': 'ERROR' } })));
    const listed = rules.map(({ id }) => found.filter((f) => f.code === id && !f.message.startsWith('Rule ')).length);
    expect(listed[2]).toBeGreaterThan(listed[1]);
    expect(listed[1]).toBeGreaterThan(listed[0]);
    expect(listed[0]).toBe(1);
  });
  test('what a finding costs besides its text counts: short messages are not free', () => {
    const rules = Array.from({ length: 50 }, (_, i) => ({ ...required, id: `BIB-${i}`, messages: { default: { de: 'x' } } }));
    const written = own(run(flat(200), inline(rules))).filter((f) => f.message === 'x').length;
    expect(written).toBeGreaterThan(3000);
    expect(written).toBeLessThan(3300); // 128 KiB / (1 + 40)
  });
});

describe('messageLanguage', () => {
  const en = { ...files, 'bibliothek/rules/BIB-W01.json': { ...W01, messages: { default: { ...W01.messages.default, en: 'Task "{name}" does not end with a library verb.' } } } };
  const p = resolveRuleSet('bibliothek', { rulesDirs: [writeSetTree(en)] });
  const ENGLISH = '[Ausleihe] Task "Medium vorgemerkt" does not end with a library verb.';
  const connected = { pools: [{ id: 'P', name: 'Ausleihe', nodes: [{ id: 's', type: 'startEvent', name: 'Start' }, ...lc.pools[0].nodes, { id: 'e', type: 'endEvent', name: 'Ende' }],
    edges: [{ source: 's', target: 't1' }, { source: 't1', target: 't2' }, { source: 't2', target: 'e' }] }] };

  test('picks the template language; code rules keep their text', () => {
    const asked = runRules(lc, p, undefined, { messageLanguage: 'en' }).warnings;
    expect(asked).toContain(ENGLISH);
    expect(asked.filter((w) => !w.includes('library verb'))).toEqual(runRules(lc, p).warnings.filter((w) => !w.includes('Bibliotheksverb')));
    expect(runRules(lc, p, undefined, { messageLanguage: 'en-GB' }).warnings).toContain(ENGLISH);
    expect(runRules(lc, p, undefined, { messageLanguage: 'fr' }).warnings).toEqual(runRules(lc, p).warnings);
    expect(runRules(lc, null, undefined, { messageLanguage: 'en' })).toEqual(runRules(lc, null));
  });
  test('the tag is taken apart once per run, however many messages there are', () => {
    const messageLanguage = 'fr-CA-quebec';
    const model = { id: 'p', nodes: Array.from({ length: 150 }, (_, i) => ({ id: `t${i}`, type: 'task' })), edges: [] };
    const split = jest.spyOn(String.prototype, 'split');
    try {
      const found = own(run(model, inline([required, { ...required, id: 'BIB-W02' }]), { messageLanguage }));
      expect(found).toHaveLength(300);
      expect(split.mock.contexts.filter((text) => String(text) === messageLanguage)).toHaveLength(1);
    } finally { split.mockRestore(); }
  });
  test('through the library: runPipeline, drill-down, validateModel and orchestrate', async () => {
    const options = { rules: p, messageLanguage: 'en' };
    expect((await runPipeline(connected, options)).validation.warnings).toContain(ENGLISH);
    expect((await generateDiagramSet(connected, options)).parent.validation.warnings).toContain(ENGLISH);
    expect(validateModel(connected, null, options).warnings).toContain(ENGLISH);
    const { validation, compliance } = await orchestrate(connected, options);
    expect([validation.warnings.includes(ENGLISH), compliance.warnings.includes(ENGLISH)]).toEqual([true, true]);
  });
  test.each(['', 'EN', 'englisch', `de${'-abcdefgh'.repeat(4)}`, 7, {}])('a value that is no language tag is a TypeError: %j', async (messageLanguage) => {
    const text = 'messageLanguage must be a language tag such as "de" or "en-GB"';
    expect(() => runRules(lc, null, undefined, { messageLanguage })).toThrow(new TypeError(text));
    expect(() => validateModel(lc, null, { messageLanguage })).toThrow(text);
    await expect(runPipeline(lc, { messageLanguage })).rejects.toThrow(text);
    await expect(orchestrate(lc, { messageLanguage })).rejects.toThrow(text);
  });
});
