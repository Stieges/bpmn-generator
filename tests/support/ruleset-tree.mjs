/** Rule set folders for tests, below a fresh temp folder. */
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadShippedRegister } from '../../scripts/shared/rule-register.js';
import { rulesetsDirPath } from '../../scripts/shared/resource-paths.js';

/** Writes { 'kunde-x/set.json': {...}, 'kunde-x/rules/KX-W01.json': {...} } below a fresh temp folder; returns it. */
export function writeSetTree(files) {
  const root = mkdtempSync(join(tmpdir(), 'rulesets-'));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}

/** A valid set.json of the set "kunde-x", with `over` on top. */
export const kx = (over = {}) => ({ set: 'kunde-x', title: { de: 'Kunde X' }, version: '1.0', languages: ['de'], ...over });

/**
 * The shipped register with some rules of generator-bpmn changed: `edits` maps a rule id to a
 * function of its entry. An edit that changes the id renames the file too, and `check.impl` with it.
 */
export function changedRegister(edits = {
  M03: (e) => ({ ...e, id: 'M14', previousIds: ['M03'] }),
  M04: (e) => ({ ...e, deprecated: { since: '4.1.0', replacedBy: ['M01'] } }),
  M09: (e) => ({ ...e, deprecated: { since: '4.1.0', removedIn: '4.2.0' } }),
}) {
  const dir = mkdtempSync(join(tmpdir(), 'reg-'));
  cpSync(rulesetsDirPath(), dir, { recursive: true });
  const setPath = join(dir, 'generator-bpmn', 'set.json');
  const set = JSON.parse(readFileSync(setPath, 'utf8'));
  for (const [id, edit] of Object.entries(edits)) {
    const entry = edit(JSON.parse(readFileSync(join(dir, 'generator-bpmn', 'rules', `${id}.json`), 'utf8')));
    writeFileSync(join(dir, 'generator-bpmn', 'rules', `${entry.id}.json`), JSON.stringify({ ...entry, check: { impl: entry.id } }));
    set.rules = set.rules.map((r) => (r === `rules/${id}.json` ? `rules/${entry.id}.json` : r));
  }
  writeFileSync(setPath, JSON.stringify(set));
  return loadShippedRegister(dir);
}
