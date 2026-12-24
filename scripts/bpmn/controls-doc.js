/**
 * The control overview of the process document (`--doc`): a table of the approval steps that state a
 * `risk`, with what each secures and who performs it, determined as rule K01 does (controls.js).
 *
 * Every text comes from the model: each is cut, put on one line and escaped as a table cell, and rows
 * and listed names are limited, with what is beyond counted.
 */
import { controlledApprovals, roleLabels } from './controls.js';
import { cell as tableCell } from './tables.js';
import { boundText } from '../shared/safe-text.js';

/** `steps`: names in one cell. */
export const OVERVIEW_LIMITS = Object.freeze({ rows: 500, steps: 50, name: 200, text: 500 });

const NONE = '–';
const UNKNOWN = 'nicht bestimmbar';

const cell = (text, max) => tableCell(boundText(String(text).replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim(), max));

/** The distinct or repeated `names` in one cell; `complete` false when there are more that nobody can name. */
function listCell(names, complete) {
  if (!names.length) return UNKNOWN;
  const beyond = names.length - OVERVIEW_LIMITS.steps;
  const parts = names.slice(0, OVERVIEW_LIMITS.steps).map((name) => cell(name, OVERVIEW_LIMITS.name));
  if (beyond > 0) parts.push(`${beyond} weitere`);
  if (!complete) parts.push(`weitere ${UNKNOWN}`);
  return parts.join(', ');
}

const hasRisk = ({ node }) => typeof node.control.risk === 'string' && node.control.risk.trim() !== '';

/**
 * The lines of the overview, `[]` when no approval step states a risk.
 * @param {object} lc - the model the document is about
 * @param {object|null} controls - `controlContextOf` or `wholeModelContext`; null: lanes name the performers
 */
export function controlOverviewLines(lc, controls = null) {
  const { approvals } = controlledApprovals(lc, controls, hasRisk);
  const rows = [];
  let total = 0;
  for (const { approval, steps, reasons } of approvals) {
    if (++total > OVERVIEW_LIMITS.rows) continue;
    const { name, id, control } = approval.node;
    const roles = new Set(steps.map((s) => s.role).filter((role) => role !== null));
    const labels = roleLabels(approval.role === null ? roles : [...roles, approval.role]);
    const performers = new Set([...roles].map((role) => labels.get(role)));
    rows.push([
      cell(name || id, OVERVIEW_LIMITS.name),
      cell(control.risk, OVERVIEW_LIMITS.text),
      listCell(steps.map((s) => s.node.name || s.node.id), !reasons.length),
      listCell([...performers], !reasons.length && steps.every((s) => s.role !== null)),
      approval.role === null ? UNKNOWN : cell(labels.get(approval.role), OVERVIEW_LIMITS.name),
      control.compensatingControl ? cell(control.compensatingControl, OVERVIEW_LIMITS.text) : NONE,
    ]);
  }
  if (!rows.length) return [];
  return [
    '', '## Kontrollübersicht', '',
    '| Kontrolle | Risiko | abgesicherte Schritte | Durchführende | Freigeber | Ausgleichskontrolle |',
    '|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.join(' | ')} |`),
    ...(total > rows.length ? ['', `… und ${total - rows.length} weitere Kontrollen.`] : []),
  ];
}
