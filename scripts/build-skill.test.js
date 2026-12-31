import { describe, test, expect } from '@jest/globals';
import path from 'path';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, copyFileSync, symlinkSync, realpathSync } from 'fs';
import { tmpdir } from 'os';
import { fileURLToPath, pathToFileURL } from 'url';
import { execFileSync } from 'child_process';
import {
  hasSegment, includeScriptFile, includeReferenceFile,
  collectIncludes, SKILL_ASSET_FILES, SKILL_ROOT_FILES, skillEntryPoints, relativeImports, reachableModules,
  NOT_SKILL_CLIS, viewFiles,
} from './build-skill.mjs';

// The skill bundle's exclusions must hold on Windows too: a substring test for '/node_modules/'
// never matches a backslash-separated path, and the bundle then carried all of node_modules.
// Paths are built with path.win32 / path.posix explicitly, so the test means the same thing on
// every platform it runs on.
describe('build-skill — path-segment exclusions are platform-independent', () => {
  const win = (...p) => path.win32.join(...p);
  const posix = (...p) => path.posix.join(...p);

  test('hasSegment matches a whole segment with either separator', () => {
    expect(hasSegment(win('C:\\repo', 'scripts', 'node_modules', 'elkjs', 'x.js'), 'node_modules')).toBe(true);
    expect(hasSegment(posix('/repo', 'scripts', 'node_modules', 'elkjs', 'x.js'), 'node_modules')).toBe(true);
    expect(hasSegment('scripts\\agents/chat.js', 'agents')).toBe(true);
  });

  test('hasSegment does not match a part of a segment', () => {
    expect(hasSegment(win('scripts', 'agents-old', 'x.js'), 'agents')).toBe(false);
    expect(hasSegment(win('scripts', 'bpmn', 'my_node_modules.js'), 'node_modules')).toBe(false);
  });

  test('the substring check this replaces fails on a Windows path', () => {
    const p = win('C:\\repo', 'scripts', 'node_modules', 'elkjs', 'x.js');
    expect(p.includes('/node_modules/')).toBe(false);
  });

  for (const [label, join] of [['win32', win], ['posix', posix]]) {
    test(`script filter (${label}) excludes node_modules, agents, robustness and tests`, () => {
      expect(includeScriptFile(join('node_modules', 'elkjs', 'lib', 'elk.js'), 'elk.js')).toBe(false);
      expect(includeScriptFile(join('agents', 'chat.js'), 'chat.js')).toBe(false);
      expect(includeScriptFile(join('robustness', 'cli.js'), 'cli.js')).toBe(false);
      expect(includeScriptFile(join('bpmn', 'rules.test.js'), 'rules.test.js')).toBe(false);
      expect(includeScriptFile(join('bpmn', 'pipeline.js'), 'pipeline.js')).toBe(true);
      expect(includeScriptFile('config.json', 'config.json')).toBe(true);
      expect(includeScriptFile('build-skill.mjs', 'build-skill.mjs')).toBe(false);
    });

    test(`reference filter (${label}) excludes omg-spec and review-set`, () => {
      expect(includeReferenceFile(join('omg-spec', 'BPMN20.cmof.md'), 'BPMN20.cmof.md')).toBe(false);
      expect(includeReferenceFile(join('review-set', 'a.json'), 'a.json')).toBe(false);
      expect(includeReferenceFile('ontology.jsonld', 'ontology.jsonld')).toBe(true);
      expect(includeReferenceFile('input-schema.json', 'input-schema.json')).toBe(true);
    });
  }
});

