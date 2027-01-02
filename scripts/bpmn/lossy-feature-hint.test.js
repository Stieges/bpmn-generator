/**
 * H25: an element uses a feature the BPMN XML does not carry (#87, #99): `isAdHoc` on a node that is
 * no `subProcess` (an ad hoc subprocess is written as one: ad-hoc-subprocess.test.js)
 * and the event markers `multiple` and `parallelMultiple`. The hint reports; it writes nothing, so
 * the XML stays as it was and a re-import still loses the feature.
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runPipeline } from './pipeline.js';
import { bpmnToLogicCore } from './import.js';
import { lossyFeatureHints, LOSSY_MARKERS, UNWRITTEN_FIELDS } from './lossy-feature-hint.js';
import { OMG_NODE_FIELD_SCOPE } from './types.js';
import { VOCABULARY } from '../shared/ontology.js';
import { MESSAGE_CODES } from '../shared/message-codes.js';
import { handleToolCall } from '../mcp-bpmn-server.js';
import { server, _resetRateLimit } from '../http-server.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const h25 = (r) => r.validation.hints.filter((h) => h.code === 'H25');
const seq = (ids) => ids.slice(1).map((t, i) => ({ id: `f_${ids[i]}_${t}`, source: ids[i], target: t }));

/** A library loan: every lossy feature once, at the top level and inside an expanded subprocess, which is ad hoc and no loss. */
function loan() {
  const inner = [
    { id: 'sp_s', type: 'startEvent', name: 'Preparation started' },
    { id: 'sp_t', type: 'task', name: 'Check the cover' },
    { id: 'sp_w', type: 'intermediateCatchEvent', name: 'Card stamped', marker: 'multiple' },
    { id: 'sp_e', type: 'endEvent', name: 'Book prepared' },
  ];
  const nodes = [
    { id: 'start', type: 'startEvent', name: 'Request received', marker: 'multiple' },
    { id: 'wait', type: 'intermediateCatchEvent', name: 'Book returned', marker: 'parallelMultiple' },
    { id: 'sp', type: 'subProcess', name: 'Prepare the book', isAdHoc: true, isExpanded: true,
      nodes: inner, edges: seq(inner.map((n) => n.id)) },
    { id: 'lend', type: 'userTask', name: 'Hand over the book', isAdHoc: true },
    { id: 'end', type: 'endEvent', name: 'Book lent', marker: 'multiple' },
  ];
  return { id: 'Process_loan', name: 'Lend a book', language: 'en', nodes, edges: seq(nodes.map((n) => n.id)) };
}

/** The same chain without any lossy feature: plain and supported markers, isAdHoc false. */
function plainLoan() {
  const inner = [
    { id: 'sp_s', type: 'startEvent', name: 'Preparation started' },
    { id: 'sp_t', type: 'task', name: 'Check the cover' },
    { id: 'sp_e', type: 'endEvent', name: 'Book prepared' },
  ];
  const nodes = [
    { id: 'start', type: 'startEvent', name: 'Request received', marker: 'message' },
    { id: 'wait', type: 'intermediateCatchEvent', name: 'Book returned', marker: 'timer',
      timerExpression: { type: 'duration', value: 'P14D' } },
    { id: 'sp', type: 'subProcess', name: 'Prepare the book', isAdHoc: false, isExpanded: true,
      nodes: inner, edges: seq(inner.map((n) => n.id)) },
    { id: 'end', type: 'endEvent', name: 'Book lent', marker: 'none' },
  ];
  return { id: 'Process_loan', name: 'Lend a book', nodes, edges: seq(nodes.map((n) => n.id)) };
}

const findNode = (lc, id) => {
  const walk = (nodes) => {
    for (const n of nodes || []) {
      if (n.id === id) return n;
      const hit = walk(n.nodes);
      if (hit) return hit;
    }
    return null;
  };
  return (lc.pools || [lc]).map((p) => walk(p.nodes)).find(Boolean) ?? null;
};

