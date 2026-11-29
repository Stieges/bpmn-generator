/**
 * The XML of a diagram whose view hides steps: `bg:reduced` on the definitions, one `bg:hidden`
 * per hidden step in the process it belongs to, and the import notice N02 beside N01 on every
 * import surface. A diagram without hidden steps carries none of it.
 */
import { describe, test, expect, beforeAll, afterAll } from '@jest/globals';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { bpmnXsdStatus, xsdDir } from '../../.github/scripts/fetch-bpmn-xsd.mjs';
import { runPipeline } from './pipeline.js';
import {
  bpmnToLogicCore, bpmnToLogicCoreLegacy, readModelMarker, importNotices,
  MODEL_V2_IMPORT_NOTICE, MODEL_V2_REDUCED_NOTICE, MODEL_V2_REDUCED_NOTICE_CODE,
} from './import.js';
import { validateLogicCoreSchema } from './schema-gate.js';
import { loadNamedView } from '../shared/view.js';
import { FIXTURES_V2_DIR } from '../bench/v2-output-hashes.mjs';
import { handleToolCall } from '../mcp-bpmn-server.js';
import { server, _resetRateLimit } from '../http-server.js';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const fixture = (name) => JSON.parse(readFileSync(join(FIXTURES_V2_DIR, `${name}.json`), 'utf8'));
const copy = (v) => JSON.parse(JSON.stringify(v));
const xsd = bpmnXsdStatus();

const AUTO = fixture('automatic-steps');
const AUTO_CAT = fixture('automatic-steps-catalog');
const UEBERBLICK = { view: 'ueberblick', version: '1.0', lanes: 'role', hide: { automatic: true } };
const HIDDEN_NOTHING = { ...UEBERBLICK, view: 'nothing', hide: { steps: ['no_such_step'] } };
const NOTICE_N01 = { code: 'N01', message: MODEL_V2_IMPORT_NOTICE };
const NOTICE_N02 = { code: 'N02', message: MODEL_V2_REDUCED_NOTICE };

/** The order process with a book-keeping step inside an expanded subprocess. */
const NESTED = {
  $schemaVersion: '2.0', catalog: 'automatic-steps-catalog.json', language: 'en', id: 'Process_Order', name: 'Handle order',
  nodes: [
    { id: 'start', type: 'startEvent', name: 'Order received' },
    {
      id: 'pack', type: 'subProcess', name: 'Pack order', isExpanded: true, assignments: [{ type: 'D', actor: 'clerk' }],
      nodes: [
        { id: 'ps', type: 'startEvent', name: 'Packing started' },
        { id: 'book', type: 'serviceTask', name: 'Book stock' },
        { id: 'wrap', type: 'userTask', name: 'Wrap parcel', assignments: [{ type: 'D', actor: 'clerk' }] },
        { id: 'pe', type: 'endEvent', name: 'Packing done' },
      ],
      edges: [{ source: 'ps', target: 'book' }, { source: 'book', target: 'wrap' }, { source: 'wrap', target: 'pe' }],
    },
    { id: 'end', type: 'endEvent', name: 'Order handled' },
  ],
  edges: [{ source: 'start', target: 'pack' }, { source: 'pack', target: 'end' }],
};

const reduced = async (model, catalog, view) => runPipeline(copy(model), { catalog: copy(catalog), view: copy(view) });
const hiddenOf = (xml, processId) => {
  const process = xml.match(new RegExp(`<bpmn:process id="${processId}"[^>]*>([\\s\\S]*?)</bpmn:process>`))[1];
  const ext = process.match(/<bpmn:extensionElements>([\s\S]*?)<\/bpmn:extensionElements>/);
  return ext ? [...ext[1].matchAll(/<bg:hidden ref="([^"]*)" ?\/>/g)].map((m) => m[1]) : [];
};

