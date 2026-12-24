import { REGISTER, REGISTER_VOCABULARY, registerRule, paramDefaults, loadShippedRegister, RegisterDataError } from './rule-register.js';
import { VOCABULARY } from './ontology.js';
import { mkdtempSync, cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rulesetsDirPath } from './resource-paths.js';
import { scriptsCopy } from '../../tests/support/scripts-copy.mjs';

const strip = (r) => ({ id: r.id, kind: r.kind, notations: r.notations, ruleSet: r.ruleSet, layer: r.layer, defaultSeverity: r.defaultSeverity, runsIn: r.runsIn, ...(r.set && { set: r.set }) });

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
const broken = (file, content) => {
  const dir = mkdtempSync(join(tmpdir(), 'reg-'));
  cpSync(rulesetsDirPath(), dir, { recursive: true });
  writeFileSync(join(dir, file), content(readFileSync(join(dir, file), 'utf8')));
  return () => {
    try { return loadShippedRegister(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  };
};
test('a broken shipped entry is a RegisterDataError naming the file', () => {
  const s01 = () => broken('generator-bpmn/rules/S01.json', () => '{"id":"S01"}');
  expect(s01()).toThrow(RegisterDataError);
  expect(s01()).toThrow(/generator-bpmn\/rules\/S01\.json/);
});
test('a shipped file that is no JSON, a rule in two files and a set under a foreign name are named too', () => {
  expect(broken('generator-dmn/rules/D01.json', () => '{')).toThrow(/^generator-dmn\/rules\/D01\.json: /);
  expect(broken('generator-dmn/rules/D01.json', (t) => t.replace('"id": "D01"', '"id": "S01"'))).toThrow('generator-dmn/rules/D01.json: rule S01 is already registered by generator-bpmn');
  expect(broken('generator-cross/set.json', (t) => t.replace('"set": "generator-cross"', '"set": "other"'))).toThrow('generator-cross/set.json: names the set "other"');
  const layers = () => broken('layers.json', () => '[{"name":"style"}]');
  expect(layers()).toThrow(/^layers\.json: /);
  expect(layers()).toThrow(RegisterDataError);
});
test('REGISTER holds 66 entries', () => expect(REGISTER.rules.size).toBe(66));

const S01 = 'generator-bpmn/rules/S01.json';
test.each(['semantics', 'controls'])('a rule with a layer its notation does not have (%s) is named with its file', (layer) => {
  expect(broken(S01, (t) => t.replace('"layer": "soundness"', `"layer": "${layer}"`)))
    .toThrow(`${S01}: rule S01 names layer "${layer}", which layers.json does not have for notation BPMN`);
});
test('the file name of a shipped rule is its id', () => {
  expect(broken(S01, (t) => t.replace('"id": "S01"', '"id": "S77"'))).toThrow(`${S01}: holds rule S77; the file must be named S77.json`);
});
test('check.impl of a shipped rule is its own id', () => {
  expect(broken(S01, (t) => t.replace('"impl": "S01"', '"impl": "S02"'))).toThrow(`${S01}: rule S01 must have check.impl "S01"`);
});
test.each(['advisory', 'source'])('an optimization rule without %s is refused at load', (field) => {
  const without = (t) => { const rule = JSON.parse(t); delete rule[field]; return JSON.stringify(rule); };
  expect(broken('generator-bpmn/rules/O01.json', without)).toThrow(`generator-bpmn/rules/O01.json: rule O01 is an optimization rule and needs ${field}`);
});
test.each([['no params', (r) => { delete r.params; }], ['a text as default', (r) => { r.params.threshold.default = 'many'; }]])('a P rule with %s is refused at load', (_name, edit) => {
  const edited = (t) => { const rule = JSON.parse(t); edit(rule); return JSON.stringify(rule); };
  expect(broken('generator-bpmn/rules/P01.json', edited)).toThrow('generator-bpmn/rules/P01.json: rule P01 needs params.threshold with an integer as default');
});
test('the register is frozen all the way down', () => {
  const o01 = registerRule('O01');
  for (const o of [o01, o01.title, o01.source, o01.source[0].ref, o01.advisory.tradeoff, REGISTER.layers, REGISTER.layers[0], REGISTER.sets.get('generator-bpmn').set.rules]) {
    expect(Object.isFrozen(o)).toBe(true);
  }
});
test.each([['is no JSON', '{'], ['is no JSON Schema', '{ "type": "nonsense" }']])('a schema file that %s is named', (_what, content) => {
  const copy = scriptsCopy();
  try {
    for (const file of ['rule-schema.json', 'ruleset-schema.json']) {
      const good = copy.read(`references/${file}`);
      copy.write(`references/${file}`, content);
      const r = copy.node('-e', "import('./shared/rule-register.js').catch((e) => console.log(`${e.name}: ${e.message}`))");
      expect(r.stdout).toMatch(new RegExp(`^RegisterDataError: ${file.replace('.', '\\.')}: `));
      copy.write(`references/${file}`, good);
    }
  } finally { rmSync(copy.root, { recursive: true, force: true }); }
}, 60000);
