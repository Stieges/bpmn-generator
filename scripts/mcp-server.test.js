/**
 * MCP surface — tests for the tool contract.
 *
 * These cover the gaps found when the server was driven from a real client:
 * dropped result fields, missing schema gate, no rule profile, an SVG that
 * could not be switched off, and drill-down ignoring the mode.
 */

import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

import { TOOLS, handleToolCall } from './mcp-bpmn-server.js';
import { MODEL_V2_IMPORT_NOTICE } from './bpmn/import.js';
import { APPROVAL_BY_NAME, approvalByName } from '../tests/support/approval-hint.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixture = (name) =>
  JSON.parse(readFileSync(resolve(__dirname, '../tests/fixtures', name), 'utf8'));

const call = (name, args) => handleToolCall({ params: { name, arguments: args } });
const parse = (r) => JSON.parse(r.content[0].text);
const tool = (name) => TOOLS.find((t) => t.name === name);
const BOOKING = fixture('overlap/branches-of-different-lengths.json');

describe('validate_bpmn passes the full validation result through', () => {
  test('infos and metrics are not dropped', async () => {
    const result = parse(await call('validate_bpmn', { logicCore: fixture('realistic-collaboration.json') }));
    expect(Object.keys(result)).toEqual(
      expect.arrayContaining(['errors', 'warnings', 'infos', 'advisories', 'metrics'])
    );
  });
});

describe('schema gate on every tool that takes a Logic-Core', () => {
  const malformed = { nodes: [{ id: 'x', type: 'notARealType' }], edges: [] };

  for (const name of ['generate_bpmn', 'validate_bpmn', 'orchestrate_bpmn']) {
    test(`${name} rejects structurally invalid input before the pipeline`, async () => {
      const result = parse(await call(name, { logicCore: malformed }));
      expect(result.status).toBe('schema_error');
      expect(result.errors.length).toBeGreaterThan(0);
    });

    test(`${name} rejects a logicCore that is not an object`, async () => {
      for (const logicCore of ['a process description', null, [], 7]) {
        const result = parse(await call(name, { logicCore }));
        expect(result.status).toBe('schema_error');
      }
    });
  }

  test.each([['2.7', 'F02']])('generate_bpmn with a %s model: the schema_error entry carries %s', async (version, code) => {
    const model = JSON.parse(readFileSync(new URL('../tests/fixtures-v2/bestellung.json', import.meta.url), 'utf8'));
    const result = parse(await call('generate_bpmn', { logicCore: { ...model, $schemaVersion: version } }));
    expect(result.status).toBe('schema_error');
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].code).toBe(code);
  });

  test('valid input still passes', async () => {
    const result = parse(await call('validate_bpmn', { logicCore: fixture('simple-approval.json') }));
    expect(result.status).toBeUndefined();
    expect(result.errors).toEqual([]);
  });
});

describe('rule profile is reachable over MCP', () => {
  for (const name of ['generate_bpmn', 'validate_bpmn']) {
    test(`${name} declares a ruleProfile parameter`, () => {
      expect(tool(name).inputSchema.properties.ruleProfile).toBeDefined();
    });
  }
});

describe('include parameter keeps the SVG out of the result', () => {
  test('declared in the schema', () => {
    expect(tool('generate_bpmn').inputSchema.properties.include).toBeDefined();
  });

  test("include: ['xml'] returns the XML only", async () => {
    const result = parse(await call('generate_bpmn', {
      logicCore: fixture('simple-approval.json'),
      include: ['xml'],
    }));
    expect(Object.keys(result)).toEqual(['bpmnXml']);
  });

  test('default returns xml, svg, validation and diagnostics', async () => {
    const result = parse(await call('generate_bpmn', { logicCore: fixture('simple-approval.json') }));
    expect(Object.keys(result)).toEqual(['bpmnXml', 'svg', 'validation', 'diagnostics']);
    expect(result.diagnostics.ok).toBe(true);
  });
});

describe('drillDown honours mode', () => {
  const chain = {
    id: 'P',
    nodes: [
      { id: 's', type: 'startEvent' },
      { id: 'a', type: 'userTask', name: 'Check first' },
      { id: 'b', type: 'userTask', name: 'Check second' },
      { id: 'c', type: 'userTask', name: 'Check third' },
      { id: 'e', type: 'endEvent' },
    ],
    edges: [
      { id: 'f0', source: 's', target: 'a' },
      { id: 'f1', source: 'a', target: 'b' },
      { id: 'f2', source: 'b', target: 'c' },
      { id: 'f3', source: 'c', target: 'e' },
    ],
    lanes: [{ id: 'LA', name: 'One', nodeIds: ['s', 'a', 'b', 'c', 'e'] }],
  };

  test('optimize mode produces the same advisories with and without drillDown', async () => {
    const flat = parse(await call('generate_bpmn', { logicCore: chain, mode: 'optimize', include: ['validation'] }));
    const drill = parse(await call('generate_bpmn', { logicCore: chain, mode: 'optimize', drillDown: true }));
    const ids = (a) => (a || []).map((x) => x.id).sort();
    expect(ids(flat.validation.advisories)).toContain('O04');
    expect(ids(drill.parent.validation.advisories)).toEqual(ids(flat.validation.advisories));
  });

  test('document mode stays free of advisories on both paths', async () => {
    const flat = parse(await call('generate_bpmn', { logicCore: chain, include: ['validation'] }));
    const drill = parse(await call('generate_bpmn', { logicCore: chain, drillDown: true }));
    expect(flat.validation.advisories).toEqual([]);
    expect(drill.parent.validation.advisories).toEqual([]);
  });
});

