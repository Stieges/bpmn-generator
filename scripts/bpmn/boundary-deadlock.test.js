/**
 * S05 — boundary events as splits of their host.
 *
 * The token that would have enabled the host enables an interrupting boundary event instead, so the
 * normal exit of the host and the path of the event are mutually exclusive. When both feed one
 * AND-join, the join never receives all its tokens. Several outgoing flows of one activity or event
 * start together (an implicit AND fork) and form ONE branch, not one branch per flow. A
 * non-interrupting event is a branch that may or may not have fired.
 */

import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

import { validateLogicCore } from './validate.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const strictProfile = resolve(root, 'rules/strict-profile.json');

const model = (nodes, edges) => ({ id: 'Process_Boundary', name: 'Reserve medium', language: 'en', nodes, edges });
const findings = (m, profile = null) => validateLogicCore(m, profile, { withFindings: true });
const s05 = (m) => findings(m).findings.filter((f) => f.code === 'S05');
const wfCodes = (r) => r.findings.map((f) => f.code).filter((c) => c.startsWith('WF'));

const start = { id: 's', type: 'startEvent', name: 'Reservation requested' };
const end = { id: 'e', type: 'endEvent', name: 'Reservation settled' };
const host = { id: 't1', type: 'serviceTask', name: 'Reserve medium' };
const boundary = (extra = {}) => ({
  id: 'b', type: 'boundaryEvent', name: 'Medium unavailable', marker: 'error', attachedTo: 't1', ...extra,
});
const andJoin = { id: 'j', type: 'parallelGateway', name: 'Reservation complete?' };
const task = (id, name) => ({ id, type: 'task', name });
const flows = (...pairs) => pairs.map(([source, target], i) => ({ id: `f${i + 1}`, source, target }));