// The bundle must be able to import its own entry points. The earlier rule (every .js except
// agents/ and robustness/) shipped orchestrator.js, http-server.js and mcp-bpmn-server.js,
// which all import agents/, so three bundled scripts failed at import.
describe('build-skill — the bundle is closed under its own imports', () => {
  const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = collectIncludes(repoRoot);
  const bundled = new Set(files);

  // SKILL.md keeps only the core commands; the rest moved into the reference files it links to
  // (progressive disclosure). Discovery reads both, so every CLI documented anywhere in the
  // bundle's instructions ships.
  const instructionTexts = ['SKILL.md', ...files.filter(f => f.startsWith('references/') && f.endsWith('.md'))]
    .map(f => readFileSync(path.join(repoRoot, f), 'utf8'));

  test('every CLI SKILL.md or a bundled reference file tells the skill to run is bundled', () => {
    const entries = skillEntryPoints(...instructionTexts);
    expect(entries).toEqual(expect.arrayContaining([
      'bpmn/pipeline.js', 'bpmn/import.js', 'bpmn/redesign-cli.js',
      'dmn/pipeline.js', 'dmn/import.js', 'scenarios/pipeline.js',
    ]));
    for (const e of entries) expect(bundled).toContain(`scripts/${e}`);
  });

  test('the server CLIs the reference files document are named as not run by the skill, never bundled', () => {
    expect([...NOT_SKILL_CLIS].sort()).toEqual(['http-server.js', 'mcp-bpmn-server.js']);
    for (const e of NOT_SKILL_CLIS) expect(bundled).not.toContain(`scripts/${e}`);
  });

  test('skillEntryPoints reads several texts, drops a scripts/ prefix and the server CLIs', () => {
    expect(skillEntryPoints('run `node bpmn/pipeline.js a b`', 'or `node scripts/dmn/import.js x`',
      'start `node scripts/http-server.js` and `node mcp-bpmn-server.js`', 'again `node bpmn/pipeline.js`'))
      .toEqual(['bpmn/pipeline.js', 'dmn/import.js']);
  });

  test('every module a bundled module imports is bundled too', () => {
    const missing = [];
    for (const f of files.filter(f => f.endsWith('.js'))) {
      const src = readFileSync(path.join(repoRoot, f), 'utf8');
      for (const spec of relativeImports(src)) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(f), spec));
        if (!bundled.has(target)) missing.push(`${f} -> ${target}`);
      }
    }
    expect(missing).toEqual([]);
  });

  test('the bundle contains every module reachable from the bundled entry points', () => {
    const entries = files.filter(f => f.startsWith('scripts/') && f.endsWith('.js'))
      .map(f => f.slice('scripts/'.length));
    for (const m of reachableModules(path.join(repoRoot, 'scripts'), entries)) {
      expect(bundled).toContain(`scripts/${m}`);
    }
  });

  test('the runtime-read files ship; the agent-dependent servers and agents/ do not', () => {
    for (const f of ['scripts/config.json', 'scripts/package.json',
      'references/input-schema.json', 'references/ontology.jsonld', 'references/prompt-template.md']) {
      expect(bundled).toContain(f);
    }
    for (const f of ['scripts/orchestrator.js', 'scripts/http-server.js', 'scripts/mcp-bpmn-server.js']) {
      expect(bundled).not.toContain(f);
    }
    expect(files.filter(f => hasSegment(f, 'agents') || hasSegment(f, 'robustness') || f.endsWith('.test.js')))
      .toEqual([]);
  });

  test('relativeImports sees static, re-export and literal dynamic imports, not bare specifiers', () => {
    const src = "import a from './a.js';\nimport { b } from '../b.js';\nexport { c } from './c.js';\n" +
      "const d = await import('./d.js');\nimport e from 'elkjs';\nimport f from 'node:fs';";
    expect(relativeImports(src).sort()).toEqual(['../b.js', './a.js', './c.js', './d.js']);
  });

  // The asset stubs keep the asset check out of the way of the tests below.
  const fakeRepo = (entrySrc, extra = {}) => {
    const root = mkdtempSync(path.join(tmpdir(), 'skill-'));
    mkdirSync(path.join(root, 'scripts', 'agents'), { recursive: true });
    mkdirSync(path.join(root, 'references'));
    writeFileSync(path.join(root, 'SKILL.md'), 'Run `node entry.js in out`.');
    writeFileSync(path.join(root, 'scripts', 'entry.js'), entrySrc);
    for (const [rel, src] of Object.entries(extra)) writeFileSync(path.join(root, 'scripts', rel), src);
    mkdirSync(path.join(root, 'scripts', 'fonts'));
    for (const a of SKILL_ASSET_FILES) writeFileSync(path.join(root, 'scripts', a), 'asset');
    for (const f of SKILL_ROOT_FILES) writeFileSync(path.join(root, f), 'root file');
    return root;
  };

  test('an entry point that reaches an excluded module aborts the build', () => {
    const root = fakeRepo("import { x } from './agents/x.js';\n", { 'agents/x.js': 'export const x = 1;\n' });
    expect(() => collectIncludes(root)).toThrow(/agents\/x\.js/);
  });

  test('a CLI named only in a reference file becomes an entry point', () => {
    const root = fakeRepo("export const e = 1;\n", { 'other.js': "import { y } from './dep.js';\n", 'dep.js': 'export const y = 1;\n' });
    writeFileSync(path.join(root, 'references', 'guide.md'), 'Run `node other.js in out`.');
    expect(collectIncludes(root)).toEqual(expect.arrayContaining(
      ['scripts/entry.js', 'scripts/other.js', 'scripts/dep.js', 'references/guide.md']));
  });

  test('an import of a file that does not exist aborts the build', () => {
    const root = fakeRepo("import { y } from './gone.js';\n");
    expect(() => collectIncludes(root)).toThrow(/gone\.js is imported but does not exist/);
  });
});

