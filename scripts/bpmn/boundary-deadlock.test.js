/**
 * S05 — an interrupting boundary event is an exclusive split.
 *
 * The token that would have enabled the host enables the boundary event instead, so the normal
 * exit of the host and the path of the event are mutually exclusive. When both feed one AND-join,
 * the join never receives all its tokens. Several outgoing flows of one activity or event start
 * together (an implicit AND fork) and therefore form ONE branch, not one branch per flow.
 */

import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

import { validateModel } from './validate.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const strictProfile = resolve(root, 'rules/strict-profile.json');

const model = (nodes, edges) => ({ id: 'Process_Boundary', name: 'Reserve medium', language: 'en', nodes, edges });
const boundaryErrors = (m) => validateModel(m).errors.filter((e) => e.includes('interrupting boundary event'));
const allMessages = (r) => [...r.errors, ...r.warnings, ...r.infos];

const start = { id: 's', type: 'startEvent', name: 'Reservation requested' };
const end = { id: 'e', type: 'endEvent', name: 'Reservation settled' };
const host = { id: 't1', type: 'serviceTask', name: 'Reserve medium' };
const boundary = (extra = {}) => ({
  id: 'b', type: 'boundaryEvent', name: 'Medium unavailable', marker: 'error', attachedTo: 't1', ...extra,
});
const andJoin = { id: 'j', type: 'parallelGateway', name: 'Reservation complete?' };

