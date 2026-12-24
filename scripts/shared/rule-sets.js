/**
 * Rule sets — finding them, loading the chain a set builds on, merging it, and turning the outcome
 * into a profile both rule engines run by.
 *
 * A set (references/ruleset-schema.json) switches rules, sets their severity and parameters, and
 * may bring rules of its own. It builds on other sets through `extends`; the shipped sets of the
 * rule register always lie at the bottom.
 *
 * A set is untrusted input, wherever it comes from: size and depth are bounded before the schema
 * reads it, a rule file or language pack has to lie inside the folder of its set, a set found by name inside the
 * folder it was searched in, and only the shipped sets bring checks in code.
 *
 * `channel` says who hands the set over, and with it what the set may do:
 *  - `library` (also the CLI): a name, a path to a set.json, or an object;
 *  - `mcp`: a name only, because the argument comes from a language model;
 *  - `http`: an object only, extending shipped sets only, without `namePattern` and without the
 *    parameter `maxStates` of WF03; no file is read.
 * Only `library` hears in a refusal where on the disk something was searched or found; `showPaths`
 * says otherwise, for the default set an operator names at the start of a server.
 */
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { ruleSchemaPath, rulesetSchemaPath, rulesetsDirPath } from './resource-paths.js';
import { REGISTER, SHIPPED_SETS, paramDefaults, registerRule } from './rule-register.js';
import { canonicalJson } from './catalog.js';
import { boundText } from './safe-text.js';
import { CFG } from './utils.js';
import {
  NO_RULES_DIR, PROFILE_LIMITS, SEVERITY_RANK, attachResolvedSet, capMessages, isPlainObject, loadRuleProfile, profileFileCandidates,
  quoteForMessage, resolvedSetOf,
} from './rule-profile.js';
import { overlayLists, readLangpack, shippedLists } from './langpacks.js';
import { checkDataRuleEntry, isMessageLanguage, selfTestDataRule } from './data-rules.js';
import { RULESET_LIMITS, RuleSetRejectedError, assertBounds, assertSchema, plain, readJson, refuse } from './ruleset-input.js';

export { RULESET_LIMITS, RuleSetRejectedError };

export const SET_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

const CHANNELS = ['library', 'mcp', 'http'];

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validSet = ajv.compile(JSON.parse(readFileSync(rulesetSchemaPath(), 'utf8')));
const validRule = ajv.compile(JSON.parse(readFileSync(ruleSchemaPath(), 'utf8')));

// ─── Finding a set ───

/** The real path of `path`, or null when nothing is there. */
function realOrNull(path, who) {
  try {
    return realpathSync(path);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    return refuse(`${who} cannot be read (${err.code ?? 'error'})`);
  }
}