describe('S05 with an interrupting boundary event', () => {
  test('host and event path feeding one AND-join → one S05 error', () => {
    const m = model(
      [start, host, boundary(), task('t2', 'Search replacement'), andJoin, end],
      flows(['s', 't1'], ['t1', 'j'], ['b', 't2'], ['t2', 'j'], ['j', 'e']),
    );
    const found = s05(m);
    expect(found).toHaveLength(1);
    expect(found[0].severity).toBe('ERROR');
    expect(found[0].message).toContain('interrupting boundary event "b" on "t1"');
    expect(found[0].message).toContain('AND-join "j"');
  });

  test('the fixture of the same shape is rejected', () => {
    const m = JSON.parse(readFileSync(resolve(root, 'tests/fixtures/stufen/ausleihe-randereignis-deadlock.json'), 'utf8'));
    const found = s05(m);
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain('interrupting boundary event "ev-fail" on "reserve"');
  });

  test('host and event path merged by an XOR before the AND block → no S05', () => {
    const m = model(
      [
        start, host, boundary(), task('t2', 'Search replacement'),
        { id: 'x', type: 'exclusiveGateway', name: 'Continue?' },
        { id: 'fork', type: 'parallelGateway', name: 'Start checks' },
        task('a', 'Check medium'), task('c', 'Check fee'), andJoin, end,
      ],
      flows(['s', 't1'], ['t1', 'x'], ['b', 't2'], ['t2', 'x'], ['x', 'fork'], ['fork', 'a'], ['fork', 'c'],
        ['a', 'j'], ['c', 'j'], ['j', 'e']),
    );
    expect(s05(m)).toHaveLength(0);
  });

  test('two interrupting events on one host, both into the join → one S05, witness from the host branch', () => {
    const m = model(
      [
        start, host, boundary(),
        { id: 'b2', type: 'boundaryEvent', name: 'Medium lost', marker: 'error', attachedTo: 't1' },
        task('t2', 'Search replacement'), task('t3', 'Record loss'), andJoin, end,
      ],
      flows(['s', 't1'], ['t1', 'j'], ['b', 't2'], ['t2', 'j'], ['b2', 't3'], ['t3', 'j'], ['j', 'e']),
    );
    const found = s05(m);
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain('the normal exit of "t1"');
  });

  test('the host is the witness: the message names the event that supplies the starved flow', () => {
    // b1 (timer) ends the process; b2 (error) is the one that feeds the join.
    const m = model(
      [
        start, host,
        boundary({ id: 'b1', marker: 'timer', name: 'Deadline passed' }),
        boundary({ id: 'b2', name: 'Medium lost' }),
        task('t3', 'Record loss'),
        { id: 'e2', type: 'endEvent', name: 'Reservation withdrawn' },
        andJoin, end,
      ],
      flows(['s', 't1'], ['t1', 'j'], ['b1', 'e2'], ['b2', 't3'], ['t3', 'j'], ['j', 'e']),
    );
    const found = s05(m);
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain('boundary event "b2" on "t1"');
    expect(found[0].message).not.toContain('"b1"');
  });

  test('the event is the witness: the message names its path', () => {
    const m = model(
      [start, host, boundary(), task('a', 'Check medium'), task('c', 'Check fee'), andJoin, end],
      flows(['s', 't1'], ['t1', 'a'], ['t1', 'c'], ['a', 'j'], ['c', 'j'], ['j', 'e'], ['b', 'a']),
    );
    // f2: t1→a, f3: t1→c, f4: a→j, f5: c→j, f6: j→e, f7: b→a
    const found = s05(m);
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain('its path "f7" → "a" supplies incoming flow "f4" but never "f5"');
  });

  test('event inside an AND block feeding a third join input through an XOR split → reported', () => {
    const m = model(
      [
        start, { id: 'fork', type: 'parallelGateway', name: 'Start checks' },
        host, boundary(), task('t2', 'Check fee'), task('t4', 'Notify member'),
        { id: 'x', type: 'exclusiveGateway', name: 'Notify?' },
        task('t5', 'Record note'), andJoin, end,
      ],
      flows(['s', 'fork'], ['fork', 't1'], ['fork', 't2'], ['t1', 'j'], ['t2', 'j'], ['b', 'x'],
        ['x', 't4'], ['x', 't5'], ['t4', 'j'], ['t5', 'j'], ['j', 'e']),
    );
    expect(s05(m).length).toBeGreaterThanOrEqual(1);
  });

  test('boundary event on an expanded subProcess → reported', () => {
    const sub = {
      id: 'sub', type: 'subProcess', name: 'Handle reservation', isExpanded: true,
      nodes: [
        { id: 'sub-s', type: 'startEvent', name: 'Handling started' },
        task('sub-t', 'Reserve medium'),
        { id: 'sub-e', type: 'endEvent', name: 'Handling done' },
      ],
      edges: flows(['sub-s', 'sub-t'], ['sub-t', 'sub-e']),
    };
    const m = model(
      [start, sub, boundary({ attachedTo: 'sub' }), task('t2', 'Search replacement'), andJoin, end],
      flows(['s', 'sub'], ['sub', 'j'], ['b', 't2'], ['t2', 'j'], ['j', 'e']),
    );
    expect(s05(m)).toHaveLength(1);
  });

  test('pools with message flows: the finding carries the pool prefix', () => {
    const pool = model(
      [start, host, boundary(), task('t2', 'Search replacement'), andJoin, end],
      flows(['s', 't1'], ['t1', 'j'], ['b', 't2'], ['t2', 'j'], ['j', 'e']),
    );
    const partner = model(
      [
        { id: 'ps', type: 'startEvent', name: 'Request received' },
        task('pt', 'Answer request'),
        { id: 'pe', type: 'endEvent', name: 'Request answered' },
      ],
      flows(['ps', 'pt'], ['pt', 'pe']),
    );
    const m = {
      pools: [{ ...pool, id: 'P1', name: 'Loan desk' }, { ...partner, id: 'P2', name: 'Catalogue service' }],
      messageFlows: [{ id: 'm1', source: 't1', target: 'ps' }],
    };
    const found = s05(m);
    expect(found).toHaveLength(1);
    expect(found[0].message.startsWith('[Loan desk] ')).toBe(true);
  });

  test('a retry loop back to before the host → no S05', () => {
    const m = model(
      [start, { id: 'x', type: 'exclusiveGateway', name: 'Reserved?' }, host, boundary(),
        task('t2', 'Search replacement'), end],
      flows(['s', 't1'], ['t1', 'x'], ['b', 't2'], ['t2', 't1'], ['x', 'e']),
    );
    expect(s05(m)).toHaveLength(0);
  });

  test('event path XOR-merged with the host exit before the join inside an AND block → no S05', () => {
    const m = model(
      [
        start, { id: 'fork', type: 'parallelGateway', name: 'Start checks' },
        host, boundary(), task('t2', 'Search replacement'),
        { id: 'x', type: 'exclusiveGateway', name: 'Continue?' },
        task('t3', 'Check fee'), andJoin, end,
      ],
      flows(['s', 'fork'], ['fork', 't1'], ['fork', 't3'], ['t1', 'x'], ['b', 't2'], ['t2', 'x'],
        ['x', 'j'], ['t3', 'j'], ['j', 'e']),
    );
    expect(s05(m)).toHaveLength(0);
  });

  test('compensation boundary events are skipped', () => {
    const m = model(
      [start, host, boundary({ marker: 'compensation' }), task('t2', 'Undo reservation'), andJoin, end],
      flows(['s', 't1'], ['t1', 'j'], ['b', 't2'], ['t2', 'j'], ['j', 'e']),
    );
    expect(s05(m)).toHaveLength(0);
  });

  test('known limitation: the event path escapes the AND block, left to WF', () => {
    // The event path ends in its own end event while the sibling arm's token is stranded at the
    // join. S05 stays silent (as for an XOR split); the workflow-net layer sees it.
    const m = model(
      [
        start, { id: 'fork', type: 'parallelGateway', name: 'Start checks' },
        host, boundary(), task('t2', 'Check fee'),
        { id: 'e2', type: 'endEvent', name: 'Reservation withdrawn' }, andJoin, end,
      ],
      flows(['s', 'fork'], ['fork', 't1'], ['fork', 't2'], ['t1', 'j'], ['t2', 'j'], ['b', 'e2'], ['j', 'e']),
    );
    expect(s05(m)).toHaveLength(0);
    const strict = findings(m, strictProfile);
    expect(wfCodes(strict).length).toBeGreaterThan(0);
  });

  describe('implicit fork: several flows of one activity start together', () => {
    const base = (eventEdges) => model(
      [
        start, host, boundary(), task('a', 'Check medium'), task('c', 'Check fee'),
        { id: 'e2', type: 'endEvent', name: 'Reservation withdrawn' }, andJoin, end,
      ],
      [
        ...flows(['s', 't1'], ['t1', 'a'], ['t1', 'c'], ['a', 'j'], ['c', 'j'], ['j', 'e']),
        ...eventEdges,
      ],
    );

    test('the event path ends in an end event → no S05 and no WF03 under the strict profile', () => {
      const m = base([{ id: 'f7', source: 'b', target: 'e2' }]);
      expect(s05(m)).toHaveLength(0);
      const strict = findings(m, strictProfile);
      expect(wfCodes(strict)).toEqual([]);
      expect(strict.errors.filter((x) => x.includes('Deadlock'))).toHaveLength(0);
    });

    test('the event path leads into the join → exactly one S05', () => {
      const m = base([{ id: 'f7', source: 'b', target: 'j' }]);
      const found = s05(m);
      expect(found).toHaveLength(1);
      expect(found[0].message).toContain('the normal exit of "t1"');
    });
  });
});

