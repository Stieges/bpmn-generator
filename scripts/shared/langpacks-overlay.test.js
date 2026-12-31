import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { overlayLists, shippedLists } from './langpacks.js';
import { resolveRuleSet } from './rule-sets.js';
import { resolvedSetOf } from './rule-profile.js';
import { writeSetTree, kx } from '../../tests/support/ruleset-tree.mjs';

const base = { verbs: ['prüfen', 'erfassen'] };
const pack = (over = {}) => ({ language: 'de', version: '1.0', ...over });
const resolved = (files, given = 'kunde-x', opts = {}) => resolvedSetOf(resolveRuleSet(given, { rulesDirs: [writeSetTree(files)], ...opts }));

describe('overlayLists', () => {
  test('add, remove, replace, wordOrder', () => {
    const { lists, wordOrder } = overlayLists(base, [
      pack({ add: { verbs: ['Vormerken'], bibliothekVerben: ['ausleihen'] }, remove: { verbs: ['erfassen'] } }),
      pack({ wordOrder: 'verb-first', replace: { bibliothekVerben: ['zurückgeben'] } })]);
    expect(lists.verbs).toEqual(['prüfen', 'Vormerken']);
    expect(lists.bibliothekVerben).toEqual(['zurückgeben']);
    expect(wordOrder).toBe('verb-first');
    expect(base).toEqual({ verbs: ['prüfen', 'erfassen'] });
  });
  test('removing a missing word is an error', () => {
    expect(() => overlayLists(base, [pack({ remove: { verbs: ['buchen'] }, $label: 'kunde-x/lang/de.json' })]))
      .toThrow('language pack "kunde-x/lang/de.json" removes "buchen" from verbs, which does not contain it');
    for (const list of ['nichtDa', 'constructor']) expect(() => overlayLists(base, [pack({ remove: { [list]: ['x'] }, $label: 'x' })])).toThrow(`removes "x" from ${list}, which does not contain it`);
  });
  test('words are compared in lower case and in one Unicode form; a word added twice stands once', () => {
    expect(overlayLists(base, [pack({ add: { verbs: ['PRÜFEN', 'buchen', 'Buchen'] }, remove: { verbs: ['Pru\u0308fen'] } })]).lists.verbs).toEqual(['erfassen', 'buchen']);
  });
  test('in one pack replace comes first, then add, then remove; the last word order counts', () => {
    const { lists, wordOrder } = overlayLists(base, [pack({ wordOrder: 'verb-first', remove: { verbs: ['c'] }, add: { verbs: ['c', 'b'] }, replace: { verbs: ['a'] } }), pack({ wordOrder: 'verb-last' }), pack()]);
    expect(lists.verbs).toEqual(['a', 'b']);
    expect(wordOrder).toBe('verb-last');
    expect(overlayLists(base, []).wordOrder).toBeNull();
  });
});

