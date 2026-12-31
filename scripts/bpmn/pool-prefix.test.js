/**
 * The pool prefix `[<pool name>] ` of a finding in a collaboration: the name is cut to 200
 * characters wherever a finding is written once per element, so a long pool name is not repeated
 * in full with every finding. A name of up to 200 characters reads as before.
 */
import { describe, expect, test } from '@jest/globals';
import { runRules } from './rules.js';
import { validateModel } from './validate.js';
import { runPipeline } from './pipeline.js';
import { checkWorkflowNetSoundness } from './workflow-net.js';
import { resolveFields, formLanes, processesOf } from './model-v2.js';
import { namingHints } from './naming/index.js';
import { POOL_NAME_MAX, poolPrefix } from './pool-prefix.js';
import { resolveRuleSet } from '../shared/rule-sets.js';
import { loadNamedView } from '../shared/view.js';
import { kx } from '../../tests/support/ruleset-tree.mjs';

const LONG = 'x'.repeat(5000);
const CUT = `[${'x'.repeat(200)}…] `;

/** A pool of unconnected, unnamed tasks: several findings of the code rules, one of the data rule per task. */
const shelf = (name, tasks = 5) => ({ pools: [{ id: 'P', name, nodes: Array.from({ length: tasks }, (_, i) => ({ id: `t${i}`, type: 'task' })), edges: [] }] });
const unnamed = resolveRuleSet(kx({ set: 'bibliothek', idPrefix: 'BIB', rules: [{ id: 'BIB-W01', title: { de: 'Name' }, category: 'wording', notation: 'BPMN', layer: 'style',
  runsIn: 'main', severity: 'WARNING', description: { de: 'Jede Aufgabe hat einen Namen.' }, check: { nameRequired: true }, messages: { default: { de: '{id} ohne Namen' } },
  tests: [{ element: { type: 'task' }, expect: 'hit' }, { element: { type: 'task', name: 'a' }, expect: 'ok' }] }] }));
/** The findings written per pool. M10 is written once for the model and names a pool with a long name in full, once. */
const findings = (model, profile = null) => runRules(model, profile, undefined, { withFindings: true }).findings.filter((f) => f.code !== 'M10');
const size = (messages) => messages.reduce((n, m) => n + m.length, 0);

describe('poolPrefix', () => {
  test('200 characters stay, 201 are cut to 200 and an ellipsis', () => {
    expect(POOL_NAME_MAX).toBe(200);
    expect(poolPrefix({ id: 'P', name: 'a'.repeat(200) })).toBe(`[${'a'.repeat(200)}] `);
    expect(poolPrefix({ id: 'P', name: 'a'.repeat(201) })).toBe(`[${'a'.repeat(200)}…] `);
  });
  test('the id stands in for a missing name', () => {
    expect(poolPrefix({ id: 'P_Ausleihe' })).toBe('[P_Ausleihe] ');
    expect(poolPrefix({ id: 'P_Ausleihe', name: '' })).toBe('[P_Ausleihe] ');
  });
  test('the cut is not inside a character outside the BMP', () => {
    expect(poolPrefix({ id: 'P', name: `${'a'.repeat(199)}\u{1F4DA}b` })).toBe(`[${'a'.repeat(199)}…] `);
    expect(poolPrefix({ id: 'P', name: `${'a'.repeat(198)}\u{1F4DA}` })).toBe(`[${'a'.repeat(198)}\u{1F4DA}] `);
  });
  test('a name of up to 200 characters is written as it is, line break and soft hyphen included', () => {
    expect(poolPrefix({ id: 'P', name: 'Lese\nsaal\u00ad' })).toBe('[Lese\nsaal\u00ad] ');
    expect(poolPrefix({ id: 'P', name: ' Lesesaal \n' })).toBe('[ Lesesaal \n] ');
  });
});

