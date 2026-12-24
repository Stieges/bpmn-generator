/**
 * Ids that are also names of Object.prototype ("constructor", `__proto__`) are ids like any other: on
 * every way in they give the output an ordinary id gives, and no object the process shares is written to.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import {
  buildTables, dotToLogicCore, generateDiagramSet, generateProcessDoc, logicCoreToDot, runPipeline, validateLogicCore,
} from './bpmn/pipeline.js';
import { bpmnToLogicCore, bpmnToLogicCoreLegacy } from './bpmn/import.js';
import { migrateModel } from './bpmn/migrate.js';
import * as redesign from './bpmn/redesign.js';
import { tablesLabels } from './bpmn/tables.js';
import { dmnLabels } from './dmn/constants.js';
import { dmnToDecisionCore } from './dmn/import.js';
import { runDmnPipeline } from './dmn/pipeline.js';
import { dmnProfileForMode } from './dmn/rules.js';
import { runScenarioPipeline } from './scenarios/pipeline.js';
import { idMap } from './shared/id-map.js';
import { server, _resetRateLimit } from './http-server.js';
import { handleToolCall } from './mcp-bpmn-server.js';
import {
  COLLABORATION, DECISION, MODEL_V2, PROCESS, PROTOTYPE_NAMES, fill, slotsOf, twinOf,
} from '../tests/support/prototype-ids.mjs';

const SHARED = { 'Object.prototype': Object.prototype, Object, 'Function.prototype': Function.prototype, 'Array.prototype': Array.prototype };
const keysOf = (o) => Reflect.ownKeys(o).map(String);
const before = Object.fromEntries(Object.entries(SHARED).map(([name, o]) => [name, keysOf(o)]));

beforeAll(() => { for (const level of ['warn', 'error', 'log']) jest.spyOn(console, level).mockImplementation(() => {}); });
afterEach(() => {
  // Named and undone, so that one write does not fail every test after it.
  const added = Object.entries(SHARED).flatMap(([name, o]) => keysOf(o).filter((k) => !before[name].includes(k)).map((k) => {
    delete o[k];
    return `${name}.${k}`;
  }));
  expect(added).toEqual([]);
});

/** Catalogue ids start with a letter, so `__proto__` is no legal one there. */
const CATALOGUE_SLOTS = ['unit', 'role', 'system', 'item'];
const legal = (slot, name) => name !== '__proto__' || !CATALOGUE_SLOTS.includes(slot);

/**
 * Every name in every slot of the model: the slots in groups of as many as there are names, each group
 * once per name, moved on by one. `[what, ids]` for test.each.
 */
function cases(model) {
  const slots = slotsOf(model);
  const n = PROTOTYPE_NAMES.length;
  const out = [];
  for (let at = 0; at < slots.length; at += n) {
    for (let turn = 0; turn < n; turn++) {
      const ids = Object.fromEntries(slots.slice(at, at + n).map((slot, i) => [slot, PROTOTYPE_NAMES[(i + turn) % n]])
        .filter(([slot, name]) => legal(slot, name)));
      out.push([Object.entries(ids).map(([slot, name]) => `${slot} ${name}`).join(', '), ids]);
    }
  }
  return out;
}

/** What `run` gives for the model with these ids is what it gives with ordinary ids there. */
async function sameAsOrdinary(model, ids, run) {
  const used = Object.values(ids);
  const text = async (given) => {
    const out = JSON.stringify(await run(fill(model, given)));
    // The XML of a 2.x model carries a hash over its catalogue, ids included.
    return used.reduce((t, name) => t.replaceAll(name, twinOf(name)), out).replace(/sha256:[0-9a-f]{64}/g, 'sha256');
  };
  const ordinary = Object.fromEntries(Object.entries(ids).map(([slot, name]) => [slot, twinOf(name)]));
  expect(await text(ids)).toBe(await text(ordinary));
}

/** All of an ordinary pipeline result; a blocked run is an error of the test, not a comparison of two refusals. */
const drawn = async (lc, options) => {
  const { bpmnXml, svg, validation, coordMap, diagnostics } = await runPipeline(lc, options);
  if (!bpmnXml) throw new Error(`blocked: ${validation.errors.join('; ')}`);
  return { bpmnXml, svg, validation, coordMap, diagnostics };
};

