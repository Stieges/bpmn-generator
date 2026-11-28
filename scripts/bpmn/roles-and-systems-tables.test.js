/**
 * Section 8 of `docs/roles-and-systems.md` (responsibility matrix and data access table) is true: the
 * `text` block after the marker `<!-- tables-output -->` equals the Markdown the library builds for the
 * quick start of section 6 (catalogue and model read from the guide), and the command shown in the
 * section is a real CLI call whose `.tables.md` equals that block.
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'fs';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { tmpdir } from 'os';
import path from 'path';
import { buildTables, formatTablesMarkdown } from './tables.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GUIDE_TEXT = readFileSync(path.join(__dirname, '..', '..', 'docs', 'roles-and-systems.md'), 'utf8');
const PIPELINE = path.join(__dirname, 'pipeline.js');

const snippets = Object.fromEntries(
  [...GUIDE_TEXT.matchAll(/<!-- quickstart: ([\w.-]+) -->\n```(?:jsonc|bash)\n([\s\S]*?)```/g)].map((m) => [m[1], m[2]]),
);
const model = JSON.parse(snippets['quickstart.json']);
const catalog = JSON.parse(snippets['catalog.json']);
const shown = /<!-- tables-output -->\n```text\n([\s\S]*?)```/.exec(GUIDE_TEXT)?.[1];
const command = /```bash\n(node bpmn\/pipeline\.js [^\n]*--tables[^\n]*)\n```/.exec(GUIDE_TEXT)?.[1];

const EXPECTED = `# Collaboration

## Order handling

### Responsibility matrix (by role)

| Step | Case worker | Team lead | Accountant |
|---|---|---|---|
| Order received | D |  |  |
| Check order | D |  |  |
| Approve order |  | D |  |
| Pay invoice |  |  | D |
| Archive order |  |  |  |

Scheme demi: D = Durchführung, E = Ergebnisverantwortung, M = Mitarbeit, I = Information

### Data access

| Step | Order | Invoice | Order register |
|---|---|---|---|
| Check order | R |  | W |
| Pay invoice | ? | R |  |

- Order: data object, business
- Invoice: data object
- Order register: data store, technical

R = read, W = write, ? = access not recorded
`;

describe('docs/roles-and-systems.md section 8: the tables', () => {
  const { tables, errors } = buildTables(model, { catalog });

  test('the quick start builds the tables with the measured facts', () => {
    expect(errors).toEqual([]);
    expect(tables.title).toBe('Collaboration');
    expect(tables.processes.map((p) => p.name)).toEqual(['Order handling']);
    const [p] = tables.processes;
    expect(p.matrix.rows.map((r) => r.id)).toEqual(['start', 'check', 'approve', 'pay', 'archive']);
    expect(p.matrix.columns.map((c) => c.name)).toEqual(['Case worker', 'Team lead', 'Accountant']);
    expect(p.matrix.rows.find((r) => r.id === 'archive').cells).toEqual([[], [], []]);
    expect(p.dataAccess.columns.map((c) => c.name)).toEqual(['Order', 'Invoice', 'Order register']);
    expect(p.dataAccess.rows.map((r) => [r.id, r.cells])).toEqual([
      ['check', [['read'], [], ['write']]],
      ['pay', [['unrecorded'], ['read'], []]],
    ]);
    expect(formatTablesMarkdown(tables)).toBe(EXPECTED);
  });

  test('by unit: Purchasing and the unit placeholder last', () => {
    const unit = buildTables(model, { catalog, by: 'unit' }).tables;
    expect(unit.processes[0].matrix.columns.map((c) => c.name)).toEqual(['Purchasing', '(Einheit nicht erhoben)']);
    expect(unit.processes[0].matrix.rows.map((r) => r.cells)).toEqual([[['D'], []], [['D'], []], [['D'], []], [[], ['D']], [[], []]]);
  });

  test('the guide shows exactly that output', () => {
    expect(shown).toBe(EXPECTED);
    expect(shown).toBe(formatTablesMarkdown(tables));
  });

  test('the command of the guide writes that file', () => {
    expect(command).toBeDefined();
    expect(command).toContain('--tables');
    const root = mkdtempSync(path.join(tmpdir(), 'tables-guide-'));
    try {
      const cwd = path.join(root, 'scripts');
      mkdirSync(cwd);
      writeFileSync(path.join(root, 'catalog.json'), JSON.stringify(catalog));
      writeFileSync(path.join(root, 'quickstart.json'), JSON.stringify(model));
      const args = command.slice('node bpmn/pipeline.js '.length).split(/\s+/);
      const run = spawnSync(process.execPath, [PIPELINE, ...args], { cwd, encoding: 'utf8' });
      expect(run.status).toBe(0);
      expect(readFileSync(path.join(root, args[1].replace(/^\.\.\//, '') + '.tables.md'), 'utf8')).toBe(shown);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
