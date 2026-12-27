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
 * @returns {Set<string>} one key per clash, naming the two elements
 */
export function layoutClashes(lc, coordMap) {
  const { coords, edgeCoords = {}, edgeLabels = {}, nodeLabels = {} } = coordMap;
  const keys = new Set(checkDiagramIntegrity(coordMap, lc).issues.map(i => `${i.code} ${i.elements.join(' ')}`));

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

  const encloses = (o, i) => i.x >= o.x && i.y >= o.y && i.x + i.w <= o.x + o.w && i.y + i.h <= o.y + o.h;
  const meet = (a, b) => {
    const o = boxOverlap(a, b);
    return !!o && o.w > TOUCH && o.h > TOUCH;
  };

  // Box on box. A frame and what it declares belong together, as long as that stays inside.
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    for (const [id, box] of (framesOf[a.id] ?? []).map(f => [f, coords[f]])) {
      if (box && !encloses(box, a.box)) keys.add(`outside ${a.key} ${id}`);
    }
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      if (a.id === b.id || a.node?.attachedTo === b.key || b.node?.attachedTo === a.key) continue;
      if (framesOf[a.id]?.includes(b.key) || framesOf[b.id]?.includes(a.key)) continue;
      if ((frames.has(a.key) && a.node.type === 'group' && encloses(a.box, b.box))
        || (frames.has(b.key) && b.node.type === 'group' && encloses(b.box, a.box))) continue;
      if (meet(a.box, b.box)) keys.add(`overlap ${[a.key, b.key].sort().join(' ')}`);
    }
  }

  // Flow through a box. What a flow starts or ends on, and a frame around its end, is its own.
  const routes = Object.entries(edgeCoords).filter(([, pts]) => pts?.length > 1);
  for (const [flow, pts] of routes) {
    const own = new Set((endsOf[flow] ?? []).flatMap(id => [id, ...(framesOf[id] ?? [])]));
    for (const { key, box } of boxes) {
      if (key === `label:${flow}` || own.has(key)) continue;
      if (labelHitsRoute(box, pts)) keys.add(`through ${flow} ${key}`);
    }
  }

  // Flow across flow.
  const side = (a, b, c) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  const cross = (a, b, c, d) => side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
  for (let i = 0; i < routes.length; i++) {
    for (let j = i + 1; j < routes.length; j++) {
      const [f, p] = routes[i], [g, q] = routes[j];
      if (p.some((_, k) => k > 0 && q.some((__, l) => l > 0 && cross(p[k - 1], p[k], q[l - 1], q[l])))) {
        keys.add(`cross ${[f, g].sort().join(' ')}`);
      }
    }
  }
  return keys;
}
