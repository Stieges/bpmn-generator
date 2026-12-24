/**
 * Data rules — the rules a rule set brings without code: one check from a small list, a message
 * template per language, and tests of their own (references/rule-schema.json, `check`, `messages`,
 * `tests`).
 *
 * A check looks at one element, and a hit is a violation. Everything a rule says is untrusted
 * input: a message goes out without control characters and cut (`MESSAGE_CHARS`), whatever the
 * template and the model put into it.
 */
import { VOCABULARY } from './ontology.js';
import { boundText } from './safe-text.js';
import { quoteForMessage } from './rule-profile.js';
import { wordKey } from './langpacks.js';
import { plain } from './ruleset-input.js';

/** Characters of one value put into a message, and of the whole message. */
const VALUE_CHARS = 200;
export const MESSAGE_CHARS = 1000;

const own = (object, key) => (object && Object.hasOwn(object, key) ? object[key] : undefined);
const primary = (tag) => tag.split('-')[0];

// ─── The checks ───

/** The marker of an event without one: `marker: "none"`, or neither a marker nor a name that implies one. */
const NO_MARKER = 'none';
const EVENTS = new Set(VOCABULARY.classMembers('Event'));

/** The categories of elementsAllowed and elementsForbidden: which values exist, and which one an element has. */
const typeWithin = (names) => ({ names, valueOf: ({ type }) => (names.has(type) ? type : null) });
const CATEGORIES = {
  gatewayTypes: typeWithin(new Set(VOCABULARY.classMembers('Gateway'))),
  taskTypes: typeWithin(new Set(VOCABULARY.classMembers('Task'))),
  eventMarkers: {
    names: new Set([...VOCABULARY.markerNames(), NO_MARKER]),
    valueOf: (node) => (EVENTS.has(node.type) ? node.marker ?? node._marker ?? NO_MARKER : null),
  },
};

const isPlainStartOrEnd = ({ type }, marker) => marker === NO_MARKER && (type === 'startEvent' || type === 'endEvent');

/** `breaks(value, listed, node)` for the values of a category check; the key of the message of a hit. */
function elementCheck(lists, breaks) {
  const categories = Object.entries(lists).map(([category, names]) => [category, CATEGORIES[category], new Set(names)]);
  return (node) => {
    for (const [category, { valueOf }, names] of categories) {
      const value = valueOf(node);
      if (value === null || !breaks(names.has(value), value, node)) continue;
      return category === 'eventMarkers' && node.marker == null && node._marker != null ? 'markerFromName' : 'default';
    }
    return null;
  };
}

// What the word and length checks need of a name, worked out once per element: hundreds of rules can ask for it.
const facts = new WeakMap();
function factsOf(element, name) {
  let known = facts.get(element);
  if (known?.name !== name) {
    const words = name.split(/[\s\p{P}]+/u).filter(Boolean);
    known = { name, empty: name.trim() === '', first: wordKey(words[0] ?? ''), last: wordKey(words.at(-1) ?? ''), length: Array.from(name).length };
    facts.set(element, known);
  }
  return known;
}

const wordSets = new WeakMap(); // list → its words as wordKey gives them; a list can hold thousands, and many rules can name it
function wordSetOf(list) {
  if (!wordSets.has(list)) wordSets.set(list, new Set(list.map(wordKey)));
  return wordSets.get(list);
}

/** A check on the words, the length or the pattern of a name; an element without one is left to nameRequired. */
const nameCheck = (breaks) => (element, env) => {
  const name = nameOf(element);
  return !factsOf(element, name).empty && breaks(name, element, env) ? 'default' : null;
};
const nameOf = ({ name }) => (typeof name === 'string' ? name : '');

const wordCheck = (end) => ({ list, words }) => nameCheck((name, element, { lists }) => {
  const word = factsOf(element, name)[end];
  return word === '' || !wordSetOf(words ?? own(lists, list) ?? []).has(word);
});