describe('the packs of a set', () => {
  test('minimumLangpackVersion is enforced; packs change the fingerprint', () => {
    const tree = (min) => ({ 'kunde-x/set.json': kx({ minimumLangpackVersion: min }), 'kunde-x/lang/de.json': pack({ add: { verbs: ['vormerken'] } }) });
    expect(() => resolved(tree('1.1'))).toThrow('language pack "kunde-x/lang/de.json" has version 1.0, below minimumLangpackVersion 1.1');
    const withPack = resolved(tree('1.0'));
    const without = resolved({ 'kunde-x/set.json': kx({}) });
    expect(withPack.packs.de).toHaveLength(1);
    expect(without.packs).toEqual({});
    expect(withPack.fingerprint).not.toBe(without.fingerprint);
  });
  test('they come in the order of the chain, for the languages of each set only', () => {
    const files = { 'wk/set.json': kx({ set: 'wk', languages: ['de', 'fr'] }), 'wk/lang/de.json': pack({ add: { nouns: ['a'] } }), 'wk/lang/fr.json': pack({ language: 'fr' }), 'wk/lang/en.json': 'not read',
      'kunde-x/set.json': kx({ extends: ['wk'] }), 'kunde-x/lang/de.json': pack({ remove: { nouns: ['a'] } }) };
    const { packs } = resolved(files);
    expect(Object.keys(packs)).toEqual(['de', 'fr']);
    expect(packs.de.map((p) => p.$label)).toEqual(['wk/lang/de.json', 'kunde-x/lang/de.json']);
    expect(overlayLists(shippedLists('de'), packs.de).lists.nouns).toEqual([]);
  });
  test('the same set gives the same fingerprint by name and inline; over HTTP the packs come with it', () => {
    const de = pack({ add: { verbs: ['vormerken'], nouns: ['Medium'] } });
    const byName = resolved({ 'kunde-x/set.json': kx(), 'kunde-x/lang/de.json': de });
    const turned = { add: { nouns: ['Medium'], verbs: ['vormerken'] }, version: '1.0', language: 'de' };
    for (const channel of ['library', 'http']) {
      expect(resolved({ a: '' }, { lang: { de: turned }, ...kx() }, { channel }).fingerprint).toBe(byName.fingerprint);
    }
    expect(resolved({ a: '' }, kx({ lang: { de: pack({ add: { verbs: ['vormerken'], nouns: ['Buch'] } }) } })).fingerprint).not.toBe(byName.fingerprint);
  });
  test('over HTTP the version of a pack is not compared: it came with its set', () => {
    const set = kx({ minimumLangpackVersion: '2.0', lang: { de: pack() } });
    expect(resolved({ a: '' }, set, { channel: 'http' }).packs.de).toHaveLength(1);
    expect(() => resolved({ a: '' }, set)).toThrow('below minimumLangpackVersion 2.0');
  });
  test('a pack that contradicts its set is refused when the set is resolved', () => {
    const inline = (over) => () => resolved({ a: '' }, kx(over), { channel: 'http' });
    expect(inline({ lang: { fr: pack({ language: 'fr' }) } })).toThrow('rule set "kunde-x" brings a language pack for "fr", which its languages do not list');
    expect(inline({ lang: { de: pack({ language: 'en' }) } })).toThrow('language pack "kunde-x/lang/de.json" is for "en", not "de"');
    expect(inline({ lang: { de: pack({ remove: { verbs: ['gibtesnicht'] } }) } })).toThrow('language pack "kunde-x/lang/de.json" removes "gibtesnicht" from verbs, which does not contain it');
    expect(inline({ lang: { de: pack({ replace: { participles: ['x'] } }) } })).toThrow('language pack "kunde-x/lang/de.json" changes participles, which is no word list of the naming data');
    expect(inline({ lang: { de: pack({ add: { verbs: Array(5001).fill('x') } }) } })).toThrow(/more than 5000 list entries/);
    expect(() => resolved({ 'kunde-x/set.json': kx({ lang: { de: pack() } }) })).toThrow('rule set "kunde-x" has a folder; its language packs are the files lang/<language>.json there, not lang in set.json');
  });
  test('a language is a primary tag: no region, no path', () => {
    for (const language of ['de-AT', '../../etc', '', 'DE', 'x'.repeat(50)]) expect(() => resolved({ 'kunde-x/set.json': kx({ languages: [language] }) })).toThrow(/^rule set "kunde-x" does not match the rule set schema: "\/languages\/0"/);
    expect(() => resolved({ 'kunde-x/set.json': kx({ languages: ['de', 'de'] }) })).toThrow(/"\/languages" must NOT have duplicate items/);
  });
  test('a pack outside the folder of its set is refused, through a link too', () => {
    const root = writeSetTree({ 'kunde-x/set.json': kx(), 'evil.json': pack() });
    mkdirSync(join(root, 'kunde-x', 'lang'));
    symlinkSync(join(root, 'evil.json'), join(root, 'kunde-x', 'lang', 'de.json'));
    for (const channel of ['library', 'mcp']) expect(() => resolveRuleSet('kunde-x', { rulesDirs: [root], channel })).toThrow('language pack "kunde-x/lang/de.json" lies outside the set folder');
  });
});

test('shippedLists: the flat word lists of a language, {} for one without data', () => {
  expect(shippedLists('de').verbs).toContain('prüfen');
  expect(shippedLists('de')).not.toHaveProperty('participles');
  expect(shippedLists('de')).not.toHaveProperty('sources');
  expect(shippedLists('fr')).toEqual({});
  expect(shippedLists('constructor')).toEqual({});
});