describe('diagnostics reach the callers', () => {
  // The DI check existed but almost nothing consumed it: the CLI printed a green
  // checkmark and exited 0 on a broken diagram, the HTTP API never returned it,
  // and the drill-down branch dropped it although it is in the default include set.
  test('generate_bpmn returns diagnostics by default', async () => {
    const r = parse(await call('generate_bpmn', { logicCore: fixture('realistic-collaboration.json') }));
    expect(r.diagnostics).toBeDefined();
    expect(r.diagnostics.ok).toBe(true);
  });

  test('drillDown returns diagnostics for the parent and every subprocess', async () => {
    const r = parse(await call('generate_bpmn', {
      logicCore: fixture('expanded-subprocess.json'),
      drillDown: true,
    }));
    expect(r.parent.diagnostics).toBeDefined();
    for (const sub of Object.values(r.subProcesses)) {
      expect(sub.diagnostics).toBeDefined();
    }
  });

  test('a split whose branches have different lengths: generate_bpmn returns diagnostics without DI12', async () => {
    // The join used to be drawn under the task after it (coordinates.js §5.0d), reported as
    // { code: 'DI12', severity: 'WARNING', message: 'Flow nodes "join" and "confirm" overlap by 50 × 50 px; one hides the other.', elements: ['join', 'confirm'] }.
    const r = parse(await call('generate_bpmn', { logicCore: BOOKING, include: ['diagnostics'] }));
    expect(r.diagnostics).toEqual({ ok: true, issues: [] });
  });

  test("include without 'diagnostics' leaves them out", async () => {
    const r = parse(await call('generate_bpmn', {
      logicCore: fixture('simple-approval.json'),
      include: ['xml'],
    }));
    expect(r.diagnostics).toBeUndefined();
  });
});

describe('rule profiles over MCP are names inside rules/, never paths', () => {
  const styled = fixture('boundary-event-shapes.json');
  const PROFILE_TOOLS = ['generate_bpmn', 'validate_bpmn', 'orchestrate_bpmn'];

  test.each(['strict', 'rules/strict-profile.json'])('validate_bpmn applies %s', async (ruleProfile) => {
    const plain = parse(await call('validate_bpmn', { logicCore: styled }));
    const strict = parse(await call('validate_bpmn', { logicCore: styled, ruleProfile }));
    expect(plain.errors).toEqual([]);
    expect(strict.errors.join('\n')).toMatch(/Objekt\+Verb/);
  });

  test('generate_bpmn and orchestrate_bpmn apply a named profile too', async () => {
    const gen = parse(await call('generate_bpmn', { logicCore: styled, ruleProfile: 'strict', include: ['validation'] }));
    expect(gen.validation.errors.length).toBeGreaterThan(0);
    const orch = parse(await call('orchestrate_bpmn', { logicCore: styled, ruleProfile: 'strict' }));
    expect(orch.compliance.isCompliant).toBe(false);
    expect(orch.compliance.errors.join('\n')).not.toMatch(/Compliance check failed/);
  });

  for (const name of PROFILE_TOOLS) {
    test.each(['../../etc/passwd', '/etc/passwd', '../rules/strict-profile.json', 'custom/../../x'])(`${name} refuses %s, naming only the name`, async (ruleProfile) => {
      let err;
      try { await call(name, { logicCore: styled, ruleProfile }); } catch (e) { err = e; }
      expect(err?.name).toBe('ProfileRejectedError');
      expect(err.message).toContain(JSON.stringify(ruleProfile));
      expect(err.message).not.toMatch(/root:|nobody|Users|scripts/);
    });

    test(`${name} refuses an unknown name and a non-string`, async () => {
      await expect(call(name, { logicCore: styled, ruleProfile: 'no-such-profile' })).rejects.toThrow(/unknown rule profile "no-such-profile"/);
      await expect(call(name, { logicCore: styled, ruleProfile: { overrides: {} } })).rejects.toThrow(/profile name/);
    });

    test(`${name} describes ruleProfile as a BPMN profile name, including the rules/ form`, () => {
      const d = tool(name).inputSchema.properties.ruleProfile.description;
      expect(d).toMatch(/name/i);
      expect(d).not.toMatch(/path/i);
      expect(d).toContain('rules/strict-profile.json');
      expect(d).not.toMatch(/dmn/i);
      expect(d).toMatch(/repository checkout/);
    });
  }
});

