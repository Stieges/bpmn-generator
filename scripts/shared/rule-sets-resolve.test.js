import { resolveRuleSet, RuleSetRejectedError } from './rule-sets.js';
import { resolvedSetOf, carryProvenance, isRuleEnabled, getEffectiveSeverity, assertRuleProfile, ProfileRejectedError } from './rule-profile.js';
import { runRules, profileForMode } from '../bpmn/rules.js';
import { runDmnRules, dmnProfileForMode } from '../dmn/rules.js';
import { writeSetTree, kx, changedRegister } from '../../tests/support/ruleset-tree.mjs';

const set = kx({ off: ['M03'], severity: { M01: 'ERROR' }, params: { P01: { threshold: 40 } } });
const byName = (files = {}) => resolveRuleSet('kunde-x', { rulesDirs: [writeSetTree({ 'kunde-x/set.json': set, ...files })] });
const fingerprint = (given, opts) => resolvedSetOf(resolveRuleSet(given, opts)).fingerprint;

test('a resolved set is a profile the runners understand', () => {
  const p = byName();
  expect(isRuleEnabled({ id: 'M03', layer: 'style' }, p)).toBe(false);
  expect(getEffectiveSeverity({ id: 'M01', defaultSeverity: 'WARNING' }, p)).toBe('ERROR');
  expect(p).toEqual({ layers: {}, overrides: { M01: { severity: 'ERROR' }, M03: { severity: 'OFF' } } });
});
test('the switch decides over the severity; switching on again keeps a severity set before', () => {
  const tree = { 'wk/set.json': kx({ set: 'wk', off: ['M01', 'M02'], severity: { M01: 'ERROR' } }), 'kunde-x/set.json': kx({ extends: ['wk'], on: ['M01'], severity: { M02: 'ERROR' } }) };
  expect(byName(tree).overrides).toEqual({ M01: { severity: 'ERROR' }, M02: { severity: 'OFF' } });
});
test('the fingerprint does not depend on the channel, on key order or on the order of a list of switches', () => {
  const reordered = Object.fromEntries(Object.entries(set).reverse());
  expect(fingerprint(reordered, { channel: 'http' })).toBe(resolvedSetOf(byName()).fingerprint);
  expect(resolvedSetOf(byName()).fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(fingerprint(kx({ off: ['M03', 'M04'] }))).toBe(fingerprint(kx({ off: ['M04', 'M03'] })));
});
test('the fingerprint moves with every setting, with a version and with the shipped rules', () => {
  const sets = [kx(), kx({ version: '1.1' }), kx({ languages: ['en'] }), kx({ off: ['M03'] }), kx({ on: ['M03'] }), kx({ severity: { M03: 'ERROR' } }), kx({ params: { P01: { threshold: 40 } } }),
    kx({ params: { P01: { threshold: 41 } } }), kx({ layers: { style: { enabled: false } } }), kx({ layers: { style: { enabled: true } } })];
  const all = [...sets.map((s) => fingerprint(s)), fingerprint(kx(), { register: changedRegister({ M10: (e) => ({ ...e, severity: 'INFO' }) }) })];
  expect(new Set(all).size).toBe(all.length);
});
test('provenance names the set behind every setting and is no key of the profile', () => {
  const r = resolvedSetOf(byName());
  expect(r.provenance.get('M03')).toEqual({ switch: 'kunde-x' });
  expect(r.provenance.get('M01')).toEqual({ severity: 'kunde-x' });
  expect(r.provenance.get('P01')).toEqual({ params: { threshold: 'kunde-x' } });
  expect(Object.keys(byName())).toEqual(['layers', 'overrides']);
  expect(r).toMatchObject({ setName: 'kunde-x', languages: ['de'], generatorVersion: null, hints: [], dataRules: [], packs: {} });
});
test('the resolved set survives the mode clones; a resolved set is taken as it is', () => {
  const p = byName();
  expect(resolvedSetOf(carryProvenance(p, JSON.parse(JSON.stringify(p))))).toBe(resolvedSetOf(p));
  expect(resolvedSetOf(profileForMode(p, 'optimize'))).toBe(resolvedSetOf(p));
  expect(resolvedSetOf(dmnProfileForMode(p))).toBe(resolvedSetOf(p));
  expect(resolveRuleSet(p)).toBe(p);
});
test('hints of the merge arrive; the protection rule and the lists are applied', () => {
  expect(resolvedSetOf(resolveRuleSet(kx({ off: ['M03'] }), { register: changedRegister() })).hints.map((h) => h.code)).toEqual(['H26']);
  expect(() => resolveRuleSet(kx({ off: ['S01'] }))).toThrow(RuleSetRejectedError);
});
test('both runners take a set that names rules of the other notation and of the scenario run, without a warning', () => {
  const warn = console.warn; const lines = []; console.warn = (l) => lines.push(l);
  try {
    const p = resolveRuleSet(kx({ severity: { B03: 'ERROR', M01: 'ERROR', SC01: 'INFO', WF_OR: 'WARNING' }, layers: { best_practice: { enabled: true } } }));
    const task = { id: 'p', nodes: [{ id: 't', type: 'task', name: 'Medium' }], edges: [] };
    expect(runRules(task, p).errors.some((m) => m.includes('Medium'))).toBe(true);
    expect(runDmnRules({ id: 'd', name: 'Leihfrist', nodes: [{ id: 'a', type: 'decision', name: 'Leihfrist' }], requirements: [] }, { profile: p }).errors.some((m) => m.startsWith('[B03]'))).toBe(true);
  } finally { console.warn = warn; }
  expect(lines).toEqual([]);
});
test('a profile that only looks like a resolved set still passes the profile gate', () => {
  expect(resolvedSetOf({ layers: {}, overrides: {}, fingerprint: 'sha256:0' })).toBeNull();
  expect(resolvedSetOf(null)).toBeNull();
  expect(() => assertRuleProfile({ layers: {}, overrides: { 'KX-W01': { severity: 'OFF' } } })).toThrow(ProfileRejectedError);
});
