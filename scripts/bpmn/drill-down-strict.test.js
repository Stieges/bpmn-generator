// `--drill-down --strict`, through the CLI: the verdict is that of --strict on the undivided model,
// and every diagram of the set must be producible. What else a diagram of the set shows on its own is
// printed as a note and decides nothing. The runs of a test go side by side.
import { describe, test, expect, afterAll } from '@jest/globals';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PIPELINE = join(dirname(fileURLToPath(import.meta.url)), 'pipeline.js');
const work = mkdtempSync(join(tmpdir(), 'drill-down-strict-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const chain = (ids) => ids.slice(1).map((id, i) => ({ id: `f_${ids[i]}_${id}`, source: ids[i], target: id }));

/** An expanded subprocess without findings; `inner` goes between its two tasks. */
const prepare = (id, name, inner = null) => ({
  id, name, type: 'subProcess', isExpanded: true,
  nodes: [
    { id: `${id}_start`, type: 'startEvent', name: 'Preparation started' },
    { id: `${id}_fetch`, type: 'userTask', name: 'Fetch book' },
    ...(inner ? [inner] : []),
    { id: `${id}_label`, type: 'userTask', name: 'Label book' },
    { id: `${id}_end`, type: 'endEvent', name: 'Book prepared' },
  ],
  edges: chain([`${id}_start`, `${id}_fetch`, ...(inner ? [inner.id] : []), `${id}_label`, `${id}_end`]),
});

/** Lending a book: a main process around one expanded subprocess, without findings. */
const lending = (sub = prepare('prepare', 'Prepare book'), root = {}) => ({
  id: 'lending', name: 'Lend book', language: 'en',
  nodes: [
    { id: 'start', type: 'startEvent', name: 'Request received' },
    { id: 'check', type: 'userTask', name: 'Check card' },
    sub,
    { id: 'hand', type: 'userTask', name: 'Hand over book' },
    { id: 'end', type: 'endEvent', name: 'Book lent' },
  ],
  edges: chain(['start', 'check', sub.id, 'hand', 'end']),
  ...root,
});
/** `lending` with a change to its subprocess. */
const withSub = (change, root) => { const sub = prepare('prepare', 'Prepare book'); change(sub); return lending(sub, root); };

/** The same as a pool with two lanes; `lane` is what the nodes `isLaned` picks inside the subprocess carry. */
const laned = (isLaned, more = []) => {
  const { nodes, edges } = lending();
  nodes[2].nodes.push(...more);
  for (const n of nodes) n.lane = n === nodes[2] ? 'store' : 'desk';
  for (const n of nodes[2].nodes) if (isLaned(n)) n.lane = 'store';
  return { language: 'en', pools: [{ id: 'library', name: 'Library', lanes: [{ id: 'desk', name: 'Desk' }, { id: 'store', name: 'Store' }], nodes, edges }] };
};

/** A rule warning (S07) in `container`: behind `from`, one exit of a decision leads to a task without a way on. */
const addDeadEnd = (container, from, id) => {
  const flow = container.edges.find((e) => e.source === from);
  container.nodes.push({ id: `${id}_gw`, type: 'exclusiveGateway', name: 'Book damaged?' }, { id, type: 'userTask', name: 'Note damage' });
  container.edges.push({ id: `${id}_no`, source: `${id}_gw`, target: flow.target, label: 'No' }, { id: `${id}_yes`, source: `${id}_gw`, target: id, label: 'Yes' });
  flow.target = `${id}_gw`;
};
/** An event subprocess beside the main flow; its start does not interrupt, which its cut-out cannot say (S15). */
const eventSub = (s) => {
  Object.assign(s, { isEventSubProcess: true });
  Object.assign(s.nodes[0], { marker: 'message', isInterrupting: false });
};
const eventSubprocess = () => {
  const lc = withSub(eventSub);
  lc.edges = chain(['start', 'check', 'hand', 'end']);
  return lc;
};
const DEAD_END = (id) => `Node "${id}" has no outgoing flow`;
const dropEnd = (container) => { container.nodes.pop(); container.edges.pop(); };
const rename = (lc, from, to) => JSON.parse(JSON.stringify(lc).replaceAll(`"${from}"`, `"${to}"`));

const cli = (model, ...flags) => new Promise((done) => {
  const dir = mkdtempSync(join(work, 'run-'));
  const file = `${dir}.json`;
  writeFileSync(file, JSON.stringify(model));
  execFile(process.execPath, [PIPELINE, file, 'out', ...flags], { cwd: dir, encoding: 'utf8', timeout: 50000 }, (error, stdout, stderr) => {
    done({ status: error ? error.code : 0, stdout, stderr, files: readdirSync(dir).sort(), read: (name) => readFileSync(join(dir, name), 'utf8') });
  });
});
const drill = (model, ...flags) => cli(model, '--drill-down', ...flags);
/** The flag for a rule set with `over` on top of an empty one. */
const ruleSet = (over) => {
  const file = join(mkdtempSync(join(work, 'set-')), 'set.json');
  writeFileSync(file, JSON.stringify({ set: 'library', title: { en: 'Library' }, version: '1.0', languages: ['en'], ...over }));
  return `--rules=${file}`;
};
const ALL = ['out.bpmn', 'out.svg', 'out_index.html', 'out_prepare.bpmn', 'out_prepare.svg'];
const PARENT = ['out.bpmn', 'out.svg', 'out_index.html'];
const NOTES = 'Notes on the diagram of subprocess prepare';

describe('what --strict refuses in the undivided model, --drill-down --strict refuses', () => {
  const signals = { definitions: [{ id: 'Ready', type: 'signal', name: 'Ready' }, { id: 'Damaged', type: 'signal', name: 'Damaged' }] };
  // A subprocess with a boundary event inside an expanded one: only the undivided drawing leads the
  // boundary flow through the task behind it (DI11). Should the layout learn to avoid that, another
  // model with a finding only there has to take its place.
  const flowThroughTask = () => {
    const [start, , sub, hand, end] = lending().nodes;
    const nodes = [start, sub, { id: 'late', type: 'boundaryEvent', name: 'Book missing', marker: 'timer', attachedTo: 'prepare' },
      { id: 'notice', type: 'userTask', name: 'Send notice' }, hand, end, { id: 'stop', type: 'endEvent', name: 'Request declined' }];
    const edges = [...chain(['start', 'prepare']), ...chain(['late', 'notice']), ...chain(['prepare', 'hand', 'end']), ...chain(['notice', 'stop'])];
    return {
      id: 'desk', name: 'Run desk', language: 'en', edges: chain(['open', 'day', 'closed']),
      nodes: [{ id: 'open', type: 'startEvent', name: 'Desk opened' }, { id: 'day', type: 'subProcess', name: 'Lend books', isExpanded: true, nodes, edges },
        { id: 'closed', type: 'endEvent', name: 'Desk closed' }],
    };
  };
  test.each([
    ['a warning in the main process', () => { const lc = lending(); addDeadEnd(lc, 'check', 'dead'); return lc; }, DEAD_END('dead')],
    ['an expanded subprocess without content', () => withSub((s) => Object.assign(s, { nodes: [], edges: [] })), 'Missing startEvent'],
    ['an event that names none of two definitions', () => withSub((s) => { s.nodes.at(-1).marker = 'signal'; }, signals), 'has marker "signal" but no signalRef'],
    ['a step id used inside and outside', () => rename(lending(), 'prepare_label', 'check'), 'Pipeline error'],
    ['a flow id used inside and outside', () => rename(lending(), 'f_prepare_start_prepare_fetch', 'f_start_check'), 'DI07 Sequence flow "f_start_check"'],
    ['a step inside with the id of the process', () => rename(lending(), 'prepare_label', 'lending'), 'lies outside its participant "lending"'],
    ['a step inside with the id of a definition', () => rename(withSub(() => {}, signals), 'prepare_fetch', 'Ready'), 'duplicate ID <Ready>'],
    ['a step inside with the id of a lane', () => rename(laned(() => false), 'prepare_fetch', 'desk'), 'duplicate ID <desk>'],
    ['an association from a step inside to nothing', () => withSub(() => {}, { associations: [{ id: 'as', source: 'prepare_fetch', target: 'gone' }] }), 'unresolved reference'],
    ['a flow through a task on the undivided drawing only', flowThroughTask, 'DI11 Sequence flow "f_late_notice"'],
  ])('%s', async (_, model, message) => {
    const [plain, both, loose] = await Promise.all([cli(model(), '--strict'), drill(model(), '--strict'), drill(model())]);
    expect([plain.status, both.status, both.files]).toEqual([1, 1, []]);
    expect(both.stderr).toContain(message);
    // The verdict is the last thing said, in the words of the run without --drill-down.
    expect(both.stderr.endsWith(plain.stderr)).toBe(true);
    expect(loose.status).toBe(0);
  }, 90000);

  test('a mistake in two subprocesses is reported for both, whatever their diagrams say', async () => {
    const lc = lending();
    const pack = prepare('pack', 'Pack book');
    for (const sub of [lc.nodes[2], pack]) sub.nodes.splice(0, 1) && sub.edges.splice(0, 1);
    lc.nodes.splice(3, 0, pack);
    lc.edges = chain(['start', 'check', 'prepare', 'pack', 'hand', 'end']);
    const r = await drill(lc, '--strict');
    expect([r.status, r.files]).toEqual([1, []]);
    for (const name of ['Prepare book', 'Pack book']) expect(r.stderr).toContain(`[SubProcess "${name}"] Missing startEvent.`);
  }, 60000);
});

describe('what --strict accepts, --drill-down --strict accepts', () => {
  const errorRef = () => withSub((s) => Object.assign(s.nodes.at(-1), { name: 'Book missing', marker: 'error', errorRef: 'Missing' }),
    { definitions: [{ id: 'Missing', type: 'error', name: 'Book missing', errorCode: 'B1' }, { id: 'Late', type: 'message', name: 'Late' }] });
  const artifacts = () => [{ id: 'card', type: 'dataObjectReference', name: 'Card' }, { id: 'hint', type: 'textAnnotation', name: 'Handle with care' }];
  const adHoc = () => withSub((s) => {
    s.isAdHoc = true;
    s.nodes.push({ id: 'clean', type: 'userTask', name: 'Clean book' }, { id: 'mend', type: 'userTask', name: 'Repair cover' });
  });

  test.each([
    ['clean', () => lending(), null],
    ['a subprocess name too long for a pool or lane', () => withSub((s) => { s.name = 'Prepare the requested book for lending'; }), 'Name exceeds 25 chars'],
    ['an event subprocess whose start does not interrupt', eventSubprocess, 'isInterrupting'],
    ['a reference to a top-level definition', errorRef, null, (r) => {
      expect(r.read('out_prepare.bpmn')).toMatch(/<bpmn:error id="Missing"[^>]*errorCode="B1"/);
      expect(r.read('out_prepare.bpmn')).toContain('<bpmn:errorEventDefinition errorRef="Missing"');
    }],
    ['a data object and a note with a lane of the outer pool', () => laned((n) => ['card', 'hint'].includes(n.id), artifacts()), null],
    ['an ad hoc subprocess with unconnected tasks', adHoc, 'appears isolated'],
    ['a task without a way on in the subprocess', () => withSub((s) => addDeadEnd(s, 'prepare_fetch', 'dead')), DEAD_END('dead')],
  ])('%s', async (_, model, note, inFiles = () => {}) => {
    const [plain, both, loose] = await Promise.all([cli(model(), '--strict'), drill(model(), '--strict'), drill(model())]);
    expect([plain.status, plain.stderr]).toEqual([0, '']);
    expect([both.status, both.files]).toEqual([0, ALL]);
    // Notes alone, and the same with and without --strict.
    expect(both.stderr).not.toMatch(/[✗⚠]/);
    if (note === null) expect(both.stderr).toBe('');
    else expect(both.stderr.slice(both.stderr.indexOf(NOTES))).toContain(note);
    expect([loose.status, loose.stderr]).toEqual([0, both.stderr]);
    for (const f of ALL) expect(loose.read(f)).toBe(both.read(f));
    inFiles(both);
  }, 90000);

  test('a reference inside a nested subprocess brings the definitions to the diagram around it as well', async () => {
    const repair = prepare('repair', 'Repair book');
    Object.assign(repair.nodes.at(-1), { marker: 'error', errorRef: 'Missing' });
    const r = await drill(lending(prepare('prepare', 'Prepare book', repair), { definitions: [{ id: 'Missing', type: 'error', name: 'Book missing' }] }), '--strict');
    expect([r.status, r.stderr]).toEqual([0, '']);
    for (const f of ['out_prepare.bpmn', 'out_repair.bpmn']) expect(r.read(f)).toContain('errorRef="Missing"');
  }, 60000);

  test('nodes with a lane of the outer pool are drawn like nodes without one', async () => {
    const [a, b] = await Promise.all([drill(laned(() => true, artifacts()), '--strict'), drill(laned(() => false, artifacts()), '--strict')]);
    expect([a.status, a.stderr]).toEqual([0, '']);
    for (const f of ALL) expect(a.read(f)).toBe(b.read(f));
  }, 60000);

  test('a hint of the undivided model is not repeated for the parent', async () => {
    const lc = lending();
    lc.nodes[1].name = 'Xyz card'; // H14: the first word is in no verb list
    const [both, loose] = await Promise.all([drill(lc, '--strict'), drill(lc)]);
    for (const r of [both, loose]) expect(r.stdout.match(/\[H14\][^\n]*'Xyz'/g)).toHaveLength(1);
  }, 60000);
});

describe('a diagram that cannot be produced', () => {
  test('a subprocess in a subprocess without an end, which --strict alone does not see: refused with its name and the reason', async () => {
    const repair = prepare('repair', 'Repair book');
    dropEnd(repair);
    const model = lending(prepare('prepare', 'Prepare book', repair));
    const [plain, both, loose] = await Promise.all([cli(model, '--strict'), drill(model, '--strict'), drill(model)]);
    expect(plain.status).toBe(0); // premise
    expect([both.status, both.files]).toEqual([1, []]);
    expect(both.stderr).toMatch(/No diagram of subprocess repair \(pipeline blocked\):\n.*Missing endEvent/);
    expect(both.stderr).toContain('✗ --strict: 2 diagram(s) cannot be produced: the diagram of subprocess prepare, the diagram of subprocess repair. No files written.');
    expect([loose.status, loose.files]).toEqual([0, PARENT]);
    expect(loose.stderr).toContain('No diagram of subprocess repair');
    expect(loose.stderr).not.toContain('✗'); // exit 0
  }, 90000);

  // A rule set's own severities block a subprocess diagram as they block any diagram.
  const k01 = () => ({
    language: 'en', pools: [{ id: 'library', name: 'Library', lanes: [{ id: 'desk', name: 'Desk' }], ...(() => {
      const { nodes, edges } = withSub((s) => { s.nodes[2].control = { type: 'approval', secures: ['prepare_fetch'] }; });
      for (const n of [...nodes, ...nodes[2].nodes]) n.lane = 'desk';
      return { nodes, edges };
    })() }],
  });
  const dataRule = () => {
    const dir = mkdtempSync(join(work, 'house-'));
    mkdirSync(join(dir, 'rules'));
    writeFileSync(join(dir, 'rules', 'HSE-W01.json'), JSON.stringify({
      id: 'HSE-W01', title: { en: 'Names' }, category: 'wording', notation: 'BPMN', layer: 'style', runsIn: 'main', severity: 'ERROR',
      description: { en: 'x' }, check: { nameLength: { max: 20 } }, messages: { default: { en: '{id} is too long' } },
      tests: [{ element: { type: 'userTask', name: 'Fetch the requested book' }, expect: 'hit' }, { element: { type: 'userTask', name: 'Fetch book' }, expect: 'ok' }],
    }));
    writeFileSync(join(dir, 'set.json'), JSON.stringify({ set: 'house', title: { en: 'House' }, version: '1.0', languages: ['en'], idPrefix: 'HSE', rules: ['rules/HSE-W01.json'] }));
    return `--rules=${join(dir, 'set.json')}`;
  };
  test.each([
    ['K01 as an error', k01, () => ruleSet({ extends: ['controls'], severity: { K01: 'ERROR' } }), 1, 'is performed by the role'],
    ['a rule of the set itself', () => withSub((s) => { s.nodes[1].name = 'Fetch the requested book'; }), dataRule, 1, 'prepare_fetch is too long'],
    ['S15 as an error, on the cut-out only', eventSubprocess, () => ruleSet({ severity: { S15: 'ERROR' } }), 0, 'isInterrupting'],
  ])('%s in a subprocess: no diagram of it, with --strict no files', async (_, model, flag, plainStatus, message) => {
    const set = flag();
    const [plain, both, loose] = await Promise.all([cli(model(), set, '--strict'), drill(model(), set, '--strict'), drill(model(), set)]);
    expect([plain.status, both.status, both.files]).toEqual([plainStatus, 1, []]);
    expect([loose.status, loose.files]).toEqual([0, PARENT]);
    expect(loose.stderr).toMatch(new RegExp(`No diagram of subprocess prepare[^]*${message}`));
  }, 90000);

  test.each([
    ['a file that would not load: a step has the id the lane of the diagram gets', 'Lane_prepare', /error: [^]*duplicate ID <Lane_prepare>/],
    ['a broken drawing: a step has the id the pool of the diagram gets', 'Pool_prepare', /error: DI03 Node "prepare_/],
  ])('%s', async (_, id, message) => {
    const model = rename(lending(), 'prepare_fetch', id);
    const [plain, both, loose] = await Promise.all([cli(model, '--strict'), drill(model, '--strict'), drill(model)]);
    expect(plain.status).toBe(0); // premise
    expect([both.status, both.files]).toEqual([1, []]);
    expect(both.stderr).toMatch(message);
    expect(both.stderr).toContain('✗ --strict: 1 diagram(s) cannot be produced: the diagram of subprocess prepare. No files written.');
    expect([loose.status, loose.files]).toEqual([0, ALL]);
    expect(loose.stderr).toMatch(message);
  }, 90000);

  test('a subprocess whose layout fails is left out; the others are written', async () => {
    // A nested subprocess and a step in it share an id, and a note hangs beside them.
    const model = rename(lending(prepare('prepare', 'Prepare book', prepare('repair', 'Repair book'))), 'repair_label', 'repair');
    model.nodes[2].nodes.push({ id: 'hint', type: 'textAnnotation', name: 'Handle with care' });
    model.associations = [{ id: 'as', source: 'hint', target: 'prepare_fetch' }];
    const [both, loose] = await Promise.all([drill(model, '--strict'), drill(model)]);
    expect([both.status, both.files]).toEqual([1, []]);
    expect([loose.status, loose.files]).toEqual([0, [...PARENT, 'out_repair.bpmn', 'out_repair.svg']]);
    expect(loose.stderr).toMatch(/No diagram of subprocess prepare \(pipeline blocked\):\n  · The diagram could not be generated: ./);
    expect(loose.stderr).not.toMatch(/\n\s+at /);
  }, 60000);

  test('a message flow to a step inside: the drill-down is named as the reason, other errors of the parent stay', async () => {
    const { nodes, edges } = withSub((s) => { s.nodes[1].type = 'receiveTask'; });
    const model = {
      language: 'en', pools: [{ id: 'library', name: 'Library', nodes, edges }], collapsedPools: [{ id: 'reader', name: 'Reader' }],
      messageFlows: [{ id: 'reply', name: 'Reply', source: 'reader', target: 'prepare_fetch' }],
    };
    const noEnd = JSON.parse(JSON.stringify(model));
    dropEnd(noEnd.pools[0]);
    const [plain, both, loose, more] = await Promise.all([cli(model, '--strict'), drill(model, '--strict'), drill(model), drill(noEnd)]);
    expect(plain.status).toBe(0); // premise
    for (const r of [both, loose, more]) {
      expect([r.status, r.files]).toEqual([1, []]);
      expect(r.stderr).toContain('MessageFlow "reply" ends at "prepare_fetch" inside the subprocess "prepare", which the parent diagram of --drill-down shows closed');
      expect(r.stderr).not.toContain('unknown');
      expect(r.stderr.includes('Missing endEvent')).toBe(r === more);
    }
  }, 90000);

  test('a blocked parent does not hide what a subprocess shows, and no warning is said twice', async () => {
    const lc = withSub((s) => addDeadEnd(s, 'prepare_fetch', 'dead'));
    dropEnd(lc);
    for (const r of await Promise.all([drill(lc), drill(lc, '--strict')])) {
      expect([r.status, r.files]).toEqual([1, []]);
      expect(r.stderr).toMatch(/✗ Errors \(pipeline blocked\)[^]*Missing endEvent/);
      expect(r.stderr).toContain(DEAD_END('dead'));
      expect(r.stderr.split(DEAD_END('hand'))).toHaveLength(2);
    }
  }, 60000);
});

describe('findings in the parent and in a subprocess', () => {
  const both = () => { const lc = withSub((s) => addDeadEnd(s, 'prepare_fetch', 'sub_dead')); addDeadEnd(lc, 'check', 'main_dead'); return lc; };

  test('--strict counts that of the undivided model and prints it once; the other is a note', async () => {
    const r = await drill(both(), '--strict');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('✗ --strict: 1 warning(s)');
    expect(r.stderr.split(DEAD_END('main_dead'))).toHaveLength(2);
    expect(r.stderr.slice(r.stderr.indexOf(NOTES))).toContain(DEAD_END('sub_dead'));
  }, 60000);

  test('without --strict both are notes on stderr, the files are written, exit 0', async () => {
    const r = await drill(both());
    expect([r.status, r.files]).toEqual([0, ALL]);
    expect(r.stderr).toMatch(/Notes on the parent diagram[^]*"main_dead"[^]*Notes on the diagram of subprocess prepare[^]*"sub_dead"/);
    expect(r.stdout).not.toContain('has no outgoing flow');
  }, 60000);
});

describe('a rule set decides through the undivided model', () => {
  /** One exit of a decision without a label (M04). */
  const unlabelled = (container) => {
    addDeadEnd(container, container.nodes[1].id, 'damage');
    delete container.edges.at(-1).label;
    container.nodes.push({ id: 'noted', type: 'endEvent', name: 'Damage noted' });
    container.edges.push({ id: 'f_noted', source: 'damage', target: 'noted' });
  };
  test.each([
    ['off', 0, { off: ['M04'] }], ['INFO', 0, { severity: { M04: 'INFO' } }], ['WARNING', 1, {}], ['ERROR', 1, { severity: { M04: 'ERROR' } }],
  ])('M04 %s: exit %i for the main process; in a subprocess, where --strict does not look, only an error counts, as it costs the diagram', async (severity, status, over) => {
    const main = lending();
    unlabelled(main);
    const sub = withSub(unlabelled);
    const set = ruleSet(over);
    const [plain, both, plainSub, bothSub] = await Promise.all([cli(main, set, '--strict'), drill(main, set, '--strict'), cli(sub, set, '--strict'), drill(sub, set, '--strict')]);
    expect([plain.status, both.status, plainSub.status]).toEqual([status, status, 0]);
    expect([bothSub.status, bothSub.files]).toEqual(severity === 'ERROR' ? [1, []] : [0, ALL]);
    expect(bothSub.stderr.includes('missing label')).toBe(status === 1);
  }, 90000);
});
