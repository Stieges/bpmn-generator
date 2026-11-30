/**
 * Fence for `layout.alignParticipantPorts` (routeMessageFlows / planMessageFlow, coordinates.js): a
 * message flow between a shape and a participant (a black-box pool, or an expanded pool named as an
 * endpoint) docks on the participant level with the shape — straight down or up — instead of at the
 * middle of the participant's band, where every such flow used to converge. The switch is on by
 * default; `alignParticipantPorts: false` (option or config.json) and the view `centered-ports`
 * give the centre docking back, and the view `aligned-ports` equals the default. Three parts:
 *  - the pipeline on tests/fixtures/message-flow-participant-ports.json: straight flows by default
 *    and with the switch on, centre docking with it off, DI not worse on any fixture;
 *  - routeMessageFlows on hand-built geometry: clamping to the band, a shape in the way, the port
 *    following a shifted source column, two flows to one participant, pool to pool;
 *  - the two views that name the switch: `aligned-ports` (on) and `centered-ports` (off).
 * A straight flow has no corridor leg; its label goes beside the stretch of the line that lies in
 * the participant gap next to the source's participant — where the corridor leg would have been —
 * not beside the middle of the whole line, which lies inside a pool.
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeMessageFlows, edgeLabelBox, participantBoxes, unclearMessageFlowLabels } from './coordinates.js';
import { runPipeline } from './pipeline.js';
import { CFG } from '../shared/utils.js';
import { loadNamedView, assertView, ViewRejectedError } from '../shared/view.js';
import { handleToolCall } from '../mcp-bpmn-server.js';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tests', 'fixtures');
const load = (name) => JSON.parse(readFileSync(join(fixturesDir, name), 'utf8'));
const FIXTURE = 'message-flow-participant-ports.json';
const { portInset, columnStep } = { portInset: 10, columnStep: 10, ...CFG.layout.messageFlowAvoidance };
const centreX = (b) => b.x + b.w / 2;
const ON = { alignParticipantPorts: true };
const OFF = { alignParticipantPorts: false };

/** True when the polyline enters box b (strictly inside, its outline excluded). */
const crosses = (pts, b) => pts.slice(1).some((p, i) => {
  const a = pts[i];
  const [x0, x1] = [Math.min(a.x, p.x), Math.max(a.x, p.x)];
  const [y0, y1] = [Math.min(a.y, p.y), Math.max(a.y, p.y)];
  return x0 < b.x + b.w && x1 > b.x && y0 < b.y + b.h && y1 > b.y;
});

