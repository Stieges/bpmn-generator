/**
 * The rule register — the shipped rule sets under references/rulesets/, read and checked at import.
 *
 * One file per rule (references/rule-schema.json) holds what a rule is called, what it checks,
 * where it comes from, its layer, default severity and parameters; set.json
 * (references/ruleset-schema.json) lists the rules of a set in order; layers.json lists the layers.
 * scripts/shared/rule-catalog.js joins the register with the checks in code, and the rule and layer
 * nodes of references/ontology.jsonld say the same for readers of the ontology.
 *
 * WF_OR and WF_LIMIT are findings of the workflow-net analysis without a check of their own. They
 * are registered with `export: false`: `registerRule` finds them, the vocabulary leaves them out.
 *
 * A broken shipped file throws a RegisterDataError that names it. That stops every module that
 * needs the register, exactly as a broken ontology does.
 */
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { ruleSchemaPath, rulesetSchemaPath, rulesetsDirPath } from './resource-paths.js';
import { VOCABULARY, CROSS_NOTATION, groupRuleSets } from './ontology.js';

/** The sets the generator brings, lowest first. */
export const SHIPPED_SETS = Object.freeze(['generator-bpmn', 'generator-dmn', 'generator-cross', 'controls']);

/** The sets counted by notation; every other shipped set is a rule set of its own in the vocabulary. */
const isGeneratorSet = (name) => name.startsWith('generator-');

/** A shipped file of the register is unusable; the message starts with its path below references/rulesets/. */
export class RegisterDataError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RegisterDataError';
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });

/** Read and compile a schema of the register; an unusable one is named by its file. */
function readSchema(path) {
  try {
    const schema = JSON.parse(readFileSync(path, 'utf8'));
    return { schema, validate: ajv.compile(schema) };
  } catch (err) {
    throw new RegisterDataError(`${basename(path)}: ${err.message}`);
  }
}
const { validate: validRule } = readSchema(ruleSchemaPath());
const { schema: setSchema, validate: validSet } = readSchema(rulesetSchemaPath());
const validLayers = ajv.getSchema(`${setSchema.$id}#/$defs/layers`);