describe('view over MCP is a name inside views/ or an inline object, never a path', () => {
  const lc = fixture('simple-approval.json');
  const styled = fixture('boundary-event-shapes.json');
  const VIEW_TOOLS = ['generate_bpmn', 'validate_bpmn', 'orchestrate_bpmn'];

  test('generate_bpmn with view explicit-joins returns the derived gateway and an H01 hint', async () => {
    const r = parse(await call('generate_bpmn', { logicCore: lc, view: 'explicit-joins' }));
    expect(r.bpmnXml).toContain('gw_join_task1');
    expect(r.validation.hints).toEqual([expect.objectContaining({ code: 'H01', elements: ['gw_join_task1', 'task1', 'flow_gw_join_task1_task1'] })]);
  });

  test('generate_bpmn with a lanes view on a 1.x model rejects with the view error', async () => {
    await expect(call('generate_bpmn', { logicCore: lc, view: 'rollen' }))
      .rejects.toThrow('view "rollen" forms lanes from assignments; this model (format 1.x) carries its own lanes — translate it with node bpmn/migrate.js');
  });

  // Review Focus 2: every tool that takes a view answers a lanes view on a 1.x model with the same
  // bare view error, never a 1.x verdict and never a wrapped orchestration failure.
  test.each([
    ['validate_bpmn', {}],
    ['orchestrate_bpmn', {}],
    ['generate_bpmn', { drillDown: true }],
  ])('%s with a lanes view on a 1.x model rejects with the bare view error', async (name, extra) => {
    let err;
    try { await call(name, { logicCore: fixture('expanded-subprocess.json'), view: 'einheiten', ...extra }); } catch (e) { err = e; }
    expect(err?.name).toBe('ViewRejectedError');
    expect(err.message).toBe('view "einheiten" forms lanes from assignments; this model (format 1.x) carries its own lanes — translate it with node bpmn/migrate.js');
  });

  test('generate_bpmn takes lanes.mergeLane in an inline view, and names the accepted values or the wrong key', async () => {
    const v2 = (f) => JSON.parse(readFileSync(new URL(`../tests/fixtures-v2/${f}`, import.meta.url), 'utf8'));
    const send = (lanes) => call('generate_bpmn', {
      logicCore: v2('bestellung-systeme.json'), catalog: v2('bestellung-systeme-catalog.json'), view: { view: 'mine', version: '1.0', lanes },
    });
    expect(parse(await send({ by: 'system', mergeLane: 'predecessors' })).bpmnXml).toContain('bg:view="mine"');
    await expect(send({ by: 'system', mergeLane: 'x' })).rejects.toThrow('view "mine" does not match the view schema: "/lanes/mergeLane" must be one of successor, predecessors');
    await expect(send({ by: 'role', mergeLane: 'predecessors' })).rejects.toThrow('view "mine" does not match the view schema: "/lanes" has an unknown key "mergeLane"');
  });

  test('orchestrate_bpmn forwards the view to the layout agent', async () => {
    const r = parse(await call('orchestrate_bpmn', { logicCore: lc, view: 'explicit-joins' }));
    expect(r.bpmnXml).toContain('gw_join_task1');
    expect(r.validation.hints).toHaveLength(1);
  });

  test.each(['generate_bpmn', 'orchestrate_bpmn'])('%s: the H34 of a step called an approval follows the hint of the view', async (name) => {
    const hints = async (extra) => parse(await call(name, { logicCore: approvalByName({ joined: true }), ...extra })).validation.hints;
    expect(await hints({ view: 'explicit-joins' })).toEqual([expect.objectContaining({ code: 'H01' }), APPROVAL_BY_NAME]);
    expect(await hints({ view: null })).toEqual([APPROVAL_BY_NAME]);
  });

  test('no view, view null: no hints and the plain model', async () => {
    for (const args of [{}, { view: null }]) {
      const r = parse(await call('generate_bpmn', { logicCore: lc, ...args }));
      expect(r.validation.hints).toEqual([]);
      expect(r.bpmnXml).not.toContain('gw_join_');
    }
  });

  test('a view\'s own ruleProfile takes effect when the caller gives none (a null profile must not override it)', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const { viewsDirPath } = await import('./shared/resource-paths.js');
    const name = `t-strict-${process.pid}`;
    const file = join(viewsDirPath(), `${name}-view.json`);
    writeFileSync(file, JSON.stringify({ view: name, version: '1.0', ruleProfile: 'strict' }));
    try {
      const gen = parse(await call('generate_bpmn', { logicCore: styled, view: name, include: ['validation'] }));
      expect(gen.validation.errors.join('\n')).toMatch(/Objekt\+Verb/);
      const val = parse(await call('validate_bpmn', { logicCore: styled, view: name }));
      expect(val.errors.join('\n')).toMatch(/Objekt\+Verb/);
      const orch = parse(await call('orchestrate_bpmn', { logicCore: styled, view: name }));
      expect(orch.compliance.isCompliant).toBe(false);
    } finally {
      rmSync(file, { force: true });
    }
  });

  for (const name of VIEW_TOOLS) {
    test.each(['../x', '/etc/passwd', 'views/default-view.json', 'a/b'])(`${name} refuses %s, naming only the name`, async (view) => {
      let err;
      try { await call(name, { logicCore: lc, view }); } catch (e) { err = e; }
      expect(err?.name).toBe('ViewRejectedError');
      expect(err.message).toContain(JSON.stringify(view));
    });

    test(`${name} refuses an unknown name (listing the available ones) and a non-string`, async () => {
      await expect(call(name, { logicCore: lc, view: 'no-such-view' })).rejects.toThrow(/unknown view "no-such-view" — available: aligned-ports, centered-ports, default, einheiten, explicit-joins, lint-sauber, organigramm, rollen, schleifen-vorwaerts, seitenregel, systeme, ueberblick$/);
      await expect(call(name, { logicCore: lc, view: 7 })).rejects.toThrow(/view name/);
      await expect(call(name, { logicCore: lc, view: ['rollen'] })).rejects.toThrow(/view name/);
    });

    test(`${name} accepts an inline view object`, async () => {
      const r = await call(name, { logicCore: lc, view: { view: 'x', version: '1.0' } });
      expect(r.content[0].text).toBeTruthy();
    });

    test(`${name} refuses an inline view that names a ruleProfile`, async () => {
      await expect(call(name, { logicCore: lc, view: { view: 'x', version: '1.0', ruleProfile: 'strict' } }))
        .rejects.toThrow('an inline view may not name a ruleProfile over MCP; give the profile in the tool argument ruleProfile instead');
    });

    test(`${name} refuses a malformed inline view with the schema text`, async () => {
      let err;
      try { await call(name, { logicCore: lc, view: { view: 'x', version: '1.0', bogus: 1 } }); } catch (e) { err = e; }
      expect(err?.name).toBe('ViewRejectedError');
      expect(err.message).toMatch(/^view "x" does not match the view schema: /);
    });

    // RF1
    test.each([['layerSpacing', '110'], ['sideBendBudget', 5], ['cycleBreaking', 'DEPTH_FIRST']])(
      `${name} refuses an inline view with layout.%s = %j and names the key`, async (key, value) => {
        let err;
        try { await call(name, { logicCore: lc, view: { view: 'x', version: '1.0', layout: { [key]: value } } }); } catch (e) { err = e; }
        expect(err?.name).toBe('ViewRejectedError');
        expect(err.message).toContain(`/layout/${key}`);
      });

    test(`${name} declares a view parameter that is a name or an inline object`, () => {
      const v = tool(name).inputSchema.properties.view;
      expect(v.oneOf.map((o) => o.type)).toEqual(['string', 'object']);
      expect(v.description).toMatch(/name/i);
      expect(v.description).not.toMatch(/path/i);
    });
  }
});

