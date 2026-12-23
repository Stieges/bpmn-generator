/**
 * The view option `lanes: { by: 'system', mergeLane: 'predecessors' }`: a merge gateway goes into the
 * system lane its predecessors agree on. Agreement is read from the recorded systems only (a boundary
 * event counts as its host); without agreement, and for every other node, the inheritance rule decides
 * as without the option.
 */
import { describe, test, expect, beforeAll } from '@jest/globals';
import { runPipeline } from './pipeline.js';
import { resolveFields, formLanes, normalizeLanesOption, SYSTEM_UNKNOWN } from './model-v2.js';
import { buildTables } from './tables.js';
import { assertView, ViewRejectedError } from '../shared/view.js';
import { buildStage } from '../../tests/support/stage-builder.mjs';
import { shapeOf } from '../bench/stage-matrix.mjs';

const PRED = { by: 'system', mergeLane: 'predecessors' };
const SUCC = { by: 'system', mergeLane: 'successor' };
const CATALOG = { actors: [], systems: [{ id: 'A', name: 'System A' }, { id: 'B', name: 'System B' }, { id: 'C', name: 'System C' }] };

const task = (id, system) => ({ id, type: 'serviceTask', name: id, ...(system ? { system } : {}) });
const gw = (id) => ({ id, type: 'exclusiveGateway' });
const boundary = (id, attachedTo) => ({ id, type: 'boundaryEvent', marker: 'error', name: id, attachedTo });
const model = (nodes, pairs) => ({
  $schemaVersion: '2.1', id: 'P', name: 'P', nodes,
  edges: pairs.map(([source, target], i) => ({ id: `f${i}`, source, target })),
});

/** node id -> lane key (the id behind `L.P.`), and the hints of formLanes. */
function form(m, lanes) {
  const { lc, resolved } = resolveFields(m, { catalog: CATALOG });
  const out = formLanes(lc, resolved, { lanes });
  expect(out.errors).toEqual([]);
  return { of: Object.fromEntries(out.lc.nodes.map((n) => [n.id, n.lane?.replace('L.P.', '')])), hints: out.hints };
}

