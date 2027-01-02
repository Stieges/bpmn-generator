/** A defect inside a subprocess, through the MCP tools and the HTTP API: the same findings as in the library. */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPipeline } from './bpmn/pipeline.js';
import { strictFindings } from './bpmn/strict-verdict.js';
import { handleToolCall } from './mcp-bpmn-server.js';
import { server, _resetRateLimit } from './http-server.js';
import { cleanLevel, DEFECTS, flows, lending, node, sub } from '../tests/support/subprocess-levels.mjs';

const model = (what) => {
  const level = cleanLevel();
  DEFECTS.find(([, name]) => name === what)[2](level);
  return lending(sub(level, { isExpanded: true }));
};
const deadEnd = model('a path that breaks off'), deadlock = model('a deadlock after an exclusive split');
const adHoc = lending(sub({ nodes: [{ id: 't1', type: 'userTask', name: 'Label book' }, { id: 't2', type: 'userTask', name: 'Repair cover' }], edges: [] }, { isExpanded: true, isAdHoc: true }));
/** The same file as another tool may have saved it, with an ordering. */
const sequential = async () => (await runPipeline(adHoc)).bpmnXml.replace('<bpmn:adHocSubProcess id="prepare"', '$& ordering="Sequential"');
const DEAD_END = '[SubProcess "Book preparation"] Node "repair" has no outgoing flow — path may not terminate.';
const DEADLOCK = '[SubProcess "Book preparation"] Deadlock: XOR-split "g"';

const call = async (name, args) => JSON.parse((await handleToolCall({ params: { name, arguments: args } })).content[0].text);

