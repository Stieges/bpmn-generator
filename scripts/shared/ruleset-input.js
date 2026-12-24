/**
 * Reading the parts of a rule set: the limits, the refusal and the checks that the set files, the
 * rule files and the language packs share. Everything read here is untrusted input: size and depth
 * are bounded before a schema reads a value, and no message quotes the content of a file.
 */
import {
  PROFILE_LIMITS, ProfileRejectedError, describeSchemaError, exceedsBounds, jsonErrorLocation, quoteForMessage, readBoundedJsonText,
} from './rule-profile.js';

/** Hard limits on rule set input. */
export const RULESET_LIMITS = Object.freeze({
  fileBytes: 262144,     // a set.json or a rule file, checked before it is read
  inlineBytes: 262144,   // a set given as an object
  extendsDepth: 8,
  rulesPerSet: 500,
  langpackBytes: 131072, // one language pack, as a file or as an object
  listEntries: 5000,     // entries of one language pack, over all its lists
  depth: 8,              // object/array nesting
});

/** A rule set that is refused. A ProfileRejectedError, so that the HTTP API answers it with 400 `profile_error`. */
export class RuleSetRejectedError extends ProfileRejectedError {
  constructor(message) {
    super(message);
    this.name = 'RuleSetRejectedError';
  }
}

export const refuse = (message) => { throw new RuleSetRejectedError(message); };

/** Text from a set inside a sentence, cut and masked like `quoteForMessage`, but without the quotes. */
export const plain = (value) => quoteForMessage(value).slice(1, -1);

/** Refuse `value` when the ajv function `validate` does; `who` and `kind` name it in the message. */
export function assertSchema(value, validate, who, kind) {
  if (validate(value)) return;
  const listed = validate.errors.slice(0, PROFILE_LIMITS.schemaErrors).map(describeSchemaError);
  if (validate.errors.length > listed.length) listed.push(`… and ${validate.errors.length - listed.length} more`);
  refuse(`${who} does not match the ${kind} schema: ${listed.join('; ')}`);
}

export function assertBounds(value, who, inlineBytes = RULESET_LIMITS.inlineBytes) {
  const bound = exceedsBounds(value, { inlineBytes, depth: RULESET_LIMITS.depth });
  if (bound) refuse(`${who} is ${bound}`);
}

/** The value of a JSON file of at most `maxBytes`, its size and depth checked; no schema yet. */
export function readJson(path, who, maxBytes = RULESET_LIMITS.fileBytes) {
  let text;
  try {
    text = readBoundedJsonText(path, { label: who, maxBytes }).replace(/^\uFEFF/, '');
  } catch (err) {
    if (err instanceof ProfileRejectedError) refuse(err.message);
    throw err;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    refuse(`${who} is not valid JSON at ${jsonErrorLocation(text, err)}`);
  }
  assertBounds(value, who, maxBytes);
  return value;
}
