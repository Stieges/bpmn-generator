/**
 * The shipped scheme `raci` on the order model: R performs, A and C need an R on the same node.
 * The lanes follow the performer, so they equal those of the demi golden. C09 reports a broken
 * count rule as information: in generate success results, in validateModel, in the tables.
 */
import { describe, test, expect } from '@jest/globals';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runPipeline } from './pipeline.js';
import { validateModel } from './validate.js';
import { responsibilityNotes, resolveFields } from './model-v2.js';
import { buildTables, formatTablesMarkdown } from './tables.js';
import { loadNamedView } from '../shared/view.js';
import { loadCatalog } from '../shared/catalog.js';
import { V2_PAIRS, generateV2 } from '../bench/v2-output-hashes.mjs';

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

  test('an end event that informs: no error, the lanes of the raci model, the assignment in the XML, a matrix row', async () => {
    const m = raciModel();
    m.nodes.find((n) => n.id === 'end').assignments = [{ type: 'I', actor: 'zahlung' }];
    const out = await generate(m);
    expect(out.validation.errors).toEqual([]);
    expect(lanesOf(out.bpmnXml)).toEqual(lanesOf(read('bestellung.rollen.expected.bpmn')));
    expect(out.bpmnXml).toMatch(/<bpmn:endEvent id="end"[\s\S]*?bg:assignment type="I" actor="zahlung"[\s\S]*?<\/bpmn:endEvent>/);
    const { tables } = buildTables(m, { catalog: copy(CATALOG) });
    const rows = tables.processes[0].matrix.rows;
    expect(rows.map((r) => r.id)).toEqual(['pruefen', 'rueck', 'zahlen', 'end']);
    expect(rows.at(-1).cells).toEqual([[], [], ['I']]);
    expect(tables.notes).toEqual([]);
  });

  test('a gateway that informs is still C05', async () => {
    const m = raciModel();
    m.nodes.find((n) => n.id === 'gw').assignments = [{ type: 'I', actor: 'zahlung' }];
    const out = await generate(m);
    expect(out.validation.errors).toEqual(['[C05] gateway "gw": only the performer type "R" is allowed, not "I"']);
  });

  test('two R on one node are C04', async () => {
    const m = setAssignments(raciModel(), 'pruefen', [{ type: 'R', actor: 'sb_einkauf' }, { type: 'R', actor: 'leitung' }]);
    const out = await generate(m);
    expect(out.validation.errors).toEqual(['[C04] node "pruefen" has 2 performers; at most one']);
  });
});

// Model C: as the raci model, but "rueck" has a C without an R and "zahlen" two A.
const modelC = () => {
  const m = copy(MODEL);
  setAssignments(m, 'pruefen', [{ type: 'R', actor: 'sb_einkauf' }, { type: 'A', actor: 'leitung' }]);
  setAssignments(m, 'rueck', [{ type: 'C', actor: 'sb_einkauf' }, { type: 'I', actor: 'zahlung' }]);
  setAssignments(m, 'zahlen', [{ type: 'R', actor: 'zahlung' }, { type: 'A', actor: 'leitung' }, { type: 'A', actor: 'abt_buchhaltung' }]);
  return m;
};
const C09_LINES = [
  '[C09] step "Lieferant klären" (rueck): type "C" needs "R" on the same step (scheme "raci")',
  '[C09] step "Zahlung anweisen" (zahlen): type "A" occurs 2 times; scheme "raci" allows at most 1',
];
const infoFindings = (lines) => lines.map((message) => ({ code: 'C09', severity: 'INFO', message }));
/** A copy whose first container gains an edge to a node that does not exist: the rule S03 blocks it. */
const ruleBlocked = (model) => {
  const m = copy(model);
  const proc = Array.isArray(m.pools) ? m.pools.find((p) => Array.isArray(p.nodes)) : m;
  proc.edges.push({ source: proc.nodes[0].id, target: 'nirgends' });
  return m;
};
const hasC09 = (validation) => JSON.stringify(validation).includes('[C09]');
const SUCCESS_KEYS = ['errors', 'warnings', 'infos', 'advisories', 'metrics', 'xmlWarnings', 'hints', 'findings'];
const BLOCKED_KEYS = ['errors', 'warnings', 'advisories', 'metrics', 'hints', 'findings'];

