/**
 * Language packs — the word lists a rule set brings for a language.
 *
 * A pack (references/langpack-schema.json) adds words to named lists, removes words from them or
 * replaces a list, and may set the word order of the language. Like the set it belongs to it is
 * untrusted input: bounded before the schema reads it, and named in messages by its label
 * (`<set>/lang/<language>.json`), never by a path.
 */
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { langpackSchemaPath } from './resource-paths.js';
import { isPlainObject, quoteForMessage } from './rule-profile.js';
import { RULESET_LIMITS, assertBounds, assertSchema, readJson, refuse } from './ruleset-input.js';

const validPack = new Ajv2020({ allErrors: true, strict: true }).compile(JSON.parse(readFileSync(langpackSchemaPath(), 'utf8')));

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
  if (!isPlainObject(pack)) refuse(`${who} must be a JSON object`);
  if (!fromFile) assertBounds(pack, who, limits.langpackBytes);
  assertSchema(pack, validPack, who, 'language pack');
  const entries = CHANGES.flatMap((change) => Object.values(pack[change] ?? {})).reduce((n, words) => n + words.length, 0);
  if (entries > limits.listEntries) refuse(`${who} has more than ${limits.listEntries} list entries`);
  return Object.defineProperty({ ...pack }, '$label', { value: label, enumerable: false });
}