// simple-approval.json changes when either switch is off, so a dropped forwarding fails `not.toBe`.
describe('layout switches over MCP', () => {
  const lib = async (opts) => {
    const { runPipeline } = await import('./bpmn/pipeline.js');
    return (await runPipeline(fixture('simple-approval.json'), opts)).bpmnXml;
  };
  test('generate_bpmn and orchestrate_bpmn declare both with the shared schema; validate_bpmn does not', async () => {
    const { LAYOUT_SWITCH_OPTION_SCHEMA } = await import('./bpmn/schema-gate.js');
    for (const name of ['generate_bpmn', 'orchestrate_bpmn']) {
      for (const key of ['bendRule', 'nodeLabelsAvoidFlows', 'foreignShapeRepair', 'collapsedSubPlanes']) {
        expect(tool(name).inputSchema.properties[key]).toMatchObject(LAYOUT_SWITCH_OPTION_SCHEMA);
      }
    }
    expect(tool('validate_bpmn').inputSchema.properties.bendRule).toBeUndefined();
  });
  for (const name of ['generate_bpmn', 'orchestrate_bpmn']) {
    test.each([['bendRule'], ['nodeLabelsAvoidFlows']])(`%s: false on ${name} equals the library call and differs from no option`, async (key) => {
      const out = parse(await call(name, { logicCore: fixture('simple-approval.json'), [key]: false, include: ['xml'] }));
      expect(out.bpmnXml).toBe(await lib({ [key]: false }));
      expect(out.bpmnXml).not.toBe(await lib({}));
    });
    test.each([['bendRule', 'false'], ['nodeLabelsAvoidFlows', 1], ['bendRule', null]])(`%s = %j is a schema_error on ${name}`, async (key, value) => {
      const out = parse(await call(name, { logicCore: fixture('simple-approval.json'), [key]: value }));
      expect(out.status).toBe('schema_error');
      expect(out.errors[0].path).toBe(key);
    });
  }
  // foreignShapeRepair changes nothing in simple-approval; the #91 model shows a dropped forwarding.
  for (const name of ['generate_bpmn', 'orchestrate_bpmn']) {
    test(`foreignShapeRepair: false on ${name} equals the library call and differs from no option`, async () => {
      const { runPipeline } = await import('./bpmn/pipeline.js');
      const rp = () => fixture('example-rechnungspruefung.json');
      const out = parse(await call(name, { logicCore: rp(), foreignShapeRepair: false, include: ['xml'] }));
      expect(out.bpmnXml).toBe((await runPipeline(rp(), { foreignShapeRepair: false })).bpmnXml);
      expect(out.bpmnXml).not.toBe((await runPipeline(rp(), {})).bpmnXml);
    }, 30000);
    test(`foreignShapeRepair = "no" is a schema_error on ${name}`, async () => {
      const out = parse(await call(name, { logicCore: fixture('simple-approval.json'), foreignShapeRepair: 'no' }));
      expect(out.status).toBe('schema_error');
      expect(out.errors[0].path).toBe('foreignShapeRepair');
    });
  }
  for (const name of ['generate_bpmn', 'orchestrate_bpmn']) {
    test(`collapsedSubPlanes: true on ${name} adds the sub-planes; "true" is a schema_error`, async () => {
      const { runPipeline } = await import('./bpmn/pipeline.js');
      const lc = () => fixture('subprocess-collapsed-children.json');
      const out = parse(await call(name, { logicCore: lc(), collapsedSubPlanes: true, include: ['xml'] }));
      expect(out.bpmnXml).toContain('id="BPMNPlane_B"');
      expect(out.bpmnXml).toBe((await runPipeline(lc(), { collapsedSubPlanes: true })).bpmnXml);
      const refused = parse(await call(name, { logicCore: lc(), collapsedSubPlanes: 'true' }));
      expect(refused.status).toBe('schema_error');
      expect(refused.errors[0].path).toBe('collapsedSubPlanes');
    });
  }
  test('drillDown on generate_bpmn forwards them too', async () => {
    const { generateDiagramSet } = await import('./bpmn/pipeline.js');
    const out = parse(await call('generate_bpmn', { logicCore: fixture('simple-approval.json'), bendRule: false, drillDown: true, include: ['xml'] }));
    const set = await generateDiagramSet(fixture('simple-approval.json'), { bendRule: false });
    const none = await generateDiagramSet(fixture('simple-approval.json'), {});
    expect(out.parent.bpmnXml).toBe(set.parent.bpmnXml);
    expect(out.parent.bpmnXml).not.toBe(none.parent.bpmnXml);
  });
});

