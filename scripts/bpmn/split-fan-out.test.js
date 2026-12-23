import { describe, test, expect } from '@jest/globals';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { reclipStuckEnds, repairRemainingFlowDefects, reclipOptionsFor } from './edge-simplify.js';
import { sequenceFlowDefects } from './di-check.js';
import { runPipeline } from './pipeline.js';
import { buildStage } from '../../tests/support/stage-builder.mjs';

// The split of a very wide stage: ELK spreads its flows over a box taller than the diamond, the lowest
// one starts below it, and the clip to the tip leaves it running along the lower side (DI08). In a
// stage this wide the search grid of the repair passes exceeds the usual limit, so
// repairRemainingFlowDefects searches again with a larger one when the usual one gives nothing.

const P = (x, y) => ({ x, y });
const flowFindings = (diagnostics) => diagnostics.issues.filter((i) => ['DI08', 'DI09', 'DI11'].includes(i.code)).map((i) => `${i.code}:${i.elements.join('>')}`);

describe('the split of a very wide stage, in the pipeline', () => {
  const generate = async (shape) => {
    const { model, catalog } = buildStage({ ...shape, variant: 'P' });
    return runPipeline(model, { catalog });
  };

  test('ten routes and an automatic step: no flow starts along the split', async () => {
    const { diagnostics } = await generate({ routes: 10, autos: 1 });
    expect(flowFindings(diagnostics)).toEqual([]);
  }, 120000);

  test('with a fallback pair as well: neither at the split nor at the join', async () => {
    const { diagnostics } = await generate({ routes: 10, autos: 1, fallbacks: 1 });
    expect(flowFindings(diagnostics)).toEqual([]);
  }, 120000);
});

describe('the grid limit of the repair passes', () => {
  // A gateway and its target with small tasks on the diagonal between them, each adding four lines to
  // the search grid. The flow leaves along the lower right side of the diamond (DI08).
  const field = (count) => {
    const tasks = Array.from({ length: count }, (_, i) => ({ id: `t${i}`, type: 'task' }));
    const nodes = [{ id: 'gw', type: 'parallelGateway' }, { id: 'target', type: 'task' }, ...tasks];
    const coords = { gw: { x: 0, y: 0, w: 50, h: 50 }, target: { x: 2000, y: 1500, w: 100, h: 80 } };
    tasks.forEach((t, i) => { coords[t.id] = { x: 100 + i * 50, y: 65 + i * 40, w: 20, h: 20 }; });
    const edges = [{ id: 'stuck', source: 'gw', target: 'target' }];
    const edgeCoords = { stuck: [P(25, 50), P(2050, 50), P(2050, 1500)] };
    return { lc: { nodes, edges }, coords, edges, edgeCoords, opts: reclipOptionsFor(nodes) };
  };
  const defectsOf = ({ lc, coords }, edgeCoords) => sequenceFlowDefects(lc, { coords, edgeCoords });
  const repair = (f, extra = {}) => repairRemainingFlowDefects(f.edgeCoords, f.coords, f.edges, new Set(),
    { ...f.opts, defects: defectsOf(f, f.edgeCoords), ...extra });

  test('the last search goes beyond the limit when nothing was found within it', () => {
    const f = field(35);
    expect(defectsOf(f, f.edgeCoords)).toEqual(new Map([['stuck', new Set(['DI08'])]]));
    // the first search gives up on this grid, with the usual limit
    expect(reclipStuckEnds(f.edgeCoords, f.coords, f.edges, new Set(), { ...f.opts, foreignShapes: true })).toBe(f.edgeCoords);
    expect(defectsOf(f, repair(f))).toEqual(new Map());
  });

  test.each([undefined, null])('a limit of %s is the default one, here too', (maxGridPoints) => {
    const f = field(35);
    expect(defectsOf(f, repair(f, { maxGridPoints }))).toEqual(new Map());
  });

  test('it stays bounded: beyond four times the limit the route is kept', () => {
    const f = field(35);
    expect(repair(f, { maxGridPoints: 1000 })).toBe(f.edgeCoords);
  });

  test('reclipStuckEnds takes the limit it is given', () => {
    const f = field(35);
    const after = reclipStuckEnds(f.edgeCoords, f.coords, f.edges, new Set(), { ...f.opts, foreignShapes: true, maxGridPoints: 16000 });
    expect(defectsOf(f, after)).toEqual(new Map());
  });

  // The lines of twelve far shapes lie just within reach of a route from the left tip, so only its grid
  // exceeds a limit of 200 points; `fence` crosses every way out of the other three tips.
  test('a route found within the limit is taken, even if the larger grid has a better one', () => {
    const far = Array.from({ length: 12 }, (_, i) => ({ id: `far${i}`, type: 'task' }));
    const nodes = [{ id: 'gw', type: 'parallelGateway' }, ...['target', 'f1', 'f2'].map((id) => ({ id, type: 'task' })), ...far];
    const coords = {
      gw: { x: 0, y: 0, w: 50, h: 50 }, target: { x: 400, y: 600, w: 100, h: 80 },
      f1: { x: 3000, y: 0, w: 100, h: 80 }, f2: { x: 3000, y: 200, w: 100, h: 80 },
    };
    far.forEach((t, i) => { coords[t.id] = { x: -182 + 3 * i, y: -3000 - 50 * i, w: 20, h: 20 }; });
    const edges = [{ id: 'stuck', source: 'gw', target: 'target' }, { id: 'fence', source: 'f1', target: 'f2' }];
    const edgeCoords = { stuck: [P(25, 0), P(450, 0), P(450, 600)], fence: [P(12, -8), P(58, -8), P(58, 58), P(12, 58)] };
    const f = { lc: { nodes, edges }, coords, edges, edgeCoords, opts: reclipOptionsFor(nodes) };
    expect(repair(f, { maxGridPoints: 800 }).stuck[0]).toEqual(P(0, 25));
    expect(repair(f, { maxGridPoints: 200 }).stuck[0]).toEqual(P(25, 50));
  });

  // With a limit no grid fits in, a flow that only the last search clears keeps its finding.
  test('layout.orthogonalRouterMaxGridPoints reaches the last search', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'grid-limit-'));
    try {
      const cfg = join(dir, 'config.json');
      writeFileSync(cfg, JSON.stringify({ layout: { orthogonalRouterMaxGridPoints: 1 } }));
      const script = `
        import { runPipeline } from ${JSON.stringify(new URL('./pipeline.js', import.meta.url).href)};
        import { buildStage } from ${JSON.stringify(new URL('../../tests/support/stage-builder.mjs', import.meta.url).href)};
        const { model, catalog, baselineView } = buildStage({ autos: 1, fallbacks: 1, neighbours: true, variant: 'S' });
        model.nodes.push({ id: 'note', type: 'textAnnotation', name: 'binding pending' });
        model.associations = [{ id: 'assoc', source: 'note', target: 'item-f0' }];
        const { diagnostics } = await runPipeline(model, { catalog, view: baselineView });
        process.stdout.write('\\n@@' + JSON.stringify(diagnostics.issues.map((i) => i.code)));`;
      const codes = async (env) => {
        const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script],
          { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, ...env } });
        return JSON.parse(stdout.slice(stdout.lastIndexOf('@@') + 2));
      };
      expect(await codes({})).toEqual([]);
      expect(await codes({ BPMN_CONFIG: cfg })).toEqual(['DI08']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});
