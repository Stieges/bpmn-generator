/** The language a rule set checks in, and what its language packs do to the naming rules and hints. */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { runRules, checkLanguage } from './rules.js';
import { runPipeline } from './pipeline.js';
import { validateModel } from './validate.js';
import { namingFor, namingHints } from './naming/index.js';
import { loadLexicon } from './naming/lexicon.js';
import { resolveRuleSet } from '../shared/rule-sets.js';
import { resolvedSetOf } from '../shared/rule-profile.js';
import { writeSetTree, kx } from '../../tests/support/ruleset-tree.mjs';

const chain = (names, language) => ({ id: 'p', ...(language ? { language } : {}),
  nodes: [{ id: 's', type: 'startEvent', name: 'Start' }, ...names.map((name, i) => ({ id: `t${i}`, type: 'task', name })), { id: 'e', type: 'endEvent', name: 'Ende' }],
  edges: ['s', ...names.map((_, i) => `t${i}`)].map((source, i, all) => ({ source, target: all[i + 1] ?? 'e' })) });
const lc = (language) => ({ id: 'p', ...(language ? { language } : {}), nodes: [
  { id: 's', type: 'startEvent', name: 'Vormerkung eingegangen' }, { id: 't', type: 'task', name: 'Medium vormerken' },
  { id: 'e', type: 'endEvent', name: 'Medium reservieren' }], edges: [{ source: 's', target: 't' }, { source: 't', target: 'e' }] });
const set = (s, files = {}) => resolveRuleSet('kunde-x', { rulesDirs: [writeSetTree({ 'kunde-x/set.json': kx(s), ...files })] });
const pack = (language, over = {}) => ({ [`kunde-x/lang/${language}.json`]: { language, version: '1.0', ...over } });
const hints = (model, profile) => { const h = []; runRules(model, profile, undefined, { hints: h }); return h; };
const codes = (list) => list.map((h) => h.code);

afterEach(() => jest.restoreAllMocks());

describe('the check language', () => {
  test('without a set and without a language, M06 stays silent as today', () => {
    expect(runRules(lc(null), null).warnings.filter((w) => w.includes('reservieren'))).toEqual([]);
  });
  test('a one-language set checks in its language', () => {
    expect(runRules(lc(null), set({ languages: ['de'] })).warnings.some((w) => w.includes('reservieren'))).toBe(true);
  });
  test('the language of the model comes first', () => {
    const resolved = resolvedSetOf(set({ languages: ['de'] }));
    expect([checkLanguage(lc('en-GB'), resolved), checkLanguage(lc(null), resolved), checkLanguage(lc(null), null)]).toEqual(['en', 'de', null]);
    expect(checkLanguage(lc(null), resolvedSetOf(set({ languages: ['de', 'en'] })))).toBeNull();
  });
  test('H30: several languages and no model language', () => {
    const found = hints(lc(null), set({ languages: ['de', 'en'] }));
    expect(codes(found)).toEqual(['H30', 'H30']);
    expect(found[0]).toEqual({ code: 'H30', elements: [],
      message: 'The model declares no language, and rule set "kunde-x" has several (de, en): rule M05 is not checked.' });
    expect(hints(lc('de'), set({ languages: ['de', 'en'] }))).toEqual([]);
  });
  test('H31: no data for the check language', () => {
    expect(hints(lc('fr'), set({ languages: ['fr'] })).map((h) => h.message)[0])
      .toBe('Rule set "kunde-x" has no language pack for "fr": rule M05 is not checked.');
  });
  test('a rule that is off gives no hint', () => {
    expect(hints(lc('fr'), set({ languages: ['fr'], off: ['M05'] })).map((h) => h.message)).toEqual([expect.stringContaining('rule M06')]);
    expect(hints(lc('fr'), set({ languages: ['fr'], layers: { style: { enabled: false } } }))).toEqual([]);
  });
});

