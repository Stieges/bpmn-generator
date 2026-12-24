/**
 * Notes, groups and data objects a subprocess declares. In the XML a note and a group are artifacts and
 * stand after the flow elements of their container (tSubProcess), data references stay flow elements. In
 * the drawing, what lies inside a collapsed subprocess has no shape, so it takes no place either.
 */
import { describe, test, expect } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPipeline } from './pipeline.js';
import { bpmnToLogicCore, bpmnToLogicCoreLegacy } from './import.js';

const flow = ([source, target]) => ({ id: `${source}-${target}`, source, target });
const link = (source, target) => ({ id: `${source}~${target}`, source, target });
const ARTIFACTS = [
  ['a note', { id: 'extra', type: 'textAnnotation', name: 'Only for members with a valid card, see desk rules' }],
  ['a group', { id: 'extra', type: 'group', name: 'Desk work' }],
  ['a data object', { id: 'extra', type: 'dataObjectReference', name: 'Reader account' }],
  ['a data store', { id: 'extra', type: 'dataStoreReference', name: 'Catalogue' }],
];
/** "Card shown" → "Check card" → "Card checked" in a subprocess, with `extra` declared between the steps. */
const checking = (isExpanded, extra, id = 'sub', p = '') => ({
  id, type: 'subProcess', name: 'Check reader', ...(isExpanded ? { isExpanded } : {}),
  nodes: [
    { id: `${p}in`, type: 'startEvent', name: 'Card shown' }, ...extra,
    { id: `${p}check`, type: 'userTask', name: 'Check card' }, { id: `${p}out`, type: 'endEvent', name: 'Card checked' },
  ],
  edges: [[`${p}in`, `${p}check`], [`${p}check`, `${p}out`]].map(flow),
});
const nodesAround = (sub) => ({
  nodes: [{ id: 'start', type: 'startEvent', name: 'Request received' }, sub, { id: 'end', type: 'endEvent', name: 'Request answered' }],
  edges: [['start', sub.id], [sub.id, 'end']].map(flow),
});
/** The subprocess in a process of its own, in a pool, in a pool with lanes, or in an expanded subprocess. */
const PLACES = {
  'a process': (sub) => ({ id: 'lending', name: 'Lending', ...nodesAround(sub) }),
  'a pool': (sub) => ({ pools: [{ id: 'lending', name: 'Lending', ...nodesAround(sub) }] }),
  'a pool with lanes': (sub) => {
    const { nodes, edges } = nodesAround(sub);
    return { pools: [{ id: 'lending', name: 'Lending', lanes: [{ id: 'desk', name: 'Desk' }, { id: 'office', name: 'Office' }],
      nodes: nodes.map((n) => ({ ...n, lane: n.id === 'end' ? 'office' : 'desk' })), edges }] };
  },
  'an expanded subprocess': (sub) => {
    const outer = checking(true, [], 'outer', 'o-');
    outer.nodes[1] = sub;
    outer.edges = [['o-in', sub.id], [sub.id, 'o-out']].map(flow);
    return { id: 'lending', name: 'Lending', ...nodesAround(outer) };
  },
};
const sizeOf = (svg) => svg.match(/viewBox="([^"]+)"/)[1];
const childTags = (xml, id) => {
  const body = xml.slice(xml.indexOf(`<bpmn:subProcess id="${id}"`), xml.indexOf('</bpmn:subProcess>'));
  return [...body.matchAll(/<bpmn:(startEvent|userTask|endEvent|sequenceFlow|textAnnotation|group|dataObjectReference|dataStoreReference) id=/g)].map((m) => m[1]);
};

