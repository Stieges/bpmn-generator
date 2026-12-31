import { test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { viewHashes, SNAPSHOT_PATH } from './view-output-hashes.mjs';
import { runPipeline } from '../bpmn/pipeline.js';

test('every view in VIEW_NAMES gives the committed output on every top-level fixture (shipped switches)', async () => {
  expect(await viewHashes()).toEqual(JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8')).views);
}, 300000);

test('the default view is the output without a view', async () => {
  const lc = JSON.parse(readFileSync(new URL('../../tests/fixtures/example-urlaubsantrag.json', import.meta.url), 'utf8'));
  const sha = (x) => createHash('sha256').update(x).digest('hex');
  const r = await runPipeline(lc);
  expect(JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8')).views.default['example-urlaubsantrag.json']).toEqual({ xml: sha(r.bpmnXml), svg: sha(r.svg) });
}, 60000);
