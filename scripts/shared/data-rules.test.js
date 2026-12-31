/** Data rules: the checks, the message templates, what is refused at load, the self-tests. */
import { describe, expect, test } from '@jest/globals';
import { assertMessageLanguage, compileDataRule, isMessageLanguage, messageLanguages, renderMessage, checkDataRuleEntry, selfTestDataRule } from './data-rules.js';
import { resolveRuleSet } from './rule-sets.js';
import { resolvedSetOf } from './rule-profile.js';
import { writeSetTree, kx } from '../../tests/support/ruleset-tree.mjs';

const rule = (check, extra = {}) => ({ id: 'BIB-W01', title: { de: 'x' }, category: 'wording', notation: 'BPMN', layer: 'style', runsIn: 'main',
  severity: 'WARNING', description: { de: 'x' }, check, messages: { default: { de: '„{name}“ ({id}) verletzt BIB-W01.', en: '"{name}" ({id}) breaks BIB-W01.' } }, ...extra });
const env = { language: 'de', lists: { bibliothekVerben: ['vormerken', 'ausleihen'] }, params: {} };
const hit = (check, element, over = {}) => compileDataRule(rule(check)).evaluate(element, { ...env, ...over });
const task = (name) => ({ id: 't', type: 'task', name });

describe('the checks', () => {
  test('nameEndsWith: the last whole word must be in the list, case ignored', () => {
    expect(hit({ nameEndsWith: { list: 'bibliothekVerben' } }, task('Medium Vormerken'))).toBeNull();
    expect(hit({ nameEndsWith: { list: 'bibliothekVerben' } }, task('Medium vorgemerkt'))).toEqual({ key: 'default', args: { name: 'Medium vorgemerkt', id: 't' } });
    expect(hit({ nameEndsWith: { list: 'bibliothekVerben' } }, task('Medium (extern) vormerken!'))).toBeNull();
    expect(hit({ nameEndsWith: { list: 'bibliothekVerben' } }, task('???'))).not.toBeNull();
  });
  test('nameStartsWith with words of its own; one Unicode form', () => {
    expect(hit({ nameStartsWith: { words: ['Prüfen'] } }, task('prüfen'.normalize('NFD') + ' Medium'))).toBeNull();
    expect(hit({ nameStartsWith: { words: ['Prüfen'] } }, task('Medium prüfen'))).not.toBeNull();
  });
  test('elementsForbidden and elementsAllowed per category; a derived marker says so', () => {
    expect(hit({ elementsForbidden: { gatewayTypes: ['complexGateway'] } }, { id: 'g', type: 'complexGateway' })).not.toBeNull();
    expect(hit({ elementsForbidden: { gatewayTypes: ['complexGateway'] } }, { id: 'g', type: 'eventBasedGateway' })).toBeNull();
    expect(hit({ elementsAllowed: { gatewayTypes: ['exclusiveGateway'] } }, { id: 'g', type: 'eventBasedGateway' })).not.toBeNull();
    expect(hit({ elementsAllowed: { gatewayTypes: ['exclusiveGateway'] } }, task('A'))).toBeNull();
    expect(hit({ elementsAllowed: { taskTypes: ['userTask'] } }, task('A'))).not.toBeNull();
    expect(hit({ elementsAllowed: { eventMarkers: ['message', 'timer'] } }, { id: 'e', type: 'endEvent' })).toBeNull();
    expect(hit({ elementsAllowed: { eventMarkers: ['message', 'timer'] } }, { id: 'e', type: 'endEvent', marker: 'error' })?.key).toBe('default');
    expect(hit({ elementsAllowed: { eventMarkers: ['message'] } }, { id: 'e', type: 'intermediateCatchEvent', _marker: 'timer' })?.key).toBe('markerFromName');
    expect(hit({ elementsAllowed: { eventMarkers: ['message'] } }, { id: 'e', type: 'intermediateThrowEvent' })?.key).toBe('default');
    expect(hit({ elementsAllowed: { eventMarkers: ['message', 'none'] } }, { id: 'e', type: 'intermediateThrowEvent', marker: 'none' })).toBeNull();
    expect(hit({ elementsForbidden: { eventMarkers: ['timer'] } }, { id: 'e', type: 'startEvent', _marker: null })).toBeNull();
  });
  test('nameLength counts characters; nameRequired', () => {
    expect(hit({ nameLength: { max: 5 } }, task('Bücher'))).not.toBeNull();
    expect(hit({ nameLength: { max: 2 } }, task('📚📚'))).toBeNull();
    expect(hit({ nameLength: { min: 3 } }, task('AB'))).not.toBeNull();
    const element = task('ABC'); // an element of the caller can get another name between two runs
    expect([hit({ nameLength: { min: 3 } }, element), hit({ nameLength: { min: 3 } }, Object.assign(element, { name: 'AB' }))]).toEqual([null, expect.anything()]);
    expect(hit({ nameRequired: true }, task(' '))).not.toBeNull();
    expect(hit({ nameRequired: true }, { id: 't', type: 'task' })).toEqual({ key: 'default', args: { name: '', id: 't' } });
  });
  test('namePattern, with a pattern per language', () => {
    const check = { namePattern: { pattern: '^[a-z]', flags: 'i', byLanguage: { de: '^\\p{Lu}' } } };
    expect(() => hit(check, task('A'))).not.toThrow();
    const u = { namePattern: { pattern: '^x', flags: 'u', byLanguage: { de: '^\\p{Lu}' } } };
    expect([hit(u, task('Übergabe')), hit(u, task('Übergabe'), { language: 'en' })?.key]).toEqual([null, 'default']);
    expect(compileDataRule(rule(u)).languageBound).toBe(true);
  });
  test('an element without a name is the matter of nameRequired alone', () => {
    for (const check of [{ nameLength: { min: 3 } }, { nameEndsWith: { words: ['a'] } }, { namePattern: { pattern: '^x' } }]) expect(hit(check, task(' '))).toBeNull();
  });
  test('compileDataRule says what the rule looks at', () => {
    const c = compileDataRule(rule({ nameEndsWith: { list: 'bibliothekVerben' } }, { appliesTo: ['task'] }));
    expect(c).toMatchObject({ id: 'BIB-W01', kind: 'nameEndsWith', appliesTo: ['task'], languageBound: true, list: 'bibliothekVerben' });
    expect(compileDataRule(rule({ nameEndsWith: { words: ['a'] } }))).toMatchObject({ languageBound: false, list: null });
  });
});

