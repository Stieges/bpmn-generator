/**
 * runPipeline under a view that hides steps (view-reduce.js reduceView): the hidden steps leave
 * the diagram, never the verdict. A view without `hide` runs exactly as before; a `hide` that hides
 * nothing changes no byte of the output. Every model and view here is inline or an existing
 * fixture; no fixture, golden or hash is added.
 */
import { describe, test, expect } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bpmnXsdStatus, xsdDir } from '../../.github/scripts/fetch-bpmn-xsd.mjs';
import { runPipeline } from './pipeline.js';
import { edgeLabelBox } from './coordinates.js';
import { resolveFields, formLanes } from './model-v2.js';
import { normalizeEdgeIds } from './topology.js';
import { reduceView } from './view-reduce.js';
import { buildTables } from './tables.js';
import { loadNamedView } from '../shared/view.js';
import { V2_PAIRS, FIXTURES_V2_DIR, goldenBase, generateV2 } from '../bench/v2-output-hashes.mjs';
import { h34 } from '../../tests/support/approval-hint.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..', '..');
const fixture = (name) => JSON.parse(readFileSync(join(FIXTURES_V2_DIR, `${name}.json`), 'utf8'));
const copy = (v) => JSON.parse(JSON.stringify(v));
const xsd = bpmnXsdStatus();

const AUTO = fixture('automatic-steps');
const AUTO_CAT = fixture('automatic-steps-catalog');
const BEST = fixture('bestellung');
const BEST_CAT = fixture('bestellung-catalog');
const SYS = fixture('bestellung-systeme');
const SYS_CAT = fixture('bestellung-systeme-catalog');
const DATA = fixture('bestellung-daten');
const DATA_CAT = fixture('bestellung-daten-catalog');

/** The overview view of the automatic-steps model: lanes per role, the automatic steps hidden. */
const UEBERBLICK = { view: 'ueberblick', version: '1.0', lanes: 'role', hide: { automatic: true } };

/** `automatic-steps` with an intermediate catch event, whose marker comes from its name, after `send`. */
function withPaymentEvent() {
  const model = copy(AUTO);
  model.nodes.splice(model.nodes.findIndex((n) => n.id === 'file'), 0, { id: 'paid', type: 'intermediateCatchEvent', name: 'Confirmation email received' });
  model.edges = model.edges.filter((e) => !(e.source === 'send' && e.target === 'file'));
  model.edges.push({ source: 'send', target: 'paid' }, { source: 'paid', target: 'file' });
  return model;
}

/** `automatic-steps` on a catalogue whose team lead has a lane name over 25 characters. */
const LONG_LANE_CAT = (() => {
  const cat = copy(AUTO_CAT);
  cat.actors.find((a) => a.id === 'teamlead').name = 'Team lead of the order desk';
  return cat;
})();

/** `bestellung-systeme` without a system on `zahlen`. */
const SYS_WITHOUT_ZAHLEN = (() => {
  const model = copy(SYS);
  delete model.nodes.find((n) => n.id === 'zahlen').system;
  return model;
})();

/** `automatic-steps` with `register` unnamed, or named so that the naming rule warns. */
const withRegisterName = (name) => {
  const model = copy(AUTO);
  const register = model.nodes.find((n) => n.id === 'register');
  if (name === undefined) delete register.name;
  else register.name = name;
  return model;
};
const AUTO_UNNAMED = withRegisterName(undefined);
const AUTO_NOUN = withRegisterName('Order');

/** `automatic-steps` with every task named in German while the model declares English. */
const AUTO_GERMAN = (() => {
  const model = copy(AUTO);
  const names = { register: 'Bestellung erfassen', check: 'Bestellung prüfen', approve: 'Bestellung freigeben', send: 'Bestätigung senden', file: 'Bestellung ablegen' };
  for (const n of model.nodes) if (names[n.id]) n.name = names[n.id];
  return model;
})();

/** Order handling where gift wrapping is an optional step between an exclusive split and merge. */
const GIFT_WRAP = {
  $schemaVersion: '2.0', catalog: 'gift-wrap-catalog.json', language: 'en', id: 'Process_Order', name: 'Handle order',
  nodes: [
    { id: 'start', type: 'startEvent', name: 'Order received' },
    { id: 'g', type: 'exclusiveGateway', name: 'Gift wrap wanted?' },
    { id: 'wrap', type: 'userTask', name: 'Wrap parcel', assignments: [{ type: 'D', actor: 'clerk' }] },
    { id: 'j', type: 'exclusiveGateway' },
    { id: 'ship', type: 'userTask', name: 'Ship parcel', assignments: [{ type: 'D', actor: 'clerk' }] },
    { id: 'end', type: 'endEvent', name: 'Order shipped' },
  ],
  edges: [
    { source: 'start', target: 'g' },
    { source: 'g', target: 'wrap', label: 'yes' }, { source: 'g', target: 'j', label: 'no' },
    { source: 'wrap', target: 'j' }, { source: 'j', target: 'ship' }, { source: 'ship', target: 'end' },
  ],
};
const GIFT_WRAP_CAT = { scheme: 'demi', actors: [{ id: 'clerk', name: 'Clerk', kind: 'role' }] };
/** Hiding `wrap` leaves two labelled flows from the split straight into the merge. */
const NO_WRAP = { view: 'no-wrap', version: '1.0', lanes: 'role', hide: { steps: ['wrap'] } };

