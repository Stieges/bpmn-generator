/**
 * Round-trip invariants of the `explicit-joins` view, and of `lint-sauber` (joins, mixed gateways split,
 * a diagram per collapsed subprocess), over every top-level fixture.
 *
 * Guarantees (a failure is a defect, never a reason to loosen the test): derivations are invisible
 * on the way back (transparency), every derivation is reported (hints match the XML markers), the
 * view adds no diagram error, and generating twice gives the same XML.
 *
 * Inventories (record what the code does today, compared against files in tests/bench/): the
 * diagram findings per fixture and view, and which fixtures are round-trip stable under each view
 * (generate(import(generate(m))) equals generate(m), the same view both times). Each stable set
 * may only grow.
 * Rewrite both files after an intended change: `UPDATE_VIEW_INVENTORIES=1 npm test --
 * --testPathPatterns=views-roundtrip` from scripts/.
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPipeline } from './pipeline.js';
import { bpmnToLogicCore, bpmnToLogicCoreLegacy } from './import.js';
import { loadNamedView } from '../shared/view.js';
import { loadCatalog } from '../shared/catalog.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(__dirname, '../../tests/fixtures');
const BENCH = resolve(__dirname, '../../tests/bench');
const STABLE_PATH = resolve(BENCH, 'roundtrip-stable-fixtures.json');
const FINDINGS_PATH = resolve(BENCH, 'view-di-findings.json');
const UPDATE = process.env.UPDATE_VIEW_INVENTORIES === '1';

const JOINS = loadNamedView('explicit-joins');
const LINT = loadNamedView('lint-sauber');
// What lint-sauber is transparent against: the diagrams of collapsed subprocesses, nothing derived.
const SUBPLANES = { view: 'sub-planes', version: '1.0', layout: { collapsedSubPlanes: true } };
const DEFAULT = loadNamedView('default');
const READERS = [['bpmnToLogicCore', bpmnToLogicCore], ['bpmnToLogicCoreLegacy', async (xml) => bpmnToLogicCoreLegacy(xml)]];

/**
 * Derived join gateways per fixture under explicit-joins; a fixture not listed derives none. Pinned
 * so the transparency checks below cannot pass by deriving nothing.
 */
const DERIVED_PER_FIXTURE = {
  'bibliothek-ausleihe-gemischt.json': 1,
  'boundary-event-shapes.json': 2,
  'bpmn-generator-pipeline.json': 3,
  'example-bestellung-versand.json': 1,
  'example-kreditantrag.json': 1,
  'example-onboarding.json': 1, // a child of an expanded subprocess
  'example-rechnungspruefung.json': 2,
  'example-schadenmeldung.json': 1,
  'example-urlaubsantrag.json': 1,
  'fernleihe-schleife.json': 1,
  'nested-lanes-role-system.json': 1,
  'simple-approval.json': 1,
  'subprocess-child-fidelity.json': 1, // a child of an expanded subprocess
  'subprocess-merge-fanout.json': 1,
  'wrapping-back-edge.json': 1,
};

/** The same under lint-sauber: the two fixtures with a mixed gateway get one join more per such gateway. */
const DERIVED_MIXED = {
  ...DERIVED_PER_FIXTURE,
  'bibliothek-ausleihe-gemischt.json': 3, // t6, and the mixed gM and g2
  'raumbuchung-gemischt-parallel.json': 1, // the mixed pM
};

// Top-level Logic-Core models only: expected outputs and non-model JSON are skipped, directories
// (dmn/, negative/, ...) are not entered, as in output-hashes.mjs.
const modelNames = readdirSync(FIXTURES)
  .filter((n) => n.endsWith('.json') && !n.includes('.expected.') && !n.includes('.refined.'))
  .filter((n) => {
    const lc = JSON.parse(readFileSync(resolve(FIXTURES, n), 'utf8'));
    return Array.isArray(lc.pools) || Array.isArray(lc.nodes);
  })
  .sort();

const load = (n) => JSON.parse(readFileSync(resolve(FIXTURES, n), 'utf8'));
const markerCount = (xml) => (xml.match(/<bg:derived>(joinGateway|mixedGatewayJoin)<\/bg:derived>/g) ?? []).length;
const flowMarkerCount = (xml) => (xml.match(/<bg:derived>joinGatewayFlow<\/bg:derived>/g) ?? []).length;
const codes = (r) => r.diagnostics.issues.map((i) => i.code).sort();
const errors = (r) => r.diagnostics.issues.filter((i) => i.severity === 'ERROR').map((i) => i.code).sort();

/** Sort every `nodes` and `edges` list by id, at any depth; everything else keeps its order. */
function normalise(value) {
  if (Array.isArray(value)) return value.map(normalise);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const n = normalise(v);
      out[k] = (k === 'nodes' || k === 'edges') && Array.isArray(n) && n.every((x) => x && x.id !== undefined)
        ? [...n].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        : n;
    }
    return out;
  }
  return value;
}