// The way around the house rule that the changelog names, for a step beside the start event (S04).
describe('switching S04 off', () => {
  const level = cleanLevel();
  level.nodes.push(node('x', 'userTask', 'Check shelf'));
  level.edges.push(...flows('x', 'stop'));
  const beside = lending(sub(level, { isExpanded: true }));
  const profile = { overrides: { S04: { severity: 'OFF' } } };

  test('library: a profile does it, a rule set is refused', async () => {
    const found = async (options) => strictFindings(await runPipeline(structuredClone(beside), options)).map((f) => f.message);
    expect(await found({})).toEqual([expect.stringContaining('Node "x" (Check shelf) has no incoming flow')]);
    expect(await found({ ruleProfile: profile })).toEqual([]);
    for (const over of [{ off: ['S04'] }, { severity: { S04: 'INFO' } }]) {
      const rules = { set: 'library', title: { en: 'Library' }, version: '1.0', languages: ['en'], ...over };
      await expect(runPipeline(structuredClone(beside), { rules })).rejects.toThrow('the soundness layer cannot be weakened');
    }
  });
  test('CLI with --strict: a view that names custom/<name>; MCP: that name', async () => {
    const name = `subprocess-rules-${process.pid}`;
    const file = new URL(`../rules/custom/${name}.json`, import.meta.url).pathname;
    const dir = mkdtempSync(join(tmpdir(), 'subprocess-rules-'));
    const cli = (...flags) => spawnSync(process.execPath, [new URL('./bpmn/pipeline.js', import.meta.url).pathname, 'model.json', 'out', '--strict', ...flags], { cwd: dir, encoding: 'utf8' }).status;
    try {
      writeFileSync(file, JSON.stringify(profile));
      writeFileSync(join(dir, 'model.json'), JSON.stringify(beside));
      writeFileSync(join(dir, 'view.json'), JSON.stringify({ view: 'library', version: '1.0', ruleProfile: `custom/${name}` }));
      expect([cli(), existsSync(join(dir, 'out.bpmn'))]).toEqual([1, false]);
      expect([cli('--view=view.json'), existsSync(join(dir, 'out.bpmn'))]).toEqual([0, true]);
      expect((await call('validate_bpmn', { logicCore: beside })).warnings).toHaveLength(1);
      expect((await call('validate_bpmn', { logicCore: beside, ruleProfile: `custom/${name}` })).warnings).toEqual([]);
    } finally {
      rmSync(file, { force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});

describe('MCP', () => {
  test('validate_bpmn reports it as a warning', async () => {
    expect(await call('validate_bpmn', { logicCore: deadEnd })).toMatchObject({ errors: [], warnings: [DEAD_END] });
    const locked = await call('validate_bpmn', { logicCore: deadlock });
    expect([locked.errors.length, locked.warnings.length, locked.warnings[0].startsWith(DEADLOCK)]).toEqual([0, 1, true]);
  });
  test('generate_bpmn reports it and still gives the diagram; under the strict profile M04 stops it', async () => {
    const result = await call('generate_bpmn', { logicCore: deadlock });
    expect(result.bpmnXml).toContain('<bpmn:subProcess id="prepare"');
    expect(result.validation.warnings[0].startsWith(DEADLOCK)).toBe(true);
    const strict = await call('validate_bpmn', { logicCore: model('an exit without a label'), ruleProfile: 'strict' });
    expect(strict.errors).toContain('[SubProcess "Book preparation"] Edge "f_g_repair" from XOR gateway "g" missing label.');
  });
  test('an expanded ad hoc subprocess without start and end is generated', async () => {
    const result = await call('generate_bpmn', { logicCore: adHoc });
    expect([result.validation.errors, result.validation.warnings]).toEqual([[], []]);
    expect(result.bpmnXml).toContain('<bpmn:adHocSubProcess id="prepare"');
    const back = await call('import_bpmn', { bpmnXml: result.bpmnXml });
    expect(back.nodes.find((n) => n.id === 'prepare')).toMatchObject({ type: 'subProcess', isAdHoc: true, isExpanded: true });
    const again = await call('generate_bpmn', { logicCore: back });
    expect([again.validation.errors, again.validation.warnings, again.bpmnXml]).toEqual([[], [], result.bpmnXml]);
  });
  test('import_bpmn names what the model cannot hold in a second block', async () => {
    const { content } = await handleToolCall({ params: { name: 'import_bpmn', arguments: { bpmnXml: await sequential() } } });
    expect(JSON.parse(content[1].text).notices.map((n) => n.code)).toEqual(['N03']);
  });
});

describe('HTTP', () => {
  const ENV = ['BPMN_API_KEY', 'OPENAI_API_KEY'];
  const saved = {};
  let baseUrl;
  beforeAll(async () => {
    for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k]; }
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => {
    for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  beforeEach(() => _resetRateLimit());
  const post = async (path, body) => {
    const res = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  test.each(['/api/v1/validate', '/api/v1/generate'])('POST %s reports it as a warning; a stated severity makes it an error', async (path) => {
    const { status, data } = await post(path, { logicCore: deadEnd });
    expect([status, data.validation.errors, data.validation.warnings]).toEqual([200, [], [DEAD_END]]);
    const raised = await post(path, { logicCore: deadEnd, ruleProfile: { overrides: { S07: { severity: 'ERROR' } } } });
    expect(raised.data.validation.errors).toEqual([DEAD_END]);
  });
  test('a profile that switches S04 off is refused', async () => {
    const { status, data } = await post('/api/v1/validate', { logicCore: deadEnd, ruleProfile: { overrides: { S04: { severity: 'OFF' } } } });
    expect([status, data.status]).toEqual([400, 'profile_error']);
  });
  test('POST /api/v1/generate writes an expanded ad hoc subprocess without start and end', async () => {
    const { status, data } = await post('/api/v1/generate', { logicCore: adHoc });
    expect([status, data.validation.errors, data.validation.warnings]).toEqual([200, [], []]);
    expect(data.bpmnXml).toContain('<bpmn:adHocSubProcess id="prepare"');
  });
  test('POST /api/v1/import reads it back; `notices` only when a setting is lost', async () => {
    const plain = await post('/api/v1/import', { bpmnXml: (await runPipeline(adHoc)).bpmnXml });
    expect(plain.data.logicCore.nodes.find((n) => n.id === 'prepare').isAdHoc).toBe(true);
    expect(plain.data).not.toHaveProperty('notices');
    const lossy = await post('/api/v1/import', { bpmnXml: await sequential() });
    expect([lossy.status, lossy.data.notices.map((n) => n.code)]).toEqual([200, ['N03']]);
  });
});
