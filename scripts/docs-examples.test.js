/**
 * Fence: the models the documentation hands out for copying pass the generator's own `--strict`.
 * A reader copies an example as it stands — an example that fails the check the same docs call the
 * delivery gate teaches the wrong model. It did: the lanes example in logic-core-schema.md had a
 * task without an outgoing flow, and the collaboration shape in the extraction prompt failed on a
 * task name and on a message flow across a third pool.
 *
 * Covered: every complete Logic-Core example in references/logic-core-schema.md and the examples
 * inside the Master Extraction Prompt. The few-shot fragments further down prompt-template.md show
 * one pattern each, without start or end, and are not models of their own.
 *
 * Runs the CLI, because `--strict` is decided there (warnings, DI, net and serialisation findings).
 */
import { describe, test, expect, afterAll } from '@jest/globals';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { extractPromptSection } from './agents/prompt-sections.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const PIPELINE = join(REPO, 'scripts', 'bpmn', 'pipeline.js');
const work = mkdtempSync(join(tmpdir(), 'docs-examples-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const jsonBlocks = (text) => [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => m[1]);
const isLogicCoreRoot = (o) => !!o && typeof o === 'object' && !Array.isArray(o)
  && (Array.isArray(o.pools) || (Array.isArray(o.nodes) && Array.isArray(o.edges)));
const models = (label, text) => jsonBlocks(text)
  .map((b, i) => { try { return [`${label} #${i}`, JSON.parse(b)]; } catch { return null; } })
  .filter((x) => x && isLogicCoreRoot(x[1]));

let runs = 0;
function strict(inputPath) {
  const out = join(work, `run-${runs++}`);
  const res = spawnSync(process.execPath, [PIPELINE, inputPath, out, '--strict'], { encoding: 'utf8' });
  return { status: res.status, output: `${res.stdout}\n${res.stderr}` };
}
function strictModel(lc) {
  const input = join(work, `model-${runs}.json`);
  writeFileSync(input, JSON.stringify(lc));
  return strict(input);
}

describe('Logic-Core examples in the docs pass --strict', () => {
  const schemaDoc = readFileSync(join(REPO, 'references', 'logic-core-schema.md'), 'utf8');
  const schemaExamples = models('logic-core-schema.md', schemaDoc);
  const promptExamples = models('Master Extraction Prompt', extractPromptSection('Master Extraction Prompt'));

  test('there are some in each file (premise)', () => {
    expect(schemaExamples.length).toBeGreaterThanOrEqual(5);
    expect(promptExamples.length).toBeGreaterThanOrEqual(2);
  });

  test.each([...schemaExamples, ...promptExamples])('%s', (_, lc) => {
    const res = strictModel(lc);
    expect(res.output).not.toMatch(/--strict/);
    expect(res.status).toBe(0);
  });
});
