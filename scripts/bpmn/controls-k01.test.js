/** K01: segregation of duties between performing and approving, at steps marked with `control`. */
import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import * as controls from './controls.js';
import { runRules } from './rules.js';
import { generateDiagramSet, runPipeline } from './pipeline.js';
import { validateModel } from './validate.js';
import { migrateModel } from './migrate.js';
import { resolveFields } from './model-v2.js';

const read = (path) => JSON.parse(readFileSync(new URL(`../../tests/${path}`, import.meta.url), 'utf8'));
const base = () => read('fixtures/controls/bestellung-freigabe.json');
const at = (lc, id) => lc.nodes.find((n) => n.id === id);
const judged = (result, hints) => ({ k01: (result.findings ?? []).filter((f) => f.code === 'K01'), hints: hints.filter((h) => ['H32', 'H33'].includes(h.code)) });
const run = (lc) => { const hints = []; return judged(runRules(lc, null, undefined, { withFindings: true, hints }), hints); };
const texts = (list) => list.map((x) => x.message);
const user = (id, lane, more = {}) => ({ id, type: 'userTask', name: `Schritt ${id}`, ...(lane && { lane }), ...more });
const flow = (...ids) => ids.slice(1).map((target, i) => ({ source: ids[i], target }));
const approval = (over = {}) => ({ control: { type: 'approval', ...over } });
/** A model in the lanes L1 "Einkauf" and L2 "Leitung"; the steps in a chain unless `edges` says otherwise. */
const chain = (nodes, edges = flow(...nodes.map((n) => n.id))) => ({ id: 'P', name: 'P', lanes: [{ id: 'L1', name: 'Einkauf' }, { id: 'L2', name: 'Leitung' }], nodes, edges });
const performs = (id, role, ...steps) => `Approval step "${id}" is performed by the role "${role}", which also performs the step(s) it secures: ${steps.map((s) => `"${s}"`).join(', ')}.`;
/** The same without `secures`, where K01 has found out the steps itself. */
const infers = (...given) => `${performs(...given)} If it approves other steps, name them in "secures" of its control.`;
const undecided = (id, reason) => `Approval step "${id}" (K01): cannot decide — ${reason}.`;

describe('with secures', () => {
  test('same role performs and approves: a WARNING', () => {
    expect(run(base())).toEqual({ k01: [{ code: 'K01', severity: 'WARNING', message: performs('freigeben', 'Einkauf', 'erfassen') }], hints: [] });
  });

  test('another role approves: nothing', () => {
    const lc = base(); at(lc, 'freigeben').lane = 'L2';
    expect(run(lc)).toEqual({ k01: [], hints: [] });
  });

  test('only the steps named count, not those before the approval', () => {
    expect(run(chain([user('a', 'L1'), user('b', 'L2'), user('f', 'L1', approval({ secures: ['b'] }))])).k01).toEqual([]);
  });

  test('sameRoleAllowed with a compensating control: H33 instead of a finding', () => {
    const lc = base(); Object.assign(at(lc, 'freigeben').control, { sameRoleAllowed: true, compensatingControl: 'Monatliche Stichprobe' });
    expect(run(lc)).toEqual({ k01: [], hints: [{ code: 'H33', message: 'Approval step "freigeben" (K01): a second person of the role "Einkauf" approves (sameRoleAllowed); compensating control: Monatliche Stichprobe.', elements: ['freigeben', 'erfassen'] }] });
    delete at(lc, 'freigeben').control.compensatingControl;
    expect(texts(run(lc).hints)).toEqual(['Approval step "freigeben" (K01): a second person of the role "Einkauf" approves (sameRoleAllowed).']);
    at(lc, 'freigeben').lane = 'L2';
    expect(run(lc)).toEqual({ k01: [], hints: [] });
  });

  test('no performer or an unknown secured step: H32', () => {
    const lc = base(); delete at(lc, 'erfassen').lane;
    expect(run(lc)).toEqual({ k01: [], hints: [{ code: 'H32', message: undecided('freigeben', 'step "erfassen" has no performer'), elements: ['freigeben'] }] });
    const lc2 = base(); at(lc2, 'freigeben').control.secures = ['gibtsnicht'];
    expect(run(lc2)).toEqual({ k01: [], hints: [{ code: 'H32', message: undecided('freigeben', 'secures names "gibtsnicht", which is no step or data object of this model'), elements: ['freigeben'] }] });
    const lc3 = base(); delete at(lc3, 'freigeben').lane;
    expect(texts(run(lc3).hints)).toEqual([undecided('freigeben', 'step "freigeben" has no performer')]);
  });

  test('what can be decided is reported beside what cannot', () => {
    const lc = chain([user('a', 'L1'), user('b'), user('f', 'L1', approval({ secures: ['a', 'b', 'x'] }))]);
    const { k01, hints } = run(lc);
    expect(texts(k01)).toEqual([performs('f', 'Einkauf', 'a')]);
    expect(texts(hints)).toEqual([undecided('f', 'secures names "x", which is no step or data object of this model; step "b" has no performer')]);
  });

  test('an approval that names itself, or nothing but itself, is not decided silently', () => {
    expect(texts(run(chain([user('a', 'L2'), user('f', 'L1', approval({ secures: ['f'] }))])).hints)).toEqual([undecided('f', 'no other step is secured')]);
  });

  test('a step of another pool is found, and judged by its performer', () => {
    const pools = (role) => ({ pools: [
      { ...chain([user('a', 'L1', { role: 'Kasse' })]), id: 'P1' },
      { id: 'P2', name: 'P2', lanes: [{ id: 'L3', name: 'Revision' }], nodes: [user('f', 'L3', { role, ...approval({ secures: ['a'] }) })], edges: [] },
    ] });
    expect(texts(run(pools('Kasse')).k01)).toEqual([performs('f', 'Kasse', 'a')]);
    expect(run(pools('Revision'))).toEqual({ k01: [], hints: [] });
  });

  test('a secured subprocess stands for the steps in it', () => {
    const sub = { id: 'sub', type: 'subProcess', name: 'Sub', isExpanded: true, lane: 'L2', nodes: [user('x', 'L1'), user('y')], edges: flow('x', 'y') };
    expect(texts(run(chain([sub, user('f', 'L1', approval({ secures: ['sub'] }))])).k01)).toEqual([performs('f', 'Einkauf', 'x')]);
    expect(texts(run(chain([sub, user('f', 'L2', approval({ secures: ['sub'] }))])).k01)).toEqual([performs('f', 'Leitung', 'y')]); // y inherits the lane of its subprocess
  });
});

