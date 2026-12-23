/**
 * A throwaway copy of the parts of the repository the rule register needs (scripts/shared,
 * scripts/rulesets, the prepack step, references/), for tests that break or rewrite these files.
 * The checkout is only read.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

export function scriptsCopy() {
  const root = mkdtempSync(join(tmpdir(), 'register-copy-'));
  mkdirSync(join(root, 'scripts'));
  for (const p of ['LICENSE', 'scripts/shared', 'scripts/rulesets', 'scripts/package.json', 'scripts/config.json', 'scripts/prepack-copy-references.mjs', 'references']) {
    cpSync(join(ROOT, p), join(root, p), { recursive: true, filter: (from) => !/omg-spec|review-set/.test(from.slice(ROOT.length)) });
  }
  symlinkSync(join(ROOT, 'scripts', 'node_modules'), join(root, 'scripts', 'node_modules'));
  const path = (p) => join(root, p);
  return {
    root,
    read: (p) => readFileSync(path(p), 'utf8'),
    write: (p, text) => writeFileSync(path(p), text),
    /** Run node in the copy's scripts/ folder. */
    node: (...args) => {
      const r = spawnSync(process.execPath, args, { cwd: join(root, 'scripts'), encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    },
  };
}
