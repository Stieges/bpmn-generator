/**
 * The workflow-net state search and its limit.
 *
 * `checkSoundness` explores the reachable markings breadth first and stops after `maxStates`
 * (default 10 000). A stopped search has not seen every transition fire, so "never fired" is no
 * finding: WF01 is reported only after a complete search, and a stopped one reports the INFO
 * `WF_LIMIT` instead. Deadlocks and unsafe places found before the stop are real and stay. The limit
 * is an API option (`workflowNet: { maxStates }`) of runRules, validateLogicCore, validateModel and
 * runPipeline, an integer from 1 000 to 2 000 000.
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach, jest } from '@jest/globals';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { spawnSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// The heap guard of the search looks at the heap of the whole process, and a Jest worker carries what
// the test files before this one left behind: on CI that stopped a search in
// bench/stage-acceptance.test.js, and the searches here are exposed in the same way. They see a fixed reading instead; the guard with the real one is tested in a process of
// its own ("with the shipped guard").
const v8 = await import('node:v8');
jest.unstable_mockModule('node:v8', () => ({ ...v8, getHeapStatistics: () => ({ ...v8.getHeapStatistics(), used_heap_size: 1 }) }));
const { checkWorkflowNetSoundness, bpmnToPN, checkSoundness } = await import('./workflow-net.js');
const { runRules } = await import('./rules.js');
const { validateLogicCore, validateModel } = await import('./validate.js');
const { runPipeline, workflowNetStopLines } = await import('./pipeline.js');
const { server, _resetRateLimit } = await import('../http-server.js');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const strictProfile = resolve(root, 'rules/strict-profile.json');
const wfOnly = { layers: { workflow_net: { enabled: true } } };
const LIMIT_MESSAGE = /^Workflow-net analysis stopped after (\d+) states: liveness \(WF01\) and reachability of the end \(WF03\) are not fully checked\.$/;

const rules = (issues) => issues.map((i) => i.rule);
const codes = (findings) => findings.map((f) => f.code);
const onlyStats = (result) => Object.values(result.stats)[0];

// ── Shapes (neutral library domain) ───────────────────────────────────────────────────────────

/** An AND block of `width` branches with `steps` tasks each: (steps + 1)^width markings inside. */
function andBlock(width, steps) {
  const nodes = [
    { id: 'start', type: 'startEvent', name: 'Loan requested' },
    { id: 'split', type: 'parallelGateway', name: '' },
  ];
  const edges = [{ id: 'flow-start-split', source: 'start', target: 'split' }];
  for (let b = 0; b < width; b++) {
    let prev = 'split';
    for (let s = 0; s < steps; s++) {
      const id = `item-a${b}-${s}`;
      nodes.push({ id, type: 'task', name: `Check medium ${b + 1}.${s + 1}` });
      edges.push({ id: `flow-${prev}-${id}`, source: prev, target: id });
      prev = id;
    }
    edges.push({ id: `flow-${prev}-join`, source: prev, target: 'join' });
  }
  nodes.push({ id: 'join', type: 'parallelGateway', name: '' }, { id: 'end', type: 'endEvent', name: 'Loan settled' });
  edges.push({ id: 'flow-join-end', source: 'join', target: 'end' });
  return { id: 'Process_Loan', name: 'Lend media', language: 'en', nodes, edges };
}

/**
 * The AND block 10 × 2 whose first branch may leave through an end event of its own: an XOR after
 * its first step, "no" (default) to "Loan refused". The end is reached while the other branches
 * still hold tokens (WF03 improper completion), a few markings into the search.
 */
function andBlockWithEscape() {
  const m = andBlock(10, 2);
  m.edges = m.edges.filter((e) => e.id !== 'flow-item-a0-0-item-a0-1');
  m.nodes.push(
    { id: 'gw-available', type: 'exclusiveGateway', name: 'Medium available?' },
    { id: 'end-refused', type: 'endEvent', name: 'Loan refused' },
  );
  m.edges.push(
    { id: 'flow-item-a0-0-gw-available', source: 'item-a0-0', target: 'gw-available' },
    { id: 'flow-gw-available-item-a0-1', source: 'gw-available', target: 'item-a0-1', label: 'yes' },
    { id: 'flow-gw-available-end-refused', source: 'gw-available', target: 'end-refused', label: 'no', isDefault: true },
  );
  return m;
}