describe('visualRefinement over MCP', () => {
  test('generate_bpmn and orchestrate_bpmn declare it with the shared schema', async () => {
    const { VISUAL_REFINEMENT_OPTION_SCHEMA } = await import('./bpmn/visual-refinement.js');
    for (const name of ['generate_bpmn', 'orchestrate_bpmn']) {
      expect(tool(name).inputSchema.properties.visualRefinement).toMatchObject(VISUAL_REFINEMENT_OPTION_SCHEMA);
    }
  });
  test('false is byte-identical to the library call and differs from no option', async () => {
    const { runPipeline } = await import('./bpmn/pipeline.js');
    const out = parse(await call('generate_bpmn', { logicCore: fixture('sparse-lanes.json'), visualRefinement: false, include: ['xml'] }));
    const lib = await runPipeline(fixture('sparse-lanes.json'), { visualRefinement: false });
    const none = await runPipeline(fixture('sparse-lanes.json'), {});
    expect(out.bpmnXml).toBe(lib.bpmnXml);
    expect(out.bpmnXml).not.toBe(none.bpmnXml);
  });
  test('validate_bpmn ignores a bogus visualRefinement', async () => {
    const out = parse(await call('validate_bpmn', { logicCore: fixture('sparse-lanes.json'), visualRefinement: { nope: 1 } }));
    expect(out.status).not.toBe('schema_error');
    // the plain validation result, not a refinement error: the bogus option never reached a gate
    expect(Object.keys(out)).toEqual(expect.arrayContaining(['errors', 'warnings', 'infos', 'advisories', 'metrics']));
    expect(out.errors).toEqual([]);
  });
  test.each([[{ nope: true }], [{ dynamicLaneHeader: true }], ['yes']])('%j is a schema_error on both tools', async (value) => {
    for (const name of ['generate_bpmn', 'orchestrate_bpmn']) {
      const out = parse(await call(name, { logicCore: fixture('sparse-lanes.json'), visualRefinement: value }));
      expect(out.status).toBe('schema_error');
    }
  });
});

describe('import_bpmn removes derived elements', () => {
  test('the explicit-joins XML of simple-approval comes back without gw_join_task1', async () => {
    const { runPipeline } = await import('./bpmn/pipeline.js');
    const view = resolve(__dirname, '../views/explicit-joins-view.json');
    const { bpmnXml } = await runPipeline(fixture('simple-approval.json'), { view });
    expect(bpmnXml).toContain('id="gw_join_task1"');

    const logicCore = parse(await call('import_bpmn', { bpmnXml }));
    const procs = logicCore.pools || [logicCore];
    expect(procs.flatMap((p) => p.nodes).map((n) => n.id)).not.toContain('gw_join_task1');
    expect(procs.flatMap((p) => p.edges).find((e) => e.id === 'f5').target).toBe('task1');
    expect(JSON.stringify(logicCore)).not.toContain('_derived');
  });
});