describe('Review Focus 3: a language with a region', () => {
  test.each(['de', 'de-AT'])('a German set may ask for verb-first; language %s uses the de pack', (language) => {
    const p = set({ languages: ['de'] }, pack('de', { wordOrder: 'verb-first' }));
    const w = runRules(chain(['Vormerken Medium', 'Medium vormerken'], language), p).warnings;
    expect([w.some((x) => x.includes('Vormerken Medium')), w.some((x) => x.includes('"Medium vormerken"'))]).toEqual([false, true]);
  });
  test('fr-CA uses the fr pack; without the pack H31 names "fr"', () => {
    const withPack = set({ languages: ['fr'] }, pack('fr'));
    const without = set({ languages: ['fr'] });
    expect(hints(lc('fr-CA'), withPack).filter((h) => h.code === 'H31')).toEqual([]);
    expect(hints(lc('fr-CA'), without).filter((h) => h.code === 'H31').map((h) => h.message)[0])
      .toBe('Rule set "kunde-x" has no language pack for "fr": rule M05 is not checked.');
  });
});

describe('packs and the naming hints', () => {
  test('H13 and H14 follow the pack and wordOrder like M01', () => {
    const p = set({ languages: ['de'] }, pack('de', { wordOrder: 'verb-first' }));
    const m = chain(['Prüfen Antrag', 'Erfassen Antrag', 'Freigeben Antrag'], 'de');
    expect(runRules(m, p).warnings.filter((w) => w.includes('Antrag'))).toEqual([]);
    const resolved = resolvedSetOf(p);
    expect(codes(namingHints(m, {}, { language: checkLanguage(m, resolved), packs: resolved.packs.de }))).toEqual([]);
    expect(runRules(m, null).warnings.filter((w) => w.includes('Antrag')).length).toBe(3); // verb-last without the pack
  });
  test('a list named like an entry of the lexicon changes no judgement', () => {
    const words = ['x', 'verb-first', 'constructor'];
    const m = chain(['Medium vormerken', 'Vormerken Medium'], 'de');
    const plain = runRules(m, set({ languages: ['de'] })).warnings;
    for (const list of ['shippedOrder', 'constructor', 'toString', 'hasOwnProperty', 'then']) {
      for (const change of ['add', 'replace']) {
        for (const word of words) expect(runRules(m, set({ languages: ['de'] }, pack('de', { [change]: { [list]: [word] } }))).warnings).toEqual(plain);
      }
    }
    expect(loadLexicon('de', { packs: [{ wordOrder: 'verb-first', add: { shippedOrder: ['x'] } }] })).toMatchObject({ wordOrder: 'verb-first', shippedOrder: 'verb-last' });
  });
  test('an entry without a letter or digit says nothing, except for questionMarks', () => {
    const lists = { verbs: ['('], separablePrefixes: ['–', 'zz'], stateWords: ['a ('], questionMarks: ['؟'] };
    const lexicon = loadLexicon('de', { packs: [{ add: lists }] });
    expect([lexicon.verbs.has(''), lexicon.separablePrefixes.includes(''), lexicon.stateWords.has('a')]).toEqual([false, false, false]);
    expect(lexicon.separablePrefixes).toContain('zz');
    expect(lexicon.questionMarks).toEqual(['?', '؟']);
    const m = chain(['Medium xyz'], 'de');
    expect(runRules(m, set({ languages: ['de'] }, pack('de', { add: { separablePrefixes: ['–'], verbs: ['('] } }))).warnings).toEqual(runRules(m, set({ languages: ['de'] })).warnings);
  });
  test('H14: a verb the pack adds is on the list', () => {
    const p = set({ languages: ['en'] }, pack('en', { add: { verbs: ['shelve'] } }));
    const m = chain(['Shelve book'], 'en');
    expect(codes(namingHints(m, {}))).toEqual(['H14']);
    expect(namingHints(m, {}, { language: 'en', packs: resolvedSetOf(p).packs.en })).toEqual([]);
  });
  test('a model without language and a one-language set get the naming hints of the set language', () => {
    const resolved = resolvedSetOf(set({ languages: ['fr'] }));
    expect(codes(namingHints(lc(null), {}, { language: checkLanguage(lc(null), resolved), packs: [] }))).toContain('H12');
    expect(namingHints(lc(null), {})).toEqual([]);
  });
  test('runPipeline gives H12 and, last, H31; the markers and the XML stay with the model', async () => {
    const plain = await runPipeline(lc(null), {});
    const { validation, bpmnXml, svg } = await runPipeline(lc(null), { rules: set({ languages: ['fr'] }) });
    expect(plain.validation.hints).toEqual([]);
    expect(codes(validation.hints)).toEqual(['H12', 'H31', 'H31']);
    expect(svg).toBe(plain.svg);
    expect(bpmnXml.replace(/ (xmlns:bg|bg:rules)="[^"]*"/g, '')).toBe(plain.bpmnXml);
  });
  test('validateModel gives H30 back and prints it on stderr, as the hints of the set', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const result = validateModel(lc(null), null, { rules: kx({ languages: ['de', 'en'] }) });
    expect(warn.mock.calls.flat().filter((l) => l.startsWith('⚠ [H30]'))).toHaveLength(2);
    expect(result.hints.map((h) => h.code)).toEqual(['H30', 'H30']);
  });
});