describe('in the XML', () => {
  test.each([true, false])('a note and a group follow the sequence flows, expanded: %s', async (isExpanded) => {
    for (const [, artifact] of ARTIFACTS.slice(0, 2)) {
      const { bpmnXml } = await runPipeline(PLACES['a process'](checking(isExpanded, [artifact])));
      expect(childTags(bpmnXml, 'sub')).toEqual(['startEvent', 'userTask', 'endEvent', 'sequenceFlow', 'sequenceFlow', artifact.type]);
    }
  });

  test.each(ARTIFACTS.slice(2))('%s stays among the flow elements', async (_, artifact) => {
    const { bpmnXml } = await runPipeline(PLACES['a process'](checking(true, [artifact])));
    expect(childTags(bpmnXml, 'sub')).toEqual(['startEvent', artifact.type, 'userTask', 'endEvent', 'sequenceFlow', 'sequenceFlow']);
  });

  test.each([['bpmnToLogicCore', bpmnToLogicCore], ['bpmnToLogicCoreLegacy', bpmnToLogicCoreLegacy]])('%s reads them back into their subprocess', async (_, read) => {
    for (const [, artifact] of ARTIFACTS) {
      const lc = await read((await runPipeline(PLACES['a process'](checking(true, [artifact])))).bpmnXml);
      expect(lc.nodes.find((n) => n.id === 'sub').nodes.map((n) => [n.id, n.type])).toContainEqual(['extra', artifact.type]);
    }
  });
});

describe('inside a collapsed subprocess', () => {
  const cases = Object.keys(PLACES).flatMap((place) => ARTIFACTS.map(([what, artifact]) => [what, place, artifact]));
  test.each(cases)('%s takes no place in %s', async (_, place, artifact) => {
    const bare = await runPipeline(PLACES[place](checking(false, [])));
    for (const target of [null, 'check', 'start']) {
      const lc = PLACES[place](checking(false, [artifact]));
      if (target) lc.associations = [link('extra', target)];
      const { coordMap, svg, bpmnXml, diagnostics } = await runPipeline(lc);
      expect(diagnostics.issues).toEqual([]);
      expect(coordMap.coords).toEqual(bare.coordMap.coords);
      expect(sizeOf(svg)).toBe(sizeOf(bare.svg));
      expect(bpmnXml).toContain('id="extra"');
      expect(bpmnXml).not.toMatch(/bpmnElement="extra(~|")/);
    }
  });

  test('also deeper, below an expanded subprocess in the collapsed one', async () => {
    const inner = checking(true, [ARTIFACTS[0][1]], 'inner', 'i-');
    const sub = checking(false, []);
    sub.nodes[1] = inner;
    sub.edges = [['in', 'inner'], ['inner', 'out']].map(flow);
    const { coordMap, diagnostics } = await runPipeline(PLACES['a pool with lanes'](sub));
    expect(diagnostics.issues).toEqual([]);
    expect(coordMap.coords).not.toHaveProperty('extra');
  });

  test('reserveAttachedSpace keeps no room for one that is linked to a step in the diagram', async () => {
    const linked = (nodes) => ({
      ...PLACES['a process'](checking(false, nodes)), associations: nodes.map((n) => link(n.id, 'sub')),
    });
    const view = { reserveAttachedSpace: true };
    const plain = await runPipeline(linked([]), view);
    const { coordMap } = await runPipeline(linked([ARTIFACTS[0][1]]), view);
    expect(coordMap.coords).toEqual(plain.coordMap.coords);
  });

  // The group: the one of them the check found outside this pool.
  test('the CLI writes the files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'collapsed-'));
    try {
      const input = join(dir, 'in.json');
      writeFileSync(input, JSON.stringify(PLACES['a pool with lanes'](checking(false, [ARTIFACTS[1][1]]))));
      const res = spawnSync(process.execPath, [fileURLToPath(new URL('./pipeline.js', import.meta.url)), input, join(dir, 'out')], { encoding: 'utf8' });
      expect(res.stderr).not.toMatch(/DI0[36]/);
      expect(res.status).toBe(0);
      expect(existsSync(join(dir, 'out.bpmn'))).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