/** Throws with xmllint's message when the XML does not validate against BPMN20.xsd. */
function assertXsd(xml) {
  const dir = mkdtempSync(join(tmpdir(), 'view-reduce-xml-'));
  try {
    const file = join(dir, 'out.bpmn');
    writeFileSync(file, xml);
    execFileSync('xmllint', ['--noout', '--schema', join(xsdDir(), 'BPMN20.xsd'), file], { encoding: 'utf8', stdio: 'pipe' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const overview = await reduced(AUTO, AUTO_CAT, UEBERBLICK);
const overviewXml = overview.bpmnXml;

describe('the overview of automatic-steps', () => {
  test('the definitions carry bg:reduced and the process lists the hidden steps in model order', () => {
    expect(overviewXml.match(/<bpmn:definitions[^>]*>/)[0]).toContain(' bg:reduced="true"');
    expect(overviewXml).toContain('<bpmn:process id="Process_Order"');
    expect(hiddenOf(overviewXml, 'Process_Order')).toEqual(['register', 'send']);
    expect(overviewXml.match(/<bg:hidden /g)).toHaveLength(2);
    expect(overviewXml).toContain('<bg:hidden ref="register" />\n');
    expect(overviewXml).not.toContain('_reduction');
  });

  (xsd.available ? test : test.skip)('the XML validates against BPMN20.xsd', () => {
    assertXsd(overviewXml);
  });

  test('readModelMarker adds reduced: true', async () => {
    // the fingerprint of the catalogue, as the unreduced run of the same model writes it
    const CATALOG_FINGERPRINT = readModelMarker((await reduced(AUTO, AUTO_CAT, loadNamedView('rollen'))).bpmnXml).catalog;
    expect(CATALOG_FINGERPRINT).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(readModelMarker(overviewXml)).toEqual({
      modelVersion: '2.0', view: 'ueberblick', catalog: CATALOG_FINGERPRINT, reduced: true,
    });
  });

  test('a view that hides nothing writes no marker and no reduced key', async () => {
    const r = await reduced(AUTO, AUTO_CAT, HIDDEN_NOTHING);
    expect(r.bpmnXml).not.toMatch(/bg:reduced|bg:hidden/);
    expect(Object.keys(readModelMarker(r.bpmnXml)).sort()).toEqual(['catalog', 'modelVersion', 'view']);
    expect(Object.keys(readModelMarker((await reduced(AUTO, AUTO_CAT, loadNamedView('rollen'))).bpmnXml)).sort()).toEqual(['catalog', 'modelVersion', 'view']);
  });

  test('both importers read it without error, as a 1.x model that passes the 1.x gate', async () => {
    for (const lc of [await bpmnToLogicCore(overviewXml), bpmnToLogicCoreLegacy(overviewXml)]) {
      expect(validateLogicCoreSchema(lc)).toEqual({ valid: true, errors: [] });
      expect(lc.$schemaVersion).toBeUndefined();
      const text = JSON.stringify(lc);
      expect(text).not.toMatch(/bg:|hidden|reduced/);
      expect(lc.nodes.map((n) => n.id)).not.toContain('register');
    }
    expect(await bpmnToLogicCore(overviewXml)).toEqual(bpmnToLogicCoreLegacy(overviewXml));
  });

  test('the same import without the markers gives the same result', async () => {
    const stripped = overviewXml.replace(/ bg:reduced="true"/, '').replace(/<bpmn:extensionElements>\s*<bg:hidden[\s\S]*?<\/bpmn:extensionElements>\s*/, '');
    expect(stripped).not.toMatch(/bg:hidden|bg:reduced/);
    expect(await bpmnToLogicCore(stripped)).toEqual(await bpmnToLogicCore(overviewXml));
  });
});

describe('where bg:hidden is written', () => {
  test('a step hidden inside an expanded subprocess is listed in the enclosing process', async () => {
    const r = await reduced(NESTED, AUTO_CAT, { ...UEBERBLICK, hide: { steps: ['book'] } });
    expect(r.bpmnXml).not.toContain('id="book"');
    expect(hiddenOf(r.bpmnXml, 'Process_Order')).toEqual(['book']);
    expect(r.bpmnXml.match(/<bg:hidden /g)).toHaveLength(1);
    if (xsd.available) assertXsd(r.bpmnXml);
  });

  test('in a collaboration the pool\'s process lists its hidden steps', async () => {
    const r = await reduced(fixture('message-hub'), fixture('message-hub-catalog'), { ...loadNamedView('rollen'), hide: { steps: ['b', 'c'] } });
    expect(r.bpmnXml).not.toMatch(/ id="(b|c)"/);
    expect(hiddenOf(r.bpmnXml, 'Pool_Desk')).toEqual(['b', 'c']);
    expect(r.bpmnXml).toContain('bg:reduced="true"');
    if (xsd.available) assertXsd(r.bpmnXml);
  });
});

describe('the import notice N02', () => {
  test('the registry and the text', async () => {
    expect(MODEL_V2_REDUCED_NOTICE_CODE).toBe('N02');
    expect(MODEL_V2_REDUCED_NOTICE).toBe('Diagram of a view that hides or merges steps. An import lacks the hidden steps and reads merged steps as a subprocess.');
    expect(importNotices(overviewXml)).toEqual([NOTICE_N01, NOTICE_N02]);
    expect(importNotices((await reduced(AUTO, AUTO_CAT, loadNamedView('rollen'))).bpmnXml)).toEqual([NOTICE_N01]);
    expect(importNotices('<definitions/>')).toEqual([]);
  });

  test('MCP import_bpmn: the second block holds N01 then N02', async () => {
    const result = await handleToolCall({ params: { name: 'import_bpmn', arguments: { bpmnXml: overviewXml } } });
    expect(result.content).toHaveLength(2);
    expect(result.content[1]).toEqual({ type: 'text', text: JSON.stringify({ notices: [NOTICE_N01, NOTICE_N02] }) });
  });

  test('CLI: stderr has [N01] then [N02], and the import succeeds', () => {
    const dir = mkdtempSync(join(tmpdir(), 'view-reduce-xml-cli-'));
    try {
      const file = join(dir, 'reduced.bpmn');
      writeFileSync(file, overviewXml);
      const { status, stderr } = spawnSync(process.execPath, [resolve(here, 'import.js'), file], { encoding: 'utf8' });
      expect(status).toBe(0);
      expect(stderr.match(/\[N0\d\]/g)).toEqual(['[N01]', '[N02]']);
      expect(stderr).toContain(`[N02] ${MODEL_V2_REDUCED_NOTICE}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('HTTP /api/v1/import', () => {
    let baseUrl;
    beforeAll(async () => {
      await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    });
    afterAll(() => new Promise((ok) => server.close(ok)));

    test('notices has both, and the response fits ImportResponse', async () => {
      _resetRateLimit();
      const res = await fetch(`${baseUrl}/api/v1/import`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ bpmnXml: overviewXml }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.notices).toEqual([NOTICE_N01, NOTICE_N02]);
      const Ajv2020 = require('ajv/dist/2020.js').default;
      const ajv = new Ajv2020({ allErrors: true, strict: false });
      require('ajv-formats').default(ajv);
      const api = JSON.parse(readFileSync(new URL('../../references/api-schema.json', import.meta.url), 'utf8'));
      ajv.addSchema(api, api.$id);
      const validate = ajv.getSchema(`${api.$id}#/$defs/ImportResponse`);
      expect(validate(data)).toBe(true);
    });
  });
});