describe('build-skill — the naming data and modules ship', () => {
  const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  test('collectIncludes lists the naming schema, both data files and the six modules', () => {
    const files = collectIncludes(repoRoot);
    for (const f of [
      'references/naming-schema.json', 'references/naming/de.json', 'references/naming/en.json',
      ...['index', 'lexicon', 'tokens', 'verb-first', 'verb-last', 'markers'].map(m => `scripts/bpmn/naming/${m}.js`),
    ]) expect(files).toContain(f);
  });
});

describe('build-skill — the rule register ships', () => {
  test('collectIncludes lists the three schemas, the layers and the rule files of every set', () => {
    const files = collectIncludes(path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
    expect(files).toEqual(expect.arrayContaining([
      'references/rule-schema.json', 'references/ruleset-schema.json', 'references/langpack-schema.json', 'references/rulesets/layers.json',
      'references/rulesets/generator-bpmn/set.json', 'references/rulesets/generator-bpmn/rules/P01.json',
      'references/rulesets/generator-dmn/rules/B06.json', 'references/rulesets/generator-cross/rules/SC03.json',
      'scripts/shared/rule-register.js',
    ]));
  });
});

describe('build-skill — the PNG font ships', () => {
  const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

  test('collectIncludes lists the font and its licence', () => {
    const files = collectIncludes(repoRoot);
    expect(files).toContain('scripts/fonts/Arimo-Regular.ttf');
    expect(files).toContain('scripts/fonts/OFL.txt');
    expect(files).toContain('scripts/THIRD_PARTY_NOTICES.md');
  });

  test('no bundled path contains a zip wildcard character', () => {
    // Info-ZIP `zip` expands [ ] * ? itself, so such a name would silently match other files.
    for (const f of collectIncludes(repoRoot)) expect(f).toMatch(/^[^[\]*?]+$/);
  });

  test('a missing asset aborts the build', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'skill-'));
    mkdirSync(path.join(root, 'scripts'));
    mkdirSync(path.join(root, 'references'));
    writeFileSync(path.join(root, 'SKILL.md'), 'Run `node entry.js in out`.');
    writeFileSync(path.join(root, 'scripts', 'entry.js'), 'export const e = 1;\n');
    expect(() => collectIncludes(root)).toThrow(
      'build-skill: fonts/Arimo-Regular.ttf is listed in SKILL_ASSET_FILES but does not exist');
  });
});

