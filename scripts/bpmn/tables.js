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

import { resolveFields, unitKeyOf, UNIT_UNKNOWN } from './model-v2.js';
import { modelFormat } from './schema-gate.js';
import { topologicalFlowOrder } from './topology.js';
import { isActivity, FLOW_NODE_TYPES } from './types.js';
import { CFG } from '../shared/utils.js';
import { boundText } from '../shared/safe-text.js';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFlowNode = (n) => isPlainObject(n) && FLOW_NODE_TYPES.has(n.type);
const nameOf = (entry) => entry.name || entry.id;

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
      const cells = ids.map(() => new Set());
      for (const a of entry.node.assignments ?? []) cells[at.get(columnOf(a.actor))].add(a.type);
      return { ...rowHead(entry), cells: cells.map((s) => [...s].sort((x, y) => typeRank.get(x) - typeRank.get(y))) };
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
 * Returns `{ errors, tables }`: with resolve findings `{ errors, tables: null }`. A 1.x model and an
 * unknown level throw a TypeError. Neither argument is changed.
 *
 * Matrix rows: every activity at any depth, plus every event or gateway with an assignment. Columns:
 * the actors the rows name (level `role`), or their units by the unit-lane rule (level `unit`, the
 * unit placeholder last), in catalogue order. A cell lists the distinct assignment types in scheme
 * order. Data rows: every activity with data access; columns the items they name, in catalogue order;
 * a cell lists `read`, `write`, `unrecorded` in that order. A process without data access has
 * `dataAccess: null`.
 */
export function buildTables(model, { catalog, by = 'role' } = {}) {
  if (modelFormat(model) !== '2') throw new TypeError('tables apply to format 2.x models only');
  const level = normalizeMatrixBy(by);
  const { resolved, errors } = resolveFields(model, { catalog });
  if (errors.length) return { errors, tables: null };

  const types = resolved.scheme.types.map((t) => ({ key: t.key, label: t.label }));
  const typeRank = new Map(types.map((t, i) => [t.key, i]));
  const processes = processesOf(model).map(({ id, name, container }) => {
    const entries = orderedNodes(container);
    return { id, name, matrix: matrixOf(entries, resolved, level, typeRank), dataAccess: dataAccessOf(entries, resolved) };
  });
  return {
    errors: [],
    tables: {
      title: model.name || model.id || 'Collaboration',
      by: level,
      scheme: { name: resolved.scheme.scheme, types },
      processes,
      notes: [],
    },
  };
}
