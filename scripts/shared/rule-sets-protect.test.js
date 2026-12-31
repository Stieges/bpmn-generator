import { loadSetChain, mergeChain, assertSetNotWeakened, RuleSetRejectedError } from './rule-sets.js';
import { REGISTER } from './rule-register.js';
import { writeSetTree, kx, changedRegister } from '../../tests/support/ruleset-tree.mjs';

const check = (set, opts = {}, register) => assertSetNotWeakened(mergeChain(loadSetChain(set, { ...opts, register })), register);

test('switching off or lowering a soundness rule is refused, on every channel', () => {
  for (const channel of ['library', 'http']) {
    expect(() => check(kx({ off: ['S01'] }), { channel })).toThrow('rule set "kunde-x" is not accepted: it switches off soundness rule "S01"; the soundness layer cannot be weakened');
  }
  expect(() => check(kx({ off: ['S01'] }))).toThrow(RuleSetRejectedError);
  expect(() => check(kx({ severity: { D01: 'WARNING' } }))).toThrow('it sets soundness rule "D01" to WARNING, below its default ERROR');
  expect(() => check(kx({ layers: { soundness: { enabled: false } } }))).toThrow('it disables the soundness layer');
  expect(() => check(kx({ off: ['S01'], severity: { S02: 'INFO' } }))).toThrow('is not accepted: it switches off soundness rule "S01"; it sets soundness rule "S02" to INFO, below its default ERROR; the soundness layer');
});
test('off on a base set holding soundness rules is refused, with a bounded list; off on another set is not', () => {
  expect(() => check(kx({ off: ['generator-bpmn'] }))).toThrow(/switches off soundness rule "S01"/);
  expect(() => check(kx({ off: ['generator-bpmn'], severity: { D01: 'INFO', D02: 'INFO', D03: 'INFO', D04: 'INFO', D05: 'INFO' } }))).toThrow(/; … and 2 more; the soundness layer cannot be weakened$/);
  expect(() => check(kx({ off: ['generator-cross'] }))).not.toThrow();
});
test('a set further down the chain is judged too; what a higher set repairs counts as repaired', () => {
  const tree = (over) => ({ rulesDirs: [writeSetTree({ 'wk/set.json': kx({ set: 'wk', off: ['S01'] }), 'kunde-x/set.json': kx({ extends: ['wk'], ...over }) })] });
  expect(() => check('kunde-x', tree({}))).toThrow('rule set "wk" is not accepted: it switches off soundness rule "S01"');
  expect(() => check('kunde-x', tree({ on: ['S01'] }))).not.toThrow();
});
test('a former id does not get around the rule', () => {
  const register = changedRegister({ S01: (e) => ({ ...e, id: 'S99', previousIds: ['S01'] }) });
  expect(() => check(kx({ off: ['S01'] }), {}, register)).toThrow('it switches off soundness rule "S99"');
});
test('raising a soundness rule, keeping its default and switching it on are fine', () => {
  expect(REGISTER.rules.get('S14').severity).toBe('WARNING');
  for (const set of [{ severity: { S14: 'ERROR' } }, { severity: { S14: 'WARNING' } }, { on: ['S01'] }, { layers: { soundness: { enabled: true } } }]) expect(() => check(kx(set))).not.toThrow();
  expect(() => check(kx({ severity: { S14: 'INFO' } }))).toThrow(/below its default WARNING/);
});
test('a parameter of a soundness rule is refused', () => {
  const register = changedRegister({ S05: (e) => ({ ...e, params: { limit: { type: 'integer', default: 3, description: { en: 'Limit' } } } }) });
  expect(() => check(kx({ params: { S05: { limit: 9 } } }), {}, register)).toThrow('it sets a parameter of soundness rule "S05"');
});
test('ADVISORY is for the optimization layer only; otherwise the findings would vanish silently', () => {
  expect(() => check(kx({ severity: { M01: 'ADVISORY' } }))).toThrow('rule set "kunde-x": M01 is a style rule, and severity ADVISORY is reported for the optimization layer only');
  expect(() => check(kx({ severity: { B01: 'ADVISORY' } }))).toThrow(/B01 is a best_practice rule/);
  expect(() => check(kx({ severity: { O01: 'ADVISORY' } }))).not.toThrow();
});
