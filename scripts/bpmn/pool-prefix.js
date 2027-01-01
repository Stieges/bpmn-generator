/**
 * The prefix `[<pool name>] ` that a finding of one pool carries in a collaboration.
 *
 * A finding is written once per element, so the name of its pool is repeated with every one of
 * them. The name is therefore cut to `POOL_NAME_MAX` characters and then ends in `…`; a name of up
 * to that length is written exactly as it is, line breaks included. The data rules (rules.js) cut
 * at the same length but also escape control and format characters, as they did from the start.
 */
import { isContainerNode } from './types.js';

export const POOL_NAME_MAX = 200;

/** A name as a prefix writes it; not cut inside a character. */
function cutName(name) {
  const text = String(name);
  return text.length <= POOL_NAME_MAX ? text : `${text.slice(0, POOL_NAME_MAX).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

/** The prefix for a pool name (or, for a pool without one, its id). */
export const poolPrefixOf = (name) => `[${cutName(name)}] `;

/** The prefix for a pool: its name, or its id when it has none. */
export const poolPrefix = (pool) => poolPrefixOf(pool.name || pool.id);

/**
 * Where inside a process a finding lies: `[SubProcess "<name>"] `, for a deeper level with every
 * subprocess around it, outermost first (`[SubProcess "Lend book" > "Prepare book"] `).
 *
 * Each name is cut like a pool name; a subprocess without one goes by its id. Where two subprocesses
 * side by side would read the same, the id follows in brackets. Of a nesting deeper than `PATH_MAX`
 * only the outer and the inner half is written, then the innermost one always with its id, so the
 * prefix has a bounded length on any model.
 */
const PATH_MAX = 6;

/**
 * Every subprocess with content of a process, at every depth, expanded or collapsed, in document order
 * (a subprocess before those inside it).
 * @returns {Array<{ container: object, depth: number, parent: object|null, label: string, labelWithId: string }>}
 *   `depth`: 1 directly in the process
 */
export function subProcessLevels(proc) {
  const levels = [];
  const walk = (nodes, parent) => {
    // One without content counts too: it stands beside the other in the diagram with the same name.
    const named = (nodes || []).filter(isContainerNode).map((node) => ({ node, name: cutName(node.name || node.id) }));
    const uses = new Map();
    for (const { name } of named) uses.set(name, (uses.get(name) ?? 0) + 1);
    for (const { node, name } of named) {
      if (!node.nodes) continue;
      const labelWithId = `"${name}" (${cutName(node.id)})`;
      const level = { container: node, depth: (parent?.depth ?? 0) + 1, parent, label: uses.get(name) > 1 ? labelWithId : `"${name}"`, labelWithId };
      levels.push(level);
      walk(node.nodes, level);
    }
  };
  walk(proc.nodes, null);
  return levels;
}

/** `SubProcess "<outer>" > "<inner>"` for an entry of `subProcessLevels`. */
export function subProcessPath(level) {
  const path = [];
  for (let l = level; l; l = l.parent) path.push(l);
  path.reverse();
  const half = PATH_MAX / 2;
  const labels = path.length <= PATH_MAX ? path.map((l) => l.label)
    : [...path.slice(0, half).map((l) => l.label), '…', ...path.slice(-half, -1).map((l) => l.label), level.labelWithId];
  return `SubProcess ${labels.join(' > ')}`;
}

/** The prefix for an entry of `subProcessLevels`. */
export const subProcessPrefix = (level) => `[${subProcessPath(level)}] `;

/** The prefix of the S11 findings on the first level: one name, in full, as it has always been written. */
export const firstLevelPrefix = (node) => `[SubProcess "${node.name || node.id}"] `;