describe('alignParticipantPorts in the pipeline', () => {
  test('the switch is on by default', () => {
    expect(CFG.layout.alignParticipantPorts).toBe(true);
  });

  test('a run without the option docks level and straight: byte-identical to the switch on', async () => {
    const byDefault = await runPipeline(load(FIXTURE));
    for (const [key, shape, end] of [['mf_ack', 't_ack', 0], ['mf_inv', 't_invoice', 0], ['mf_in', 'start', 1]]) {
      const pts = byDefault.coordMap.edgeCoords[key];
      expect(pts).toHaveLength(2);
      expect(pts[end].x).toBeCloseTo(centreX(byDefault.coordMap.coords[shape]), 6);
      expect(pts[1 - end].x).toBeCloseTo(pts[end].x, 6);
    }
    const on = await runPipeline(load(FIXTURE), ON);
    expect(byDefault.bpmnXml).toBe(on.bpmnXml);
    expect(byDefault.svg).toBe(on.svg);
  });

  // config.json is the last fallback: `false` there switches the docking off for a run that names
  // no option, and a config without the key means the default (on), not off.
  test('config.json decides when no option is given: false docks at the centre, a missing key aligns', async () => {
    const saved = CFG.layout.alignParticipantPorts;
    try {
      CFG.layout.alignParticipantPorts = false;
      const off = await runPipeline(load(FIXTURE));
      expect(off.bpmnXml).toBe((await runPipeline(load(FIXTURE), OFF)).bpmnXml);
      expect(off.coordMap.edgeCoords.mf_ack).toHaveLength(4);
      const { lc, cm } = build({ flows: one });
      routeMessageFlows(cm, lc);
      expect(cm.edgeCoords.m.at(-1).x).toBe(800);

      delete CFG.layout.alignParticipantPorts;
      expect((await runPipeline(load(FIXTURE))).coordMap.edgeCoords.mf_ack).toHaveLength(2);
      const again = build({ flows: one });
      routeMessageFlows(again.cm, again.lc);
      expect(again.cm.edgeCoords.m.at(-1).x).toBe(350);
    } finally { CFG.layout.alignParticipantPorts = saved; }
  });

  test('downward into a black-box pool: one vertical segment at the task\'s centre', async () => {
    const { coordMap } = await runPipeline(load(FIXTURE), ON);
    for (const [key, task] of [['mf_ack', 't_ack'], ['mf_inv', 't_invoice']]) {
      const pts = coordMap.edgeCoords[key];
      expect(pts).toHaveLength(2);
      expect(pts[0].x).toBeCloseTo(centreX(coordMap.coords[task]), 6);
      expect(pts[1].x).toBeCloseTo(pts[0].x, 6);
    }
  });

  test('upward from a black-box pool into an event: one vertical segment at the event\'s centre', async () => {
    const { coordMap } = await runPipeline(load(FIXTURE), ON);
    const pts = coordMap.edgeCoords.mf_in;
    expect(pts).toHaveLength(2);
    expect(pts[1].x).toBeCloseTo(centreX(coordMap.coords.start), 6);
    expect(pts[0].x).toBeCloseTo(pts[1].x, 6);
  });

  test('off (alignParticipantPorts: false): every flow docks at the band centre, as before the default changed', async () => {
    const { coordMap } = await runPipeline(load(FIXTURE), OFF);
    const mid = centreX(coordMap.poolCoords.Pool_Customer);
    expect(coordMap.edgeCoords.mf_in[0].x).toBeCloseTo(mid, 6);
    expect(coordMap.edgeCoords.mf_ack.at(-1).x).toBeCloseTo(mid, 6);
    expect(coordMap.edgeCoords.mf_inv.at(-1).x).toBeCloseTo(mid, 6);
    expect(coordMap.edgeCoords.mf_ack).toHaveLength(4);
  });

  test('labels of straight flows sit in the gap between the two participants, and are clear', async () => {
    const lc = load(FIXTURE);
    const { coordMap } = await runPipeline(lc, ON);
    const top = coordMap.poolCoords.Process_Order.y + coordMap.poolCoords.Process_Order.h;
    const bottom = coordMap.poolCoords.Pool_Customer.y;
    for (const key of ['mf_in', 'mf_ack', 'mf_inv']) {
      const b = edgeLabelBox(coordMap.edgeLabels[key]);
      expect(`${key} ${b.y >= top && b.y + b.h <= bottom}`).toBe(`${key} true`);
    }
    expect(unclearMessageFlowLabels(coordMap, lc)).toEqual([]);
  });

  // Every top-level fixture with a black-box participant: no more black-box flow labels inside a
  // participant's body than with the switch off.
  const labelsInBodies = (lc, cm) => {
    const bb = new Set(lc.collapsedPools.map((p) => p.id));
    const parts = participantBoxes(cm, lc);
    return lc.messageFlows.filter((mf) => (bb.has(mf.source) || bb.has(mf.target)) && cm.edgeLabels[mf.id])
      .filter((mf) => { const b = edgeLabelBox(cm.edgeLabels[mf.id]);
        return parts.some((p) => b.x < p.x + p.w && p.x < b.x + b.w && b.y < p.y + p.h && p.y < b.y + b.h); })
      .map((mf) => mf.id);
  };
  // Every top-level fixture with a black-box participant: no DI code gets more findings. "on" is
  // the run without the option (the default), "off" names the switch.
  const withCollapsed = readdirSync(fixturesDir).filter((f) => f.endsWith('.json')).sort()
    .filter((f) => (load(f).collapsedPools || []).length > 0);
  test.each(withCollapsed)('%s: DI findings per code do not increase', async (f) => {
    const count = (r) => r.diagnostics.issues.reduce((m, i) => ({ ...m, [i.code]: (m[i.code] ?? 0) + 1 }), {});
    const off = count(await runPipeline(load(f), OFF));
    const on = count(await runPipeline(load(f)));
    for (const [code, n] of Object.entries(on)) expect(`${code}: ${n}`).toBe(`${code}: ${Math.min(n, off[code] ?? 0)}`);
  }, 60000);
  test.each(withCollapsed)('%s: no more black-box flow labels inside a participant than with the switch off', async (f) => {
    const off = labelsInBodies(load(f), (await runPipeline(load(f), OFF)).coordMap);
    const on = labelsInBodies(load(f), (await runPipeline(load(f))).coordMap);
    expect(`${on.length} (${on.join(', ')})`).toBe(`${Math.min(on.length, off.length)} (${on.join(', ')})`);
  }, 60000);
});

