/** H34: a step that looks like an approval by its name and carries no `control`. */
import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { approvalWordsFor } from './controls.js';
import { runPipeline } from './pipeline.js';
import { runRules } from './rules.js';
import { strictFindings } from './strict-verdict.js';
import { validateModel } from './validate.js';
import { resolvedSetOf } from '../shared/rule-profile.js';
import { resolveRuleSet } from '../shared/rule-sets.js';
import { kx } from '../../tests/support/ruleset-tree.mjs';

const model = () => JSON.parse(readFileSync(new URL('../../tests/fixtures/controls/raumbuchung-genehmigen.json', import.meta.url), 'utf8'));
const only = (hints) => hints.filter((h) => h.code === 'H34');
const h34 = async (opts = {}, lc = model()) => only((await runPipeline(lc, opts)).validation.hints);
const text = (id, name) => `Step "${id}" ("${name}") looks like an approval by its name; mark it with control { "type": "approval" } so K01 checks it; "secures" in it names the steps it approves.`;
/** The names of `names` that give H34, in a model of `language` under the rule set `set`. */
const recognised = (names, language, set = null) => {
  const lc = { ...(language && { language }), id: 'P', name: 'P', nodes: names.map((name, i) => ({ id: String(i), type: 'userTask', name })), edges: [] };
  const hints = [];
  runRules(lc, set === null ? null : resolveRuleSet(kx(set)), undefined, { hints });
  return only(hints).map((h) => names[Number(h.elements[0])]);
};
const pack = (language, change) => ({ [language]: { language, version: '1.0', ...change } });

describe('generate', () => {
  test('an unmarked approval by name is a hint, never a finding', async () => {
    expect(await h34()).toEqual([{ code: 'H34', message: text('genehmigen', 'Raumbuchung genehmigen'), elements: ['genehmigen'] }]);
    const result = await runPipeline(model());
    expect(result.validation.warnings.filter((w) => w.includes('genehmigen'))).toEqual([]);
    expect(JSON.stringify(strictFindings(result))).not.toContain('H34');
  });

  test('a marked step is not named', async () => {
    const lc = model(); lc.nodes[2].control = { type: 'approval' };
    expect(await h34({}, lc)).toEqual([]);
  });

  test('an automatic step is no approval, a step of a person is', () => {
    const named = (types) => {
      const lc = { language: 'de', id: 'P', name: 'P', lanes: [{ id: 'L', name: 'Ausleihe' }], nodes: types.map((type) => ({ id: type, type, name: 'Freigabe senden', lane: 'L' })), edges: [] };
      const hints = [];
      runRules(lc, null, undefined, { hints });
      return only(hints).map((h) => h.elements[0]);
    };
    expect(named(['serviceTask', 'scriptTask', 'businessRuleTask', 'sendTask', 'receiveTask'])).toEqual([]);
    expect(named(['task', 'userTask', 'manualTask', 'callActivity'])).toEqual(['task', 'userTask', 'manualTask', 'callActivity']);
  });

  test('in format 2.x an automatic step with a performer is a step of a person', async () => {
    const step = (id, more) => ({ id, type: 'sendTask', name: 'Freigabe senden', ...more });
    const lc = { $schemaVersion: '2.2', catalog: 'c.json', language: 'de', id: 'P', name: 'P', edges: [{ source: 's', target: 'x' }, { source: 'x', target: 'y' }, { source: 'y', target: 'e' }],
      nodes: [{ id: 's', type: 'startEvent', name: 'Buch bestellt' }, step('x'), step('y', { assignments: [{ type: 'D', actor: 'desk' }] }), { id: 'e', type: 'endEvent', name: 'Buch freigegeben' }] };
    expect((await h34({ catalog: { actors: [{ id: 'desk', name: 'Ausleihe', kind: 'role' }] } }, lc)).map((h) => h.elements)).toEqual([['y']]);
  });

  test('XML and SVG do not depend on it', async () => {
    const off = { ruleProfile: { layers: { controls: { enabled: false } } } };
    const [a, b] = [await runPipeline(model()), await runPipeline(model(), off)];
    expect([a.bpmnXml, a.svg]).toEqual([b.bpmnXml, b.svg]);
  });

  test('off for the set or the rule and layers.controls switch it off', async () => {
    expect(await h34({ rules: kx({ off: ['controls'] }) })).toEqual([]);
    expect(await h34({ rules: kx({ off: ['K01'] }) })).toEqual([]);
    expect(await h34({ rules: kx() })).toHaveLength(1);
    expect(await h34({ ruleProfile: { layers: { controls: { enabled: false } } } })).toEqual([]);
  });
});

describe('validate', () => {
  test('does not show H34, with a rule set or without, and still shows H32', () => {
    const lc = model();
    Object.assign(lc.nodes[3], { control: { type: 'approval', secures: ['x'] } });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      validateModel(lc, null);
      expect(warn).not.toHaveBeenCalled();
      const result = validateModel(lc, null, { rules: kx() });
      const shown = warn.mock.calls.flat().join('\n');
      expect(shown).toContain('[H32]');
      expect(shown + JSON.stringify(result)).not.toContain('H34');
    } finally { warn.mockRestore(); }
  });
});