// Generated once per view at load time (describe.each needs the names while collecting). A model
// the pipeline blocks on purpose has no XML and is not part of the corpus; the blocked list is
// pinned so a fixture cannot drop out unnoticed.
const results = {}; // name -> { plain, joined, again, planes, lint, lintAgain }
const blocked = [];
for (const n of modelNames) {
  const plain = await runPipeline(load(n), { view: DEFAULT });
  if (!plain.bpmnXml) { blocked.push(n); continue; }
  const joined = await runPipeline(load(n), { view: JOINS });
  const again = await runPipeline(load(n), { view: JOINS });
  const planes = await runPipeline(load(n), { view: SUBPLANES });
  const lint = await runPipeline(load(n), { view: LINT });
  const lintAgain = await runPipeline(load(n), { view: LINT });
  results[n] = { plain, joined, again, planes, lint, lintAgain };
}
const names = Object.keys(results);

/** The invariants of one view for the fixture `n`: `key` names its run in `results`, `againKey` a second one. */
function viewInvariants(n, key, againKey, baseKey = 'plain') {
  test.each(READERS)('transparency (%s): importing the view output gives the model of the base output', async (_r, read) => {
    const viaView = await read(results[n][key].bpmnXml);
    const viaBase = await read(results[n][baseKey].bpmnXml);
    expect(normalise(viaView)).toEqual(normalise(viaBase));
  });

  test('hints match: one H01 per derived gateway and its onward flow in the XML', () => {
    const r = results[n][key];
    const h01 = (r.validation.hints ?? []).filter((h) => h.code === 'H01');
    expect(h01.length).toBe(markerCount(r.bpmnXml));
    expect(h01.length).toBe(flowMarkerCount(r.bpmnXml));
    expect(h01.every((h) => h.elements.length === 3)).toBe(true);
  });

  test('no new diagram error under the view', () => {
    const plainErrors = errors(results[n].plain);
    for (const code of errors(results[n][key])) expect(plainErrors).toContain(code);
  });

  test('idempotence: generating twice gives identical XML', () => {
    expect(results[n][againKey].bpmnXml).toBe(results[n][key].bpmnXml);
  });
}

describe('explicit-joins over every top-level fixture', () => {
  test('the scan found the Logic-Core fixtures', () => {
    expect(blocked).toEqual(['deadlock-process.json']); // blocked on purpose (WF deadlock)
    expect(names.length).toBe(32);
  });

  test('the view derives exactly the pinned gateways per fixture (the suite is not vacuous)', () => {
    const actual = Object.fromEntries(names.map((n) => [n, markerCount(results[n].joined.bpmnXml)]).filter(([, c]) => c > 0));
    expect(actual).toEqual(DERIVED_PER_FIXTURE);
    expect(Object.values(actual).reduce((s, c) => s + c, 0)).toBe(19);
  });

  describe.each(names)('%s', (n) => viewInvariants(n, 'joined', 'again'));
});

describe('lint-sauber over every top-level fixture', () => {
  const PLANES = ['bibliothek-ausleihe-ausweis.json', 'subprocess-collapsed-children.json'];

  test('the view derives exactly the pinned gateways per fixture', () => {
    const actual = Object.fromEntries(names.map((n) => [n, markerCount(results[n].lint.bpmnXml)]).filter(([, c]) => c > 0));
    expect(actual).toEqual(DERIVED_MIXED);
  });

  test('a diagram of its own for each collapsed subprocess, in exactly these fixtures', () => {
    const diagrams = (r) => (r.bpmnXml.match(/<bpmndi:BPMNDiagram /g) ?? []).length;
    expect(names.filter((n) => diagrams(results[n].lint) > 1)).toEqual(PLANES);
    for (const n of names) expect([n, diagrams(results[n].lint)]).toEqual([n, diagrams(results[n].planes)]);
  });

  test('only a mixed gateway or a collapsed subprocess sets it apart from explicit-joins', () => {
    const xml = names.filter((n) => results[n].lint.bpmnXml !== results[n].joined.bpmnXml);
    expect(xml).toEqual(['bibliothek-ausleihe-ausweis.json', 'bibliothek-ausleihe-gemischt.json',
      'raumbuchung-gemischt-parallel.json', 'subprocess-collapsed-children.json']);
    // the picture of the main diagram is the same with and without the sub-planes
    expect(names.filter((n) => results[n].lint.svg !== results[n].joined.svg))
      .toEqual(['bibliothek-ausleihe-gemischt.json', 'raumbuchung-gemischt-parallel.json']);
  });

  describe.each(names)('%s', (n) => viewInvariants(n, 'lint', 'lintAgain', 'planes'));
});

