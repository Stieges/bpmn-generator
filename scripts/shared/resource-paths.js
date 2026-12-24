/**
 * Where to read the two `references/` files that are needed at RUNTIME
 * (`input-schema.json` for the schema gate, `prompt-template.md` for the agents).
 *
 * There are two possible layouts and the resolution has to work in both:
 *
 *   dev checkout / Skill bundle   references/ is a SIBLING of scripts/
 *   published npm package         references/ is a COPY inside the package,
 *                                 put there by prepack-copy-references.mjs
 *                                 because npm's `files` field cannot reach
 *                                 outside the package root
 *
 * **The source wins.** Where the repo-root copy exists we are in a checkout or a
 * Skill bundle, and that file is the source of truth; the in-package copy is a
 * build artifact. The precedence used to be the other way round, and that was a
 * quiet trap: `npm pack` (including `--dry-run`, which the docs gate runs for its
 * package-integrity check) executes `prepack`, which leaves the copy behind. From
 * then on every read in the checkout silently returned a SNAPSHOT of the source,
 * so editing references/input-schema.json appeared to do nothing at all. It is
 * gitignored, so `git status` says nothing either.
 *
 * In an installed package the code sits at node_modules/bpmn-generator/, so `..`
 * is node_modules/ and the source branch simply does not exist — the check is on
 * the FILE, not the directory, so a stray package named `references` would still
 * not match.
 *
 * Resolution is deliberately a FUNCTION rather than a module-load constant: a
 * constant cannot be tested without reaching into the module registry, and the
 * absence of exactly that test is why the wrong precedence survived. Callers may
 * still evaluate it eagerly at import time.
 *
 * The filenames are spelled out literally in each `join(__dirname, …)` on
 * purpose. The docs gate's package-integrity check parses those calls for string
 * literals and verifies the target actually ships; passing the name through a
 * variable would leave it looking at a directory and reporting a false violation.
 *
 * This module lives at scripts/shared/ now, so the source branch needs `..`
 * twice to reach the repo root's references/; the packaged branch needs `..`
 * once to reach scripts/references/, the copy prepack-copy-references.mjs
 * leaves at the package root regardless of which scripts/ subdirectory reads it.
 */

