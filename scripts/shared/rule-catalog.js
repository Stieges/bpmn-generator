/**
 * Rule catalogs — joining a module's rule logic (code) with the rule's metadata (rule register).
 *
 * The rule register (references/rulesets/, read by rule-register.js) says which rules exist and, for
 * each, its rule set (notation, or cross-notation), layer, default severity and run location (`main` =
 * runRules/runDmnRules, `scenario` = scripts/scenarios/pipeline.js), its texts and its source. The
 * code says only how a rule checks. Each rule module declares a REGISTER — its own path, the
 * partition (rule set + run location) that path stands for, and its entries `{ id, scope?, check }` —
 * and builds its catalog here when it is imported.
 *
 * A gap in either direction (a rule only in code, a rule only in the rule register), a rule in the
 * wrong module, or an entry still carrying its own metadata literal aborts the build of THAT module
 * only: bpmn/ never imports dmn/, so a DMN gap can never break the BPMN pipeline. A broken shipped
 * file is different: rule-register.js throws at import, for every module, as a broken ontology does.
 * Neither the ontology loader nor the register loader knows this module (no import cycle).
 */
import { CROSS_NOTATION } from './ontology.js';
import { REGISTER_VOCABULARY } from './rule-register.js';

/** Metadata the rule register owns. A rule entry in code must not carry any of these. */
export const RULE_METADATA_FIELDS = Object.freeze(['layer', 'defaultSeverity', 'notation', 'notations', 'kind', 'runsIn', 'ruleSet']);

/** Fields rule entries in code carried before the rule register; its texts, sources and trade-offs replaced them. */
export const CODE_RETIRED_FIELDS = Object.freeze(['description', 'ref', 'tradeoff']);

/**
 * The partition a rule-module path stands for: `bpmn/` ⇒ BPMN, `dmn/` ⇒ DMN,
 * `cross/` ⇒ cross-notation; `scenario-rules.js` and `cross/rules.js` ⇒ runs in `scenario`,
 * `rules.js` in bpmn/ or dmn/ ⇒ runs in `main`.
 * @param {string} module repo-relative path, e.g. 'scripts/bpmn/rules.js'
 * @returns {{ ruleSet: string, runsIn: 'main'|'scenario' }}
 */
export function partitionForModule(module) {
  const m = /^scripts\/(bpmn|dmn|cross)\/(rules|scenario-rules)\.js$/.exec(module);
  if (!m) throw new Error(`${module} is not a rule-module path (scripts/{bpmn,dmn,cross}/{rules,scenario-rules}.js)`);
  const ruleSet = m[1] === 'cross' ? CROSS_NOTATION : m[1].toUpperCase();
  const runsIn = m[1] === 'cross' || m[2] === 'scenario-rules' ? 'scenario' : 'main';
  return { ruleSet, runsIn };
}

const describe = (p) => `rule set ${p.ruleSet}, runs in ${p.runsIn}`;

/**
 * Registered rules a module with this partition must implement. Rules of an announced notation
 * (ArchiMate) are never expected in code.
 */
export function rulesExpectedIn(partition, vocabulary = REGISTER_VOCABULARY) {
  const status = new Map(vocabulary.notations.map((n) => [n.name, n.status]));
  return vocabulary.rules.filter((r) => r.ruleSet === partition.ruleSet && r.runsIn === partition.runsIn
    && r.notations.every((n) => status.get(n) === 'supported'));
}

/**
 * Everything wrong with a module's register against the rule register, as messages; `[]` when it matches.
 * Pure — the parity tests call it with synthetic registers and vocabularies.
 * @param {{ module: string, partition: { ruleSet: string, runsIn: string }, entries: Array<{ id: string }> }} register
 */
export function registerFindings(register, vocabulary = REGISTER_VOCABULARY) {
  const { module, partition, entries } = register;
  const out = [];
  const fromPath = partitionForModule(module);
  if (partition.ruleSet !== fromPath.ruleSet || partition.runsIn !== fromPath.runsIn) {
    out.push(`declares ${describe(partition)}, but its path stands for ${describe(fromPath)}`);
  }
  const byId = new Map(vocabulary.rules.map((r) => [r.id, r]));
  const ids = entries.map((e) => e.id);
  ids.forEach((id, i) => { if (ids.indexOf(id) !== i) out.push(`${id}: registered twice`); });
  for (const e of entries) {
    const rule = byId.get(e.id);
    if (!rule) out.push(`${e.id}: only in code — the rule register has no rule ${e.id}`);
    else if (rule.ruleSet !== fromPath.ruleSet || rule.runsIn !== fromPath.runsIn) {
      out.push(`${e.id}: lies in ${module} (${describe(fromPath)}), but the rule register puts it in ${describe(rule)}`);
    }
    for (const field of [...RULE_METADATA_FIELDS, ...CODE_RETIRED_FIELDS]) {
      if (Object.hasOwn(e, field)) out.push(`${e.id}: carries its own ${field} literal — that belongs to references/rulesets`);
    }
  }
  for (const r of rulesExpectedIn(fromPath, vocabulary)) {
    if (!ids.includes(r.id)) out.push(`${r.id}: only in the rule register — ${module} registers no check for it`);
  }
  return out;
}

/**
 * The catalog a runner walks: the register's entries in register order, each completed with
 * `layer` and `defaultSeverity` from the rule register. Throws, naming the module and every finding,
 * when the register does not match — there is no fallback to metadata embedded in code.
 */
export function buildRuleCatalog(register, vocabulary = REGISTER_VOCABULARY) {
  const findings = registerFindings(register, vocabulary);
  if (findings.length) {
    throw new Error(`${register.module}: the rule catalog does not match references/rulesets — ${findings.join('; ')}`);
  }
  const byId = new Map(vocabulary.rules.map((r) => [r.id, r]));
  return register.entries.map((e) => ({ ...e, layer: byId.get(e.id).layer, defaultSeverity: byId.get(e.id).defaultSeverity }));
}

/**
 * What a profile may name for one rule set, for auditProfile (scripts/shared/rule-profile.js): the
 * rule set's `main` rules (the only ones a runner can switch), its layers, every severity, the
 * scenario rules (named, so a profile touching one gets a precise warning), and each rule's layer
 * and default severity.
 */
export function profileContext(ruleSet, vocabulary = REGISTER_VOCABULARY) {
  const own = vocabulary.rules.filter((r) => r.ruleSet === ruleSet);
  return {
    ruleSet,
    ruleIds: new Set(own.filter((r) => r.runsIn === 'main').map((r) => r.id)),
    layers: new Set(vocabulary.layers.filter((l) => l.ruleSet === ruleSet).map((l) => l.name)),
    severities: new Set(vocabulary.severities.map((s) => s.name)),
    scenarioRuleIds: new Set(vocabulary.rules.filter((r) => r.runsIn === 'scenario').map((r) => r.id)),
    ruleLayer: new Map(own.map((r) => [r.id, r.layer])),
    ruleDefaultSeverity: new Map(own.map((r) => [r.id, r.defaultSeverity])),
  };
}
