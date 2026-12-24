// Drill-down splits a model into a parent diagram, where an expanded subprocess is a collapsed box
// without content, and one diagram per subprocess. An association can have its ends on both sides
// of that split.
import { describe, test, expect } from '@jest/globals';
import { collapseSubProcesses, extractSubProcessAsLogicCore, generateDiagramSet } from './pipeline.js';

function library({ associations, expanded = true } = {}) {
  return {
    pools: [{
      id: 'P', name: 'Bibliothek', lanes: [{ id: 'L', name: 'Theke' }],
      nodes: [
        { id: 's', type: 'startEvent', name: 'Buch gewünscht', lane: 'L' },
        { id: 'sub', type: 'subProcess', name: 'Buch ausleihen', lane: 'L', isExpanded: expanded,
          nodes: [
            { id: 'a', type: 'startEvent', name: 'Ausleihe begonnen' },
            { id: 't', type: 'userTask', name: 'Ausweis prüfen' },
            { id: 'inner', type: 'subProcess', name: 'Buch verbuchen', isExpanded: true,
              nodes: [
                { id: 'ia', type: 'startEvent', name: 'Verbuchung begonnen' },
                { id: 'deep', type: 'userTask', name: 'Leihfrist eintragen' },
                { id: 'iz', type: 'endEvent', name: 'Buch verbucht' },
              ],
              edges: [{ id: 'j1', source: 'ia', target: 'deep' }, { id: 'j2', source: 'deep', target: 'iz' }] },
            { id: 'z', type: 'endEvent', name: 'Ausleihe beendet' },
            { id: 'noteIn', type: 'textAnnotation', name: 'Nur mit Lichtbild' },
          ],
          edges: [
            { id: 'i1', source: 'a', target: 't' }, { id: 'i2', source: 't', target: 'inner' },
            { id: 'i3', source: 'inner', target: 'z' },
          ] },
        { id: 'e', type: 'endEvent', name: 'Buch ausgeliehen', lane: 'L' },
        { id: 'note', type: 'textAnnotation', name: 'Ausweis muss gültig sein', lane: 'L' },
        { id: 'card', type: 'dataObjectReference', name: 'Ausweis', lane: 'L' },
      ],
      edges: [{ id: 'f1', source: 's', target: 'sub' }, { id: 'f2', source: 'sub', target: 'e' }],
    }],
    ...(associations ? { associations } : {}),
  };
}

const collapsed = (associations, opts) => collapseSubProcesses(library({ associations, ...opts })).associations;

