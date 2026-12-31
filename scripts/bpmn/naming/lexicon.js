/**
 * Reader for the naming data files (`references/naming/<language>.json`).
 *
 * The schema is read and the validator compiled on the FIRST call, never at import: the rule
 * engine imports this module, and a model without `language` must read no naming file.
 */

import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { namingSchemaPath } from '../../shared/resource-paths.js';
import { readBoundedJsonText, ProfileRejectedError } from '../../shared/rule-profile.js';
import { NAMING_LANGUAGES, overlayLists, shippedPacks, wordListsOf } from '../../shared/langpacks.js';
import { foldWord } from './tokens.js';

export { namingSchemaPath, NAMING_LANGUAGES };

/** The one text a client may see of a naming data failure: the message names a server path. */
export const NAMING_DATA_PUBLIC_MESSAGE = 'naming data unavailable';

/** Naming data that cannot be read or does not match the naming schema. */
export class NamingDataError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NamingDataError';
    this.code = 'NAMING_DATA';
    this.publicMessage = NAMING_DATA_PUBLIC_MESSAGE; // path-free: for responses and results
  }
}

let validate = null;
let validateOverlay = null;
function compileSchema() {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const schema = JSON.parse(readFileSync(namingSchemaPath(), 'utf8'));
  validate = ajv.compile(schema);
  validateOverlay = ajv.compile({ $schema: schema.$schema, $defs: schema.$defs, $ref: '#/$defs/Overlay' });
}
function validator() {
  if (validate === null) compileSchema();
  return validate;
}
function overlayValidator() {
  if (validateOverlay === null) compileSchema();
  return validateOverlay;
}

const byLengthDesc = (a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0);
const foldedSet = (list) => new Set((list ?? []).map(foldWord));
const foldedPrefixes = (list) => (list ?? []).map(foldWord).sort(byLengthDesc);
const failure = (path, reason) => new NamingDataError(`naming data "${path}" ${reason}`);

function describeFirstError(errors) {
  const e = errors[0];
  return `${e.instancePath || '/'} ${e.message}`;
}

/** Reads and validates one naming data file, unfolded. Throws `NamingDataError`. */
function readData(path) {
  let data;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw failure(path, `cannot be read: ${e.message}`);
  }
  let check;
  try {
    check = validator();
  } catch (e) {
    throw failure(path, `cannot be validated: ${e.message}`);
  }
  if (!check(data)) {
    throw failure(path, `does not match the naming schema: ${describeFirstError(check.errors)}`);
  }
  return data;
}

/** `shippedOrder`: the word order before the packs; an argument, because a pack names lists of `data` as it likes. */
function buildLexicon(data, shippedOrder = data.wordOrder) {
  const lexicon = {
    language: data.language,
    wordOrder: data.wordOrder,
    shippedOrder,
    verbs: foldedSet(data.verbs),
    nounVerbHomographs: foldedSet(data.nounVerbHomographs),
    stateWords: foldedSet(data.stateWords),
    stateMarkers: foldedSet(data.stateMarkers),
    participleHomographs: foldedSet(data.participleHomographs),
    geInfinitives: foldedSet(data.geInfinitives),
    adjectiveStoplist: foldedSet(data.adjectiveStoplist),
    conjunctions: foldedSet(data.conjunctions),
    nonVerbStarters: foldedSet(data.nonVerbStarters),
    nounStarters: foldedSet(data.nounStarters),
    auxiliaries: foldedSet(data.auxiliaries),
    messageNouns: foldedSet(data.messageNouns),
    instructionVerbs: foldedSet(data.instructionVerbs),
    participles: {
      suffix: data.participles.suffix,
      irregular: foldedSet(data.participles.irregular),
      exceptions: foldedSet(data.participles.exceptions),
    },
    verbPhrases: (data.verbPhrases ?? []).map((p) => p.split(' ').map(foldWord)),
    verbPrefixes: foldedPrefixes(data.verbPrefixes),
    separablePrefixes: foldedPrefixes(data.separablePrefixes),
    inseparablePrefixes: foldedPrefixes(data.inseparablePrefixes),
    infinitiveSuffixes: (data.infinitiveSuffixes ?? []).map((s) => (s.exceptions
      ? { suffix: s.suffix, minLength: s.minLength, exceptions: foldedSet(s.exceptions) }
      : { suffix: s.suffix, minLength: s.minLength })),
    eventMarkers: Object.fromEntries(Object.entries(data.eventMarkers).map(([k, v]) => [k, v.map(foldWord)])),
    nounsCapitalized: data.nounsCapitalized,
    compoundMarkers: data.compoundMarkers,
    compoundExceptions: (data.compoundExceptions ?? []).map(foldWord),
    durationKeywords: (data.durationKeywords ?? []).map(foldWord),
    expiryWords: (data.expiryWords ?? []).map(foldWord),
    questionMarks: data.questionMarks,
    examples: data.examples,
    sources: data.sources,
  };
  return Object.freeze(lexicon);
}

/** Reads, validates and folds one naming data file. Throws `NamingDataError`. */
export function readLexiconFile(path) {
  return buildLexicon(readData(path));
}