const pairModel = (name) => JSON.parse(readFileSync(join(FIXTURES_V2_DIR, name), 'utf8'));
const pairCatalog = (model) => JSON.parse(readFileSync(join(FIXTURES_V2_DIR, model.catalog), 'utf8'));

/**
 * Every pipeline case of this file: `[name, model, catalog, view]`. Each test reads its result
 * through `run`, and the last test checks every hint of every case.
 */
const CASES = [
  ...V2_PAIRS.flatMap(([file, viewName]) => {
    const model = pairModel(file);
    const view = loadNamedView(viewName);
    return [
      [`${file} × ${viewName}`, model, pairCatalog(model), view],
      [`${file} × ${viewName}, an unknown step hidden`, model, pairCatalog(model), { ...view, hide: { steps: ['no_such_step'] } }],
      [`${file} × ${viewName}, automatic steps hidden`, model, pairCatalog(model), { ...view, hide: { automatic: true } }],
    ];
  }),
  ['automatic-steps × ueberblick', AUTO, AUTO_CAT, UEBERBLICK],
  ['automatic-steps × rollen', AUTO, AUTO_CAT, loadNamedView('rollen')],
  ['automatic-steps, register unnamed × rollen', AUTO_UNNAMED, AUTO_CAT, loadNamedView('rollen')],
  ['automatic-steps, register unnamed × ueberblick', AUTO_UNNAMED, AUTO_CAT, UEBERBLICK],
  ['automatic-steps, register named "Order" × rollen', AUTO_NOUN, AUTO_CAT, loadNamedView('rollen')],
  ['automatic-steps, register named "Order" × ueberblick', AUTO_NOUN, AUTO_CAT, UEBERBLICK],
  ['bestellung-daten, pruefen hidden', DATA, DATA_CAT, { ...loadNamedView('rollen'), hide: { steps: ['pruefen'] } }],
  ['bestellung-systeme without system on zahlen × systeme', SYS_WITHOUT_ZAHLEN, SYS_CAT, loadNamedView('systeme')],
  ['bestellung-systeme without system on zahlen, zahlen hidden', SYS_WITHOUT_ZAHLEN, SYS_CAT, { ...loadNamedView('systeme'), hide: { steps: ['zahlen'] } }],
  ['automatic-steps, long lane name × rollen', AUTO, LONG_LANE_CAT, loadNamedView('rollen')],
  ['automatic-steps, long lane name, its steps hidden', AUTO, LONG_LANE_CAT, { ...loadNamedView('rollen'), hide: { steps: ['approve', 'send'] } }],
  ['automatic-steps with a payment event × rollen', withPaymentEvent(), AUTO_CAT, loadNamedView('rollen')],
  ['automatic-steps with a payment event, the event hidden', withPaymentEvent(), AUTO_CAT, { ...loadNamedView('rollen'), hide: { steps: ['paid'] } }],
  ['automatic-steps, German names × rollen', AUTO_GERMAN, AUTO_CAT, loadNamedView('rollen')],
  ['automatic-steps, German names, approve hidden', AUTO_GERMAN, AUTO_CAT, { ...loadNamedView('rollen'), hide: { steps: ['approve'] } }],
  ['gift wrap, wrap hidden', GIFT_WRAP, GIFT_WRAP_CAT, NO_WRAP],
  ['bestellung × explicit-joins, rueck hidden', BEST, BEST_CAT, { ...loadNamedView('explicit-joins'), lanes: 'role', hide: { steps: ['rueck'] } }],
];
const CASE = new Map(CASES.map(([name, ...rest]) => [name, rest]));

const results = new Map();
/** The runPipeline result of a case, computed once. */
function run(name) {
  if (!CASE.has(name)) throw new Error(`no case "${name}"`);
  if (!results.has(name)) {
    const [model, catalog, view] = CASE.get(name);
    results.set(name, runPipeline(copy(model), { catalog: copy(catalog), view: copy(view) }));
  }
  return results.get(name);
}

/** What the reduction of a case leaves out, computed as runPipeline does before reduceView. */
function reductionOf(name) {
  const [model, catalog, view] = CASE.get(name);
  if (view.hide === undefined) return { notDrawn: new Set(), prunedLanes: new Set() };
  const fields = resolveFields(copy(model), { catalog: copy(catalog) });
  const formed = formLanes(normalizeEdgeIds(fields.lc), fields.resolved, { lanes: view.lanes ?? 'role' });
  return reduceView(formed.lc, fields.resolved, { hide: view.hide });
}

