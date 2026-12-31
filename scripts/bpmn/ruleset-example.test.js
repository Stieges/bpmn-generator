/** The example rule set of tests/fixtures/rulesets/bibliothek, which fachliches-regelwerk.md describes. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@jest/globals';
import { runPipeline, resolveRuleSet, resolvedSetOf } from './pipeline.js';

const dir = fileURLToPath(new URL('../../tests/fixtures/rulesets/', import.meta.url));
const read = (file) => JSON.parse(readFileSync(`${dir}bibliothek/${file}`, 'utf8'));
const model = read('medium-vormerken.json');
const INCLUSIVE = expect.stringMatching(/^Inclusive \(OR\) gateway "gw_verfuegbar"/); // a rule of the generator
const OWN = ['Aufgabe „Medium suchen“ endet nicht mit einem Bibliotheksverb.', 'Symbol gw_verfuegbar ist in der Bibliothek nicht vorgesehen.'];

test('the library example set finds exactly its two cases', async () => {
  const { validation, bpmnXml } = await runPipeline(model, { rules: 'bibliothek', rulesDirs: [dir] });
  expect(validation.errors).toEqual([]);
  expect(validation.warnings).toEqual([INCLUSIVE, ...OWN]);
  expect(validation.rulesFingerprint).toMatch(/^sha256:/);
  expect(bpmnXml).toContain(`bg:rules="${validation.rulesFingerprint}"`);
});

test('without the set there is the warning of the generator alone', async () => {
  expect((await runPipeline(model)).validation.warnings).toEqual([INCLUSIVE]);
});

test('given inline, as over HTTP, the set has the same fingerprint', () => {
  const inline = { ...read('set.json'), rules: read('set.json').rules.map(read), lang: { de: read('lang/de.json') } };
  expect(resolvedSetOf(resolveRuleSet(inline, { channel: 'http' })).fingerprint)
    .toBe(resolvedSetOf(resolveRuleSet('bibliothek', { rulesDirs: [dir] })).fingerprint);
});
