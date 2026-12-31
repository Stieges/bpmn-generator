/**
 * Pins what the rule register says, so that a change nobody meant shows up as a readable diff.
 *
 * - Category: the table CATEGORIES below, edited by hand. Moving a rule means moving its id.
 * - Title, description and source: tests/fixtures/rulesets/register-texts.json. After a deliberate
 *   change write it anew, in scripts/, and read the diff before the commit:
 *     UPDATE_REGISTER_PIN=1 npm test -- shared/register-pin
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGISTER, paramDefaults } from './rule-register.js';
import { RULE_REGISTER as BPMN_MAIN } from '../bpmn/rules.js';
import { RULE_REGISTER as BPMN_SCENARIO } from '../bpmn/scenario-rules.js';
import { RULE_REGISTER as DMN_MAIN } from '../dmn/rules.js';
import { RULE_REGISTER as DMN_SCENARIO } from '../dmn/scenario-rules.js';
import { RULE_REGISTER as CROSS } from '../cross/rules.js';

/** Every rule not named here is `technical`. */
const CATEGORIES = {
  domain: 'K01 M13 O01 O02 O03 O04 SC04 SC05',
  graphical: '',
  symbol: 'M07',
  wording: 'M01 M02 M03 M04 M05 M06 M10 B03',
};

const PIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tests', 'fixtures', 'rulesets', 'register-texts.json');
const rules = [...REGISTER.rules.values()];
const texts = Object.fromEntries(rules.map((r) => [r.id, { title: r.title, description: r.description, source: r.source ?? null }]));
if (process.env.UPDATE_REGISTER_PIN === '1') {
  if (process.env.CI) throw new Error('UPDATE_REGISTER_PIN rewrites the pin; it must not be set in CI');
  mkdirSync(dirname(PIN), { recursive: true });
  writeFileSync(PIN, `${JSON.stringify(texts, null, 2)}\n`);
}
const pinned = JSON.parse(readFileSync(PIN, 'utf8'));

test('the pin names exactly the registered rules', () => {
  expect(Object.keys(pinned).sort()).toEqual(rules.map((r) => r.id).sort());
});
test.each(rules.map((r) => r.id))('%s: title, description and source are the pinned ones', (id) => {
  expect(texts[id]).toEqual(pinned[id]);
});
test('every rule has its pinned category', () => {
  const byId = new Map(Object.entries(CATEGORIES).flatMap(([category, ids]) => ids.split(' ').filter(Boolean).map((id) => [id, category])));
  expect([...byId.keys()].filter((id) => !REGISTER.rules.has(id))).toEqual([]);
  expect(Object.fromEntries(rules.map((r) => [r.id, r.category]))).toEqual(Object.fromEntries(rules.map((r) => [r.id, byId.get(r.id) ?? 'technical'])));
});
test('every BPMN rule of the main run except P02 names a source', () => {
  const main = rules.filter((r) => r.set === 'generator-bpmn' && r.runsIn === 'main' && r.export !== false);
  expect(main).toHaveLength(40);
  expect(main.filter((r) => !r.source).map((r) => r.id)).toEqual(['P02']);
});
test('the thresholds of P01 to P03, which the checks read from the register', () => {
  expect(['P01', 'P02', 'P03'].map((id) => paramDefaults(id))).toEqual([{ threshold: 50 }, { threshold: 3 }, { threshold: 30 }]);
});
test('P01 to P03 judge by the threshold of the register, and by an override before it', () => {
  const check = (id, proc, config = {}) => BPMN_MAIN.entries.find((e) => e.id === id).check(proc, proc, config);
  const steps = (n) => ({ nodes: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, type: 'task' })), edges: [] });
  expect(check('P01', steps(50)).pass).toBe(true);
  expect(check('P01', steps(51)).message).toContain('has 51 elements (threshold: 50)');
  expect(check('P01', steps(3), { overrides: { P01: { threshold: 2 } } }).message).toContain('(threshold: 2)');
  const chain = (n) => ({ nodes: [{ id: 's', type: 'startEvent' }, ...Array.from({ length: n }, (_, i) => ({ id: `g${i}`, type: 'exclusiveGateway' }))],
    edges: Array.from({ length: n }, (_, i) => ({ id: `f${i}`, source: i ? `g${i - 1}` : 's', target: `g${i}` })) });
  expect(check('P02', chain(3)).pass).toBe(true);
  expect(check('P02', chain(4)).message).toContain('is 4 (threshold: 3)');
  expect(check('P02', chain(3), { overrides: { P02: { threshold: 2 } } }).message).toContain('is 3 (threshold: 2)');
  const split = (n) => ({ nodes: [{ id: 'g', type: 'exclusiveGateway' }], edges: Array.from({ length: n }, (_, i) => ({ id: `f${i}`, source: 'g', target: `t${i}` })) });
  expect(check('P03', split(30)).pass).toBe(true);
  expect(check('P03', split(31)).message).toContain('is 31 (threshold: 30)');
  expect(check('P03', split(3), { overrides: { P03: { threshold: 2 } } }).message).toContain('is 3 (threshold: 2)');
});
test.each([[BPMN_MAIN, 'generator-bpmn', 'main'], [BPMN_MAIN, 'controls', 'main'], [BPMN_SCENARIO, 'generator-bpmn', 'scenario'], [DMN_MAIN, 'generator-dmn', 'main'],
  [DMN_SCENARIO, 'generator-dmn', 'scenario'], [CROSS, 'generator-cross', 'scenario']])('%#: the set lists its rules in the order of the code', (module, set, runsIn) => {
  const listed = REGISTER.sets.get(set).entries.filter((e) => e.runsIn === runsIn && e.export !== false).map((e) => e.id);
  expect(listed).toEqual(module.entries.map((e) => e.id).filter((id) => REGISTER.rules.get(id)?.set === set));
});
