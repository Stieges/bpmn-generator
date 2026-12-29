/**
 * A boundary event on the bottom edge of its host must not cover the markers the host draws there
 * (the "+" of a collapsed subprocess or call activity, loop, multi-instance, compensation, ad hoc).
 * Events move off the markers only where they then stand side by side, hide no marker more than the
 * even spread does and hide less in all; the side of their targets is tried first, then the mirrored
 * one. Otherwise, and on hosts without a marker, they stay spread evenly.
 */
import { describe, test, expect } from '@jest/globals';
import { runPipeline } from './pipeline.js';
import { taskMarkerSpans, renderTaskMarkers } from './icons.js';
import { slotsClearOfMarkers } from './coordinates.js';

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

/** The x-coordinates a path draws over (not those it only moves to): `m`, `l`, `c`, `z`, curves sampled. */
function pathXs(d) {
  const xs = [];
  const tokens = d.match(/[a-z]|-?(?:\d*\.)?\d+(?:e-?\d+)?/gi);
  let x = 0, y = 0, start = null, command = '', i = 0;
  const next = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/[a-z]/i.test(tokens[i])) command = tokens[i++];
    if (command === 'z') { [x, y] = start; continue; }
    if (command === 'm' || command === 'M' || command === 'l') {
      const dx = next(), dy = next();
      if (command === 'M') { x = dx; y = dy; } else { x += dx; y += dy; }
      if (command !== 'l') { start = [x, y]; command = 'l'; } else xs.push(x - dx, x);
    } else if (command === 'c') {
      const [x1, , x2, , x3, y3] = [next(), next(), next(), next(), next(), next()];
      for (let k = 0; k <= 200; k++) {
        const t = k / 200;
        xs.push(x + 3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t ** 2 * x2 + t ** 3 * x3);
      }
      x += x3; y += y3;
    } else throw new Error(`path command ${command}`);
  }
  return xs;
}

