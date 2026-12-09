/**
 * The structural half of the visual diff (visual-diff-di.mjs) on tiny hand-written BPMN-DI: what
 * counts as a move, the global translation and displacements relative to it, bends, labels, added
 * and removed elements, and a second diagram plane.
 */
import { describe, test, expect } from '@jest/globals';
import { parseDi, diffDi, countBends, routeDisplacement, globalTranslation, describeDiChanges, diIsEmpty, diBounds, svgOrigin, alignmentOffsets, SVG_PADDING } from './visual-diff-di.mjs';

const shape = (id, x, y, w = 100, h = 80, label) => `
      <bpmndi:BPMNShape id="${id}_di" bpmnElement="${id}">
        <dc:Bounds x="${x}" y="${y}" width="${w}" height="${h}"/>${label ? `
        <bpmndi:BPMNLabel><dc:Bounds x="${label[0]}" y="${label[1]}" width="${label[2] ?? 60}" height="${label[3] ?? 14}"/></bpmndi:BPMNLabel>` : ''}
      </bpmndi:BPMNShape>`;
const edge = (id, pts, label) => `
      <bpmndi:BPMNEdge id="${id}_di" bpmnElement="${id}">${pts.map(([x, y]) => `
        <di:waypoint x="${x}" y="${y}"/>`).join('')}${label ? `
        <bpmndi:BPMNLabel><dc:Bounds x="${label[0]}" y="${label[1]}" width="40" height="14"/></bpmndi:BPMNLabel>` : ''}
      </bpmndi:BPMNEdge>`;
