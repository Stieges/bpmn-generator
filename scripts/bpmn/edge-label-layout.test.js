import { describe, test, expect } from '@jest/globals';
import { edgeLabelLayout, edgeLabelTextStyle, labelBounds } from './coordinates.js';
import { layoutText } from '../shared/text-layout.js';

describe('edgeLabelLayout', () => {
  test('lays BPMN text out with wordBreaks: a word that fits its line is not cut', () => {
    const r = edgeLabelLayout('Fernleihbestellung eingegangen');
    expect(r.lines).toEqual(['Fernleihbestellung', 'eingegangen']);
    expect(r.cuts).toEqual([]);
  });

  test('a style passed in keeps wordBreaks', () => {
    const r = edgeLabelLayout('Fernleihbestellung eingegangen', { fontSize: 11, lineHeight: 1.2, wrapWidth: 90 });
    expect(r.lines).toEqual(['Fernleihbestellung', 'eingegangen']);
  });
});

// labelBounds is the BPMNLabel width bpmn-js breaks an imported label at. layoutText without
// wordBreaks is the port of diagram-js Text.js (shortenLine → semanticShorten, Arial widths), so
// laying the text out at the written width is what bpmn.io draws on import.
describe('labelBounds: bpmn-js draws our lines in the bounds the DI writes', () => {
  const style = edgeLabelTextStyle();
  const boxOf = (text) => {
    const { lines, w, h } = edgeLabelLayout(text);
    return { x: 200 - w / 2, y: 40, w, h, lines };
  };
  const drawnIn = (text, width) => layoutText(text, { ...style, wrapWidth: width }).lines;

  const MULTI = ['Is the form complete?', 'Offer is not accepted', 'Supplier no payment', 'Report sent to manager',
    'Order shipped to customer', 'Parcel handed to the courier'];
  const SINGLE = ['Start', 'yes', 'Order received', 'Request received'];

  test.each(MULTI)('several lines: "%s" gets the wrap width, about the same centre, and keeps its lines', (text) => {
    const box = boxOf(text);
    expect(box.lines.length).toBeGreaterThan(1);
    const b = labelBounds(box);
    expect(b.w).toBe(style.wrapWidth);
    expect([b.y, b.h]).toEqual([box.y, box.h]);
    expect(b.x + b.w / 2).toBeCloseTo(box.x + box.w / 2, 9);
    expect(drawnIn(text, b.w)).toEqual(box.lines);
  });

  test('the width of the widest line would not do: Text.js estimates its cut from the width', () => {
    // Bounds a whole pixel plus 1 px wider than the widest line, as before: bpmn-js cuts at an
    // earlier blank and draws a line more than the bounds are tall.
    const box = boxOf('Is the form complete?');
    expect(box.lines).toEqual(['Is the form', 'complete?']);
    expect(drawnIn('Is the form complete?', Math.ceil(box.w) + 1)).toEqual(['Is the', 'form', 'complete?']);
    const changed = MULTI.filter((t) => JSON.stringify(drawnIn(t, Math.ceil(boxOf(t).w) + 1)) !== JSON.stringify(boxOf(t).lines));
    expect(changed.length).toBeGreaterThan(0);
  });

  test.each(SINGLE)('one line: "%s" gets its width rounded up to a whole pixel plus 1 px, and stays one line', (text) => {
    const box = boxOf(text);
    expect(box.lines.length).toBe(1);
    const b = labelBounds(box);
    expect(b.w).toBe(Math.ceil(box.w) + 1);
    expect(b.x + b.w / 2).toBeCloseTo(box.x + box.w / 2, 9);
    expect(drawnIn(text, b.w)).toEqual(box.lines);
  });

  test('without lines, a box taller than one line counts as several (an edge label box has none)', () => {
    const { lines, ...two } = boxOf('Is the form complete?');
    expect(lines.length).toBe(2);
    expect(labelBounds(two).w).toBe(style.wrapWidth);
    const { lines: one, ...single } = boxOf('Start');
    expect(one.length).toBe(1);
    expect(labelBounds(single).w).toBe(Math.ceil(single.w) + 1);
    // Lines passed in win over the box's own.
    expect(labelBounds(two, ['Is the form complete?']).w).toBe(Math.ceil(two.w) + 1);
  });
});
