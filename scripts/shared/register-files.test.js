import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { ruleSchemaPath, rulesetSchemaPath, rulesetsDirPath } from './resource-paths.js';
import { VOCABULARY } from './ontology.js';

const dir = rulesetsDirPath();
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const ajv = new Ajv2020({ allErrors: true });
const checkRule = ajv.compile(read(ruleSchemaPath()));
const checkSet = ajv.compile(read(rulesetSchemaPath()));
const SETS = ['generator-bpmn', 'generator-dmn', 'generator-cross'];
const entries = SETS.flatMap((s) => read(join(dir, s, 'set.json')).rules.map((r) => ({ set: s, ...read(join(dir, s, r)) })));

describe('shipped register files', () => {
  test('every set and entry passes its schema', () => {
    for (const s of SETS) expect(checkSet(read(join(dir, s, 'set.json')))).toBe(true);
    for (const e of entries) { const { set, ...rule } = e; expect([e.id, checkRule(rule)]).toEqual([e.id, true]); }
  });
  test('44 + 19 + 2 entries; WF_OR and WF_LIMIT are the two not exported', () => {
    expect(SETS.map((s) => entries.filter((e) => e.set === s).length)).toEqual([44, 19, 2]);
    expect(entries.filter((e) => e.export === false).map((e) => e.id)).toEqual(['WF_OR', 'WF_LIMIT']);
  });
  test('every exported entry matches its ontology rule', () => {
    const byId = new Map(VOCABULARY.rules.map((r) => [r.id, r]));
    const exported = entries.filter((e) => e.export !== false);
    expect(exported.map((e) => e.id).sort()).toEqual([...byId.keys()].sort());
    for (const e of exported) {
      const r = byId.get(e.id);
      expect([e.id, e.layer, e.severity, e.runsIn]).toEqual([e.id, r.layer, r.defaultSeverity, r.runsIn]);
    }
  });
  test('categories: 52 technical, 8 wording, 1 symbol, 4 domain', () => {
    const count = (c) => entries.filter((e) => e.category === c).length;
    expect([count('technical'), count('wording'), count('symbol'), count('domain'), count('graphical')]).toEqual([52, 8, 1, 4, 0]);
  });
  test('WF_OR and WF_LIMIT keep the INFO the net analysis gives them today', () => {
    expect(entries.filter((e) => e.export === false).map((e) => [e.layer, e.severity])).toEqual([['workflow_net', 'INFO'], ['workflow_net', 'INFO']]);
  });
  test('P01 keeps G1 as its source and G7 at its parameter', () => {
    const p01 = entries.find((e) => e.id === 'P01');
    expect(p01.source).toEqual([{ ref: { pmg: 'G1' } }]);
    expect(p01.params.threshold).toMatchObject({ default: 50, source: '7PMG G7' });
  });
  test('the parameter defaults are the thresholds of config.json', () => {
    const { optimization, dmn } = read(new URL('../config.json', import.meta.url));
    const byName = Object.fromEntries(entries.flatMap((e) => Object.entries(e.params ?? {}).map(([k, p]) => [k, p.default])).filter(([k]) => k !== 'threshold'));
    expect(byName).toEqual({ ...optimization, maxRulesPerTable: dmn.maxRulesPerTable, maxDrgDepth: dmn.maxDrgDepth });
  });
  test('every entry has a German and an English title and description', () => {
    for (const e of entries) for (const f of ['title', 'description']) expect([e.id, f, Object.keys(e[f]).sort()]).toEqual([e.id, f, ['de', 'en']]);
  });
  test('layers.json lists the nine layers of the ontology', () => {
    const layers = read(join(dir, 'layers.json'));
    expect(layers.map((l) => `${l.notation}/${l.name}`)).toEqual(VOCABULARY.layers.map((l) => `${l.ruleSet === 'cross-notation' ? 'cross' : l.ruleSet}/${l.name}`));
  });
  test('no rule file lies outside a set', () => {
    for (const s of SETS) expect(readdirSync(join(dir, s, 'rules')).length).toBe(entries.filter((e) => e.set === s).length);
  });
});