describe('messages', () => {
  const text = (template) => rule({ nameRequired: true }, { messages: { default: template } });
  test('language order and literal braces', () => {
    expect(renderMessage(text({ en: '{{{id}}} has no name' }), 'default', { id: 't', name: '' }, messageLanguages(['de']))).toBe('{t} has no name');
    expect(renderMessage(rule({ nameRequired: true }), 'default', { id: 't', name: 'A' }, messageLanguages(['de']))).toBe('„A“ (t) verletzt BIB-W01.');
    expect(renderMessage(rule({ nameRequired: true }), 'default', { id: 't', name: 'A' }, messageLanguages(['de-AT']))).toBe('„A“ (t) verletzt BIB-W01.');
    expect(renderMessage(text({ fr: 'sans nom', de: 'ohne Namen' }), 'default', { id: 't' }, messageLanguages(['fr-CA', 'de']))).toBe('sans nom');
    expect(renderMessage(text({ de: 'ohne Namen' }), 'default', { id: 't' }, messageLanguages(['it']))).toBe('ohne Namen');
    expect(renderMessage(text({ fr: 'sans nom' }), 'default', { id: 't' }, messageLanguages([]))).toBe('BIB-W01');
    expect(renderMessage(text({ de: 'ohne Namen' }), 'default', { id: 't' }, messageLanguages(['constructor']))).toBe('ohne Namen');
  });
  test('the order of the languages is worked out before the messages, English before German', () => {
    expect(messageLanguages(['fr-CA', 'de'])).toEqual(['fr-CA', 'fr', 'de', 'en']);
    expect(messageLanguages([])).toEqual(['en', 'de']);
    expect(renderMessage(text({ de: 'ohne Namen', en: 'no name' }), 'default', { id: 't' }, messageLanguages(['it']))).toBe('no name');
    expect(renderMessage(text({ de: 'ohne Namen' }), 'default', { id: 't' }, ['de-AT'])).toBe('BIB-W01'); // takes no tag apart itself
  });
  test('a language tag has at most 35 characters', () => {
    const tag = (n) => `de-${'a'.repeat(n - 3 - 9 * 3)}${'-abcdefgh'.repeat(3)}`;
    expect([tag(35).length, tag(36).length]).toEqual([35, 36]);
    expect([isMessageLanguage(tag(35)), isMessageLanguage(tag(36))]).toEqual([true, false]);
    expect(() => assertMessageLanguage(tag(36))).toThrow(TypeError);
  });
  test('a value put into a message is cut after 200 characters', () => {
    const say = (args) => renderMessage(text({ de: '{name}|{id}|{param.p}' }), 'default', args, messageLanguages([]));
    expect(say({ name: 'n'.repeat(200), id: 'i', param: { p: 'p' } })).toBe(`${'n'.repeat(200)}|i|p`);
    expect(say({ name: 'n'.repeat(201), id: 'i'.repeat(5000), param: { p: 'p'.repeat(201) } }))
      .toBe(['n', 'i', 'p'].map((c) => `${c.repeat(200)}…`).join('|'));
  });
  test('a value is not cut inside a character, and only a parameter of the rule is one', () => {
    expect(renderMessage(text({ de: '{name}' }), 'default', { name: `a${'📚'.repeat(5000)}` }, ['de'])).toBe(`a${'📚'.repeat(99)}…`);
    expect(renderMessage(text({ de: '[{param.toString}]' }), 'default', { param: {} }, ['de'])).toBe('[]');
  });
  test('parameters, and a value is text, never a template', () => {
    expect(renderMessage(text({ de: 'höchstens {param.max}: {name}' }), 'default', { id: 't', name: '{id} $& {{', param: { max: 5 } }, messageLanguages([]))).toBe('höchstens 5: {id} $& {{');
  });
  test('no control character, one line, bounded', () => {
    const message = renderMessage(text({ de: 'a\u001b[31m {name}' }), 'default', { id: 't', name: 'Medium\nvormerken\u202e' }, messageLanguages([]));
    expect(message).toBe('a\\u001b[31m Medium vormerken\\u202e');
    const long = renderMessage(text({ de: '{name}'.repeat(80) }), 'default', { id: 't', name: '📚'.repeat(5000) }, messageLanguages([]));
    expect(long.length).toBeLessThanOrEqual(1001);
    expect(long.isWellFormed()).toBe(true);
  });
});