function readChecked(dir, file, validate) {
  let data;
  try {
    data = JSON.parse(readFileSync(join(dir, file), 'utf8'));
  } catch (err) {
    throw new RegisterDataError(`${file}: ${err.message}`);
  }
  if (!validate(data)) throw new RegisterDataError(`${file}: ${ajv.errorsText(validate.errors, { dataVar: '' })}`);
  return data;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

/** What the schema cannot say about a shipped rule; throws a RegisterDataError naming file and rule. */
function checkShippedRule(path, rule, layers) {
  const { id, layer, notation } = rule;
  const refuse = (message) => { throw new RegisterDataError(`${path}: ${message}`); };
  if (basename(path) !== `${id}.json`) refuse(`holds rule ${id}; the file must be named ${id}.json`);
  if (rule.check.impl !== id) refuse(`rule ${id} must have check.impl "${id}"`);
  const home = layers.find((l) => l.name === layer && l.notation === notation);
  if (!home) refuse(`rule ${id} names layer "${layer}", which layers.json does not have for notation ${notation}`);
  if (home.set && home.set !== rule.set) {
    refuse(`rule ${id} names layer "${layer}", which layers.json does not have for notation ${notation} in set ${rule.set}, only in set ${home.set}`);
  }
  // bpmn/rules.js reads the default threshold of P01 to P03 from here and has no value of its own.
  if (layer === 'pragmatics' && !Number.isInteger(rule.params?.threshold?.default)) {
    refuse(`rule ${id} needs params.threshold with an integer as default`);
  }
  // optimize.js copies both into every advisory.
  if (layer === 'optimization') {
    for (const field of ['advisory', 'source']) if (!rule[field]) refuse(`rule ${id} is an optimization rule and needs ${field}`);
  }
}

/**
 * Read the shipped sets below `dir`. The objects are frozen: every importer shares them.
 * @param {string} [dir] the folder that holds layers.json and one folder per set
 * @returns {{ sets: Map<string, { set: object, dir: string, entries: object[] }>, rules: Map<string, object>, layers: object[] }}
 *   `rules` by id, in set and file order; every entry carries the name of its set as `set`
 * @throws {RegisterDataError}
 */
export function loadShippedRegister(dir = rulesetsDirPath()) {
  const sets = new Map();
  const rules = new Map();
  const layers = deepFreeze(readChecked(dir, 'layers.json', validLayers));
  for (const name of SHIPPED_SETS) {
    const set = deepFreeze(readChecked(dir, `${name}/set.json`, validSet));
    if (set.set !== name) throw new RegisterDataError(`${name}/set.json: names the set "${set.set}"`);
    const entries = (set.rules ?? []).map((file) => {
      const path = `${name}/${file}`;
      const entry = deepFreeze({ ...readChecked(dir, path, validRule), set: name });
      if (rules.has(entry.id)) throw new RegisterDataError(`${path}: rule ${entry.id} is already registered by ${rules.get(entry.id).set}`);
      checkShippedRule(path, entry, layers);
      rules.set(entry.id, entry);
      return entry;
    });
    sets.set(name, { set, dir: join(dir, name), entries });
  }
  return { sets, rules, layers };
}

export const REGISTER = loadShippedRegister();

const isCross = (notation) => notation === 'cross';
/** The fields a `notation` of the register stands for in the vocabulary. */
const notationFields = (notation) => ({
  kind: isCross(notation) ? 'crossNotation' : 'specific',
  notations: isCross(notation) ? ['BPMN', 'DMN'] : [notation],
  ruleSet: isCross(notation) ? CROSS_NOTATION : notation,
});

/**
 * The vocabulary of `base` with rules, layers and rule sets taken from the register, in the form of
 * `buildVocabulary` (ontology.js). Rules come in the order of the ontology: the main rules of each
 * set, then every scenario rule by id. Each also carries its texts, source and parameters. Entries
 * with `export: false` are left out. A rule or layer of a shipped set other than the generator's own
 * carries it as `set` and counts there, not with its notation; `ruleSet` still names the notation, by
 * which the rule modules are found.
 */
export function registerVocabulary(register = REGISTER, base = VOCABULARY) {
  const exported = [...register.rules.values()].filter((e) => e.export !== false);
  const ordered = [
    ...exported.filter((e) => e.runsIn === 'main'),
    ...exported.filter((e) => e.runsIn === 'scenario').sort((a, b) => (a.id < b.id ? -1 : 1)),
  ];
  const own = (set) => (set && !isGeneratorSet(set) ? { set } : {});
  const rules = ordered.map((e) => ({
    id: e.id, ...notationFields(e.notation), ...own(e.set), layer: e.layer, defaultSeverity: e.severity, runsIn: e.runsIn,
    category: e.category, title: e.title, description: e.description,
    source: e.source ?? [], params: e.params ?? {}, advisory: e.advisory ?? null,
  }));
  const layers = register.layers.map((l) => ({ name: l.name, label: l.label, ...notationFields(l.notation), ...own(l.set) }));
  return { ...base, rules, layers, ruleSets: groupRuleSets(base.notations, layers, rules) };
}

export const REGISTER_VOCABULARY = registerVocabulary();

/** The register entry of a rule id, `WF_OR` and `WF_LIMIT` included, else `null`. */
export function registerRule(id, register = REGISTER) {
  return register.rules.get(id) ?? null;
}

/** The default values of a rule's parameters by name; `{}` for a rule without any. */
export function paramDefaults(id, register = REGISTER) {
  return Object.fromEntries(Object.entries(registerRule(id, register)?.params ?? {}).map(([name, p]) => [name, p.default]));
}
