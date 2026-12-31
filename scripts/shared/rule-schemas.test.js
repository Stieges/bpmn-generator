import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { ruleSchemaPath, rulesetSchemaPath } from './resource-paths.js';

const ajv = new Ajv2020({ allErrors: true, strict: true });
const rule = ajv.compile(JSON.parse(readFileSync(ruleSchemaPath(), 'utf8')));
const set = ajv.compile(JSON.parse(readFileSync(rulesetSchemaPath(), 'utf8')));
const P01 = {
  id: 'P01', title: { de: 'Modellgröße', en: 'Model size' }, category: 'technical', notation: 'BPMN',
  layer: 'pragmatics', runsIn: 'main', severity: 'WARNING', check: { impl: 'P01' },
  description: { de: 'Höchstens 50 Elemente je Prozess.', en: 'At most 50 elements per process.' },
  source: [{ ref: { pmg: 'G1' } }],
  params: { threshold: { type: 'integer', default: 50, min: 1, description: { en: 'Element limit' }, source: '7PMG G7' } },
};

describe('rule-schema.json', () => {
  test('accepts a code rule with a parameter source', () => expect(rule(P01)).toBe(true));
  test('accepts WF_OR, WF_LIMIT and a prefixed id, refuses a hyphen in a generator-shaped id', () => {
    expect(rule({ ...P01, id: 'WF_OR', export: false })).toBe(true);
    expect(rule({ ...P01, id: 'WF_LIMIT', export: false })).toBe(true);
    expect(rule({ ...P01, id: 'WF_X' })).toBe(false);
    expect(rule({ ...P01, id: 'KX-W03' })).toBe(true);
    expect(rule({ ...P01, id: 'P-01' })).toBe(false);
  });
  test('refuses an empty text and an unknown layer', () => {
    expect(rule({ ...P01, title: {} })).toBe(false);
    expect(rule({ ...P01, layer: 'graphics' })).toBe(false);
  });
  test('former ids, replacements and versions are short tokens', () => {
    const deprecated = { since: '4.1.0', replacedBy: ['M01', 'WF_OR', 'KX-W03'], removedIn: '2026-12_rc.1+b' };
    expect(rule({ ...P01, previousIds: ['M03', 'WF_OR', 'KX-ALT', 'old.name_1'], since: '4.1.0', deprecated })).toBe(true);
    for (const bad of ['', 'a b', 'a\nb', '\u001b[31m', '-a', 'x'.repeat(41)]) {
      expect(rule({ ...P01, previousIds: [bad] })).toBe(false);
      expect(rule({ ...P01, since: bad })).toBe(false);
      for (const over of [{ since: bad }, { replacedBy: [bad] }, { removedIn: bad }]) expect(rule({ ...P01, deprecated: { ...deprecated, ...over } })).toBe(false);
    }
  });
});

describe('ruleset-schema.json', () => {
  const kx = { set: 'kunde-x', idPrefix: 'KX', title: { de: 'Konventionen Kunde X' }, version: '1.0',
    extends: ['generator-bpmn', 'controls'], generatorVersion: '4.1.0', languages: ['de'],
    rules: ['rules/KX-W03.json'], off: ['M03'], on: ['M05'], severity: { M01: 'ERROR' },
    params: { P01: { threshold: 40 } }, layers: { workflow_net: { enabled: true } } };
  test('accepts the example of the draft (5.4)', () => expect(set(kx)).toBe(true));
  test('refuses idPrefix WF, a path outside rules/ and severity OFF', () => {
    expect(set({ ...kx, idPrefix: 'WF' })).toBe(false);
    expect(set({ ...kx, rules: ['../evil.json'] })).toBe(false);
    expect(set({ ...kx, severity: { M01: 'OFF' } })).toBe(false);
  });
});