describe('what is not compared', () => {
  const expanded = (id, lane, nodes, more = {}) => ({ id, type: 'subProcess', name: id, isExpanded: true, lane, nodes, edges: [], ...more });

  test('the approval itself inside a secured subprocess, and the steps an approving subprocess consists of', () => {
    expect(run(chain([expanded('sub', 'L2', [user('a'), user('f', 'L1', approval({ secures: ['sub'] }))])]))).toEqual({ k01: [], hints: [] });
    expect(run(chain([user('a', 'L2'), expanded('f', 'L1', [user('x')], approval({ secures: ['a', 'x'] }))]))).toEqual({ k01: [], hints: [] });
  });

  test('an automatic step inside a secured subprocess', () => {
    const service = { id: 'auto', type: 'serviceTask', name: 'Prüfsumme bilden', lane: 'L1' };
    expect(run(chain([expanded('sub', 'L2', [user('a'), service]), user('f', 'L1', approval({ secures: ['sub'] }))]))).toEqual({ k01: [], hints: [] });
  });

  test('a step of the same id in another pool, when the own pool has one', () => {
    const pool = (id, lane, nodes) => ({ id, name: id, lanes: [{ id: `${id}_L`, name: lane }], nodes, edges: [] });
    const lc = { pools: [pool('P1', 'Einkauf', [user('a')]), pool('P2', 'Leitung', [user('a', 'P2_L')]), pool('P3', 'Einkauf', [])] };
    lc.pools[0].nodes[0].lane = 'P1_L';
    lc.pools[1].nodes.push(user('f', 'P2_L', approval({ secures: ['a'] })));
    expect(texts(run(lc).k01)).toEqual([performs('f', 'Leitung', 'a')]);
  });

  test('a control of another type; sameRoleAllowed counts only as true', () => {
    const lc = base(); at(lc, 'freigeben').control.type = 'review';
    expect(run(lc)).toEqual({ k01: [], hints: [] });
    Object.assign(at(lc, 'freigeben').control, { type: 'approval', sameRoleAllowed: 'ja' });
    expect(run(lc).k01).toHaveLength(1);
  });
});

