/**
 * An object used as a map whose keys come from the input (ids, names, language tags). It has no
 * prototype: a key such as "constructor" finds nothing until it is set, and `__proto__` is a key like
 * any other, so a write can never reach an object the whole process shares. In JSON and in a deep
 * comparison it is the same as a plain object; only the methods of Object.prototype are missing
 * (use `Object.hasOwn(map, key)`).
 *
 * `{ ...map }`, `Object.fromEntries` and `structuredClone` give a plain object again: pass the result
 * through here, `idMap({ ...map })` being `idMap(map)`.
 *
 * @param {object} [entries] - its own entries are copied
 * @returns {object}
 */
export const idMap = (entries) => Object.assign(Object.create(null), entries);