const loaded = new Map(); // language and overlay path → { data, lexicon }

const phraseKey = (w) => w.split(' ').map(foldWord).join(' ');
const wordKey = (list, w) => (list === 'verbPhrases' ? phraseKey(w) : foldWord(w));

/** Reads and validates a BPMN_NAMING overlay. Every failure is a `NamingDataError` naming the path. */
function readOverlay(path) {
  let text;
  try {
    text = readBoundedJsonText(path, { label: 'naming overlay', name: path });
  } catch (e) {
    if (e instanceof ProfileRejectedError) throw failure(path, `cannot be used as a naming overlay: ${e.message}`);
    throw failure(path, `cannot be read: ${e.message}`);
  }
  let overlay;
  try {
    overlay = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw failure(path, `is not valid JSON: ${e.message}`);
  }
  let check;
  try {
    check = overlayValidator();
  } catch (e) {
    throw failure(path, `cannot be validated: ${e.message}`);
  }
  if (!check(overlay)) {
    throw failure(path, `does not match the naming overlay schema: ${describeFirstError(check.errors)}`);
  }
  for (const language of Object.keys(overlay.languages)) {
    if (!Object.hasOwn(NAMING_LANGUAGES, language)) {
      throw failure(path, `names language "${language}", for which no naming data ships`);
    }
  }
  return overlay;
}

/** The data with the overlay's words of its language added, then removed (compared folded). */
function applyOverlay(data, languageOverlay) {
  if (!languageOverlay) return data;
  const out = { ...data };
  const lists = new Set([
    ...Object.keys(languageOverlay.add ?? {}), ...Object.keys(languageOverlay.remove ?? {}),
  ]);
  for (const list of lists) {
    const seen = new Set();
    let words = [];
    for (const w of [...(data[list] ?? []), ...(languageOverlay.add?.[list] ?? [])]) {
      const k = wordKey(list, w);
      if (!seen.has(k)) { seen.add(k); words.push(w); }
    }
    const drop = new Set((languageOverlay.remove?.[list] ?? []).map((w) => wordKey(list, w)));
    words = words.filter((w) => !drop.has(wordKey(list, w)));
    out[list] = words;
  }
  return out;
}

/** The task example of the naming data in the other word order: "Antrag prüfen" ↔ "Prüfen Antrag". */
function turnedExample(task, nounsCapitalized) {
  const words = task.split(' ').reverse();
  if (!nounsCapitalized) words.push(words.pop().toLowerCase());
  return words.join(' ').replace(/^./u, (first) => first.toUpperCase());
}

/**
 * The data with language packs laid over them. An entry without a character the lists compare
 * (`foldWord`) says nothing and would match everything as a prefix: it is dropped.
 */
function withPacks(data, packs) {
  const { lists, wordOrder } = overlayLists(wordListsOf(data), packs, { lenient: true });
  const says = (list) => (entry) => list === 'questionMarks' || entry.split(' ').every((w) => foldWord(w) !== '');
  const out = { ...data };
  for (const [list, words] of Object.entries(lists)) out[list] = words.filter(says(list));
  if (wordOrder === null || wordOrder === data.wordOrder) return out;
  const examples = { ...data.examples, task: turnedExample(data.examples.task, data.nounsCapitalized) };
  return { ...out, wordOrder, examples };
}

function loadData(language, overlayPath) {
  if (!Object.hasOwn(NAMING_LANGUAGES, language)) {
    throw new NamingDataError(`no naming data for language "${language}"`);
  }
  const key = `${language}\0${overlayPath ?? ''}`;
  if (!loaded.has(key)) {
    const shipped = readData(NAMING_LANGUAGES[language]());
    const overlay = overlayPath === null ? null : readOverlay(overlayPath);
    const data = applyOverlay(shipped, overlay?.languages[language]);
    loaded.set(key, { data, lexicon: buildLexicon(data) });
  }
  return loaded.get(key);
}

/**
 * The lexicon of a registered language, read once per language and overlay path. With `overlayPath`
 * (the `BPMN_NAMING` file) its words are added to and removed from the flat word lists first, then
 * come `packs`, the language packs of a rule set; a lexicon with packs is built anew on every call.
 * `shippedOrder` is the word order before the packs.
 * Throws `NamingDataError` for an unregistered language or any unusable data or overlay.
 */
export function loadLexicon(language, { overlayPath = null, packs = [] } = {}) {
  const { data, lexicon } = loadData(language, overlayPath);
  return packs.length === 0 ? lexicon : buildLexicon(withPacks(data, packs), data.wordOrder);
}

/**
 * The word lists of any language as they are spelled, for the data rules of a rule set: those of the
 * naming data, if there are any, changed by the overlay, with those of the shipped rule sets, then
 * changed by `packs`.
 * Throws `NamingDataError` for any unusable data or overlay.
 */
export function loadWordLists(language, { overlayPath = null, packs = [] } = {}) {
  const base = Object.hasOwn(NAMING_LANGUAGES, language) ? wordListsOf(loadData(language, overlayPath).data) : {};
  return overlayLists(base, [...shippedPacks(language), ...packs], { lenient: true }).lists;
}
