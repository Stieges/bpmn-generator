import { loadSetChain, mergeChain } from './rule-sets.js';
import { writeSetTree, kx } from '../../tests/support/ruleset-tree.mjs';

const merged = (files, name = 'kunde-x') => mergeChain(loadSetChain(name, { rulesDirs: [writeSetTree(files)] }));
const rule = (id) => ({ id, title: { de: 'Länge' }, category: 'wording', notation: 'BPMN', layer: 'style', runsIn: 'main',
  severity: 'WARNING', description: { de: 'Höchstens 40 Zeichen.' }, check: { nameLength: { max: 40 } } });

test('a higher set switches a rule back on; the last switch wins', () => {
  const m = merged({ 'wk/set.json': kx({ set: 'wk', off: ['M05', 'M03'] }), 'kunde-x/set.json': kx({ extends: ['wk'], on: ['M05'] }) });
  expect(m.switches.get('M05')).toEqual({ state: 'on', set: 'kunde-x' });
  expect(m.switches.get('M03')).toEqual({ state: 'off', set: 'wk' });
});
test('on and off of the same rule in one set is an error, named directly or through its set', () => {
  expect(() => merged({ 'kunde-x/set.json': kx({ on: ['M05'], off: ['M05'] }) })).toThrow('rule set "kunde-x" names "M05" in both on and off');
  expect(() => merged({ 'kunde-x/set.json': kx({ on: ['generator-cross'], off: ['generator-cross'] }) })).toThrow('rule set "kunde-x" names "generator-cross" in both on and off');
  expect(() => merged({ 'kunde-x/set.json': kx({ on: ['SC02'], off: ['generator-cross'] }) })).toThrow('rule set "kunde-x" names "SC02" in both on and off');
});
test('params merge per parameter; severity per rule; layers per layer', () => {
  const m = merged({ 'wk/set.json': kx({ set: 'wk', params: { O03: { maxHandoffs: 4 }, P01: { threshold: 30 } }, severity: { M01: 'INFO', M02: 'ERROR' }, layers: { workflow_net: { enabled: true }, style: { enabled: false } } }),
    'kunde-x/set.json': kx({ extends: ['wk'], params: { P01: { threshold: 40 } }, severity: { M01: 'ERROR' }, layers: { style: { enabled: true } } }) });
  expect(m.params.get('O03').get('maxHandoffs')).toEqual({ value: 4, set: 'wk' });
  expect(m.params.get('P01').get('threshold')).toEqual({ value: 40, set: 'kunde-x' });
  expect(m.severity.get('M01')).toEqual({ value: 'ERROR', set: 'kunde-x' });
  expect(m.severity.get('M02')).toEqual({ value: 'ERROR', set: 'wk' });
  expect(m.layers.get('workflow_net')).toEqual({ enabled: true, set: 'wk' });
  expect(m.layers.get('style')).toEqual({ enabled: true, set: 'kunde-x' });
});
test('a set name in off switches all its rules', () => {
  const m = merged({ 'kunde-x/set.json': kx({ off: ['generator-cross'] }) });
  expect([m.switches.get('SC02')?.state, m.switches.get('SC03')?.state]).toEqual(['off', 'off']);
  expect(m.switches.size).toBe(2);
});
test('languages are not inherited; top is the set handed over', () => {
  const m = merged({ 'wk/set.json': kx({ set: 'wk', languages: ['de', 'en'] }), 'kunde-x/set.json': kx({ extends: ['wk'], languages: ['de'] }) });
  expect(m.top.languages).toEqual(['de']);
  expect(mergeChain(loadSetChain('generator-bpmn')).top.set).toBe('generator-bpmn');
});
test('the rules of all sets are united; an id in two sets, or twice in one, is an error', () => {
  const own = (set, over = {}) => kx({ set, idPrefix: 'KX', rules: [rule('KX-W01')], ...over });
  expect(merged({ 'wk/set.json': own('wk'), 'kunde-x/set.json': kx({ extends: ['wk'], off: ['KX-W01'] }) }).rules.get('KX-W01').set).toBe('wk');
  expect(() => merged({ 'wk/set.json': own('wk'), 'kunde-x/set.json': own('kunde-x', { extends: ['wk'] }) })).toThrow('rule "KX-W01" is defined by rule sets "wk" and "kunde-x"');
  expect(() => mergeChain(loadSetChain(own('kunde-x', { rules: [rule('KX-W01'), rule('KX-W01')] })))).toThrow('rule "KX-W01" is defined twice in rule set "kunde-x"');
});
test('a layer nobody has is an error, a prototype key included', () => {
  expect(() => merged({ 'kunde-x/set.json': kx({ layers: { stlye: { enabled: false } } }) })).toThrow('rule set "kunde-x" names the unknown layer "stlye" in layers');
  expect(() => merged({ 'kunde-x/set.json': JSON.stringify(kx({ layers: { x: { enabled: false } } })).replace('"x"', '"__proto__"') })).toThrow('names the unknown layer "__proto__" in layers');
});