describe('the words', () => {
  test('whole words, in any case, form and place; not inside a longer word', () => {
    const yes = ['FREIGABE erteilen', 'Antrag freigeben', 'Rechnung (freigeben)', 'Freigabe/Ablehnung dokumentieren', 'Kosten-Freigabe holen', 'Frei\u00adgabe holen'];
    const no = ['Freigabeliste pflegen', 'Freigegebene Mittel buchen', 'Vertrag zeichnen', ''];
    expect(recognised([...yes, ...no], 'de')).toEqual(yes);
  });

  test('of the language of the model; without one those of every language', () => {
    const names = ['Order approve', 'Antrag genehmigen'];
    expect(recognised(names, 'en')).toEqual([names[0]]);
    expect(recognised(names, 'de-AT')).toEqual([names[1]]);
    expect(recognised(names, null)).toEqual(names);
    expect(recognised(names, 'fr')).toEqual([]);
  });

  test('a language pack of a rule set adds, removes and replaces', () => {
    const names = ['Beleg zeichnen', 'Freigabe holen', 'Zur Zahlung anweisen', 'Zahlung anweisen'];
    const lang = pack('de', { add: { approvalWords: ['zeichnen', 'zur  Zahlung anweisen'] }, remove: { approvalWords: ['freigabe'] } });
    expect(recognised(names, 'de', { lang })).toEqual([names[0], names[2]]);
    expect(recognised(names, null, { lang })).toEqual([names[0], names[2]]);
    expect(recognised(names, 'de', { lang: pack('de', { replace: { approvalWords: ['holen'] } }) })).toEqual([names[1]]);
    expect(recognised(['Valider la demande'], 'fr', { languages: ['fr'], lang: pack('fr', { add: { approvalWords: ['valider'] } }) })).toEqual(['Valider la demande']);
    expect(recognised(['Valider la demande'], null, { languages: ['de', 'fr'], lang: pack('fr', { add: { approvalWords: ['valider'] } }) })).toEqual(['Valider la demande']);
  });

  test('approvalWordsFor gives them in lower case', () => {
    expect([...approvalWordsFor('de', null)]).toEqual(['freigeben', 'genehmigen', 'freigabe', 'genehmigung']);
    expect(approvalWordsFor(null, null).size).toBe(10);
    expect(approvalWordsFor('constructor', null).size).toBe(0);
    const set = resolvedSetOf(resolveRuleSet(kx({ lang: pack('de', { add: { approvalWords: ['???', 'Zeichnen'] } }) })));
    expect([...approvalWordsFor('de', set)]).toContain('zeichnen');
    expect(approvalWordsFor('de', set).has('')).toBe(false);
  });
});

describe('bounds', () => {
  test('entries of several words: the longer one after a shared beginning, and no entry across a missing word', () => {
    const lang = pack('de', { replace: { approvalWords: ['zur Zahlung anweisen', 'zur Zahlung anweisen und buchen', 'final'] } });
    const names = ['Rechnung zur Zahlung anweisen', 'Rechnung zur Zahlung', 'zur Zahlung zur Zahlung anweisen', 'Zahlung anweisen', 'Bericht final', 'zur Zahlung final anweisen'];
    expect(recognised(names, 'de', { lang })).toEqual([names[0], names[2], names[4], names[5]]);
  });

  test('the search does not build a text per word and entry length', () => {
    // 38 entries of 2 to 39 words and a name of 150 words: the old search joined 150 x 38 word lists.
    const entries = Array.from({ length: 38 }, (_, n) => Array.from({ length: n + 1 }, () => 'a').join(' ') + ' z');
    const lang = pack('de', { replace: { approvalWords: entries } });
    const set = resolveRuleSet(kx({ lang }));
    const lc = { language: 'de', id: 'P', name: 'P', nodes: [{ id: 'x', type: 'userTask', name: Array.from({ length: 150 }, () => 'a').join(' ') }], edges: [] };
    const join = jest.spyOn(Array.prototype, 'join');
    try {
      const hints = [];
      runRules(lc, set, undefined, { hints });
      expect(only(hints)).toEqual([]);
      expect(join.mock.calls.length).toBeLessThan(1500);
    } finally { join.mockRestore(); }
  });

  test('at most 20, then one that counts the rest; names cut and masked', () => {
    const lc = model();
    lc.nodes = Array.from({ length: 250 }, (_, i) => ({ id: `t${i}`, type: 'userTask', name: `Freigabe\n\u202e${'x'.repeat(4000)}` }));
    const hints = [];
    runRules(lc, null, undefined, { hints });
    expect(only(hints)).toHaveLength(21);
    expect(only(hints).at(-1)).toEqual({ code: 'H34', message: '… and 230 more', elements: [] });
    expect(only(hints)[0].message).not.toMatch(/[\n\u202e]/);
    expect(only(hints)[0].message.length).toBeLessThan(260);
  });

  test('of a very long name only the beginning is searched', () => {
    const long = (n) => `${'x '.repeat(n)}Freigabe`;
    expect(recognised([long(100), long(600)], 'de')).toEqual([long(100)]);
  });

  test('a control of null, which the check without a schema may see, is no marking', () => {
    const hints = [];
    runRules({ language: 'de', id: 'P', nodes: [{ id: 'x', type: 'task', name: 'Freigabe holen', control: null }], edges: [] }, null, undefined, { hints });
    expect(only(hints)).toHaveLength(1);
  });

  test('only activities; also inside a subprocess', () => {
    const lc = { language: 'de', id: 'P', nodes: [{ id: 'g', type: 'exclusiveGateway', name: 'Freigabe?' }, { id: 'e', type: 'endEvent', name: 'Freigabe erteilt' },
      { id: 'sub', type: 'subProcess', name: 'Prüfen', nodes: [{ id: 'x', type: 'task', name: 'Freigabe holen' }, { id: 'y', type: 'task' }], edges: [] }], edges: [] };
    const hints = [];
    runRules(lc, null, undefined, { hints });
    expect(only(hints).map((h) => h.elements)).toEqual([['x']]);
  });
});
