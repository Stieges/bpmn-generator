/**
 * The prefix `[<pool name>] ` that a finding of one pool carries in a collaboration.
 *
 * A finding is written once per element, so the name of its pool is repeated with every one of
 * them. The name is therefore cut to `POOL_NAME_MAX` characters, with `boundText` (safe-text.js):
 * a longer name ends in `…`, and control, line-separator and format characters are written as
 * `\uXXXX`. Every writer of such a prefix uses this function, so two findings on one pool start
 * with the same text whichever rule made them.
 */
import { boundText } from '../shared/safe-text.js';

export const POOL_NAME_MAX = 200;

/** The prefix for a pool name (or, for a pool without one, its id). */
export const poolPrefixOf = (name) => `[${boundText(name, POOL_NAME_MAX)}] `;

/** The prefix for a pool: its name, or its id when it has none. */
export const poolPrefix = (pool) => poolPrefixOf(pool.name || pool.id);