describe('responsibilityNotes (C09)', () => {
  const notesOf = (model, catalog = CATALOG) => {
    const { lc, resolved, errors } = resolveFields(model, { catalog: copy(catalog) });
    expect(errors).toEqual([]);
    return responsibilityNotes(lc, resolved);
  };

  test('model C: a C without an R, then two A, in model order', () => {
    expect(notesOf(modelC())).toEqual(C09_LINES);
  });

  test('the raci model keeps every count rule: no notes', () => {
    expect(notesOf(raciModel())).toEqual([]);
  });

  test('a scheme without max or requires gives no notes (demi)', () => {
    expect(notesOf(copy(MODEL), JSON.parse(read('bestellung-catalog.json')))).toEqual([]);
  });

  test('several required keys: "needs one of"', () => {
    const catalog = {
      ...JSON.parse(read('bestellung-catalog.json')),
      scheme: { scheme: 'own', types: [
        { key: 'R', label: 'R', performs: true }, { key: 'A', label: 'A' }, { key: 'C', label: 'C', requires: ['R', 'A'] },
      ] },
    };
    const m = copy(MODEL);
    setAssignments(m, 'pruefen', [{ type: 'R', actor: 'sb_einkauf' }]);
    setAssignments(m, 'rueck', [{ type: 'C', actor: 'leitung' }]);
    setAssignments(m, 'zahlen', [{ type: 'A', actor: 'leitung' }, { type: 'C', actor: 'zahlung' }]);
    expect(notesOf(m, catalog)).toEqual(['[C09] step "Lieferant klären" (rueck): type "C" needs one of "R", "A" on the same step (scheme "own")']);
  });

  test('the line names the step and its id; a missing or blank name gives the id alone', () => {
    const m = modelC();
    m.nodes.find((n) => n.id === 'rueck').name = '  ';
    delete m.nodes.find((n) => n.id === 'zahlen').name;
    expect(notesOf(m)).toEqual([
      '[C09] step "rueck": type "C" needs "R" on the same step (scheme "raci")',
      '[C09] step "zahlen": type "A" occurs 2 times; scheme "raci" allows at most 1',
    ]);
  });

  test('an automatic step (no performer) skips a requires that only the performer meets; max still applies', () => {
    const m = modelC();
    m.nodes.find((n) => n.id === 'rueck').type = 'serviceTask';
    const zahlen = m.nodes.find((n) => n.id === 'zahlen');
    zahlen.type = 'sendTask';
    zahlen.assignments = [{ type: 'A', actor: 'leitung' }, { type: 'A', actor: 'abt_buchhaltung' }, { type: 'C', actor: 'zahlung' }];
    expect(notesOf(m)).toEqual(['[C09] step "Zahlung anweisen" (zahlen): type "A" occurs 2 times; scheme "raci" allows at most 1']);
  });

  test('an automatic step keeps a requires that another type can meet; a user task keeps every requires', () => {
    const catalog = {
      ...JSON.parse(read('bestellung-catalog.json')),
      scheme: { scheme: 'own', types: [
        { key: 'R', label: 'R', performs: true }, { key: 'A', label: 'A', requires: ['R'] }, { key: 'C', label: 'C', requires: ['R', 'A'] },
      ] },
    };
    const m = copy(MODEL);
    setAssignments(m, 'pruefen', [{ type: 'C', actor: 'sb_einkauf' }, { type: 'A', actor: 'leitung' }]);
    m.nodes.find((n) => n.id === 'pruefen').type = 'scriptTask';
    setAssignments(m, 'rueck', [{ type: 'C', actor: 'leitung' }]);
    m.nodes.find((n) => n.id === 'rueck').type = 'receiveTask';
    setAssignments(m, 'zahlen', [{ type: 'A', actor: 'leitung' }]);
    expect(notesOf(m, catalog)).toEqual([
      '[C09] step "Lieferant klären" (rueck): type "C" needs one of "R", "A" on the same step (scheme "own")',
      '[C09] step "Zahlung anweisen" (zahlen): type "A" needs "R" on the same step (scheme "own")',
    ]);
  });

  test('activities only: R requires A, a start event carrying R gives no C09 and the scheme has no C06', () => {
    const catalog = {
      ...JSON.parse(read('bestellung-catalog.json')),
      scheme: { scheme: 'own', types: [{ key: 'R', label: 'R', performs: true, requires: ['A'] }, { key: 'A', label: 'A' }] },
    };
    const m = copy(MODEL);
    m.nodes.find((n) => n.id === 'start').assignments = [{ type: 'R', actor: 'sb_einkauf' }];
    setAssignments(m, 'pruefen', [{ type: 'R', actor: 'sb_einkauf' }, { type: 'A', actor: 'leitung' }]);
    setAssignments(m, 'rueck', [{ type: 'R', actor: 'leitung' }]);
    setAssignments(m, 'zahlen', [{ type: 'R', actor: 'zahlung' }, { type: 'A', actor: 'leitung' }]);
    expect(notesOf(m, catalog)).toEqual(['[C09] step "Lieferant klären" (rueck): type "R" needs "A" on the same step (scheme "own")']);
  });
});

