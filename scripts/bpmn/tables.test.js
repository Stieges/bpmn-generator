/**
 * buildTables: the responsibility matrix and the data access table of a format 2.x model, as a
 * structure. Read-only: computed from the checked model and its catalogue, never from a view.
 * Rows follow topologicalFlowOrder (topology.js) per container, subprocess children directly
 * after their subprocess.
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTables, normalizeMatrixBy, formatTablesMarkdown, tablesLabels, tablesLocaleOf } from './tables.js';
import { CFG } from '../shared/utils.js';
import { resolveFields, formLanes, unitKeyOf, UNIT_UNKNOWN } from './model-v2.js';
import { topologicalFlowOrder } from './topology.js';
import { loadCatalog } from '../shared/catalog.js';

const root = resolvePath(dirname(fileURLToPath(import.meta.url)), '../..');
const fixture = (name) => resolvePath(root, 'tests/fixtures-v2', name);
const readModel = (name) => JSON.parse(readFileSync(fixture(name), 'utf8'));
const copy = (v) => JSON.parse(JSON.stringify(v));
const deepFreeze = (v) => { if (v && typeof v === 'object') { Object.values(v).forEach(deepFreeze); Object.freeze(v); } return v; };

const BESTELLUNG = readModel('bestellung.json');
const BESTELLUNG_CAT = loadCatalog(fixture('bestellung-catalog.json'));
const rowsOf = (matrix) => matrix.rows.map((r) => [r.id, r.cells]);
const ok = (model, options) => {
  const out = buildTables(model, options);
  expect(out.errors).toEqual([]);
  return out.tables;
};

describe('buildTables — the responsibility matrix', () => {
  test('bestellung, by role', () => {
    const out = buildTables(copy(BESTELLUNG), { catalog: BESTELLUNG_CAT });
    expect(out.errors).toEqual([]);
    const t = out.tables;
    expect(t.title).toBe('Bestellung abwickeln');
    expect(t.by).toBe('role');
    expect(t.processes.map((p) => ({ id: p.id, name: p.name }))).toEqual([{ id: 'Process_Bestellung', name: 'Bestellung abwickeln' }]);
    const [p] = t.processes;
    expect(p.matrix.columns).toEqual([
      { id: 'sb_einkauf', name: 'Sachbearbeitung Einkauf' },
      { id: 'leitung', name: 'Abteilungsleitung' },
      { id: 'zahlung', name: 'Zahlungsverkehr' },
    ]);
    expect(rowsOf(p.matrix)).toEqual([
      ['pruefen', [['D'], [], []]],
      ['rueck', [['I'], ['D'], []]],
      ['zahlen', [[], [], ['D']]],
    ]);
    expect(p.matrix.rows.map((r) => [r.name, r.type])).toEqual([
      ['Auftrag prüfen', 'userTask'], ['Lieferant klären', 'userTask'], ['Zahlung anweisen', 'userTask'],
    ]);
    expect(p.matrix.rows.every((r) => Array.isArray(r.path) && r.path.length === 0)).toBe(true);
    expect(p.dataAccess).toBeNull();
    expect(t.scheme).toEqual({
      name: 'demi',
      types: [
        { key: 'D', label: 'Durchführung' }, { key: 'E', label: 'Ergebnisverantwortung' },
        { key: 'M', label: 'Mitarbeit' }, { key: 'I', label: 'Information' },
      ],
    });
    expect(t.notes).toEqual([]);
    expect(t.locale).toBe('en');
    expect(Object.keys(t)).toEqual(['title', 'by', 'locale', 'collaboration', 'scheme', 'processes', 'notes']);
  });

  test('bestellung, by unit: the keys of one unit merge in scheme order', () => {
    const t = ok(copy(BESTELLUNG), { catalog: BESTELLUNG_CAT, by: 'unit' });
    expect(t.by).toBe('unit');
    const [p] = t.processes;
    expect(p.matrix.columns).toEqual([{ id: 'abt_einkauf', name: 'Einkauf' }, { id: 'abt_buchhaltung', name: 'Buchhaltung' }]);
    expect(rowsOf(p.matrix)).toEqual([
      ['pruefen', [['D'], []]],
      ['rueck', [['D', 'I'], []]],
      ['zahlen', [[], ['D']]],
    ]);
  });

  test('topological order, not model order: nodes reversed', () => {
    const m = copy(BESTELLUNG);
    m.nodes.reverse();
    expect(m.nodes.filter((n) => n.type === 'userTask').map((n) => n.id)).toEqual(['zahlen', 'rueck', 'pruefen']);
    const t = ok(m, { catalog: BESTELLUNG_CAT });
    expect(t.processes[0].matrix.rows.map((r) => r.id)).toEqual(['pruefen', 'rueck', 'zahlen']);
  });

  test('topological order, not edge order: gw→zahlen and gw→rueck swapped still gives pruefen, rueck, zahlen', () => {
    const m = copy(BESTELLUNG);
    const i = m.edges.findIndex((e) => e.source === 'gw' && e.target === 'rueck');
    const j = m.edges.findIndex((e) => e.source === 'gw' && e.target === 'zahlen');
    [m.edges[i], m.edges[j]] = [m.edges[j], m.edges[i]];
    expect(m.edges.filter((e) => e.source === 'gw').map((e) => e.target)).toEqual(['zahlen', 'rueck']);
    const t = ok(m, { catalog: BESTELLUNG_CAT });
    expect(t.processes[0].matrix.rows.map((r) => r.id)).toEqual(['pruefen', 'rueck', 'zahlen']);
  });

  test('automatic-steps: activities without assignments are empty rows', () => {
    const t = ok(readModel('automatic-steps.json'), { catalog: loadCatalog(fixture('automatic-steps-catalog.json')) });
    const [p] = t.processes;
    expect(p.matrix.columns).toEqual([{ id: 'clerk', name: 'Case worker' }, { id: 'teamlead', name: 'Team lead' }]);
    expect(rowsOf(p.matrix)).toEqual([
      ['register', [[], []]],
      ['check', [['D'], []]],
      ['approve', [[], ['D']]],
      ['send', [[], []]],
      ['file', [['D'], []]],
    ]);
  });

  test('automatic-steps: an automatic step without performer is marked; every other row is not', () => {
    const t = ok(readModel('automatic-steps.json'), { catalog: loadCatalog(fixture('automatic-steps-catalog.json')) });
    const rows = t.processes[0].matrix.rows;
    expect(rows.map((r) => [r.id, r.automatic])).toEqual([
      ['register', true], ['check', false], ['approve', false], ['send', true], ['file', false],
    ]);
    expect(rows.some((r) => 'system' in r)).toBe(false);
    expect(Object.keys(rows[0])).toEqual(['id', 'name', 'type', 'path', 'automatic', 'cells']);
  });

  test('automatic: a task with only non-performer assignments is automatic, one with a performer is not; the recorded system is named', () => {
    const model = {
      $schemaVersion: '2.1', id: 'Process_Room', name: 'Book a room', language: 'en',
      nodes: [
        { id: 'start', type: 'startEvent', name: 'Request received', assignments: [{ type: 'D', actor: 'desk' }] },
        { id: 'find', type: 'serviceTask', name: 'Find a free room', system: 's_rooms', assignments: [{ type: 'I', actor: 'desk' }] },
        { id: 'hold', type: 'scriptTask', name: 'Hold the room', system: 's_rooms', assignments: [{ type: 'D', actor: 'desk' }] },
        { id: 'tell', type: 'sendTask', name: 'Send the booking' },
        { id: 'note', type: 'userTask', name: 'Note the booking' },
        { id: 'end', type: 'endEvent', name: 'Room booked' },
      ],
      edges: [
        { source: 'start', target: 'find' }, { source: 'find', target: 'hold' }, { source: 'hold', target: 'tell' },
        { source: 'tell', target: 'note' }, { source: 'note', target: 'end' },
      ],
    };
    const catalog = { actors: [{ id: 'desk', name: 'Front desk', kind: 'role' }], systems: [{ id: 's_rooms', name: 'Room planner' }] };
    const t = ok(model, { catalog });
    const rows = t.processes[0].matrix.rows;
    expect(rows.map((r) => [r.id, r.automatic, r.system])).toEqual([
      ['start', false, undefined],
      ['find', true, { id: 's_rooms', name: 'Room planner' }],
      ['hold', false, undefined],
      ['tell', true, undefined],
      ['note', false, undefined],
    ]);
    expect(formatTablesMarkdown(t).split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Step'))).toEqual([
      '| Request received | D |',
      '| Find a free room (automatic, Room planner) | I |',
      '| Hold the room | D |',
      '| Send the booking (automatic) |  |',
      '| Note the booking |  |',
    ]);
  });

  test('message-hub: a collaboration; events with assignments are rows', () => {
    const t = ok(readModel('message-hub.json'), { catalog: loadCatalog(fixture('message-hub-catalog.json')) });
    expect(t.title).toBe('Collaboration');
    expect(t.processes.map((p) => [p.id, p.name])).toEqual([['Pool_Desk', 'Service desk']]);
    const [p] = t.processes;
    expect(p.matrix.rows.map((r) => r.id)).toEqual(['s', 'a', 'b', 'c', 'd', 'e', 'z']);
    expect(p.matrix.columns.map((c) => c.id)).toEqual(['clerk', 'reviewer']);
    const cells = Object.fromEntries(rowsOf(p.matrix));
    expect(cells.s).toEqual([['D'], []]);
    expect(cells.c).toEqual([[], ['D']]);
  });

  test('nested: the child row follows its subprocess, with the path of the enclosing subprocess', () => {
    const m = copy(BESTELLUNG);
    m.nodes.splice(3, 0, {
      id: 'lief', type: 'subProcess', name: 'Lieferung prüfen', isExpanded: true,
      nodes: [{ id: 'zaehlen', type: 'userTask', name: 'Ware zählen', assignments: [{ type: 'D', actor: 'sb_einkauf' }] }],
    });
    m.edges = m.edges.filter((e) => !(e.source === 'pruefen' && e.target === 'gw'));
    m.edges.push({ source: 'pruefen', target: 'lief' }, { source: 'lief', target: 'gw' });
    const t = ok(m, { catalog: BESTELLUNG_CAT });
    const rows = t.processes[0].matrix.rows;
    expect(rows.map((r) => [r.id, r.path])).toEqual([
      ['pruefen', []], ['lief', []], ['zaehlen', ['Lieferung prüfen']], ['rueck', []], ['zahlen', []],
    ]);
    expect(rows[1].cells).toEqual([[], [], []]);
    expect(rows[2].cells).toEqual([['D'], [], []]);
  });

  test('a frozen collaboration with an expanded subprocess listed out of order: rows in topological order at both levels', () => {
    const model = deepFreeze({
      $schemaVersion: '2.0',
      pools: [{
        id: 'Pool_Lager', name: 'Wareneingang',
        nodes: [
          { id: 'ende', type: 'endEvent', name: 'Ware eingelagert' },
          {
            id: 'sp', type: 'subProcess', name: 'Lieferung prüfen', isExpanded: true,
            nodes: [
              { id: 'c2', type: 'userTask', name: 'Menge abgleichen', assignments: [{ type: 'D', actor: 'leitung' }] },
              { id: 'ce', type: 'endEvent', name: 'Geprüft' },
              { id: 'cs', type: 'startEvent', name: 'Lieferung da' },
              { id: 'c1', type: 'userTask', name: 'Ware zählen', assignments: [{ type: 'D', actor: 'sb_einkauf' }] },
            ],
            edges: [{ source: 'cs', target: 'c1' }, { source: 'c1', target: 'c2' }, { source: 'c2', target: 'ce' }],
          },
          { id: 'start', type: 'startEvent', name: 'Ware angeliefert', assignments: [{ type: 'D', actor: 'sb_einkauf' }] },
          { id: 'annehmen', type: 'userTask', name: 'Ware annehmen', assignments: [{ type: 'D', actor: 'sb_einkauf' }] },
        ],
        edges: [{ source: 'start', target: 'annehmen' }, { source: 'annehmen', target: 'sp' }, { source: 'sp', target: 'ende' }],
      }],
    });
    const catalog = deepFreeze(copy(BESTELLUNG_CAT));
    const before = JSON.stringify(model);
    const t = ok(model, { catalog });
    expect(JSON.stringify(model)).toBe(before);
    expect(t.title).toBe('Collaboration');
    const [p] = t.processes;
    expect([p.id, p.name]).toEqual(['Pool_Lager', 'Wareneingang']);
    expect(p.matrix.rows.map((r) => [r.id, r.path])).toEqual([
      ['start', []], ['annehmen', []], ['sp', []], ['c1', ['Lieferung prüfen']], ['c2', ['Lieferung prüfen']],
    ]);
    expect(p.matrix.columns.map((c) => c.id)).toEqual(['sb_einkauf', 'leitung']);
  });

  test('a boundary event row comes after its host', () => {
    const model = {
      $schemaVersion: '2.0', id: 'Process_Frist', name: 'Frist überwachen',
      nodes: [
        { id: 'start', type: 'startEvent', name: 'Bestellung eingegangen' },
        { id: 'pruefen', type: 'userTask', name: 'Auftrag prüfen', assignments: [{ type: 'D', actor: 'sb_einkauf' }] },
        { id: 'zahlen', type: 'userTask', name: 'Zahlung anweisen', assignments: [{ type: 'D', actor: 'zahlung' }] },
        { id: 'end', type: 'endEvent', name: 'Auftrag erledigt' },
        { id: 'mahnen', type: 'userTask', name: 'Lieferant mahnen', assignments: [{ type: 'D', actor: 'leitung' }] },
        { id: 'frist', type: 'boundaryEvent', marker: 'timer', name: 'Zwei Tage vergangen', attachedTo: 'pruefen', cancelActivity: false, assignments: [{ type: 'D', actor: 'leitung' }] },
      ],
      edges: [
        { source: 'start', target: 'pruefen' }, { source: 'pruefen', target: 'zahlen' }, { source: 'zahlen', target: 'end' },
        { source: 'frist', target: 'mahnen' }, { source: 'mahnen', target: 'end' },
      ],
    };
    const t = ok(model, { catalog: BESTELLUNG_CAT });
    const ids = t.processes[0].matrix.rows.map((r) => r.id);
    // the boundary event is a successor of its host; ties among ready nodes go to the smaller model index
    expect(ids).toEqual(['pruefen', 'zahlen', 'frist', 'mahnen']);
    expect(t.processes[0].matrix.rows[2].type).toBe('boundaryEvent');
  });

  test('unit column of a kind-less actor without unit: the placeholder column, last', () => {
    const catalog = copy(BESTELLUNG_CAT);
    catalog.actors.push({ id: 'extern', name: 'Externer Dienst' });
    const m = copy(BESTELLUNG);
    m.nodes.find((n) => n.id === 'zahlen').assignments = [{ type: 'D', actor: 'extern' }];
    const t = ok(m, { catalog, by: 'unit' });
    const cols = t.processes[0].matrix.columns;
    expect(cols).toEqual([{ id: 'abt_einkauf', name: 'Einkauf' }, { id: '_unitUnknown', name: '(Einheit nicht erhoben)' }]);
    expect(cols.at(-1).id).toBe(UNIT_UNKNOWN);
    expect(Object.fromEntries(rowsOf(t.processes[0].matrix)).zahlen).toEqual([[], ['D']]);
  });

  test('a missing or empty name falls back to the id (title, process, step)', () => {
    const m = copy(BESTELLUNG);
    m.name = '';
    delete m.nodes.find((n) => n.id === 'zahlen').name;
    const t = ok(m, { catalog: BESTELLUNG_CAT });
    expect(t.title).toBe('Process_Bestellung');
    expect(t.processes[0].name).toBe('Process_Bestellung');
    expect(t.processes[0].matrix.rows.at(-1).name).toBe('zahlen');
  });

  test('a blank name (whitespace only) falls back to the id everywhere', () => {
    const m = copy(BESTELLUNG);
    m.name = ' \t ';
    m.nodes.find((n) => n.id === 'zahlen').name = '   ';
    const t = ok(m, { catalog: BESTELLUNG_CAT });
    expect(t.title).toBe('Process_Bestellung');
    expect(t.processes[0].name).toBe('Process_Bestellung');
    expect(t.processes[0].matrix.rows.at(-1).name).toBe('zahlen');
    const cat = copy(BESTELLUNG_CAT);
    cat.actors.find((a) => a.id === 'zahlung').name = '  ';
    cat.actors.find((a) => a.id === 'abt_buchhaltung').name = ' ';
    const byRole = ok(copy(BESTELLUNG), { catalog: cat });
    expect(byRole.processes[0].matrix.columns.at(-1).name).toBe('zahlung');
    const byUnit = ok(copy(BESTELLUNG), { catalog: cat, by: 'unit' });
    expect(byUnit.processes[0].matrix.columns.map((c) => c.name)).toContain('abt_buchhaltung');
  });

  describe('unit columns agree with the unit lanes', () => {
    const check = (model, catalog) => {
      const t = ok(copy(model), { catalog, by: 'unit' });
      const r = resolveFields(copy(model), { catalog: copy(catalog) });
      expect(r.errors).toEqual([]);
      const out = formLanes(r.lc, r.resolved, { lanes: 'unit' });
      expect(out.errors).toEqual([]);
      const laneActor = new Map(out.lc.lanes.map((l) => [l.id, l._laneActor]));
      const { columns, rows } = t.processes[0].matrix;
      let checked = 0;
      for (const n of out.lc.nodes) {
        const performer = (n._assignments ?? []).find((a) => a.type === r.resolved.performsType);
        if (!performer) continue;
        const row = rows.find((x) => x.id === n.id);
        const col = row.cells.findIndex((c) => c.includes(r.resolved.performsType));
        expect([n.id, columns[col].id]).toEqual([n.id, laneActor.get(n.lane)]);
        expect(columns[col].id).toBe(unitKeyOf(r.resolved, performer.actor));
        checked += 1;
      }
      return checked;
    };
    test('bestellung', () => {
      expect(check(BESTELLUNG, BESTELLUNG_CAT)).toBe(3);
    });
    test('organigramm', () => {
      expect(check(readModel('organigramm.json'), loadCatalog(fixture('organigramm-catalog.json')))).toBe(3);
    });
    test('kind-less units: one named as another actor\'s unit, one with its own partOf', () => {
      const catalog = {
        actors: [
          { id: 'lager', name: 'Lager' },
          { id: 'versand', name: 'Versand', partOf: 'lager' },
          { id: 'sb_lager', name: 'Sachbearbeitung Lager', kind: 'role', unit: 'lager' },
        ],
      };
      const m = copy(BESTELLUNG);
      delete m.catalog;
      const set = (id, assignments) => { m.nodes.find((n) => n.id === id).assignments = assignments; };
      set('pruefen', [{ type: 'D', actor: 'sb_lager' }]);
      set('rueck', [{ type: 'D', actor: 'lager' }, { type: 'I', actor: 'versand' }]);
      set('zahlen', [{ type: 'D', actor: 'versand' }]);
      expect(check(m, catalog)).toBe(3);
      const t = ok(copy(m), { catalog, by: 'unit' });
      expect(t.processes[0].matrix.columns).toEqual([{ id: 'lager', name: 'Lager' }, { id: 'versand', name: 'Versand' }]);
      expect(rowsOf(t.processes[0].matrix)).toEqual([
        ['pruefen', [['D'], []]],
        ['rueck', [['D'], ['I']]],
        ['zahlen', [[], ['D']]],
      ]);
    });
  });
});

describe('buildTables — the data access table', () => {
  test('bestellung-daten', () => {
    const t = ok(readModel('bestellung-daten.json'), { catalog: loadCatalog(fixture('bestellung-daten-catalog.json')) });
    const { dataAccess } = t.processes[0];
    expect(dataAccess.columns).toEqual([
      { id: 'd_bestellung', name: 'Bestellung', kind: 'object', layer: 'business' },
      { id: 'd_rechnungen', name: 'Rechnungen', kind: 'object', isCollection: true },
      { id: 'd_register', name: 'Bestellregister', kind: 'store', layer: 'technical' },
    ]);
    expect(dataAccess.rows.map((r) => [r.id, r.cells])).toEqual([
      ['pruefen', [['read'], [], ['write']]],
      ['rueck', [['unrecorded'], [], []]],
      ['zahlen', [['read'], ['read', 'write'], []]],
    ]);
    expect(dataAccess.rows.map((r) => [r.name, r.type, r.path])).toEqual([
      ['Auftrag prüfen', 'userTask', []], ['Lieferant klären', 'userTask', []], ['Zahlung anweisen', 'userTask', []],
    ]);
  });
});

describe('buildTables — refusals and purity', () => {
  test('resolve errors give no tables', () => {
    const m = copy(BESTELLUNG);
    m.nodes.find((n) => n.id === 'pruefen').assignments = [{ type: 'D', actor: 'niemand' }];
    expect(buildTables(m, { catalog: BESTELLUNG_CAT })).toEqual({
      errors: ['[C01] node "pruefen": actor "niemand" is not in the catalogue'],
      tables: null,
    });
  });

  test('neither argument is changed', () => {
    const model = deepFreeze(readModel('bestellung-daten.json'));
    const catalog = deepFreeze(loadCatalog(fixture('bestellung-daten-catalog.json')));
    const t = ok(model, { catalog, by: 'unit' });
    expect(rowsOf(t.processes[0].matrix)).toEqual([
      ['pruefen', [['D'], []]],
      ['rueck', [['D', 'I'], []]],
      ['zahlen', [[], ['D']]],
    ]);
    expect(t.processes[0].dataAccess.rows.length).toBe(3);
  });

  test('a 1.x model throws', () => {
    const v1 = JSON.parse(readFileSync(resolvePath(root, 'tests/fixtures/simple-approval.json'), 'utf8'));
    expect(() => buildTables(v1)).toThrow(new TypeError('tables apply to format 2.x models only'));
  });

  test('an unknown level throws', () => {
    expect(() => buildTables(copy(BESTELLUNG), { catalog: BESTELLUNG_CAT, by: 'person' }))
      .toThrow(new TypeError('unknown matrix level "person"; use "role" or "unit"'));
    expect(() => normalizeMatrixBy('person')).toThrow(TypeError);
  });

  test('normalizeMatrixBy', () => {
    expect(normalizeMatrixBy('role')).toBe('role');
    expect(normalizeMatrixBy('unit')).toBe('unit');
    expect(normalizeMatrixBy(undefined)).toBe('role');
    expect(() => normalizeMatrixBy(null)).toThrow(new TypeError('unknown matrix level "null"; use "role" or "unit"'));
    expect(() => normalizeMatrixBy('Unit')).toThrow(new TypeError('unknown matrix level "Unit"; use "role" or "unit"'));
  });
});

describe('topologicalFlowOrder', () => {
  const n = (id, type = 'userTask', extra = {}) => ({ id, type, ...extra });
  const e = (source, target) => ({ source, target });

  test('Kahn order, ties by model index, back edges ignored, input unchanged', () => {
    const nodes = deepFreeze([n('b'), n('end', 'endEvent'), n('gw', 'exclusiveGateway'), n('a'), n('start', 'startEvent')]);
    const edges = deepFreeze([e('start', 'a'), e('a', 'gw'), e('gw', 'b'), e('gw', 'end'), e('b', 'a')]);
    const out = topologicalFlowOrder(nodes, edges);
    expect(out.map((x) => x.id)).toEqual(['start', 'a', 'gw', 'b', 'end']);
    expect(out[0]).toBe(nodes[4]);
    expect(nodes.map((x) => x.id)).toEqual(['b', 'end', 'gw', 'a', 'start']);
  });

  test('nodes without flows keep model order among the ready ones; edges to unknown nodes are ignored', () => {
    const nodes = [n('x'), n('start', 'startEvent'), n('y'), n('t')];
    const out = topologicalFlowOrder(nodes, [e('start', 't'), e('t', 'ghost'), e('ghost', 'x')]);
    expect(out.map((v) => v.id)).toEqual(['x', 'start', 'y', 't']);
  });

  test('a boundary event is a successor of its host; a path back to the host does not stall', () => {
    const nodes = [n('be', 'boundaryEvent', { attachedTo: 'h' }), n('s', 'startEvent'), n('h'), n('r'), n('z', 'endEvent')];
    const out = topologicalFlowOrder(nodes, [e('s', 'h'), e('h', 'z'), e('be', 'r'), e('r', 'h')]);
    expect(out.map((v) => v.id)).toEqual(['s', 'h', 'be', 'r', 'z']);
  });

  test('a boundary event follows its host without a start event, also when it comes first with a flow back to the host', () => {
    const nodes = [n('be', 'boundaryEvent', { attachedTo: 'h' }), n('h'), n('r')];
    expect(topologicalFlowOrder(nodes, [e('be', 'r'), e('r', 'h')]).map((v) => v.id)).toEqual(['h', 'be', 'r']);
  });

  test('a cycle with several entries follows the search over the listed flows', () => {
    const nodes = [n('s', 'startEvent'), n('a'), n('b')];
    expect(topologicalFlowOrder(nodes, [e('s', 'a'), e('s', 'b'), e('a', 'b'), e('b', 'a')]).map((v) => v.id)).toEqual(['s', 'a', 'b']);
    expect(topologicalFlowOrder(nodes, [e('s', 'b'), e('s', 'a'), e('a', 'b'), e('b', 'a')]).map((v) => v.id)).toEqual(['s', 'b', 'a']);
  });

  test('empty input', () => {
    expect(topologicalFlowOrder([], undefined)).toEqual([]);
  });
});

const HUB_MD = [
  '# Collaboration',
  '',
  '## Service desk',
  '',
  '### Responsibility matrix (by role)',
  '',
  '| Step | Clerk | Reviewer |',
  '|---|---|---|',
  '| Case received | D |  |',
  '| Inform customer | D |  |',
  '| Request report | D |  |',
  '| Report received |  | D |',
  '| Review report |  | D |',
  '| Notify carrier |  | D |',
  '| Case closed |  | D |',
  '',
  'Scheme demi: D = Durchführung, E = Ergebnisverantwortung, M = Mitarbeit, I = Information',
  '',
].join('\n');
const COLLAB_MD = [
  '# Collaboration',
  '',
  '## Order desk',
  '',
  '### Responsibility matrix (by role)',
  '',
  '| Step | Sachbearbeitung Einkauf |',
  '|---|---|',
  '| Receive order | D |',
  '',
  'Scheme demi: D = Durchführung, E = Ergebnisverantwortung, M = Mitarbeit, I = Information',
  '',
  '### Data access',
  '',
  '| Step | Bestellung |',
  '|---|---|',
  '| Receive order | R |',
  '',
  '- Bestellung: data object, business',
  '',
  'R = read, W = write, ? = access not recorded',
  '',
  '## Warehouse',
  '',
  '### Responsibility matrix (by role)',
  '',
  'No assignments recorded.',
  '',
].join('\n');

describe('formatTablesMarkdown', () => {
  const md = (model, catalogFile, options = {}) => {
    const t = ok(model, { catalog: loadCatalog(fixture(catalogFile)), ...options });
    return formatTablesMarkdown(t);
  };
  const MATRIX_ROLE = [
    '## Responsibility matrix (by role)',
    '',
    '| Step | Sachbearbeitung Einkauf | Abteilungsleitung | Zahlungsverkehr |',
    '|---|---|---|---|',
    '| Auftrag prüfen | D |  |  |',
    '| Lieferant klären | I | D |  |',
    '| Zahlung anweisen |  |  | D |',
    '',
    'Scheme demi: D = Durchführung, E = Ergebnisverantwortung, M = Mitarbeit, I = Information',
  ];

  test('bestellung, by role: the exact text', () => {
    expect(md(copy(BESTELLUNG), 'bestellung-catalog.json')).toBe(['# Bestellung abwickeln', '', ...MATRIX_ROLE, ''].join('\n'));
  });

  test('bestellung, by unit', () => {
    expect(md(copy(BESTELLUNG), 'bestellung-catalog.json', { by: 'unit' })).toBe([
      '# Bestellung abwickeln',
      '',
      '## Responsibility matrix (by unit)',
      '',
      '| Step | Einkauf | Buchhaltung |',
      '|---|---|---|',
      '| Auftrag prüfen | D |  |',
      '| Lieferant klären | D, I |  |',
      '| Zahlung anweisen |  | D |',
      '',
      'Scheme demi: D = Durchführung, E = Ergebnisverantwortung, M = Mitarbeit, I = Information',
      '',
    ].join('\n'));
  });

  test('bestellung-daten: the matrix, then the data access table', () => {
    expect(md(readModel('bestellung-daten.json'), 'bestellung-daten-catalog.json')).toBe([
      '# Bestellung abwickeln',
      '',
      ...MATRIX_ROLE,
      '',
      '## Data access',
      '',
      '| Step | Bestellung | Rechnungen | Bestellregister |',
      '|---|---|---|---|',
      '| Auftrag prüfen | R |  | W |',
      '| Lieferant klären | ? |  |  |',
      '| Zahlung anweisen | R | R, W |  |',
      '',
      '- Bestellung: data object, business',
      '- Rechnungen: data object, collection',
      '- Bestellregister: data store, technical',
      '',
      'R = read, W = write, ? = access not recorded',
      '',
    ].join('\n'));
  });

  test('message-hub: a collaboration has one section per process one level down', () => {
    const out = md(readModel('message-hub.json'), 'message-hub-catalog.json');
    expect(out).toBe(HUB_MD);
  });

  test('an inline collaboration: a heading per modelled pool, no section for the collapsed pool', () => {
    const m = {
      $schemaVersion: '2.1',
      pools: [
        {
          id: 'Pool_Desk', name: 'Order desk',
          nodes: [
            { id: 'rec', type: 'userTask', name: 'Receive order', assignments: [{ type: 'D', actor: 'sb_einkauf' }],
              dataAccess: [{ data: 'd_bestellung', access: 'read' }] },
          ],
          edges: [],
        },
        { id: 'Pool_Store', name: 'Warehouse', nodes: [{ id: 'pick', type: 'serviceTask', name: 'Pick items' }], edges: [] },
      ],
      collapsedPools: [{ id: 'P_Customer', name: 'Customer' }],
    };
    expect(md(m, 'bestellung-daten-catalog.json')).toBe(COLLAB_MD);
  });

  test('config labels go through the cell escape', () => {
    const saved = { ...CFG.tables.en };
    try {
      Object.assign(CFG.tables.en, { matrixTitle: 'Matrix | one', noAssignments: 'None *yet*', checks: 'Checks_' });
      const m = copy(BESTELLUNG);
      for (const n of m.nodes) delete n.assignments;
      expect(md(m, 'bestellung-catalog.json')).toBe('# Bestellung abwickeln\n\n## Matrix \\| one (by role)\n\nNone \\*yet\\*\n');
      const t = ok(copy(BESTELLUNG), { catalog: BESTELLUNG_CAT });
      expect(formatTablesMarkdown({ ...t, notes: ['x'] }).endsWith('\n\n## Checks\\_\n\n- x\n')).toBe(true);
    } finally { Object.assign(CFG.tables.en, saved); }
  });

  test('tablesLabels: the table of a locale, an unknown one throws', () => {
    expect(tablesLabels()).toBe(CFG.tables.en);
    expect(tablesLabels('en').matrixTitle).toBe('Responsibility matrix');
    expect(tablesLabels('de').matrixTitle).toBe('Verantwortungsmatrix');
    expect(Object.keys(tablesLabels('de')).sort()).toEqual(Object.keys(tablesLabels('en')).sort());
    expect(() => tablesLabels('xx')).toThrow('config.json tables has no locale "xx"');
    expect(() => tablesLabels('locale')).toThrow('config.json tables has no locale "locale"');
  });

  test('no assignments: the heading and one line, no table and no legend', () => {
    const m = copy(BESTELLUNG);
    for (const n of m.nodes) delete n.assignments;
    expect(md(m, 'bestellung-catalog.json')).toBe([
      '# Bestellung abwickeln', '', '## Responsibility matrix (by role)', '', 'No assignments recorded.', '',
    ].join('\n'));
  });

  test('escaping: pipes, line breaks, soft hyphens and emphasis characters in names', () => {
    const m = readModel('bestellung-daten.json');
    m.nodes.find((n) => n.id === 'pruefen').name = 'Ware\nprüfen';
    m.nodes.find((n) => n.id === 'rueck').name = '*Eil*auftrag';
    const cat = JSON.parse(readFileSync(fixture('bestellung-daten-catalog.json'), 'utf8'));
    const actor = cat.actors.find((a) => a.id === 'leitung');
    actor.name = 'Einkauf | Lager';
    const item = cat.data.find((d) => d.id === 'd_register');
    item.name = 'Bestell\u00adregister';
    const out = formatTablesMarkdown(ok(m, { catalog: cat }));
    expect(out).toBe([
  '# Bestellung abwickeln',
  '',
  '## Responsibility matrix (by role)',
  '',
  '| Step | Sachbearbeitung Einkauf | Einkauf \\| Lager | Zahlungsverkehr |',
  '|---|---|---|---|',
  '| Ware prüfen | D |  |  |',
  '| \\*Eil\\*auftrag | I | D |  |',
  '| Zahlung anweisen |  |  | D |',
  '',
  'Scheme demi: D = Durchführung, E = Ergebnisverantwortung, M = Mitarbeit, I = Information',
  '',
  '## Data access',
  '',
  '| Step | Bestellung | Rechnungen | Bestellregister |',
  '|---|---|---|---|',
  '| Ware prüfen | R |  | W |',
  '| \\*Eil\\*auftrag | ? |  |  |',
  '| Zahlung anweisen | R | R, W |  |',
  '',
  '- Bestellung: data object, business',
  '- Rechnungen: data object, collection',
  '- Bestellregister: data store, technical',
  '',
  'R = read, W = write, ? = access not recorded',
  '',
].join('\n'));
  });

  test('a name with backticks, angle brackets and a leading marker is escaped as measured', () => {
    const m = copy(BESTELLUNG);
    m.nodes.find((n) => n.id === 'pruefen').name = 'Code `x` <b>';
    const out = md(m, 'bestellung-catalog.json');
    expect(out.split('\n').filter((l) => l.startsWith('| Code'))).toEqual(['| Code \\`x\\` \\<b> | D |  |  |']);
  });

  test('nested: the child row shows its path', () => {
    const m = copy(BESTELLUNG);
    m.nodes.splice(3, 0, {
      id: 'lief', type: 'subProcess', name: 'Lieferung prüfen', isExpanded: true,
      nodes: [{ id: 'zaehlen', type: 'userTask', name: 'Ware zählen', assignments: [{ type: 'D', actor: 'sb_einkauf' }] }],
    });
    m.edges = m.edges.filter((e) => !(e.source === 'pruefen' && e.target === 'gw'));
    m.edges.push({ source: 'pruefen', target: 'lief' }, { source: 'lief', target: 'gw' });
    const out = md(m, 'bestellung-catalog.json');
    expect(out).toContain('| Lieferung prüfen / Ware zählen | D |  |  |');
    expect(out).toContain('| Lieferung prüfen |  |  |  |');
  });

  test('a step without name shows its id; every table line has columns + 1 unescaped pipes', () => {
    const m = readModel('bestellung-daten.json');
    delete m.nodes.find((n) => n.id === 'zahlen').name;
    const cat = JSON.parse(readFileSync(fixture('bestellung-daten-catalog.json'), 'utf8'));
    cat.actors.find((a) => a.id === 'zahlung').name = 'A|B\u00ad|C';
    cat.data.find((d) => d.id === 'd_rechnungen').name = 'Re|chnun\u00adgen';
    const out = formatTablesMarkdown(ok(m, { catalog: cat }));
    expect(out).toContain('| zahlen | ');
    expect(out).toContain('A\\|B\\|C');
    const unescapedPipes = (line) => (line.replace(/\\\|/g, '').match(/\|/g) ?? []).length;
    const lines = out.split('\n');
    const tables = [];
    for (const line of lines) {
      if (line.startsWith('|')) { (tables.at(-1)?.open ? tables.at(-1) : tables[tables.push({ open: true, lines: [] }) - 1]).lines.push(line); } else if (tables.length) tables.at(-1).open = false;
    }
    expect(tables).toHaveLength(2);
    for (const { lines: tl } of tables) {
      const n = unescapedPipes(tl[0]);
      expect(n).toBeGreaterThan(2);
      for (const l of tl) expect(unescapedPipes(l)).toBe(n);
    }
    expect(unescapedPipes(tables[0].lines[0])).toBe(5);
    expect(unescapedPipes(tables[1].lines[0])).toBe(5);
  });

  test('notes become a Checks section at the end; without notes none', () => {
    const t = ok(copy(BESTELLUNG), { catalog: BESTELLUNG_CAT });
    expect(formatTablesMarkdown(t)).not.toContain('Checks');
    const withNotes = formatTablesMarkdown({ ...t, notes: ['[C09] one', 'two | three'] });
    expect(withNotes.endsWith('\n\n## Checks\n\n- [C09] one\n- two \\| three\n')).toBe(true);
  });
});

describe('the language of the tables follows the model', () => {
  const daten = (language) => {
    const m = readModel('bestellung-daten.json');
    if (language !== undefined) m.language = language;
    return m;
  };
  const DATEN_CAT = () => loadCatalog(fixture('bestellung-daten-catalog.json'));

  test('tablesLocaleOf: de and its regional tags give de, anything else en', () => {
    expect(['de', 'de-AT', 'de-CH'].map(tablesLocaleOf)).toEqual(['de', 'de', 'de']);
    expect(['en', 'en-GB', 'fr', 'deu', 'dex', undefined, null, 42].map(tablesLocaleOf)).toEqual(Array(8).fill('en'));
  });

  test('language de: German words and the letters L and S', () => {
    const t = ok(daten('de'), { catalog: DATEN_CAT() });
    expect(t.locale).toBe('de');
    expect(formatTablesMarkdown(t)).toBe([
      '# Bestellung abwickeln',
      '',
      '## Verantwortungsmatrix (nach Rolle)',
      '',
      '| Schritt | Sachbearbeitung Einkauf | Abteilungsleitung | Zahlungsverkehr |',
      '|---|---|---|---|',
      '| Auftrag prüfen | D |  |  |',
      '| Lieferant klären | I | D |  |',
      '| Zahlung anweisen |  |  | D |',
      '',
      'Schema demi: D = Durchführung, E = Ergebnisverantwortung, M = Mitarbeit, I = Information',
      '',
      '## Datenzugriff',
      '',
      '| Schritt | Bestellung | Rechnungen | Bestellregister |',
      '|---|---|---|---|',
      '| Auftrag prüfen | L |  | S |',
      '| Lieferant klären | ? |  |  |',
      '| Zahlung anweisen | L | L, S |  |',
      '',
      '- Bestellung: Datenobjekt, fachlich',
      '- Rechnungen: Datenobjekt, Sammlung',
      '- Bestellregister: Datenspeicher, technisch',
      '',
      'L = lesen, S = schreiben, ? = Zugriff nicht erhoben',
      '',
    ].join('\n'));
  });

  test('language de: unit level, no assignments, an automatic step, a collaboration title and the checks', () => {
    expect(formatTablesMarkdown(ok(daten('de-CH'), { catalog: DATEN_CAT(), by: 'unit' }))).toContain('## Verantwortungsmatrix (nach Einheit)\n');
    const bare = daten('de');
    for (const n of bare.nodes) delete n.assignments;
    const md = formatTablesMarkdown(ok(bare, { catalog: DATEN_CAT() }));
    expect(md).toContain('\n\nKeine Zuordnungen erfasst.\n\n');
    const collab = {
      $schemaVersion: '2.0', language: 'de',
      pools: [{ id: 'P', name: 'Raumbuchung', nodes: [
        { id: 'a', type: 'userTask', name: 'Raum prüfen', assignments: [{ type: 'D', actor: 'sb_einkauf' }] },
        { id: 'b', type: 'serviceTask', name: 'Raum reservieren' },
      ], edges: [{ source: 'a', target: 'b' }] }],
    };
    const t = ok(collab, { catalog: BESTELLUNG_CAT });
    expect(t.title).toBe('Kollaboration');
    const out = formatTablesMarkdown({ ...t, notes: ['[C09] x'] });
    expect(out.startsWith('# Kollaboration\n\n## Raumbuchung\n\n### Verantwortungsmatrix (nach Rolle)\n')).toBe(true);
    expect(out).toContain('| Raum reservieren (automatisch) |  |');
    expect(out.endsWith('\n\n## Hinweise\n\n- [C09] x\n')).toBe(true);
  });

  test('without language, or with any other, the bytes of before', () => {
    const before = formatTablesMarkdown(ok(daten(), { catalog: DATEN_CAT() }));
    expect(before).toContain('R = read, W = write, ? = access not recorded');
    for (const language of ['en', 'fr', 'en-GB']) {
      const t = ok(daten(language), { catalog: DATEN_CAT() });
      expect(t.locale).toBe('en');
      expect(formatTablesMarkdown(t)).toBe(before);
    }
  });

  test('a structure without locale (built elsewhere) is written in the configured default', () => {
    const { locale, ...rest } = ok(daten('de'), { catalog: DATEN_CAT() });
    expect(locale).toBe('de');
    expect(formatTablesMarkdown(rest)).toContain('## Responsibility matrix (by role)');
  });
});
