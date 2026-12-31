/** The shipped rule set `controls`: how it is counted, switched and described, and the word lists it brings. */
import { describe, expect, test } from '@jest/globals';
import { readFileSync, readdirSync } from 'node:fs';
import { runRules, RULES } from './rules.js';
import { VOCABULARY } from '../shared/ontology.js';
import { REGISTER, registerRule } from '../shared/rule-register.js';
import { shippedLists, shippedPacks } from '../shared/langpacks.js';
import { resolvedSetOf } from '../shared/rule-profile.js';
import { resolveRuleSet } from '../shared/rule-sets.js';
import { writeSetTree, kx } from '../../tests/support/ruleset-tree.mjs';

const resolved = (over, options) => resolvedSetOf(resolveRuleSet(kx(over), options));

describe('the set in the register', () => {
  test('controls counts on its own; BPMN stays 42 in 5 layers', () => {
    expect(VOCABULARY.ruleSets.controls).toEqual({ rules: ['K01'], layers: ['controls'] });
    expect([VOCABULARY.ruleSets.BPMN.rules.length, VOCABULARY.ruleSets.BPMN.layers.length]).toEqual([42, 5]);
  });

  test('K01 is a warning of the layer controls, on by default, last in the catalog', () => {
    expect(RULES.at(-1)).toMatchObject({ id: 'K01', layer: 'controls', defaultSeverity: 'WARNING' });
    expect(registerRule('K01')).toMatchObject({ set: 'controls', category: 'domain', since: '4.1.0' });
  });

  test('its description says what it does not check, in both languages', () => {
    const { de, en } = registerRule('K01').description;
    for (const word of ['Personen', 'Vertretung', 'Berechtigungen', 'Besetzung']) expect(de).toContain(word);
    for (const word of ['persons', 'deputies', 'permissions', 'staffing']) expect(en).toContain(word);
  });
});

describe('switching it', () => {
  test('off takes the set name, the rule and the profile layer', () => {
    const dir = writeSetTree({ 'kunde-x/set.json': kx({ off: ['controls'] }) });
    expect(resolveRuleSet('kunde-x', { rulesDirs: [dir] }).overrides).toEqual({ K01: { severity: 'OFF' } });
    expect(resolveRuleSet(kx({ off: ['K01'] })).overrides).toEqual({ K01: { severity: 'OFF' } });
    expect(resolveRuleSet(kx({ layers: { controls: { enabled: false } } })).layers).toEqual({ controls: { enabled: false } });
  });

  test('the name stays reserved', () => {
    expect(() => resolveRuleSet(kx({ set: 'controls' }))).toThrow('"controls" is reserved');
    expect(resolveRuleSet(kx({ extends: ['controls'] }), { channel: 'http' }).overrides).toEqual({});
  });
});

describe('the approval words', () => {
  test('come from the language packs of the set and lie below those of a customer', () => {
    expect(shippedPacks('de').map((p) => p.version)).toEqual([REGISTER.sets.get('controls').set.version]);
    expect(shippedLists('de').approvalWords).toEqual(['freigeben', 'genehmigen', 'Freigabe', 'Genehmigung']);
    expect(shippedLists('en').approvalWords).toEqual(['approve', 'approval', 'authorize', 'authorise', 'authorization', 'authorisation']);
    expect(shippedPacks('fr')).toEqual([]);
    expect(shippedPacks('../de')).toEqual([]);
  });

  test('a customer can take a word out, but none that is not there', () => {
    const lang = (remove) => ({ lang: { de: { language: 'de', version: '1.0', remove: { approvalWords: remove } } } });
    expect(resolved(lang(['Freigabe'])).packs.de).toHaveLength(1);
    expect(() => resolved(lang(['Zeichnung']))).toThrow('removes "Zeichnung" from approvalWords, which does not contain it');
  });

  test('a rule of a set can name the list', () => {
    const rule = {
      id: 'KX-W01', title: { de: 'x' }, category: 'wording', notation: 'BPMN', layer: 'style', runsIn: 'main', severity: 'INFO',
      description: { de: 'x' }, check: { nameEndsWith: { list: 'approvalWords' } }, messages: { default: { de: '{name} ({id})' } },
      tests: [{ element: { type: 'userTask', name: 'Raum genehmigen' }, expect: 'ok' }, { element: { type: 'userTask', name: 'Raum buchen' }, expect: 'hit' }],
    };
    const lc = { language: 'de', nodes: ['Bestellung freigeben', 'Bestellung erfassen'].map((name, i) => ({ id: `t${i}`, type: 'userTask', name })), edges: [] };
    const { findings } = runRules(lc, resolveRuleSet(kx({ idPrefix: 'KX', rules: [rule] })), undefined, { withFindings: true });
    expect(findings.filter((f) => f.code === 'KX-W01').map((f) => f.message)).toEqual(['Bestellung erfassen (t1)']);
  });
});

test('no existing fixture gets a K01 finding', () => {
  const dir = new URL('../../tests/fixtures/', import.meta.url);
  const models = readdirSync(dir).filter((n) => n.endsWith('.json')).map((n) => [n, JSON.parse(readFileSync(new URL(n, dir), 'utf8'))])
    .filter(([, lc]) => Array.isArray(lc.nodes) || Array.isArray(lc.pools));
  expect(models.length).toBeGreaterThan(20);
  for (const [name, lc] of models) {
    expect([name, runRules(lc, null, undefined, { withFindings: true }).findings.filter((f) => f.code === 'K01')]).toEqual([name, []]);
  }
});