// ─── Hand-built geometry ──────────────────────────────────────────────────────
// Pool A on top (a1 a task), optionally pool B below it, black-box participant P at the bottom,
// 1600 px wide so that its centre (800) is far from every shape.
const build = ({ a1 = { x: 300, y: 20, w: 100, h: 80 }, extraA = {}, b = null, pBand = { x: 0, w: 1600 }, flows }) => {
  const coords = { a1, ...extraA };
  const poolCoords = { A: { x: 0, y: 0, w: 1600, h: 120 }, P: { x: pBand.x, y: 320, w: pBand.w, h: 60 } };
  const pools = [{ id: 'A', name: 'A', nodes: [{ id: 'a1', type: 'task', name: 'a1' },
    ...Object.keys(extraA).map((id) => ({ id, type: 'task', name: id }))], edges: [] }];
  if (b) {
    coords.b1 = b;
    poolCoords.B = { x: 0, y: 160, w: 1600, h: 120 };
    pools.push({ id: 'B', name: 'B', nodes: [{ id: 'b1', type: 'task', name: 'b1' }], edges: [] });
  }
  const lc = { pools, collapsedPools: [{ id: 'P', name: 'P' }], messageFlows: flows };
  const cm = { coords, poolCoords, laneCoords: {}, edgeCoords: {}, edgeLabels: {}, nodeLabels: {} };
  return { lc, cm };
};
const one = [{ id: 'm', source: 'a1', target: 'P' }];