describe('what is refused at load', () => {
  const errorsOf = (check, extra) => checkDataRuleEntry(rule(check, extra));
  test('unknown placeholder, missing markerFromName, missing tests', () => {
    expect(errorsOf({ nameRequired: true }, { messages: { default: { de: '{foo}' } } }))
      .toContain('rule BIB-W01: message "default" uses the unknown placeholder {foo}');
    expect(errorsOf({ elementsAllowed: { eventMarkers: ['message'] } }).join()).toMatch(/markerFromName/);
    expect(selfTestDataRule(rule({ nameRequired: true }, { tests: [{ element: { type: 'task', name: '' }, expect: 'hit' }] }), () => ({})))
      .toEqual(['rule BIB-W01 needs at least one hit and one ok test']);
  });
  test('a sound entry has no errors', () => {
    expect(errorsOf({ nameRequired: true })).toEqual([]);
    expect(errorsOf({ nameLength: { max: 3 } }, { params: { max: { type: 'integer', default: 3, description: { de: 'x' } } }, messages: { default: { de: '{param.max} {{x}}' } } })).toEqual([]);
  });
  test.each([
    [{ messages: undefined }, 'rule BIB-W01 has no message "default"'],
    [{ messages: { markerFromName: { de: 'x' } } }, 'rule BIB-W01 has no message "default"'],
    [{ messages: { default: { de: 'a {name' } } }, 'rule BIB-W01: message "default" has a single brace; write {{ or }}'],
    [{ messages: { default: { de: '{param.max}' } } }, 'rule BIB-W01: message "default" uses the unknown placeholder {param.max}'],
    [{ messages: { default: { de: '{param.constructor}' } } }, 'rule BIB-W01: message "default" uses the unknown placeholder {param.constructor}'],
    [{ layer: 'soundness' }, 'rule BIB-W01 is a data rule and belongs to the layer style or pragmatics, not soundness'],
    [{ notation: 'DMN' }, 'rule BIB-W01 is a data rule and has the notation BPMN, not DMN'],
    [{ runsIn: 'scenario' }, 'rule BIB-W01 is a data rule and runs in main, not scenario'],
    [{ severity: 'ADVISORY' }, 'rule BIB-W01 is a data rule and cannot have the severity ADVISORY'],
    [{ appliesTo: ['Task'] }, 'rule BIB-W01: appliesTo names the unknown element type "Task"'],
  ])('%j', (over, message) => {
    expect(errorsOf({ nameRequired: true }, over)).toEqual([message]);
  });
  test('names of the vocabulary only', () => {
    expect(errorsOf({ elementsForbidden: { gatewayTypes: ['xorGateway'], taskTypes: ['callActivity'] } })).toEqual([
      'rule BIB-W01: gatewayTypes names the unknown value "xorGateway"', 'rule BIB-W01: taskTypes names the unknown value "callActivity"']);
    expect(errorsOf({ elementsForbidden: { eventMarkers: ['none', 'mail'] } }, { messages: { default: { de: 'x' }, markerFromName: { de: 'y' } } }))
      .toEqual(['rule BIB-W01: eventMarkers names the unknown value "mail"']);
  });
  test('the text of the set is quoted cut and without control characters', () => {
    const [error] = errorsOf({ nameRequired: true }, { messages: { default: { de: `{${'\u001b'.repeat(10)}${'x'.repeat(400)}}` } } });
    expect(error.length).toBeLessThan(250);
    expect(error).not.toMatch(/\u001b/);
  });
});