describe('nothing left to compare', () => {
  const automatic = { id: 'u', type: 'subProcess', name: 'Bestand buchen', isExpanded: true, lane: 'L1',
    nodes: [{ id: 'si', type: 'startEvent', name: 'Start' }, { id: 'auto', type: 'serviceTask', name: 'Bestand zählen' }, { id: 'ei', type: 'endEvent', name: 'Ende' }], edges: flow('si', 'auto', 'ei') };
  const onlyAutomatic = { k01: [], hints: [{ code: 'H32', message: undecided('f', 'the steps it secures are all automatic'), elements: ['f'] }] };

  test('a subprocess of automatic steps only: H32, with secures and without', () => {
    expect(run(chain([automatic, user('f', 'L1', approval({ secures: ['u'] }))]))).toEqual(onlyAutomatic);
    expect(run(chain([automatic, user('f', 'L1', approval())]))).toEqual(onlyAutomatic);
    expect(run(chain([user('a', 'L2'), automatic, user('f', 'L1', approval())]))).toEqual({ k01: [], hints: [] }); // one step is left
  });

  test('the same in format 2.2', async () => {
    const catalog = { actors: [{ id: 'desk', name: 'Ausleihe', kind: 'role' }] };
    const assignments = [{ type: 'D', actor: 'desk' }];
    for (const control of [{ type: 'approval', secures: ['u'] }, { type: 'approval' }]) {
      const { lane, ...u } = automatic;
      const nodes = [{ id: 's', type: 'startEvent', name: 'Start' }, { ...u, assignments }, { id: 'f', type: 'userTask', name: 'Bestand prüfen', assignments, control }, { id: 'e', type: 'endEvent', name: 'Ende' }];
      const { validation } = await runPipeline({ $schemaVersion: '2.2', catalog: 'c.json', id: 'P', name: 'P', nodes, edges: flow('s', 'u', 'f', 'e') }, { catalog });
      expect(validation.errors).toEqual([]);
      expect(judged(validation, validation.hints)).toEqual(onlyAutomatic);
    }
  });

  test('an approving subprocess that names only its own steps: H32', () => {
    const f = { id: 'f', type: 'subProcess', name: 'Bestand prüfen', isExpanded: true, lane: 'L1', nodes: [user('x')], edges: [], ...approval({ secures: ['x'] }) };
    expect(texts(run(chain([user('a', 'L1'), f])).hints)).toEqual([undecided('f', 'no other step is secured')]);
  });
});

describe('only activities count as secured steps', () => {
  const lc = (secures, ...more) => { const m = chain([user('a', 'L2'), user('f', 'L1', approval({ secures }))]); m.nodes.push(...more); return m; };
  const other = (type, lane, more) => ({ id: 'd', type, name: 'Antrag', ...(lane && { lane }), ...more });

  test.each([
    ['a data object in a lane', other('dataObjectReference', 'L1')], ['a data object without a lane', other('dataObjectReference')], ['a data store', other('dataStoreReference', 'L1')],
    ['a start event', other('startEvent', 'L1')], ['a gateway', other('exclusiveGateway', 'L1')], ['a boundary event', other('boundaryEvent', 'L1', { attachedTo: 'a', marker: 'timer' })],
  ])('%s: H32, never a finding', (_label, node) => {
    expect(run({ ...lc(['d'], node), associations: [{ source: 'a', target: 'd', directed: true }] })).toEqual({ k01: [], hints: [{ code: 'H32', message: undecided('f', 'secures names "d", which is no activity'), elements: ['f'] }] });
  });

  test('beside a step, which is still judged', () => {
    const { k01, hints } = run(lc(['b', 'd'], other('startEvent', 'L1'), user('b', 'L1')));
    expect([texts(k01), texts(hints)]).toEqual([[performs('f', 'Einkauf', 'b')], [undecided('f', 'secures names "d", which is no activity')]]);
  });

  test('a data node in the list, after the translation to 2.2: H32 says how to name the data object', async () => {
    const model = { $schemaVersion: '1.4', ...lc(['d'], other('dataObjectReference', 'L1')), associations: [{ id: 'as', source: 'a', target: 'd', directed: true }] };
    model.nodes.unshift({ id: 's', type: 'startEvent', name: 'Start', lane: 'L2' });
    model.nodes.push({ id: 'e', type: 'endEvent', name: 'Ende', lane: 'L1' });
    model.edges = flow('s', 'a', 'f', 'e').map((edge, i) => ({ id: `flow${i}`, ...edge }));
    const translated = migrateModel(model);
    expect(at(translated.model, 'f').control.secures).toEqual(['d']);
    const judge = async () => {
      const { validation } = await runPipeline(structuredClone(translated.model), { catalog: translated.catalog });
      expect(validation.errors).toEqual([]);
      return judged(validation, validation.hints);
    };
    expect(await judge()).toEqual({ k01: [], hints: [{ code: 'H32', message: undecided('f', 'secures lists "d", which is a data object and no step; name it alone, "secures": "d"'), elements: ['f'] }] });
    at(translated.model, 'f').control.secures = 'd'; // as the hint says
    expect(await judge()).toEqual({ k01: [], hints: [] });
    at(translated.model, 'f').assignments = at(translated.model, 'a').assignments;
    expect(texts((await judge()).k01)).toEqual([performs('f', 'Leitung', 'a')]);
  });
});

