/**
 * The source of a rule is written twice: in its register file and in the rule tables of
 * references/fachliches-regelwerk.md. This compares the BPMN clauses and tables of the two; DMN
 * citations are numbered after their own specification and are left out.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGISTER } from './rule-register.js';

const DOC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'references', 'fachliches-regelwerk.md');

/** `§10.3.5` and `Table 7.4` in a text; the clauses of other works are cut off first. */
function clauses(text) {
  if (text.startsWith('DMN 1.3')) return [];
  const omg = text.replace(/(?:Silver|BABOK v3) §[\d.]+/g, '').replace(/CMOF:.*$/, '');
  return [...new Set((omg.match(/(?:§|Table )\d+(?:\.\d+)*/g) ?? []))].sort();
}

/** Rule id → reference cell, from every table that has a `Referenz` or `Source` column. */
function tableReferences() {
  const found = new Map();
  let column = -1;
  for (const line of readFileSync(DOC, 'utf8').split('\n')) {
    if (!line.startsWith('|')) { column = -1; continue; }
    const cells = line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim());
    if (cells[0] === 'ID') column = cells.findIndex((c) => c === 'Referenz' || c === 'Source');
    else if (column > 0 && REGISTER.rules.has(cells[0])) found.set(cells[0], cells[column]);
  }
  return found;
}

describe('OMG citations: register and rule tables', () => {
  const table = tableReferences();
  const register = new Map([...REGISTER.rules.values()].map((r) => [
    r.id, clauses((r.source ?? []).map((s) => s.ref.omg ?? '').join(', ')),
  ]));

  test('every rule with an OMG citation has a table row', () => {
    expect([...register].filter(([id, c]) => c.length && !table.has(id)).map(([id]) => id)).toEqual([]);
  });

  test('every table row cites the clauses of its register entry', () => {
    const differences = [...table]
      .map(([id, cell]) => ({ id, table: clauses(cell), register: register.get(id) }))
      .filter((d) => d.table.join() !== d.register.join());
    expect(differences).toEqual([]);
  });
});
