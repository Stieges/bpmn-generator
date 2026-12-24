/**
 * `<bg:control>`: the marking of an approval step (`control` of a node) as an element of its
 * `extensionElements`. The writer and both importers go through here, so they agree field for field.
 *
 * An attribute holds text only: a list of steps is written into `secures`, separated by blanks (the
 * schema allows none in an id), a data item (format 2.2) into `securesData`, so the two cannot be
 * mistaken for one another.
 */

const isText = (value) => typeof value === 'string' && value !== '';

/** The attributes of `<bg:control>` in their order; a field that is absent or of another type is left out. */
export function controlAttributes({ type, secures, risk, sameRoleAllowed, compensatingControl }) {
  return {
    ...(isText(type) ? { type } : {}),
    ...(Array.isArray(secures) ? { secures: secures.filter(isText).join(' ') } : isText(secures) ? { securesData: secures } : {}),
    ...(isText(risk) ? { risk } : {}),
    ...(typeof sameRoleAllowed === 'boolean' ? { sameRoleAllowed: String(sameRoleAllowed) } : {}),
    ...(isText(compensatingControl) ? { compensatingControl } : {}),
  };
}

const BOOLEAN = new Map([['true', true], ['1', true], ['false', false], ['0', false]]);

/**
 * The `control` that `attrs` of a `<bg:control>` stand for. People write this element by hand in a
 * modeler: a value that is none (`type="freigabe"`, `sameRoleAllowed="ja"`, an empty `secures`) is
 * handed on as it is, so the schema gate names it instead of the marking changing its meaning.
 */
export function controlFromAttributes(attrs) {
  const { type, secures, securesData, risk, sameRoleAllowed, compensatingControl } = attrs;
  return {
    ...(type !== undefined ? { type } : {}),
    ...(secures !== undefined ? { secures: secures.split(/\s+/).filter(Boolean) } : securesData !== undefined ? { secures: securesData } : {}),
    ...(risk !== undefined ? { risk } : {}),
    ...(sameRoleAllowed !== undefined ? { sameRoleAllowed: BOOLEAN.get(sameRoleAllowed) ?? sameRoleAllowed } : {}),
    ...(compensatingControl !== undefined ? { compensatingControl } : {}),
  };
}

/** How many step ids, and characters in them, one import writes for data items; many approvals of one much-written item multiply. */
const STEPS_MAX = 100_000;
const CHARS_MAX = 2_000_000;

/**
 * An import yields a 1.x model, which has no catalogue and no data items: `secures` that names one
 * becomes the list of the other steps that write it, read from the associations to the data references
 * (`<step>__<item>`, see `deriveData` in model-v2.js), so rule K01 compares the import with the same
 * steps. It can still judge otherwise than on the model, since a lane is the performer there: an actor in
 * two pools comes back as two lanes; under the view `systeme` the roles of one system are one lane and a
 * role in two systems is two; under `einheiten` and `organigramm` the roles of a unit are one; and an
 * approval without `secures` no longer finds its steps by `dataAccess` (references/round-trip.md).
 * Without such a step (or beyond `STEPS_MAX` or `CHARS_MAX`) the id stays, and the 1.x gate refuses it
 * by its path. Changes `lc`.
 */
export function securedDataToSteps(lc) {
  let writers = null; // data item → the steps that write it, and the characters of their ids
  const writersOf = (item) => {
    if (writers === null) {
      writers = new Map();
      for (const { directed, source, target } of lc.associations ?? []) {
        if (!directed || typeof target !== 'string' || !target.startsWith(`${source}__`)) continue;
        const key = target.slice(source.length + 2);
        if (!writers.has(key)) writers.set(key, { all: [], chars: 0 });
        const entry = writers.get(key);
        entry.all.push(source);
        entry.chars += source.length;
      }
    }
    return writers.get(item) ?? { all: [], chars: 0 };
  };
  let left = STEPS_MAX;
  let charsLeft = CHARS_MAX;
  const walk = (nodes) => {
    for (const node of nodes ?? []) {
      walk(node.nodes);
      const item = node.control?.secures;
      if (typeof item !== 'string') continue;
      const { all, chars } = writersOf(item);
      if (all.length > left || chars > charsLeft) continue;
      const steps = all.filter((id) => id !== node.id);
      left -= steps.length;
      charsLeft -= chars;
      if (steps.length) node.control.secures = steps;
    }
  };
  for (const proc of lc.pools ?? [lc]) walk(proc.nodes);
  return lc;
}