/** The deadlock through an interrupting boundary event (S05): five markings in all. */
const boundaryDeadlock = () =>
  JSON.parse(readFileSync(resolve(root, 'tests/fixtures/stufen/ausleihe-randereignis-deadlock.json'), 'utf8'));

/**
 * Z, pooled: a wide stage of two route-before-work blocks (r0, r1), seven automatic steps (a0–a6)
 * and one fallback pair (f0), with one automatic stage before and after it, two collapsed partner
 * pools and a pair of message flows per task. Format 2.1, systems only, no assignments.
 */
function stageZPooled() {
  const nodes = [];
  const edges = [];
  const associations = [];
  const flow = (source, target, extra = {}) => edges.push({ id: `flow-${source}-${target}`, source, target, ...extra });
  const service = (id, name) => nodes.push({ id, type: 'serviceTask', name, system: 'sys-automation' });
  const user = (id, name) => nodes.push({ id, type: 'userTask', name, system: 'sys-desk' });
  const failure = (x) => nodes.push({
    id: `ev-fail-${x}`, type: 'boundaryEvent', name: 'Booking failed', marker: 'error', attachedTo: `item-${x}`,
  });
  const abortNote = (x) => {
    nodes.push({ id: `note-abort-item-${x}-manual`, type: 'textAnnotation', name: 'the desk may refuse it' });
    associations.push({ id: `assoc-note-abort-item-${x}-manual`, source: `item-${x}-manual`, target: `note-abort-item-${x}-manual` });
  };

  nodes.push({ id: 'start', type: 'startEvent', name: 'Loan requested' });
  service('item-n0', 'Record request');
  flow('start', 'item-n0');
  nodes.push({ id: 'gw-stage-2-split', type: 'parallelGateway', name: '' });
  flow('item-n0', 'gw-stage-2-split');

  for (const x of ['r0', 'r1']) {
    nodes.push({ id: `gw-route-${x}`, type: 'exclusiveGateway', name: `Book medium ${x} automatically?` });
    service(`item-${x}`, `Book medium ${x}`);
    failure(x);
    nodes.push({ id: `gw-route-${x}-merge`, type: 'exclusiveGateway', name: '' });
    user(`item-${x}-manual`, `Book medium ${x} by hand`);
    abortNote(x);
    nodes.push({ id: `gw-route-${x}-close`, type: 'exclusiveGateway', name: '' });
    flow('gw-stage-2-split', `gw-route-${x}`);
    flow(`gw-route-${x}`, `item-${x}`, { label: 'yes' });
    flow(`gw-route-${x}`, `gw-route-${x}-merge`, { label: 'no', isDefault: true });
    flow(`item-${x}`, `gw-route-${x}-close`);
    flow(`ev-fail-${x}`, `gw-route-${x}-merge`);
    flow(`gw-route-${x}-merge`, `item-${x}-manual`);
    flow(`item-${x}-manual`, `gw-route-${x}-close`);
    flow(`gw-route-${x}-close`, 'gw-stage-2-join');
  }
  for (let i = 0; i < 7; i++) {
    service(`item-a${i}`, `Check medium a${i}`);
    flow('gw-stage-2-split', `item-a${i}`);
    flow(`item-a${i}`, 'gw-stage-2-join');
  }
  service('item-f0', 'Record fee');
  failure('f0');
  user('item-f0-manual', 'Record fee by hand');
  nodes.push({ id: 'gw-fallback-f0-merge', type: 'exclusiveGateway', name: '' });
  flow('gw-stage-2-split', 'item-f0');
  flow('item-f0', 'gw-fallback-f0-merge');
  flow('ev-fail-f0', 'item-f0-manual');
  flow('item-f0-manual', 'gw-fallback-f0-merge');
  flow('gw-fallback-f0-merge', 'gw-stage-2-join');

  nodes.push({ id: 'gw-stage-2-join', type: 'parallelGateway', name: '' });
  service('item-n1', 'Send notice');
  flow('gw-stage-2-join', 'item-n1');
  nodes.push({ id: 'end', type: 'endEvent', name: 'Loan settled' });
  flow('item-n1', 'end');

  const messageFlows = [];
  for (const n of nodes) {
    const partner = n.type === 'serviceTask' ? 'partner-katalog' : n.type === 'userTask' ? 'partner-verbund' : null;
    if (!partner) continue;
    const channel = partner === 'partner-katalog' ? 'katalog' : 'verbund';
    messageFlows.push({ id: `msg-${channel}-out-${n.id}`, source: n.id, target: partner });
    messageFlows.push({ id: `msg-${channel}-in-${n.id}`, source: partner, target: n.id });
  }

  return {
    $schemaVersion: '2.1',
    language: 'en',
    systems: [{ id: 'sys-automation', name: 'Automatisierung' }, { id: 'sys-desk', name: 'Vorgangsbearbeitung' }],
    pools: [{ id: 'step-ausleihe', name: 'Ausleihe', nodes, edges }],
    collapsedPools: [{ id: 'partner-katalog', name: 'Katalogdienst' }, { id: 'partner-verbund', name: 'Verbundsystem' }],
    messageFlows,
    associations,
  };
}

