/**
 * A boundary event on the bottom edge of its host must not cover the marker the host draws at the
 * middle of that edge (the "+" of a collapsed subprocess or call activity, loop, multi-instance,
 * compensation). Hosts without a marker keep their events where they were: spread evenly.
 */
import { describe, test, expect } from '@jest/globals';
import { runPipeline } from './pipeline.js';

const EVENTS = ['Book missing', 'Card expired', 'Reader absent'];

/** Library loan with `count` error events on the step "Fetch book", which gets the fields of `host`. */
function model(host, count = 1) {
  const names = EVENTS.slice(0, count);
  return {
    id: 'Process_Library', name: 'Library loan', language: 'en',
    nodes: [
      { id: 'start', type: 'startEvent', name: 'Loan requested' },
      { id: 'fetch', type: 'task', name: 'Fetch book', ...host },
      { id: 'end', type: 'endEvent', name: 'Loan handled' },
      ...names.flatMap((name, i) => [
        { id: `ev${i}`, type: 'boundaryEvent', name, marker: 'error', attachedTo: 'fetch' },
        { id: `stop${i}`, type: 'endEvent', name: `Loan stopped ${i + 1}` },
      ]),
    ],
    edges: [
      { id: 'f1', source: 'start', target: 'fetch' },
      { id: 'f2', source: 'fetch', target: 'end' },
      ...names.map((_, i) => ({ id: `x${i}`, source: `ev${i}`, target: `stop${i}` })),
    ],
  };
}

/** Distance in px of each bottom event's centre from the middle of its host. */
async function offsets(host, count) {
  const { coordMap: { coords } } = await runPipeline(model(host, count));
  const h = coords.fetch;
  return EVENTS.slice(0, count).map((_, i) => coords[`ev${i}`])
    .filter(e => e.y > h.y)
    .map(e => e.x + e.w / 2 - (h.x + h.w / 2));
}

describe('a boundary event keeps clear of its host\'s bottom marker', () => {
  test.each([
    ['collapsed subprocess', { type: 'subProcess' }],
    ['call activity', { type: 'callActivity' }],
    ['loop', { loopType: 'standard' }],
    ['multi-instance', { multiInstance: 'parallel' }],
    ['compensation', { isCompensation: true }],
  ])('%s: the event sits beside the marker, still on the host', async (_, host) => {
    const [d] = await offsets(host, 1);
    expect(Math.abs(d)).toBeGreaterThanOrEqual(25);
    expect(Math.abs(d)).toBeLessThan(50);
  });

  test('two events: none on the marker, none on the other', async () => {
    const ds = await offsets({ type: 'subProcess' }, 2);
    for (const d of ds) expect(Math.abs(d)).toBeGreaterThanOrEqual(25);
    if (ds.length === 2) expect(Math.abs(ds[0] - ds[1])).toBeGreaterThanOrEqual(36);
  });

  test('a host without a marker, and an expanded subprocess: the middle, as before', async () => {
    expect(await offsets({}, 1)).toEqual([0]);
    const inside = {
      nodes: [{ id: 'i0', type: 'startEvent', name: 'Fetching started' }, { id: 'i1', type: 'task', name: 'Open shelf' }, { id: 'i2', type: 'endEvent', name: 'Book fetched' }],
      edges: [{ id: 'g1', source: 'i0', target: 'i1' }, { id: 'g2', source: 'i1', target: 'i2' }],
    };
    expect(await offsets({ type: 'subProcess', isExpanded: true, ...inside }, 1)).toEqual([0]);
  });
});
