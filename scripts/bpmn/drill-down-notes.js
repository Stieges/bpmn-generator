/**
 * Which rule findings of a `--drill-down` set say the same, so that the CLI prints each once. Internal.
 *
 * A subprocess is read twice: inside the undivided model (`[SubProcess "Prepare book"] Node "x" …`) and
 * in its own diagram, as a process of its own (`[Prepare book] Node "x" …`). An expanded subprocess in it
 * is read a third time, in the diagram around it. The prefix differs, the finding is one.
 *
 * Here a finding is the subprocess it lies in plus its text without the prefix. This decides only what is
 * printed, never a verdict. Rules only: a DI, NC or XML finding is about one drawing or one file.
 */
import { firstLevelPrefix, poolPrefix, subProcessLevels, subProcessPrefix } from './pool-prefix.js';

const PROCESS = ''; // the place of a finding that names no subprocess

/**
 * A reader of the messages of one model: `message → [<where>|<text>, …]`, several only where two
 * subprocesses are written alike. `self`: for a cut-out the id of the subprocess it was cut from.
 */
function readerOf(lc, self = PROCESS) {
  const places = new Map([['', new Set([self])]]);
  const add = (prefix, id) => places.set(prefix, (places.get(prefix) ?? new Set()).add(id));
  for (const proc of lc.pools ?? [lc]) {
    const pool = lc.pools ? poolPrefix(proc) : '';
    add(pool, self);
    for (const level of subProcessLevels(proc)) {
      add(pool + subProcessPrefix(level), level.container.id);
      if (level.depth === 1) add(pool + firstLevelPrefix(level.container), level.container.id);
    }
  }
  const prefixes = [...places.keys()].sort((a, b) => b.length - a.length);
  return (message) => {
    const prefix = prefixes.find((p) => message.startsWith(p));
    // S04 names the level of a doubled link name in its text, and a cut-out calls its own "the process".
    const text = message.slice(prefix.length);
    const own = self === PROCESS ? text : text.replace('on one level (the process)', `on one level (subprocess "${self}")`);
    return [...places.get(prefix)].map((id) => `${id}|${own}`);
  };
}

const messagesOf = ({ validation }) => [...validation.errors, ...validation.warnings];

/**
 * @param {object} model - the undivided model
 * @param {{ parent: object, subProcesses: object }} set - its diagram set
 * @param {object|null} undivided - the result for the undivided model, whose findings are printed as well (`--strict`)
 * @returns {(subId: string, message: string) => 'undivided'|'diagram'|null} where else a finding of the
 *   diagram of `subId` is printed: with the undivided model, with the diagram of a subprocess further in, or nowhere
 */
export function repeatedFindings(model, set, undivided) {
  const contentOf = new Map();
  const collect = (nodes) => { for (const n of nodes ?? []) if (n.nodes) { contentOf.set(n.id, n); collect(n.nodes); } };
  for (const proc of model.pools ?? [model]) collect(proc.nodes);

  const cutOuts = Object.entries(set.subProcesses).map(([id, result]) => {
    const { name, nodes } = contentOf.get(id);
    const read = readerOf({ pools: [{ id, name, nodes }] }, id);
    return { id, read, keys: new Set(messagesOf(result).flatMap(read)) };
  });
  const byId = new Map(cutOuts.map((cutOut, i) => [cutOut.id, { ...cutOut, inner: cutOuts.slice(i + 1) }]));

  const told = new Set();
  // A rule that walks every level names no subprocess (M06, S13). What it says of the undivided model more
  // often than of the parent diagram, which lacks the expanded subprocesses, it says of their inside.
  const ofInside = new Map();
  if (undivided) {
    const read = readerOf(model);
    const count = (result, by) => {
      for (const key of messagesOf(result).flatMap(read)) ofInside.set(key, (ofInside.get(key) ?? 0) + by);
    };
    count(undivided, 1);
    for (const key of ofInside.keys()) told.add(key);
    count(set.parent, -1);
  }

  return (subId, message) => {
    const { read, inner } = byId.get(subId);
    const keys = read(message);
    const text = keys[0].slice(keys[0].indexOf('|'));
    if (keys.some((key) => told.has(key)) || ofInside.get(PROCESS + text) > 0) return 'undivided';
    return inner.some((cutOut) => keys.some((key) => cutOut.keys.has(key))) ? 'diagram' : null;
  };
}