describe('RF4: an own view with lanes and the lint-sauber keys on a 2.x model', () => {
  const root = resolve(__dirname, '../../tests/fixtures-v2');
  const model = () => JSON.parse(readFileSync(resolve(root, 'sichten/bestellung-rechnung-zugeklappt.json'), 'utf8'));
  const catalog = loadCatalog(resolve(root, 'bestellung-catalog.json'));
  const own = { view: 'rollen-lint', version: '1.0', lanes: 'role', derivations: { joinGateways: true, mixedGateways: true }, layout: { collapsedSubPlanes: true } };
  const base = { view: 'rollen-planes', version: '1.0', lanes: 'role', layout: { collapsedSubPlanes: true } };

  /** The fixture merges nowhere; `loop` sends the payment back to the check, inside the collapsed subprocess. */
  const withLoop = () => {
    const lc = model();
    const sub = lc.nodes.find((n) => n.id === 'abrechnen');
    sub.nodes.push({ id: 'r_ok', type: 'exclusiveGateway', name: 'Zahlung angewiesen?' });
    sub.edges = sub.edges.filter((e) => e.id !== 'r3');
    sub.edges.push({ id: 'r3', source: 'r_zahlen', target: 'r_ok' },
      { id: 'r4', source: 'r_ok', target: 'r_end', label: 'ja' }, { id: 'r5', source: 'r_ok', target: 'r_pruefen', label: 'nein' });
    return lc;
  };

  test.each([['the fixture as it is', model, 0], ['with a loop in the subprocess', withLoop, 1]])('%s: transparent, one H01 per derived join', async (_n, make, joins) => {
    const a = await runPipeline(make(), { view: own, catalog });
    const b = await runPipeline(make(), { view: base, catalog });
    expect((a.bpmnXml.match(/<bpmndi:BPMNDiagram /g) ?? []).length).toBe(2);
    for (const [, read] of READERS) expect(normalise(await read(a.bpmnXml))).toEqual(normalise(await read(b.bpmnXml)));
    expect(markerCount(a.bpmnXml)).toBe(joins);
    expect((a.validation.hints ?? []).filter((h) => h.code === 'H01').length).toBe(joins);
  });
});

describe('inventories', () => {
  test('diagram findings per fixture match tests/bench/view-di-findings.json', () => {
    const actual = {};
    for (const n of names) actual[n] = { default: codes(results[n].plain), 'explicit-joins': codes(results[n].joined) };
    if (UPDATE) {
      writeFileSync(FINDINGS_PATH, JSON.stringify({
        description: 'Sorted diagnostics.issues codes (all severities) per top-level fixture under the default view and under explicit-joins. '
          + 'An inventory of the picture quality, not a quality gate; compared by scripts/bpmn/views-roundtrip.test.js. '
          + 'Rewrite with UPDATE_VIEW_INVENTORIES=1 npm test -- --testPathPatterns=views-roundtrip (from scripts/).',
        fixtures: actual,
      }, null, 2) + '\n');
    }
    expect(actual).toEqual(JSON.parse(readFileSync(FINDINGS_PATH, 'utf8')).fixtures);
  });

  test('round-trip stable fixtures include every recorded one, per view', async () => {
    const stable = { default: [], 'explicit-joins': [] };
    for (const [viewName, view, key] of [['default', DEFAULT, 'plain'], ['explicit-joins', JOINS, 'joined']]) {
      for (const n of names) {
        const xml = results[n][key].bpmnXml;
        try {
          const back = await runPipeline(await bpmnToLogicCore(xml), { view });
          if (back.bpmnXml === xml) stable[viewName].push(n);
        } catch { /* a fixture whose import cannot be regenerated is not stable */ }
      }
    }
    if (UPDATE) {
      writeFileSync(STABLE_PATH, JSON.stringify({
        description: 'Top-level fixtures for which generate(import(generate(m))) equals generate(m) as XML, per view (the same view both times). '
          + 'The test requires each recorded set to be a subset of the current stable set (it may grow, not shrink); compared by '
          + 'scripts/bpmn/views-roundtrip.test.js. Rewrite with UPDATE_VIEW_INVENTORIES=1 npm test -- --testPathPatterns=views-roundtrip (from scripts/).',
        stable,
      }, null, 2) + '\n');
    }
    const recorded = JSON.parse(readFileSync(STABLE_PATH, 'utf8')).stable;
    expect(Object.keys(recorded).sort()).toEqual(['default', 'explicit-joins']);
    expect(recorded.default.length).toBeGreaterThan(0);
    for (const viewName of Object.keys(recorded)) expect(stable[viewName]).toEqual(expect.arrayContaining(recorded[viewName]));
  }, 360000);
});
