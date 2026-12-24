#!/usr/bin/env node
/**
 * prepack step — copies the references/ files the published package actually
 * reads at runtime (resource-paths.js) into scripts/references/, and the
 * repository's LICENSE into scripts/, so they ship inside the npm tarball.
 *
 * references/ is the canonical source and stays at the repo root. Runtime reads
 * go through resource-paths.js, which prefers that source and treats what this
 * script writes as the fallback for the published layout — see the reasoning
 * there. scripts/references/ is gitignored; it is a build artifact, regenerated
 * by `npm pack`/`npm publish` (which both run `prepack` automatically) or by
 * running this script directly, and removed again by
 * postpack-clean-references.mjs.
 *
 * Why a copy instead of a package.json "files" entry pointing at "../references":
 * npm's `files` field cannot reach outside the package root (verified: an
 * entry like "../references/input-schema.json" is silently dropped from the
 * pack, not an error) — there is no way to publish a file from outside
 * scripts/ without either moving it in permanently or copying it in at
 * pack time. A permanent move would touch every doc, script and this
 * project's Claude Code Skill bundle (build-skill.mjs) that references
 * `references/...` today; a copy at pack time touches only packaging.
 */

import { copyFileSync, cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SOURCE_DIR = join(__dirname, '..', 'references');
const DEST_DIR = join(__dirname, 'references');

// Keep in step with resource-paths.js — every file resolved there must be packed
// here, or the published package throws on first import. The docs gate's
// package-integrity check is what catches a mismatch.
const FILES = ['input-schema.json', 'input-schema-v2.json', 'prompt-template.md', 'decision-core-schema.json', 'ontology.jsonld', 'rule-profile-schema.json', 'view-schema.json', 'catalog-schema.json', 'naming-schema.json', 'naming/en.json', 'naming/de.json', 'schemes/demi-scheme.json', 'schemes/raci-scheme.json', 'rule-schema.json', 'ruleset-schema.json', 'langpack-schema.json'];
// The rule register is copied as a whole folder: scripts/shared/rule-register.js reads the set files
// and every rule file they list.
const DIRS = ['rulesets'];

// A leftover of an aborted pack would be packed too. Only this generated folder is removed.
rmSync(DEST_DIR, { recursive: true, force: true });
mkdirSync(DEST_DIR, { recursive: true });
for (const name of FILES) {
  mkdirSync(dirname(join(DEST_DIR, name)), { recursive: true });
  copyFileSync(join(SOURCE_DIR, name), join(DEST_DIR, name));
}
for (const name of DIRS) cpSync(join(SOURCE_DIR, name), join(DEST_DIR, name), { recursive: true });
// The licence lives at the repository root, outside the package, for the same
// reason as references/. Copied to scripts/LICENSE (gitignored), listed in
// package.json `files`, removed again by postpack-clean-references.mjs.
copyFileSync(join(__dirname, '..', 'LICENSE'), join(__dirname, 'LICENSE'));
// stderr, not stdout: `npm pack --json`/`npm publish --json` write their JSON
// payload to stdout, and this script's own output must not land in the middle
// of it. Matches npm's own lifecycle-banner convention (also stderr).
console.error(`prepack: copied ${FILES.length} file(s) and ${DIRS.map((d) => `${d}/`).join(', ')} from references/ to scripts/references/, and LICENSE`);