describe('self-tests', () => {
  const W01 = (tests, over) => rule({ nameEndsWith: { list: 'bibliothekVerben' } }, { appliesTo: ['task'], tests, ...over });
  const lists = () => env.lists;
  const good = [{ element: { type: 'task', name: 'Medium vorgemerkt' }, expect: 'hit' }, { element: { type: 'task', name: 'Medium vormerken' }, expect: 'ok' }];
  test('passed, wrong, and an element the rule does not look at', () => {
    expect(selfTestDataRule(W01(good), lists, { languages: ['de'] })).toEqual([]);
    expect(selfTestDataRule(W01([good[0], { ...good[1], expect: 'hit' }]), lists, { languages: ['de'] })).toContain('rule BIB-W01: test 2 expects hit, got ok');
    expect(selfTestDataRule(W01([good[1], { element: { type: 'userTask', name: 'Medium vorgemerkt' }, expect: 'hit' }]), lists, { languages: ['de'] }))
      .toEqual(['rule BIB-W01: test 2 expects hit, got ok']);
  });
  test('the language of a test: its own, else the only one of the set', () => {
    expect(selfTestDataRule(W01(good), lists, { languages: ['de', 'en'] })).toEqual([
      'rule BIB-W01: test 1 needs a language', 'rule BIB-W01: test 2 needs a language']);
    const asked = [];
    selfTestDataRule(W01(good.map((t) => ({ ...t, language: 'de-AT' }))), (l) => { asked.push(l); return env.lists; });
    expect(new Set(asked)).toEqual(new Set(['de']));
  });
  test('a list nobody brings', () => {
    expect(selfTestDataRule(W01(good), () => ({}), { languages: ['de'] })).toEqual([
      'rule BIB-W01: test 1 needs the word list "bibliothekVerben" for "de", which no language pack brings',
      'rule BIB-W01: test 2 needs the word list "bibliothekVerben" for "de", which no language pack brings']);
  });
});

