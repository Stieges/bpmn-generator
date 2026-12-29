/**
 * A boundary event on the bottom edge of its host must not cover the markers the host draws there
 * (the "+" of a collapsed subprocess or call activity, loop, multi-instance, compensation, ad hoc).
 * Events move off the markers only where they then stand side by side and cover fewer of them,
 * none of them newly; otherwise, and on hosts without a marker, they stay spread evenly.
 */
import { describe, test, expect } from '@jest/globals';
import { runPipeline } from './pipeline.js';
import { taskMarkerSpans, renderTaskMarkers } from './icons.js';

const EVENTS = ['Book missing', 'Card expired', 'Reader absent', 'Shelf locked', 'Copy damaged'];

/**
 * Library loan with `count` error events on the step "Fetch book", which gets the fields of `host`.
 * With `back` the events lead to the step before it, i.e. to the left.
 */
function model(host, count = 1, { back = false } = {}) {
  const names = EVENTS.slice(0, count);
  return {
    id: 'Process_Library', name: 'Library loan', language: 'en',
    nodes: [
      { id: 'start', type: 'startEvent', name: 'Loan requested' },
      { id: 'pre', type: 'task', name: 'Check card' },
      { id: 'fetch', type: 'task', name: 'Fetch book', ...host },
      { id: 'end', type: 'endEvent', name: 'Loan handled' },
      ...names.flatMap((name, i) => [
        { id: `ev${i}`, type: 'boundaryEvent', name, marker: 'error', attachedTo: 'fetch' },
        ...(back ? [] : [{ id: `stop${i}`, type: 'endEvent', name: `Loan stopped ${i + 1}` }]),
      ]),
    ],
    edges: [
      { id: 'f1', source: 'start', target: 'pre' },
      { id: 'f2', source: 'pre', target: 'fetch' },
      { id: 'f3', source: 'fetch', target: 'end' },
      ...names.map((_, i) => ({ id: `x${i}`, source: `ev${i}`, target: back ? 'pre' : `stop${i}` })),
    ],
  };
}

/**
 * Distance in px of each bottom event's centre from the middle of its host, in model order. `bottom`
 * is how many of the events are expected there; the others lead up to their target from the top.
 */
async function offsets(host, count = 1, { bottom = count, ...options } = {}) {
  const { coordMap: { coords } } = await runPipeline(model(host, count, options));
  const h = coords.fetch;
  const events = EVENTS.slice(0, count).map((_, i) => coords[`ev${i}`]).filter(e => e.y + e.h > h.y + h.h);
  expect(events).toHaveLength(bottom);
  return events.map(e => Math.round((e.x + e.w / 2 - (h.x + h.w / 2)) * 10) / 10);
}

/** The offsets of the even spread over a host of width `w`. */
const evenly = (count, w = 100) =>
  Array.from({ length: count }, (_, i) => Math.round(((i + 1) / (count + 1) - 0.5) * w * 10) / 10);

const inside = {
  nodes: [{ id: 'i0', type: 'startEvent', name: 'Fetching started' }, { id: 'i1', type: 'task', name: 'Open shelf' }, { id: 'i2', type: 'endEvent', name: 'Book fetched' }],
  edges: [{ id: 'g1', source: 'i0', target: 'i1' }, { id: 'g2', source: 'i1', target: 'i2' }],
};