import { existsSync, realpathSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const SOURCE_SCHEMA   = join(__dirname, '..', '..', 'references', 'input-schema.json');
const PACKAGED_SCHEMA = join(__dirname, '..', 'references', 'input-schema.json');
const SOURCE_SCHEMA_V2   = join(__dirname, '..', '..', 'references', 'input-schema-v2.json');
const PACKAGED_SCHEMA_V2 = join(__dirname, '..', 'references', 'input-schema-v2.json');
const SOURCE_PROMPT   = join(__dirname, '..', '..', 'references', 'prompt-template.md');
const PACKAGED_PROMPT = join(__dirname, '..', 'references', 'prompt-template.md');
const SOURCE_DECISION   = join(__dirname, '..', '..', 'references', 'decision-core-schema.json');
const PACKAGED_DECISION = join(__dirname, '..', 'references', 'decision-core-schema.json');
const SOURCE_ONTOLOGY   = join(__dirname, '..', '..', 'references', 'ontology.jsonld');
const PACKAGED_ONTOLOGY = join(__dirname, '..', 'references', 'ontology.jsonld');
const SOURCE_PROFILE_SCHEMA   = join(__dirname, '..', '..', 'references', 'rule-profile-schema.json');
const PACKAGED_PROFILE_SCHEMA = join(__dirname, '..', 'references', 'rule-profile-schema.json');
const SOURCE_VIEW_SCHEMA   = join(__dirname, '..', '..', 'references', 'view-schema.json');
const PACKAGED_VIEW_SCHEMA = join(__dirname, '..', 'references', 'view-schema.json');
const SOURCE_CATALOG_SCHEMA   = join(__dirname, '..', '..', 'references', 'catalog-schema.json');
const PACKAGED_CATALOG_SCHEMA = join(__dirname, '..', 'references', 'catalog-schema.json');
const SOURCE_NAMING_SCHEMA   = join(__dirname, '..', '..', 'references', 'naming-schema.json');
const PACKAGED_NAMING_SCHEMA = join(__dirname, '..', 'references', 'naming-schema.json');
const SOURCE_NAMING_EN   = join(__dirname, '..', '..', 'references', 'naming', 'en.json');
const PACKAGED_NAMING_EN = join(__dirname, '..', 'references', 'naming', 'en.json');
const SOURCE_NAMING_DE   = join(__dirname, '..', '..', 'references', 'naming', 'de.json');
const PACKAGED_NAMING_DE = join(__dirname, '..', 'references', 'naming', 'de.json');
const SOURCE_DEMI_SCHEME   = join(__dirname, '..', '..', 'references', 'schemes', 'demi-scheme.json');
const PACKAGED_DEMI_SCHEME = join(__dirname, '..', 'references', 'schemes', 'demi-scheme.json');
const SOURCE_RACI_SCHEME   = join(__dirname, '..', '..', 'references', 'schemes', 'raci-scheme.json');
const PACKAGED_RACI_SCHEME = join(__dirname, '..', 'references', 'schemes', 'raci-scheme.json');
const SOURCE_RULE_SCHEMA   = join(__dirname, '..', '..', 'references', 'rule-schema.json');
const PACKAGED_RULE_SCHEMA = join(__dirname, '..', 'references', 'rule-schema.json');
const SOURCE_RULESET_SCHEMA   = join(__dirname, '..', '..', 'references', 'ruleset-schema.json');
const PACKAGED_RULESET_SCHEMA = join(__dirname, '..', 'references', 'ruleset-schema.json');
const SOURCE_LANGPACK_SCHEMA   = join(__dirname, '..', '..', 'references', 'langpack-schema.json');
const PACKAGED_LANGPACK_SCHEMA = join(__dirname, '..', 'references', 'langpack-schema.json');
// The rule sets are a folder. The docs gate compares these paths with the file list of the package,
// which never names a folder, so one file of the folder stands for it.
const SOURCE_RULESETS_ANCHOR   = join(__dirname, '..', '..', 'references', 'rulesets', 'generator-bpmn', 'set.json');
const PACKAGED_RULESETS_ANCHOR = join(__dirname, '..', 'references', 'rulesets', 'generator-bpmn', 'set.json');

/**
 * Source first, packaged copy second, loud failure last. Exported because it is
 * the actual decision this module makes — including the error path, which is not
 * reachable through the two wrappers below without deleting the repo's own
 * references/.
 */
export function resolveWithFallback(sourcePath, packagedPath, label) {
  if (existsSync(sourcePath)) return sourcePath;
  if (existsSync(packagedPath)) return packagedPath;
  // Failing here beats a readFileSync ENOENT further down that says nothing
  // about which of the two layouts was expected.
  throw new Error(
    `${label} not found — looked for "${sourcePath}" (dev checkout / Skill bundle) ` +
    `and "${packagedPath}" (published package). If this is a published package, ` +
    'prepack-copy-references.mjs did not run before pack.'
  );
}

/** Absolute path to references/input-schema.json. */
export function inputSchemaPath() {
  return resolveWithFallback(SOURCE_SCHEMA, PACKAGED_SCHEMA, 'input-schema.json');
}

/** Absolute path to references/input-schema-v2.json (format 2.0). */
export function inputSchemaV2Path() {
  return resolveWithFallback(SOURCE_SCHEMA_V2, PACKAGED_SCHEMA_V2, 'input-schema-v2.json');
}

/** Absolute path to references/prompt-template.md. */
export function promptTemplatePath() {
  return resolveWithFallback(SOURCE_PROMPT, PACKAGED_PROMPT, 'prompt-template.md');
}

/** Absolute path to references/decision-core-schema.json. */
export function decisionCoreSchemaPath() {
  return resolveWithFallback(SOURCE_DECISION, PACKAGED_DECISION, 'decision-core-schema.json');
}

/** Absolute path to references/ontology.jsonld. */
export function ontologyPath() {
  return resolveWithFallback(SOURCE_ONTOLOGY, PACKAGED_ONTOLOGY, 'ontology.jsonld');
}

/** Absolute path to references/rule-profile-schema.json. */
export function ruleProfileSchemaPath() {
  return resolveWithFallback(SOURCE_PROFILE_SCHEMA, PACKAGED_PROFILE_SCHEMA, 'rule-profile-schema.json');
}

/** Absolute path to references/view-schema.json. */
export function viewSchemaPath() {
  return resolveWithFallback(SOURCE_VIEW_SCHEMA, PACKAGED_VIEW_SCHEMA, 'view-schema.json');
}

/** Absolute path to references/catalog-schema.json. */
export function catalogSchemaPath() {
  return resolveWithFallback(SOURCE_CATALOG_SCHEMA, PACKAGED_CATALOG_SCHEMA, 'catalog-schema.json');
}

/** Absolute path to references/naming-schema.json. */
export function namingSchemaPath() {
  return resolveWithFallback(SOURCE_NAMING_SCHEMA, PACKAGED_NAMING_SCHEMA, 'naming-schema.json');
}

/** Absolute path to references/naming/en.json. */
export function namingEnPath() {
  return resolveWithFallback(SOURCE_NAMING_EN, PACKAGED_NAMING_EN, 'naming/en.json');
}

/** Absolute path to references/naming/de.json. */
export function namingDePath() {
  return resolveWithFallback(SOURCE_NAMING_DE, PACKAGED_NAMING_DE, 'naming/de.json');
}

/** Absolute path to references/schemes/demi-scheme.json. */
export function demiSchemePath() {
  return resolveWithFallback(SOURCE_DEMI_SCHEME, PACKAGED_DEMI_SCHEME, 'demi-scheme.json');
}

/** Absolute path to references/schemes/raci-scheme.json. */
export function raciSchemePath() {
  return resolveWithFallback(SOURCE_RACI_SCHEME, PACKAGED_RACI_SCHEME, 'raci-scheme.json');
}

/**
 * The directory `name` beside scripts/ as seen from a module in `moduleDir` (a direct subdirectory
 * of scripts/), or null. The parent of `moduleDir` must BE the repository's scripts/ before its
 * sibling counts; in an installed package `../../<name>` would be some other package's directory.
 */
function checkoutSiblingDir(moduleDir, name) {
  const packageDir = dirname(moduleDir);
  const repoRoot = dirname(packageDir);
  const dir = join(repoRoot, name);
  try {
    if (realpathSync(join(repoRoot, 'scripts')) !== realpathSync(packageDir)) return null;
    return statSync(dir).isDirectory() ? dir : null;
  } catch {
    return null;
  }
}

/**
 * The repository's rules/ directory as seen from a module in `moduleDir` (a direct subdirectory of
 * scripts/), or null when there is none. Rule profiles are not shipped in the npm package, so there
 * is no packaged fallback: in an installed package `../../rules` would be node_modules/rules — some
 * other package's directory — which is why the parent of `moduleDir` must BE the repository's
 * scripts/ directory before its sibling rules/ counts. Takes the directory as a parameter so both
 * layouts can be tested; `rulesDirPath()` is the call for this checkout.
 */
export function rulesDirFor(moduleDir) {
  return checkoutSiblingDir(moduleDir, 'rules');
}

/** Absolute path to the repository's rules/ directory, or null outside a repository checkout. */
export function rulesDirPath() {
  return rulesDirFor(__dirname);
}

/**
 * The repository's views/ directory as seen from a module in `moduleDir`, or null when there is
 * none. Same rule as `rulesDirFor`: views are not shipped in the npm package, so only a checkout
 * or an unpacked skill bundle (build-skill.mjs ships views/ beside scripts/; in both the parent of
 * `moduleDir` IS scripts/) has one.
 */
export function viewsDirFor(moduleDir) {
  return checkoutSiblingDir(moduleDir, 'views');
}

/** Absolute path to the repository's views/ directory, or null outside a repository checkout. */
export function viewsDirPath() {
  return viewsDirFor(__dirname);
}

/** Absolute path to references/rule-schema.json. */
export function ruleSchemaPath() {
  return resolveWithFallback(SOURCE_RULE_SCHEMA, PACKAGED_RULE_SCHEMA, 'rule-schema.json');
}

/** Absolute path to references/ruleset-schema.json. */
export function rulesetSchemaPath() {
  return resolveWithFallback(SOURCE_RULESET_SCHEMA, PACKAGED_RULESET_SCHEMA, 'ruleset-schema.json');
}

/** Absolute path to references/langpack-schema.json. */
export function langpackSchemaPath() {
  return resolveWithFallback(SOURCE_LANGPACK_SCHEMA, PACKAGED_LANGPACK_SCHEMA, 'langpack-schema.json');
}

/** Absolute path to the folder references/rulesets/. */
export function rulesetsDirPath() {
  return dirname(dirname(resolveWithFallback(SOURCE_RULESETS_ANCHOR, PACKAGED_RULESETS_ANCHOR, 'rulesets/generator-bpmn/set.json')));
}