/** `nodeId -> lane name` of a generated diagram. */
function laneNames(xml) {
  const out = {};
  for (const [, name, body] of xml.matchAll(/<bpmn:lane id="[^"]+" name="([^"]*)"[^>]*>([\s\S]*?)<\/bpmn:lane>/g)) {
    for (const [, id] of body.matchAll(/<bpmn:flowNodeRef>([^<]+)<\/bpmn:flowNodeRef>/g)) out[id] = name;
  }
  return out;
}

describe('the acceptance stage (two routes, seven automatic steps, one fallback pair)', () => {
  const stage = () => buildStage({ ...shapeOf('Z'), variant: 'S' });
  const run = async (lanes) => {
    const { model: m, catalog } = stage();
    return runPipeline(m, { catalog, view: { view: 'systems', version: '1.0', lanes } });
  };
  let plain, successor, predecessors;
  beforeAll(async () => {
    [plain, successor, predecessors] = [await run('system'), await run(SUCC), await run(PRED)];
  }, 120000);

  test('the route merges move to the automation lane; every other node keeps its lane', () => {
    const before = laneNames(plain.bpmnXml), after = laneNames(predecessors.bpmnXml);
    const moved = Object.keys(before).filter((id) => before[id] !== after[id]).sort();
    expect(moved).toEqual(['gw-route-r0-merge', 'gw-route-r1-merge']);
    for (const id of moved) expect([before[id], after[id]]).toEqual(['Vorgangsbearbeitung', 'Automatisierung']);
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
  });

  test('"successor" is the default: XML, SVG and hints equal the string form', () => {
    expect(successor.bpmnXml).toBe(plain.bpmnXml);
    expect(successor.svg).toBe(plain.svg);
    expect(successor.validation.hints).toEqual(plain.validation.hints);
  });

  test('no hint but H18 changes, and the tables take no view', () => {
    const hints = (r) => r.validation.hints.filter((h) => h.code !== 'H18');
    expect(hints(predecessors)).toEqual(hints(plain));
    expect(hints(plain).filter((h) => h.code === 'H03')).toEqual([]);
    const { model: m, catalog } = stage();
    const before = buildTables(m, { catalog });
    const { lc, resolved } = resolveFields(m, { catalog });
    formLanes(lc, resolved, { lanes: PRED });
    expect(buildTables(m, { catalog })).toEqual(before);
  });

  test('no diagram finding, as with the string form', () => {
    expect(plain.diagnostics.issues).toEqual([]);
    expect(predecessors.diagnostics.issues).toEqual([]);
  });
});

describe('the rule on small models', () => {
  test('agreeing predecessors decide; disagreeing ones leave the merge with its successor', () => {
    const m = (x, y) => model([task('x', x), task('y', y), gw('m'), task('z', 'C')], [['x', 'm'], ['y', 'm'], ['m', 'z']]);
    expect(form(m('A', 'A'), 'system').of.m).toBe('C');
    expect(form(m('A', 'A'), PRED).of.m).toBe('A');
    expect(form(m('A', 'B'), 'system').of.m).toBe('C');
    expect(form(m('A', 'B'), PRED).of.m).toBe('C');
  });

  test('a boundary event counts with the system of its host', () => {
    const m = (host) => model([task('x', 'A'), task('h', host), boundary('b', 'h'), gw('m'), task('z', 'C')], [['x', 'm'], ['b', 'm'], ['m', 'z']]);
    expect(form(m('A'), PRED).of.m).toBe('A');
    expect(form(m('B'), PRED).of.m).toBe('C');
  });

  test('in the rounds too: a gateway behind a boundary event alone follows the host', () => {
    // g has one predecessor (the event), so it is no merge and looks to its predecessors first
    const m = model([task('h', 'A'), boundary('b', 'h'), gw('g'), task('y', 'B'), task('z', 'C')], [['b', 'g'], ['g', 'y'], ['g', 'z']]);
    expect(form(m, 'system').of.g).toBe('B');
    expect(form(m, PRED).of.g).toBe('A');
  });

  test('a gateway among the predecessors does not count, whatever lane it ends in', () => {
    const m = model(
      [task('s', 'B'), gw('g'), task('x', 'A'), boundary('b', 'x'), gw('m'), task('z', 'C')],
      [['s', 'g'], ['g', 'x'], ['g', 'm'], ['b', 'm'], ['m', 'z']],
    );
    const { of } = form(m, PRED);
    expect([of.g, of.m]).toEqual(['B', 'A']);
  });

  test('without a predecessor that has a recorded key the successor decides', () => {
    const m = model([task('s', 'A'), gw('g'), gw('g1'), gw('g2'), gw('m'), task('z', 'C')], [['s', 'g'], ['g', 'g1'], ['g', 'g2'], ['g1', 'm'], ['g2', 'm'], ['m', 'z']]);
    expect(form(m, PRED).of.m).toBe('C');
  });

  test('the answer does not depend on the order of the nodes (two merges in a row)', () => {
    const nodes = [task('x', 'A'), task('y', 'A'), gw('m1'), task('v', 'B'), gw('m2'), task('z', 'C')];
    const pairs = [['x', 'm1'], ['y', 'm1'], ['m1', 'm2'], ['v', 'm2'], ['m2', 'z']];
    const a = form(model(nodes, pairs), PRED).of, b = form(model([...nodes].reverse(), pairs), PRED).of;
    expect([a.m1, a.m2]).toEqual(['A', 'B']);
    expect(b).toEqual(a);
  });

  test('a back edge is no predecessor', () => {
    const m = model(
      [task('x', 'A'), task('y', 'A'), gw('m'), task('z', 'B'), gw('d'), task('e', 'B')],
      [['x', 'm'], ['y', 'm'], ['m', 'z'], ['z', 'd'], ['d', 'e'], ['z', 'm']],
    );
    expect(form(m, PRED).of.m).toBe('A');
  });

  test('two flows from the same step agree with each other', () => {
    const m = model([task('x', 'A'), gw('m'), task('z', 'C')], [['x', 'm'], ['x', 'm'], ['m', 'z']]);
    expect(form(m, 'system').of.m).toBe('C');
    expect(form(m, PRED).of.m).toBe('A');
  });

  test('steps without a recorded system agree on the placeholder; one of them beside a recorded one does not', () => {
    const m = (x) => model([task('x', x), task('y'), gw('m'), task('z', 'C')], [['x', 'm'], ['y', 'm'], ['m', 'z']]);
    expect(form(m(), PRED).of.m).toBe(SYSTEM_UNKNOWN);
    expect(form(m('A'), PRED).of.m).toBe('C');
    expect(form(m(), PRED).hints).toEqual(form(m(), 'system').hints);
  });

  test('a boundary event whose host is missing does not count (formLanes runs without validation)', () => {
    const m = model([task('x', 'A'), task('h', 'B'), boundary('b', 'h'), gw('m'), task('z', 'C')], [['x', 'm'], ['b', 'm'], ['m', 'z']]);
    const { lc, resolved } = resolveFields(m, { catalog: CATALOG });
    lc.nodes.find((n) => n.id === 'b').attachedTo = 'nowhere';
    const out = formLanes(lc, resolved, { lanes: PRED });
    expect(out.lc.nodes.find((n) => n.id === 'm').lane).toBe('L.P.A');
    expect(out.hints.map((h) => h.code)).toEqual(['H08']);
  });

  test('a split keeps its lane', () => {
    const m = model([task('s', 'A'), gw('g'), task('x', 'B'), task('y', 'B')], [['s', 'g'], ['g', 'x'], ['g', 'y']]);
    expect(form(m, PRED).of).toEqual(form(m, 'system').of);
  });

  test('a split takes its lane in the rounds, not before them, so its neighbours are not changed', () => {
    // k reads its predecessors in the first round: y (B) and w (C), not yet the split n (A)
    const m = model(
      [task('x', 'A'), gw('n'), task('o', 'A'), task('y', 'B'), task('w', 'C'), gw('k'), task('p', 'C'), task('q', 'C')],
      [['x', 'n'], ['n', 'o'], ['n', 'k'], ['y', 'k'], ['w', 'k'], ['k', 'p'], ['k', 'q']],
    );
    expect(form(m, 'system').of.k).toBe('B');
    expect(form(m, PRED).of.k).toBe('B');
  });
});

describe('the option', () => {
  const refusal = (lanes) => {
    try { assertView({ view: 'x', version: '1.0', lanes }); } catch (e) { return e; }
    return null;
  };

  test('both values pass the gate and the normaliser', () => {
    for (const lanes of [PRED, SUCC]) {
      expect(refusal(lanes)).toBeNull();
      expect(normalizeLanesOption(lanes)).toMatchObject(lanes);
    }
  });

  test.each([
    [{ by: 'system', mergeLane: 'x' }, '"/lanes/mergeLane" must be one of successor, predecessors'],
    [{ by: 'system', mergeLane: true }, '"/lanes/mergeLane" must be one of successor, predecessors'],
    [{ by: 'role', mergeLane: 'predecessors' }, '"/lanes" has an unknown key "mergeLane"'],
    [{ by: 'unit', mergeLane: 'predecessors' }, '"/lanes" has an unknown key "mergeLane"'],
    [{ by: 'system' }, '"/lanes" must have required property \'mergeLane\''],
    [{ by: 'system', mergeLane: 'successor', automatic: 'lane' }, '"/lanes" has an unknown key "automatic"'],
    [{ mergeLane: 'predecessors' }, '"/lanes" must have required property \'by\''],
    [{}, '"/lanes" must have required property \'by\''],
    [{ by: 'System', mergeLane: 'predecessors' }, '"/lanes/by" must be one of role, unit, system'],
    [{ by: null }, '"/lanes/by" must be one of role, unit, system'],
  ])('%j is refused with the one reason that applies', (lanes, reason) => {
    const err = refusal(lanes);
    expect(err).toBeInstanceOf(ViewRejectedError);
    expect(err.message).toBe(`view "x" does not match the view schema: ${reason}`);
    expect(() => normalizeLanesOption(lanes)).toThrow(TypeError);
  });
});
