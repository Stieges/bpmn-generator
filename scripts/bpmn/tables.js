/**
 * The tables of a format 2.x model beside its diagram, read-only: the responsibility matrix (steps ×
 * actors at the level role or unit, each cell the assignment types of the scheme) and the data access
 * table (steps × data items, each cell read / write / not recorded).
 *
 * `buildTables` checks the model with `resolveFields` and then reads the checked input model (its
 * `assignments` and `dataAccess` as written, not the inherited lanes). It takes no view: hiding or
 * merging steps does not reach the tables. Rows follow `topologicalFlowOrder` per container, the
 * children of a subprocess directly after its row. Nothing is laid out and no XML is written.
 */

import { resolveFields, responsibilityNotes, unitKeyOf, isAutomaticStep, UNIT_UNKNOWN } from './model-v2.js';
import { modelFormat } from './schema-gate.js';
import { topologicalFlowOrder } from './topology.js';
import { isActivity, FLOW_NODE_TYPES } from './types.js';
import { CFG } from '../shared/utils.js';
import { boundText } from '../shared/safe-text.js';
import { escapeMarkdownCell } from '../dmn/table-text.js';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFlowNode = (n) => isPlainObject(n) && FLOW_NODE_TYPES.has(n.type);
/** The name of an entry; a missing, empty or whitespace-only name falls back to the id. */
const nameOf = (entry) => (typeof entry.name === 'string' && entry.name.trim() ? entry.name : entry.id);

/** The matrix levels, closed for now (a person or position level would come with positions). */
const MATRIX_LEVELS = ['role', 'unit'];
const ACCESS_ORDER = ['read', 'write', 'unrecorded'];

/** The matrix level in one shape: `'role'` (also for `undefined`) or `'unit'`; anything else throws. */
export function normalizeMatrixBy(by) {
  if (by === undefined) return 'role';
  if (MATRIX_LEVELS.includes(by)) return by;
  throw new TypeError(`unknown matrix level "${boundText(by, 64)}"; use "role" or "unit"`);
}

/** The modelled processes of a 2.x model: the document itself, or each pool with nodes (collapsed pools have none). */
function processesOf(model) {
  if (Array.isArray(model.pools)) {
    return model.pools.filter((p) => isPlainObject(p) && Array.isArray(p.nodes))
      .map((p) => ({ id: p.id, name: nameOf(p), container: p }));
  }
  return [{ id: model.id, name: nameOf(model), container: model }];
}

/**
 * The flow nodes of a process in row order: per container `topologicalFlowOrder`, children right after their parent.
 * Every node with `nodes` is entered, so the children of a collapsed subprocess get rows too.
 */
function orderedNodes(container) {
  const out = [];
  const walk = (holder, path) => {
    const nodes = Array.isArray(holder.nodes) ? holder.nodes.filter(isFlowNode) : [];
    for (const node of topologicalFlowOrder(nodes, Array.isArray(holder.edges) ? holder.edges : [])) {
      out.push({ node, path });
      if (Array.isArray(node.nodes)) walk(node, [...path, nameOf(node)]);
    }
  };
  walk(container, []);
  return out;
}

const rowHead = ({ node, path }) => ({ id: node.id, name: nameOf(node), type: node.type, path: [...path] });

function matrixOf(entries, resolved, by, typeRank) {
  const rows = entries.filter(({ node }) => isActivity(node.type) || (node.assignments ?? []).length > 0);
  const columnOf = (actorId) => (by === 'unit' ? unitKeyOf(resolved, actorId) : actorId);
  const used = new Set();
  for (const { node } of rows) for (const a of node.assignments ?? []) used.add(columnOf(a.actor));
  const rank = (id) => (id === UNIT_UNKNOWN ? Infinity : resolved.order.get(id));
  const ids = [...used].sort((a, b) => rank(a) - rank(b));
  const columns = ids.map((id) => (id === UNIT_UNKNOWN
    ? { id, name: CFG.laneFormation.unitUnknownName }
    : { id, name: nameOf(resolved.byId.get(id)) }));
  const at = new Map(ids.map((id, i) => [id, i]));
  return {
    columns,
    rows: rows.map((entry) => {
      const { node } = entry;
      const cells = ids.map(() => new Set());
      for (const a of node.assignments ?? []) cells[at.get(columnOf(a.actor))].add(a.type);
      const automatic = isAutomaticStep(node.type, node.assignments, resolved.performsType);
      const row = { ...rowHead(entry), automatic };
      // the system that performs an automatic step, when the model records one (C14 checked it)
      if (automatic && typeof node.system === 'string') row.system = { id: node.system, name: nameOf(resolved.systemById.get(node.system)) };
      row.cells = cells.map((s) => [...s].sort((x, y) => typeRank.get(x) - typeRank.get(y)));
      return row;
    }),
  };
}