describe('responsibilityNotes on a collaboration', () => {
  test('two pools and a subprocess two levels deep: every activity, in model order; events and bare activities give none', () => {
    const m = {
      $schemaVersion: '2.0',
      pools: [
        { id: 'P1', name: 'Pool eins', nodes: [
          { id: 's1', type: 'startEvent', name: 'Start', assignments: [{ type: 'R', actor: 'leitung' }] },
          { id: 'sub', type: 'subProcess', name: 'Auftrag bearbeiten', assignments: [{ type: 'A', actor: 'leitung' }], nodes: [
            { id: 'ss', type: 'startEvent', name: 'Beginn' },
            { id: 'inner', type: 'subProcess', name: 'Details klaeren', nodes: [
              { id: 'is', type: 'startEvent', name: 'B' },
              { id: 'deep', type: 'userTask', name: 'Detail pruefen', assignments: [{ type: 'C', actor: 'zahlung' }, { type: 'A', actor: 'leitung' }, { type: 'A', actor: 'zahlung' }] },
              { id: 'ie', type: 'endEvent', name: 'E' },
            ], edges: [{ source: 'is', target: 'deep' }, { source: 'deep', target: 'ie' }] },
            { id: 'bare', type: 'userTask', name: 'Ohne Zuordnung pruefen' },
            { id: 'se', type: 'endEvent', name: 'Fertig' },
          ], edges: [{ source: 'ss', target: 'inner' }, { source: 'inner', target: 'bare' }, { source: 'bare', target: 'se' }] },
          { id: 'e1', type: 'endEvent', name: 'Ende' },
        ], edges: [{ source: 's1', target: 'sub' }, { source: 'sub', target: 'e1' }] },
        { id: 'P2', name: 'Pool zwei', nodes: [
          { id: 's2', type: 'startEvent', name: 'Start' },
          { id: 't2', type: 'userTask', name: 'Zahlung anweisen', assignments: [{ type: 'I', actor: 'zahlung' }, { type: 'C', actor: 'leitung' }] },
          { id: 'e2', type: 'endEvent', name: 'Ende' },
        ], edges: [{ source: 's2', target: 't2' }, { source: 't2', target: 'e2' }] },
      ],
    };
    const { lc, resolved, errors } = resolveFields(m, { catalog: copy(CATALOG) });
    expect(errors).toEqual([]);
    expect(responsibilityNotes(lc, resolved)).toEqual([
      '[C09] step "Auftrag bearbeiten" (sub): type "A" needs "R" on the same step (scheme "raci")',
      '[C09] step "Detail pruefen" (deep): type "A" occurs 2 times; scheme "raci" allows at most 1',
      '[C09] step "Detail pruefen" (deep): type "A" needs "R" on the same step (scheme "raci")',
      '[C09] step "Detail pruefen" (deep): type "C" needs "R" on the same step (scheme "raci")',
      '[C09] step "Zahlung anweisen" (t2): type "C" needs "R" on the same step (scheme "raci")',
    ]);
  });
});