// ── Task 2: no WF01 after a stopped search, the INFO WF_LIMIT ─────────────────────────────────

describe('a stopped search reports WF_LIMIT, not WF01', () => {
  test('AND block 10 × 2 with the default limit: no WF01, one WF_LIMIT INFO after 10000 states', () => {
    const result = checkWorkflowNetSoundness(andBlock(10, 2));
    expect(rules(result.issues)).not.toContain('WF01');
    const limit = result.issues.filter((i) => i.rule === 'WF_LIMIT');
    expect(limit).toHaveLength(1);
    expect(limit[0].severity).toBe('INFO');
    expect(limit[0].message).toMatch(LIMIT_MESSAGE);
    expect(limit[0].message).toContain('10000 states');
    expect(onlyStats(result).truncated).toBe(true);
  });

  test('a deadlock found before the stop stays (WF03), WF01 goes, WF_LIMIT is added', () => {
    // The search finds the first deadlock marking from 3 states on; it has 5 in all.
    const result = checkWorkflowNetSoundness(boundaryDeadlock(), { maxStates: 3 });
    expect(onlyStats(result).truncated).toBe(true);
    expect(result.issues.filter((i) => i.rule === 'WF03' && /^Deadlock state reachable/.test(i.message)).length).toBeGreaterThanOrEqual(1);
    expect(rules(result.issues)).not.toContain('WF01');
    expect(rules(result.issues).filter((r) => r === 'WF_LIMIT')).toHaveLength(1);
  });

  test('an improper completion found before the stop stays (WF03) beside WF_LIMIT', () => {
    const result = checkWorkflowNetSoundness(andBlockWithEscape());
    expect(onlyStats(result).truncated).toBe(true);
    expect(result.issues.filter((i) => i.rule === 'WF03' && /^Improper completion: sink reached but tokens remain/.test(i.message)).length)
      .toBeGreaterThanOrEqual(1);
    expect(rules(result.issues)).not.toContain('WF01');
    expect(rules(result.issues).filter((r) => r === 'WF_LIMIT')).toHaveLength(1);
  });

  test('stats.stopReason: "states" at the limit, null after a complete search', () => {
    expect(onlyStats(checkWorkflowNetSoundness(andBlock(10, 2))).stopReason).toBe('states');
    expect(onlyStats(checkWorkflowNetSoundness(boundaryDeadlock())).stopReason).toBeNull();
  });

  test('stats.deadTransitions is null after a stopped search, a count after a complete one', () => {
    expect(onlyStats(checkWorkflowNetSoundness(andBlock(10, 2))).deadTransitions).toBeNull();
    expect(onlyStats(checkWorkflowNetSoundness(boundaryDeadlock(), { maxStates: 3 })).deadTransitions).toBeNull();
    expect(onlyStats(checkWorkflowNetSoundness(boundaryDeadlock())).deadTransitions).toBe(2);
    expect(onlyStats(checkWorkflowNetSoundness(andBlock(3, 2))).deadTransitions).toBe(0);
  });

  test('a search stopped before the deadlock: no WF01, no WF03, one WF_LIMIT', () => {
    const result = checkWorkflowNetSoundness(boundaryDeadlock(), { maxStates: 2 });
    expect(onlyStats(result).truncated).toBe(true);
    expect(rules(result.issues)).toEqual(['WF_LIMIT']);
  });

  test('the same shape searched completely: WF01 and WF03 as before, no WF_LIMIT', () => {
    const result = checkWorkflowNetSoundness(boundaryDeadlock());
    expect(onlyStats(result).truncated).toBe(false);
    expect(rules(result.issues)).toEqual(['WF01', 'WF03', 'WF03', 'WF03']);
    expect(result.issues[0].message).toBe('Dead transition(s) never fire: "Reservation complete?" (join), "Reservation settled" (end)');
  });

  test('an exactly exhausted limit is a complete search', () => {
    const result = checkWorkflowNetSoundness(boundaryDeadlock(), { maxStates: 5 });
    expect(onlyStats(result).truncated).toBe(false);
    expect(rules(result.issues)).toContain('WF01');
    expect(rules(result.issues)).not.toContain('WF_LIMIT');
  });

  test('a pooled model prefixes the WF_LIMIT message with the pool, as every WF finding', () => {
    const result = checkWorkflowNetSoundness({ pools: [{ ...andBlock(10, 2), id: 'Pool_Loan', name: 'Loan desk' }] });
    const limit = result.issues.filter((i) => i.rule === 'WF_LIMIT');
    expect(limit).toHaveLength(1);
    expect(limit[0].message.startsWith('[Loan desk] Workflow-net analysis stopped after 10000 states')).toBe(true);
    expect(limit[0].process).toBe('Pool_Loan');
  });

  test('runRules: WF_LIMIT has no catalogue entry and keeps INFO; with findings it carries its code', () => {
    const result = runRules(andBlock(10, 2), wfOnly, undefined, { withFindings: true });
    expect(result.warnings.filter((w) => w.startsWith('Dead transition'))).toEqual([]);
    expect(result.infos.filter((m) => LIMIT_MESSAGE.test(m))).toHaveLength(1);
    expect(result.findings.filter((f) => f.code === 'WF_LIMIT')).toEqual([
      { code: 'WF_LIMIT', severity: 'INFO', message: expect.stringMatching(LIMIT_MESSAGE) },
    ]);
    expect(result.metrics.workflowNet.Process_Loan.truncated).toBe(true);
  });
});