describe('import_bpmn reports a diagram generated from a format 2.0 model', () => {
  const xmlOf = (path) => readFileSync(resolve(__dirname, '..', path), 'utf8');

  test('2.0 output gives a second text block with the notice', async () => {
    const result = await call('import_bpmn', { bpmnXml: xmlOf('tests/fixtures-v2/bestellung.rollen.expected.bpmn') });
    expect(result.content).toHaveLength(2);
    expect(result.content[1]).toEqual({
      type: 'text',
      text: JSON.stringify({ notices: [{ code: 'N01', message: MODEL_V2_IMPORT_NOTICE }] }),
    });
    expect(parse(result).lanes.map((l) => l.id)).toContain('L.Process_Bestellung.leitung');
  });

  test('an edited 2.0 golden (bg: attributes removed) gives one block and no notices key', async () => {
    const xml = xmlOf('tests/fixtures-v2/bestellung.rollen.expected.bpmn')
      .replace(/<bpmn:definitions[^>]*>/, (tag) => tag.replace(/\s+bg:(modelVersion|view|catalog)="[^"]*"/g, ''));
    expect(xml).not.toMatch(/bg:modelVersion/);
    const result = await call('import_bpmn', { bpmnXml: xml });
    expect(result.content).toHaveLength(1);
    expect(parse(result)).not.toHaveProperty('notices');
  });

  test('the tool description names the second block', () => {
    const tool = TOOLS.find((t) => t.name === 'import_bpmn');
    expect(tool.description).toContain('a diagram generated from a format 2.0 model adds a second text block with `notices`');
  });

  test('1.x output gives one block', async () => {
    const result = await call('import_bpmn', { bpmnXml: xmlOf('tests/fixtures/simple-approval.expected.bpmn') });
    expect(result.content).toHaveLength(1);
  });
});

describe('format 2.0 models with an embedded catalogue', () => {
  const v2 = (name) => JSON.parse(readFileSync(resolve(__dirname, '../tests/fixtures-v2', name), 'utf8'));
  const golden = (name) => readFileSync(resolve(__dirname, '../tests/fixtures-v2', name), 'utf8');
  const bestellung = () => v2('bestellung.json');
  const catalog = () => v2('bestellung-catalog.json');
  const props = (name) => TOOLS.find((t) => t.name === name).inputSchema.properties;

  test.each(['generate_bpmn', 'validate_bpmn', 'orchestrate_bpmn'])('%s declares the catalog object parameter', (name) => {
    expect(props(name).catalog).toEqual({
      type: 'object',
      description: 'Catalogue { actors, systems?, data?, scheme? } of a format 2.x model; embedded, paths are never read',
    });
  });

  test('generate_bpmn with the catalogue and view rollen gives the rollen golden', async () => {
    const result = parse(await call('generate_bpmn', { logicCore: bestellung(), catalog: catalog(), view: 'rollen' }));
    expect(result.bpmnXml).toBe(golden('bestellung.rollen.expected.bpmn'));
  });

  test('validate_bpmn returns findings', async () => {
    const result = parse(await call('validate_bpmn', { logicCore: bestellung(), catalog: catalog() }));
    expect(result.errors).toEqual([]);
    expect(Array.isArray(result.findings)).toBe(true);
  });

  test('validate_bpmn reports a C01 error of the catalogue check', async () => {
    const m = bestellung();
    m.nodes.find((n) => n.id === 'pruefen').assignments = [{ type: 'D', actor: 'niemand' }];
    const result = parse(await call('validate_bpmn', { logicCore: m, catalog: catalog() }));
    expect(result.errors[0]).toMatch(/^\[C01\]/);
  });

  test('orchestrate_bpmn works and keeps the rollen golden', async () => {
    const result = parse(await call('orchestrate_bpmn', { logicCore: bestellung(), catalog: catalog(), view: 'rollen' }));
    expect(result.bpmnXml).toBe(golden('bestellung.rollen.expected.bpmn'));
    expect(result.compliance.isCompliant).toBe(true);
  });

  test.each(['generate_bpmn', 'validate_bpmn', 'orchestrate_bpmn'])('%s: a model catalog path without an object is one C13 entry, nothing is read', async (name) => {
    const model = { ...bestellung(), catalog: resolve(__dirname, '../tests/fixtures-v2/bestellung-catalog.json') };
    const result = parse(await call(name, { logicCore: model }));
    expect(result.status).toBe('schema_error');
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ path: '/catalog', code: 'C13' });
  });

  test('a model catalog path beside an object: the object is used, the path ignored', async () => {
    const model = { ...bestellung(), catalog: '/does/not/exist.json' };
    const result = parse(await call('validate_bpmn', { logicCore: model, catalog: catalog() }));
    expect(result.status).toBeUndefined();
    expect(result.errors).toEqual([]);
  });

  test.each([[['x']], ['a/path.json'], [7]])('a catalog that is not an object (%j) is C13 at /catalog', async (bad) => {
    const result = parse(await call('validate_bpmn', { logicCore: bestellung(), catalog: bad }));
    expect(result.status).toBe('schema_error');
    expect(result.errors).toEqual([expect.objectContaining({ path: '/catalog', code: 'C13' })]);
  });

  test('a malformed catalogue object gives C12 entries at /catalog', async () => {
    const result = parse(await call('generate_bpmn', { logicCore: bestellung(), catalog: { actors: [{ id: 1 }] } }));
    expect(result.status).toBe('schema_error');
    expect(result.errors.length).toBeGreaterThan(0);
    for (const e of result.errors) expect(e).toMatchObject({ code: 'C12' });
    expect(result.errors[0].path.startsWith('/catalog')).toBe(true);
  });

  test('mode optimize on a 2.0 model is F04 at /mode on generate and orchestrate', async () => {
    for (const name of ['generate_bpmn', 'orchestrate_bpmn']) {
      const result = parse(await call(name, { logicCore: bestellung(), catalog: catalog(), mode: 'optimize' }));
      expect(result.status).toBe('schema_error');
      expect(result.errors).toEqual([expect.objectContaining({ path: '/mode', code: 'F04' })]);
    }
  });

  test('drillDown on a 2.0 model answers the blocked F04 parent, no 1.x diagram', async () => {
    const result = parse(await call('generate_bpmn', { logicCore: bestellung(), catalog: catalog(), drillDown: true }));
    expect(JSON.stringify(result)).toContain('F04');
    expect(result.parent.bpmnXml ?? '').toBe('');
  });

  test('1.x: catalog is ignored like any unknown argument', async () => {
    const lc = fixture('simple-approval.json');
    const plain = parse(await call('generate_bpmn', { logicCore: lc }));
    const withCatalog = parse(await call('generate_bpmn', { logicCore: lc, catalog: catalog(), mode: 'document' }));
    expect(withCatalog).toEqual(plain);
    const v = parse(await call('validate_bpmn', { logicCore: lc, catalog: 'junk' }));
    expect(v).toEqual(parse(await call('validate_bpmn', { logicCore: lc })));
  });
});

