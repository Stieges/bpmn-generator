import { describe, expect, test } from '@jest/globals';
import { readFileSync, readdirSync } from 'node:fs';
import { dotToLogicCore, logicCoreToDot } from './dot.js';
import { runPipeline } from './pipeline.js';
import { strictFindings } from './strict-verdict.js';
import { lending, node, sub } from '../../tests/support/subprocess-levels.mjs';

const roundTrip = model => dotToLogicCore(logicCoreToDot(model));

// DOT groups nodes by lane, so their order can differ. Keep parallel edges
// separate and compare each process in its own scope.
function contents({ nodes = [], edges = [], lanes = [] }) {
  return {
    lanes: lanes.map(({ id, name, children }) => ({ id, name, children })),
    nodes: nodes.map(n => ({
      id: n.id, name: n.name, lane: n.lane,
      children: n.nodes && contents(n), expanded: !!n.isExpanded,
    })).sort((a, b) => a.id.localeCompare(b.id)),
    edges: edges.map(({ source, target, label }) => ({ source, target, label })),
  };
}

describe('DOT round trip (#70)', () => {
  const dir = '../tests/fixtures';
  for (const file of readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
    test(file, () => {
      const model = JSON.parse(readFileSync(`${dir}/${file}`, 'utf8'));
      const dot = logicCoreToDot(model);
      const result = dotToLogicCore(dot);
      if (model.pools) {
        const pools = m => m.pools.map(p => ({ id: p.id, name: p.name, ...contents(p) }));
        expect(pools(result)).toEqual(pools(model));
        expect(result.collapsedPools).toEqual(model.collapsedPools ?? []);
        expect(result.messageFlows).toEqual(model.messageFlows ?? []);
      } else {
        expect(contents(result)).toEqual(contents(model));
      }
      expect(logicCoreToDot(result)).toBe(dot);
    });
  }

  test('punctuation and style names inside a label stay in the label', () => {
    const label = 'T [a]; "quoted", shape=diamond, style=dashed\nC:\\new\\';
    const pool = {
      id: 'order-entry', name: label,
      lanes: [{ id: 'review', name: label }],
      nodes: [{ id: 'a-b', type: 'task', lane: 'review', name: label }, { id: 'a_b', name: '' }],
      edges: [{ source: 'a-b', target: 'a_b', label, isDefault: true }],
    };
    const result = roundTrip({ pools: [pool] });
    expect(result.pools[0]).toMatchObject(pool);
    expect(result.messageFlows).toEqual([]);
  });

  test('a lane belongs to its own process, even if a child refers to it', () => {
    const task = { id: 'check', type: 'subProcess', nodes: [{ id: 'child', lane: 'office' }], edges: [] };
    const result = roundTrip({ id: 'p', nodes: [task], lanes: [{ id: 'office', nodeIds: ['check'] }] });
    expect(result.nodes[0].lane).toBe('office');
    expect(result.nodes[0].nodes.map(n => n.id)).toEqual(['child']);
    expect(task.lane).toBeUndefined();
    expect(roundTrip({ nodes: [{ id: 'a', lane: 'missing' }] }).nodes.map(n => n.id)).toEqual(['a']);
  });

  test('a filled, bold node outside a collaboration is still a node', () => {
    const result = dotToLogicCore('digraph G { a [label="A", style="filled,bold"]; b [label="B"]; a -> b }');
    expect(result.nodes.map(n => n.id)).toEqual(['a', 'b']);
  });
});

describe('ad hoc subprocesses in DOT', () => {
  test.each([true, false])('steps need no start or end event (expanded: %s)', async isExpanded => {
    const steps = [node('t1', 'userTask', 'Label book'), node('t2', 'userTask', 'Repair cover')];
    const book = sub({ nodes: steps, edges: [] }, { isAdHoc: true, isExpanded });
    const back = roundTrip(lending(book));
    expect(back.language).toBe('en');
    expect(back.nodes.find(n => n.id === book.id)).toEqual(book);

    const result = await runPipeline(back);
    expect(strictFindings(result)).toEqual([]);
    expect(result.bpmnXml).toContain('<bpmn:adHocSubProcess id="prepare"');
  });

  test('a subprocess without a body keeps its type even without a cluster', () => {
    const box = sub({}, { isAdHoc: true });
    expect(roundTrip(lending(box)).nodes).toContainEqual(box);
  });

  test('an ordinary parent stays ordinary when its child is ad hoc', () => {
    const child = sub({}, { id: 'inner', isAdHoc: true });
    const parent = sub({ nodes: [child], edges: [] }, { isExpanded: true });
    expect(roundTrip(lending(parent)).nodes).toContainEqual(parent);
  });

  test('without type attributes a cluster still denotes an ordinary subprocess', () => {
    const back = dotToLogicCore('digraph { prepare [shape=box]; subgraph "cluster:prepare" { user1 [shape=box] } }');
    expect(back.nodes).toEqual([{
      id: 'prepare', type: 'subProcess', nodes: [{ id: 'user1', type: 'userTask' }], edges: [],
    }]);
  });
});
