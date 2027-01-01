// The rules that check the inside of a subprocess: each at every kind of subprocess, what a subprocess
// may leave out, the severities, and what a finding says about its place.
import { describe, expect, test } from '@jest/globals';
import { runRules } from './rules.js';
import { validateModel } from './validate.js';
import { runPipeline, resolveRuleSet } from './pipeline.js';
import { strictFindings } from './strict-verdict.js';
import { migrateModel } from './migrate.js';
import { loadRuleProfile } from '../shared/rule-profile.js';
import { cleanLevel, DEFECTS, KINDS, flows, lending, node, pooled, sub, without } from '../../tests/support/subprocess-levels.mjs';

const findings = (model, profile = null) => runRules(structuredClone(model), profile, undefined, { withFindings: true }).findings.filter((f) => f.severity !== 'INFO');
const broken = (defect) => { const level = cleanLevel(); defect(level); return level; };
const expanded = (level, more) => lending(sub(level, { isExpanded: true, ...more }));
const passesStrict = async (model) => { const r = await runPipeline(structuredClone(model), {}); return [!!r.bpmnXml, strictFindings(r).filter((f) => f.channel === 'rules').map((f) => f.message)]; };

describe.each(KINDS)('%s', (_, build, prefix) => {
  test('a level without defects: no finding', () => {
    expect(findings(build(cleanLevel()))).toEqual([]);
    expect(findings(pooled(build(cleanLevel())))).toEqual([]);
  });
  test.each(DEFECTS)('%s: %s', (code, _what, defect, text) => {
    const model = build(broken(defect));
    for (const [lc, pool] of [[model, ''], [pooled(model), '[Lend book] ']]) {
      const found = findings(lc).filter((f) => f.code === code);
      expect(found).toHaveLength(1);
      expect(found[0].message.startsWith(pool + prefix)).toBe(true);
      const said = found[0].message.slice((pool + prefix).length);
      if (typeof text === 'string') expect(said).toBe(text);
      else expect(said).toMatch(text);
      // A flow into nothing on the first level of an expanded one was an error before and stays one.
      const wasError = code === 'S11' && !!model.nodes[1].isExpanded && !prefix.includes('>');
      expect(found[0].severity).toBe(wasError ? 'ERROR' : 'WARNING');
    }
  });
});

describe('start and end events (S11)', () => {
  const messages = (model) => findings(model).filter((f) => f.code === 'S11').map((f) => `${f.severity} ${f.message}`);
  const nested = KINDS[2][1];
  test('expanded on the first level: both are asked for, as an error, in the words of before', () => {
    expect(messages(expanded(without(without(cleanLevel(), 'startEvent'), 'endEvent')))).toEqual(
      ['ERROR [SubProcess "Book preparation"] Missing startEvent.', 'ERROR [SubProcess "Book preparation"] Missing endEvent.']);
  });
  test('collapsed or deeper: one without the other is a warning, neither is fine', () => {
    for (const [build, at] of [[(l) => lending(sub(l)), '"Book preparation"'], [nested, '"Book preparation" > "Book repair"']]) {
      expect(messages(build(without(cleanLevel(), 'endEvent')))).toEqual([`WARNING [SubProcess ${at}] Missing endEvent.`]);
      expect(messages(build(without(cleanLevel(), 'startEvent')))).toEqual([`WARNING [SubProcess ${at}] Missing startEvent.`]);
      expect(messages(build(without(without(cleanLevel(), 'startEvent'), 'endEvent')))).toEqual([]);
    }
  });
});