describe('C09 in validateModel', () => {
  test('model C: no errors; infos start with the C09 lines; INFO findings equal infos in order', () => {
    const result = validateModel(modelC(), null, { catalog: copy(CATALOG) });
    expect(result.errors).toEqual([]);
    expect(result.infos.slice(0, 2)).toEqual(C09_LINES);
    expect(result.findings.filter((f) => f.severity === 'INFO').map((f) => f.message)).toEqual(result.infos);
    expect(result.findings.filter((f) => f.code === 'C09')).toEqual(infoFindings(C09_LINES));
  });

  test('with a rule error the C09 lines are still reported (validateModel never blocks)', () => {
    const result = validateModel(ruleBlocked(modelC()), null, { catalog: copy(CATALOG) });
    // validateModel gives the id-less edge no id, so S03 names it by its ends
    expect(result.errors).toEqual(['Edge "start→nirgends" unknown target: "nirgends"']);
    expect(result.infos.slice(0, 2)).toEqual(C09_LINES);
    expect(result.findings.filter((f) => f.severity === 'INFO').map((f) => f.message)).toEqual(result.infos);
    expect(result.findings.filter((f) => f.code === 'C09')).toEqual(infoFindings(C09_LINES));
  });

  test('a resolve error: no C09', () => {
    const m = setAssignments(modelC(), 'pruefen', [{ type: 'R', actor: 'niemand' }]);
    const result = validateModel(m, null, { catalog: copy(CATALOG) });
    expect(result.errors).toEqual(['[C01] node "pruefen": actor "niemand" is not in the catalogue']);
    expect(hasC09(result)).toBe(false);
  });
});

describe('C09 in runPipeline', () => {
  test('model C: a diagram; infos start with the C09 lines; the last findings are the C09 INFO entries; H02 for rueck', async () => {
    const out = await generate(modelC());
    expect(out.bpmnXml).not.toBeNull();
    expect(Object.keys(out.validation)).toEqual(SUCCESS_KEYS);
    expect(out.validation.infos.slice(0, 2)).toEqual(C09_LINES);
    expect(out.validation.findings.slice(-2)).toEqual(infoFindings(C09_LINES));
    expect(out.validation.hints).toContainEqual(expect.objectContaining({ code: 'H02', elements: ['rueck'] }));
  });

  test('model C blocked by a rule error: no C09 anywhere, the blocked shape', async () => {
    const out = await generate(ruleBlocked(modelC()));
    expect(out.bpmnXml).toBeNull();
    expect(Object.keys(out.validation)).toEqual(BLOCKED_KEYS);
    expect(out.validation.errors).toEqual(['Edge "flow_start_nirgends" unknown target: "nirgends"']);
    expect(hasC09(out.validation)).toBe(false);
  });

  test('model C blocked by a resolve error: no C09 anywhere, the blocked shape', async () => {
    const out = await generate(setAssignments(modelC(), 'pruefen', [{ type: 'R', actor: 'niemand' }]));
    expect(out.bpmnXml).toBeNull();
    expect(Object.keys(out.validation)).toEqual(BLOCKED_KEYS);
    expect(out.validation.errors).toEqual(['[C01] node "pruefen": actor "niemand" is not in the catalogue']);
    expect(hasC09(out.validation)).toBe(false);
  });

  test('model C blocked by C10 (an edge id equal to a lane id): no C09 anywhere, the blocked shape', async () => {
    const m = modelC();
    m.edges[5].id = 'L.Process_Bestellung.zahlung';
    const out = await generate(m);
    expect(out.bpmnXml).toBeNull();
    expect(Object.keys(out.validation)).toEqual(BLOCKED_KEYS);
    expect(out.validation.errors).toEqual(['[C10] lane id "L.Process_Bestellung.zahlung" (actor "zahlung") collides with "L.Process_Bestellung.zahlung"; rename the catalogue id']);
    expect(hasC09(out.validation)).toBe(false);
  });

  test.each(V2_PAIRS)('%s × %s: the validation keys, no C09, no INFO finding', async (name, viewName) => {
    const { validation } = await generateV2(name, viewName);
    expect(Object.keys(validation)).toEqual(SUCCESS_KEYS);
    expect([...validation.infos, ...validation.findings.map((f) => f.message)].some((s) => s.startsWith('[C09]'))).toBe(false);
    expect(validation.findings.filter((f) => f.severity === 'INFO')).toEqual([]);
  });

  const FIXTURES = readdirSync(resolve(root, 'tests/fixtures-v2')).filter((f) => f.endsWith('.json') && !f.endsWith('-catalog.json'));
  test('the fixture list', () => {
    expect(FIXTURES).toEqual(['automatic-steps-short.json', 'automatic-steps.json', 'bestellung-daten.json', 'bestellung-systeme.json', 'bestellung.json', 'message-hub.json', 'organigramm.json']);
  });
  test.each(FIXTURES)('%s: success and rule-blocked carry no C09 and keep their keys', async (name) => {
    const model = JSON.parse(read(name));
    const catalog = loadCatalog(resolve(root, 'tests/fixtures-v2', model.catalog));
    const ok = await runPipeline(model, { catalog });
    expect(ok.bpmnXml).not.toBeNull();
    expect(Object.keys(ok.validation)).toEqual(SUCCESS_KEYS);
    expect(hasC09(ok.validation)).toBe(false);
    const blocked = await runPipeline(ruleBlocked(model), { catalog });
    expect(blocked.bpmnXml).toBeNull();
    expect(Object.keys(blocked.validation)).toEqual(BLOCKED_KEYS);
    expect(hasC09(blocked.validation)).toBe(false);
  });
});

