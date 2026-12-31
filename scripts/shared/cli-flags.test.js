import { describe, test, expect } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitArgs, wantsHelp, unknownFlag, nearestFlag, unknownFlagMessage, UNKNOWN_FLAG_EXIT } from './cli-flags.js';

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(SCRIPTS, '..');
const FIXTURES = join(ROOT, 'tests', 'fixtures');

describe('the flag check', () => {
  test('-h and --help anywhere ask for the usage; -h inside another token does not', () => {
    expect(wantsHelp(['in.json', 'out', '--help'])).toBe(true);
    expect(wantsHelp(['-h'])).toBe(true);
    expect(wantsHelp(['in.json', '--helpful', '-hx'])).toBe(false);
  });

  test('the first --token outside the known flags and prefixes is unknown', () => {
    const spec = { known: ['--strict', '--doc'], prefixes: ['--tables='] };
    expect(unknownFlag(['in.json', 'out', '--strict', '--tables=unit'], spec)).toBe(null);
    expect(unknownFlag(['in.json', '--strcit', '--x'], spec)).toBe('--strcit');
    // A single dash is a path (`-` is standard input), not a flag.
    expect(unknownFlag(['-', 'out'], spec)).toBe(null);
  });

  test('a bare -- ends the options: what follows is a file name, never a flag or a help request', () => {
    expect(splitArgs(['in.json', '--strict'])).toEqual({ args: ['in.json', '--strict'], files: [] });
    expect(splitArgs(['--strict', '--', '--odd.json', '--'])).toEqual({ args: ['--strict'], files: ['--odd.json', '--'] });
    const spec = { known: ['--strict'] };
    expect(unknownFlag(['in.json', '--strict', '--'], spec)).toBe(null);
    expect(unknownFlag(['--', '--strcit'], spec)).toBe(null);
    expect(unknownFlag(['--strcit', '--', 'in.json'], spec)).toBe('--strcit');
    expect(wantsHelp(['--', '--help'])).toBe(false);
    expect(wantsHelp(['-h', '--', 'in.json'])).toBe(true);
  });

  test('the nearest flag allows a swap, a missing or an extra letter, and a misspelt name before =', () => {
    const known = ['--strict', '--doc', '--dot', '--decisions', '--view', '--mode=soll', '--mode=optimize'];
    expect(nearestFlag('--strcit', known)).toBe('--strict');
    expect(nearestFlag('--stric', known)).toBe('--strict');
    expect(nearestFlag('--decision', known)).toBe('--decisions');
    expect(nearestFlag('--veiw=rollen', known)).toBe('--view');
    expect(nearestFlag('--mode=sol', known)).toBe('--mode=soll');
    expect(nearestFlag('--mode=optimise', known)).toBe('--mode=optimize');
  });

  test('nothing is suggested when no flag is close', () => {
    expect(nearestFlag('--zzz', ['--strict', '--doc'])).toBe(null);
    expect(nearestFlag('--x', ['--doc', '--dot'])).toBe(null);
    expect(unknownFlagMessage('--zzz', ['--strict'])).toBe('unknown flag --zzz');
    expect(unknownFlagMessage('--strcit', ['--strict'])).toBe('unknown flag --strcit; did you mean --strict?');
  });
});

// The four CLIs that share the check, each with a valid input and a flag of its own to misspell.
const CLIS = [
  { cli: 'bpmn/pipeline.js', input: join(FIXTURES, 'simple-approval.json'), typo: '--strcit', near: '--strict' },
  { cli: 'dmn/pipeline.js', input: join(FIXTURES, 'dmn', 'discount-decision.json'), typo: '--best-practise', near: '--best-practice' },
  { cli: 'dmn/import.js', input: join(FIXTURES, 'dmn', 'discount-decision.expected.dmn'), typo: '--stric', near: '--strict' },
  { cli: 'scenarios/pipeline.js', input: join(FIXTURES, 'simple-approval.json'), typo: '--decision=x.json', near: '--decisions' },
];

const run = (cli, args, cwd = SCRIPTS) => spawnSync(process.execPath, [join(SCRIPTS, cli), ...args], { cwd, encoding: 'utf8', timeout: 60_000 });

