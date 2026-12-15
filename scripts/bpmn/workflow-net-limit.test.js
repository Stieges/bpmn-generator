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

import { describe, test, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

import { checkWorkflowNetSoundness, bpmnToPN, checkSoundness } from './workflow-net.js';
import { runRules } from './rules.js';
import { validateLogicCore, validateModel } from './validate.js';
import { runPipeline } from './pipeline.js';
import { server, _resetRateLimit } from '../http-server.js';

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

describe('the queue of the search', () => {
  // Pinned on v4.0.0 (Array#shift queue): the head index must give the very same search.
  const PINNED_10x2 = {
    statesExplored: 59053, truncated: false, places: 34, transitions: 24, arcs: 66, firedTransitions: 24,
    deadTransitions: 0, maxTokens: 1, deadlockStates: 0, sinkReached: true, orGateways: 0, skipped: 0, approximations: 0,
  };

  test('AND block 10 × 2 with maxStates 200000: the same stats as before', () => {
    const result = checkWorkflowNetSoundness(andBlock(10, 2), { maxStates: 200_000 });
    expect(onlyStats(result)).toEqual(PINNED_10x2);
    expect(result.issues).toEqual([]);
  }, 30_000);

  test('compacting the processed head of the queue changes nothing', () => {
    // The threshold is 65 536 processed markings; a small one makes the compaction run many times.
    const shapes = [andBlock(6, 2), boundaryDeadlock(), { pools: [boundaryDeadlock(), { ...andBlock(5, 3), id: 'P2' }] }];
    for (const lc of shapes) {
      for (const proc of lc.pools ?? [lc]) {
        const pn = () => bpmnToPN(proc);
        const plain = checkSoundness(pn());
        for (const at of [1, 2, 7, 64]) {
          expect(checkSoundness(pn(), { queueCompactionAt: at })).toEqual(plain);
        }
        for (const maxStates of [3, 50, 400]) {
          const stopped = checkSoundness(pn(), { maxStates });
          expect(checkSoundness(pn(), { maxStates, queueCompactionAt: 2 })).toEqual(stopped);
        }
      }
    }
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

  const BAD = [
    ['999', { maxStates: 999 }, RangeError],
    ['2000001', { maxStates: 2_000_001 }, RangeError],
    ["'5000'", { maxStates: '5000' }, TypeError],
    ['2.5', { maxStates: 2.5 }, TypeError],
    ['NaN', { maxStates: NaN }, TypeError],
    ['an unknown key', { maxstates: 5000 }, TypeError],
    ['not an object', 5000, TypeError],
    ['an array', [5000], TypeError],
  ];
  test.each(BAD)('maxStates %s throws on every surface', async (_label, workflowNet, ErrorType) => {
    const lc = boundaryDeadlock();
    expect(() => runRules(lc, wfOnly, undefined, { workflowNet })).toThrow(ErrorType);
    expect(() => validateLogicCore(lc, wfOnly, { workflowNet })).toThrow(ErrorType);
    expect(() => validateModel(lc, wfOnly, { workflowNet })).toThrow(ErrorType);
    await expect(runPipeline(lc, { workflowNet })).rejects.toThrow(ErrorType);
  });

  test('the bounds themselves are accepted, and so is an empty object', () => {
    const lc = boundaryDeadlock();
    for (const workflowNet of [{}, { maxStates: 1000 }, { maxStates: 2_000_000 }]) {
      expect(() => validateLogicCore(lc, wfOnly, { workflowNet })).not.toThrow();
    }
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
