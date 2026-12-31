/**
 * The prefix `[<pool name>] ` that a finding of one pool carries in a collaboration.
 *
 * A finding is written once per element, so the name of its pool is repeated with every one of
 * them. The name is therefore cut to `POOL_NAME_MAX` characters and then ends in `…`; a name of up
 * to that length is written exactly as it is, line breaks included. The data rules (rules.js) cut
 * at the same length but also escape control and format characters, as they did from the start.
 */
export const POOL_NAME_MAX = 200;

/** The prefix for a pool name (or, for a pool without one, its id); not cut inside a character. */
export function poolPrefixOf(name) {
  const text = String(name);
  return `[${text.length <= POOL_NAME_MAX ? text : `${text.slice(0, POOL_NAME_MAX).replace(/[\uD800-\uDBFF]$/, '')}…`}] `;
}

/** The prefix for a pool: its name, or its id when it has none. */
export const poolPrefix = (pool) => poolPrefixOf(pool.name || pool.id);