describe('what a subprocess may leave out', () => {
  const adHoc = (level, more) => sub(level, { isAdHoc: true, ...more });
  const steps = () => ({ nodes: [node('t1', 'userTask', 'Label book'), node('t2', 'userTask', 'Repair cover')], edges: [] });

  test('ad hoc, without start, end and flows: no finding, expanded, collapsed and nested; --strict passes', async () => {
    const inner = adHoc(steps(), { id: 'inner', isExpanded: true });
    const models = [expanded(steps(), { isAdHoc: true }), lending(adHoc(steps())), lending(sub({ nodes: [inner], edges: [] }))];
    for (const model of models) expect(await passesStrict(model)).toEqual([true, []]);
  });
  test('ad hoc with only a start or only an end: no finding (known limit)', () => {
    for (const type of ['startEvent', 'endEvent']) {
      const level = steps();
      level.nodes.push(node('ev', type, 'Work started'));
      expect(findings(expanded(level, { isAdHoc: true }))).toEqual([]);
    }
  });
  test('ad hoc: what its steps do have is checked, and a flow into nothing stays an error', () => {
    const level = broken((l) => DEFECTS.find(([code]) => code === 'M04')[2](l));
    expect(findings(expanded(level, { isAdHoc: true })).map((f) => f.code)).toEqual(['M04']);
    expect(findings(expanded({ ...steps(), edges: [{ id: 'lost', source: 't1', target: 'gone' }] }, { isAdHoc: true })))
      .toEqual([{ code: 'S11', severity: 'ERROR', message: '[SubProcess "Book preparation"] Edge "lost" unknown target: "gone"' }]);
  });
  test('isAdHoc on a transaction is no exemption: only a subProcess can be ad hoc', () => {
    expect(findings(expanded(steps(), { type: 'transaction', isAdHoc: true })).filter((f) => f.code === 'S11')).toHaveLength(2);
  });
  test('without a start event a step may begin the subprocess; without an end event a path may end in a step', () => {
    const noStart = cleanLevel(), noEnd = cleanLevel();
    without(noStart, 'startEvent'); without(noEnd, 'endEvent');
    for (const level of [noStart, noEnd]) expect(findings(lending(sub(level))).map((f) => f.code)).toEqual(['S11']);
    expect(findings(lending(sub(without(noStart, 'endEvent'))))).toEqual([]);
  });
  test('a link event without a partner is reported without start and end as well, and in an ad hoc one', () => {
    const level = () => ({ nodes: [node('t1', 'userTask', 'Label book'), node('out', 'intermediateThrowEvent', 'Shelf', { marker: 'link' }),
      node('in', 'intermediateCatchEvent', 'Desk', { marker: 'link' }), node('t2', 'userTask', 'Repair cover')], edges: [...flows('t1', 'out'), ...flows('in', 't2')] });
    for (const model of [lending(sub(level())), expanded(level(), { isAdHoc: true })]) {
      expect(findings(model).map((f) => `${f.code} ${f.message.slice(0, 64)}`)).toEqual([
        'S04 [SubProcess "Book preparation"] Link catch event "in" (Desk) has', 'S07 [SubProcess "Book preparation"] Link throw event "out" has no ou']);
    }
  });
  test('link events pair on one level only', () => {
    const level = without(without(cleanLevel(), 'startEvent'), 'endEvent');
    level.nodes = level.nodes.filter((n) => n.id !== 'in');
    const model = lending(sub(level));
    model.nodes.push(node('in', 'intermediateCatchEvent', 'Shelf', { marker: 'link' }));
    model.edges.push(...flows('in', 'hand'));
    expect(findings(model).map((f) => f.code)).toEqual(['S04', 'S07']);
  });
  test('two link catch events with one name are still reported once', () => {
    const level = broken((l) => { l.nodes.push(node('in2', 'intermediateCatchEvent', 'Shelf', { marker: 'link' })); l.edges.push(...flows('in2', 'z')); });
    expect(findings(expanded(level)).map((f) => f.message.split(' — ')[0])).toEqual(['Link catch events "in", "in2" share the link name "Shelf" on one level (subprocess "prepare")']);
  });
  test('task names without a language are judged at the top level only (M01)', () => {
    const model = expanded(broken((l) => { l.nodes.find((n) => n.id === 'label').name = 'Label'; }));
    model.nodes.find((n) => n.id === 'hand').name = 'Check book';
    delete model.language;
    expect(findings(model)).toEqual([]);
    expect(findings({ ...model, language: 'en' }).map((f) => f.code)).toEqual(['M01']);
  });
});

describe('the house rule: with a start and an end event every step is connected, as in a process', () => {
  const parallel = (l) => { l.nodes.push(node('x', 'userTask', 'Note damage')); l.edges.push(...flows('x', 'stop')); };
  const reminder = (l) => { l.nodes = l.nodes.filter((n) => n.id !== 'stop'); l.edges = l.edges.filter((e) => e.target !== 'stop'); };
  test.each([['a step beside the start event (allowed by OMG §10.5.2)', parallel, ['S04']], ['a boundary path that ends in a step', reminder, ['S07', 'S08']]])('%s: refused by --strict', async (_, defect, codes) => {
    expect(findings(expanded(broken(defect))).map((f) => f.code)).toEqual(codes);
    const [written, strict] = await passesStrict(expanded(broken(defect)));
    expect([written, strict.length]).toEqual([true, codes.length]);
  });
});