/** Each drawn marker's x-extent from the middle of a 100 px activity, from its paths and rect. */
function drawnExtents(svg) {
  return [...svg.matchAll(/<g data-marker="([^"]+)">(.*?)<\/g>/gs)].map(([, name, body]) => {
    const xs = [...body.matchAll(/ d="([^"]+)"/g)].flatMap(([, d]) => pathXs(d));
    for (const [, x, w] of body.matchAll(/<rect x="([^"]+)"[^>]*? width="([^"]+)"/g)) xs.push(Number(x), Number(x) + Number(w));
    return { name, x0: Math.min(...xs) - 50, x1: Math.max(...xs) - 50 };
  });
}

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
      .toEqual([['sub-process', -7.5, 6.5], ['compensation', -43, -29], ['adhoc', 10.8, 25.8], ['loop', -24.4, -11.6]]);
    // A task: compensation makes room for the ad-hoc tilde and again for a loop.
    expect(spans({ type: 'task', isCompensation: true, isAdHoc: true })).toEqual([['compensation', -25, -11], ['adhoc', -7.2, 7.8]]);
    expect(spans({ type: 'task', isCompensation: true, isAdHoc: true, multiInstance: 'parallel' }))
      .toEqual([['compensation', -43, -29], ['adhoc', -7.2, 7.8], ['parallel', -21, -15]]);
    // The same list draws them: the [+] and the sequential bars start where their spans do.
    const svg = renderTaskMarkers({ multiInstance: 'sequential' }, 100, 80, { collapsed: true });
    expect(svg).toContain('<rect x="42.5"');
    expect(svg).toMatch(/data-marker="sequential"><path d="m29,/);
  });

  test.each([false, true])('the spans are the x-extents of what is drawn (collapsed: %s)', (collapsed) => {
    const host = collapsed ? { type: 'subProcess' } : { type: 'task' };
    const seen = new Set();
    for (const isCompensation of [false, true]) for (const isAdHoc of [false, true])
      for (const loop of [{}, { loopType: 'standard' }, { multiInstance: 'parallel' }, { multiInstance: 'sequential' }]) {
        const node = { ...host, isCompensation, isAdHoc, ...loop };
        const drawn = drawnExtents(renderTaskMarkers(node, 100, 80, { collapsed }));
        const listed = taskMarkerSpans(node);
        expect(listed.map(m => m.name)).toEqual(drawn.map(m => m.name));
        listed.forEach((m, i) => {
          seen.add(m.name);
          expect(Math.abs(m.x0 - drawn[i].x0)).toBeLessThanOrEqual(0.1);
          expect(Math.abs(m.x1 - drawn[i].x1)).toBeLessThanOrEqual(0.1);
        });
      }
    expect(seen.size).toBe(collapsed ? 6 : 5);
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
    ['collapsed subprocess with loop', { type: 'subProcess', loopType: 'standard' }],
    ['task with compensation and loop', { isCompensation: true, loopType: 'standard' }],
  ])('%s: the event sits right of the middle, towards its target', async (_, host) => {
    expect(await offsets(host)).toEqual([25]);
  });

  test('target to the left: the event sits left of the middle', async () => {
    expect(await offsets({ type: 'callActivity' }, 1, { back: true })).toEqual([-25]);
  });

  test.each([
    ['collapsed ad-hoc subprocess, target right: the tilde is on the right', { type: 'subProcess', isAdHoc: true }, false, -25],
    ['call activity with compensation, target left', { type: 'callActivity', isCompensation: true }, true, 25],
    ['subprocess with loop, target left', { type: 'subProcess', loopType: 'standard' }, true, 25],
    ['task with compensation and loop, target left', { isCompensation: true, loopType: 'standard' }, true, 25],
  ])('%s: the event takes the free side', async (_, host, back, expected) => {
    expect(await offsets(host, 1, { back })).toEqual([expected]);
  });

  test('a place on either side would hide some marker more: the middle, as before', async () => {
    // Compensation is clear of the middle and under the left place, the tilde mostly under the right one.
    const host = { type: 'subProcess', isCompensation: true, isAdHoc: true, loopType: 'standard' };
    expect(await offsets(host, 1, { back: true })).toEqual([0]);
    expect(await offsets(host)).toEqual([0]);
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

describe('slotsClearOfMarkers: which places are taken', () => {
  const marker = (x0, x1) => ({ x0, x1 });
  // One event of 36 px on a 100 px activity: the middle hides -18..18, the places hide 7..43 and -43..-7.
  const pick = (markers) => slotsClearOfMarkers(markers, [0.5], [0.75], 100, 36);

  test('the target side first, the mirrored one where only that is free', () => {
    expect(pick([marker(-3, 3)])).toEqual([0.75]);
    expect(pick([marker(10, 14)])).toEqual([0.25]);
  });

  test('nothing to gain, and no marker: the even spread', () => {
    expect(pick([])).toEqual([0.5]);
    expect(pick([marker(-45, -35)])).toEqual([0.5]);
  });

  test('a marker the middle hides in part must not get hidden more', () => {
    // Right hides 16..30 whole, left the other marker: 12 of 12 px where the middle hid 2.
    expect(pick([marker(16, 30), marker(-28, -16)])).toEqual([0.5]);
  });

  test('neither side is clear: the one that hides least, the target side on a tie', () => {
    expect(pick([marker(-15, 15), marker(8, 12), marker(-10, -8)])).toEqual([0.25]);
    expect(pick([marker(-15, 15)])).toEqual([0.75]);
  });

  test('a side that is clear wins over the target side that hides a little', () => {
    expect(pick([marker(-5, 9)])).toEqual([0.25]);
  });

  test('places on which the events would touch are not taken', () => {
    expect(slotsClearOfMarkers([marker(-3, 3)], [0.25, 0.5, 0.75], [0.6, 0.8, 0.9], 100, 36)).toEqual([0.25, 0.5, 0.75]);
  });

  test('the mirrored places keep the order along the edge', () => {
    expect(slotsClearOfMarkers([marker(30, 60)], [0.4, 0.6], [0.6, 0.85], 200, 36)).toEqual([0.15, 0.4].map(x => expect.closeTo(x)));
  });

  test('two events hide a marker together, each part counted once', () => {
    // Evenly, both events overlap the marker: it has 8 px hidden, not 16, so places that hide 8 gain nothing.
    expect(slotsClearOfMarkers([marker(-4, 4)], [0.45, 0.55], [0.1, 0.5], 100, 36)).toEqual([0.45, 0.55]);
  });
});
