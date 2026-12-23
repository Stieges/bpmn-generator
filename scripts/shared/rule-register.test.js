import { REGISTER, REGISTER_VOCABULARY, registerRule, paramDefaults, loadShippedRegister, RegisterDataError } from './rule-register.js';
import { VOCABULARY } from './ontology.js';
import { mkdtempSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rulesetsDirPath } from './resource-paths.js';

const strip = (r) => ({ id: r.id, kind: r.kind, notations: r.notations, ruleSet: r.ruleSet, layer: r.layer, defaultSeverity: r.defaultSeverity, runsIn: r.runsIn });

test('the register vocabulary carries the ontology facts of every exported rule, in ontology order', () => {
  expect(REGISTER_VOCABULARY.rules.map(strip)).toEqual(VOCABULARY.rules);
  expect(REGISTER_VOCABULARY.ruleSets).toEqual(VOCABULARY.ruleSets);
});
test('WF_OR and WF_LIMIT are registered but not exported', () => {
  expect(registerRule('WF_OR')).toMatchObject({ set: 'generator-bpmn', layer: 'workflow_net', severity: 'INFO', export: false });
  expect(registerRule('WF_LIMIT')).toMatchObject({ set: 'generator-bpmn', layer: 'workflow_net', severity: 'INFO', export: false });
  expect(REGISTER_VOCABULARY.rules.some((r) => r.id.startsWith('WF_'))).toBe(false);
});
test('parameter defaults come from the register', () => {
  expect(paramDefaults('P01')).toEqual({ threshold: 50 });
  expect(paramDefaults('O03')).toEqual({ maxHandoffs: 6 });
  expect(paramDefaults('S01')).toEqual({});
});
test('a broken shipped entry is a RegisterDataError naming the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reg-'));
  cpSync(rulesetsDirPath(), dir, { recursive: true });
  writeFileSync(join(dir, 'generator-bpmn', 'rules', 'S01.json'), '{"id":"S01"}');
  expect(() => loadShippedRegister(dir)).toThrow(RegisterDataError);
  expect(() => loadShippedRegister(dir)).toThrow(/generator-bpmn\/rules\/S01\.json/);
});
test('a shipped file that is no JSON, a rule in two files and a set under a foreign name are named too', () => {
  const broken = (file, content) => {
    const dir = mkdtempSync(join(tmpdir(), 'reg-'));
    cpSync(rulesetsDirPath(), dir, { recursive: true });
    writeFileSync(join(dir, file), content(readFileSync(join(dir, file), 'utf8')));
    return () => loadShippedRegister(dir);
  };
  expect(broken('generator-dmn/rules/D01.json', () => '{')).toThrow(/^generator-dmn\/rules\/D01\.json: /);
  expect(broken('generator-dmn/rules/D01.json', (t) => t.replace('"id": "D01"', '"id": "S01"'))).toThrow('generator-dmn/rules/D01.json: rule S01 is already registered by generator-bpmn');
  expect(broken('generator-cross/set.json', (t) => t.replace('"set": "generator-cross"', '"set": "other"'))).toThrow('generator-cross/set.json: names the set "other"');
  expect(broken('layers.json', () => '[{"name":"style"}]')).toThrow(/^layers\.json: /);
  expect(broken('layers.json', () => '[{"name":"style"}]')).toThrow(RegisterDataError);
});
test('REGISTER holds 65 entries', () => expect(REGISTER.rules.size).toBe(65));