describe('C09 in the tables', () => {
  test('buildTables(model C): columns, rows, notes; the Markdown legend and Checks section', () => {
    const { errors, tables } = buildTables(modelC(), { catalog: copy(CATALOG) });
    expect(errors).toEqual([]);
    const { matrix } = tables.processes[0];
    expect(matrix.columns.map((c) => c.id)).toEqual(['abt_buchhaltung', 'sb_einkauf', 'leitung', 'zahlung']);
    expect(matrix.rows.map((r) => [r.id, r.cells])).toEqual([
      ['pruefen', [[], ['R'], ['A'], []]],
      ['rueck', [[], ['C'], [], ['I']]],
      ['zahlen', [['A'], [], ['A'], ['R']]],
    ]);
    expect(tables.notes).toEqual(C09_LINES);
    const md = formatTablesMarkdown(tables);
    expect(md).toContain('\nScheme raci: R = Responsible, A = Accountable, C = Consulted, I = Informed\n');
    expect(md.endsWith(`\n\n## Checks\n\n- ${C09_LINES[0]}\n- ${C09_LINES[1]}\n`)).toBe(true);
  });

  test('a scheme without count rules: no notes, no Checks section', () => {
    const { tables } = buildTables(raciModel(), { catalog: copy(CATALOG) });
    expect(tables.notes).toEqual([]);
    expect(formatTablesMarkdown(tables)).not.toContain('## Checks');
  });
});

describe('C09 on the CLI', () => {
  const execFileP = promisify(execFile);
  test('model C with --strict --tables: exit 0, the C09 lines on stdout, the Checks section last', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'raci-cli-'));
    try {
      writeFileSync(join(dir, 'catalog.json'), JSON.stringify(CATALOG));
      writeFileSync(join(dir, 'model.json'), JSON.stringify({ ...modelC(), catalog: 'catalog.json' }));
      const out = join(dir, 'out');
      const { stdout } = await execFileP(process.execPath,
        [resolve(root, 'scripts/bpmn/pipeline.js'), join(dir, 'model.json'), out, '--view=rollen', '--strict', '--tables'],
        { encoding: 'utf8', cwd: dir });
      for (const line of C09_LINES) expect(stdout).toContain(`ℹ ${line}\n`);
      expect(existsSync(`${out}.bpmn`)).toBe(true);
      expect(readFileSync(`${out}.tables.md`, 'utf8').endsWith(`## Checks\n\n- ${C09_LINES[0]}\n- ${C09_LINES[1]}\n`)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