describe('the features come from the metadata that records the loss', () => {
  test('the markers are the ontology markers of status lossy', () => {
    expect(LOSSY_MARKERS).toEqual(['multiple', 'parallelMultiple']);
    for (const m of LOSSY_MARKERS) expect(VOCABULARY.markers.find((x) => x.name === m).eventDefinition).toBeNull();
  });

  test('the fields are the node rows nothing writes, without extensions (filled by the importer, never drawn), and the one that picks the element', () => {
    const none = OMG_NODE_FIELD_SCOPE.filter((r) => r.on === 'self' && r.roundTrip === 'none').map((r) => r.field);
    expect(none).toEqual(['extensions']);   // a new such row needs a decision here
    expect(UNWRITTEN_FIELDS).toEqual(['isAdHoc']);
  });

  test('H25 is a registered hint', () => {
    expect(MESSAGE_CODES.H25.family).toBe('hint');
  });
});

describe('lossyFeatureHints', () => {
  test('one hint per element in document order, at every depth, elements [id]', () => {
    const hints = lossyFeatureHints(loan());
    expect(hints.map((h) => [h.code, h.elements])).toEqual([
      ['H25', ['start']], ['H25', ['wait']], ['H25', ['sp_w']], ['H25', ['lend']], ['H25', ['end']],
    ]);
  });

  test('the messages name the element, the feature and the loss', () => {
    const [start, wait, , lend] = lossyFeatureHints(loan());
    expect(start.message).toBe('The start event "start" ("Request received") has the marker "multiple": the SVG draws it, but the .bpmn writes a plain event without an event definition, so BPMN editors and a re-import lose the marker.');
    expect(wait.message).toContain('The intermediate catch event "wait" ("Book returned") has the marker "parallelMultiple"');
    expect(lend.message).toBe('The user task "lend" ("Hand over the book") is ad-hoc (isAdHoc): the SVG draws the tilde, but the .bpmn writes no ad-hoc marker, so BPMN editors and a re-import lose it.');
  });

  test('nothing without a lossy feature: supported markers, marker none, no marker, isAdHoc false', () => {
    expect(lossyFeatureHints(plainLoan())).toEqual([]);
    expect(lossyFeatureHints({ nodes: [{ id: 'e', type: 'endEvent', name: 'Done' }], edges: [] })).toEqual([]);
  });

  test('a marker on a node that is not an event is no event marker', () => {
    expect(lossyFeatureHints({ nodes: [{ id: 't', type: 'task', name: 'Lend book', marker: 'multiple' }] })).toEqual([]);
  });

  test('an activity that is no subprocess is named by its type; a node that is not an activity gets no tilde clause', () => {
    const [task, ev] = lossyFeatureHints({ nodes: [
      { id: 't', type: 'callActivity', name: 'Lend book', isAdHoc: true },
      { id: 'e', type: 'endEvent', isAdHoc: true, marker: 'multiple' },
    ] });
    expect(task.message).toBe('The call activity "t" ("Lend book") is ad-hoc (isAdHoc): the SVG draws the tilde, but the .bpmn writes no ad-hoc marker, so BPMN editors and a re-import lose it.');
    // both features of one element: one hint, the sentences joined, no name without one
    expect(ev.elements).toEqual(['e']);
    expect(ev.message).toBe('The end event "e" is ad-hoc (isAdHoc): the .bpmn writes no ad-hoc marker, so BPMN editors and a re-import lose it. '
      + 'The end event "e" has the marker "multiple": the SVG draws it, but the .bpmn writes a plain event without an event definition, so BPMN editors and a re-import lose the marker.');
  });

  test('every pool, and a child of a collapsed subprocess', () => {
    const hints = lossyFeatureHints({ pools: [
      { id: 'P1', nodes: [{ id: 'a', type: 'startEvent', marker: 'parallelMultiple' }] },
      { id: 'P2', nodes: [{ id: 'c', type: 'subProcess', isExpanded: false, nodes: [{ id: 'c_e', type: 'endEvent', marker: 'multiple' }] }] },
    ] });
    expect(hints.map((h) => h.elements[0])).toEqual(['a', 'c_e']);
    // The XML loses c_e's marker too, but no diagram draws a child of a collapsed subprocess: the
    // SVG draws the children of an expanded one only, and the DI has no shape for c_e.
    expect(hints[1].message).toBe('The end event "c_e" has the marker "multiple": the .bpmn writes a plain event without an event definition, so BPMN editors and a re-import lose the marker (it sits inside a collapsed subprocess, so no diagram draws it).');
    expect(hints[1].message).not.toMatch(/SVG draws/);
  });

  test('inside a collapsed subprocess, at any depth below it, no message claims the SVG draws the feature', () => {
    const hints = lossyFeatureHints({ nodes: [
      { id: 'c', type: 'subProcess', name: 'Shelve returns', isExpanded: false, nodes: [
        { id: 'c_t', type: 'task', name: 'Sort the books', isAdHoc: true },
        { id: 'c_x', type: 'transaction', name: 'Mend the covers', isExpanded: true, isAdHoc: true, nodes: [
          { id: 'c_x_w', type: 'intermediateCatchEvent', name: 'Glue dried', marker: 'parallelMultiple' },
        ] },
      ] },
      // An expanded transaction without children draws none either; the transaction itself is drawn.
      { id: 'x', type: 'transaction', name: 'Weed the shelves', isExpanded: true, isAdHoc: true, nodes: [] },
    ] });
    expect(hints.map((h) => h.elements[0])).toEqual(['c_t', 'c_x', 'c_x_w', 'x']);
    const [t, x, w, drawnSp] = hints.map((h) => h.message);
    expect(t).toBe('The task "c_t" ("Sort the books") is ad-hoc (isAdHoc): the .bpmn writes no ad-hoc marker, so BPMN editors and a re-import lose it (it sits inside a collapsed subprocess, so no diagram draws it).');
    for (const m of [t, x, w]) expect(m).not.toMatch(/draws the tilde|SVG draws/);
    expect(w).toContain('(it sits inside a collapsed subprocess, so no diagram draws it)');
    expect(drawnSp).toBe('The transaction "x" ("Weed the shelves") is ad-hoc (isAdHoc): the SVG draws the tilde, but the .bpmn writes no ad-hoc marker, so BPMN editors and a re-import lose it.');
  });

  test('with sub-planes the message of such a child names the sub-plane, not "no diagram"', async () => {
    const lc = { id: 'p', name: 'Return books', nodes: [
      { id: 's', type: 'startEvent', name: 'Books returned' },
      { id: 'c', type: 'subProcess', name: 'Shelve returns', nodes: [
        { id: 'c_t', type: 'task', name: 'Sort the books' }, { id: 'c_e', type: 'endEvent', name: 'Books shelved', marker: 'multiple' },
      ], edges: [{ id: 'k1', source: 'c_t', target: 'c_e' }] },
      { id: 'e', type: 'endEvent', name: 'Return closed' },
    ], edges: [{ id: 'f1', source: 's', target: 'c' }, { id: 'f2', source: 'c', target: 'e' }] };
    const h25 = async (opts) => (await runPipeline(lc, opts)).validation.hints.filter((h) => h.code === 'H25').map((h) => h.message);
    const text = (where) => [`The end event "c_e" ("Books shelved") has the marker "multiple": the .bpmn writes a plain event without an event definition, so BPMN editors and a re-import lose the marker (it sits inside a collapsed subprocess${where}).`];
    expect(await h25({})).toEqual(text(', so no diagram draws it'));
    expect(await h25({ collapsedSubPlanes: true })).toEqual(text(': only its sub-plane in the .bpmn draws it, without that'));
  });

  test('inside an expanded subprocess the SVG draws the child, and the message says so', () => {
    const spW = lossyFeatureHints(loan()).find((h) => h.elements[0] === 'sp_w');
    expect(spW.message).toBe('The intermediate catch event "sp_w" ("Card stamped") has the marker "multiple": the SVG draws it, but the .bpmn writes a plain event without an event definition, so BPMN editors and a re-import lose the marker.');
  });

  test('a boundary event with a lossy marker', () => {
    expect(lossyFeatureHints({ nodes: [{ id: 'b', type: 'boundaryEvent', attachedTo: 't', marker: 'multiple' }] })
      .map((h) => h.elements)).toEqual([['b']]);
  });
});