describe('collapseSubProcesses: an association into a subprocess that loses its content', () => {
  test('a note outside linked to a step inside is linked to the subprocess', () => {
    expect(collapsed([{ id: 'as1', source: 'note', target: 't' }])).toEqual([{ id: 'as1', source: 'note', target: 'sub' }]);
  });

  test('the same with the step as source, and a directed link of a data object keeps its direction', () => {
    expect(collapsed([{ id: 'as1', source: 't', target: 'note' }, { id: 'as2', source: 'card', target: 't', directed: true }]))
      .toEqual([{ id: 'as1', source: 'sub', target: 'note' }, { id: 'as2', source: 'card', target: 'sub', directed: true }]);
  });

  test('a step two levels down: the subprocess that is left in the parent stands for it', () => {
    expect(collapsed([{ id: 'as1', source: 'note', target: 'deep' }])).toEqual([{ id: 'as1', source: 'note', target: 'sub' }]);
  });

  test('a note inside is gone with the content, and so is its link to a step outside', () => {
    expect(collapsed([{ id: 'as1', source: 'noteIn', target: 'e' }])).toEqual([]);
  });

  test('a link with both ends inside is left to the diagram of the subprocess', () => {
    expect(collapsed([{ id: 'as1', source: 'noteIn', target: 't' }])).toEqual([]);
  });

  test('two links of one note into the same subprocess become one', () => {
    expect(collapsed([{ id: 'as1', source: 'note', target: 't' }, { id: 'as2', source: 'note', target: 'deep' }]))
      .toEqual([{ id: 'as1', source: 'note', target: 'sub' }]);
  });

  test('a link the note already has to the subprocess is not doubled, wherever it stands in the list', () => {
    expect(collapsed([{ id: 'as1', source: 'note', target: 't' }, { id: 'as2', source: 'note', target: 'sub' }]))
      .toEqual([{ id: 'as2', source: 'note', target: 'sub' }]);
  });

  test('links that do not touch the removed content stay as written, doubles included', () => {
    const written = [{ id: 'as1', source: 'note', target: 'e' }, { id: 'as2', source: 'note', target: 'e' }, { id: 'as3', source: 'card', target: 'sub' }];
    expect(collapsed(written)).toEqual(written);
  });

  test('a subprocess that is collapsed in the model keeps its content, so the link stays', () => {
    const written = [{ id: 'as1', source: 'note', target: 't' }];
    expect(collapsed(written, { expanded: false })).toEqual(written);
  });

  test('a note linked to a flow inside: the subprocess stands for the flow as it does for a step', () => {
    expect(collapsed([{ id: 'as1', source: 'note', target: 'i1' }, { id: 'as2', source: 'j1', target: 'card' }]))
      .toEqual([{ id: 'as1', source: 'note', target: 'sub' }, { id: 'as2', source: 'sub', target: 'card' }]);
  });

  test('an undirected link read from the other end is the same link; a directed one is another', () => {
    expect(collapsed([{ id: 'as1', source: 'note', target: 't' }, { id: 'as2', source: 'deep', target: 'note' }]))
      .toEqual([{ id: 'as1', source: 'note', target: 'sub' }]);
    expect(collapsed([{ id: 'as1', source: 'card', target: 't', directed: true }, { id: 'as2', source: 'deep', target: 'card', directed: true },
      { id: 'as3', source: 'card', target: 'deep', directed: true }, { id: 'as4', source: 'card', target: 't' }]))
      .toEqual([{ id: 'as1', source: 'card', target: 'sub', directed: true }, { id: 'as2', source: 'sub', target: 'card', directed: true },
        { id: 'as4', source: 'card', target: 'sub' }]);
  });

  test('a model that is one process without pools is treated the same', () => {
    const { pools: [process], ...rest } = library({ associations: [{ id: 'as1', source: 'note', target: 't' }, { id: 'as2', source: 'noteIn', target: 'e' }] });
    expect(collapseSubProcesses({ ...process, ...rest }).associations).toEqual([{ id: 'as1', source: 'note', target: 'sub' }]);
  });

  test('a note inside a subprocess that is collapsed in the model is still there and keeps its link', () => {
    const lc = library({ associations: [{ id: 'as1', source: 'noteKept', target: 't' }] });
    lc.pools[0].nodes.push({ id: 'closed', type: 'subProcess', name: 'Mahnung schreiben', lane: 'L', isExpanded: false,
      nodes: [{ id: 'ca', type: 'startEvent', name: 'Frist abgelaufen' }, { id: 'cz', type: 'endEvent', name: 'Mahnung geschrieben' },
        { id: 'noteKept', type: 'textAnnotation', name: 'Nach vier Wochen' }],
      edges: [{ id: 'c1', source: 'ca', target: 'cz' }] });
    expect(collapseSubProcesses(lc).associations).toEqual([{ id: 'as1', source: 'noteKept', target: 'sub' }]);
  });

  test('an id the parent still has names that element, not the one of the same id inside', () => {
    const lc = library({ associations: [{ id: 'as1', source: 'note', target: 't' }] });
    lc.pools[0].nodes.push({ id: 't', type: 'userTask', name: 'Mahnung schreiben', lane: 'L' });
    expect(collapseSubProcesses(lc).associations).toEqual([{ id: 'as1', source: 'note', target: 't' }]);
  });

  test('in a model of several pools each pool is treated, and an id a later pool still has stays', () => {
    const second = {
      id: 'Q', name: 'Magazin', lanes: [{ id: 'M', name: 'Lager' }],
      nodes: [
        { id: 'qs', type: 'startEvent', name: 'Buch bestellt', lane: 'M' },
        { id: 'qsub', type: 'subProcess', name: 'Buch holen', lane: 'M', isExpanded: true,
          nodes: [{ id: 'qa', type: 'startEvent', name: 'Holen begonnen' }, { id: 'qt', type: 'userTask', name: 'Regal suchen' }, { id: 'qz', type: 'endEvent', name: 'Buch geholt' }],
          edges: [{ id: 'q1', source: 'qa', target: 'qt' }, { id: 'shared', source: 'qt', target: 'qz' }] },
        { id: 'qe', type: 'endEvent', name: 'Buch bereit', lane: 'M' },
        { id: 'qnote', type: 'textAnnotation', name: 'Nur vormittags', lane: 'M' },
      ],
      edges: [{ id: 'g1', source: 'qs', target: 'qsub' }, { id: 'shared', source: 'qsub', target: 'qe' }],
    };
    const lc = library({ associations: [
      { id: 'as1', source: 'qnote', target: 'qt' }, { id: 'as2', source: 'qnote', target: 'shared' }, { id: 'as3', source: 'note', target: 'qt' },
    ] });
    lc.pools.push(second);
    const parent = collapseSubProcesses(lc);
    expect(parent.pools[1].nodes.find((n) => n.id === 'qsub')).not.toHaveProperty('nodes');
    expect(parent.associations).toEqual([
      { id: 'as1', source: 'qnote', target: 'qsub' }, { id: 'as2', source: 'qnote', target: 'shared' }, { id: 'as3', source: 'note', target: 'qsub' },
    ]);
  });

  test('the id of a message flow the parent still has is not taken for a flow of that id inside', () => {
    const lc = library({ associations: [{ id: 'as1', source: 'note', target: 'i1' }] });
    lc.collapsedPools = [{ id: 'R', name: 'Leser' }];
    lc.messageFlows = [{ id: 'i1', source: 'R', target: 's', name: 'Wunsch' }];
    expect(collapseSubProcesses(lc).associations).toEqual([{ id: 'as1', source: 'note', target: 'i1' }]);
  });

  test('a model without associations gets none', () => {
    expect(collapseSubProcesses(library())).not.toHaveProperty('associations');
  });
});

