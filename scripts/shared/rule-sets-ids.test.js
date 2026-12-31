import { jest } from '@jest/globals';
import { loadSetChain, mergeChain, resolveRuleSet, warnHints } from './rule-sets.js';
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

describe('what a set brings along stays small and harmless in a hint', () => {
  const EVIL = `9\n\u001b[2J✗ FATAL\u0085\u202e${'x'.repeat(5000)}`;
  const many = (n, over) => Array.from({ length: n }, (_, i) => own({ id: `KX-${i}`, previousIds: [`A${i}`], ...over }));

  test('free text in the three fields fails the rule schema', () => {
    const at = (over) => () => run(kx({ idPrefix: 'KX', rules: [own(over)] }));
    for (const bad of [EVIL, 'a b', '', 'x'.repeat(41)]) {
      expect(at({ previousIds: [bad] })).toThrow('"/previousIds/0"');
      expect(at({ deprecated: { since: '1', replacedBy: [bad] } })).toThrow('"/deprecated/replacedBy/0"');
      expect(at({ deprecated: { since: '1', removedIn: bad } })).toThrow('"/deprecated/removedIn"');
    }
    expect(at({ previousIds: Array.from({ length: 21 }, (_, i) => `A${i}`) })).toThrow('"/previousIds" must NOT have more than 20 items');
    expect(at({ deprecated: { since: '1', replacedBy: Array(21).fill('M01') } })).toThrow('"/deprecated/replacedBy" must NOT have more than 20 items');
  });
  test('a chain that did not pass the schema gives bounded, masked hints as well', () => {
    const chain = loadSetChain(kx({ idPrefix: 'KX', rules: [own(), own({ id: 'KX-W02' })], off: ['KX-W01', 'KX-W02'] }));
    const [removed, replaced] = chain.at(-1).entries;
    removed.previousIds = [EVIL];
    removed.deprecated = { since: '1', removedIn: EVIL };
    replaced.deprecated = { since: '1', replacedBy: Array(500).fill(EVIL) };
    chain.at(-1).set.on = [EVIL];
    const { hints } = mergeChain(chain);
    expect(hints.map((h) => h.code)).toEqual(['H28', 'H27', 'H28']);
    for (const { message } of hints) {
      expect(message.length).toBeLessThan(3000);
      expect(message).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202e]/);
    }
  });
  test('at most 20 hints of a code, then one that counts the rest', () => {
    const { hints } = run(kx({ idPrefix: 'KX', rules: many(300, { deprecated: { since: '1' } }), off: many(300).map((r) => r.previousIds[0]), severity: { A0: 'ERROR' } }));
    expect(hints).toHaveLength(42);
    expect(hints.slice(-2)).toEqual([
      { code: 'H26', message: '… and 280 more', elements: [] },
      { code: 'H27', message: '… and 280 more', elements: [] },
    ]);
  });
  test('the name of a parameter is bounded and masked', () => {
    const rule = own({ params: { [EVIL]: { type: 'integer', default: 1, description: { de: 'x' } } } });
    const read = () => { try { run(kx({ idPrefix: 'KX', rules: [rule], params: { 'KX-W01': { [EVIL]: 'a' } } })); } catch (e) { return e.message; } return null; };
    expect(read()).toMatch(/^rule set "kunde-x": parameter 9\\n/);
    expect(read()).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202e]/);
    expect(read().length).toBeLessThan(300);
  });
  test('a generatorVersion is short', () => {
    expect(() => resolveRuleSet(kx({ generatorVersion: `4.${'0'.repeat(100)}` }))).toThrow('"/generatorVersion" must NOT have more than 20 characters');
  });
  test('warnHints writes one bounded line per hint', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    warnHints([{ code: 'H28', message: EVIL, elements: [] }]);
    const [[line]] = warn.mock.calls;
    warn.mockRestore();
    expect(line).toMatch(/^⚠ \[H28\] 9\\u000a/);
    expect(line).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202e]/);
    expect(line.length).toBeLessThan(2200);
  });
});