describe('S05 with an interrupting boundary event', () => {
  test('(1) host and event path feeding one AND-join → one S05 error', () => {
    const m = model(
      [start, host, boundary(), { id: 't2', type: 'userTask', name: 'Search replacement' }, andJoin, end],
      [
        { id: 'f1', source: 's', target: 't1' },
        { id: 'f2', source: 't1', target: 'j' },
        { id: 'f3', source: 'b', target: 't2' },
        { id: 'f4', source: 't2', target: 'j' },
        { id: 'f5', source: 'j', target: 'e' },
      ],
    );
    const errors = boundaryErrors(m);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('interrupting boundary event "b" on "t1"');
    expect(errors[0]).toContain('AND-join "j"');
  });

  test('(1b) the fixture of the same shape is rejected', () => {
    const m = JSON.parse(readFileSync(resolve(root, 'tests/fixtures/stufen/ausleihe-randereignis-deadlock.json'), 'utf8'));
    const errors = boundaryErrors(m);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('interrupting boundary event "ev-fail" on "reserve"');
  });

  test('(2) host and event path merged by an XOR before the AND block → no S05', () => {
    const m = model(
      [
        start, host, boundary(), { id: 't2', type: 'userTask', name: 'Search replacement' },
        { id: 'x', type: 'exclusiveGateway', name: 'Continue?' },
        { id: 'fork', type: 'parallelGateway', name: 'Start checks' },
        { id: 'a', type: 'task', name: 'Check medium' },
        { id: 'c', type: 'task', name: 'Check fee' },
        andJoin, end,
      ],
      [
        { id: 'f1', source: 's', target: 't1' },
        { id: 'f2', source: 't1', target: 'x' },
        { id: 'f3', source: 'b', target: 't2' },
        { id: 'f4', source: 't2', target: 'x' },
        { id: 'f5', source: 'x', target: 'fork' },
        { id: 'f6', source: 'fork', target: 'a' },
        { id: 'f7', source: 'fork', target: 'c' },
        { id: 'f8', source: 'a', target: 'j' },
        { id: 'f9', source: 'c', target: 'j' },
        { id: 'f10', source: 'j', target: 'e' },
      ],
    );
    expect(boundaryErrors(m)).toHaveLength(0);
  });

  test('(3) a non-interrupting boundary event is not an exclusive split → no S05', () => {
    const m = model(
      [start, host, boundary({ cancelActivity: false }), { id: 't2', type: 'userTask', name: 'Search replacement' }, andJoin, end],
      [
        { id: 'f1', source: 's', target: 't1' },
        { id: 'f2', source: 't1', target: 'j' },
        { id: 'f3', source: 'b', target: 't2' },
        { id: 'f4', source: 't2', target: 'j' },
        { id: 'f5', source: 'j', target: 'e' },
      ],
    );
    expect(boundaryErrors(m)).toHaveLength(0);
  });

  test('(4) two interrupting events on one host, both into the join → one S05, witness from the lowest branch', () => {
    const m = model(
      [
        start, host, boundary(),
        { id: 'b2', type: 'boundaryEvent', name: 'Medium lost', marker: 'error', attachedTo: 't1' },
        { id: 't2', type: 'userTask', name: 'Search replacement' },
        { id: 't3', type: 'userTask', name: 'Record loss' },
        andJoin, end,
      ],
      [
        { id: 'f1', source: 's', target: 't1' },
        { id: 'f2', source: 't1', target: 'j' },
        { id: 'f3', source: 'b', target: 't2' },
        { id: 'f4', source: 't2', target: 'j' },
        { id: 'f5', source: 'b2', target: 't3' },
        { id: 'f6', source: 't3', target: 'j' },
        { id: 'f7', source: 'j', target: 'e' },
      ],
    );
    const errors = boundaryErrors(m);
    expect(errors).toHaveLength(1);
    // Branch 0 is the host; it is the first to supply a flow another branch never supplies.
    expect(errors[0]).toContain('the normal exit of "t1"');
  });

  test('(5) host inside an AND block, event path ends in its own end event → no S05', () => {
    const m = model(
      [
        start,
        { id: 'fork', type: 'parallelGateway', name: 'Start checks' },
        host, boundary(),
        { id: 't2', type: 'task', name: 'Check fee' },
        { id: 'e2', type: 'endEvent', name: 'Reservation withdrawn' },
        andJoin, end,
      ],
      [
        { id: 'f1', source: 's', target: 'fork' },
        { id: 'f2', source: 'fork', target: 't1' },
        { id: 'f3', source: 'fork', target: 't2' },
        { id: 'f4', source: 't1', target: 'j' },
        { id: 'f5', source: 't2', target: 'j' },
        { id: 'f6', source: 'b', target: 'e2' },
        { id: 'f7', source: 'j', target: 'e' },
      ],
    );
    expect(boundaryErrors(m)).toHaveLength(0);
  });

  describe('(6) implicit fork: several flows of one activity start together', () => {
    const base = (eventTarget, eventEdges) => model(
      [
        start, host, boundary(),
        { id: 'a', type: 'task', name: 'Check medium' },
        { id: 'c', type: 'task', name: 'Check fee' },
        { id: 'e2', type: 'endEvent', name: 'Reservation withdrawn' },
        andJoin, end,
      ],
      [
        { id: 'f1', source: 's', target: 't1' },
        { id: 'f2', source: 't1', target: 'a' },
        { id: 'f3', source: 't1', target: 'c' },
        { id: 'f4', source: 'a', target: 'j' },
        { id: 'f5', source: 'c', target: 'j' },
        { id: 'f6', source: 'j', target: 'e' },
        ...eventEdges,
      ],
    );

    test('the event path ends in an end event → no S05 and no WF03 under the strict profile', () => {
      const m = base('e2', [{ id: 'f7', source: 'b', target: 'e2' }]);
      expect(boundaryErrors(m)).toHaveLength(0);
      const strict = validateModel(m, strictProfile);
      expect(allMessages(strict).filter((x) => x.includes('WF03'))).toHaveLength(0);
      expect(strict.errors.filter((x) => x.includes('Deadlock'))).toHaveLength(0);
    });

    test('the event path leads into the join → exactly one S05', () => {
      const m = base('j', [{ id: 'f7', source: 'b', target: 'j' }]);
      const errors = boundaryErrors(m);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('the normal exit of "t1"');
    });
  });
});