describe('message flows inside one pool (S09)', () => {
  const inPool = (level, flow, more = {}) => pooled(expanded(level, more), { collapsedPools: [{ id: 'reader', name: 'Reader' }], messageFlows: [{ id: 'mf', name: 'Notice', ...flow }] });
  const s09 = (model, profile) => findings(model, profile).filter((f) => f.code === 'S09').map((f) => `${f.severity} ${f.message}`);
  const SAME = 'MessageFlow "mf" is within pool "lending" — message flows must cross pool boundaries.';
  test('the words of before on the top level, as an error; the place is added for an end in a subprocess', () => {
    expect(s09(inPool(cleanLevel(), { source: 'hand', target: 'start' }))).toEqual([`ERROR ${SAME}`]);
    expect(s09(inPool(cleanLevel(), { source: 'notice', target: 'hand' }))).toEqual([`WARNING ${SAME} Here its source "notice" lies in SubProcess "Book preparation".`]);
    expect(s09(inPool(cleanLevel(), { source: 'hand', target: 'notice' }, { isExpanded: false }))).toEqual([`WARNING ${SAME} Here its target "notice" lies in SubProcess "Book preparation".`]);
    expect(s09(inPool(cleanLevel(), { source: 'notice', target: 'repair' }))).toEqual(
      [`WARNING ${SAME} Here its source "notice" lies in SubProcess "Book preparation", its target "repair" lies in SubProcess "Book preparation".`]);
    expect(s09(inPool(cleanLevel(), { source: 'notice', target: 'lending' }))).toEqual([`WARNING ${SAME} Here its source "notice" lies in SubProcess "Book preparation".`]);
  });
  test('the whole nesting is named', () => {
    const model = pooled(KINDS[2][1](cleanLevel()), { messageFlows: [{ id: 'mf', source: 'notice', target: 'hand' }] });
    expect(s09(model)[0]).toMatch(/its source "notice" lies in SubProcess "Book preparation" > "Book repair"\.$/);
  });
  test('to another pool: nothing; from a step to itself: the error of before', () => {
    expect(s09(inPool(cleanLevel(), { source: 'notice', target: 'reader' }))).toEqual([]);
    expect(s09(inPool(cleanLevel(), { source: 'notice', target: 'notice' }))).toEqual(['ERROR MessageFlow "mf" is within pool "notice" — message flows must cross pool boundaries.']);
  });
  test('a stated severity holds', () => {
    expect(s09(inPool(cleanLevel(), { source: 'notice', target: 'hand' }), { overrides: { S09: { severity: 'ERROR' } } })[0]).toMatch(/^ERROR /);
  });
});

describe('severity', () => {
  const S05 = DEFECTS.find(([code]) => code === 'S05')[2], M04 = DEFECTS.find(([code]) => code === 'M04')[2];
  const strict = loadRuleProfile(new URL('../../rules/strict-profile.json', import.meta.url).pathname);
  const set = (severity, off = []) => resolveRuleSet({ set: 'library', title: { en: 'Library' }, version: '1.0', languages: ['en'], severity, off });
  const of = (defect, code, profile) => findings(expanded(broken(defect)), profile).filter((f) => f.code === code).map((f) => f.severity);
  test('by default a warning, also where the rule is an error for a process; the file is still written', async () => {
    expect(of(S05, 'S05', null)).toEqual(['WARNING']);
    const main = expanded(cleanLevel());
    Object.assign(main, broken(S05));
    expect(findings(main).map((f) => `${f.code} ${f.severity}`)).toEqual(['S05 ERROR']);
    const [written, rules] = await passesStrict(expanded(broken(S05)));
    expect([written, rules.length]).toEqual([true, 1]);
  });
  test('a profile or a rule set that states a severity is followed, the default value included', () => {
    expect(of(S05, 'S05', { overrides: { S05: { severity: 'ERROR' } } })).toEqual(['ERROR']);
    expect(of(S05, 'S05', set({ S05: 'ERROR' }))).toEqual(['ERROR']);
    expect(of(S05, 'S05', set({ M04: 'ERROR' }))).toEqual(['WARNING']);
    expect(of(M04, 'M04', set({ M04: 'ERROR' }))).toEqual(['ERROR']);
    expect(of(M04, 'M04', set({ M04: 'INFO' }))).toEqual([]); // not among errors and warnings
    expect(of(M04, 'M04', set({}, ['M04']))).toEqual([]);
  });
  test('the strict profile: the style rules it raises are errors inside too, S05 stays a warning', () => {
    expect(of(M04, 'M04', strict)).toEqual(['ERROR']);
    expect(of(S05, 'S05', strict)).toEqual(['WARNING']);
  });
});