describe('without secures', () => {
  test('rework in a loop counts', () => {
    const lc = base(); at(lc, 'freigeben').lane = 'L2'; delete at(lc, 'freigeben').control.secures;
    lc.nodes.push({ id: 'g', type: 'exclusiveGateway', name: 'Freigegeben?', lane: 'L2' }, { id: 'korrigieren', type: 'userTask', name: 'Bestellung korrigieren', lane: 'L2' });
    lc.edges = [{ source: 's', target: 'erfassen' }, { source: 'erfassen', target: 'freigeben' }, { source: 'freigeben', target: 'g' },
      { source: 'g', target: 'e', label: 'ja' }, { source: 'g', target: 'korrigieren', label: 'nein' }, { source: 'korrigieren', target: 'freigeben' }];
    expect(run(lc)).toEqual({ k01: [{ code: 'K01', severity: 'WARNING', message: infers('freigeben', 'Leitung', 'korrigieren') }], hints: [] });
  });

  test('steps after the approval do not count, nor do automatic ones', () => {
    const service = { id: 'auto', type: 'serviceTask', name: 'Prüfsumme bilden', lane: 'L2' };
    expect(run(chain([user('a', 'L1'), service, user('f', 'L2', approval()), user('z', 'L2')]))).toEqual({ k01: [], hints: [] });
  });

  test('a path runs through a boundary event of its host and through a link', () => {
    const boundary = { id: 'b', type: 'boundaryEvent', name: 'Frist um', attachedTo: 'a', marker: 'timer', lane: 'L1' };
    expect(texts(run(chain([user('a', 'L1'), boundary, user('f', 'L1', approval())], flow('b', 'f'))).k01)).toEqual([infers('f', 'Einkauf', 'a')]);
    const link = (id, type) => ({ id, type, name: 'Weiter', marker: 'link', lane: 'L1' });
    const lc = chain([user('a', 'L1'), link('t', 'intermediateThrowEvent'), link('c', 'intermediateCatchEvent'), user('f', 'L1', approval())], [...flow('a', 't'), ...flow('c', 'f')]);
    expect(texts(run(lc).k01)).toEqual([infers('f', 'Einkauf', 'a')]);
  });

  test('no step lies before it: H32, not silence', () => {
    expect(texts(run(chain([user('f', 'L1', approval()), user('z', 'L1')])).hints)).toEqual([undecided('f', 'no step that is not automatic leads to it; name the steps in secures')]);
  });
});

describe('who performs a step in 1.x', () => {
  test('the lane by nodeIds and in a nested lane, by its name', () => {
    const lc = { id: 'P', name: 'P', lanes: [{ id: 'L', name: 'Handel', children: [{ id: 'L1', name: 'Einkauf', nodeIds: ['a', 'f'] }, { id: 'L2', name: 'Verkauf', nodeIds: ['b'] }] }],
      nodes: [user('a'), user('b'), user('f', null, approval())], edges: flow('a', 'b', 'f') };
    expect(texts(run(lc).k01)).toEqual([infers('f', 'Einkauf', 'a')]);
  });

  test('lanes of the same name in two pools are two roles, in one pool one', () => {
    const pool = (id, name, nodes) => ({ id, name, lanes: [{ id: `${id}_L`, name: 'Leitung' }], nodes: nodes.map((n) => ({ ...n, lane: `${id}_L` })), edges: [] });
    const f = user('f', null, approval({ secures: ['a'] }));
    expect(run({ pools: [pool('P1', 'Ausleihe', [user('a')]), pool('P2', 'Erwerbung', [f])] })).toEqual({ k01: [], hints: [] });
    expect(texts(run({ pools: [pool('P1', 'Ausleihe', [user('a'), f]), pool('P2', 'Erwerbung', [user('b')])] }).k01)).toEqual([performs('f', 'Leitung', 'a')]);
    const twice = { ...chain([user('a', 'L1'), user('f', 'L2', approval())]), lanes: [{ id: 'L1', name: 'Leitung' }, { id: 'L2', name: 'Leitung' }] };
    expect(texts(run(twice).k01)).toEqual([infers('f', 'Leitung', 'a')]);
  });

  test('nested lanes of the same name are one role only with the same path', () => {
    const department = (id, name, child) => ({ id, name, children: [{ id: child, name: 'Leitung' }] });
    const lc = (second) => ({ ...chain([user('a', 'A1'), user('f', 'B1', approval())]), lanes: [department('A', 'Ausleihe', 'A1'), department('B', second, 'B1')] });
    expect(run(lc('Erwerbung'))).toEqual({ k01: [], hints: [] });
    expect(texts(run(lc('Ausleihe')).k01)).toEqual([infers('f', 'Leitung', 'a')]);
    const above = { ...chain([user('a', 'A'), user('f', 'A1', approval())]), lanes: [department('A', 'Leitung', 'A1')] };
    expect(run(above)).toEqual({ k01: [], hints: [] }); // a lane and its parent
  });

  test('a role named as its own lane is that lane, also when a lane before it has the name', () => {
    const department = (id, name, child) => ({ id, name, children: [{ id: child, name: 'Leitung' }] });
    const lc = { ...chain([user('a', 'A1'), user('f', 'B1', { role: 'Leitung', ...approval() })]), lanes: [department('A', 'Ausleihe', 'A1'), department('B', 'Erwerbung', 'B1')] };
    expect(run(lc)).toEqual({ k01: [], hints: [] });
  });

  test('a step in a subprocess takes the lane of the subprocess', () => {
    const sub = { id: 'sub', type: 'subProcess', name: 'Sub', isExpanded: true, lane: 'L1', nodes: [user('a'), user('f', null, approval())], edges: flow('a', 'f') };
    expect(texts(run(chain([sub])).k01)).toEqual([infers('f', 'Einkauf', 'a')]);
  });
});