// The skill runs `--view=<name>` commands (SKILL.md, references/cli.md). A name resolves from
// views/ beside scripts/ (resource-paths.js `viewsDirPath`); the bundle once shipped no views/, so
// every such command failed in it with "named views need a repository checkout".
describe('build-skill — every view the instructions name ships and resolves in the bundle', () => {
  const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = collectIncludes(repoRoot);
  const bundled = new Set(files);
  const instructionFiles = ['SKILL.md', ...files.filter(f => f.startsWith('references/') && f.endsWith('.md'))];
  // `--view=rollen` or `--view rollen`; `--view=<name|path>` and `--view <path>` are placeholders,
  // and a value with a dot or a slash is a file, not a name.
  const VIEW_NAME_RE = /--view[= ]([a-z0-9][a-z0-9-]*)(?![\w./-])/g;
  const named = [...new Set(instructionFiles.flatMap(f =>
    [...readFileSync(path.join(repoRoot, f), 'utf8').matchAll(VIEW_NAME_RE)].map(m => m[1])))].sort();

  test('the instructions name views (the scan finds them)', () => {
    expect(named).toEqual(expect.arrayContaining(['explicit-joins', 'rollen', 'organigramm', 'systeme']));
  });

  test('every named view is in the bundle', () => {
    for (const name of named) expect(bundled).toContain(`views/${name}-view.json`);
  });

  test('every view file of the repository ships, and nothing else from views/', () => {
    const shipped = files.filter(f => f.startsWith('views/'));
    expect(shipped).toEqual(viewFiles(path.join(repoRoot, 'views')).map(n => `views/${n}`));
    expect(shipped.length).toBeGreaterThan(0);
  });

  test('every named view loads by name from an unpacked copy of the bundle', () => {
    const dest = realpathSync(mkdtempSync(path.join(tmpdir(), 'skill-bundle-')));
    for (const f of files) {
      mkdirSync(path.dirname(path.join(dest, f)), { recursive: true });
      copyFileSync(path.join(repoRoot, f), path.join(dest, f));
    }
    // `npm install` inside the unpacked scripts/ (README); a link to this checkout's is enough here.
    symlinkSync(path.join(repoRoot, 'scripts', 'node_modules'), path.join(dest, 'scripts', 'node_modules'), 'dir');
    const viewModule = pathToFileURL(path.join(dest, 'scripts', 'shared', 'view.js')).href;
    const pathsModule = pathToFileURL(path.join(dest, 'scripts', 'shared', 'resource-paths.js')).href;
    const script = `
      const { loadNamedView } = await import(${JSON.stringify(viewModule)});
      const { viewsDirPath } = await import(${JSON.stringify(pathsModule)});
      const names = ${JSON.stringify(named)};
      console.log(JSON.stringify({ dir: viewsDirPath(), views: names.map(n => loadNamedView(n).view) }));`;
    const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script],
      { cwd: dest, encoding: 'utf8' }));
    expect(out.dir).toBe(path.join(dest, 'views'));
    expect(out.views).toEqual(named);
  });
});

describe('build-skill — the licence ships', () => {
  const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

  test('collectIncludes lists LICENSE at the bundle root', () => {
    expect(SKILL_ROOT_FILES).toEqual(['LICENSE']);
    expect(collectIncludes(repoRoot)).toContain('LICENSE');
  });

  test('a missing root file aborts the build', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'skill-'));
    mkdirSync(path.join(root, 'scripts', 'fonts'), { recursive: true });
    mkdirSync(path.join(root, 'references'));
    writeFileSync(path.join(root, 'SKILL.md'), 'Run `node entry.js in out`.');
    writeFileSync(path.join(root, 'scripts', 'entry.js'), 'export const e = 1;\n');
    for (const a of SKILL_ASSET_FILES) writeFileSync(path.join(root, 'scripts', a), 'asset');
    expect(() => collectIncludes(root)).toThrow(
      'build-skill: LICENSE is listed in SKILL_ROOT_FILES but does not exist');
  });
});

// The npm package: LICENSE sits at the repository root, outside the package, so prepack copies it
// in (like references/) and postpack removes the copy. The two SLM dev scripts match `*.js` but no
// shipped module imports them, so `files` leaves them out. Verified against `npm pack --dry-run`.
describe('release assets — the npm package', () => {
  const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
  const pkg = JSON.parse(readFileSync(path.join(scriptsDir, 'package.json'), 'utf8'));
  const DEV_SCRIPTS = ['evaluate-slm.js', 'prepare-training-data.js'];

  test('LICENSE is listed, copied by prepack and removed by postpack', () => {
    expect(pkg.files).toContain('LICENSE');
    expect(readFileSync(path.join(scriptsDir, 'prepack-copy-references.mjs'), 'utf8'))
      .toMatch(/copyFileSync\(join\(__dirname, '\.\.', 'LICENSE'\), join\(__dirname, 'LICENSE'\)\)/);
    expect(readFileSync(path.join(scriptsDir, 'postpack-clean-references.mjs'), 'utf8'))
      .toMatch(/rmSync\(join\(__dirname, 'LICENSE'\)/);
  });

  test('the SLM dev scripts are excluded, and no packed module imports them', () => {
    for (const f of DEV_SCRIPTS) expect(pkg.files).toContain(`!${f}`);
    const entries = Object.values(pkg.exports).filter(e => e.endsWith('.js'))
      .concat(['http-server.js', 'mcp-bpmn-server.js']);
    const reached = reachableModules(scriptsDir, entries);
    for (const f of DEV_SCRIPTS) expect(reached).not.toContain(f);
  });
});