/** Kind → from what the entry says to `(element, env) → the key of the message, or null`. */
const CHECKS = {
  elementsAllowed: (lists) => elementCheck(lists, (listed, value, node) => !listed && !isPlainStartOrEnd(node, value)),
  elementsForbidden: (lists) => elementCheck(lists, (listed) => listed),
  nameStartsWith: wordCheck('first'),
  nameEndsWith: wordCheck('last'),
  namePattern: ({ pattern, flags, byLanguage = {} }) => {
    const standard = new RegExp(pattern, flags);
    const special = new Map(Object.entries(byLanguage).map(([language, p]) => [language, new RegExp(p, flags)]));
    return nameCheck((name, _element, { language }) => !(special.get(language) ?? standard).test(name));
  },
  nameLength: ({ min = 0, max = Infinity }) => nameCheck((name, element) => {
    const { length } = factsOf(element, name);
    return length < min || length > max;
  }),
  nameRequired: () => (element) => (factsOf(element, nameOf(element)).empty ? 'default' : null),
};

/**
 * @param {object} entry - a rule with a data check
 * @returns {{ id: string, kind: string, appliesTo: string[]|null, list: string|null, languageBound: boolean,
 *   evaluate: (element: object, env: { language: string|null, lists: Record<string, string[]>, params: object }) => null | { key: string, args: object } }}
 *   `list`: the word list the rule needs in `env.lists`; `languageBound`: it cannot run without a
 *   language; `evaluate` gives the message of a hit. `node.marker` counts before `node._marker`, the
 *   marker read from the name.
 */
export function compileDataRule(entry) {
  const [[kind, given]] = Object.entries(entry.check);
  const check = CHECKS[kind](given);
  const list = given.list ?? null;
  return {
    id: entry.id, kind, appliesTo: entry.appliesTo ?? null, list, languageBound: list !== null || given.byLanguage !== undefined,
    evaluate: (element, env) => {
      const key = check(element, env);
      return key === null ? null : { key, args: { name: nameOf(element), id: String(element.id ?? '') } };
    },
  };
}

// ─── Messages ───

/** The option `messageLanguage` as a JSON Schema: a language tag, bounded like every other tag of a rule set. */
export const MESSAGE_LANGUAGE_SCHEMA = Object.freeze({ type: 'string', maxLength: 35, pattern: '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$' });
const LANGUAGE_TAG = new RegExp(MESSAGE_LANGUAGE_SCHEMA.pattern);

/** Is `value` a language the messages can be asked for in (the option `messageLanguage`)? */
export const isMessageLanguage = (value) => typeof value === 'string' && value.length <= MESSAGE_LANGUAGE_SCHEMA.maxLength && LANGUAGE_TAG.test(value);

/** Refuse a wrong `messageLanguage` of a library call; null and undefined are "not given". */
export function assertMessageLanguage(value) {
  if (value != null && !isMessageLanguage(value)) throw new TypeError('messageLanguage must be a language tag such as "de" or "en-GB"');
}

const PLACEHOLDER = /\{\{|\}\}|\{([^{}]*)\}|[{}]/g;