describe('role in 1.x: the same outcome before and after the translation to 2.2', () => {
  const judge = (lc, controlsOf = null) => { const hints = []; const { messages = [] } = controls.checkK01(lc, { controls: controlsOf, hint: (h) => hints.push(h.message) }); return { messages, hints }; };
  const both = (lc) => {
    const { model, catalog, report } = migrateModel({ $schemaVersion: '1.4', ...lc });
    expect(report.status).toBe('translated');
    const { lc: form, resolved, errors } = resolveFields(model, { catalog });
    expect(errors).toEqual([]);
    const after = judge(form, controls.controlContextOf(model, resolved));
    expect(judge(lc)).toEqual(after);
    return after;
  };
  const f = (lane, role, secures = ['a']) => user('f', lane, { ...(role && { role }), ...approval({ secures }) });
  const finding = (role, step = 'a') => ({ messages: [performs('f', role, step)], hints: [] });
  const nothing = { messages: [], hints: [] };
  const sub = (more, child) => ({ id: 'sub', type: 'subProcess', name: 'Sub', isExpanded: true, nodes: [user('x', null, child)], edges: [], ...more });
  const pool = (id, lane, nodes) => ({ id, name: id, lanes: [{ id: `${id}_L`, name: lane }], nodes: nodes.map((n) => ({ ...n, lane: `${id}_L` })), edges: [] });

  test.each([
    ['one role in two lanes', chain([user('a', 'L1', { role: 'Kasse' }), f('L2', 'Kasse')]), finding('Kasse')],
    ['two roles in one lane', chain([user('a', 'L1', { role: 'Kasse' }), f('L1', 'Revision')]), nothing],
    ['a role in the lane of the other step', chain([user('a', 'L1'), f('L1', 'Revision')]), nothing],
    ['a role named as another lane is that lane', chain([user('a', 'L2'), f('L1', 'Leitung')]), finding('Leitung')],
    ['a role named as its own lane is that lane', chain([user('a', 'L1'), f('L1', 'Einkauf')]), finding('Einkauf')],
    ['a role and no lane', chain([user('a', 'L1', { role: 'Kasse' }), f(null, 'Kasse')]), finding('Kasse')],
    ['one role in two pools', { pools: [pool('P1', 'Ausleihe', [user('a', null, { role: 'Kasse' })]), pool('P2', 'Erwerbung', [f(null, 'Kasse')])] }, finding('Kasse')],
    ['a role named as a lane of another pool is not that lane', { pools: [pool('P1', 'Leitung', [user('a')]), pool('P2', 'Erwerbung', [f(null, 'Leitung')])] }, nothing],
    ['lanes of the same name in two pools', { pools: [pool('P1', 'Leitung', [user('a')]), pool('P2', 'Leitung', [f()])] }, nothing],
    ['the role of a subprocess holds for its steps', chain([sub({ lane: 'L1', role: 'Kasse' }), f('L2', 'Kasse', ['sub'])]), finding('Kasse', 'x')],
    ['a role inside a subprocess does not count', chain([sub({ lane: 'L1' }, { role: 'Kasse' }), f('L1', null, ['sub'])]), finding('Einkauf', 'x')],
    ['nor in a process without lanes', { id: 'P', name: 'P', nodes: [user('a', null, { role: 'Kasse' }), f(null, 'Kasse')], edges: [] }, { messages: [], hints: [undecided('f', 'step "f" has no performer')] }],
  ])('%s', (_label, lc, expected) => { expect(both(lc)).toEqual(expected); });
});