describe('H25 from runPipeline', () => {
  let r;
  beforeAll(async () => { r = await runPipeline(loan()); });

  test('reported last, as hints, never as warnings or errors', () => {
    expect(h25(r).map((h) => h.elements[0])).toEqual(['start', 'wait', 'sp_w', 'lend', 'end']);
    // H35 after them: the ad hoc subprocess has a start and an end event.
    expect(r.validation.hints.slice(-6).map((h) => h.code)).toEqual(['H25', 'H25', 'H25', 'H25', 'H25', 'H35']);
    expect(r.validation.errors).toEqual([]);
    expect([...r.validation.warnings, ...(r.validation.infos ?? [])].join('\n')).not.toContain('H25');
  });

  test('what it reports is so: the XML carries none of it, a re-import loses it, the SVG draws it', async () => {
    for (const id of ['start', 'wait', 'sp_w', 'end']) {
      const el = r.bpmnXml.match(new RegExp(`<bpmn:\\w+Event id="${id}"[\\s\\S]*?</bpmn:\\w+Event>`))[0];
      expect([id, /EventDefinition/.test(el)]).toEqual([id, false]);
    }
    expect(r.bpmnXml).toMatch(/<bpmn:userTask id="lend"/);
    expect(r.svg.match(/data-marker="adhoc"/g)).toHaveLength(2);   // sp and lend
    const back = await bpmnToLogicCore(r.bpmnXml);
    expect(findNode(back, 'lend').isAdHoc).toBeUndefined();
    expect(findNode(back, 'sp').isAdHoc).toBe(true);   // no loss, so no H25
    for (const id of ['start', 'wait', 'sp_w', 'end']) expect([id, findNode(back, id).marker]).toEqual([id, undefined]);
  });

  test('a model without a lossy feature gets no H25', async () => {
    expect(h25(await runPipeline(plainLoan()))).toEqual([]);
  });

  test('a marker inferred from the name is never lossy', async () => {
    const m = plainLoan();
    delete findNode(m, 'start').marker;
    findNode(m, 'start').name = 'Message received';
    expect(h25(await runPipeline(m))).toEqual([]);
  });
});

