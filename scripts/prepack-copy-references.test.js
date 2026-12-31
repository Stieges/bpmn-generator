import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { scriptsCopy } from '../tests/support/scripts-copy.mjs';

test('prepack starts from an empty scripts/references/, so a leftover file is never packed', () => {
  const copy = scriptsCopy();
  try {
    const rulesDir = 'scripts/references/rulesets/generator-bpmn/rules';
    mkdirSync(join(copy.root, rulesDir), { recursive: true });
    copy.write(`${rulesDir}/X99.json`, '{}');
    expect(copy.node('prepack-copy-references.mjs').status).toBe(0);
    expect(existsSync(join(copy.root, rulesDir, 'S01.json'))).toBe(true);
    expect(existsSync(join(copy.root, rulesDir, 'X99.json'))).toBe(false);
    expect(existsSync(join(copy.root, 'references/rulesets/generator-bpmn/rules/S01.json'))).toBe(true);
  } finally { rmSync(copy.root, { recursive: true, force: true }); }
}, 60000);