function dataAccessOf(entries, resolved) {
  const rows = entries.filter(({ node }) => isActivity(node.type) && Array.isArray(node.dataAccess) && node.dataAccess.length > 0);
  if (rows.length === 0) return null;
  const used = new Set();
  for (const { node } of rows) for (const e of node.dataAccess) used.add(e.data);
  const ids = [...used].sort((a, b) => resolved.dataOrder.get(a) - resolved.dataOrder.get(b));
  const columns = ids.map((id) => {
    const item = resolved.dataById.get(id);
    const column = { id, name: nameOf(item) };
    for (const key of ['kind', 'layer', 'isCollection']) if (item[key] !== undefined) column[key] = item[key];
    return column;
  });
  const at = new Map(ids.map((id, i) => [id, i]));
  return {
    columns,
    rows: rows.map((entry) => {
      const cells = ids.map(() => new Set());
      for (const e of entry.node.dataAccess) cells[at.get(e.data)].add(e.access ?? 'unrecorded');
      return { ...rowHead(entry), cells: cells.map((s) => ACCESS_ORDER.filter((k) => s.has(k))) };
    }),
  };
}

/**
 * The responsibility matrix and the data access table of a 2.x model, per modelled process.
 * Returns `{ errors, tables }` (`tables.collaboration` tells the Markdown whether the processes are pools,
 * `tables.locale` the language of its words, from the model's `language`, see tablesLocaleOf): with resolve findings `{ errors, tables: null }`. A 1.x model and an
 * unknown level throw a TypeError. Neither argument is changed.
 *
 * Matrix rows: every activity at any depth, plus every event or gateway with an assignment. Columns:
 * the actors the rows name (level `role`), or their units by the unit-lane rule (level `unit`, the
 * unit placeholder last), in catalogue order. A cell lists the distinct assignment types in scheme
 * order. A matrix row also has `automatic`: true for an automatic step without performer (isAutomaticStep,
 * the steps of H03), then with `system: { id, name }` when the model records its system. Data rows: every activity with data access; columns the items they name, in catalogue order;
 * a cell lists `read`, `write`, `unrecorded` in that order. A process without data access has
 * `dataAccess: null`. `notes` holds the C09 lines of the scheme's count rules (responsibilityNotes,
 * model order), `[]` when the scheme has none or the model keeps them.
 */
export function buildTables(model, { catalog, by = 'role' } = {}) {
  if (modelFormat(model) !== '2') throw new TypeError('tables apply to format 2.x models only');
  const level = normalizeMatrixBy(by);
  const { lc, resolved, errors } = resolveFields(model, { catalog });
  if (errors.length) return { errors, tables: null };

  const locale = tablesLocaleOf(model.language);
  const types = resolved.scheme.types.map((t) => ({ key: t.key, label: t.label }));
  const typeRank = new Map(types.map((t, i) => [t.key, i]));
  const processes = processesOf(model).map(({ id, name, container }) => {
    const entries = orderedNodes(container);
    return { id, name, matrix: matrixOf(entries, resolved, level, typeRank), dataAccess: dataAccessOf(entries, resolved) };
  });
  return {
    errors: [],
    tables: {
      title: nameOf(model) || tablesLabels(locale).collaboration,
      by: level,
      locale,
      collaboration: Array.isArray(model.pools),
      scheme: { name: resolved.scheme.scheme, types },
      processes,
      notes: responsibilityNotes(lc, resolved),
    },
  };
}

/**
 * The locale of the tables for a model's `language`: `de` for a tag whose primary subtag is `de`
 * (`de`, `de-AT`, `de-CH`), else `config.json` `tables.locale` (as shipped `en`), also without a language.
 */
export function tablesLocaleOf(language) {
  return typeof language === 'string' && language.split('-')[0] === 'de' ? 'de' : CFG.tables.locale;
}

/**
 * The words of the Markdown tables for `locale` (default `config.json` `tables.locale`); an unknown
 * locale throws rather than silently falling back to another language. Like `dmnLabels`.
 */
