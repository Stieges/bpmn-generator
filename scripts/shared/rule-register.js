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
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { ruleSchemaPath, rulesetSchemaPath, rulesetsDirPath } from './resource-paths.js';
import { VOCABULARY, CROSS_NOTATION } from './ontology.js';

/** The sets the generator brings, lowest first. */
export const SHIPPED_SETS = Object.freeze(['generator-bpmn', 'generator-dmn', 'generator-cross']);

/** A shipped file of the register is unusable; the message starts with its path below references/rulesets/. */
export class RegisterDataError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RegisterDataError';
  }
}

const readSchema = (path) => JSON.parse(readFileSync(path, 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: true });
const validRule = ajv.compile(readSchema(ruleSchemaPath()));
const setSchema = readSchema(rulesetSchemaPath());
const validSet = ajv.compile(setSchema);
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

/**
 * Read the shipped sets below `dir`.
 * @param {string} [dir] the folder that holds layers.json and one folder per set
 * @returns {{ sets: Map<string, { set: object, dir: string, entries: object[] }>, rules: Map<string, object>, layers: object[] }}
 *   `rules` by id, in set and file order; every entry carries the name of its set as `set`
 * @throws {RegisterDataError}
 */
export function loadShippedRegister(dir = rulesetsDirPath()) {
  const sets = new Map();
  const rules = new Map();
  for (const name of SHIPPED_SETS) {
    const set = readChecked(dir, `${name}/set.json`, validSet);
    if (set.set !== name) throw new RegisterDataError(`${name}/set.json: names the set "${set.set}"`);
    const entries = (set.rules ?? []).map((file) => {
      const path = `${name}/${file}`;
      const entry = { ...readChecked(dir, path, validRule), set: name };
      if (rules.has(entry.id)) throw new RegisterDataError(`${path}: rule ${entry.id} is already registered by ${rules.get(entry.id).set}`);
      rules.set(entry.id, entry);
      return entry;
    });
    sets.set(name, { set, dir: join(dir, name), entries });
  }
  return { sets, rules, layers: readChecked(dir, 'layers.json', validLayers) };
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
 * with `export: false` are left out.
 */
export function registerVocabulary(register = REGISTER, base = VOCABULARY) {
  const exported = [...register.rules.values()].filter((e) => e.export !== false);
  const ordered = [
    ...exported.filter((e) => e.runsIn === 'main'),
    ...exported.filter((e) => e.runsIn === 'scenario').sort((a, b) => (a.id < b.id ? -1 : 1)),
  ];
  const rules = ordered.map((e) => ({
    id: e.id, ...notationFields(e.notation), layer: e.layer, defaultSeverity: e.severity, runsIn: e.runsIn,
    category: e.category, title: e.title, description: e.description,
    source: e.source ?? [], params: e.params ?? {}, advisory: e.advisory ?? null,
  }));
  const layers = register.layers.map((l) => ({ name: l.name, label: l.label, ...notationFields(l.notation) }));
  const ruleSets = {};
  for (const name of [...base.notations.map((n) => n.name), CROSS_NOTATION]) ruleSets[name] = { rules: [], layers: [] };
  for (const l of layers) ruleSets[l.ruleSet].layers.push(l.name);
  for (const r of rules) ruleSets[r.ruleSet].rules.push(r.id);
  return { ...base, rules, layers, ruleSets };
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
