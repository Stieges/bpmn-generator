import { loadSetChain, mergeChain } from './rule-sets.js';
import { kx, changedRegister } from '../../tests/support/ruleset-tree.mjs';

const run = (set, register) => mergeChain(loadSetChain(set, { register }));
const own = (over) => ({ id: 'KX-W01', title: { de: 'Länge' }, category: 'wording', notation: 'BPMN', layer: 'style', runsIn: 'main',
  severity: 'WARNING', description: { de: 'Höchstens 40 Zeichen.' }, check: { nameLength: { max: 40 } }, ...over });

test('an unknown id is an error in off, on, severity and params', () => {
  expect(() => run(kx({ off: ['M99'] }))).toThrow('rule set "kunde-x" names the unknown rule "M99" in off');
  expect(() => run(kx({ on: ['no-such-set'] }))).toThrow('rule set "kunde-x" names the unknown rule "no-such-set" in on');
  expect(() => run(kx({ severity: { X01: 'ERROR' } }))).toThrow('rule set "kunde-x" names the unknown rule "X01" in severity');
  expect(() => run(kx({ params: { X01: { a: 1 } } }))).toThrow('rule set "kunde-x" names the unknown rule "X01" in params');
  expect(() => run(kx({ severity: { 'generator-dmn': 'ERROR' } }))).toThrow('names the unknown rule "generator-dmn" in severity');
});
test('prototype keys are unknown rules', () => {
  for (const key of ['__proto__', 'constructor', 'toString']) {
    expect(() => run(kx({ off: [key] }))).toThrow(`names the unknown rule "${key}" in off`);
    expect(() => run(JSON.parse(JSON.stringify(kx({ severity: { x: 'ERROR' } })).replace('"x"', `"${key}"`)))).toThrow(`names the unknown rule "${key}" in severity`);
    expect(() => run(JSON.parse(JSON.stringify(kx({ params: { x: {} } })).replace('"x"', `"${key}"`)))).toThrow(`names the unknown rule "${key}" in params`);
  }
});
test('a set names rules of every notation and place', () => {
  const m = run(kx({ severity: { B03: 'ERROR', M01: 'ERROR', SC02: 'INFO', WF_OR: 'WARNING' } }));
  expect([...m.severity.keys()]).toEqual(['B03', 'M01', 'SC02', 'WF_OR']);
  expect(m.hints).toEqual([]);
});
test('H26, H27, H28', () => {
  const m = run(kx({ off: ['M03', 'M04'], on: ['M09'] }), changedRegister());
  expect(m.hints).toEqual([
    { code: 'H26', message: 'Rule set "kunde-x" names the former id M03; it now applies to M14.', elements: [] },
    { code: 'H27', message: 'Rule set "kunde-x" names the deprecated rule M04; use M01 instead.', elements: [] },
    { code: 'H28', message: 'Rule set "kunde-x" names the rule M09, which was removed in 4.2.0; the setting has no effect.', elements: [] },
  ]);
  expect(m.switches.get('M14')).toEqual({ state: 'off', set: 'kunde-x' });
  expect(m.switches.get('M04')?.state).toBe('off');
  expect(m.switches.has('M03') || m.switches.has('M09')).toBe(false);
});
test('a rule named twice gives its hint once; severity and params are redirected as well', () => {
  const register = changedRegister({ P01: (e) => ({ ...e, id: 'P04', previousIds: ['P01'] }), M04: (e) => ({ ...e, deprecated: { since: '4.1.0' } }), M09: (e) => ({ ...e, deprecated: { since: '4.1.0', removedIn: '4.2.0' } }) });
  const m = run(kx({ off: ['P01', 'M04'], severity: { P01: 'ERROR', M09: 'ERROR' }, params: { P01: { threshold: 9 }, M09: { any: 1 } } }), register);
  expect(m.hints.map((h) => h.message)).toEqual([
    'Rule set "kunde-x" names the former id P01; it now applies to P04.',
    'Rule set "kunde-x" names the deprecated rule M04.',
    'Rule set "kunde-x" names the rule M09, which was removed in 4.2.0; the setting has no effect.',
  ]);
  expect([...m.severity.keys(), ...m.params.keys()]).toEqual(['P04', 'P04']);
});
test('a set name leaves out removed rules and gives no hint', () => {
  const m = run(kx({ off: ['generator-bpmn'] }), changedRegister());
  expect(m.hints).toEqual([]);
  expect([m.switches.has('M09'), m.switches.has('M14')]).toEqual([false, true]);
});
test('a former and a present id of one rule contradict each other', () => {
  expect(() => run(kx({ off: ['M03'], on: ['M14'] }), changedRegister())).toThrow('rule set "kunde-x" names "M14" in both on and off');
  expect(() => run(kx({ severity: { M03: 'INFO', M14: 'ERROR' } }), changedRegister())).toThrow('rule set "kunde-x" names M14 twice in severity, once by a former id');
});
test('a set cannot take over an id of the generator as a former id of its own rule', () => {
  const set = (previousIds, off) => kx({ idPrefix: 'KX', rules: [own({ previousIds })], off });
  expect([...run(set(['S01'], ['S01'])).switches.keys()]).toEqual(['S01']);
  expect([...run(set(['M03'], ['M03']), changedRegister()).switches.keys()]).toEqual(['M14']);
  expect([...run(set(['KX-ALT'], ['KX-ALT'])).switches.keys()]).toEqual(['KX-W01']);
});