describe('the place a finding names', () => {
  const dead = DEFECTS.find(([, what]) => what === 'a path that breaks off')[2];
  const wrap = (name, inner, more = {}) => sub({ nodes: [inner], edges: [] }, { id: `box_${inner.id}`, name, ...more });
  const only = (model) => { const [f, ...rest] = findings(model).map((x) => x.message); expect(rest).toEqual([]); return f; };
  const renamed = (suffix) => JSON.parse(JSON.stringify(broken(dead)).replace(/"(id|source|target|attachedTo)":"([^"]+)"/g, `"$1":"$2${suffix}"`));

  test('two side by side with one name are told apart by their ids, also when one is empty', () => {
    const two = (b) => { const m = lending(sub(renamed('_1'), { id: 'p1' })); m.nodes.splice(2, 0, b); m.edges = flows('start', 'p1', 'p2', 'hand', 'end'); return m; };
    expect(findings(two(sub(renamed('_2'), { id: 'p2' }))).map((f) => f.message.split(' Node')[0])).toEqual(
      ['[SubProcess "Book preparation" (p1)]', '[SubProcess "Book preparation" (p2)]']);
    expect(only(two({ id: 'p2', type: 'subProcess', name: 'Book preparation' }))).toMatch(/^\[SubProcess "Book preparation" \(p1\)\] Node/);
  });
  test('one name on different levels: the nesting tells them apart', () => {
    expect(only(lending(wrap('Book preparation', sub(broken(dead)))))).toMatch(/^\[SubProcess "Book preparation" > "Book preparation"\] Node/);
  });
  test('a long name is cut like a pool name, the id stands in for a missing one', () => {
    expect(only(lending(sub(broken(dead), { name: 'x'.repeat(5000) })))).toBe(`[SubProcess "${'x'.repeat(200)}…"] Node "repair" has no outgoing flow — path may not terminate.`);
    expect(only(lending(sub(broken(dead), { name: undefined })))).toMatch(/^\[SubProcess "prepare"\] /);
  });
  test('the first level of an expanded one keeps the full name in the findings it had before (S11)', () => {
    const name = 'x'.repeat(300);
    expect(findings(expanded(without(cleanLevel(), 'endEvent'), { name })).filter((f) => f.code === 'S11').map((f) => f.message)).toEqual([`[SubProcess "${name}"] Missing endEvent.`]);
  });
  test('a nesting deeper than six levels is shortened in the middle and keeps the innermost id', () => {
    const nest = (n) => { let box = sub(broken(dead)); for (let i = n - 1; i >= 1; i--) box = wrap(`L${i}`, box, { id: `l${i}` }); return lending(box); };
    expect(only(nest(6))).toMatch(/^\[SubProcess "L1" > "L2" > "L3" > "L4" > "L5" > "Book preparation"\] /);
    expect(only(nest(7))).toMatch(/^\[SubProcess "L1" > "L2" > "L3" > … > "L5" > "L6" > "Book preparation" \(prepare\)\] /);
    expect(only(nest(150)).length).toBeLessThan(200);
  });
});

describe('through the entry points of the library', () => {
  const S07 = broken(DEFECTS.find(([, what]) => what === 'a path that breaks off')[2]);
  const TEXT = '[SubProcess "Book preparation"] Node "repair" has no outgoing flow — path may not terminate.';
  test('validateModel, both forms of a 1.x model', () => {
    expect(validateModel(expanded(S07))).toMatchObject({ errors: [], warnings: [TEXT] });
    expect(validateModel(pooled(expanded(S07)))).toMatchObject({ errors: [], warnings: [`[Lend book] ${TEXT}`] });
  });
  // The CLI, MCP and HTTP refuse both at the schema; the library has no such gate, and took them before.
  test('content that breaks the schema does not throw: a text as edges, a number as a name', async () => {
    const unreadable = lending(sub({ nodes: [node('t1', 'userTask', 'Label book')], edges: 'x' }));
    expect(validateModel(structuredClone(unreadable))).toMatchObject({ errors: [], warnings: [] });
    expect((await runPipeline(unreadable, {})).bpmnXml).toContain('id="t1"');
    const level = cleanLevel();
    level.nodes.find((n) => n.id === 'g').name = 5;
    const QUESTION = '[SubProcess "Book preparation"] XOR gateway "g" should be a question (e.g. "Antrag gültig?").';
    const { language, ...undeclared } = lending(sub(level));
    for (const model of [{ language, ...undeclared }, undeclared]) expect(validateModel(model).warnings).toContain(QUESTION);
  });
  test('format 2.x: the same text, with its code', () => {
    const { model, catalog } = migrateModel(expanded(S07), {});
    const result = validateModel(model, null, { catalog });
    expect(result.errors).toEqual([]);
    expect(result.findings.filter((f) => f.message.endsWith(TEXT)).map((f) => [f.code, f.severity])).toEqual([['S07', 'WARNING']]);
  });
  test('the .bpmn and .svg of a model that gets a finding are those of a run without the rule', async () => {
    const off = await runPipeline(expanded(S07), { ruleProfile: { overrides: { S07: { severity: 'OFF' } } } });
    const on = await runPipeline(expanded(S07), {});
    expect([on.validation.warnings, off.validation.warnings]).toEqual([[TEXT], []]);
    expect([on.bpmnXml, on.svg]).toEqual([off.bpmnXml, off.svg]);
  });
});
