/**
 * stage-builder.mjs
 *
 * Builds one "stage" model of the stage matrix (scripts/bench/stage-matrix.mjs): a parallel stage of
 * work items between an AND split and an AND join, drawn the way a downstream adapter draws its stages,
 * in a neutral library domain (lending: book a medium, record a fee). The shapes are generated, so there
 * are no fixture files for a folder-driven test to pick up.
 *
 * Building blocks, `<x>` the name of a work item (`r0`, `a0`, `f0` …):
 * - A, automatic step: `item-<x>` (serviceTask, system "Automatisierung").
 * - R, route before work: `gw-route-<x>` (exclusive gateway, a question); exit "ja" first →
 *   `item-<x>` (serviceTask with the error boundary event `ev-fail-<x>`) → `gw-route-<x>-close`; exit
 *   "nein" (default) → `gw-route-<x>-merge`; `ev-fail-<x>` → `gw-route-<x>-merge` → `item-<x>-manual`
 *   (userTask, system "Vorgangsbearbeitung") → `gw-route-<x>-close` → join. With `abortNote` a one-line
 *   text annotation `note-abort-item-<x>-manual` under the user task, linked by
 *   `assoc-note-abort-item-<x>-manual`.
 * - F, fallback pair: `item-<x>` (serviceTask, `ev-fail-<x>`) → `gw-fallback-<x>-merge`; `ev-fail-<x>` →
 *   `item-<x>-manual` (userTask) → `gw-fallback-<x>-merge` → join.
 * - N, neighbours: one automatic single stage before (`item-pre`) and one after (`item-post`); the wide
 *   stage is then number 2 (`gw-stage-2-split`, `gw-stage-2-join`), without them number 1.
 * - Messages (variant P only): every serviceTask exchanges a pair with the collapsed participant
 *   `partner-katalog` ("Katalogdienst": `msg-katalog-out-<task>`, `msg-katalog-in-<task>`), every
 *   userTask with `partner-verbund` ("Verbundsystem": `msg-verbund-out-<task>`, `msg-verbund-in-<task>`),
 *   in node order, "out" before "in".
 * Branches leave the split in the order R, A, F, each group by name; a route's "ja" exit comes before
 * its "nein" exit in `edges` (`reverseRouteExits` swaps them, the adapter's retry). Sequence flows are
 * `flow-<source>-<target>`. Tasks carry no assignment, so a pooled model gets no lanes (hint H06).
 *
 * Variants:
 * - P (pooled): format 2.1, pool `step-ausleihe` "Ausleihe" and the two collapsed partners.
 * - S (system view): the same flow nodes, flows, notes and associations as one process without pools,
 *   partners or message flows.
 * - E (1.x): one pool without partners, lanes or systems; no catalogue. A view with `lanes` is refused
 *   for it (ViewRejectedError), so it runs without a view or with one that sets `layout` only.
 * Views: `baselineView` is what the adapter calls today (P and E: none; S: lanes by system);
 * `acceptanceView` the view with the keys planned for 4.1.0 (`layout.reserveAttachedSpace`, and for S
 * `lanes.mergeLane`). Until those keys exist the view gate refuses the acceptance views.
 */

const KEYS = new Set(['routes', 'autos', 'fallbacks', 'neighbours', 'abortNote', 'errorNotes', 'variant', 'reverseRouteExits']);

export const ABORT_NOTE = 'the desk may refuse it';
export const ERROR_NOTE = 'on failure: error state; step ends unless later manual work';

export const SYSTEMS_VIEW = Object.freeze({ view: 'systems', version: '1.0', lanes: 'system' });
/** The system view with merge gateways in the lane their predecessors agree on, no other key: what is valid today. */
export const MERGE_LANE_VIEW = Object.freeze({ view: 'systems', version: '1.0', lanes: Object.freeze({ by: 'system', mergeLane: 'predecessors' }) });
const POOLED_ACCEPTANCE = { view: 'pooled', version: '1.0', layout: { reserveAttachedSpace: true } };
const SYSTEMS_ACCEPTANCE = {
  view: 'systems', version: '1.0',
  lanes: { by: 'system', mergeLane: 'predecessors' },
  layout: { reserveAttachedSpace: true },
};