describe('code rules', () => {
  test('every finding in a pool with a long name starts with the cut prefix, like the finding of a data rule', () => {
    const found = findings(shelf(LONG), unnamed);
    const ofData = found.filter((f) => f.code === 'BIB-W01');
    const ofCode = found.filter((f) => f.code !== 'BIB-W01');
    expect(ofData).toHaveLength(5);
    expect(ofData[0].message).toBe(`${CUT}t0 ohne Namen`);
    expect(new Set(ofCode.map((f) => f.code)).size).toBeGreaterThan(2);
    expect(ofCode.length).toBeGreaterThan(10);
    expect(found.filter((f) => !f.message.startsWith(CUT))).toEqual([]);
  });
  test('200 characters stay, 201 are cut', () => {
    const at = (n) => findings(shelf('b'.repeat(n))).map((f) => f.message);
    expect(at(200).filter((m) => !m.startsWith(`[${'b'.repeat(200)}] `))).toEqual([]);
    expect(at(201).filter((m) => !m.startsWith(`[${'b'.repeat(200)}…] `))).toEqual([]);
    expect(at(201)).toEqual(at(200).map((m) => m.replace('] ', '…] ')));
  });
  test('a pool name with a line break reads as before; only the data rule escapes it', () => {
    const found = findings(shelf('Lese\nsaal', 2), unnamed);
    expect(found.filter((f) => f.code === 'BIB-W01').map((f) => f.message)).toEqual(['[Lese\\u000asaal] t0 ohne Namen', '[Lese\\u000asaal] t1 ohne Namen']);
    const ofCode = found.filter((f) => f.code !== 'BIB-W01');
    expect(ofCode.length).toBeGreaterThan(3);
    expect(ofCode.filter((f) => !f.message.startsWith('[Lese\nsaal] '))).toEqual([]);
  });
  test('a short pool name reads as before', () => {
    const r = runRules(shelf('Ausleihe', 2), null, undefined, { withFindings: true });
    expect(r.errors).toEqual(['[Ausleihe] Missing startEvent.', '[Ausleihe] Missing endEvent.']);
    expect(r.warnings).toEqual(['[Ausleihe] Node "t0" () appears isolated.', '[Ausleihe] Node "t1" () appears isolated.',
      '[Ausleihe] Node "t0" has no outgoing flow — path may not terminate.', '[Ausleihe] Node "t1" has no outgoing flow — path may not terminate.']);
    expect(r.infos).toEqual([]);
    expect(r.findings.map((f) => f.message)).toEqual([...r.errors, ...r.warnings, ...r.infos]);
  });
  test('a pool name of 200 000 characters costs each finding 204 characters, not 200 000', () => {
    const all = (r) => [...r.errors, ...r.warnings, ...r.infos];
    const perPool = (r) => all(r).filter((m) => m.startsWith('['));
    const short = perPool(validateModel(shelf('B', 100)));
    const result = validateModel(shelf('y'.repeat(200_000), 100));
    const long = perPool(result);
    expect(all(result).filter((m) => !m.startsWith('[')).map((m) => m.slice(0, 60))).toEqual(['Name exceeds 25 chars — shorten for readability: pool "yyyyy']); // M10, once
    expect(long.length).toBe(short.length);
    expect(long.length).toBeGreaterThan(200); // S01, S02, and S04 and S07 per task
    // '[B] ' is 4 characters, '[' + 200 + '…] ' is 204: nothing else may differ.
    expect(size(long)).toBe(size(short) + long.length * 200);
    expect(size(long)).toBeLessThan(100_000);
  });
});

describe('workflow net', () => {
  const steps = [['s', 'startEvent', 'Anfrage eingegangen'], ['g', 'exclusiveGateway', 'Raum frei?'], ['a', 'task', 'Raum buchen'], ['b', 'task', 'Absage senden'],
    ['j', 'parallelGateway', ''], ['e', 'endEvent', 'Anfrage erledigt']];
  const deadlock = (name) => ({ pools: [{ id: 'P', name, nodes: steps.map(([id, type, n]) => ({ id, type, name: n })),
    edges: [['s', 'g'], ['g', 'a'], ['g', 'b'], ['a', 'j'], ['b', 'j'], ['j', 'e']].map(([source, target], i) => ({ id: `f${i}`, source, target })) }] });
  test('a soundness finding carries the cut prefix', () => {
    const { issues } = checkWorkflowNetSoundness(deadlock(LONG));
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.filter((i) => !i.message.startsWith(CUT))).toEqual([]);
    const short = checkWorkflowNetSoundness(deadlock('Raumbuchung')).issues;
    expect(short.map((i) => i.message)).toEqual(issues.map((i) => i.message.replace(CUT, '[Raumbuchung] ')));
  });
});