describe('alignParticipantPorts on hand-built geometry', () => {
  test('premise: off, the flow docks at the band centre', () => {
    const { lc, cm } = build({ flows: one });
    routeMessageFlows(cm, lc, { alignParticipantPorts: false });
    expect(cm.edgeCoords.m.at(-1).x).toBe(800);
  });

  test('no option: the flow docks level with the task, one vertical segment', () => {
    const { lc, cm } = build({ flows: one });
    routeMessageFlows(cm, lc);
    expect(cm.edgeCoords.m).toEqual([{ x: 350, y: 100 }, { x: 350, y: 320 }]);
  });

  test('a shape of a participant in between blocks the column: the flow keeps clear of it and docks near the source, not at the centre', () => {
    // b1 is wider than a1, so no column of a1 runs straight past it.
    const b = { x: 250, y: 180, w: 200, h: 80 };
    const { lc, cm } = build({ b, flows: one });
    routeMessageFlows(cm, lc, ON);
    const pts = cm.edgeCoords.m;
    expect(crosses(pts, b)).toBe(false);
    expect(Math.abs(pts.at(-1).x - 350)).toBeLessThan(Math.abs(800 - 350) / 2);
  });

  test('a shape below the source shifts its column: the participant port follows it, no bend', () => {
    // a3 sits between a1 and the bottom of pool A, under a1's centre: a1's port moves left.
    const a3 = { x: 320, y: 104, w: 100, h: 10 };
    const { lc, cm } = build({ extraA: { a3 }, flows: one });
    routeMessageFlows(cm, lc, ON);
    const pts = cm.edgeCoords.m;
    expect(pts).toHaveLength(2);
    expect(pts[0].x).not.toBe(350);
    expect(pts[1].x).toBe(pts[0].x);
    expect(crosses(pts, a3)).toBe(false);
  });

  test('a straight flow across a participant: its label sits in the gap next to the source\'s participant', () => {
    // b1 is out of the way, so the flow runs straight down through pool B's body.
    const { lc, cm } = build({ b: { x: 1000, y: 180, w: 100, h: 80 }, flows: [{ id: 'm', source: 'a1', target: 'P', name: 'Msg' }] });
    routeMessageFlows(cm, lc, ON);
    expect(cm.edgeCoords.m).toHaveLength(2);
    const b = edgeLabelBox(cm.edgeLabels.m);
    expect(b.y).toBeGreaterThanOrEqual(120);
    expect(b.y + b.h).toBeLessThanOrEqual(160);
  });

  test('a shape left of the band: the port is clamped to the band, portInset inside its edge', () => {
    const { lc, cm } = build({ a1: { x: 0, y: 20, w: 100, h: 80 }, pBand: { x: 200, w: 1400 }, flows: one });
    routeMessageFlows(cm, lc, ON);
    expect(cm.edgeCoords.m.at(-1).x).toBe(200 + portInset);
  });

  test('two flows from one task to one participant get distinct ports, columnStep apart, stable', () => {
    const flows = [{ id: 'm1', source: 'a1', target: 'P' }, { id: 'm2', source: 'a1', target: 'P' }];
    const run = () => {
      const { lc, cm } = build({ flows });
      routeMessageFlows(cm, lc, ON);
      return [cm.edgeCoords.m1.at(-1).x, cm.edgeCoords.m2.at(-1).x];
    };
    const [x1, x2] = run();
    expect(x1).toBe(350);
    expect(Math.abs(x2 - x1)).toBe(columnStep);
    expect(run()).toEqual([x1, x2]);
  });

  test('pool to pool: both ends at their band centres, as with the switch off', () => {
    const flows = [{ id: 'pp', source: 'A', target: 'P' }];
    const routes = [false, true].map((alignParticipantPorts) => {
      const { lc, cm } = build({ pBand: { x: 400, w: 600 }, flows });
      routeMessageFlows(cm, lc, { alignParticipantPorts });
      return cm.edgeCoords.pp;
    });
    expect(routes[1]).toEqual(routes[0]);
    expect(routes[1][0].x).toBe(800);
    expect(routes[1].at(-1).x).toBe(700);
  });
});

// ─── The view `aligned-ports` ────────────────────────────────────────────────
// The switch is reachable from a view file: explicit option, then the view, then config.json (true).
// `aligned-ports` names the value config.json now has, so it equals a run without a view; it stays
// as a compatibility alias.
const sha = (x) => createHash('sha256').update(x).digest('hex');
const scriptsDir = join(dirname(fileURLToPath(import.meta.url)), '..');
// Two more fixtures with flows to and from black-box pools, beside the fence's own.
const BYTE_FIXTURES = [FIXTURE, 'realistic-collaboration.json', 'example-bestellung-versand.json'];

