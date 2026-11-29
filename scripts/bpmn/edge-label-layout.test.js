import { describe, test, expect } from '@jest/globals';
import { edgeLabelLayout } from './coordinates.js';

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