describe.each(CLIS)('$cli on the command line', ({ cli, input, typo, near }) => {
  test('-h and --help print the usage on stdout and exit 0, even beside an input; nothing is written', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-flags-'));
    try {
      for (const args of [['--help'], ['-h'], [input, join(dir, 'out'), '--strict', '--help']]) {
        const r = run(cli, args);
        expect(r.status).toBe(0);
        expect(r.stdout).toMatch(/^Usage: node \w+\.js .*\[-h \| --help\]\n$/);
        expect(r.stderr).toBe('');
      }
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`a misspelt flag (${typo}) stops the run with exit ${UNKNOWN_FLAG_EXIT}, names it and ${near}, and writes nothing`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-flags-'));
    try {
      const r = run(cli, [input, join(dir, 'out'), typo]);
      expect(r.status).toBe(UNKNOWN_FLAG_EXIT);
      expect(r.stderr).toContain(`✗ unknown flag ${typo}; did you mean ${near}?`);
      expect(r.stderr).toMatch(/Usage: node /);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a bare -- ends the options: at the end it is dropped, and a name after it that starts with -- is the output', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-flags-'));
    try {
      const trailing = run(cli, [input, join(dir, 'out'), '--']);
      expect(trailing.stderr).not.toMatch(/unknown flag/);
      expect(trailing.status).toBe(0);
      expect(readdirSync(dir).some(f => f.startsWith('out'))).toBe(true);
      // Relative to the working directory, so the output name itself starts with `--`.
      const named = run(cli, ['--', input, '--strcit'], dir);
      expect(named.stderr).not.toMatch(/unknown flag/);
      expect(named.status).toBe(0);
      expect(readdirSync(dir).some(f => f.startsWith('--strcit'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('without an input the usage still goes to stderr with exit 1', () => {
    const r = run(cli, []);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^Usage: node /);
  });
});

// Every flag the documentation writes after one of these commands must stay known: collected from
// the inline code and code blocks of README.md, SKILL.md, CLAUDE.md, CONTRIBUTING.md, references/*.md and docs/ (with its
// subfolders), synopsis lines included, plus every flag the BPMN pipeline section of references/cli.md names, and given to the
// CLI at once without an input. A known set ends in the usage error (exit 1); one unknown flag would end in exit 2.
const markdownUnder = (dir) => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap(e => (
  e.isDirectory() ? markdownUnder(join(dir, e.name)) : e.name.endsWith('.md') ? [join(dir, e.name)] : []));
const DOC_FILES = ['README.md', 'SKILL.md', 'CLAUDE.md', 'CONTRIBUTING.md',
  ...readdirSync(join(ROOT, 'references')).filter(f => f.endsWith('.md')).map(f => join('references', f)),
  ...markdownUnder('docs')];
const VALUE_FLAGS = new Set(['--decisions', '--view', '--catalog']);

/**
 * The flags one line or code span writes after `node <cli>`, up to the end of that command: a shell
 * pipe, `&&`, `;`, a comment or the end of the span. A placeholder such as `<input.json | ->` is no
 * pipe; it is blanked first, so the flags of a synopsis line after it are read too.
 */
function flagsAfterCommand(segment, cli) {
  const command = new RegExp(`\\bnode\\s+(?:\\S*/)?${cli.replace(/[./]/g, '\\$&')}\\b(.*)`);
  const m = segment.match(command);
  if (!m) return [];
  const rest = m[1].replace(/<[^>]*>/g, '<arg>').split(/\s\|\s|&&|;|\s#|`/)[0];
  return [...rest.matchAll(/--[a-z][a-z0-9-]*(=[^\s`]*)?/g)].map(([flag]) => flag);
}

function documentedFlags(cli) {
  const flags = new Set();
  for (const file of DOC_FILES) {
    const path = join(ROOT, file);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, 'utf8');
    const segments = [...text.matchAll(/`([^`\n]+)`/g)].map(m => m[1]).concat(text.split('\n'));
    for (const segment of segments) flagsAfterCommand(segment, cli).forEach(f => flags.add(f));
  }
  return flags;
}

test('a synopsis line is read past its <input | -> placeholder; a shell pipe still ends the command', () => {
  expect(flagsAfterCommand('node dmn/pipeline.js <input.json | -> [out] [--strict] [--doc]', 'dmn/pipeline.js')).toEqual(['--strict', '--doc']);
  expect(flagsAfterCommand('node scripts/dmn/import.js <input.dmn \\| -> [output.json] [--strict]', 'dmn/import.js')).toEqual(['--strict']);
  expect(flagsAfterCommand('node bpmn/pipeline.js a.json out --strict | jq . --doc', 'bpmn/pipeline.js')).toEqual(['--strict']);
  expect(flagsAfterCommand('node bpmn/pipeline.js a.json out --png && node x.js --doc', 'bpmn/pipeline.js')).toEqual(['--png']);
});

function cliTableFlags() {
  const text = readFileSync(join(ROOT, 'references', 'cli.md'), 'utf8');
  // The section without its paragraph on the orchestrator CLI, whose flags (`--text`) are its own.
  const section = text.slice(text.indexOf('## BPMN pipeline'), text.indexOf('## BPMN import'))
    .replace(/\nThe orchestrator CLI[\s\S]*?\n\n/, '\n');
  const flags = new Set();
  for (const [, span] of section.matchAll(/`(--[a-z][^`]*)`/g)) {
    if (span.includes('…')) continue;
    const flag = span.split(' ')[0].replace(/\\\|/g, '|');
    if (flag.startsWith('--tables=')) flag.slice('--tables='.length).split('|').forEach(v => flags.add(`--tables=${v}`));
    else flags.add(flag);
  }
  return flags;
}

describe('the documented flags stay known', () => {
  test.each(CLIS.map(c => c.cli))('%s', (cli) => {
    const flags = documentedFlags(cli);
    if (cli === 'bpmn/pipeline.js') {
      for (const f of cliTableFlags()) flags.add(f);
      // The fence must see the flags it guards, not an empty list.
      expect([...flags]).toEqual(expect.arrayContaining(['--strict', '--doc', '--tables', '--tables=unit', '--png', '--mode=soll', '--format=dot', '--drill-down', '--no-bend-rule']));
    }
    expect(flags.size).toBeGreaterThan(0);
    const args = [...flags].map(f => (VALUE_FLAGS.has(f) ? `${f}=x` : f));
    const r = run(cli, args);
    expect(r.stderr).not.toMatch(/unknown flag/);
    expect(r.status).toBe(1);
  });
});