const doc = (planes, semantic = '') => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" id="d">
  <bpmn:process id="p">
    <bpmn:task id="a" name="Check &amp; approve"/>
    <bpmn:task id="b" name="Ship"/>
    <bpmn:sequenceFlow id="f" sourceRef="a" targetRef="b" name="ok"/>${semantic}
  </bpmn:process>${planes.map(([plane, body], i) => `
  <bpmndi:BPMNDiagram id="D${i}">
    <bpmndi:BPMNPlane id="P${i}" bpmnElement="${plane}">${body}
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>`).join('')}
</bpmn:definitions>`;

const BASE = doc([['p', shape('a', 100, 100, 100, 80, [110, 190]) + shape('b', 300, 100) + edge('f', [[200, 140], [300, 140]], [230, 120])]]);

describe('parseDi', () => {
  test('reads shapes, labels, waypoints and semantic names by local name', () => {
    const d = parseDi(BASE);
    expect(d.shapes.get('a')).toEqual({ bounds: { x: 100, y: 100, w: 100, h: 80 }, label: { x: 110, y: 190, w: 60, h: 14 } });
    expect(d.shapes.get('b').label).toBeUndefined();
    expect(d.edges.get('f')).toEqual({ points: [{ x: 200, y: 140 }, { x: 300, y: 140 }], label: { x: 230, y: 120, w: 40, h: 14 } });
    expect(d.names.get('a')).toEqual({ type: 'task', name: 'Check & approve' });
    expect(d.names.get('f').type).toBe('sequenceFlow');
  });

  test('an element on a second plane is keyed with its plane', () => {
    const d = parseDi(doc([['p', shape('a', 0, 0)], ['sub', shape('a', 5, 5)]]));
    expect([...d.shapes.keys()]).toEqual(['a', 'a@sub']);
  });
});

describe('countBends / routeDisplacement', () => {
  const P = (...xy) => xy.map(([x, y]) => ({ x, y }));
  test('direction changes only; collinear points and zero-length legs are no bend', () => {
    expect(countBends(P([0, 0], [10, 0]))).toBe(0);
    expect(countBends(P([0, 0], [5, 0], [10, 0], [10, 0]))).toBe(0);
    expect(countBends(P([0, 0], [10, 0], [10, 10], [20, 10]))).toBe(2);
    expect(countBends(P([0, 0], [10, 0], [0, 0]))).toBe(1); // a reversal is a bend
  });

  test('same point count: largest point displacement; otherwise the polyline distance', () => {
    expect(routeDisplacement(P([0, 0], [10, 0]), P([0, 3], [10, 4]))).toBe(4);
    expect(routeDisplacement(P([0, 0], [10, 0]), P([0, 0], [5, 0], [10, 0]))).toBe(0);
    expect(routeDisplacement(P([0, 0], [0, 20], [40, 20]), P([0, 0], [40, 0]))).toBe(20);
    expect(routeDisplacement(P([0, 0], [10, 0]), P([5, 2], [15, 2]), { dx: 5, dy: 2 })).toBe(0);
  });
});

describe('diffDi', () => {
  test('identical DI: nothing changed', () => {
    const d = diffDi(BASE, BASE);
    expect(diIsEmpty(d)).toBe(true);
    expect(d.counts.bendsBefore).toBe(0);
  });

  test('a move within the tolerance (1 px) is no move; above it is, with name and type', () => {
    const small = doc([['p', shape('a', 101, 100, 100, 80, [110, 190]) + shape('b', 300, 100) + edge('f', [[200, 140], [300, 140]], [230, 120])]]);
    expect(diIsEmpty(diffDi(BASE, small))).toBe(true);
    const moved = doc([['p', shape('a', 100, 112, 100, 80, [110, 190]) + shape('b', 300, 100, 120, 80) + edge('f', [[200, 140], [300, 140]], [230, 120])]]);
    const d = diffDi(BASE, moved);
    expect(d.translation).toBeNull();
    expect(d.shapes).toEqual([
      expect.objectContaining({ id: 'b', change: 'moved', dx: 0, dy: 0, dw: 20, dh: 0, name: 'Ship', type: 'task' }),
      expect.objectContaining({ id: 'a', change: 'moved', dx: 0, dy: 12, dw: 0, dh: 0, name: 'Check & approve' }),
    ]);
    expect(describeDiChanges(d)).toEqual([
      'shape b "Ship" [task]: resized dw=+20 dh=0',
      'shape a "Check & approve" [task]: moved dx=0 dy=12',
    ]);
  });

  test('an edge that gains bends reports bends, points, displacement and length', () => {
    const after = doc([['p', shape('a', 100, 100, 100, 80, [110, 190]) + shape('b', 300, 100) + edge('f', [[200, 140], [250, 140], [250, 160], [300, 160]], [230, 120])]]);
    const [e] = diffDi(BASE, after).edges;
    expect(e).toEqual(expect.objectContaining({ id: 'f', name: 'ok', change: 'moved', bendsBefore: 0, bendsAfter: 2, pointsBefore: 2, pointsAfter: 4, maxDisplacement: 20, lengthDelta: 20 }));
  });

  test('a whole-diagram shift is one translation, and displacements are relative to it', () => {
    const shifted = doc([['p', shape('a', 110, 130, 100, 80, [120, 220]) + shape('b', 310, 130) + edge('f', [[210, 170], [310, 170]], [240, 150])]]);
    const d = diffDi(BASE, shifted);
    expect(d.translation).toEqual({ dx: 10, dy: 30, share: 1, shapes: 2, of: 2 });
    expect(d.shapes).toEqual([]);
    expect(d.edges).toEqual([]);
    expect(d.labels).toEqual([]);
    expect(describeDiChanges(d)[0]).toMatch(/^global translation dx=10 dy=30/);
  });

  test('on top of the translation, the one element that moved differently is reported relative to it', () => {
    const base = doc([['p', shape('a', 0, 0) + shape('b', 200, 0) + shape('c', 400, 0)]]);
    const after = doc([['p', shape('a', 10, 0) + shape('b', 210, 0) + shape('c', 410, 40)]]);
    const d = diffDi(base, after);
    expect(d.translation).toEqual(expect.objectContaining({ dx: 10, dy: 0, shapes: 2, of: 3 }));
    expect(d.shapes).toEqual([expect.objectContaining({ id: 'c', dx: 0, dy: 40 })]);
  });

  test('no translation when the shared offset is not the majority', () => {
    const base = doc([['p', shape('a', 0, 0) + shape('b', 200, 0) + shape('c', 400, 0)]]);
    const after = doc([['p', shape('a', 10, 0) + shape('b', 200, 0) + shape('c', 400, 0)]]);
    expect(globalTranslation(parseDi(base), parseDi(after))).toBeNull();
  });

  test('a 50/50 split is no translation, whichever half comes first', () => {
    const base = doc([['p', shape('a', 0, 0) + shape('b', 200, 0) + shape('c', 400, 0) + shape('d', 600, 0)]]);
    const moveFirst = doc([['p', shape('a', 10, 0) + shape('b', 210, 0) + shape('c', 400, 0) + shape('d', 600, 0)]]);
    const moveLast = doc([['p', shape('a', 0, 0) + shape('b', 200, 0) + shape('c', 410, 0) + shape('d', 610, 0)]]);
    expect(globalTranslation(parseDi(base), parseDi(moveFirst))).toBeNull();
    expect(globalTranslation(parseDi(base), parseDi(moveLast))).toBeNull();
    expect(diffDi(base, moveFirst).shapes.map((s) => [s.id, s.dx])).toEqual([['a', 10], ['b', 10]]);
  });

  test('labels: moved, added, removed', () => {
    const after = doc([['p', shape('a', 100, 100, 100, 80) + shape('b', 300, 100, 100, 80, [300, 190]) + edge('f', [[200, 140], [300, 140]], [230, 100])]]);
    const d = diffDi(BASE, after);
    expect(d.labels).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'a', owner: 'shape', change: 'removed' }),
      expect.objectContaining({ id: 'b', owner: 'shape', change: 'added' }),
      expect.objectContaining({ id: 'f', owner: 'edge', change: 'moved', dx: 0, dy: -20 }),
    ]));
    expect(d.counts.labelsChanged).toBe(3);
  });

  test('added and removed shapes and edges', () => {
    const after = doc([['p', shape('a', 100, 100, 100, 80, [110, 190]) + shape('c', 500, 100) + edge('g', [[200, 140], [500, 140]])]],
      '\n    <bpmn:task id="c" name="New"/>');
    const d = diffDi(BASE, after);
    expect(d.shapes.map((s) => [s.id, s.change])).toEqual([['b', 'removed'], ['c', 'added']]);
    expect(d.edges.map((e) => [e.id, e.change])).toEqual([['f', 'removed'], ['g', 'added']]);
    expect(d.counts).toEqual(expect.objectContaining({ shapesAdded: 1, shapesRemoved: 1, edgesAdded: 1, edgesRemoved: 1 }));
  });

  test('the change list is sorted by size and capped', () => {
    const base = doc([['p', [0, 1, 2, 3, 4].map((i) => shape(`s${i}`, i * 200, 0)).join('')]]);
    const after = doc([['p', [0, 1, 2, 3, 4].map((i) => shape(`s${i}`, i * 200, i * 10 + 5)).join('')]]);
    const d = diffDi(base, after);
    expect(d.shapes.map((s) => s.id)).toEqual(['s4', 's3', 's2', 's1', 's0']);
    expect(describeDiChanges(d, { limit: 2 })).toEqual([
      'shape s4: moved dx=0 dy=45', 'shape s3: moved dx=0 dy=35', '… 3 more',
    ]);
  });
});

describe('SVG origin and alignment candidates', () => {
  // bpmn/svg.js draws at `di - min(content) + 50`; an element id group carries the shape's rect.
  const svgOf = (shapes, min) => `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="300">${shapes.map(([id, x, y, w = 100, h = 80]) =>
    `<g data-element-id="${id}">\n<rect x="${x - min.x + SVG_PADDING}" y="${y - min.y + SVG_PADDING}" width="${w}" height="${h}" rx="10"/>\n</g>`).join('')}</svg>`;

  test('diBounds: shapes and waypoints, labels only on request', () => {
    const d = parseDi(doc([['p', shape('a', 100, 100, 100, 80, [90, 30]) + edge('f', [[200, 140], [300, 60]])]]));
    expect(diBounds(d)).toEqual({ minX: 100, minY: 60 });
    expect(diBounds(d, { labels: true })).toEqual({ minX: 90, minY: 30 });
    expect(diBounds(parseDi(doc([['p', '']])))).toBeNull();
  });

  test('svgOrigin reads the origin from rect anchors, else from the DI bounds', () => {
    const d = parseDi(BASE);
    expect(svgOrigin(svgOf([['a', 100, 100], ['b', 300, 100]], { x: 100, y: 100 }), d)).toEqual({ x: -50, y: -50, source: 'anchor', anchors: 2 });
    // A rect of another size than the DI bounds is no anchor (a pool drawn with its header, say).
    expect(svgOrigin(svgOf([['a', 100, 100, 130]], { x: 0, y: 0 }), d)).toEqual({ x: -50, y: -50, source: 'bounds' });
    expect(svgOrigin('<svg/>', d).source).toBe('bounds');
    // A node with documentation gets a <title> tooltip before its rect.
    const titled = '<svg><g data-element-id="a">\n<title>Checks &amp; approves</title>\n<rect x="70" y="30" width="100" height="80"/></g></svg>';
    expect(svgOrigin(titled, d)).toEqual({ x: -30, y: -70, source: 'anchor', anchors: 1 });
  });

  test('only the content bounds move: the origin difference is the real shift and is a candidate', () => {
    // After: the same two tasks, plus a new task further left and higher, which moves the content
    // bounds by (-60, -40) — every unchanged element is drawn 60 px further right, 40 px lower.
    const before = parseDi(BASE);
    const afterXml = doc([['p', shape('a', 100, 100, 100, 80, [110, 190]) + shape('b', 300, 100) + shape('c', 40, 60) + edge('f', [[200, 140], [300, 140]], [230, 120])]]);
    const after = parseDi(afterXml);
    const d = diffDi(before, after);
    expect(d.translation).toBeNull();
    expect(d.shapes.map((s) => [s.id, s.change])).toEqual([['c', 'added']]);
    const ob = svgOrigin(svgOf([['a', 100, 100], ['b', 300, 100]], { x: 100, y: 100 }), before);
    const oa = svgOrigin(svgOf([['a', 100, 100], ['b', 300, 100], ['c', 40, 60]], { x: 40, y: 60 }), after);
    expect([oa.x - ob.x, oa.y - ob.y]).toEqual([60, 40]);
    const offsets = alignmentOffsets(d.translation, ob, oa, 2);
    expect(offsets.map((o) => [o.x, o.y])).toEqual([[0, 0], [120, 80]]);
    expect(offsets[1].why).toBe('origin');
  });

  test('a translation together with an origin change gives their sum as a candidate', () => {
    const offsets = alignmentOffsets({ dx: 10, dy: 0 }, { x: 0, y: 0 }, { x: -10, y: 5 }, 1);
    expect(offsets.map((o) => [o.why, o.x, o.y])).toEqual([['none', 0, 0], ['origin', -10, 5], ['translation+origin', 0, 5], ['translation', 10, 0]]);
  });
});