describe('format 2.2', () => {
  const catalog = read('fixtures-v2/automatic-steps-catalog.json');
  const model = () => { const m = read('fixtures-v2/automatic-steps-short.json'); m.$schemaVersion = '2.2'; return m; };
  const mark = (m, secures, actor) => {
    Object.assign(at(m, 'approve'), { control: { type: 'approval', ...(secures && { secures }) } }, actor && { assignments: [{ type: 'D', actor }] });
    return m;
  };
  const generated = async (m, data = catalog) => { const { validation } = await runPipeline(structuredClone(m), { catalog: data }); return judged(validation, validation.hints); };

  test('the performer comes from the assignments and is named as in the catalogue', async () => {
    expect(await generated(mark(model(), ['check']))).toEqual({ k01: [], hints: [] });
    expect(texts((await generated(mark(model(), ['check'], 'clerk'))).k01)).toEqual([performs('approve', 'Case worker', 'check')]);
  });

  test('without secures an automatic step before it does not count', async () => {
    expect(await generated(mark(model()))).toEqual({ k01: [], hints: [] });
  });

  const withData = (approveReads) => {
    const m = mark(model());
    at(m, 'register').dataAccess = [{ data: 'd_order', access: 'read' }];
    at(m, 'check').dataAccess = [{ data: 'd_order', access: 'write' }, { data: 'd_note' }];
    if (approveReads) at(m, 'approve').dataAccess = approveReads;
    return [m, { ...catalog, data: [{ id: 'd_order', name: 'Order' }, { id: 'd_note', name: 'Note' }, { id: 'd_free', name: 'Free' }] }];
  };

  test('a data item stands for the steps that write it', async () => {
    const [m, data] = withData();
    at(m, 'approve').control.secures = 'd_order';
    expect(await generated(m, data)).toEqual({ k01: [], hints: [] });
    expect(texts((await generated(mark(m, 'd_order', 'clerk'), data)).k01)).toEqual([performs('approve', 'Case worker', 'check')]);
    expect(texts((await generated(mark(m, 'd_note'), data)).hints)).toEqual([undecided('approve', 'no other step writes the data object "d_note"')]);
    expect(texts((await generated(mark(m, 'd_free'), data)).hints)).toEqual([undecided('approve', 'no other step writes the data object "d_free"')]);
    expect(texts((await generated(mark(m, 'd_missing'), data)).hints)).toEqual([undecided('approve', 'secures names "d_missing", which is no step or data object of this model')]);
  });

  test('without secures the writers of what the approval reads count, before the paths', async () => {
    const [m, data] = withData([{ data: 'd_order', access: 'read' }]);
    m.nodes.push({ id: 'late', type: 'userTask', name: 'Correct order', assignments: [{ type: 'D', actor: 'teamlead' }], dataAccess: [{ data: 'd_order', access: 'write' }] });
    m.edges = m.edges.map((e) => (e.source === 'send' ? { source: 'send', target: 'late' } : e)).concat({ source: 'late', target: 'end' });
    expect(texts((await generated(m, data)).k01)).toEqual([infers('approve', 'Team lead', 'late')]);
  });

  test('what the approval only writes says nothing about what it secures', async () => {
    const [m, data] = withData([{ data: 'd_order', access: 'write' }]);
    m.nodes.push({ id: 'late', type: 'userTask', name: 'Correct order', assignments: [{ type: 'D', actor: 'teamlead' }], dataAccess: [{ data: 'd_order', access: 'write' }] });
    m.edges = m.edges.map((e) => (e.source === 'send' ? { source: 'send', target: 'late' } : e)).concat({ source: 'late', target: 'end' });
    expect(await generated(m, data)).toEqual({ k01: [], hints: [] });
  });

  test('nobody else writes what it reads: the paths count', async () => {
    const [m, data] = withData([{ data: 'd_free', access: 'read' }]);
    expect(texts((await generated(mark(m, null, 'clerk'), data)).k01)).toEqual([infers('approve', 'Case worker', 'check')]);
  });

  test('validateModel judges it as generate does', () => {
    const { findings } = validateModel(mark(model(), ['check'], 'clerk'), null, { catalog });
    expect(texts(findings.filter((f) => f.code === 'K01'))).toEqual([performs('approve', 'Case worker', 'check')]);
  });
});

describe('what it leaves alone', () => {
  test('a model without control, and control on a step that is no activity', () => {
    const lc = base(); delete at(lc, 'freigeben').control;
    expect(run(lc)).toEqual({ k01: [], hints: [] });
    at(lc, 'e').control = { type: 'approval', secures: ['erfassen'] };
    expect(run(lc)).toEqual({ k01: [], hints: [] });
  });

  test('switched off in a profile: neither finding nor hint', () => {
    const lc = base(); delete at(lc, 'erfassen').lane;
    const hints = [];
    runRules(lc, { layers: { controls: { enabled: false } } }, undefined, { hints });
    expect(hints).toEqual([]);
  });

  test('a malformed control in an unchecked model does not stop the rules', () => {
    for (const control of [null, 'approval', 7, [], {}, { type: 'approval', secures: [null, 3, {}] }, { type: 'approval', secures: 9 }, { type: 'approval', secures: 'x', compensatingControl: 4, sameRoleAllowed: 'ja' }]) {
      const lc = base(); at(lc, 'freigeben').control = control;
      expect(() => run(lc)).not.toThrow();
    }
  });
});