describe('every surface carries it', () => {
  test('CLI: --strict exits 0 and prints each H25', () => {
    const dir = mkdtempSync(join(tmpdir(), 'h25-'));
    try {
      writeFileSync(join(dir, 'loan.json'), JSON.stringify(loan()));
      const res = spawnSync(process.execPath, [join(__dirname, 'pipeline.js'), join(dir, 'loan.json'), join(dir, 'out'), '--strict'], { encoding: 'utf8' });
      expect({ status: res.status, stderr: res.stderr }).toEqual({ status: 0, stderr: '' });
      expect(res.stdout.match(/^ℹ \[H25\] /gm)).toHaveLength(5);
      expect(readFileSync(join(dir, 'out.bpmn'), 'utf8')).toContain('id="sp"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('MCP generate_bpmn carries it in validation.hints; validate_bpmn has no hints', async () => {
    const call = (name, args) => handleToolCall({ params: { name, arguments: args } });
    const gen = JSON.parse((await call('generate_bpmn', { logicCore: loan(), include: ['validation'] })).content[0].text);
    expect(gen.validation.hints.filter((h) => h.code === 'H25').map((h) => h.elements[0])).toEqual(['start', 'wait', 'sp_w', 'lend', 'end']);
    const val = JSON.parse((await call('validate_bpmn', { logicCore: loan() })).content[0].text);
    expect(JSON.stringify(val)).not.toContain('H25');
  });

  describe('HTTP', () => {
    let baseUrl;
    beforeAll(async () => {
      server.keepAliveTimeout = 120_000;
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    });
    afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });
    beforeEach(() => _resetRateLimit());

    test('/api/v1/generate carries it, status success, and the response fits GenerateResponse', async () => {
      const res = await fetch(`${baseUrl}/api/v1/generate`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ logicCore: loan() }),
      });
      const data = await res.json();
      expect(res.status).toBe(200);
      expect(data.status).toBe('success');
      expect(h25(data).map((h) => h.elements[0])).toEqual(['start', 'wait', 'sp_w', 'lend', 'end']);
      const require = createRequire(import.meta.url);
      const Ajv2020 = require('ajv/dist/2020.js').default;
      const ajv = new Ajv2020({ allErrors: true, strict: false });
      require('ajv-formats').default(ajv);
      const api = JSON.parse(readFileSync(new URL('../../references/api-schema.json', import.meta.url), 'utf8'));
      ajv.addSchema(api, api.$id);
      const validate = ajv.getSchema(`${api.$id}#/$defs/GenerateResponse`);
      expect([validate(data), validate.errors]).toEqual([true, null]);
    });
  });
});