describe('S05 with a non-interrupting boundary event', () => {
  const nonInterrupting = boundary({ cancelActivity: false, marker: 'timer', name: 'Reminder due' });

  test('the event path feeds the join beside the host exit → reported, and WF03 agrees', () => {
    const m = model(
      [start, host, nonInterrupting, task('t2', 'Send reminder'), andJoin, end],
      flows(['s', 't1'], ['t1', 'j'], ['b', 't2'], ['t2', 'j'], ['j', 'e']),
    );
    const found = s05(m);
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain('non-interrupting boundary event "b" on "t1"');
    expect(found[0].message).toContain('does not fire');
    expect(wfCodes(findings(m, strictProfile))).toContain('WF03');
  });

  test('the event path ends in its own end event → no S05', () => {
    const m = model(
      [start, host, nonInterrupting, { id: 'e2', type: 'endEvent', name: 'Reminder sent' }, task('a', 'Check medium'),
        andJoin, end],
      flows(['s', 't1'], ['t1', 'a'], ['t1', 'j'], ['a', 'j'], ['b', 'e2'], ['j', 'e']),
    );
    expect(s05(m)).toHaveLength(0);
  });

  test('the event path merges into the host exit by an XOR before the join → no S05', () => {
    const m = model(
      [
        start, host, nonInterrupting, task('t2', 'Send reminder'),
        { id: 'x', type: 'exclusiveGateway', name: 'Continue?' },
        { id: 'fork', type: 'parallelGateway', name: 'Start checks' },
        task('a', 'Check medium'), task('c', 'Check fee'), andJoin, end,
      ],
      flows(['s', 't1'], ['t1', 'x'], ['b', 't2'], ['t2', 'x'], ['x', 'fork'], ['fork', 'a'], ['fork', 'c'],
        ['a', 'j'], ['c', 'j'], ['j', 'e']),
    );
    expect(s05(m)).toHaveLength(0);
  });
});