describe('in a rule set', () => {
  const W01 = rule({ nameEndsWith: { list: 'bibliothekVerben' } }, { appliesTo: ['task'], tests: [
    { element: { type: 'task', name: 'Medium vorgemerkt' }, expect: 'hit' }, { element: { type: 'task', name: 'Medium vormerken' }, expect: 'ok' }] });
  const files = (entry = W01, add = ['vormerken']) => ({ 'bibliothek/set.json': kx({ set: 'bibliothek', idPrefix: 'BIB', rules: ['rules/BIB-W01.json'] }),
    'bibliothek/rules/BIB-W01.json': entry, 'bibliothek/lang/de.json': { language: 'de', version: '1.0', add: { bibliothekVerben: add } } });
  const resolve = (tree, name = 'bibliothek') => resolvedSetOf(resolveRuleSet(name, { rulesDirs: [writeSetTree(tree)] }));

  test('resolveRuleSet collects the data rules of the chain, without those removed', () => {
    expect(resolve(files()).dataRules).toEqual([{ ...W01, set: 'bibliothek' }]);
    expect(resolve(files({ ...W01, messages: undefined, tests: undefined, deprecated: { since: '1.0', removedIn: '1.1' } })).dataRules).toEqual([]);
  });
  test('errors name the set and the rule', () => {
    expect(() => resolve(files({ ...W01, messages: { default: { de: '{foo}' } } }))).toThrow('rule set "bibliothek": rule BIB-W01: message "default" uses the unknown placeholder {foo}');
    expect(() => resolve(files({ ...W01, tests: undefined }))).toThrow('rule set "bibliothek": rule BIB-W01 needs at least one hit and one ok test');
    expect(() => resolve(files(W01, ['ausleihen']))).toThrow('rule set "bibliothek": rule BIB-W01: test 2 expects ok, got hit');
  });
  test('a higher set that changes the list does not fail a rule below it', () => {
    const above = { ...files(), 'zweig/set.json': kx({ set: 'zweig', extends: ['bibliothek'] }),
      'zweig/lang/de.json': { language: 'de', version: '1.0', replace: { bibliothekVerben: ['ausleihen'] } } };
    expect(resolve(above, 'zweig').dataRules).toHaveLength(1);
  });
  test('the schema bounds the entry', () => {
    const refused = (over) => expect(() => resolve(files({ ...W01, ...over }))).toThrow(/does not match the rule schema/);
    refused({ messages: { default: { de: 'x'.repeat(501) } } });
    refused({ messages: { 'a b': { de: 'x' }, default: { de: 'x' } } });
    refused({ tests: [{ element: { type: 'task' }, expect: 'maybe' }] });
    refused({ tests: [{ element: { type: 'task', extra: 1 }, expect: 'ok' }] });
    refused({ tests: Array.from({ length: 51 }, () => W01.tests[0]) });
    refused({ check: { nameEndsWith: { words: ['zwei Wörter'] } } });
    refused({ check: { nameEndsWith: { list: 'a b' } } });
    refused({ check: { nameLength: { max: 5 }, nameRequired: true } });
    refused({ check: { namePattern: { pattern: 'x'.repeat(1001) } } });
    refused({ check: { namePattern: { pattern: 'x', byLanguage: { 'de-AT': 'y' } } } });
  });
});