/** Text on one line and of at most `max` characters, not cut inside a character. */
export function cutText(value, max) {
  const text = String(value).slice(0, max + 1).replace(/[\r\n\t\u2028\u2029]+/g, ' ');
  return text.length <= max ? text : `${text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

/**
 * The languages to look for a template in: those `wanted`, by preference, each followed by its primary
 * subtag (`de` serves `de-AT`), then en and de. Worked out once per run, not per message.
 */
export const messageLanguages = (wanted) => [...new Set([...wanted.flatMap((tag) => [tag, primary(tag)]), 'en', 'de'])];

/** The template of `key` in the first of `languages` that has one. */
function templateOf(entry, key, languages) {
  const texts = own(entry.messages, key) ?? own(entry.messages, 'default');
  for (const language of languages) {
    const text = own(texts, language);
    if (text !== undefined) return text;
  }
  return null;
}

/**
 * The message of a hit.
 * @param {object} entry
 * @param {string} key - from `evaluate`
 * @param {{ name?: string, id?: string, param?: Record<string, *> }} args
 * @param {string[]} languages - from `messageLanguages`; without a template in any of them the message is the id of the rule
 */
export function renderMessage(entry, key, args, languages) {
  const template = templateOf(entry, key, languages);
  if (template === null) return entry.id;
  const text = template.replace(PLACEHOLDER, (token, name) => {
    if (name === undefined) return token[0]; // {{ and }}
    const value = name.startsWith('param.') ? own(args.param, name.slice('param.'.length)) : own(args, name);
    return cutText(value ?? '', VALUE_CHARS);
  });
  return cutText(boundText(cutText(text, MESSAGE_CHARS), MESSAGE_CHARS + 1), MESSAGE_CHARS);
}

// ─── What is refused at load ───

const ELEMENT_TYPES = new Set(VOCABULARY.nodeTypeNames());

function templateErrors(entry, key, text) {
  const who = `rule ${entry.id}: message ${quoteForMessage(key)}`;
  const errors = new Set();
  for (const [token, name] of text.matchAll(PLACEHOLDER)) {
    if (token === '{' || token === '}') errors.add(`${who} has a single brace; write {{ or }}`);
    if (name === undefined) continue;
    const known = name === 'name' || name === 'id'
      || (name.startsWith('param.') && Object.hasOwn(entry.params ?? {}, name.slice('param.'.length)));
    if (!known) errors.add(`${who} uses the unknown placeholder {${plain(name)}}`);
  }
  return [...errors];
}

/**
 * What a data rule says that its schema cannot refuse.
 * @returns {string[]} one text per error, each naming the rule
 */
export function checkDataRuleEntry(entry) {
  const who = `rule ${entry.id}`;
  const errors = [];
  if (!['style', 'pragmatics'].includes(entry.layer)) errors.push(`${who} is a data rule and belongs to the layer style or pragmatics, not ${entry.layer}`);
  if (entry.notation !== 'BPMN') errors.push(`${who} is a data rule and has the notation BPMN, not ${entry.notation}`);
  if (entry.runsIn !== 'main') errors.push(`${who} is a data rule and runs in main, not ${entry.runsIn}`);
  if (entry.severity === 'ADVISORY') errors.push(`${who} is a data rule and cannot have the severity ADVISORY`);

  const unknown = (entry.appliesTo ?? []).find((type) => !ELEMENT_TYPES.has(type));
  if (unknown !== undefined) errors.push(`${who}: appliesTo names the unknown element type ${quoteForMessage(unknown)}`);
  const lists = entry.check.elementsAllowed ?? entry.check.elementsForbidden ?? {};
  for (const [category, values] of Object.entries(lists)) {
    const value = values.find((v) => !CATEGORIES[category].names.has(v));
    if (value !== undefined) errors.push(`${who}: ${category} names the unknown value ${quoteForMessage(value)}`);
  }

  const messages = entry.messages ?? {};
  if (!Object.hasOwn(messages, 'default')) errors.push(`${who} has no message "default"`);
  if (lists.eventMarkers && !Object.hasOwn(messages, 'markerFromName')) {
    errors.push(`${who} looks at eventMarkers and has no message "markerFromName", for a marker read from the name of the event`);
  }
  for (const [key, texts] of Object.entries(messages)) {
    errors.push(...new Set(Object.values(texts).flatMap((text) => templateErrors(entry, key, text))));
  }
  return errors;
}

/**
 * Run the tests a data rule brings.
 * @param {object} entry
 * @param {(language: string) => Record<string, string[]>} listsFor - the word lists of a language up to the set that brings the rule
 * @param {{ languages?: string[] }} [options] - the languages of that set; the only one counts for a test that names none
 * @returns {string[]} one text per error
 */
export function selfTestDataRule(entry, listsFor, { languages = [] } = {}) {
  const tests = entry.tests ?? [];
  const rule = compileDataRule(entry);
  const errors = [];
  for (const [i, { element, language: tag = null, expect: expected }] of tests.entries()) {
    const who = `rule ${entry.id}: test ${i + 1}`;
    const language = tag !== null ? primary(tag) : languages.length === 1 ? languages[0] : null;
    const lists = rule.list === null || language === null ? {} : listsFor(language);
    if (rule.languageBound && language === null) {
      errors.push(`${who} needs a language`);
    } else if (rule.list !== null && own(lists, rule.list) === undefined) {
      errors.push(`${who} needs the word list ${quoteForMessage(rule.list)} for "${language}", which no language pack brings`);
    } else {
      const looked = rule.appliesTo === null || rule.appliesTo.includes(element.type);
      const got = looked && rule.evaluate(element, { language, lists, params: {} }) !== null ? 'hit' : 'ok';
      if (got !== expected) errors.push(`${who} expects ${expected}, got ${got}`);
    }
  }
  if (!['hit', 'ok'].every((expected) => tests.some((t) => t.expect === expected))) errors.push(`rule ${entry.id} needs at least one hit and one ok test`);
  return errors;
}
