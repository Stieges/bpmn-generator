import { readFileSync } from 'node:fs';
import { readLangpack } from './langpacks.js';
import { RuleSetRejectedError } from './rule-sets.js';
import { namingDePath, namingEnPath } from './resource-paths.js';
import { writeSetTree } from '../../tests/support/ruleset-tree.mjs';

const pack = (over = {}) => ({ language: 'de', version: '1.0', ...over });

test('a pack with add, remove and replace passes', () => {
  expect(readLangpack(pack({ add: { verbs: ['vormerken'] }, remove: { verbs: ['prüfen'] } }), { label: 'kunde-x/lang/de.json' }))
    .toMatchObject({ language: 'de' });
});
test('a pack without version, or above the entry limit, is refused', () => {
  expect(() => readLangpack({ language: 'de' }, { label: 'x' })).toThrow(/version/);
  const many = Array.from({ length: 5001 }, (_, i) => `w${i}`);
  expect(readLangpack(pack({ add: { verbs: many.slice(1) } }), { label: 'x' }).add.verbs).toHaveLength(5000);
  expect(() => readLangpack(pack({ add: { verbs: many } }), { label: 'x' })).toThrow(/5000/);
  // The limit counts over all lists.
  const half = many.slice(0, 2501);
  expect(() => readLangpack(pack({ add: { verbs: half }, remove: { nouns: half } }), { label: 'x' })).toThrow('language pack "x" has more than 5000 list entries');
});
test('the language of a pack is a primary subtag, as the set lists it', () => {
  for (const language of ['de-AT', 'DE', 'd', '']) expect(() => readLangpack({ language, version: '1.0' }, { label: 'x' })).toThrow(/^language pack "x" does not match the language pack schema/);
});
test('the shipped naming data carry a version', () => {
  for (const path of [namingDePath(), namingEnPath()]) expect(JSON.parse(readFileSync(path, 'utf8')).version).toBe('4.0.0');
});
test('list names, words and versions are bounded and free of control characters', () => {
  for (const bad of [
    { add: { 'a b': ['x'] } }, { add: JSON.parse('{"__proto__": ["x"]}') }, { add: { verbs: [''] } }, { add: { verbs: ['x'.repeat(81)] } },
    { add: { verbs: ['a\nb'] } }, { add: { verbs: ['a\u202eb'] } }, { version: '1' }, { version: `1.${'0'.repeat(30)}` }, { wordOrder: 'verb-middle' }, { verbs: ['x'] },
  ]) expect(() => readLangpack(pack(bad), { label: 'x' })).toThrow(/^language pack "x" does not match the language pack schema/);
});
test('a pack is read from a file; every refusal names the label, not the path', () => {
  const root = writeSetTree({ 'de.json': pack({ add: { verbs: ['vormerken'] } }), 'big.json': pack({ add: { verbs: ['x'.repeat(131072)] } }), 'text.json': 'no' });
  expect(readLangpack(`${root}/de.json`, { label: 'x' }).add.verbs).toEqual(['vormerken']);
  for (const [file, text] of [['big', 'is larger than 128 KiB'], ['text', 'is not valid JSON at line 1'], ['none', 'cannot be read (ENOENT)']]) {
    let error; try { readLangpack(`${root}/${file}.json`, { label: 'kunde-x/lang/de.json' }); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(RuleSetRejectedError);
    expect(error.message).toContain(`language pack "kunde-x/lang/de.json" ${text}`);
    expect(error.message).not.toContain(root);
  }
  expect(() => readLangpack(pack({ add: { verbs: ['x'.repeat(131072)] } }), { label: 'x' })).toThrow('language pack "x" is larger than 128 KiB');
  for (const given of [null, [], 7]) expect(() => readLangpack(given, { label: 'x' })).toThrow('language pack "x" must be a JSON object');
});
test('the label is carried along, but is no part of the pack', () => {
  const read = readLangpack(pack(), { label: 'kunde-x/lang/de.json' });
  expect(read.$label).toBe('kunde-x/lang/de.json');
  expect(Object.keys(read)).toEqual(['language', 'version']);
});
