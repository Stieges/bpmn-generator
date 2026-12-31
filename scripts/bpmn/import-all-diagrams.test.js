import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { bpmnToLogicCore, bpmnToLogicCoreLegacy } from './import.js';

// A file as bpmn.io writes it: the content of the collapsed sub-process `chk` sits on a plane of
// its own in a second BPMNDiagram, which also draws the task `t` of the main plane again.
const XML = readFileSync(new URL('../../tests/fixtures/sichten/bpmnio-unterebene.bpmn', import.meta.url), 'utf8');
const find = (nodes, id) => { for (const n of nodes ?? []) { if (n.id === id) return n; const f = find(n.nodes, id); if (f) return f; } };
const nodesOf = (lc) => (lc.pools ? lc.pools.flatMap((p) => p.nodes) : lc.nodes);

const shape = (id, element, attrs = '') =>
  `<bpmndi:BPMNShape id="${id}" bpmnElement="${element}" ${attrs}><dc:Bounds x="0" y="0" width="100" height="80" /></bpmndi:BPMNShape>`;

describe.each([['bpmnToLogicCore', bpmnToLogicCore], ['bpmnToLogicCoreLegacy', async (x) => bpmnToLogicCoreLegacy(x)]])('%s reads every diagram', (_n, read) => {
  test('isExpanded and colours from the sub-plane; the first diagram wins for a shape drawn twice', async () => {
    const nodes = nodesOf(await read(XML));
    expect(find(nodes, 'inner').isExpanded).toBe(true);
    expect(find(nodes, 'inner').color).toEqual({ fill: '#e3f2fd' });
    expect(find(nodes, 'i_t').color).toEqual({ stroke: '#1e88e5' });
    expect(find(nodes, 't').color).toEqual({ fill: '#fff3e0' });
    expect(find(nodes, 'chk').isExpanded).not.toBe(true);
  });

  test('a later diagram adds neither isExpanded nor a colour to an element an earlier one draws', async () => {
    // `chk` is collapsed and `s` has no colour in the first diagram; the second says otherwise.
    const xml = XML.replace('<bpmndi:BPMNShape id="t_dup_di"', (m) =>
      shape('chk_dup_di', 'chk', 'isExpanded="true"') + shape('s_dup_di', 's', 'bioc:fill="#c8e6c9"') + m);
    expect(xml).toContain('chk_dup_di');
    const nodes = nodesOf(await read(xml));
    expect(find(nodes, 'chk').isExpanded).not.toBe(true);
    expect(find(nodes, 's').color).toBeUndefined();
  });

  test('two shapes of one element inside one diagram are both read', async () => {
    const xml = XML.replace('<bpmndi:BPMNShape id="t_di"', () =>
      `${shape('chk_again_di', 'chk', 'isExpanded="true" bioc:fill="#c8e6c9"')}<bpmndi:BPMNShape id="t_di"`);
    const nodes = nodesOf(await read(xml));
    expect(find(nodes, 'chk').isExpanded).toBe(true);
    expect(find(nodes, 'chk').color).toEqual({ fill: '#c8e6c9' });
  });
});
