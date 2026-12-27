/**
 * What lies on what in a finished coordinate map: the diagram check findings, and what that check leaves
 * open, which is artifacts, labels and crossing flows. The layout stage compares two layouts of one
 * diagram by these keys.
 */

import { checkDiagramIntegrity } from './di-check.js';
import { edgeLabelBox, labelHitsRoute, flattenProcessEdges, messageFlowKey } from './coordinates.js';
import { boxOverlap } from '../shared/geometry.js';
import { idMap } from '../shared/id-map.js';

/** Overlaps up to this many px are shapes that only touch. */
const TOUCH = 1;

/**
 * @param {object} lc - the Logic-Core of the layout
 * @param {object} coordMap - its coordinate map
 * @returns {Map<string, number>} one key per clash, naming the two elements; its size in px for an
 *   `outside` key (how far the one sticks out of the other) and an `overlap` key (one per axis), 0 for
 *   every other
 */
export function layoutClashes(lc, coordMap) {
  const { coords, edgeCoords = {}, edgeLabels = {}, nodeLabels = {} } = coordMap;
  const keys = new Map(checkDiagramIntegrity(coordMap, lc).issues.map(i => [`${i.code} ${i.elements.join(' ')}`, 0]));

  const nodes = [];
  const framesOf = idMap(); // node or flow id -> the expanded subprocesses it is declared in
  const walk = (ns, frames) => {
    for (const n of ns || []) {
      nodes.push(n);
      framesOf[n.id] = frames;
      walk(n.nodes, n.isExpanded ? [...frames, n.id] : frames);
    }
  };
  for (const p of lc.pools || [lc]) walk(p.nodes, []);
  const flows = (lc.pools || [lc]).flatMap(p => flattenProcessEdges(p));
  for (const e of flows) framesOf[e.id] = framesOf[e.source];
  const endsOf = idMap(); // route key -> the ids of its two ends
  for (const e of [...flows, ...(lc.associations || [])]) endsOf[e.id] = [e.source, e.target];
  for (const mf of lc.messageFlows || []) endsOf[messageFlowKey(mf)] = [mf.source, mf.target];

  const boxes = []; // { key, id: the element it belongs to, box }
  const frames = new Set();
  for (const n of nodes) {
    const box = coords[n.id];
    if (!box) continue;
    if (n.isExpanded || n.type === 'group') frames.add(n.id);
    boxes.push({ key: n.id, id: n.id, node: n, box });
    if (nodeLabels[n.id]) boxes.push({ key: `label:${n.id}`, id: n.id, box: nodeLabels[n.id] });
  }
  for (const [id, label] of Object.entries(edgeLabels)) boxes.push({ key: `label:${id}`, id, box: edgeLabelBox(label) });

  const beyond = (o, i) => Object.entries({
    left: o.x - i.x, top: o.y - i.y, right: i.x + i.w - o.x - o.w, bottom: i.y + i.h - o.y - o.h,
  }).filter(([, px]) => px > 0);
  const encloses = (o, i) => beyond(o, i).length === 0;
  // One key per side: what sticks out sideways in both layouts may stick out at the bottom in one.
  const outside = (key, frameIds, box) => {
    for (const id of frameIds ?? []) {
      for (const [side, px] of coords[id] ? beyond(coords[id], box) : []) keys.set(`outside ${key} ${id} ${side}`, px);
    }
  };
  // Box on box. A frame and what it declares belong together, as long as that stays inside.
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    outside(a.key, framesOf[a.id], a.box);
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      if (a.id === b.id || a.node?.attachedTo === b.key || b.node?.attachedTo === a.key) continue;
      if (framesOf[a.id]?.includes(b.key) || framesOf[b.id]?.includes(a.key)) continue;
      if ((frames.has(a.key) && a.node.type === 'group' && encloses(a.box, b.box))
        || (frames.has(b.key) && b.node.type === 'group' && encloses(b.box, a.box))) continue;
      const o = boxOverlap(a.box, b.box);
      if (!o || o.w <= TOUCH || o.h <= TOUCH) continue;
      const pair = [a.key, b.key].sort().join(' ');
      keys.set(`overlap ${pair} w`, o.w).set(`overlap ${pair} h`, o.h);
    }
  }

  // Flow through a box. What a flow starts or ends on, and a frame around its end, is its own.
  const routes = Object.entries(edgeCoords).filter(([, pts]) => pts?.length > 1);
  for (const [flow, pts] of routes) {
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    const x = Math.min(...xs), y = Math.min(...ys);
    outside(flow, framesOf[flow], { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y });
    const own = new Set((endsOf[flow] ?? []).flatMap(id => [id, ...(framesOf[id] ?? [])]));
    for (const { key, box } of boxes) {
      if (key === `label:${flow}` || own.has(key)) continue;
      if (labelHitsRoute(box, pts)) keys.set(`through ${flow} ${key}`, 0);
    }
  }

  // Flow across flow.
  const side = (a, b, c) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  const cross = (a, b, c, d) => side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
  for (let i = 0; i < routes.length; i++) {
    for (let j = i + 1; j < routes.length; j++) {
      const [f, p] = routes[i], [g, q] = routes[j];
      if (p.some((_, k) => k > 0 && q.some((__, l) => l > 0 && cross(p[k - 1], p[k], q[l - 1], q[l])))) {
        keys.set(`cross ${[f, g].sort().join(' ')}`, 0);
      }
    }
  }
  return keys;
}

/**
 * Whether `after` has a clash that `before` does not, or one that is larger than there.
 * @param {Map<string, number>} after - layoutClashes of one layout
 * @param {Map<string, number>} before - of the other
 */
export function addsClash(after, before) {
  return [...after].some(([key, px]) => !before.has(key) || px > before.get(key) + TOUCH);
}