describe('the heap guard of the search', () => {
  // The guard reads v8.getHeapStatistics() every 4096 markings and stops at 70 % of the heap limit.
  // The test-only options make it fire deterministically: a share of 0 is passed at the first check.
  const memoryStop = /^Workflow-net analysis stopped after (\d+) states \(memory limit\): liveness \(WF01\) and reachability of the end \(WF03\) are not fully checked\.$/;

  test('a memory stop is a stop like the state limit: truncated, no WF01, WF_LIMIT with the reason', () => {
    const result = checkWorkflowNetSoundness(andBlock(10, 2), { heapCheckEvery: 100, heapLimitRatio: 0 });
    const stats = onlyStats(result);
    expect(stats).toMatchObject({ truncated: true, stopReason: 'memory', statesExplored: 100, deadTransitions: null, sinkReached: false });
    expect(rules(result.issues)).toEqual(['WF_LIMIT']);
    expect(result.issues[0]).toMatchObject({ severity: 'INFO', message: expect.stringMatching(memoryStop) });
    expect(result.issues[0].message).toContain('after 100 states (memory limit)');
  });

  test('a deadlock found before a memory stop stays', () => {
    const result = checkWorkflowNetSoundness(boundaryDeadlock(), { heapCheckEvery: 3, heapLimitRatio: 0 });
    expect(onlyStats(result)).toMatchObject({ truncated: true, stopReason: 'memory', statesExplored: 3 });
    expect(result.issues.filter((i) => i.rule === 'WF03' && /^Deadlock state reachable/.test(i.message)).length).toBeGreaterThanOrEqual(1);
    expect(rules(result.issues)).not.toContain('WF01');
    expect(result.issues.filter((i) => i.rule === 'WF_LIMIT').map((i) => i.message)).toEqual([expect.stringMatching(memoryStop)]);
  });

  test('a search that ends before the first check is complete, whatever the share', () => {
    const result = checkWorkflowNetSoundness(boundaryDeadlock(), { heapCheckEvery: 4096, heapLimitRatio: 0 });
    expect(onlyStats(result)).toMatchObject({ truncated: false, stopReason: null, deadTransitions: 2 });
  });

  /** The search of the AND block 10 × 2 in a process of its own, with `ballastMB` of live heap beside it. */
  const searchAlone = (ballastMB) => {
    const code = `
      const { checkWorkflowNetSoundness } = await import(${JSON.stringify(new URL('./workflow-net.js', import.meta.url).href)});
      const ballast = Array.from({ length: ${ballastMB} }, () => new Array(131072).fill(0.5));
      const { stats } = checkWorkflowNetSoundness(${JSON.stringify(andBlock(10, 2))}, { maxStates: 200000 });
      console.log(JSON.stringify({ ...Object.values(stats)[0], ballast: ballast.length }));`;
    const run = spawnSync(process.execPath, ['--max-old-space-size=1024', '--max-semi-space-size=1', '--input-type=module', '-e', code], { encoding: 'utf8', timeout: 50_000 });
    expect({ status: run.status, signal: run.signal, stderr: run.stderr }).toEqual({ status: 0, signal: null, stderr: '' });
    return JSON.parse(run.stdout);
  };

  test('with the shipped guard a complete search of 59 053 markings is not stopped', () => {
    expect(searchAlone(0)).toMatchObject({ truncated: false, stopReason: null, statesExplored: 59053 });
  }, 60_000);

  test('the shipped guard counts the heap of the whole process: it stops at the first check beside a full one', () => {
    expect(searchAlone(850)).toMatchObject({ truncated: true, stopReason: 'memory', statesExplored: 4096 });
  }, 60_000);

  test('the CLI line names the reason', () => {
    const validation = { metrics: { workflowNet: {
      'step-ausleihe': { truncated: true, stopReason: 'memory', statesExplored: 8192 },
      'step-rueckgabe': { truncated: true, stopReason: 'states', statesExplored: 10000 },
      'step-mahnung': { truncated: false, stopReason: null, statesExplored: 12 },
    } } };
    expect(workflowNetStopLines(validation)).toEqual([
      'ℹ [step-ausleihe] workflow-net check stopped after 8192 states (memory limit): WF01/WF03 not fully checked',
      'ℹ [step-rueckgabe] workflow-net check stopped after 10000 states: WF01/WF03 not fully checked',
    ]);
    expect(workflowNetStopLines({ metrics: {} })).toEqual([]);
  });
});