describe('taskMarkerSpans: where an activity draws its bottom markers', () => {
  const spans = (node) => taskMarkerSpans(node).map(m => [m.name, Math.round(m.x0 * 10) / 10, Math.round(m.x1 * 10) / 10]);

  test('one marker, or none', () => {
    expect(spans({ type: 'task' })).toEqual([]);
    expect(spans({ type: 'subProcess' })).toEqual([['sub-process', -7.5, 6.5]]);
    expect(spans({ type: 'callActivity' })).toEqual([['sub-process', -7.5, 6.5]]);
    expect(spans({ type: 'transaction' })).toEqual([['sub-process', -7.5, 6.5]]);
    expect(spans({ type: 'subProcess', isExpanded: true })).toEqual([['sub-process', -7.5, 6.5]]);
    expect(spans({ type: 'subProcess', isExpanded: true, ...inside })).toEqual([]);
    expect(spans({ type: 'task', loopType: 'standard' })).toEqual([['loop', -6.4, 6.4]]);
    expect(spans({ type: 'task', multiInstance: 'parallel' })).toEqual([['parallel', -3, 3]]);
    expect(spans({ type: 'task', multiInstance: { type: 'sequential' } })).toEqual([['sequential', -5, 5]]);
    expect(spans({ type: 'task', isCompensation: true })).toEqual([['compensation', -8, 6]]);
  });

  test('several markers stand side by side, as drawn', () => {
    expect(spans({ type: 'subProcess', isCompensation: true, isAdHoc: true, loopType: 'standard' }))
      .toEqual([['sub-process', -7.5, 6.5], ['compensation', -43, -29], ['adhoc', 10.8, 25.1], ['loop', -24.4, -11.6]]);
    // A task: compensation makes room for the ad-hoc tilde and again for a loop.
    expect(spans({ type: 'task', isCompensation: true, isAdHoc: true })).toEqual([['compensation', -25, -11], ['adhoc', -7.2, 7.1]]);
    expect(spans({ type: 'task', isCompensation: true, isAdHoc: true, multiInstance: 'parallel' }))
      .toEqual([['compensation', -43, -29], ['adhoc', -7.2, 7.1], ['parallel', -21, -15]]);
    // The same list draws them: the [+] and the sequential bars start where their spans do.
    const svg = renderTaskMarkers({ multiInstance: 'sequential' }, 100, 80, { collapsed: true });
    expect(svg).toContain('<rect x="42.5"');
    expect(svg).toMatch(/data-marker="sequential"><path d="m29,/);
  });
});

describe('a boundary event keeps clear of its host\'s bottom markers', () => {
  test.each([
    ['collapsed subprocess', { type: 'subProcess' }],
    ['call activity', { type: 'callActivity' }],
    ['transaction', { type: 'transaction' }],
    ['expanded subprocess without content', { type: 'subProcess', isExpanded: true }],
    ['loop', { loopType: 'standard' }],
    ['loop, object form', { loopType: { loopMaximum: 3 } }],
    ['multi-instance', { multiInstance: 'parallel' }],
    ['sequential multi-instance', { multiInstance: 'sequential' }],
    ['multi-instance, object form', { multiInstance: { type: 'sequential' } }],
    ['compensation', { isCompensation: true }],
    ['ad hoc', { type: 'subProcess', isAdHoc: true }],
    ['collapsed subprocess with loop', { type: 'subProcess', loopType: 'standard' }],
    ['task with compensation and loop', { isCompensation: true, loopType: 'standard' }],
  ])('%s: the event sits right of the middle, towards its target', async (_, host) => {
    expect(await offsets(host)).toEqual([25]);
  });

  test('target to the left: the event sits left of the middle', async () => {
    expect(await offsets({ type: 'callActivity' }, 1, { back: true })).toEqual([-25]);
  });

  test('a place that would cover a marker the middle leaves free is not taken', async () => {
    // Compensation stands at -43..-29, clear of the middle and under the left place.
    const host = { type: 'subProcess', isCompensation: true, isAdHoc: true, loopType: 'standard' };
    expect(await offsets(host, 1, { back: true })).toEqual([0]);
    expect(await offsets(host)).toEqual([25]);
  });

  test('two events: none on the marker, none on the other', async () => {
    // The order along the edge follows the targets, so their flows do not cross.
    expect((await offsets({ type: 'subProcess' }, 2)).sort((a, b) => a - b)).toEqual([-25, 25]);
  });

  test.each([3, 4, 5])('%i events do not fit beside the marker: spread evenly, in model order', async (n) => {
    // To the right, from four events on one of them leaves from the top edge.
    const bottom = n === 3 ? 3 : n - 1;
    expect(await offsets({ type: 'callActivity' }, n, { bottom })).toEqual(evenly(bottom));
    expect(await offsets({ type: 'callActivity' }, n, { back: true })).toEqual(evenly(n));
  });

  test('a host without a marker, and an expanded subprocess: spread evenly, as before', async () => {
    expect(await offsets({})).toEqual([0]);
    expect(await offsets({}, 2)).toEqual(evenly(2));
    expect(await offsets({ type: 'subProcess', isExpanded: true, ...inside })).toEqual([0]);
  });

  test('an expanded subprocess with a loop: the event leaves the marker in its middle', async () => {
    const host = { type: 'subProcess', isExpanded: true, loopType: 'standard', ...inside };
    const { coordMap: { coords } } = await runPipeline(model(host));
    expect(await offsets(host)).toEqual([coords.fetch.w / 4]);
  });

  test('places off the marker that would put events on one another are not taken', async () => {
    const host = { type: 'subProcess', isExpanded: true, loopType: 'standard', ...inside };
    const narrow = { ...host, nodes: [inside.nodes[0], inside.nodes[2]], edges: [{ id: 'g1', source: 'i0', target: 'i2' }] };
    const { coordMap: { coords } } = await runPipeline(model(narrow, 4, { back: true }));
    const w = coords.fetch.w;
    // Without the middle of six places, the nearest is clear of the marker but closer than an event is wide.
    expect(w / 6).toBeGreaterThan(24);
    expect(w / 6).toBeLessThan(40);
    expect(await offsets(narrow, 4, { back: true })).toEqual(evenly(4, w));
  });
});