describe('library, format 1.x', () => {
  test.each(cases(PROCESS))('process: %s', (_, ids) => sameAsOrdinary(PROCESS, ids, drawn));
  test.each(cases(COLLABORATION))('collaboration, its import, drill-down and the other readers: %s', (_, ids) =>
    sameAsOrdinary(COLLABORATION, ids, async (lc) => {
      const result = await drawn(lc, { visualRefinement: true, poolOrder: 'auto' });
      const { bpmnXml } = result;
      const set = await generateDiagramSet(lc);
      return {
        ...result, imported: await bpmnToLogicCore(bpmnXml), legacy: bpmnToLogicCoreLegacy(bpmnXml),
        parts: Object.entries(set.subProcesses).map(([id, r]) => [id, r.bpmnXml]), navigation: set.navigation,
        doc: generateProcessDoc(lc), migrated: migrateModel(lc), optimised: validateLogicCore(lc, null, { mode: 'optimize' }),
      };
    }));

  test('the import keeps the element with such an id', async () => {
    const lc = fill(COLLABORATION, { rule: 'constructor', send: '__proto__' });
    const { bpmnXml } = await drawn(lc);
    for (const model of [await bpmnToLogicCore(bpmnXml), bpmnToLogicCoreLegacy(bpmnXml)]) {
      expect(model.pools[0].nodes.map((n) => n.id)).toEqual(expect.arrayContaining(['constructor', '__proto__']));
      expect(model.pools[0].edges).toHaveLength(COLLABORATION.pools[0].edges.length);
    }
  });

  test('DOT and back', () => sameAsOrdinary(PROCESS, { task: '__proto__' }, (lc) => dotToLogicCore(logicCoreToDot(lc))));
});

describe('library, format 2.x', () => {
  // The views that form lanes in different ways; the others differ in drawing only.
  const views = ['rollen', 'einheiten', 'systeme', 'organigramm']
    .map((name) => JSON.parse(readFileSync(new URL(`../views/${name}-view.json`, import.meta.url), 'utf8')));
  test.each(cases(MODEL_V2))('every kind of lanes and the tables: %s', (_, ids) =>
    sameAsOrdinary(MODEL_V2, ids, async (lc) => {
      const out = [buildTables(lc)];
      for (const view of views) out.push(await drawn(lc, { view }));
      return out;
    }));
});

describe('library, redesign', () => {
  const run = (transform, params) => async (lc) => {
    const result = redesign[transform](lc, params(lc));
    if (!result.lc && !result.logicCore) throw new Error(JSON.stringify(result));
    return result;
  };
  test.each(PROTOTYPE_NAMES)('parallelize and relane a step with the id %s', async (id) => {
    const chain = (step) => ({
      id: 'p', name: 'Room booking', lanes: [{ id: 'a', name: 'Desk' }, { id: 'b', name: 'Planning' }],
      nodes: [['s', 'startEvent', 'Room needed'], [step, 'userTask', 'Clean room'], ['t', 'userTask', 'Print sign'], ['e', 'endEvent', 'Room ready']]
        .map(([nodeId, type, name]) => ({ id: nodeId, type, name, lane: 'a' })),
      edges: [{ id: 'f1', source: 's', target: step }, { id: 'f2', source: step, target: 't' }, { id: 'f3', source: 't', target: 'e' }],
    });
    for (const [transform, params] of [
      ['applyParallelize', (step) => ({ nodeIds: [step, 't'] })], ['applyMergeTasks', (step) => ({ nodeIds: [step, 't'], name: 'Clean and sign' })],
      ['applyRelane', (step) => ({ nodeId: step, lane: 'b' })],
    ]) {
      const text = async (step) => JSON.stringify(await run(transform, () => params(step))(chain(step))).replaceAll(id, twinOf(id));
      expect(await text(id)).toBe(await text(twinOf(id)));
    }
  });
});

describe('library, DMN and scenarios', () => {
  test.each(cases(DECISION))('decision model, out and in again: %s', (_, ids) =>
    sameAsOrdinary(DECISION, ids, async (dc) => {
      const { xml, svg, markdown, tablesSvg, tablesHtml, diagrams, diagnostics, validation } = await runDmnPipeline(dc, { doc: true });
      if (!xml) throw new Error(`blocked: ${validation.errors.join('; ')}`);
      expect(validation.xmlWarnings).toEqual([]);
      const { dc: back } = await dmnToDecisionCore(xml);
      expect(back.nodes).toHaveLength(DECISION.nodes.length);
      return { xml, svg, markdown, tablesSvg, tablesHtml, diagrams, diagnostics, validation, back };
    }));

  test.each(cases(COLLABORATION))('scenarios with their decision: %s', (_, ids) =>
    sameAsOrdinary(COLLABORATION, ids, (lc) => {
      const decision = fill(DECISION, { decision: lc.pools[0].nodes[1].decisionRef });
      const { formatted, issues, bridgeResult, enumerationResult } = runScenarioPipeline(lc, [decision]);
      expect(bridgeResult.resolved).toHaveLength(1);
      return { formatted, issues, bridgeResult, scenarios: enumerationResult.scenarios };
    }));
});

describe('names of modes and languages', () => {
  test.each(PROTOTYPE_NAMES)('%s is no mode and no locale', (name) => {
    expect(() => dmnProfileForMode(null, name)).toThrow(/Unknown DMN mode/);
    expect(() => dmnLabels(name)).toThrow(/has no locale/);
    expect(() => tablesLabels(name)).toThrow(/has no locale/);
  });
});