describe('the queue of the search', () => {
  // Pinned on v4.0.0 (Array#shift queue): the head index must give the very same search.
  const PINNED_10x2 = {
    statesExplored: 59053, truncated: false, stopReason: null, places: 34, transitions: 24, arcs: 66, firedTransitions: 24,
    deadTransitions: 0, maxTokens: 1, deadlockStates: 0, sinkReached: true, orGateways: 0, skipped: 0, approximations: 0,
  };

  test('AND block 10 × 2 with maxStates 200000: the same stats as before', () => {
    const result = checkWorkflowNetSoundness(andBlock(10, 2), { maxStates: 200_000 });
    expect(onlyStats(result)).toEqual(PINNED_10x2);
    expect(result.issues).toEqual([]);
  }, 30_000);

  test('compacting the processed head of the queue changes nothing', () => {
    // The threshold is 65 536 processed markings; a small one makes the compaction run many times.
    // `queueCompactions` (present only with the test option) proves it ran.
    const without = ({ issues, stats: { queueCompactions, ...stats } }) => ({ issues, stats });
    const shapes = [andBlock(6, 2), boundaryDeadlock(), { pools: [boundaryDeadlock(), { ...andBlock(5, 3), id: 'P2' }] }];
    let runsThatCompacted = 0;
    for (const lc of shapes) {
      for (const proc of lc.pools ?? [lc]) {
        const pn = () => bpmnToPN(proc);
        const plain = checkSoundness(pn());
        expect(plain.stats).not.toHaveProperty('queueCompactions');
        for (const at of [1, 2, 7, 64]) {
          const compacted = checkSoundness(pn(), { queueCompactionAt: at });
          expect(without(compacted)).toEqual(plain);
          if (compacted.stats.queueCompactions > 0) runsThatCompacted++;
        }
        for (const maxStates of [3, 50, 400]) {
          const stopped = checkSoundness(pn(), { maxStates });
          const compacted = checkSoundness(pn(), { maxStates, queueCompactionAt: 2 });
          expect(without(compacted)).toEqual(stopped);
          if (compacted.stats.queueCompactions > 0) runsThatCompacted++;
        }
      }
    }
    // The large shapes compact in every run; the five-marking deadlock shape only at the small thresholds.
    expect(runsThatCompacted).toBeGreaterThanOrEqual(14);
    const wide = checkSoundness(bpmnToPN(andBlock(6, 2)), { queueCompactionAt: 64 });
    expect(wide.stats.queueCompactions).toBeGreaterThan(5);
  });
});

// ── Task 3: the limit as an API option ────────────────────────────────────────────────────────

