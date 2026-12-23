/**
 * One-time extraction of the rule register (references/rulesets/) from the ontology, the five rule
 * modules and the advisory trade-offs. Development tool, not part of the package.
 *
 *   node rulesets/extract-register.mjs
 *
 * Every fact is copied from code or ontology. Titles and descriptions are written by hand: a text an
 * existing file already has is kept, a missing one is written as "__translate__".
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VOCABULARY, CROSS_NOTATION } from '../shared/ontology.js';
import { RULE_REGISTER as BPMN_MAIN } from '../bpmn/rules.js';
import { RULE_REGISTER as BPMN_SCENARIO } from '../bpmn/scenario-rules.js';
import { RULE_REGISTER as DMN_MAIN } from '../dmn/rules.js';
import { RULE_REGISTER as DMN_SCENARIO } from '../dmn/scenario-rules.js';
import { RULE_REGISTER as CROSS } from '../cross/rules.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'references', 'rulesets');
const VERSION = '4.0.0';
const MISSING = '__translate__';
const SETS = { 'generator-bpmn': 'BPMN', 'generator-dmn': 'DMN', 'generator-cross': CROSS_NOTATION };

const WORDING = new Set(['M01', 'M02', 'M03', 'M04', 'M05', 'M06', 'M10', 'B03']);
const DOMAIN = new Set(['O01', 'O02', 'O03', 'O04']);
const categoryOf = (id) => (WORDING.has(id) ? 'wording' : id === 'M07' ? 'symbol' : DOMAIN.has(id) ? 'domain' : 'technical');

const PARAMS = {
  P01: { threshold: { default: 50, source: '7PMG G7' } }, P02: { threshold: { default: 3 } }, P03: { threshold: { default: 30 } },
  O01: { minExceptionEnds: { default: 2 } }, O02: { minKnockoutChain: { default: 2 } },
  O03: { maxHandoffs: { default: 6 } }, O04: { minParallelChain: { default: 3 } },
  B02: { maxRulesPerTable: { default: 20 } }, B06: { maxDrgDepth: { default: 5 } },
};

const code = new Map([BPMN_MAIN, BPMN_SCENARIO, DMN_MAIN, DMN_SCENARIO, CROSS].flatMap((r) => r.entries).map((e) => [e.id, e]));
const notationOf = (ruleSet) => (ruleSet === CROSS_NOTATION ? 'cross' : ruleSet);
const read = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {});
const write = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(value, null, 2) + '\n'); };
const text = (old) => ({ de: old?.de ?? MISSING, en: old?.en ?? MISSING });

function entryOf(rule, old) {
  const { ref, tradeoff } = code.get(rule.id) ?? {};
  const params = Object.entries(PARAMS[rule.id] ?? {}).map(([name, p]) => [name, {
    type: 'integer', default: p.default, min: 0, description: text(old.params?.[name]?.description), ...(p.source ? { source: p.source } : {}),
  }]);
  return {
    id: rule.id, title: text(old.title), category: categoryOf(rule.id), notation: notationOf(rule.ruleSet), layer: rule.layer,
    runsIn: rule.runsIn, severity: rule.defaultSeverity, check: { impl: rule.id }, description: text(old.description),
    ...(params.length ? { params: Object.fromEntries(params) } : {}),
    ...(ref && Object.keys(ref).length ? { source: [{ ref }] } : {}),
    ...(tradeoff ? { advisory: { tradeoff } } : {}),
    ...(rule.export === false ? { export: false } : {}),
  };
}

// The two findings of the net analysis that are no ontology rules (checkSoundness in workflow-net.js).
const netFinding = (id) => ({ id, ruleSet: 'BPMN', layer: 'workflow_net', runsIn: 'main', defaultSeverity: 'INFO', export: false });

for (const [set, ruleSet] of Object.entries(SETS)) {
  const rules = VOCABULARY.rules.filter((r) => r.ruleSet === ruleSet);
  if (set === 'generator-bpmn') rules.push(netFinding('WF_OR'), netFinding('WF_LIMIT'));
  for (const rule of rules) {
    const path = join(ROOT, set, 'rules', `${rule.id}.json`);
    write(path, entryOf(rule, read(path)));
  }
  const path = join(ROOT, set, 'set.json');
  write(path, { set, title: text(read(path).title), version: VERSION, languages: ['de', 'en'], rules: rules.map((r) => `rules/${r.id}.json`) });
}
write(join(ROOT, 'layers.json'), VOCABULARY.layers.map((l) => ({ name: l.name, label: l.label, notation: notationOf(l.ruleSet), kind: l.kind })));