/**
 * @param {object} spec
 * @param {number} [spec.routes=0] - R blocks
 * @param {number} [spec.autos=0] - A steps
 * @param {number} [spec.fallbacks=0] - F pairs
 * @param {boolean} [spec.neighbours=false] - N: a single automatic stage before and after
 * @param {string|null} [spec.abortNote=ABORT_NOTE] - text of the abort note under each R user task; null: none
 * @param {number} [spec.errorNotes=0] - the first n A steps get a two-line error-state note (`note-error-item-<x>`)
 * @param {'P'|'S'|'E'} [spec.variant='P']
 * @param {boolean} [spec.reverseRouteExits=false] - "nein" before "ja" in `edges`
 * @returns {{ model: object, catalog: object|null, baselineView: object|null, acceptanceView: object, mergeLaneView?: object }} `mergeLaneView` for S only
 */
export function buildStage(spec = {}) {
  for (const k of Object.keys(spec)) if (!KEYS.has(k)) throw new TypeError(`buildStage: unknown key "${k}"`);
  const {
    routes = 0, autos = 0, fallbacks = 0, neighbours = false, abortNote = ABORT_NOTE, errorNotes = 0,
    variant = 'P', reverseRouteExits = false,
  } = spec;
  if (!['P', 'S', 'E'].includes(variant)) throw new TypeError(`buildStage: variant must be P, S or E, not "${variant}"`);
  if (routes + autos + fallbacks < 1) throw new TypeError('buildStage: a stage needs at least one work item');
  if (errorNotes > autos) throw new TypeError('buildStage: errorNotes exceeds autos');

  const nodes = [], edges = [], notes = [], associations = [];
  const seen = new Map();
  const flow = (source, target, extra = {}) => {
    const base = `flow-${source}-${target}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    edges.push({ id: n > 1 ? `${base}-${n}` : base, source, target, ...extra });
  };
  const service = (id, name) => nodes.push({ id, type: 'serviceTask', name, system: 'sys-auto' });
  const user = (id, name) => nodes.push({ id, type: 'userTask', name, system: 'sys-work' });
  const gateway = (id, type, name) => nodes.push({ id, type, ...(name ? { name } : {}) });
  const boundary = (x, name) => nodes.push({ id: `ev-fail-${x}`, type: 'boundaryEvent', marker: 'error', attachedTo: `item-${x}`, cancelActivity: true, name });
  const note = (kind, element, text) => {
    const id = `note-${kind}-${element}`;
    notes.push({ id, type: 'textAnnotation', name: text });
    associations.push({ id: `assoc-${id}`, source: id, target: element });
  };
  // r0 … r9, r00 … r10 for eleven or more: names sort like their numbers within a group.
  const names = (prefix, n) => [...Array(n)].map((_, i) => prefix + String(i).padStart(String(n - 1).length, '0'));

  nodes.push({ id: 'ev-start', type: 'startEvent', name: 'Anfrage eingegangen' });
  let prev = 'ev-start';
  let stage = 0;
  if (neighbours) { stage++; service('item-pre', 'Anfrage erfassen'); flow(prev, 'item-pre'); prev = 'item-pre'; }
  stage++;
  const split = `gw-stage-${stage}-split`, join = `gw-stage-${stage}-join`;
  gateway(split, 'parallelGateway');
  flow(prev, split);

  for (const x of names('r', routes)) {
    gateway(`gw-route-${x}`, 'exclusiveGateway', `Medium ${x} automatisch buchen?`);
    service(`item-${x}`, `Medium ${x} buchen`);
    boundary(x, 'Buchung fehlgeschlagen');
    gateway(`gw-route-${x}-merge`, 'exclusiveGateway');
    user(`item-${x}-manual`, `Medium ${x} manuell buchen`);
    gateway(`gw-route-${x}-close`, 'exclusiveGateway');
    flow(split, `gw-route-${x}`);
    const yes = () => flow(`gw-route-${x}`, `item-${x}`, { label: 'ja' });
    const no = () => flow(`gw-route-${x}`, `gw-route-${x}-merge`, { label: 'nein', isDefault: true });
    if (reverseRouteExits) { no(); yes(); } else { yes(); no(); }
    flow(`ev-fail-${x}`, `gw-route-${x}-merge`);
    flow(`gw-route-${x}-merge`, `item-${x}-manual`);
    flow(`item-${x}`, `gw-route-${x}-close`);
    flow(`item-${x}-manual`, `gw-route-${x}-close`);
    flow(`gw-route-${x}-close`, join);
    if (abortNote) note('abort', `item-${x}-manual`, abortNote);
  }
  names('a', autos).forEach((x, i) => {
    service(`item-${x}`, `Daten ${x} abgleichen`);
    flow(split, `item-${x}`);
    flow(`item-${x}`, join);
    if (i < errorNotes) note('error', `item-${x}`, ERROR_NOTE);
  });
  for (const x of names('f', fallbacks)) {
    service(`item-${x}`, `Gebühr ${x} erfassen`);
    boundary(x, 'Erfassung fehlgeschlagen');
    user(`item-${x}-manual`, `Gebühr ${x} manuell erfassen`);
    gateway(`gw-fallback-${x}-merge`, 'exclusiveGateway');
    flow(split, `item-${x}`);
    flow(`item-${x}`, `gw-fallback-${x}-merge`);
    flow(`ev-fail-${x}`, `item-${x}-manual`);
    flow(`item-${x}-manual`, `gw-fallback-${x}-merge`);
    flow(`gw-fallback-${x}-merge`, join);
  }
  gateway(join, 'parallelGateway');
  prev = join;
  if (neighbours) { service('item-post', 'Bescheid senden'); flow(prev, 'item-post'); prev = 'item-post'; }
  nodes.push({ id: 'ev-end', type: 'endEvent', name: 'Anfrage erledigt' });
  flow(prev, 'ev-end');

  const catalog = { actors: [], systems: [{ id: 'sys-auto', name: 'Automatisierung' }, { id: 'sys-work', name: 'Vorgangsbearbeitung' }] };
  const all = [...nodes, ...notes];
  const withAssociations = associations.length ? { associations } : {};

  if (variant === 'S') {
    return {
      model: { $schemaVersion: '2.1', language: 'de', id: 'step-ausleihe', name: 'Ausleihe', nodes: all, edges, ...withAssociations },
      catalog, baselineView: { ...SYSTEMS_VIEW }, acceptanceView: structuredClone(SYSTEMS_ACCEPTANCE),
      mergeLaneView: structuredClone(MERGE_LANE_VIEW),
    };
  }
  if (variant === 'E') {
    const bare = all.map(({ system, ...rest }) => rest);
    return {
      model: { pools: [{ id: 'step-ausleihe', name: 'Ausleihe', nodes: bare, edges }], ...withAssociations },
      catalog: null, baselineView: null, acceptanceView: structuredClone(POOLED_ACCEPTANCE),
    };
  }
  const messageFlows = [];
  for (const n of nodes) {
    const partner = n.type === 'serviceTask' ? 'katalog' : n.type === 'userTask' ? 'verbund' : null;
    if (!partner) continue;
    messageFlows.push({ id: `msg-${partner}-out-${n.id}`, source: n.id, target: `partner-${partner}` });
    messageFlows.push({ id: `msg-${partner}-in-${n.id}`, source: `partner-${partner}`, target: n.id });
  }
  return {
    model: {
      $schemaVersion: '2.1', language: 'de',
      pools: [{ id: 'step-ausleihe', name: 'Ausleihe', nodes: all, edges }],
      collapsedPools: [{ id: 'partner-katalog', name: 'Katalogdienst' }, { id: 'partner-verbund', name: 'Verbundsystem' }],
      messageFlows, ...withAssociations,
    },
    catalog, baselineView: null, acceptanceView: structuredClone(POOLED_ACCEPTANCE),
  };
}
