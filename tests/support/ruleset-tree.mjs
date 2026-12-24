/** Rule set folders for tests, below a fresh temp folder. */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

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