describe('the view aligned-ports', () => {
  const view = () => loadNamedView('aligned-ports');
  const straight = (cm) => {
    for (const [key, task] of [['mf_ack', 't_ack'], ['mf_inv', 't_invoice']]) {
      const pts = cm.edgeCoords[key];
      expect(pts).toHaveLength(2);
      expect(pts[0].x).toBeCloseTo(centreX(cm.coords[task]), 6);
      expect(pts[1].x).toBeCloseTo(pts[0].x, 6);
    }
    const pts = cm.edgeCoords.mf_in;
    expect(pts).toHaveLength(2);
    expect(pts[1].x).toBeCloseTo(centreX(cm.coords.start), 6);
    expect(pts[0].x).toBeCloseTo(pts[1].x, 6);
  };

  test('the shipped file switches the key on and nothing else', () => {
    expect(view()).toEqual({ view: 'aligned-ports', version: '1.0',
      description: 'Message flows to or from a participant dock level with their other end.',
      layout: { alignParticipantPorts: true } });
  });

  test('with the view the flows are straight, as with the option', async () => {
    straight((await runPipeline(load(FIXTURE), { view: view() })).coordMap);
  });

  test.each(BYTE_FIXTURES)('%s: the view equals a run without a view, byte for byte', async (f) => {
    const byDefault = await runPipeline(load(f));
    const viewed = await runPipeline(load(f), { view: view() });
    expect(viewed.bpmnXml).toBe(byDefault.bpmnXml);
    expect(viewed.svg).toBe(byDefault.svg);
    expect(viewed.bpmnXml).not.toBe((await runPipeline(load(f), OFF)).bpmnXml);
  }, 60000);

  test('with every layout switch off the output hashes to the committed entry', async () => {
    const snap = JSON.parse(readFileSync(join(fixturesDir, '..', 'bench', 'default-output-hashes.json'), 'utf8'));
    // The snapshot is taken with every opt-in layout switch explicitly off (bench/output-hashes.mjs).
    const r = await runPipeline(load(FIXTURE), { bendRule: false, nodeLabelsAvoidFlows: false, foreignShapeRepair: false,
      messageFlowLabelRepair: false, alignParticipantPorts: false });
    expect({ xml: sha(r.bpmnXml), svg: sha(r.svg) }).toEqual(snap[`${FIXTURE} × default`]);
  });

  test('an explicit alignParticipantPorts: false beats the view', async () => {
    const off = await runPipeline(load(FIXTURE), OFF);
    const r = await runPipeline(load(FIXTURE), { view: view(), alignParticipantPorts: false });
    expect(r.bpmnXml).toBe(off.bpmnXml);
    expect(r.coordMap.edgeCoords.mf_ack).toHaveLength(4);
  });

  test('a format 2.0 model (no lanes, no assignments) docks the same way', async () => {
    const model = { ...load(FIXTURE), $schemaVersion: '2.0' };
    const r = await runPipeline(model, { view: view() });
    straight(r.coordMap);
  });

  test('CLI --view=aligned-ports writes the aligned routes, the same file as without --view', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aligned-ports-'));
    try {
      const out = join(dir, 'out');
      const res = spawnSync(process.execPath, ['bpmn/pipeline.js', join(fixturesDir, FIXTURE), out, '--view=aligned-ports'],
        { encoding: 'utf8', cwd: scriptsDir });
      expect(res.status).toBe(0);
      const lib = await runPipeline(load(FIXTURE), { view: view() });
      expect(readFileSync(`${out}.bpmn`, 'utf8')).toBe(lib.bpmnXml);
      expect(lib.bpmnXml).not.toBe((await runPipeline(load(FIXTURE), OFF)).bpmnXml);
      const plain = join(dir, 'plain');
      const bare = spawnSync(process.execPath, ['bpmn/pipeline.js', join(fixturesDir, FIXTURE), plain], { encoding: 'utf8', cwd: scriptsDir });
      expect(bare.status).toBe(0);
      for (const ext of ['bpmn', 'svg']) expect(readFileSync(`${plain}.${ext}`, 'utf8')).toBe(readFileSync(`${out}.${ext}`, 'utf8'));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60000);

  test('MCP generate_bpmn with view "aligned-ports" (1.x) gives the aligned routes', async () => {
    const lib = await runPipeline(load(FIXTURE), { view: view() });
    const r = JSON.parse((await handleToolCall({ params: { name: 'generate_bpmn', arguments: { logicCore: load(FIXTURE), view: 'aligned-ports' } } })).content[0].text);
    expect(r.bpmnXml).toBe(lib.bpmnXml);
  });

  test('assertView refuses a non-boolean alignParticipantPorts', () => {
    expect(() => assertView({ view: 'x', version: '1.0', layout: { alignParticipantPorts: 'yes' } })).toThrow(ViewRejectedError);
  });
});

// ─── The view `centered-ports` ───────────────────────────────────────────────
// The way back from the command line: the view switches the key off, which gives the docking at
// the middle of the band that was the default before.
describe('the view centered-ports', () => {
  const view = () => loadNamedView('centered-ports');

  test('the shipped file switches the key off and nothing else', () => {
    expect(view()).toEqual({ view: 'centered-ports', version: '1.0',
      description: 'Message flows to or from a participant dock at the middle of its band.',
      layout: { alignParticipantPorts: false } });
  });

  test('with the view every flow docks at the band centre', async () => {
    const { coordMap } = await runPipeline(load(FIXTURE), { view: view() });
    const mid = centreX(coordMap.poolCoords.Pool_Customer);
    expect(coordMap.edgeCoords.mf_in[0].x).toBeCloseTo(mid, 6);
    expect(coordMap.edgeCoords.mf_ack.at(-1).x).toBeCloseTo(mid, 6);
    expect(coordMap.edgeCoords.mf_inv.at(-1).x).toBeCloseTo(mid, 6);
    expect(coordMap.edgeCoords.mf_ack).toHaveLength(4);
  });

  test.each(BYTE_FIXTURES)('%s: the view equals alignParticipantPorts: false, byte for byte, and differs from the default', async (f) => {
    const off = await runPipeline(load(f), OFF);
    const viewed = await runPipeline(load(f), { view: view() });
    expect(viewed.bpmnXml).toBe(off.bpmnXml);
    expect(viewed.svg).toBe(off.svg);
    expect(viewed.bpmnXml).not.toBe((await runPipeline(load(f))).bpmnXml);
  }, 60000);

  test('an explicit alignParticipantPorts: true beats the view', async () => {
    const r = await runPipeline(load(FIXTURE), { view: view(), alignParticipantPorts: true });
    expect(r.bpmnXml).toBe((await runPipeline(load(FIXTURE))).bpmnXml);
    expect(r.coordMap.edgeCoords.mf_ack).toHaveLength(2);
  });

  test('a format 2.0 model (no lanes, no assignments) docks at the centre too', async () => {
    const model = { ...load(FIXTURE), $schemaVersion: '2.0' };
    const r = await runPipeline(model, { view: view() });
    expect(r.coordMap.edgeCoords.mf_ack).toHaveLength(4);
    expect(r.coordMap.edgeCoords.mf_ack.at(-1).x).toBeCloseTo(centreX(r.coordMap.poolCoords.Pool_Customer), 6);
  });

  test('CLI --view=centered-ports writes the centre docking', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'centered-ports-'));
    try {
      const out = join(dir, 'out');
      const res = spawnSync(process.execPath, ['bpmn/pipeline.js', join(fixturesDir, FIXTURE), out, '--view=centered-ports'],
        { encoding: 'utf8', cwd: scriptsDir });
      expect(res.status).toBe(0);
      const off = await runPipeline(load(FIXTURE), OFF);
      expect(readFileSync(`${out}.bpmn`, 'utf8')).toBe(off.bpmnXml);
      expect(readFileSync(`${out}.svg`, 'utf8')).toBe(off.svg);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60000);

  test('MCP generate_bpmn with view "centered-ports" (1.x) gives the centre docking', async () => {
    const off = await runPipeline(load(FIXTURE), OFF);
    const r = JSON.parse((await handleToolCall({ params: { name: 'generate_bpmn', arguments: { logicCore: load(FIXTURE), view: 'centered-ports' } } })).content[0].text);
    expect(r.bpmnXml).toBe(off.bpmnXml);
  });
});
