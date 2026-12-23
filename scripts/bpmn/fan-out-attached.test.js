/**
 * The alignment of the branches behind an exclusive gateway (coordinates.js §5.0d) moves the box of a
 * step alone. It must leave a split as ELK drew it when one of its branches, or a step behind one, has
 * something placed in, on or against it: the children of an expanded subprocess, a boundary event, a
 * note. Default output, no view.
 */
import { describe, test, expect } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPipeline } from './pipeline.js';

const flow = ([source, target, label]) => ({ id: `${source}-${target}`, source, target, ...(label ? { label } : {}) });

/**
 * A library's answer to a loan request. ELK places "decline" further left than "lend", so the alignment
 * would move it. `decline` changes that step; `nodes`, `flows` and `associations` are added.
 */
const loanRequest = ({ decline = {}, nodes = [], flows = [], associations = [] } = {}) => ({
  id: 'loan', name: 'Loan request',
  nodes: [
    { id: 'start', type: 'startEvent', name: 'Request received' },
    { id: 'split', type: 'exclusiveGateway', name: 'Book available?' },
    { id: 'lend', type: 'userTask', name: 'Book loan' },
    { id: 'join', type: 'exclusiveGateway' },
    { id: 'hand', type: 'userTask', name: 'Hand out book' },
    { id: 'decline', type: 'userTask', name: 'Decline request', ...decline },
    { id: 'done', type: 'endEvent', name: 'Book lent' },
    { id: 'declined', type: 'endEvent', name: 'Request declined' },
    ...nodes,
  ],
  edges: [
    ['start', 'split'], ['split', 'join', 'reserved'], ['split', 'lend', 'yes'], ['lend', 'join'],
    ['split', 'decline', 'no'], ['join', 'hand'], ['hand', 'done'], ['decline', 'declined'], ...flows,
  ].map(flow),
  associations,
});

const interlibraryLoan = {
  type: 'subProcess', name: 'Interlibrary loan', isExpanded: true,
  nodes: [
    { id: 'sub-start', type: 'startEvent', name: 'Loan needed' },
    { id: 'sub-order', type: 'userTask', name: 'Order book' },
    { id: 'sub-end', type: 'endEvent', name: 'Book ordered' },
  ],
  edges: [['sub-start', 'sub-order'], ['sub-order', 'sub-end']].map(flow),
};

/** Three branches meet at a join; one gets there through a subprocess, so the join lies further right. */
const subprocessBehindBranch = () => ({
  id: 'loan', name: 'Loan request',
  nodes: [
    { id: 'start', type: 'startEvent', name: 'Request received' },
    { id: 'split', type: 'exclusiveGateway', name: 'Book available?' },
    { id: 'lend', type: 'userTask', name: 'Book loan' },
    { id: 'reserve', type: 'userTask', name: 'Reserve book' },
    { id: 'ask', type: 'userTask', name: 'Ask partner library' },
    { ...interlibraryLoan, id: 'order' },
    { id: 'join', type: 'exclusiveGateway' },
    { id: 'done', type: 'endEvent', name: 'Request answered' },
  ],
  edges: [
    ['start', 'split'], ['split', 'lend', 'yes'], ['split', 'reserve', 'on loan'], ['split', 'ask', 'elsewhere'],
    ['lend', 'join'], ['reserve', 'join'], ['ask', 'order'], ['order', 'join'], ['join', 'done'],
  ].map(flow),
});

const centre = (box) => box.x + box.w / 2;
const layout = async (lc) => {
  const { coordMap, diagnostics } = await runPipeline(lc);
  return { coords: coordMap.coords, findings: diagnostics.issues.map((i) => `${i.code}:${i.elements.join('>')}`) };
};

describe('a split whose branch carries something, default output', () => {
  test('nothing attached: the branches are aligned', async () => {
    const { coords } = await layout(loanRequest());
    expect(coords.decline.x).toBeCloseTo(coords.lend.x, 6);
  });

  test('an expanded subprocess stays around its children', async () => {
    const { coords, findings } = await layout(loanRequest({ decline: interlibraryLoan }));
    expect(findings).toEqual([]);
    // The container's padding is the same on both sides.
    const left = coords['sub-start'].x - coords.decline.x;
    const right = coords.decline.x + coords.decline.w - coords['sub-end'].x - coords['sub-end'].w;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeCloseTo(right, 6);
  });

  test('a subprocess behind a branch stays in place, left of the join', async () => {
    const { coords, findings } = await layout(subprocessBehindBranch());
    expect(findings).toEqual([]);
    expect(coords['sub-start'].x).toBeGreaterThan(coords.order.x);
    expect(coords.order.x + coords.order.w).toBeLessThan(coords.join.x);
  });

  test('a boundary event stays on its host', async () => {
    const { coords } = await layout(loanRequest({
      nodes: [{ id: 'late', type: 'boundaryEvent', marker: 'timer', attachedTo: 'decline', name: 'No answer' }, { id: 'closed', type: 'endEvent', name: 'Request closed' }],
      flows: [['late', 'closed']],
    }));
    expect(centre(coords.late)).toBeCloseTo(centre(coords.decline), 6);
  });

  test.each(['textAnnotation', 'dataObjectReference', 'dataStoreReference', 'group'])('a linked %s stays under its step, whichever way the association points', async (type) => {
    for (const [source, target] of [['linked', 'decline'], ['decline', 'linked']]) {
      const { coords } = await layout(loanRequest({
        nodes: [{ id: 'linked', type, name: 'Letter' }],
        associations: [{ id: 'a1', source, target }],
      }));
      expect(centre(coords.linked)).toBeCloseTo(centre(coords.decline), 6);
    }
  });

  test('the CLI writes the files of the model with the subprocess', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fan-out-'));
    try {
      writeFileSync(join(dir, 'loan.json'), JSON.stringify(subprocessBehindBranch()));
      const pipeline = fileURLToPath(new URL('./pipeline.js', import.meta.url));
      const res = spawnSync(process.execPath, [pipeline, join(dir, 'loan.json'), join(dir, 'out')], { encoding: 'utf8' });
      expect(res.stderr).not.toMatch(/DI\d\d/);
      expect(res.status).toBe(0);
      expect(existsSync(join(dir, 'out.bpmn'))).toBe(true);
      expect(existsSync(join(dir, 'out.svg'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});
