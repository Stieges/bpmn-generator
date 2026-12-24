/**
 * `<bg:control>` in the XML and back through both importers.
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runPipeline } from './pipeline.js';
import { bpmnToLogicCore, bpmnToLogicCoreLegacy } from './import.js';
import { validateModelSchema } from './schema-gate.js';

const control = { type: 'approval', secures: ['erfassen'], risk: 'Fehlbestellung', sameRoleAllowed: true, compensatingControl: 'Monatliche Stichprobe' };
const model = (marking = control) => ({
  $schemaVersion: '1.4', id: 'Bestellung', name: 'Bestellung freigeben', lanes: [{ id: 'L1', name: 'Einkauf' }],
  nodes: [
    { id: 's', type: 'startEvent', name: 'Bedarf gemeldet', lane: 'L1' }, { id: 'erfassen', type: 'userTask', name: 'Bestellung erfassen', lane: 'L1' },
    { id: 'freigeben', type: 'userTask', name: 'Bestellung freigeben', lane: 'L1', ...(marking === null ? {} : { control: marking }) },
    { id: 'e', type: 'endEvent', name: 'Bestellung freigegeben', lane: 'L1' },
  ],
  edges: [{ source: 's', target: 'erfassen' }, { source: 'erfassen', target: 'freigeben' }, { source: 'freigeben', target: 'e' }],
});
const READERS = [['bpmn-moddle', bpmnToLogicCore], ['the fallback', bpmnToLogicCoreLegacy]];
const nodeOf = (lc, id) => (lc.pools ? lc.pools.flatMap((p) => p.nodes) : lc.nodes).find((n) => n.id === id);
const xmlOf = async (marking) => (await runPipeline(model(marking))).bpmnXml;

test('the attributes come in a fixed order, only the fields that are set', async () => {
  expect(await xmlOf(control)).toMatch(/<bg:control [^>]*type="approval" secures="erfassen" risk="Fehlbestellung" sameRoleAllowed="true" compensatingControl="Monatliche Stichprobe" *\/>/);
  expect(await xmlOf({ type: 'approval' })).toMatch(/<bg:control (xmlns:bg="[^"]*" )?type="approval" *\/>/);
});

test('the SVG does not change, the XML only by the element', async () => {
  const [plain, marked] = [await runPipeline(model(null)), await runPipeline(model())];
  expect(marked.svg).toBe(plain.svg);
  expect(plain.bpmnXml).not.toContain('control');
  expect(marked.validation.xmlWarnings).toEqual([]);
});

describe.each(READERS)('read by %s', (_name, read) => {
  test.each([
    ['every field', control],
    ['only the type', { type: 'approval' }],
    ['several steps', { type: 'approval', secures: ['erfassen', 's'] }],
    ['sameRoleAllowed false', { type: 'approval', sameRoleAllowed: false }],
    ['text XML has to escape', { type: 'approval', risk: '<Betrag> & "Menge" \'neu\'\nzweite Zeile | Spalte' }],
  ])('%s', async (_label, marking) => {
    expect(nodeOf(await read(await xmlOf(marking)), 'freigeben').control).toEqual(marking);
  });

  test('a step without the element has no control', async () => {
    expect(nodeOf(await read(await xmlOf(control)), 'erfassen')).not.toHaveProperty('control');
  });

  test('a mistake made by hand reaches the schema gate', async () => {
    const xml = await xmlOf(control);
    for (const [from, to, path] of [
      ['type="approval"', 'type="freigabe"', '/nodes/2/control/type'], ['sameRoleAllowed="true"', 'sameRoleAllowed="ja"', '/nodes/2/control/sameRoleAllowed'],
      ['secures="erfassen"', 'secures=" "', '/nodes/2/control/secures'], ['type="approval" ', '', '/nodes/2/control'],
    ]) {
      const lc = await read(xml.replace(from, to));
      expect([to, validateModelSchema(lc.pools ? { ...lc.pools[0] } : lc).errors.map((e) => e.path)]).toEqual([to, expect.arrayContaining([path])]);
    }
  });

  test('an element `control` of another tool is none of ours', async () => {
    const xml = (await xmlOf({ type: 'approval' })).replace(/<bg:control [^>]*\/>/, '<acme:control xmlns:acme="urn:acme" type="approval" />');
    expect(xml).toContain('acme:control');
    expect(nodeOf(await read(xml), 'freigeben')).not.toHaveProperty('control');
  });

  test('another prefix for our namespace is read', async () => {
    const xml = await xmlOf(control);
    expect(nodeOf(await read(xml.replaceAll('bg:', 'x:').replaceAll('xmlns:bg', 'xmlns:x')), 'freigeben').control).toEqual(control);
  });
});

describe('format 2.2: a data item', () => {
  const v2 = (name) => JSON.parse(readFileSync(new URL(`../../tests/fixtures-v2/${name}`, import.meta.url), 'utf8'));
  const run = (secures) => {
    const m = { ...v2('bestellung-daten.json'), $schemaVersion: '2.2' };
    m.nodes.find((n) => n.id === 'rueck').control = { type: 'approval', secures };
    return runPipeline(m, { catalog: v2('bestellung-daten-catalog.json') });
  };

  test('is written as securesData, the model version as 2.2', async () => {
    const { bpmnXml } = await run('d_register');
    expect(bpmnXml).toMatch(/<bg:control [^>]*type="approval" securesData="d_register" *\/>/);
    expect(bpmnXml).toContain('bg:modelVersion="2.2"');
  });

  test.each(READERS)('%s: the import names the steps that write it and passes the 1.x gate', async (_name, read) => {
    const lc = await read((await run('d_register')).bpmnXml);
    expect(nodeOf(lc, 'rueck').control).toEqual({ type: 'approval', secures: ['pruefen'] });
    expect(validateModelSchema(lc).errors).toEqual([]);
  });

  test.each(READERS)('%s: an item nobody writes stays, and the gate names it', async (_name, read) => {
    const lc = await read((await run('d_bestellung')).bpmnXml);
    expect(nodeOf(lc, 'rueck').control.secures).toBe('d_bestellung');
    expect(validateModelSchema(lc).errors.map((e) => e.path)).toContainEqual(expect.stringContaining('/control/secures'));
  });
});