describe('text and amounts from outside are bounded', () => {
  test('control characters are masked, lengths cut', () => {
    const lc = base();
    lc.lanes[0].name = `Einkauf\n[S01]\u001b[31m${'x'.repeat(500)}`;
    Object.assign(at(lc, 'freigeben').control, { sameRoleAllowed: true, compensatingControl: `a\nb\u202e${'y'.repeat(5000)}` });
    const [{ message }] = run(lc).hints;
    expect(message).not.toMatch(/[\n\u001b\u202e]/);
    expect(message.length).toBeLessThan(900);
  });

  test('at most ten steps are named, the rest counted', () => {
    const many = Array.from({ length: 13 }, (_, i) => user(`t${i}`, 'L1'));
    const [message] = texts(run(chain([...many, user('f', 'L1', approval())])).k01);
    expect(message).toContain('"t9" and 3 more.');
    expect(message).not.toContain('"t10"');
  });

  test('H33 names at most 200 steps in its elements', () => {
    const many = Array.from({ length: 230 }, (_, i) => user(`t${i}`, 'L1'));
    expect(run(chain([...many, user('f', 'L1', approval({ sameRoleAllowed: true }))])).hints[0].elements).toHaveLength(201);
  });

  test('at most 20 hints of a code and 200 findings, then one line that counts the rest', () => {
    const lanes = (lane, control) => chain(Array.from({ length: 250 }, (_, i) => [user(`a${i}`, lane), user(`f${i}`, 'L1', approval({ secures: [`a${i}`], ...control }))]).flat());
    const found = texts(run(lanes('L1')).k01);
    expect(found).toHaveLength(201);
    expect(found.at(-1)).toBe('50 more approval steps are performed by a role that also performs a step they secure.');
    for (const [code, lc] of [['H32', lanes(null)], ['H33', lanes('L1', { sameRoleAllowed: true })]]) {
      const { hints } = run(lc);
      expect(hints).toHaveLength(21);
      expect(hints.at(-1)).toEqual({ code, message: '… and 230 more', elements: [] });
    }
  });

  test('20 000 steps, half of them approvals without secures: the search stops with a count, never silently', () => {
    const lc = chain(Array.from({ length: 20000 }, (_, i) => user(`n${i}`, i % 2 ? 'L2' : 'L1', i % 2 ? approval({ sameRoleAllowed: true }) : {})));
    const start = performance.now();
    const hints = [];
    const { checkK01 } = controls;
    const result = checkK01(lc, { controls: undefined, hint: (h) => hints.push(h) });
    expect(performance.now() - start).toBeLessThan(5000);
    expect(result.pass).toBe(true);
    expect(hints.filter((h) => h.code === 'H32')[0].message).toMatch(/cannot decide — the model has too many paths to follow/);
    expect(hints.filter((h) => /^… and \d+ more$/.test(h.message)).map((h) => h.code).sort()).toEqual(['H32', 'H33']);
    // the search used up its share, an approval that names its steps is still decided
    lc.nodes.push(user('last', 'L1', approval({ secures: ['n0'] })));
    expect(controls.checkK01(lc, { hint: () => {} })).toEqual({ pass: false, messages: [performs('last', 'Einkauf', 'n0')] });
  });
});

describe('drill-down', () => {
  test('each diagram judges by the whole model, not by its cut-out', async () => {
    const lc = chain([
      { id: 'sub', type: 'subProcess', name: 'Erfassung', isExpanded: true, lane: 'L1', nodes: [
        { id: 'si', type: 'startEvent', name: 'Start' }, user('a'), user('fi', null, approval({ secures: ['before'] })), { id: 'ei', type: 'endEvent', name: 'Ende' }], edges: flow('si', 'a', 'fi', 'ei') },
      { id: 's', type: 'startEvent', name: 'Start', lane: 'L1' }, user('before', 'L2'), user('f', 'L1', approval({ secures: ['a'] })), { id: 'e', type: 'endEvent', name: 'Ende', lane: 'L1' },
    ], flow('s', 'before', 'sub', 'f', 'e'));
    const { parent, subProcesses } = await generateDiagramSet(lc);
    const of = ({ validation }) => [...validation.warnings.filter((w) => w.startsWith('Approval step')), ...validation.hints.filter((h) => h.code === 'H32').map((h) => h.message)];
    expect(of(parent)).toEqual([performs('f', 'Einkauf', 'a')]);
    expect(of(subProcesses.sub)).toEqual([]);
  });
});