/** Does the real path `path` lie below the real path `folder`? */
function isInside(folder, path) {
  const way = relative(folder, path);
  return way !== '' && way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

/** `<folder>/<file>` when it is there; a link that leaves the folder is refused. */
function fileIn(folder, file, who, showPaths) {
  const root = realOrNull(folder, who);
  const real = root && realOrNull(join(folder, file), who);
  if (!real) return null;
  if (!isInside(root, real)) refuse(`${who} points outside ${showPaths ? folder : 'its folder'}`);
  return { path: join(folder, file), real };
}

// `controls` is reserved before the set of that name ships, so that nobody has to rename one later.
const isReserved = (name) => SHIPPED_SETS.includes(name) || name === 'controls' || name.startsWith('generator-');

/**
 * Where a name leads: to the folder of a set, or, with `viewProfileDir`, to a rule profile as
 * `loadNamedRuleProfile` finds it (`strict`, `custom/<name>`, a leading `rules/`).
 * @param {string} name
 * @param {{ rulesDirs?: string[], siblingDir?: string|null, viewProfileDir?: string|null, showPaths?: boolean }} [places] -
 *   the folders searched after the shipped sets; `viewProfileDir` only for the name a view gives,
 *   `null` where there is no rules/ (rulesDirPath outside a checkout);
 *   `showPaths: false` keeps the folders out of every refusal
 * @returns {{ kind: 'set', dir: string } | { kind: 'profile', path: string }}
 * @throws {RuleSetRejectedError} found nowhere, in two places, or a reserved name outside the shipped sets
 */
export function findSet(name, { rulesDirs = [], siblingDir = null, viewProfileDir, showPaths = true } = {}) {
  const shown = quoteForMessage(name);
  const who = `rule set ${shown}`;
  const folders = [rulesetsDirPath(), ...(siblingDir ? [siblingDir] : []), ...rulesDirs];
  const hits = [];
  const either = viewProfileDir === undefined ? who : `rule profile or ${who}`;
  if (typeof name === 'string' && SET_NAME.test(name)) {
    for (const folder of folders) {
      const file = fileIn(folder, join(name, 'set.json'), who, showPaths);
      if (!file || hits.some((h) => h.real === file.real)) continue; // one folder can be named twice
      const dir = dirname(file.path);
      if (isReserved(name) && !(SHIPPED_SETS.includes(name) && folder === folders[0])) refuseReserved(name, showPaths ? dir : 'no other folder');
      hits.push({ real: file.real, place: dir, found: { kind: 'set', dir } });
    }
  }
  if (viewProfileDir) {
    folders.push(viewProfileDir);
    for (const file of profileFileCandidates(name)) {
      const hit = fileIn(viewProfileDir, file, `rule profile ${shown}`, showPaths);
      if (!hit) continue;
      hits.push({ real: hit.real, place: hit.path, found: { kind: 'profile', path: hit.path } });
      break;
    }
  }
  if (!hits.length) {
    const note = viewProfileDir === null ? `; ${NO_RULES_DIR}` : '';
    refuse(`${either} not found${showPaths ? ` (searched: ${folders.join(', ')})` : ''}${note}`);
  }
  if (hits.length > 1) refuse(`${either} is found in two places${showPaths ? `: ${hits[0].place} and ${hits[1].place}` : ''}`);
  return hits[0].found;
}

/** `place`: what cannot have the name; "no …" for a place that is not named. */
function refuseReserved(name, place) {
  refuse(`rule set name "${name}" is reserved for a shipped set; ${place} ${place.startsWith('no ') ? 'can' : 'cannot'} shadow it`);
}

// ─── Loading one set ───

function assertPattern(check, who) {
  const { pattern, flags, byLanguage = {} } = check.namePattern;
  try {
    for (const p of [pattern, ...Object.values(byLanguage)]) new RegExp(p, flags);
  } catch {
    refuse(`${who} has a namePattern that is not a valid regular expression`);
  }
}

/** The rules a set brings, each checked and carrying the name of its set as `set`. */
function readEntries(set, dir, channel) {
  const who = `rule set "${set.set}"`;
  const rules = set.rules ?? [];
  if (!rules.length) return [];
  if (!set.idPrefix) refuse(`${who} has rules but no idPrefix`);
  if (rules.length > RULESET_LIMITS.rulesPerSet) refuse(`${who} has more than ${RULESET_LIMITS.rulesPerSet} rules`);
  return rules.map((given, i) => {
    let rule = given;
    let place = `rule ${i + 1} of ${who}`;
    if (typeof given === 'string') {
      if (!dir) refuse(`${who} is given inline and has no folder; "${given}" must be the rule itself`);
      place = `rule file "${given}" of ${who}`;
      const real = realOrNull(join(dir, given), place);
      if (!real) refuse(`${place} not found`);
      if (!isInside(realpathSync(dir), real)) refuse(`${place} lies outside the set folder`);
      rule = readJson(real, place);
    }
    // Before the schema: an entry copied from a shipped set should hear this reason first.
    if (isPlainObject(rule?.check) && Object.hasOwn(rule.check, 'impl')) {
      refuse(`${who}: only the generator brings code checks (rule ${plain(rule.id)} has check.impl)`);
    }
    assertSchema(rule, validRule, place, 'rule');
    if (!rule.id.startsWith(`${set.idPrefix}-`)) refuse(`${who}: rule "${rule.id}" must start with its idPrefix "${set.idPrefix}-"`);
    if (rule.check.namePattern) {
      // A pattern can take exponential time on a name; a remote client brings neither.
      if (channel === 'http') refuse(`over HTTP, a rule cannot use namePattern (rule ${rule.id})`);
      assertPattern(rule.check, `${who}: rule ${rule.id}`);
    }
    return { ...rule, set: set.set };
  });
}

/**
 * The language packs of a set by language: the files `lang/<language>.json` of its folder, of an
 * inline set the packs in `lang`. A language of the set without a pack is left out.
 */
function readPacks(set, dir, channel) {
  const who = `rule set "${set.set}"`;
  if (dir && set.lang) refuse(`${who} has a folder; its language packs are the files lang/<language>.json there, not lang in set.json`);
  const unlisted = Object.keys(set.lang ?? {}).find((language) => !set.languages.includes(language));
  if (unlisted !== undefined) refuse(`${who} brings a language pack for ${quoteForMessage(unlisted)}, which its languages do not list`);
  const packs = {};
  for (const language of set.languages) {
    const label = `${set.set}/lang/${language}.json`;
    const name = `language pack "${label}"`;
    let given = set.lang?.[language];
    if (dir) {
      given = realOrNull(join(dir, 'lang', `${language}.json`), name);
      if (given && !isInside(realpathSync(dir), given)) refuse(`${name} lies outside the set folder`);
    }
    if (!given) continue;
    const pack = readLangpack(given, { label });
    if (pack.language !== language) refuse(`${name} is for "${pack.language}", not "${language}"`);
    // A pack sent over HTTP comes with the very set it belongs to: there is nothing to compare.
    if (channel !== 'http' && set.minimumLangpackVersion && isLater(set.minimumLangpackVersion, pack.version)) {
      refuse(`${name} has version ${pack.version}, below minimumLangpackVersion ${set.minimumLangpackVersion}`);
    }
    packs[language] = pack;
  }
  return packs;
}

function checkedSet(set, who, dir, channel) {
  assertSchema(set, validSet, who, 'rule set');
  return { set, dir, entries: readEntries(set, dir, channel), packs: readPacks(set, dir, channel), shipped: false };
}

function readSetFile(path, who, channel) {
  return checkedSet(readJson(path, who), who, dirname(path), channel);
}

function setByName(name, places, channel) {
  const { dir } = findSet(name, places);
  const who = `rule set "${name}"`;
  const loaded = readSetFile(join(dir, 'set.json'), who, channel);
  if (loaded.set.set !== name) refuse(`the folder of ${who} holds the set "${loaded.set.set}"`);
  return loaded;
}

/** The set handed over, or `null` with its name when it is a shipped one. */
function givenSet(given, { rulesDirs, showPaths }, channel) {
  if (typeof given === 'string') {
    if (channel === 'http') refuse(`over HTTP, a rule set is an inline object; ${quoteForMessage(given)} is a name`);
    if (channel === 'library' && (given.includes('/') || given.includes(sep) || given.endsWith('.json'))) {
      const path = resolve(given);
      const who = `rule set ${quoteForMessage(path, 4096)}`; // a local caller's own path, shown whole
      const real = realOrNull(path, who);
      if (!real) refuse(`${who} not found`);
      const name = basename(dirname(real));
      if (SHIPPED_SETS.includes(name) && real === realpathSync(join(rulesetsDirPath(), name, 'set.json'))) return { shippedName: name };
      const loaded = readSetFile(path, who, channel);
      if (isReserved(loaded.set.set)) refuseReserved(loaded.set.set, path);
      return { loaded, siblingDir: dirname(loaded.dir) };
    }
    if (channel === 'mcp' && !SET_NAME.test(given)) refuse('the MCP argument rules is a rule set name, not a path');
    if (SHIPPED_SETS.includes(given)) {
      findSet(given, { rulesDirs, showPaths });
      return { shippedName: given };
    }
    return { loaded: setByName(given, { rulesDirs, showPaths }, channel) };
  }
  if (channel === 'mcp') refuse('the MCP argument rules is a rule set name, not a path');
  if (!isPlainObject(given)) {
    const kind = given === null || given === undefined ? String(given) : Array.isArray(given) ? 'an array' : `a value of type ${typeof given}`;
    refuse(channel === 'http' ? `over HTTP, a rule set is an inline object, not ${kind}` : `a rule set must be a name, a path or a JSON object, not ${kind}`);
  }
  const who = `rule set ${typeof given.set === 'string' ? quoteForMessage(given.set) : '(inline)'}`;
  assertBounds(given, who);
  let copy;
  try {
    copy = structuredClone(given); // the caller may change its object after the check
  } catch {
    refuse(`${who} holds a value that is no JSON`);
  }
  const loaded = checkedSet(copy, who, null, channel);
  if (isReserved(loaded.set.set)) refuseReserved(loaded.set.set, 'an inline set');
  return { loaded };
}

// ─── The chain ───

/**
 * Load a set and everything it builds on, lowest first: the shipped sets, then `extends` from left
 * to right (each set after its own `extends`, each once), last the set handed over.
 * @param {string|object} given - what `channel` allows (see the head of this file)
 * @param {{ rulesDirs?: string[], channel?: 'library'|'mcp'|'http', showPaths?: boolean, register?: object }} [options] -
 *   `rulesDirs`: folders searched for names; `showPaths`: may a refusal name them, by default only
 *   for `library`; `register`: the shipped rules, for tests
 * @returns {Array<{ set: object, dir: string|null, entries: object[], packs: Record<string, object>, shipped: boolean, given: boolean }>}
 *   `packs`: the language pack of the set by language; `given` marks the set handed over
 * @throws {RuleSetRejectedError}
 */
export function loadSetChain(given, { rulesDirs = [], channel = 'library', showPaths = channel === 'library', register = REGISTER } = {}) {
  if (!CHANNELS.includes(channel)) throw new TypeError(`unknown rule set channel ${quoteForMessage(channel)}`);
  const { shippedName = null, loaded: top = null, siblingDir = null } = givenSet(given, { rulesDirs, showPaths }, channel);
  const chain = [...register.sets].map(([name, s]) => ({ ...s, packs: {}, shipped: true, given: name === shippedName }));
  if (!top) return chain;

  const places = { rulesDirs, siblingDir, showPaths };
  const done = new Set();
  const visit = (loaded, path) => {
    for (const name of loaded.set.extends ?? []) {
      if (path.includes(name)) refuse(`extends cycle: ${[...path.slice(path.indexOf(name)), name].join(' → ')}`);
      if (channel === 'http') {
        if (!SHIPPED_SETS.includes(name)) refuse(`over HTTP, extends may name shipped rule sets only ("${name}")`);
        continue;
      }
      if (SHIPPED_SETS.includes(name)) {
        findSet(name, places); // refuses a folder that shadows it
        continue;
      }
      if (path.length > RULESET_LIMITS.extendsDepth) refuse(`extends of rule set "${path[0]}" is deeper than ${RULESET_LIMITS.extendsDepth}`);
      if (done.has(name)) continue;
      const next = setByName(name, places, channel);
      visit(next, [...path, name]);
      done.add(name);
      chain.push({ ...next, given: false });
    }
  };
  visit(top, [top.set.set]);
  chain.push({ ...top, given: true });
  return chain;
}

// ─── Merging ───

const PARAM_TYPES = {
  integer: { is: Number.isInteger, name: 'an integer' },
  number: { is: Number.isFinite, name: 'a number' },
  boolean: { is: (v) => typeof v === 'boolean', name: 'true or false' },
  string: { is: (v) => typeof v === 'string', name: 'a string' },
};

/** Refuse a parameter the rule does not declare, or a value outside its declaration. */
function assertParam(set, rule, name, value) {
  if (!Object.hasOwn(rule.params ?? {}, name)) refuse(`rule set "${set}" sets the unknown parameter ${quoteForMessage(name)} of ${rule.id}`);
  const { type, min, max } = rule.params[name];
  if (PARAM_TYPES[type].is(value) && !(value < min) && !(value > max)) return;
  const bounds = min !== undefined && max !== undefined ? ` from ${min} to ${max}`
    : min !== undefined ? ` of at least ${min}` : max !== undefined ? ` of at most ${max}` : '';
  refuse(`rule set "${set}": parameter ${plain(name)} of ${rule.id} must be ${PARAM_TYPES[type].name}${bounds}`);
}

/**
 * Collects hints that a set can give rise to by the hundred, each once per code and key. A set may bring hundreds of rules with
 * former ids, so per code only the first `PROFILE_LIMITS.messages` are written out and the rest are
 * counted as they come; `all` gives the hints in the order they arose, then one line per code that
 * counts the rest.
 */
export function hintCollector() {
  const hints = [];
  const seen = new Map(); // code → the keys met so far
  return {
    add(code, key, message) {
      if (!seen.has(code)) seen.set(code, new Set());
      const keys = seen.get(code);
      if (keys.has(key)) return;
      keys.add(key);
      if (keys.size <= PROFILE_LIMITS.messages) hints.push({ code, message: message(), elements: [] });
    },
    all: () => [...hints, ...[...seen].filter(([, keys]) => keys.size > PROFILE_LIMITS.messages)
      .map(([code, keys]) => ({ code, message: `… and ${keys.size - PROFILE_LIMITS.messages} more`, elements: [] }))],
  };
}

/**
 * What each set of the chain says, with every name resolved to the present id of a rule: the name of
 * a set in `on` or `off` to its rules, a former id to the renamed rule (H26). A deprecated rule keeps
 * its setting (H27); one that was removed drops it (H28). Any other name is an error.
 * The former ids, replacements and versions in a hint may come from the set itself.
 */
function resolveIds(chain, rules) {
  // Lowest set first, so no set can claim a former id of the generator for a rule of its own.
  const former = new Map();
  for (const { id, previousIds = [] } of rules.values()) {
    for (const old of previousIds) if (!rules.has(old) && !former.has(old)) former.set(old, id);
  }
  const hints = hintCollector();

  /** The present id a rule goes by, or null when the setting has no effect. */
  const ruleNamed = (name, set, key) => {
    const id = rules.has(name) ? name : former.get(name);
    if (id === undefined) refuse(`rule set "${set}" names the unknown rule ${quoteForMessage(name)} in ${key}`);
    const { deprecated } = rules.get(id);
    if (deprecated?.removedIn) {
      hints.add('H28', `${set} ${name}`, () => `Rule set "${set}" names the rule ${plain(name)}, which was removed in ${plain(deprecated.removedIn)}; the setting has no effect.`);
      return null;
    }
    if (id !== name) hints.add('H26', `${set} ${name}`, () => `Rule set "${set}" names the former id ${plain(name)}; it now applies to ${id}.`);
    if (deprecated) {
      const instead = () => (deprecated.replacedBy?.length ? `; use ${capMessages(deprecated.replacedBy).map(plain).join(', ')} instead` : '');
      hints.add('H27', `${set} ${id}`, () => `Rule set "${set}" names the deprecated rule ${id}${instead()}.`);
    }
    return id;
  };
  // Each name once: a short set name listed ten thousand times would stand for millions of rules.
  const switched = (names = [], set, key) => new Set([...new Set(names)].flatMap((name) => {
    const named = chain.find((c) => c.set.set === name);
    if (named) return named.entries.filter((e) => !e.deprecated?.removedIn).map((e) => e.id);
    return ruleNamed(name, set, key) ?? [];
  }));
  const byRule = (values = {}, set, key) => {
    const resolved = new Map();
    for (const [name, value] of Object.entries(values)) {
      const id = ruleNamed(name, set, key);
      if (id === null) continue;
      if (resolved.has(id)) refuse(`rule set "${set}" names ${id} twice in ${key}, once by a former id`);
      resolved.set(id, value);
    }
    return resolved;
  };

  const settings = chain.map(({ set: s }) => {
    const off = new Set(s.off);
    const twice = (s.on ?? []).find((name) => off.has(name));
    if (twice !== undefined) refuse(`rule set "${s.set}" names ${quoteForMessage(twice)} in both on and off`);
    return {
      set: s.set, layers: Object.entries(s.layers ?? {}),
      off: switched(s.off, s.set, 'off'), on: switched(s.on, s.set, 'on'),
      severity: byRule(s.severity, s.set, 'severity'), params: byRule(s.params, s.set, 'params'),
    };
  });
  return { settings, hints: hints.all() };
}

/**
 * Merge a chain key by key; the later set wins. Rules are united; `on` and `off` count alike and
 * the last switch of a rule decides; `severity` goes by rule, `params` by rule and parameter,
 * `layers` by layer. What a set says about itself (title, version, languages, …) is not inherited:
 * `top` is the set handed over. Every setting carries the name of the set it comes from.
 * @param {ReturnType<typeof loadSetChain>} chain
 * @returns {{ rules: Map<string, object>, switches: Map<string, {state: 'on'|'off', set: string}>,
 *   severity: Map<string, {value: string, set: string}>, params: Map<string, Map<string, {value: *, set: string}>>,
 *   layers: Map<string, {enabled: boolean, set: string}>, top: object,
 *   hints: Array<{ code: string, message: string, elements: string[] }> }} `hints`: H26 to H28,
 *   at most 20 of a code and one that counts the rest
 * @throws {RuleSetRejectedError}
 */
export function mergeChain(chain) {
  const rules = new Map();
  for (const entry of chain.flatMap((c) => c.entries)) {
    const other = rules.get(entry.id);
    if (other?.set === entry.set) refuse(`rule "${entry.id}" is defined twice in rule set "${entry.set}"`);
    if (other) refuse(`rule "${entry.id}" is defined by rule sets "${other.set}" and "${entry.set}"`);
    rules.set(entry.id, entry);
  }

  const [switches, severity, params, layers] = [new Map(), new Map(), new Map(), new Map()];
  const { settings, hints } = resolveIds(chain, rules);
  for (const { set, on, off, ...own } of settings) {
    for (const id of off) {
      if (on.has(id)) refuse(`rule set "${set}" names "${id}" in both on and off`);
      switches.set(id, { state: 'off', set });
    }
    for (const id of on) switches.set(id, { state: 'on', set });
    for (const [id, value] of own.severity) {
      const { layer } = rules.get(id);
      // The runners report ADVISORY from the optimization layer alone and would drop the findings.
      if (value === 'ADVISORY' && layer !== 'optimization') {
        refuse(`rule set "${set}": ${id} is a ${layer} rule, and severity ADVISORY is reported for the optimization layer only`);
      }
      severity.set(id, { value, set });
    }
    for (const [id, values] of own.params) {
      if (!params.has(id)) params.set(id, new Map());
      for (const [name, value] of Object.entries(values)) {
        assertParam(set, rules.get(id), name, value);
        params.get(id).set(name, { value, set });
      }
    }
    for (const [layer, { enabled }] of own.layers) {
      if (!REGISTER.layers.some((l) => l.name === layer)) refuse(`rule set "${set}" names the unknown layer "${layer}" in layers`);
      layers.set(layer, { enabled, set });
    }
  }
  return { rules, switches, severity, params, layers, top: chain.find((c) => c.given).set, hints };
}

// ─── The protection rule ───

/**
 * Refuse a merged chain that weakens the soundness layer (BPMN and DMN): a rule of it switched off,
 * set below its default severity or given a parameter, or the layer disabled. Raising is fine. What
 * counts is the register, not the merged sets, so no set can move the measure.
 * @param {ReturnType<typeof mergeChain>} merged
 * @param {object} [register]
 * @throws {RuleSetRejectedError} naming the first set that weakens the layer and all it does to it
 */
export function assertSetNotWeakened(merged, register = REGISTER) {
  const bySet = new Map();
  const reason = (set, text) => bySet.set(set, [...(bySet.get(set) ?? []), text]);
  const isSound = (id) => registerRule(id, register)?.layer === 'soundness';
  for (const [id, { state, set }] of merged.switches) {
    if (state === 'off' && isSound(id)) reason(set, `it switches off soundness rule "${id}"`);
  }
  for (const [id, { value, set }] of merged.severity) {
    if (!isSound(id)) continue;
    const standard = registerRule(id, register).severity;
    if (SEVERITY_RANK[value] < SEVERITY_RANK[standard]) reason(set, `it sets soundness rule "${id}" to ${value}, below its default ${standard}`);
  }
  for (const [id, values] of merged.params) {
    if (isSound(id)) for (const set of new Set([...values.values()].map((v) => v.set))) reason(set, `it sets a parameter of soundness rule "${id}"`);
  }
  const layer = merged.layers.get('soundness');
  if (layer?.enabled === false) reason(layer.set, 'it disables the soundness layer');
  for (const [set, reasons] of bySet) {
    refuse(`rule set "${set}" is not accepted: ${capMessages(reasons).join('; ')}; the soundness layer cannot be weakened`);
  }
}

// ─── Resolving ───

/** A Map as an object, each value through `f`. fromEntries defines keys, so `__proto__` is one like any other. */
const asObject = (map, f) => Object.fromEntries([...map].map(([key, value]) => [key, f(value)]));

/** The language packs of a chain by language, lowest set first. */
function packsOf(chain) {
  const packs = {};
  for (const [language, pack] of chain.flatMap((c) => Object.entries(c.packs))) (packs[language] ??= []).push(pack);
  return packs;
}

/**
 * The data rules of a chain that run, each checked and put to its own tests: against the word lists
 * up to the set that brings it, so a higher set that changes a list fails no rule below it.
 * @returns {object[]} the entries, without the rules that were removed (`deprecated.removedIn`)
 * @throws {RuleSetRejectedError}
 */
function dataRulesOf(chain) {
  const found = [];
  chain.forEach(({ set, entries, shipped }, i) => {
    const rules = shipped ? [] : entries.filter((e) => !e.deprecated?.removedIn);
    const lists = new Map();
    const listsFor = (language) => {
      if (!lists.has(language)) lists.set(language, overlayLists(shippedLists(language), packsOf(chain.slice(0, i + 1))[language] ?? []).lists);
      return lists.get(language);
    };
    for (const rule of rules) {
      const errors = checkDataRuleEntry(rule);
      if (!errors.length) errors.push(...selfTestDataRule(rule, listsFor, set));
      if (errors.length) refuse(`rule set "${set.set}": ${capMessages(errors).join('; ')}`);
      found.push(rule);
    }
  });
  return found;
}

/**
 * `sha256:<hex>` over what a chain decides: its sets with their versions, every rule, every setting,
 * the languages and the language packs. Where a set was found, the order of its keys and who set what do not count.
 */
export function rulesFingerprint(chain, merged) {
  const hashed = {
    chain: chain.map((c) => ({ set: c.set.set, version: c.set.version })),
    rules: [...merged.rules.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
    switches: asObject(merged.switches, (s) => s.state),
    severity: asObject(merged.severity, (s) => s.value),
    params: asObject(merged.params, (values) => asObject(values, (v) => v.value)),
    layers: asObject(merged.layers, (l) => l.enabled),
    languages: merged.top.languages,
    packs: packsOf(chain),
  };
  return `sha256:${createHash('sha256').update(canonicalJson(hashed), 'utf8').digest('hex')}`;
}

/** By rule id, the set behind its switch, its severity and each of its parameters. */
function provenanceOf({ switches, severity, params }) {
  const provenance = new Map();
  const note = (id, fact) => provenance.set(id, { ...provenance.get(id), ...fact });
  for (const [id, { set }] of switches) note(id, { switch: set });
  for (const [id, { set }] of severity) note(id, { severity: set });
  for (const [id, values] of params) note(id, { params: asObject(values, (v) => v.set) });
  return provenance;
}

/**
 * Parameters a remote client may not set. A state of the workflow-net search costs up to 3 KB, so
 * the upper bound of `maxStates` is minutes of work and gigabytes of memory for one request.
 */
const HTTP_REFUSED_PARAMS = { WF03: ['maxStates'] };

function assertHttpParams({ params }) {
  for (const [id, names] of Object.entries(HTTP_REFUSED_PARAMS)) {
    for (const name of names) if (params.get(id)?.has(name)) refuse(`over HTTP, parameter ${name} of ${id} cannot be set`);
  }
}

/** Is version `a` later than `b`? Number by number; a missing one counts as 0. */
function isLater(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const [m, n] = [x[i] ?? 0, y[i] ?? 0];
    if (m !== n) return m > n;
  }
  return false;
}

/**
 * H29: the shipped rules that are newer than the `generatorVersion` a set names, so that its author
 * sees what the set has not been checked against. `[]` when it names none or nothing is newer.
 */
function changeListHint({ generatorVersion }, register) {
  if (!generatorVersion) return [];
  const ids = [...register.sets.values()].flatMap((s) => s.entries)
    .filter((rule) => rule.since && isLater(rule.since, generatorVersion)).map((rule) => rule.id).sort();
  return ids.length ? [{ code: 'H29', message: `Rules new since generator version ${generatorVersion}: ${ids.join(', ')}.`, elements: [] }] : [];
}

/**
 * Resolve a rule set into a profile, `{ layers, overrides }`, that the rule engines, the mode
 * functions and the agents take like any other. What a profile cannot say travels with it, out of
 * band, and is read with `resolvedSetOf` (rule-profile.js).
 * @param {string|object} given - a name, a path or an object, as `channel` allows; a profile this
 *   function returned comes back as it is
 * @param {{ rulesDirs?: string[], channel?: 'library'|'mcp'|'http', showPaths?: boolean, register?: object }} [options] - as loadSetChain
 * @returns {{ layers: object, overrides: object }} resolvedSetOf gives `{ setName, fingerprint, hints,
 *   params: Map<ruleId, Map<name, { value, set }>>, dataRules, packs, languages, generatorVersion, provenance }`;
 *   `packs`: language → the language packs of the chain, lowest set first; `dataRules`: the rules without code (data-rules.js)
 * @throws {RuleSetRejectedError}
 */
export function resolveRuleSet(given, { register = REGISTER, ...options } = {}) {
  if (resolvedSetOf(given)) return given;
  const chain = loadSetChain(given, { register, ...options });
  const merged = mergeChain(chain);
  assertSetNotWeakened(merged, register);
  if (options.channel === 'http') assertHttpParams(merged);

  const packs = packsOf(chain);
  for (const [language, own] of Object.entries(packs)) overlayLists(shippedLists(language), own); // refuses a pack that removes a missing word

  const overrides = asObject(merged.severity, ({ value }) => ({ severity: value }));
  for (const [id, { state }] of merged.switches) if (state === 'off') overrides[id] = { severity: 'OFF' };
  const profile = { layers: asObject(merged.layers, ({ enabled }) => ({ enabled })), overrides };
  return attachResolvedSet(profile, {
    setName: merged.top.set,
    fingerprint: rulesFingerprint(chain, merged),
    hints: [...merged.hints, ...changeListHint(merged.top, register)],
    params: merged.params,
    dataRules: dataRulesOf(chain),
    packs,
    languages: merged.top.languages,
    generatorVersion: merged.top.generatorVersion ?? null,
    provenance: provenanceOf(merged),
  });
}

/**
 * What a call is judged by, for every entry point: the rule set `rules`, resolved; else `ruleProfile`,
 * a path read through the safe loader, an object or null as it is.
 * @param {string|object|null} ruleProfile
 * @param {{ rules?: string|object|null, rulesDirs?: string[], channel?: string, register?: object }} [options] -
 *   `null` for `rules` is "not given"; the others as resolveRuleSet
 * @returns {object|null} a profile; `resolvedSetOf` tells whether a rule set is behind it
 * @throws {RuleSetRejectedError} both given, or the set is refused
 */
export function profileOrRuleSet(ruleProfile = null, { rules = null, ...options } = {}) {
  if (rules === null) return typeof ruleProfile === 'string' ? loadRuleProfile(ruleProfile) : ruleProfile;
  if (ruleProfile !== null) refuse('give either ruleProfile or rules, not both');
  return resolveRuleSet(rules, options);
}

/**
 * The options `rules`, `rulesDirs` and `rulesChannel` of a call, as resolveRuleProfile and
 * profileOrRuleSet take them. Every way that passes a set on goes through here, so the channel of a
 * remote caller cannot get lost on it.
 */
export const ruleSetOptions = (options) => ({ rules: options?.rules ?? null, rulesDirs: options?.rulesDirs, channel: options?.rulesChannel });

/**
 * The options `rules` (resolved, or null without `--rules=`), `rulesDirs` and, when it is given,
 * `messageLanguage` from the flags of a CLI: the last `--rules=` and `--message-language=` count, every
 * `--rules-dir=` does.
 * @throws {RuleSetRejectedError}
 */
export function ruleSetFromFlags(flags) {
  const valuesOf = (flag) => flags.filter((f) => f.startsWith(flag)).map((f) => f.slice(flag.length));
  const rulesDirs = valuesOf('--rules-dir=');
  if (rulesDirs.includes('')) refuse('--rules-dir needs a folder');
  const messageLanguage = valuesOf('--message-language=').at(-1);
  if (messageLanguage !== undefined && !isMessageLanguage(messageLanguage)) {
    refuse(`--message-language takes a language tag such as de or en-GB, not ${quoteForMessage(messageLanguage)}`);
  }
  return { rules: profileOrRuleSet(null, { rules: valuesOf('--rules=').at(-1), rulesDirs }), rulesDirs, ...(messageLanguage && { messageLanguage }) };
}

/** `{ rulesFingerprint }` when a rule set is behind `profile`, else `{}`: the last key of a verdict. */
export function fingerprintPart(profile) {
  const set = resolvedSetOf(profile);
  return set ? { rulesFingerprint: set.fingerprint } : {};
}

/** Characters of one hint on stderr; the longest list of rule ids fits. */
const HINT_LINE = 2000;

/** Hints of a rule set on stderr, one line each: the DMN pipeline, whose result has no `hints`, and the library's validateModel. */
export function warnHints(hints) {
  for (const h of hints) console.warn(`⚠ [${h.code}] ${boundText(h.message, HINT_LINE)}`);
}

// ─── Parameters in effect ───

/** Where scripts/config.json, and so BPMN_CONFIG, can override a parameter: rule → parameter → [block, key]. */
export const CONFIG_PARAMS = Object.freeze({
  O01: { minExceptionEnds: ['optimization', 'minExceptionEnds'] },
  O02: { minKnockoutChain: ['optimization', 'minKnockoutChain'] },
  O03: { maxHandoffs: ['optimization', 'maxHandoffs'] },
  O04: { minParallelChain: ['optimization', 'minParallelChain'] },
  B02: { maxRulesPerTable: ['dmn', 'maxRulesPerTable'] },
  B06: { maxDrgDepth: ['dmn', 'maxDrgDepth'] },
});

/**
 * The parameters a rule runs with, by name: the default of the register, over it the configuration
 * (BPMN_CONFIG), over it the rule set behind `profile`.
 */
export function paramsFor(ruleId, profile = null, cfg = CFG) {
  const params = paramDefaults(ruleId);
  for (const [name, [block, key]] of Object.entries(CONFIG_PARAMS[ruleId] ?? {})) {
    params[name] = cfg?.[block]?.[key] ?? params[name];
  }
  for (const [name, { value }] of resolvedSetOf(profile)?.params.get(ruleId) ?? []) params[name] = value;
  return params;
}

const paramsOfAll = (ids, profile, cfg) => Object.assign({}, ...ids.map((id) => paramsFor(id, profile, cfg)));

/** The limits of the optimization analysis (O01 to O04) in one object, as runOptimizationAnalysis takes them. */
export const optimizationParams = (profile = null, cfg = CFG) => paramsOfAll(['O01', 'O02', 'O03', 'O04'], profile, cfg);

/** The limits of the DMN rules B02 and B06 in one object, as their checks read them. */
export const dmnRuleConfig = (profile = null, cfg = CFG) => paramsOfAll(['B02', 'B06'], profile, cfg);