describe('extractSubProcessAsLogicCore: associations of the content', () => {
  test('a link with both ends inside comes along, at any depth; one that leaves the subprocess does not', () => {
    const lc = library({ associations: [
      { id: 'as1', source: 'noteIn', target: 't' }, { id: 'as2', source: 'noteIn', target: 'deep' },
      { id: 'as3', source: 'note', target: 't' }, { id: 'as4', source: 'noteIn', target: 'sub' },
    ] });
    expect(extractSubProcessAsLogicCore(lc, 'sub').associations).toEqual([
      { id: 'as1', source: 'noteIn', target: 't' }, { id: 'as2', source: 'noteIn', target: 'deep' },
    ]);
    expect(extractSubProcessAsLogicCore(lc, 'inner')).not.toHaveProperty('associations');
  });

  test('a link of a note inside to a flow inside comes along as well', () => {
    const lc = library({ associations: [{ id: 'as1', source: 'noteIn', target: 'i2' }, { id: 'as2', source: 'noteIn', target: 'j1' }, { id: 'as3', source: 'noteIn', target: 'f1' }] });
    expect(extractSubProcessAsLogicCore(lc, 'sub').associations.map((a) => a.id)).toEqual(['as1', 'as2']);
  });

  test('without such a link the result has no associations key', () => {
    expect(Object.keys(extractSubProcessAsLogicCore(library(), 'sub'))).toEqual(['pools']);
  });
});

describe('generateDiagramSet: no reference to an element the diagram does not have', () => {
  const refs = (xml) => [...xml.matchAll(/<bpmn:association\b[^>]*sourceRef="([^"]*)"[^>]*targetRef="([^"]*)"/g)].map((m) => [m[1], m[2]]);

  test('parent and child diagrams of a model with links across the split', async () => {
    const set = await generateDiagramSet(library({ associations: [
      { id: 'as1', source: 'note', target: 't' }, { id: 'as2', source: 'card', target: 'deep', directed: true },
      { id: 'as3', source: 'noteIn', target: 'e' }, { id: 'as4', source: 'noteIn', target: 't' },
      { id: 'as5', source: 'note', target: 'i1' }, { id: 'as6', source: 'noteIn', target: 'i2' },
    ] }), {});
    expect(refs(set.parent.bpmnXml)).toEqual([['note', 'sub'], ['card', 'sub']]);
    expect(refs(set.subProcesses.sub.bpmnXml)).toEqual([['noteIn', 't'], ['noteIn', 'i2']]);
    expect(refs(set.subProcesses.inner.bpmnXml)).toEqual([]);
    for (const result of [set.parent, ...Object.values(set.subProcesses)]) {
      expect(result.bpmnXml).not.toContain('undefined');
      expect(result.validation.errors).toEqual([]);
      expect(result.validation.xmlWarnings).toEqual([]);
    }
    // Drawn, not only written: each association has its edge in the diagram.
    expect(set.parent.bpmnXml.match(/<bpmndi:BPMNEdge[^>]*bpmnElement="as[12]"/g)).toHaveLength(2);
    expect(set.subProcesses.sub.bpmnXml.match(/<bpmndi:BPMNEdge[^>]*bpmnElement="as4"/g)).toHaveLength(1);
  }, 60000);
});