test('20 000 approvals of one large subprocess stop with a count too', () => {
  const sub = { id: 'sub', type: 'subProcess', name: 'Sub', isExpanded: true, lane: 'L1', nodes: Array.from({ length: 10000 }, (_, i) => user(`i${i}`)), edges: [] };
  const lc = chain([sub, ...Array.from({ length: 10000 }, (_, i) => user(`f${i}`, 'L2', approval({ secures: ['sub'] })))], []);
  const hints = [];
  const start = performance.now();
  controls.checkK01(lc, { hint: (h) => hints.push(h) });
  expect(performance.now() - start).toBeLessThan(5000);
  expect(hints[0].message).toBe(undecided('f199', 'the approvals of the model secure too many steps to compare'));
});

describe('a secured subprocess is read once', () => {
  /** How often K01 reads the type of the 500 nodes in a subprocess that `approvals` steps secure. */
  const readsOf = (type, approvals) => {
    let reads = 0;
    const inner = Array.from({ length: 500 }, (_, i) => ({ id: `i${i}`, name: 'x', get type() { reads += 1; return type; } }));
    const sub = { id: 'sub', type: 'subProcess', name: 'Sub', isExpanded: true, lane: 'L1', nodes: [...inner, user('m')], edges: [] };
    const lc = chain([sub, ...Array.from({ length: approvals }, (_, i) => user(`f${i}`, 'L1', approval({ secures: ['sub'] })))], []);
    expect(controls.checkK01(lc, { hint: () => {} }).messages).toHaveLength(approvals);
    return reads;
  };

  test.each(['intermediateThrowEvent', 'serviceTask'])('more approvals do not read its nodes again (%s)', (type) => {
    expect(readsOf(type, 40)).toBe(readsOf(type, 1));
  });

  test('the work for a step does not grow with its depth', () => {
    /** How often K01 reads a field of any step for the second of two approvals that secure `depth` nested subprocesses. */
    const readsAt = (depth) => {
      let nodes = [];
      for (let i = 0; i < depth; i++) nodes = [{ id: `s${i}`, type: 'subProcess', name: 'x', lane: 'L1', nodes: [...nodes, user(`m${i}`)], edges: [] }];
      const secures = approval({ secures: [`s${depth - 1}`] });
      const { approvals } = controls.controlledApprovals(chain([...nodes, user('f', 'L2', secures), user('g', 'L2', secures)], []), null, () => true);
      let reads = 0;
      const watch = (container) => {
        for (const step of container.steps.values()) {
          if (step.inner) watch(step.inner);
          for (const [key, value] of Object.entries(step)) Object.defineProperty(step, key, { get: () => { reads += 1; return value; } });
        }
      };
      watch(approvals.next().value.approval.container);
      expect(approvals.next().value.steps).toHaveLength(depth);
      return reads;
    };
    expect(readsAt(400)).toBeLessThan(5 * readsAt(100));
  });

  test('a step named 5000 times counts once', () => {
    const sub = { id: 'sub', type: 'subProcess', name: 'Sub', isExpanded: true, lane: 'L1', nodes: Array.from({ length: 1000 }, (_, i) => user(`i${i}`)), edges: [] };
    const { k01, hints } = run(chain([sub, user('f', 'L1', approval({ secures: Array(5000).fill('sub') }))]));
    expect([k01.length, hints]).toEqual([1, []]);
    expect(texts(run(chain([user('f', 'L1', approval({ secures: ['x', 'x'] }))])).hints)).toEqual([undecided('f', 'secures names "x", which is no step or data object of this model')]);
  });
});

test('a blocked result without a rule set has no hints', async () => {
  const lc = base(); delete at(lc, 'erfassen').lane; lc.nodes = lc.nodes.filter((n) => n.id !== 's'); lc.edges.shift();
  const { validation } = await runPipeline(lc);
  expect(validation.errors.length).toBeGreaterThan(0);
  expect(validation.hints).toEqual([]);
});

test('validateModel names H32 on stderr only with a rule set', () => {
  const lc = base(); delete at(lc, 'erfassen').lane;
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    validateModel(lc, null);
    expect(warn).not.toHaveBeenCalled();
    validateModel(lc, null, { rules: { set: 'kunde-x', title: { de: 'x' }, version: '1.0', languages: ['de'] } });
    expect(warn.mock.calls.flat().join('\n')).toContain('[H32] Approval step "freigeben"');
  } finally { warn.mockRestore(); }
});
