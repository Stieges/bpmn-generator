/**
 * Language packs — the word lists a rule set brings for a language.
 *
 * A pack (references/langpack-schema.json) adds words to named lists, removes words from them or
 * replaces a list, and may set the word order of the language. Like the set it belongs to it is
 * untrusted input: bounded before the schema reads it, and named in messages by its label
 * (`<set>/lang/<language>.json`), never by a path.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { langpackSchemaPath, namingDePath, namingEnPath, namingSchemaPath } from './resource-paths.js';
import { quoteForMessage } from './rule-profile.js';
import { REGISTER } from './rule-register.js';
import { RULESET_LIMITS, assertBounds, assertSchema, readJson, refuse } from './ruleset-input.js';

const validPack = new Ajv2020({ allErrors: true, strict: true }).compile(JSON.parse(readFileSync(langpackSchemaPath(), 'utf8')));

/** The keys of naming data that hold something else than words: a pack cannot change them. */
let structured = null;
function structuredKeys() {
  if (structured === null) {
    const { properties } = JSON.parse(readFileSync(namingSchemaPath(), 'utf8'));
    const holdsWords = ({ type, items }) => type === 'array' && (items.type === 'string' || ['#/$defs/Word', '#/$defs/Phrase'].includes(items.$ref));
    structured = new Set(Object.keys(properties).filter((key) => !holdsWords(properties[key])));
  }
  return structured;
}

const CHANGES = ['replace', 'add', 'remove'];

const nameOf = (label) => `language pack ${quoteForMessage(label)}`;

/**
 * Read and check one language pack.
 * @param {string|object} pathOrObject - the file, or the pack itself
 * @param {{ label: string, limits?: object }} options - `label`: how messages name the pack
 * @returns {object} the pack, with `$label` (not enumerable, so no part of what is hashed or copied)
 * @throws {RuleSetRejectedError}
 */
export function readLangpack(pathOrObject, { label, limits = RULESET_LIMITS }) {
  const who = nameOf(label);
  const fromFile = typeof pathOrObject === 'string';
  const pack = fromFile ? readJson(pathOrObject, who, limits.langpackBytes) : pathOrObject;
  if (pack === null || typeof pack !== 'object' || Array.isArray(pack)) refuse(`${who} must be a JSON object`);
  if (!fromFile) assertBounds(pack, who, limits.langpackBytes);
  assertSchema(pack, validPack, who, 'language pack');
  const entries = CHANGES.flatMap((change) => Object.values(pack[change] ?? {})).reduce((n, words) => n + words.length, 0);
  for (const change of CHANGES) {
    const list = Object.keys(pack[change] ?? {}).find((name) => structuredKeys().has(name));
    if (list) refuse(`${who} changes ${list}, which is no word list of the naming data`);
  }
  if (entries > limits.listEntries) refuse(`${who} has more than ${limits.listEntries} list entries`);
  return Object.defineProperty({ ...pack }, '$label', { value: label, enumerable: false });
}

// ─── The word lists ───

/** Language → path function of its naming data file: the one registry line per language. */
export const NAMING_LANGUAGES = Object.freeze({ de: namingDePath, en: namingEnPath });

const isWordList = (value) => Array.isArray(value) && value.every((entry) => typeof entry === 'string');

/** The flat word lists of naming data (`verbs`, `stateWords`, …), without its switches and structured parts. */
export const wordListsOf = (data) => Object.fromEntries(Object.entries(data).filter(([, value]) => isWordList(value)));

const shippedPackCache = new Map();

/** The language packs of the shipped rule sets for a language, lowest set first. Read on first use. */
export function shippedPacks(language) {
  if (!shippedPackCache.has(language)) {
    shippedPackCache.set(language, [...REGISTER.sets].filter(([, { set }]) => set.languages.includes(language)).flatMap(([name, { dir }]) => {
      const file = join(dir, 'lang', `${language}.json`);
      return existsSync(file) ? [readLangpack(file, { label: `${name}/lang/${language}.json` })] : [];
    }));
  }
  return shippedPackCache.get(language);
}

const shipped = new Map();

/**
 * The word lists the generator ships for a language: those of the naming data and of the shipped rule
 * sets. `{}` for a language without any. Read on first use.
 */
export function shippedLists(language) {
  if (!Object.hasOwn(NAMING_LANGUAGES, language)) return overlayLists({}, shippedPacks(language)).lists;
  if (!shipped.has(language)) {
    let data;
    try {
      data = JSON.parse(readFileSync(NAMING_LANGUAGES[language](), 'utf8'));
    } catch (cause) {
      throw new Error('naming data unavailable', { cause }); // no path: the text can reach a response
    }
    shipped.set(language, overlayLists(wordListsOf(data), shippedPacks(language)).lists);
  }
  return shipped.get(language);
}

/** How words are compared: in lower case and in one Unicode form. */
export const wordKey = (word) => word.normalize('NFC').toLowerCase();

/**
 * Lay language packs over word lists, in order; in one pack `replace` comes before `add` before
 * `remove`. Words are compared by `wordKey` and keep their spelling.
 * @param {Record<string, string[]>} base - left as it is
 * @param {object[]} packs - of one language, lowest set first
 * @param {{ lenient?: boolean }} [options] - `lenient`: removing a word the list does not have is
 *   no error; for lists the operator changed (BPMN_NAMING) after the set was checked
 * @returns {{ lists: Record<string, string[]>, wordOrder: string|null }} `wordOrder` of the last pack that sets one
 * @throws {RuleSetRejectedError}
 */
export function overlayLists(base, packs, { lenient = false } = {}) {
  const lists = { ...base };
  const keyed = new Map(); // list → Map(key → word), built for the lists a pack touches
  const words = (list, start = Object.hasOwn(base, list) ? base[list] : []) => {
    if (!keyed.has(list)) keyed.set(list, new Map(start.map((w) => [wordKey(w), w])));
    return keyed.get(list);
  };
  let wordOrder = null;
  for (const pack of packs) {
    for (const [list, entries] of Object.entries(pack.replace ?? {})) {
      keyed.delete(list);
      words(list, entries);
    }
    for (const [list, entries] of Object.entries(pack.add ?? {})) {
      const known = words(list);
      for (const word of entries) if (!known.has(wordKey(word))) known.set(wordKey(word), word);
    }
    for (const [list, entries] of Object.entries(pack.remove ?? {})) {
      const known = words(list);
      for (const word of entries) {
        if (!known.delete(wordKey(word)) && !lenient) refuse(`${nameOf(pack.$label)} removes ${quoteForMessage(word)} from ${list}, which does not contain it`);
      }
    }
    wordOrder = pack.wordOrder ?? wordOrder;
  }
  for (const [list, known] of keyed) lists[list] = [...known.values()];
  return { lists, wordOrder };
}
