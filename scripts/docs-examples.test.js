/**
 * Fence: the models the documentation shows or hands out for copying pass the generator's own
 * `--strict`. A reader copies an example as it stands, and the README gallery is the first output
 * anyone sees — an example that fails the check the same docs call the delivery gate teaches the
 * wrong model. It did: the lanes example in logic-core-schema.md had a task without an outgoing
 * flow, the collaboration shape in the extraction prompt failed on a task name and on a message
 * flow across a third pool, and three of the four gallery inputs failed on task names.
 *
 * Covered: every gallery input `docs/screenshots/*.json`, every complete Logic-Core example in
 * references/logic-core-schema.md, and the examples inside the Master Extraction Prompt. The
 * few-shot fragments further down prompt-template.md show one pattern each, without start or end,
 * and are not models of their own. The input of the pipeline's own diagram
 * (docs/bpmn-generator-pipeline.json) has one unavoidable DI05 exception, fenced below.
 *
 * Runs the CLI, because `--strict` is decided there (warnings, DI, net and serialisation findings).
 */
import { describe, test, expect, afterAll } from '@jest/globals';
import { readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { extractPromptSection } from './agents/prompt-sections.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const PIPELINE = join(REPO, 'scripts', 'bpmn', 'pipeline.js');
const GALLERY = join(REPO, 'docs', 'screenshots');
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

describe('README gallery inputs pass --strict', () => {
  const inputs = readdirSync(GALLERY).filter((f) => f.endsWith('.json')).sort();

  test('there are four, one per gallery image (premise)', () => {
    expect(inputs).toEqual(['01-simple-approval.json', '02-multi-pool-collaboration.json',
      '03-multi-lane-pool.json', '04-expanded-subprocess.json']);
  });

  test.each(inputs)('%s', (file) => {
    const lc = JSON.parse(readFileSync(join(GALLERY, file), 'utf8'));
    // A declared language selects the naming checks the reader's model gets; without one the task
    // name check falls back to a heuristic (a short list of English verbs, or a German infinitive
    // at the end) that rejected "Revise document" and "Render Form".
    expect(typeof lc.language).toBe('string');
    const res = strict(join(GALLERY, file));
    expect(res.output).not.toMatch(/--strict/);
    expect(res.status).toBe(0);
  });
});

// The pipeline's own diagram cannot pass --strict: the generator pool exchanges messages with four
// participants, and stacked in one column a participant has at most two neighbours, so DI05 is
// unavoidable (a 2.x model would get hint H15 for it and pass). Everything else must be clean.
describe('docs/bpmn-generator-pipeline.json fails --strict on DI05 only', () => {
  test('every finding that blocks --strict is DI05', () => {
    const res = strict(join(REPO, 'docs', 'bpmn-generator-pipeline.json'));
    expect(res.status).toBe(1);
    expect(res.output).toMatch(/--strict: \d+ diagram diagnostic\(s\)/);
    expect(res.output).not.toMatch(/--strict: \d+ (warning|Petri-net|serialisation)/);
    const blocking = res.output.split('\n').filter((l) => /^\s+· /.test(l));
    expect(blocking.length).toBeGreaterThan(0);
    expect(blocking.filter((l) => !/· DI05 /.test(l))).toEqual([]);
  });
});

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
