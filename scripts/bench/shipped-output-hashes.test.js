/**
 * The fence behind "the default output, with the layout switches as they ship, does not change
 * unnoticed": the BPMN XML and SVG hashes of every top-level fixture × four modes against a snapshot
 * taken on v4.0.0 (see shipped-output-hashes.mjs). output-hashes.test.js is the same fence with every
 * opt-in layout switch off; together they pin both sides of each switch.
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { computeShippedHashes, SHIPPED_SNAPSHOT_PATH } from './shipped-output-hashes.mjs';
import { FIXTURES } from './output-hashes.mjs';

describe('default output, layout switches as shipped', () => {
  test('every fixture × mode hashes to the committed snapshot', async () => {
    const expected = JSON.parse(readFileSync(SHIPPED_SNAPSHOT_PATH, 'utf8'));
    const actual = await computeShippedHashes();
    const diffs = [];
    for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
      for (const k of ['xml', 'svg']) {
        if (expected[key]?.[k] !== actual[key]?.[k]) diffs.push(`${key} (${k})`);
      }
    }
    // The message names fixture × mode; the remedy is in the test's own words.
    expect(diffs.length ? `default output (shipped switches) changed for: ${diffs.join('; ')}. Inspect the diff like a golden ` +
      '(CLAUDE.md, "React to a golden-file failure"); regenerate with `node bench/shipped-output-hashes.mjs` only when the change is intended.' : '')
      .toBe('');
  }, 120000);

  test('the snapshot covers every top-level fixture the switches-off fence covers', () => {
    const shipped = Object.keys(JSON.parse(readFileSync(SHIPPED_SNAPSHOT_PATH, 'utf8'))).map((k) => k.split(' × ')[0]);
    const off = Object.keys(JSON.parse(readFileSync(SHIPPED_SNAPSHOT_PATH.replace('shipped-output-hashes', 'default-output-hashes'), 'utf8'))).map((k) => k.split(' × ')[0]);
    expect([...new Set(shipped)].sort()).toEqual([...new Set(off)].sort());
    expect(new Set(shipped).size).toBeLessThanOrEqual(FIXTURES.length);
  });
});