describe('workflowNet.maxStates as an API option', () => {
  test('validateLogicCore with maxStates 200000: no WF finding, the search is complete', () => {
    const result = validateLogicCore(andBlock(10, 2), wfOnly, { withFindings: true, workflowNet: { maxStates: 200_000 } });
    expect(codes(result.findings).filter((c) => c.startsWith('WF'))).toEqual([]);
    expect(result.metrics.workflowNet.Process_Loan).toMatchObject({ truncated: false, statesExplored: 59053 });
  }, 30_000);

  test('validateModel passes the option for a 1.x model too', () => {
    const result = validateModel(andBlock(8, 2), wfOnly, { workflowNet: { maxStates: 10_000 } });
    expect(result.metrics.workflowNet.Process_Loan).toMatchObject({ truncated: false, statesExplored: 6565 });
    const stopped = validateModel(andBlock(8, 2), wfOnly, { workflowNet: { maxStates: 1000 } });
    expect(stopped.metrics.workflowNet.Process_Loan).toMatchObject({ truncated: true, statesExplored: 1000 });
  });

  test('Z pooled, strict profile, maxStates 50000: no WF finding, 40966 states, under 10 s', () => {
    const t0 = Date.now();
    const result = validateModel(stageZPooled(), strictProfile, { workflowNet: { maxStates: 50_000 } });
    const ms = Date.now() - t0;
    expect(result.findings.filter((f) => f.code.startsWith('C') && f.severity === 'ERROR')).toEqual([]);
    expect(codes(result.findings).filter((c) => c.startsWith('WF'))).toEqual([]);
    expect(result.metrics.workflowNet['step-ausleihe']).toMatchObject({ truncated: false, statesExplored: 40966, sinkReached: true });
    expect(ms).toBeLessThan(10_000);
  }, 30_000);

  test('Z pooled, strict profile, default limit: WF_LIMIT instead of a false WF01', () => {
    const result = validateModel(stageZPooled(), strictProfile);
    const wf = result.findings.filter((f) => f.code.startsWith('WF'));
    expect(wf).toEqual([{ code: 'WF_LIMIT', severity: 'INFO', message: expect.stringMatching(/^\[Ausleihe\] Workflow-net analysis stopped after 10000 states/) }]);
  });

  test('runPipeline passes the option to the rules', async () => {
    const result = await runPipeline(andBlock(9, 2), { ruleProfile: wfOnly, workflowNet: { maxStates: 30_000 } });
    expect(result.validation.metrics.workflowNet.Process_Loan).toMatchObject({ truncated: false, statesExplored: 19687 });
  }, 60_000);

  test('runPipeline with a format 2.x model: Z pooled with maxStates 50000 is searched completely', async () => {
    const result = await runPipeline(stageZPooled(), { ruleProfile: wfOnly, workflowNet: { maxStates: 50_000 } });
    expect(result.bpmnXml).not.toBeNull();
    expect(result.validation.metrics.workflowNet['step-ausleihe']).toMatchObject({ truncated: false, statesExplored: 40966, deadTransitions: 0 });
    expect(codes(result.validation.findings).filter((c) => c.startsWith('WF'))).toEqual([]);
  }, 60_000);

  const BAD = [
    ['999', { maxStates: 999 }, RangeError],
    ['2000001', { maxStates: 2_000_001 }, RangeError],
    ["'5000'", { maxStates: '5000' }, TypeError],
    ['2.5', { maxStates: 2.5 }, TypeError],
    ['NaN', { maxStates: NaN }, TypeError],
    ['an unknown key', { maxstates: 5000 }, TypeError],
    ['not an object', 5000, TypeError],
    ['an array', [5000], TypeError],
    ['a BigInt', { maxStates: 5000n }, TypeError],
  ];
  test.each(BAD)('maxStates %s throws on every surface', async (_label, workflowNet, ErrorType) => {
    const lc = boundaryDeadlock();
    expect(() => runRules(lc, wfOnly, undefined, { workflowNet })).toThrow(ErrorType);
    expect(() => validateLogicCore(lc, wfOnly, { workflowNet })).toThrow(ErrorType);
    expect(() => validateModel(lc, wfOnly, { workflowNet })).toThrow(ErrorType);
    await expect(runPipeline(lc, { workflowNet })).rejects.toThrow(ErrorType);
  });

  test.each([
    ['the lower bound', { maxStates: 1000 }],
    ['the upper bound', { maxStates: 2_000_000 }],
    ['an empty object', {}],
    ['null (not given)', null],
  ])('%s is accepted on every surface', async (_label, workflowNet) => {
    // The S05 deadlock blocks the pipeline before any layout, so the runPipeline call is cheap.
    const lc = boundaryDeadlock();
    expect(() => runRules(lc, wfOnly, undefined, { workflowNet })).not.toThrow();
    expect(() => validateLogicCore(lc, wfOnly, { workflowNet })).not.toThrow();
    expect(() => validateModel(lc, wfOnly, { workflowNet })).not.toThrow();
    const result = await runPipeline(lc, { ruleProfile: wfOnly, workflowNet });
    expect(result.bpmnXml).toBeNull();
    expect(result.validation.metrics.workflowNet.Process_Loan_Boundary_Deadlock.truncated).toBe(false);
  });

  test('a BigInt gets a readable message', () => {
    expect(() => validateLogicCore(boundaryDeadlock(), wfOnly, { workflowNet: { maxStates: 5000n } }))
      .toThrow('workflowNet.maxStates must be an integer (a number), got 5000n (a BigInt)');
  });

  test('runPipeline checks the option before it reads the view', async () => {
    await expect(runPipeline(boundaryDeadlock(), { view: '/nonexistent/view.json', workflowNet: { maxStates: 1 } }))
      .rejects.toThrow(RangeError);
  });

  test('the option is checked even when the workflow-net layer is off', () => {
    expect(() => runRules(boundaryDeadlock(), null, undefined, { workflowNet: { maxStates: 1 } })).toThrow(RangeError);
  });
});