export function tablesLabels(locale = CFG.tables.locale) {
  const table = locale !== 'locale' && Object.hasOwn(CFG.tables, locale) ? CFG.tables[locale] : undefined;
  if (!table || typeof table !== 'object') throw new Error(`config.json tables has no locale "${locale}"`);
  return table;
}

/** A text for Markdown: soft hyphens (kept in names for the diagram's line breaks) dropped, then escaped as a table cell. */
export const cell = (text) => escapeMarkdownCell(String(text).replace(/\u00ad/g, ''));

/** The labels of `locale`, each through the cell escape (once; the formatter uses them as they are). */
const escapedLabels = (locale) => Object.fromEntries(Object.entries(tablesLabels(locale)).map(([k, v]) => [k, cell(v)]));

function tableLines(firstHeader, columns, rows, cellText, stepText = (r) => cell([...r.path, r.name].join(' / '))) {
  const head = [firstHeader, ...columns.map((c) => cell(c.name))];
  return [
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${[stepText(r), ...r.cells.map(cellText)].join(' | ')} |`),
  ];
}

/** The step of a matrix row; an automatic step gets the marker `(automatic)`, or `(automatic, <system>)` when its system is recorded. */
function matrixStepText(r, L) {
  const step = cell([...r.path, r.name].join(' / '));
  if (r.automatic !== true) return step;
  return `${step} (${r.system ? `${L.automatic}, ${cell(r.system.name)}` : L.automatic})`;
}

function dataKindLine(column, L) {
  const parts = [column.kind === 'object' ? L.dataObject : column.kind === 'store' ? L.dataStore : L.kindUnknown];
  if (column.isCollection) parts.push(L.collection);
  if (column.layer) parts.push({ business: L.layerBusiness, technical: L.layerTechnical }[column.layer] ?? cell(column.layer));
  return `- ${cell(column.name)}: ${parts.join(', ')}`;
}

/**
 * The tables of `buildTables` as one Markdown string: `# title`, per process the responsibility matrix
 * (with the scheme's legend) and, when recorded, the data access table; then a "Checks" section when
 * `tables.notes` is not empty. A collaboration puts each process under its own `##` heading and the
 * sections one level down. The words come from `config.json` `tables[tables.locale]` (without it the
 * configured default); every text goes through
 * the table-cell escape. Blocks are separated by one blank line; the string ends with one newline.
 */
export function formatTablesMarkdown(tables) {
  const L = escapedLabels(tables.locale ?? CFG.tables.locale);
  const blocks = [`# ${cell(tables.title)}`];
  const collaboration = tables.collaboration === true;
  const h = '#'.repeat(collaboration ? 3 : 2);
  for (const p of tables.processes) {
    if (collaboration) blocks.push(`## ${cell(p.name)}`);
    blocks.push(`${h} ${L.matrixTitle} (${tables.by === 'unit' ? L.byUnit : L.byRole})`);
    if (p.matrix.columns.length === 0) {
      blocks.push(L.noAssignments);
    } else {
      blocks.push(tableLines(L.step, p.matrix.columns, p.matrix.rows, (keys) => keys.join(', '), (r) => matrixStepText(r, L)).join('\n'));
      blocks.push(`${L.scheme} ${cell(tables.scheme.name)}: ${tables.scheme.types.map((t) => `${cell(t.key)} = ${cell(t.label)}`).join(', ')}`);
    }
    if (p.dataAccess) {
      const symbol = { read: L.read, write: L.write, unrecorded: L.unrecorded };
      blocks.push(`${h} ${L.dataTitle}`);
      blocks.push(tableLines(L.step, p.dataAccess.columns, p.dataAccess.rows, (keys) => keys.map((k) => symbol[k]).join(', ')).join('\n'));
      blocks.push(p.dataAccess.columns.map((c) => dataKindLine(c, L)).join('\n'));
      blocks.push(`${L.read} = ${L.readName}, ${L.write} = ${L.writeName}, ${L.unrecorded} = ${L.unrecordedName}`);
    }
  }
  if (tables.notes.length > 0) blocks.push(`## ${L.checks}`, tables.notes.map((n) => `- ${cell(n)}`).join('\n'));
  return `${blocks.join('\n\n')}\n`;
}

/**
 * The `tables` value of a generate response over MCP and HTTP: the structure of `buildTables` plus
 * its Markdown as `markdown`; null when the model does not resolve (the diagram is blocked then too).
 */
export function tablesResponse(model, options) {
  const { tables } = buildTables(model, options);
  return tables && { ...tables, markdown: formatTablesMarkdown(tables) };
}
