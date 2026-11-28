/**
 * The shipped scheme `raci` on the order model: R performs, A and C need an R on the same node.
 * The lanes follow the performer, so they equal those of the demi golden.
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPipeline } from './pipeline.js';
import { loadNamedView } from '../shared/view.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(resolve(root, 'tests/fixtures-v2', rel), 'utf8');
const copy = (v) => JSON.parse(JSON.stringify(v));

const CATALOG = { ...JSON.parse(read('bestellung-catalog.json')), scheme: 'raci' };
const MODEL = JSON.parse(read('bestellung.json'));
const setAssignments = (model, id, assignments) => {
  model.nodes.find((n) => n.id === id).assignments = assignments;
  return model;
};
const raciModel = () => {
  const m = copy(MODEL);
  setAssignments(m, 'pruefen', [{ type: 'R', actor: 'sb_einkauf' }, { type: 'A', actor: 'leitung' }]);
  setAssignments(m, 'rueck', [{ type: 'R', actor: 'leitung' }, { type: 'I', actor: 'sb_einkauf' }]);
  setAssignments(m, 'zahlen', [{ type: 'R', actor: 'zahlung' }]);
  return m;
};
const generate = (model) => runPipeline(model, { catalog: copy(CATALOG), view: loadNamedView('rollen') });

/** Lane names and the flowNodeRefs of each lane, in file order. */
function lanesOf(xml) {
  return [...xml.matchAll(/<bpmn:lane [^>]*name="([^"]*)"[^>]*>([\s\S]*?)<\/bpmn:lane>/g)]
    .map((m) => ({ name: m[1], refs: [...m[2].matchAll(/<bpmn:flowNodeRef>([^<]*)</g)].map((r) => r[1]) }));
}

describe('scheme raci on the order model', () => {
  test('lanes and flowNodeRefs equal the demi golden; the XML carries types R and A', async () => {
    const out = await generate(raciModel());
    expect(out.validation.errors).toEqual([]);
    const lanes = lanesOf(out.bpmnXml);
    expect(lanes.length).toBeGreaterThan(0);
    expect(lanes).toEqual(lanesOf(read('bestellung.rollen.expected.bpmn')));
    expect(out.bpmnXml).toContain('bg:assignment type="R"');
    expect(out.bpmnXml).toContain('bg:assignment type="A"');
    expect(out.bpmnXml).not.toContain('bg:assignment type="D"');
  });

  test('no H02 hint', async () => {
    const out = await generate(raciModel());
    expect(out.validation.hints.map((h) => h.code)).not.toContain('H02');
  });

  test('two R on one node are C04', async () => {
    const m = setAssignments(raciModel(), 'pruefen', [{ type: 'R', actor: 'sb_einkauf' }, { type: 'R', actor: 'leitung' }]);
    const out = await generate(m);
    expect(out.validation.errors).toEqual(['[C04] node "pruefen" has 2 performers; at most one']);
  });
});