describe('generate_bpmn returns the tables of a 2.x model on request', () => {
  const v2 = (name) => JSON.parse(readFileSync(resolve(__dirname, '../tests/fixtures-v2', name), 'utf8'));
  const daten = () => v2('bestellung-daten.json');
  const datenCatalog = () => v2('bestellung-daten-catalog.json');
  const props = () => tool('generate_bpmn').inputSchema.properties;
  // The Markdown of bestellung-daten at level role, as formatTablesMarkdown writes it (scripts/bpmn/tables.test.js).
  const DATEN_MD = [
    '# Bestellung abwickeln',
    '',
    '## Responsibility matrix (by role)',
    '',
    '| Step | Sachbearbeitung Einkauf | Abteilungsleitung | Zahlungsverkehr |',
    '|---|---|---|---|',
    '| Auftrag prüfen | D |  |  |',
    '| Lieferant klären | I | D |  |',
    '| Zahlung anweisen |  |  | D |',
    '',
    'Scheme demi: D = Durchführung, E = Ergebnisverantwortung, M = Mitarbeit, I = Information',
    '',
    '## Data access',
    '',
    '| Step | Bestellung | Rechnungen | Bestellregister |',
    '|---|---|---|---|',
    '| Auftrag prüfen | R |  | W |',
    '| Lieferant klären | ? |  |  |',
    '| Zahlung anweisen | R | R, W |  |',
    '',
    '- Bestellung: data object, business',
    '- Rechnungen: data object, collection',
    '- Bestellregister: data store, technical',
    '',
    'R = read, W = write, ? = access not recorded',
    '',
  ].join('\n');

  test("the tool offers 'tables' in include (not by default) and matrixBy from TABLES_OPTION_SCHEMA", async () => {
    const { TABLES_OPTION_SCHEMA } = await import('./bpmn/schema-gate.js');
    expect(props().include.items.enum).toEqual(['xml', 'svg', 'validation', 'diagnostics', 'tables']);
    expect(props().include.description).toMatch(/Default \['xml','svg','validation','diagnostics'\]/);
    const { description, ...matrixBy } = props().matrixBy;
    expect(description).toBeTruthy();
    expect(matrixBy).toEqual({ type: 'string', ...TABLES_OPTION_SCHEMA.properties.by });
  });

  test("include: ['tables'] gives the structure plus its Markdown, and nothing else", async () => {
    const { buildTables } = await import('./bpmn/pipeline.js');
    const result = parse(await call('generate_bpmn', { logicCore: daten(), catalog: datenCatalog(), include: ['tables'] }));
    expect(Object.keys(result)).toEqual(['tables']);
    const { markdown, ...structure } = result.tables;
    expect(Object.keys(result.tables)).toEqual(['title', 'by', 'locale', 'collaboration', 'scheme', 'processes', 'notes', 'markdown']);
    expect(markdown).toBe(DATEN_MD);
    expect(structure).toEqual(buildTables(daten(), { catalog: datenCatalog() }).tables);
    expect(result.tables.by).toBe('role');
    expect(result.tables.processes[0].dataAccess.rows.length).toBe(3);
  });

  test('tables is the last key, after the default parts, and the diagram is the one without tables', async () => {
    const plain = parse(await call('generate_bpmn', { logicCore: daten(), catalog: datenCatalog(), view: 'rollen' }));
    const result = parse(await call('generate_bpmn', {
      logicCore: daten(), catalog: datenCatalog(), view: 'rollen', include: ['tables', 'xml', 'svg', 'validation', 'diagnostics'],
    }));
    expect(Object.keys(result)).toEqual(['bpmnXml', 'svg', 'validation', 'diagnostics', 'tables']);
    const { tables, ...rest } = result;
    expect(rest).toEqual(plain);
    expect(result.bpmnXml).toBe(readFileSync(resolve(__dirname, '../tests/fixtures-v2/bestellung-daten.rollen.expected.bpmn'), 'utf8'));
    expect(tables.markdown).toBe(DATEN_MD);
  });

  test("matrixBy: 'unit' gives the unit level", async () => {
    const result = parse(await call('generate_bpmn', { logicCore: daten(), catalog: datenCatalog(), include: ['tables'], matrixBy: 'unit' }));
    expect(result.tables.by).toBe('unit');
    expect(result.tables.processes[0].matrix.columns).toEqual([{ id: 'abt_einkauf', name: 'Einkauf' }, { id: 'abt_buchhaltung', name: 'Buchhaltung' }]);
    expect(result.tables.markdown).toContain('## Responsibility matrix (by unit)\n');
  });

  test("a model with language 'de': the tables in German, locale de", async () => {
    const result = parse(await call('generate_bpmn', { logicCore: { ...daten(), language: 'de' }, catalog: datenCatalog(), include: ['tables'] }));
    expect(result.tables.locale).toBe('de');
    expect(result.tables.markdown).toContain('## Verantwortungsmatrix (nach Rolle)\n');
    expect(result.tables.markdown).toContain('| Auftrag prüfen | L |  | S |');
  });

  test("matrixBy: 'person' with 'tables' is a schema_error at /matrixBy", async () => {
    const result = parse(await call('generate_bpmn', { logicCore: daten(), catalog: datenCatalog(), include: ['tables'], matrixBy: 'person' }));
    expect(result).toEqual({
      status: 'schema_error',
      errors: [{ path: '/matrixBy', message: 'must be equal to one of the allowed values', params: { allowedValues: ['role', 'unit'] } }],
    });
  });

  test("matrixBy without 'tables' in include is ignored, even an invalid value", async () => {
    const plain = parse(await call('generate_bpmn', { logicCore: daten(), catalog: datenCatalog(), include: ['xml'] }));
    const withBy = parse(await call('generate_bpmn', { logicCore: daten(), catalog: datenCatalog(), include: ['xml'], matrixBy: 'person' }));
    expect(withBy).toEqual(plain);
    expect(Object.keys(withBy)).toEqual(['bpmnXml']);
  });

  test("a 1.x model with 'tables' in include is one uncoded schema_error entry at /include", async () => {
    const result = parse(await call('generate_bpmn', { logicCore: fixture('simple-approval.json'), include: ['tables'] }));
    expect(result).toEqual({
      status: 'schema_error',
      errors: [{ path: '/include', message: 'tables apply to format 2.x models only', params: {} }],
    });
  });

  test('a 1.x model with matrixBy alone is unchanged', async () => {
    const lc = fixture('simple-approval.json');
    expect(parse(await call('generate_bpmn', { logicCore: lc, matrixBy: 'unit' }))).toEqual(parse(await call('generate_bpmn', { logicCore: lc })));
  });

  test('a blocked result (bpmnXml null) carries no tables key', async () => {
    const m = daten();
    m.nodes.find((n) => n.id === 'pruefen').assignments = [{ type: 'D', actor: 'niemand' }];
    const result = parse(await call('generate_bpmn', { logicCore: m, catalog: datenCatalog(), include: ['xml', 'tables'] }));
    expect(result).toEqual({ bpmnXml: null });
  });

  test('2.x drill-down is blocked by F04, so the parent is blocked and no tables are offered', async () => {
    const result = parse(await call('generate_bpmn', { logicCore: daten(), catalog: datenCatalog(), drillDown: true, include: ['xml', 'tables'] }));
    expect(Object.keys(result)).toEqual(['parent', 'subProcesses', 'navigation']);
    expect(result.parent.bpmnXml).toBeNull();
    expect(JSON.stringify(result)).not.toContain('"tables"');
  });
});