const codes = (r) => r.validation.hints.map((h) => h.code);
const hintsWith = (r, set) => r.validation.hints.filter((h) => set.includes(h.code));

/** Throws with xmllint's message when the XML does not validate against BPMN20.xsd. */
function assertXsd(xml) {
  const dir = mkdtempSync(join(tmpdir(), 'view-reduce-pipeline-'));
  try {
    const file = join(dir, 'out.bpmn');
    writeFileSync(file, xml);
    execFileSync('xmllint', ['--noout', '--schema', join(xsdDir(), 'BPMN20.xsd'), file], { encoding: 'utf8', stdio: 'pipe' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('a hide that hides nothing changes no byte', () => {
  test.each(V2_PAIRS)('%s × %s with an unknown step to hide writes the golden XML and SVG', async (file, viewName) => {
    const base = join(FIXTURES_V2_DIR, goldenBase(file, viewName));
    const golden = await generateV2(file, viewName);
    const r = await run(`${file} × ${viewName}, an unknown step hidden`);
    expect(r.bpmnXml).toBe(readFileSync(`${base}.expected.bpmn`, 'utf8'));
    expect(r.svg).toBe(readFileSync(`${base}.expected.svg`, 'utf8'));
    expect(r.bpmnXml).not.toContain('bg:reduced');
    const unknown = { code: 'H22', message: 'The view names step "no_such_step" to hide; the model has no such step.', elements: ['no_such_step'] };
    expect(r.validation.hints.filter((h) => h.code === 'H22')).toEqual([unknown]);
    expect(r.validation.hints.filter((h) => h.code !== 'H22')).toEqual(golden.validation.hints);
    // the H22 sits after the lane hints, before H01 and the naming hints
    const lane = new Set(['H02', 'H03', 'H04', 'H05', 'H06', 'H08', 'H09', 'H19', 'H20', 'H21']);
    const at = r.validation.hints.indexOf(r.validation.hints.find((h) => h.code === 'H22'));
    expect(r.validation.hints.slice(0, at).every((h) => lane.has(h.code))).toBe(true);
    expect(r.validation.hints.slice(at + 1).some((h) => lane.has(h.code))).toBe(false);
  });
});

describe('the overview of automatic-steps: the automatic steps hidden', () => {
  test('no finding and no hint but H34; the automatic-step hints of the full diagram are gone', async () => {
    const r = await run('automatic-steps × ueberblick');
    expect(r.validation.errors).toEqual([]);
    expect(r.validation.warnings).toEqual([]);
    expect(r.validation.hints).toEqual([h34('approve', 'Approve order')]);
    expect(r.diagnostics.issues).toEqual([]);
    expect(r.netDiagnostics.issues).toEqual([]);
    expect(codes(await run('automatic-steps × rollen'))).toEqual(['H03', 'H03', 'H34']);
  });

  test('H34 of a hidden step is dropped, H32 of a hidden approval stays', async () => {
    const lc = { ...fixture('automatic-steps'), $schemaVersion: '2.2' };
    const at = (id) => lc.nodes.find((n) => n.id === id);
    at('register').name = 'Approve entry';
    at('send').control = { type: 'approval', secures: ['check'] };
    const { hints } = (await runPipeline(lc, { catalog: fixture('automatic-steps-catalog'), view: loadNamedView('ueberblick') })).validation;
    expect(hints.map((h) => [h.code, h.elements[0]])).toEqual([['H32', 'send'], ['H34', 'approve']]);
  });

  test('the XML lacks register and send and marks the two bridged flows', async () => {
    const { bpmnXml, svg } = await run('automatic-steps × ueberblick');
    expect(bpmnXml).not.toContain('id="register"');
    expect(bpmnXml).not.toContain('id="send"');
    expect(bpmnXml.match(/<bg:derived>bridgedFlow<\/bg:derived>/g)).toHaveLength(2);
    // the private carrier of the hidden steps reaches no output
    for (const out of [bpmnXml, svg]) expect(out).not.toContain('_reduction');
  });

  (xsd.available ? test : test.skip)('the XML validates against BPMN20.xsd', async () => {
    assertXsd((await run('automatic-steps × ueberblick')).bpmnXml);
  });

  test('every hint code of the response matches the hint pattern of api-schema.json', async () => {
    const api = JSON.parse(readFileSync(join(root, 'references', 'api-schema.json'), 'utf8'));
    const find = (v) => {
      if (v && typeof v === 'object') {
        if (v.hints?.items?.properties?.code?.pattern) return v.hints.items.properties.code.pattern;
        for (const x of Object.values(v)) { const p = find(x); if (p) return p; }
      }
      return undefined;
    };
    const pattern = new RegExp(find(api));
    const r = await run('automatic-steps × ueberblick');
    for (const h of r.validation.hints) expect(h.code).toMatch(pattern);
    // and over every case of this file
    for (const [name] of CASES) for (const h of (await run(name)).validation.hints) expect(h.code).toMatch(pattern);
  });
});

describe('the verdict is that of the full model', () => {
  test('an unnamed hidden step: the same warnings with and without hide', async () => {
    const full = await run('automatic-steps, register unnamed × rollen');
    const reduced = await run('automatic-steps, register unnamed × ueberblick');
    expect(reduced.validation.warnings).toEqual(full.validation.warnings);
    expect(reduced.validation.findings).toEqual(full.validation.findings);
    expect(reduced.bpmnXml).not.toContain('id="register"');
  });

  test('a hidden step the naming rule warns about keeps its warning', async () => {
    const full = await run('automatic-steps, register named "Order" × rollen');
    const reduced = await run('automatic-steps, register named "Order" × ueberblick');
    const warning = 'Task "Order" does not follow the English convention verb + object (e.g. "Review application").';
    expect(full.validation.warnings).toEqual([warning]);
    expect(reduced.validation.warnings).toEqual([warning]);
    expect(reduced.validation.findings).toEqual(full.validation.findings);
    expect(reduced.bpmnXml).not.toContain('id="register"');
  });
});

describe('the command line', () => {
  test('--view with hide and --strict exits 0 and writes .bpmn and .svg', () => {
    const dir = mkdtempSync(join(tmpdir(), 'view-reduce-cli-'));
    try {
      const viewFile = join(dir, 'ueberblick-view.json');
      writeFileSync(viewFile, JSON.stringify(UEBERBLICK));
      const r = spawnSync(process.execPath, ['bpmn/pipeline.js', '../tests/fixtures-v2/automatic-steps.json', join(dir, 'o'), `--view=${viewFile}`, '--strict'],
        { cwd: join(root, 'scripts'), encoding: 'utf8' });
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
      expect(existsSync(join(dir, 'o.bpmn'))).toBe(true);
      expect(existsSync(join(dir, 'o.svg'))).toBe(true);
      expect(readFileSync(join(dir, 'o.bpmn'), 'utf8')).not.toContain('id="register"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('--tables writes the same tables with and without a view that hides a step', () => {
    const dir = mkdtempSync(join(tmpdir(), 'view-reduce-tables-'));
    try {
      const viewFile = join(dir, 'hide-view.json');
      writeFileSync(viewFile, JSON.stringify({ view: 'hide-pruefen', version: '1.0', lanes: 'role', hide: { steps: ['pruefen'] } }));
      const cli = (out, ...extra) => spawnSync(process.execPath, ['bpmn/pipeline.js', '../tests/fixtures-v2/bestellung.json', join(dir, out), '--tables', ...extra],
        { cwd: join(root, 'scripts'), encoding: 'utf8' });
      expect(cli('full').status).toBe(0);
      expect(cli('reduced', `--view=${viewFile}`).status).toBe(0);
      expect(readFileSync(join(dir, 'reduced.bpmn'), 'utf8')).not.toContain('id="pruefen"');
      expect(readFileSync(join(dir, 'reduced.tables.md'), 'utf8')).toBe(readFileSync(join(dir, 'full.tables.md'), 'utf8'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('buildTables reads the model, not a view: the tables keep a hidden step', () => {
    const { tables } = buildTables(copy(BEST), { catalog: copy(BEST_CAT) });
    expect(JSON.stringify(tables)).toContain('pruefen');
  });
});

describe('data references of a hidden step', () => {
  test('bestellung-daten with pruefen hidden: its data object and associations are not written', async () => {
    const r = await run('bestellung-daten, pruefen hidden');
    expect(r.validation.errors).toEqual([]);
    expect(r.bpmnXml).not.toContain('id="pruefen"');
    expect(r.bpmnXml).not.toContain('pruefen__d_register');
    expect(r.bpmnXml).not.toMatch(/<bpmn:dataObject\b[^>]*id="Process_Bestellung__d_register"/);
    expect(r.diagnostics.issues).toEqual([]);
    expect(r.netDiagnostics.issues).toEqual([]);
  });

  (xsd.available ? test : test.skip)('its XML validates against BPMN20.xsd', async () => {
    assertXsd((await run('bestellung-daten, pruefen hidden')).bpmnXml);
  });
});

describe('hints about what is not drawn', () => {
  test('H20 of a hidden step is dropped', async () => {
    const h20 = (r) => hintsWith(r, ['H20']).map((h) => h.elements[0]);
    expect(h20(await run('bestellung-systeme without system on zahlen × systeme'))).toEqual(['zahlen']);
    expect(h20(await run('bestellung-systeme without system on zahlen, zahlen hidden'))).toEqual([]);
  });

  test('H05 of a lane the reduction removed is dropped', async () => {
    const full = await run('automatic-steps, long lane name × rollen');
    const reduced = await run('automatic-steps, long lane name, its steps hidden');
    expect(hintsWith(full, ['H05']).map((h) => h.elements)).toEqual([['L.Process_Order.teamlead', 'teamlead']]);
    expect(hintsWith(reduced, ['H05'])).toEqual([]);
    expect(hintsWith(full, ['H03']).map((h) => h.elements[0])).toEqual(['register', 'send']);
    expect(hintsWith(reduced, ['H03']).map((h) => h.elements[0])).toEqual(['register']);
    expect(reductionOf('automatic-steps, long lane name, its steps hidden').prunedLanes).toEqual(new Set(['L.Process_Order.teamlead']));
  });

  test('H10 of a hidden event is dropped', async () => {
    const full = await run('automatic-steps with a payment event × rollen');
    const reduced = await run('automatic-steps with a payment event, the event hidden');
    expect(hintsWith(full, ['H10'])).toEqual([{
      code: 'H10',
      message: 'Event "Confirmation email received" (paid): marker "message" inferred from its name (language "en"). To change it, set "marker" to the symbol you want.',
      elements: ['paid'],
    }]);
    expect(reduced.bpmnXml).not.toContain('id="paid"');
    expect(hintsWith(reduced, ['H10', 'H11'])).toEqual([]);
  });

  test('H13 counts every task of the model, the hidden one included', async () => {
    const full = await run('automatic-steps, German names × rollen');
    const reduced = await run('automatic-steps, German names, approve hidden');
    const h13 = {
      code: 'H13',
      message: 'The task names look like "de" but the model declares "en": 5 of 5 fail the English convention, 5 pass the German one.',
      elements: [],
    };
    expect(hintsWith(full, ['H12', 'H13', 'H14'])).toEqual([h13]);
    expect(hintsWith(reduced, ['H12', 'H13', 'H14'])).toEqual([h13]);
    expect(reduced.bpmnXml).not.toContain('id="approve"');
  });

  test.each(V2_PAIRS)('%s × %s: H12–H14 are the same with the automatic steps hidden', async (file, viewName) => {
    const naming = ['H12', 'H13', 'H14'];
    expect(hintsWith(await run(`${file} × ${viewName}, automatic steps hidden`), naming))
      .toEqual(hintsWith(await run(`${file} × ${viewName}`), naming));
  });
});

describe('two labelled flows left between the same two gateways', () => {
  test('gift wrap with wrap hidden: both labelled flows run from the split into the merge, no finding', async () => {
    const r = await run('gift wrap, wrap hidden');
    expect(r.validation.errors).toEqual([]);
    expect(r.validation.warnings).toEqual([]);
    expect(codes(r)).toEqual(['H24', 'H14']);
    expect(r.diagnostics.issues).toEqual([]);
    expect(r.netDiagnostics.issues).toEqual([]);
    expect(r.bpmnXml).not.toContain('id="wrap"');
    expect(r.bpmnXml).toContain('<bpmn:sequenceFlow id="flow_g_wrap" name="yes" sourceRef="g" targetRef="j"');
    expect(r.bpmnXml).toContain('<bpmn:sequenceFlow id="flow_g_j" name="no" sourceRef="g" targetRef="j"');
  });

  test('bestellung × explicit-joins with rueck hidden: the derived join takes both labelled flows', async () => {
    const r = await run('bestellung × explicit-joins, rueck hidden');
    expect(r.validation.errors).toEqual([]);
    expect(r.validation.warnings).toEqual([]);
    expect(codes(r)).toEqual(['H24', 'H01']);
    expect(hintsWith(r, ['H01']).map((h) => h.elements)).toEqual([['gw_join_zahlen', 'zahlen', 'flow_gw_join_zahlen_zahlen']]);
    expect(r.diagnostics.issues).toEqual([]);
    expect(r.netDiagnostics.issues).toEqual([]);
    expect(r.bpmnXml).not.toContain('id="rueck"');
    expect(r.bpmnXml).toContain('<bpmn:sequenceFlow id="flow_gw_rueck" name="ja" sourceRef="gw" targetRef="gw_join_zahlen"');
    expect(r.bpmnXml).toContain('<bpmn:sequenceFlow id="flow_gw_zahlen" name="nein" sourceRef="gw" targetRef="gw_join_zahlen"');
  });

  test('the command line with --strict exits 0 and writes .bpmn and .svg for gift wrap with wrap hidden', () => {
    const dir = mkdtempSync(join(tmpdir(), 'view-reduce-gift-wrap-'));
    try {
      writeFileSync(join(dir, 'gift-wrap.json'), JSON.stringify(GIFT_WRAP));
      writeFileSync(join(dir, 'gift-wrap-catalog.json'), JSON.stringify(GIFT_WRAP_CAT));
      writeFileSync(join(dir, 'no-wrap-view.json'), JSON.stringify(NO_WRAP));
      const r = spawnSync(process.execPath, ['bpmn/pipeline.js', join(dir, 'gift-wrap.json'), join(dir, 'o'), `--view=${join(dir, 'no-wrap-view.json')}`, '--strict'],
        { cwd: join(root, 'scripts'), encoding: 'utf8' });
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
      expect(existsSync(join(dir, 'o.svg'))).toBe(true);
      expect(readFileSync(join(dir, 'o.bpmn'), 'utf8')).not.toContain('id="wrap"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('message flows a view moved to the pool', () => {
  // room booking: the clerk sends three messages to the guest between checking and preparing
  const clerk = (id, name, type = 'userTask') => ({ id, type, name, assignments: [{ type: 'D', actor: 'clerk' }] });
  const ROOM_CAT = { scheme: 'demi', actors: [{ id: 'clerk', name: 'Clerk', kind: 'role' }] };
  const hideSteps = (steps, extra = {}) => ({ view: 'hide-steps', version: '1.0', lanes: 'role', hide: { steps }, ...extra });
  const roomPool = (sends) => ({
    id: 'Pool_Room', name: 'Room booking',
    nodes: [
      { id: 'start', type: 'startEvent', name: 'Request received' },
      clerk('check', 'Check request'),
      ...sends.map(([id, name, type]) => ({ id, type, name })),
      clerk('prep', 'Prepare room'),
      { id: 'end', type: 'endEvent', name: 'Room ready' },
    ],
    edges: flows(['start', 'check', ...sends.map(([id]) => id), 'prep', 'end']),
  });
  const flows = (ids) => ids.slice(1).map((target, i) => ({ source: ids[i], target }));
  /** Three send tasks to the guest, all hidden: the case whose three flows fell onto one line. */
  const THREE_SENDS = {
    $schemaVersion: '2.0', language: 'en',
    pools: [roomPool([['conf', 'Send confirmation', 'sendTask'], ['inv', 'Send invoice', 'sendTask'], ['key', 'Send key code', 'sendTask']])],
    collapsedPools: [{ id: 'P_Guest', name: 'Guest' }],
    messageFlows: [
      { id: 'm_conf', name: 'Confirmation', source: 'conf', target: 'P_Guest' },
      { id: 'm_inv', name: 'Invoice', source: 'inv', target: 'P_Guest' },
      { id: 'm_key', name: 'Key code', source: 'key', target: 'P_Guest' },
    ],
  };
  /** Both directions and a pool on either side: the guest and the cleaning service. */
  const TWO_SIDES = {
    $schemaVersion: '2.0', language: 'en',
    pools: [roomPool([
      ['conf', 'Send confirmation', 'sendTask'], ['pay', 'Receive payment', 'receiveTask'],
      ['clean', 'Order cleaning', 'sendTask'], ['done', 'Receive cleaning report', 'receiveTask'],
    ])],
    collapsedPools: [{ id: 'P_Guest', name: 'Guest' }, { id: 'P_Cleaning', name: 'Cleaning service' }],
    messageFlows: [
      { id: 'm_conf', name: 'Confirmation', source: 'conf', target: 'P_Guest' },
      { id: 'm_pay', name: 'Payment', source: 'P_Guest', target: 'pay' },
      { id: 'm_clean', name: 'Cleaning order', source: 'clean', target: 'P_Cleaning' },
      { id: 'm_done', name: 'Cleaning report', source: 'P_Cleaning', target: 'done' },
    ],
  };
  /** The guest as an expanded pool: a moved flow meets a step that stays drawn. */
  const GUEST_POOL = {
    $schemaVersion: '2.0', language: 'en',
    pools: [
      roomPool([['conf', 'Send confirmation', 'sendTask'], ['inv', 'Send invoice', 'sendTask']]),
      {
        id: 'Pool_Guest', name: 'Guest',
        nodes: [
          { id: 'gs', type: 'startEvent', name: 'Room requested' },
          { id: 'gconf', type: 'receiveTask', name: 'Receive confirmation', assignments: [{ type: 'D', actor: 'clerk' }] },
          { id: 'ginv', type: 'receiveTask', name: 'Receive invoice', assignments: [{ type: 'D', actor: 'clerk' }] },
          { id: 'ge', type: 'endEvent', name: 'Stay booked' },
        ],
        edges: flows(['gs', 'gconf', 'ginv', 'ge']),
      },
    ],
    messageFlows: [
      { id: 'm_conf', name: 'Confirmation', source: 'conf', target: 'gconf' },
      { id: 'm_inv', name: 'Invoice', source: 'inv', target: 'ginv' },
    ],
  };

  const generate = (model, view, opts = {}) => runPipeline(copy(model), { catalog: copy(ROOM_CAT), view: copy(view), ...opts });
  const boxesOverlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const centreX = (b) => b.x + b.w / 2;
  /** The point where a flow meets the pool `id`, and the pool's box. */
  const dockOn = (r, flowId, id) => {
    const pts = r.coordMap.edgeCoords[flowId];
    const mf = r.coordMap.poolCoords[id];
    const p = [pts[0], pts[pts.length - 1]].find((q) => Math.abs(q.y - mf.y) < 1e-6 || Math.abs(q.y - (mf.y + mf.h)) < 1e-6);
    return { p, box: mf };
  };
  /** Every moved flow docks on its pool's outline inside it, the docks on one outline keep apart. */
  function expectSpread(r, flowIds, pool) {
    const docks = flowIds.map((id) => dockOn(r, id, pool));
    for (const { p, box } of docks) {
      expect(p).toBeDefined();
      expect(p.x).toBeGreaterThan(box.x);
      expect(p.x).toBeLessThan(box.x + box.w);
    }
    for (let i = 0; i < docks.length; i++) {
      for (let j = i + 1; j < docks.length; j++) {
        if (docks[i].p.y !== docks[j].p.y) continue;
        expect(Math.abs(docks[i].p.x - docks[j].p.x)).toBeGreaterThanOrEqual(10);
      }
    }
    return docks.map(({ p }) => p.x);
  }
  /** No two labels of these flows overlap, and no H18. */
  function expectReadableLabels(r, flowIds) {
    const boxes = flowIds.map((id) => edgeLabelBox(r.coordMap.edgeLabels[id]));
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(boxesOverlap(boxes[i], boxes[j])).toBe(false);
    expect(codes(r)).not.toContain('H18');
  }

  test('three hidden send tasks: three straight lines between the bridged neighbours, labels apart', async () => {
    const r = await generate(THREE_SENDS, hideSteps(['conf', 'inv', 'key']));
    expect(r.validation.errors).toEqual([]);
    expect(r.validation.warnings).toEqual([]);
    expect(r.diagnostics.issues).toEqual([]);
    expect(codes(r)).toEqual(['H23', 'H23', 'H23']);
    const ids = ['m_conf', 'm_inv', 'm_key'];
    const xs = expectSpread(r, ids, 'Pool_Room');
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    const { coords } = r.coordMap;
    for (const id of ids) {
      const pts = r.coordMap.edgeCoords[id];
      expect(pts).toHaveLength(2);
      expect(pts[0].x).toBe(pts[1].x);
      expect(pts[0].x).toBeGreaterThan(centreX(coords.check));
      expect(pts[0].x).toBeLessThan(centreX(coords.prep));
    }
    expectReadableLabels(r, ids);
  });

  test('both directions, a pool above and one below', async () => {
    const r = await generate(TWO_SIDES, hideSteps(['conf', 'pay', 'clean', 'done']));
    expect(r.validation.errors).toEqual([]);
    expect(r.validation.warnings).toEqual([]);
    expect(r.diagnostics.issues).toEqual([]);
    const { poolCoords } = r.coordMap;
    // the two black boxes lie on either side of the room pool
    const sides = ['P_Guest', 'P_Cleaning'].map((id) => Math.sign(poolCoords[id].y - poolCoords.Pool_Room.y));
    expect(sides.sort()).toEqual([-1, 1]);
    expectSpread(r, ['m_conf', 'm_pay', 'm_clean', 'm_done'], 'Pool_Room');
    for (const [id, other] of [['m_conf', 'P_Guest'], ['m_pay', 'P_Guest'], ['m_clean', 'P_Cleaning'], ['m_done', 'P_Cleaning']]) {
      const pts = r.coordMap.edgeCoords[id];
      expect(pts).toHaveLength(2);
      expect(pts[0].x).toBe(pts[1].x);
      expect(dockOn(r, id, other).p).toBeDefined();
    }
    expectReadableLabels(r, ['m_conf', 'm_pay', 'm_clean', 'm_done']);
  });

  test('the other end a drawn step: the pool end docks level with it', async () => {
    const r = await generate(GUEST_POOL, hideSteps(['conf', 'inv']));
    expect(r.validation.errors).toEqual([]);
    expect(r.diagnostics.issues).toEqual([]);
    const { coords } = r.coordMap;
    for (const [id, step] of [['m_conf', 'gconf'], ['m_inv', 'ginv']]) {
      const pts = r.coordMap.edgeCoords[id];
      expect(pts).toHaveLength(2);
      expect(pts[0].x).toBeCloseTo(centreX(coords[step]), 6);
      expect(pts[1].x).toBeCloseTo(centreX(coords[step]), 6);
    }
    expectSpread(r, ['m_conf', 'm_inv'], 'Pool_Room');
    expectReadableLabels(r, ['m_conf', 'm_inv']);
  });

  test('two groups side by side keep a label width apart', async () => {
    const sends = (ids) => ids.map(([id, name]) => ({ id, type: 'sendTask', name }));
    const groups = [['s1', 'Send booking confirmation'], ['s2', 'Send invoice with tax'], ['s3', 'Send arrival details'], ['s4', 'Send key code']];
    const later = [['s5', 'Send breakfast menu'], ['s6', 'Send parking permit']];
    const model = {
      $schemaVersion: '2.0', language: 'en',
      pools: [{
        id: 'Pool_Room', name: 'Room booking',
        nodes: [
          { id: 'start', type: 'startEvent', name: 'Request received' }, clerk('check', 'Check request'),
          ...sends(groups), clerk('prep', 'Prepare room'), ...sends(later), clerk('greet', 'Greet guest'),
          { id: 'end', type: 'endEvent', name: 'Guest arrived' },
        ],
        edges: flows(['start', 'check', 's1', 's2', 's3', 's4', 'prep', 's5', 's6', 'greet', 'end']),
      }],
      collapsedPools: [{ id: 'P_Guest', name: 'Guest' }],
      messageFlows: [...groups, ...later].map(([id, name]) => ({ id: `m_${id}`, name: name.replace('Send ', ''), source: id, target: 'P_Guest' })),
    };
    const ids = [...groups, ...later].map(([id]) => `m_${id}`);
    const r = await generate(model, hideSteps([...groups, ...later].map(([id]) => id)));
    expect(r.validation.errors).toEqual([]);
    const xs = expectSpread(r, ids, 'Pool_Room');
    for (let i = 1; i < xs.length; i++) {
      const w = edgeLabelBox(r.coordMap.edgeLabels[ids[i - 1]]).w;
      expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(w);
    }
    expectReadableLabels(r, ids);
  });

  test('both ends moved: one straight line between the two pools, at the source end\'s neighbours', async () => {
    const r = await generate(GUEST_POOL, hideSteps(['conf', 'gconf']));
    expect(r.validation.errors).toEqual([]);
    expect(r.diagnostics.issues).toEqual([]);
    expect(codes(r).filter((c) => c === 'H23')).toHaveLength(2);
    const pts = r.coordMap.edgeCoords.m_conf;
    expect(pts).toHaveLength(2);
    expect(pts[0].x).toBe(pts[1].x);
    expect(dockOn(r, 'm_conf', 'Pool_Room').p).toBeDefined();
    expect(dockOn(r, 'm_conf', 'Pool_Guest').p).toBeDefined();
    const { coords } = r.coordMap;
    expect(pts[0].x).toBeGreaterThan(centreX(coords.check));
    expect(pts[0].x).toBeLessThan(centreX(coords.inv));
  });

  test('with aligned ports (the default) and with centred ports the moved flows are spread the same way', async () => {
    const plain = await generate(THREE_SENDS, hideSteps(['conf', 'inv', 'key']));
    const aligned = await generate(THREE_SENDS, hideSteps(['conf', 'inv', 'key'], { layout: { alignParticipantPorts: true } }));
    const centred = await generate(THREE_SENDS, hideSteps(['conf', 'inv', 'key'], { layout: { alignParticipantPorts: false } }));
    for (const id of ['m_conf', 'm_inv', 'm_key']) {
      expect(aligned.coordMap.edgeCoords[id]).toEqual(plain.coordMap.edgeCoords[id]);
      expect(centred.coordMap.edgeCoords[id]).toEqual(plain.coordMap.edgeCoords[id]);
    }
    expectReadableLabels(aligned, ['m_conf', 'm_inv', 'm_key']);
    expectReadableLabels(centred, ['m_conf', 'm_inv', 'm_key']);
  });

  test('the command line with --strict exits 0 for the three hidden send tasks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'view-reduce-moved-'));
    try {
      const model = join(dir, 'room.json');
      writeFileSync(model, JSON.stringify({ ...THREE_SENDS, catalog: 'room-catalog.json' }));
      writeFileSync(join(dir, 'room-catalog.json'), JSON.stringify(ROOM_CAT));
      writeFileSync(join(dir, 'view.json'), JSON.stringify(hideSteps(['conf', 'inv', 'key'])));
      const res = spawnSync(process.execPath, [join(__dirname, 'pipeline.js'), model, join(dir, 'out'), '--strict', `--view=${join(dir, 'view.json')}`], { encoding: 'utf8' });
      expect({ status: res.status, stderr: res.stderr }).toEqual({ status: 0, stderr: '' });
      expect(res.stdout).not.toContain('[H18]');
      expect(existsSync(join(dir, 'out.bpmn'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('every hint of every case', () => {
  // Catalogue-wide or model-wide hints (elements empty or a catalogue id), and the hints about the
  // view's request, name no drawn element.
  const EXEMPT = new Set(['H07', 'H09', 'H12', 'H13', 'H14', 'H21', 'H22', 'H23', 'H24']);
  test.each(CASES.map(([name]) => [name]))('%s: each hint names a drawn element first', async (name) => {
    const r = await run(name);
    const { notDrawn, prunedLanes } = reductionOf(name);
    for (const h of r.validation.hints) {
      if (EXEMPT.has(h.code)) continue;
      const [first] = h.elements;
      expect({ code: h.code, first, inXml: r.bpmnXml.includes(`id="${first}"`) }).toEqual({ code: h.code, first, inXml: true });
      expect(notDrawn.has(first) || prunedLanes.has(first)).toBe(false);
    }
  });
});