describe('a pack in the naming strategy', () => {
  const de = (over) => namingFor('de', { packs: [{ language: 'de', version: '1.0', ...over }] });
  test('words are added and removed; the shipped strategy stays as it is', () => {
    const before = namingFor('de');
    expect(before.eventName('Medium ausbuchen')).toBeNull();
    expect(de({ add: { verbs: ['Ausbuchen'] } }).eventName('Medium ausbuchen')).not.toBeNull();
    expect(namingFor('de')).toBe(before);
    expect(namingFor('de', { packs: [] })).toBe(before);
    expect(namingFor('fr', { packs: [{ language: 'fr', version: '1.0', wordOrder: 'verb-first' }] })).toBeNull();
  });
  test('one array of packs gives one strategy', () => {
    const packs = [{ language: 'de', version: '1.0' }];
    expect(namingFor('de', { packs })).toBe(namingFor('de', { packs }));
  });
  test('verb-first in German: the infinitive first, the object after it', () => {
    const { taskName, unlistedFirstWord, examples } = de({ wordOrder: 'verb-first' });
    for (const ok of ['Prüfen Antrag', 'vormerken Medium', '1. Prüfen Antrag', 'Reservieren Raum (extern)', 'Prüfen Konzept', 'Anlegen und Prüfen Konto']) expect([ok, taskName(ok)]).toEqual([ok, null]);
    for (const bad of ['Antrag prüfen', 'Rechnungen prüfen', 'Unterlagen vormerken', 'Prüfen', 'Antrag', 'Antrag Eingang', 'Schritt 3', '']) expect([bad, taskName(bad)]).toEqual([bad, { reason: expect.any(String) }]);
    expect(unlistedFirstWord('Medium Regal')).toBeNull();
    expect(examples.task).toBe('Prüfen Antrag');
  });
  test('the word order is that of tasks: events, containers and messages are judged as before', () => {
    const [before, after] = [namingFor('de'), de({ wordOrder: 'verb-first' })];
    for (const name of ['Medium reservieren', 'Antrag eingegangen', 'Prüfen', 'prüfen', 'Teil 2', 'Rechnung geprüft', 'Prüfen Antrag', 'Rechnung']) {
      for (const judge of ['eventName', 'containerName', 'messageName', 'isQuestion']) expect([name, judge, after[judge](name)]).toEqual([name, judge, before[judge](name)]);
    }
  });
  test('verb-last in English', () => {
    const { taskName, examples } = namingFor('en', { packs: [{ language: 'en', version: '1.0', wordOrder: 'verb-last' }] });
    expect(taskName('Application review')).toBeNull();
    expect(taskName('Review application')).not.toBeNull();
    expect(examples.task).toBe('Application review');
  });
  test('an entry without a letter a word list can compare is no entry', () => {
    const { taskName } = de({ add: { separablePrefixes: ['!!'], verbPhrases: ['- -'], expiryWords: ['…'], stateMarkers: ['?'] } });
    expect(taskName('Antrag prüfen')).toBeNull();
  });
  test('a word the operator removed (BPMN_NAMING) and the pack removes too is no error', () => {
    const root = writeSetTree({ 'naming.json': { languages: { de: { remove: { verbs: ['reservieren'] } } } } });
    const saved = process.env.BPMN_NAMING;
    process.env.BPMN_NAMING = `${root}/naming.json`;
    try {
      expect(() => runRules(lc(null), set({}, pack('de', { remove: { verbs: ['reservieren'] } })))).not.toThrow();
    } finally {
      if (saved === undefined) delete process.env.BPMN_NAMING; else process.env.BPMN_NAMING = saved;
    }
  });
});

test('a set that says nothing about language changes no finding of a model that declares one', () => {
  const model = chain(['Antrag', 'Prüfen Antrag', 'Antrag prüfen'], 'de');
  expect(runRules(model, set({}))).toEqual(runRules(model, null));
});