describe('pipeline', () => {
  const pool = (id, name, extra = []) => ({ id, name,
    nodes: [{ id: `${id}_s`, type: 'startEvent', name: 'Anfrage eingegangen' }, { id: `${id}_t`, type: 'userTask', name: 'Raum buchen' }, ...extra, { id: `${id}_e`, type: 'endEvent', name: 'Raum gebucht' }],
    edges: [{ id: `${id}_f1`, source: `${id}_s`, target: `${id}_t` }, { id: `${id}_f2`, source: `${id}_t`, target: `${id}_e` }] });
  test('a net-check finding carries the cut prefix', async () => {
    const dupe = (name) => ({ pools: [pool('A', name, [{ id: 'A_t', type: 'userTask', name: 'Raum erneut buchen' }]), pool('B', 'Hausdienst')],
      messageFlows: [{ id: 'm1', source: 'A_t', target: 'B_s' }] });
    const nc06 = async (name) => (await runPipeline(dupe(name))).netDiagnostics.issues.filter((i) => i.code === 'NC06').map((i) => i.message);
    expect(await nc06('Raumbuchung')).toEqual(['[Raumbuchung] 2 distinct nodes all use id "A_t" — the net can only represent one of them.']);
    expect(await nc06(LONG)).toEqual([`${CUT}2 distinct nodes all use id "A_t" — the net can only represent one of them.`]);
  });
  test('the hint of a derived join (H01) carries the cut prefix', async () => {
    const joined = (name) => {
      const p = pool('A', name, [{ id: 'A_g', type: 'exclusiveGateway', name: 'Raum frei?' }, { id: 'A_n', type: 'userTask', name: 'Absage senden' }]);
      p.edges = [['A_s', 'A_g'], ['A_g', 'A_t'], ['A_g', 'A_n'], ['A_t', 'A_e'], ['A_n', 'A_e']].map(([source, target], i) => ({ id: `A_f${i}`, source, target }));
      return { pools: [p, pool('B', 'Hausdienst')], messageFlows: [{ id: 'm1', source: 'A_t', target: 'B_s' }] };
    };
    const h01 = async (name) => (await runPipeline(joined(name), { view: loadNamedView('explicit-joins') })).validation.hints.filter((h) => h.code === 'H01').map((h) => h.message);
    const short = await h01('Raumbuchung');
    expect(short).toHaveLength(1);
    expect(short[0].startsWith('[Raumbuchung] Join gateway "')).toBe(true);
    expect(await h01(LONG)).toEqual(short.map((m) => m.replace('[Raumbuchung] ', CUT)));
  });
});

describe('format 2.x', () => {
  const catalog = { actors: [{ id: 'A', name: 'Ausleihtheke', kind: 'role' }] };
  const model = (name) => ({ $schemaVersion: '2.0', pools: [{ id: 'P', name,
    nodes: [{ id: 's', type: 'startEvent', name: 's' }, { id: 't', type: 'userTask', name: 't', assignments: [{ type: 'D', actor: 'A' }] },
      { id: 'u', type: 'userTask', name: 'u' }, { id: 'v', type: 'userTask', name: 'v' }, { id: 'e', type: 'endEvent', name: 'e' }],
    edges: [{ source: 's', target: 't' }, { source: 't', target: 'e' }] }] });
  const hints = (name) => {
    const r = resolveFields(model(name), { catalog: structuredClone(catalog) });
    expect(r.errors).toEqual([]);
    return formLanes(r.lc, r.resolved, { lanes: 'role' }).hints.map((h) => h.message);
  };
  test('the lane hints of a pool carry the cut prefix', () => {
    const short = hints('Ausleihe');
    expect(short.length).toBeGreaterThan(1);
    expect(short.filter((m) => !m.startsWith('[Ausleihe] '))).toEqual([]);
    expect(hints(LONG)).toEqual(short.map((m) => m.replace('[Ausleihe] ', CUT)));
  });
  test('processesOf keeps the name whole as the label and cuts it in the prefix', () => {
    expect(processesOf({ pools: [{ id: 'P', name: LONG, nodes: [] }] }).map(({ label, prefix }) => [label, prefix])).toEqual([[LONG, CUT]]);
  });
});

describe('naming hints', () => {
  test('H10 and H11 carry the cut prefix', () => {
    const event = (pool) => ({ id: 'd', name: 'Fehlerfall', type: 'boundaryEvent', marker: 'error', legacy: 'error', pool });
    const late = (pool) => ({ id: 'b', name: 'Zeitung gelesen', type: 'startEvent', marker: null, legacy: 'timer', pool });
    const of = (pool) => namingHints({ language: 'de' }, { inferred: [event(pool)], changed: [late(pool)] }).filter((h) => h.code === 'H10' || h.code === 'H11').map((h) => h.message);
    const short = of('Ausleihe');
    expect(short).toHaveLength(2);
    expect(short.filter((m) => !m.startsWith('[Ausleihe] Event "'))).toEqual([]);
    expect(of(LONG)).toEqual(short.map((m) => m.replace('[Ausleihe] ', CUT)));
  });
});
