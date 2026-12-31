/**
 * The marking `control` in the input schemas: format 1.4 and format 2.2.
 */
import { describe, test, expect } from '@jest/globals';
import { validateModelSchema, FORMAT_V2_VERSIONS } from './schema-gate.js';
import { migrateModel } from './migrate.js';

const step = (control) => ({ id: 'a', type: 'userTask', name: 'Bestellung freigeben', control });
const v1 = (control) => ({ $schemaVersion: '1.4', id: 'p', nodes: [step(control)], edges: [] });
const v2 = (version, control) => ({ $schemaVersion: version, catalog: 'c.json', id: 'p', nodes: [step(control)], edges: [] });
const check = (m) => validateModelSchema(m, { accept: ['1', '2'] });
const errs = (m) => check(m).errors;
const f06 = (path) => ({ path, message: '"control" needs format 2.2; set "$schemaVersion" to "2.2"', params: { field: 'control', version: '2.2' }, code: 'F06' });

describe('$defs/Control', () => {
  test.each([['1.4', v1], ['2.2', (c) => v2('2.2', c)]])('format %s takes every field', (_name, model) => {
    expect(errs(model({ type: 'approval' }))).toEqual([]);
    expect(errs(model({ type: 'approval', secures: ['erfassen'], risk: 'Fehlbestellung' }))).toEqual([]);
    expect(errs(model({ type: 'approval', sameRoleAllowed: true, compensatingControl: 'Stichprobe' }))).toEqual([]);
    expect(errs(model({ type: 'approval', sameRoleAllowed: false }))).toEqual([]);
  });

  test.each([['1.4', v1], ['2.2', (c) => v2('2.2', c)]])('format %s: compensatingControl needs sameRoleAllowed true', (_name, model) => {
    expect(errs(model({ type: 'approval', compensatingControl: 'Stichprobe' })).map((e) => e.path)).toContain('/nodes/0/control');
    expect(errs(model({ type: 'approval', sameRoleAllowed: false, compensatingControl: 'Stichprobe' })).map((e) => e.path)).toContain('/nodes/0/control/sameRoleAllowed');
  });

  test.each([['1.4', v1], ['2.2', (c) => v2('2.2', c)]])('format %s refuses what is no marking', (_name, model) => {
    for (const bad of [
      {}, { type: 'review' }, { secures: ['erfassen'] }, { type: 'approval', extra: 1 }, 'approval', null,
      { type: 'approval', secures: [] }, { type: 'approval', secures: ['zwei Worte'] }, { type: 'approval', secures: [''] },
      { type: 'approval', risk: '' }, { type: 'approval', risk: 'x'.repeat(501) }, { type: 'approval', risk: 'a\u0007b' },
      { type: 'approval', sameRoleAllowed: 'true' },
      { type: 'approval', sameRoleAllowed: true, compensatingControl: 'x'.repeat(501) },
      { type: 'approval', sameRoleAllowed: true, compensatingControl: 'a\u0000b' },
      { type: 'approval', secures: Array.from({ length: 5001 }, (_, i) => `s${i}`) },
    ]) expect([bad, check(model(bad)).valid]).toEqual([bad, false]);
    expect(errs(model({ type: 'approval', risk: 'x'.repeat(500) }))).toEqual([]);
    expect(errs(model({ type: 'approval', risk: 'Zeile 1\nZeile 2 – „Betrag“' }))).toEqual([]);
  });

  test('a data object can be named in 2.2 only', () => {
    expect(errs(v2('2.2', { type: 'approval', secures: 'bestellung' }))).toEqual([]);
    expect(check(v2('2.2', { type: 'approval', secures: 'keine Kennung' })).valid).toBe(false);
    expect(check(v1({ type: 'approval', secures: 'bestellung' })).valid).toBe(false);
  });
});

describe('format 2.2', () => {
  test('the versions of the 2 line', () => {
    expect(FORMAT_V2_VERSIONS).toEqual(['2.0', '2.1', '2.2']);
    expect(errs(v2('2.3', { type: 'approval' }))).toEqual([{
      path: '/$schemaVersion', message: '$schemaVersion "2.3" is not supported; only "2.0", "2.1" and "2.2" are supported',
      params: { supported: ['2.0', '2.1', '2.2'] }, code: 'F02',
    }]);
  });

  test.each(['2.0', '2.1'])('control in a "%s" model is F06, at every level', (version) => {
    const m = v2(version, { type: 'approval' });
    m.nodes.push({ id: 'sub', type: 'subProcess', name: 'Bestellung', nodes: [{ ...step({ type: 'approval' }), id: 'b' }], edges: [] });
    expect(errs(m)).toEqual([f06('/nodes/0/control'), f06('/nodes/1/nodes/0/control')]);
  });

  test('the later fields of one node come in the order system, dataAccess, control; 2.1 has the first two', () => {
    const m = v2('2.0', { type: 'approval' });
    Object.assign(m.nodes[0], { system: 's', dataAccess: [] });
    expect(errs(m).map((e) => [e.path, e.params.version])).toEqual([['/nodes/0/system', '2.1'], ['/nodes/0/dataAccess', '2.1'], ['/nodes/0/control', '2.2']]);
    expect(errs({ ...m, $schemaVersion: '2.1' })).toEqual([f06('/nodes/0/control')]);
    expect(errs({ ...m, $schemaVersion: '2.2' })).toEqual([]);
  });
});

describe('migrate', () => {
  const model = (node) => ({ id: 'p', name: 'Bestellung', lanes: [{ id: 'l', name: 'Einkauf' }], nodes: [{ id: 'a', type: 'userTask', name: 'Bestellung freigeben', lane: 'l', ...node }], edges: [] });

  test('a model with control becomes 2.2 and keeps it, also below the top level', () => {
    const control = { type: 'approval', secures: ['a'] };
    const top = migrateModel(model({ control }));
    expect([top.model.$schemaVersion, top.model.nodes[0].control]).toEqual(['2.2', control]);
    const nested = migrateModel(model({ type: 'subProcess', nodes: [{ id: 'b', type: 'userTask', name: 'Betrag freigeben', control }], edges: [] }));
    expect([nested.model.$schemaVersion, nested.model.nodes[0].nodes[0].control]).toEqual(['2.2', control]);
  });

  test('without control the version stays', () => {
    expect(migrateModel(model({})).model.$schemaVersion).toBe('2.0');
    expect(migrateModel(model({ system: 'ERP' })).model.$schemaVersion).toBe('2.1');
  });
});