// ── /validate gives WF_LIMIT as a schema-conformant finding ───────────────────────────────────

describe('POST /api/v1/validate with a stopped search', () => {
  let baseUrl;
  beforeAll(async () => {
    server.keepAliveTimeout = 120_000;
    await new Promise((done) => server.listen(0, done));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => {
    await new Promise((done) => server.close(done));
  });
  beforeEach(() => _resetRateLimit());

  test('the WF_LIMIT finding fits ValidateResponse', async () => {
    const res = await fetch(`${baseUrl}/api/v1/validate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ logicCore: stageZPooled(), ruleProfile: wfOnly }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.validation.findings.filter((f) => f.code.startsWith('WF'))).toEqual([
      { code: 'WF_LIMIT', severity: 'INFO', message: expect.stringMatching(/^\[Ausleihe\] Workflow-net analysis stopped after 10000 states/) },
    ]);
    const require = createRequire(import.meta.url);
    const Ajv2020 = require('ajv/dist/2020.js').default;
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    require('ajv-formats').default(ajv);
    const api = JSON.parse(readFileSync(resolve(root, 'references/api-schema.json'), 'utf8'));
    ajv.addSchema(api, api.$id);
    const validate = ajv.getSchema(`${api.$id}#/$defs/ValidateResponse`);
    expect(validate(data)).toBe(true);
  }, 30_000);
});

// ── The CLI says when the search stopped ──────────────────────────────────────────────────────

describe('CLI: a stopped workflow-net search is printed, never fatal', () => {
  const PIPELINE = resolve(root, 'scripts/bpmn/pipeline.js');

  test('Z pooled under a strict view: exit 0 with --strict, one info line naming the process', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-limit-'));
    try {
      const input = join(dir, 'z.json');
      const view = join(dir, 'wf-view.json');
      writeFileSync(input, JSON.stringify(stageZPooled()));
      writeFileSync(view, JSON.stringify({ view: 'wf-check', version: '1.0', ruleProfile: 'strict' }));
      const res = spawnSync(process.execPath, [PIPELINE, input, join(dir, 'z'), '--strict', '--view', view], { encoding: 'utf8' });
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('ℹ [step-ausleihe] workflow-net check stopped after 10000 states: WF01/WF03 not fully checked\n');
      expect(res.stdout.match(/workflow-net check stopped/g)).toHaveLength(1);
      expect(res.stderr).not.toContain('Dead transition');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  test('without the workflow-net layer there is no such line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-limit-'));
    try {
      const input = join(dir, 'loan.json');
      writeFileSync(input, JSON.stringify(andBlock(3, 1)));
      const res = spawnSync(process.execPath, [PIPELINE, input, join(dir, 'loan')], { encoding: 'utf8' });
      expect(res.status).toBe(0);
      expect(res.stdout).not.toContain('workflow-net check stopped');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