describe('command lines', () => {
  const cli = (script, args, cwd) => spawnSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], { cwd, encoding: 'utf8' });

  test('generate, DMN and scenarios read such ids', () => {
    const dir = mkdtempSync(join(tmpdir(), 'prototype-ids-'));
    const at = (name, content) => { const path = join(dir, name); writeFileSync(path, JSON.stringify(content)); return path; };
    const model = at('model.json', fill(PROCESS, { process: '__proto__', task: 'constructor' }));
    const decision = at('decision.json', fill(DECISION, { decision: '__proto__', input: 'constructor' }));
    for (const [script, args] of [['bpmn/pipeline.js', [model, join(dir, 'out')]], ['dmn/pipeline.js', [decision, join(dir, 'dmn')]], ['scenarios/pipeline.js', [model]]]) {
      const { status, stderr } = cli(script, args, dir);
      expect([script, status, status === 0 ? '' : stderr]).toEqual([script, 0, '']);
    }
  });

  test('redesign: "constructor" is no transform', () => {
    const { status, stderr } = cli('bpmn/redesign-cli.js', ['model.json', 'constructor']);
    expect([status, stderr]).toEqual([1, expect.not.stringContaining('TypeError')]);
  });
});

describe('servers', () => {
  let baseUrl;
  const saved = process.env.BPMN_API_KEY;
  beforeAll(async () => {
    delete process.env.BPMN_API_KEY;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}/api/v1/`;
  });
  afterAll(async () => {
    if (saved !== undefined) process.env.BPMN_API_KEY = saved;
    await new Promise((resolve) => server.close(resolve));
  });
  beforeEach(() => _resetRateLimit());

  const http = async (path, body) => {
    const res = await fetch(baseUrl + path, { method: 'POST', body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  const mcp = async (name, args) => {
    const result = await handleToolCall({ params: { name, arguments: args } });
    expect(result.isError ?? false).toBe(false);
    return JSON.parse(result.content[0].text);
  };

  // Several slots at once, each with another of the names.
  const crowd = (model, group) => fill(model, cases(model).at(group)[1]);
  const requests = [
    ...['process', 'lane', 'task', 'edge'].map((slot) => [`process, ${slot} = __proto__`, fill(PROCESS, { [slot]: '__proto__' })]),
    ...['pool', 'childLane', 'sub', 'messageFlow'].map((slot) => [`collaboration, ${slot} = __proto__`, fill(COLLABORATION, { [slot]: '__proto__' })]),
    ['process, all names', crowd(PROCESS, 0)], ['collaboration, all names', crowd(COLLABORATION, 0)], ['2.x, all names', crowd(MODEL_V2, -1)],
  ];

  test.each(requests)('HTTP: %s', async (_, logicCore) => {
    const generated = await http('generate', { logicCore });
    expect([generated.status, generated.data.status]).toEqual([200, 'success']);
    const imported = await http('import', { bpmnXml: generated.data.bpmnXml });
    expect(imported.status).toBe(200);
    for (const path of ['validate', 'orchestrate']) expect((await http(path, { logicCore })).status).toBe(200);
    expect((await http('generate', { logicCore: fill(PROCESS) })).status).toBe(200); // the next request, an ordinary one
  });

  test.each(requests)('MCP: %s', async (_, logicCore) => {
    const generated = await mcp('generate_bpmn', { logicCore });
    expect(generated.validation.errors).toEqual([]);
    expect(generated.bpmnXml).toContain('__proto__');
    const imported = await mcp('import_bpmn', { bpmnXml: generated.bpmnXml });
    expect(JSON.stringify(imported)).toContain('__proto__');
    for (const tool of ['validate_bpmn', 'orchestrate_bpmn']) await mcp(tool, { logicCore });
    if (!logicCore.$schemaVersion) await mcp('generate_bpmn', { logicCore, drillDown: true });
  });

  test('a catalogue id __proto__ is refused by the schema', async () => {
    for (const slot of CATALOGUE_SLOTS) {
      const { status, data } = await http('generate', { logicCore: fill(MODEL_V2, { [slot]: '__proto__' }) });
      expect([status, data.status]).toEqual([400, 'schema_error']);
      expect((await mcp('generate_bpmn', { logicCore: fill(MODEL_V2, { [slot]: '__proto__' }) })).status).toBe('schema_error');
    }
  });
});

describe('idMap', () => {
  test('has no inherited keys, takes __proto__ as a key and is a plain object in JSON', () => {
    const map = idMap({ b: 1, a: 2 });
    expect(map.constructor).toBeUndefined();
    map.__proto__ = 3;
    expect(Object.keys(map)).toEqual(['b', 'a', '__proto__']);
    expect(Object.getPrototypeOf(map)).toBeNull();
    expect(JSON.stringify(map)).toBe('{"b":1,"a":2,"__proto__":3}');
    expect(idMap({ b: 1 })).toEqual({ b: 1 });
  });
});