describe('hiding steps in a view over MCP', () => {
  const v2 = (name) => JSON.parse(readFileSync(new URL(`../tests/fixtures-v2/${name}`, import.meta.url), 'utf8'));

  test('generate_bpmn with the shipped view ueberblick leaves out an automatic step', async () => {
    const r = parse(await call('generate_bpmn', { logicCore: v2('automatic-steps.json'), catalog: v2('automatic-steps-catalog.json'), view: 'ueberblick' }));
    expect(r.bpmnXml).not.toContain('id="register"');
  });

  test('generate_bpmn with an inline view hides the step it names', async () => {
    const args = { logicCore: v2('bestellung.json'), catalog: v2('bestellung-catalog.json') };
    const full = parse(await call('generate_bpmn', args));
    expect(full.bpmnXml).toContain('id="rueck"');
    const r = parse(await call('generate_bpmn', { ...args, view: { view: 'x', version: '1.0', hide: { steps: ['rueck'] } } }));
    expect(r.bpmnXml).not.toContain('id="rueck"');
  });

  test('validate_bpmn with an inline view runs', async () => {
    const r = parse(await call('validate_bpmn', { logicCore: v2('bestellung.json'), catalog: v2('bestellung-catalog.json'), view: { view: 'x', version: '1.0', hide: { steps: ['rueck'] } } }));
    expect(r.errors).toEqual([]);
  });

  test('a view that hides steps is refused on a 1.x model (the lanes text first when the view also forms lanes)', async () => {
    const lc = fixture('simple-approval.json');
    await expect(call('generate_bpmn', { logicCore: lc, view: 'ueberblick' }))
      .rejects.toThrow('view "ueberblick" forms lanes from assignments; this model (format 1.x) carries its own lanes — translate it with node bpmn/migrate.js');
    await expect(call('generate_bpmn', { logicCore: lc, view: { view: 't', version: '1.0', hide: { automatic: true } } }))
      .rejects.toThrow('view "t" hides or merges steps; that applies to format 2.x models only — translate it with node bpmn/migrate.js');
  });
});
