/**
 * The layer `controls`: rules on controls a model marks (`control` of a step). The checks of the
 * shipped rule set references/rulesets/controls/, registered by rules.js.
 *
 * K01 (segregation of duties): whoever approves has not performed what the approval secures. It
 * compares roles as the model names them: in format 1.x the `role` of a step, else its lane (the pool and
 * the path of lanes), in 2.x the actor that performs it. A step in a subprocess that names no performer takes that of the subprocess.
 *
 * A step that carries no marking but has a word of the list `approvalWords` in its name gives hint H34,
 * never a finding.
 *
 * Names, risks and control texts come from outside: every text in a message is bounded and masked,
 * and hints, findings, named steps and the work itself are limited, with what is beyond counted.
 */
import { isActivity, isBoundaryEvent, isLinkCatchEvent, isLinkThrowEvent, linkEventName } from './types.js';
import { isAutomaticStep } from './automatic-steps.js';
import { boundText, quoteForMessage } from '../shared/safe-text.js';
import { hintCollector } from '../shared/rule-sets.js';
import { overlayLists, shippedPacks, wordKey } from '../shared/langpacks.js';
import { REGISTER } from '../shared/rule-register.js';
import { resolvedSetOf } from '../shared/rule-profile.js';

/** `visits`: steps and flows followed in one run over all approvals; without it the work is quadratic. */
export const CONTROL_LIMITS = Object.freeze({ visits: 2_000_000, findings: 200, steps: 10, reasons: 3, elements: 200, name: 100, path: 10, text: 500, nameSearched: 1000 });

const listOf = (value) => (Array.isArray(value) ? value : []);
const processesOf = (lc) => (Array.isArray(lc.pools) ? lc.pools : [lc]);
const isNode = (node) => node !== null && typeof node === 'object';

// ─── What the model says about its steps ───

/**
 * What K01 has to know of a format 2.x model beside its intermediate form, which has lost it.
 * @param {object} model - the model as written
 * @param {object|null} [resolved] - `resolved` of resolveFields; null for a 1.x model
 * @returns {{ performsType: string|null, dataAccess: Map<string, Array<{data: string, access?: string}>>,
 *   actorName: (id: string) => string, isData: (id: string) => boolean }}
 */
export function controlContextOf(model, resolved = null) {
  const dataAccess = new Map();
  const walk = (nodes) => {
    for (const node of listOf(nodes)) {
      if (!isNode(node)) continue;
      if (Array.isArray(node.dataAccess)) dataAccess.set(node.id, node.dataAccess);
      walk(node.nodes);
    }
  };
  if (resolved !== null) for (const proc of processesOf(model)) walk(proc.nodes);
  return {
    performsType: resolved?.performsType ?? null,
    dataAccess,
    actorName: (id) => resolved?.byId.get(id)?.name ?? id,
    isData: (id) => resolved?.dataById.has(id) === true,
  };
}

/**
 * The context of a 1.x model that is going to be cut into several (drill-down), read before the cuts:
 * K01 then judges the approvals of each part by the steps and lanes of the whole. Null without a `control`.
 * Of a 2.x model: its intermediate form with its `controlContextOf`, for a reader of the model as written.
 */
export function wholeModelContext(lc, context = controlContextOf(lc)) {
  const index = indexSteps(lc, context);
  return index.approvals.length ? { ...context, index } : null;
}

/** A role, compared as an object: one per performer. `parent` leads from a lane over the lanes around it to its `pool`. */
function newRole(name, parent = null) {
  const role = { name, parent, pool: null, below: new Map() };
  role.pool = parent === null ? role : parent.pool;
  return role;
}

/** The role `name` below `parent`: the same pool and the same path of lane names give the same role. */
function roleBelow(parent, name) {
  if (!parent.below.has(name)) parent.below.set(name, newRole(name, parent));
  return parent.below.get(name);
}

/**
 * The performer of a node of a 1.x process, as `migrate` derives it: the `role` of a top-level activity
 * in a process with lanes, which is the lane of that name in the process (its own lane first), else a
 * role of the whole document (`named`); without `role` its lane, by `node.lane`, else by the `nodeIds`
 * of the lanes (as resolveLaneId).
 */
function performersOf(proc, named) {
  const pool = newRole(proc.name || proc.id);
  const byId = new Map();
  const byName = new Map(); // the first lane of a name
  const listed = new Map(); // node id → lane id
  const walk = (lanes, parent) => {
    for (const lane of listOf(lanes)) {
      const role = roleBelow(parent, lane.name || lane.id);
      if (!byId.has(lane.id)) byId.set(lane.id, role);
      if (!byName.has(role.name)) byName.set(role.name, role);
      for (const id of listOf(lane.nodeIds)) if (!listed.has(id)) listed.set(id, lane.id);
      walk(lane.children, role);
    }
  };
  walk(proc.lanes, pool);
  return (node, isTopLevel) => {
    const id = node.lane || listed.get(node.id);
    const lane = byId.get(id);
    if (isTopLevel && byId.size && typeof node.role === 'string' && isActivity(node.type)) {
      return lane?.name === node.role ? lane : byName.get(node.role) ?? roleBelow(named, node.role);
    }
    return lane ?? (id === undefined || id === null ? null : roleBelow(pool, id));
  };
}

/** The lanes from the outside in, of a deep one the innermost, and with `withPool` the pool before them. */
function pathOf(role, withPool) {
  const names = [];
  let at = role;
  for (; at.parent !== null && names.length < CONTROL_LIMITS.path; at = at.parent) names.unshift(at.name);
  if (at.parent !== null) names.unshift('…');
  return [...(withPool && role.pool.name ? [role.pool.name] : []), ...names].join(' / ');
}

/**
 * What to call each of `roles` where they stand side by side: its name; those that share it by their
 * path of lanes, and those that share that as well with their pool. Two actors of one name (format 2.x)
 * keep it.
 * @param {Iterable<object>} roles
 * @returns {Map<object, string>}
 */
export function roleLabels(roles) {
  const labels = new Map([...roles].map((role) => [role, role.name]));
  for (const withPool of [false, true]) {
    const count = new Map();
    for (const label of labels.values()) count.set(label, (count.get(label) ?? 0) + 1);
    for (const [role, label] of labels) if (count.get(label) > 1 && role.parent !== null) labels.set(role, pathOf(role, withPool));
  }
  return labels;
}

/**
 * Every node at every depth as a step `{ node, order, last, container, role }`, `role` its performer or
 * null, `last` the `order` of the last step in it, found once so that nothing below searches a list.
 */
function indexSteps(lc, { performsType, actorName }) {
  const byId = new Map(); // in the whole document; the first one with an id counts
  const byProcess = new Map();
  const all = [];
  const approvals = [];
  const named = newRole(null); // above the roles that `role` names (1.x)
  const actors = new Map(); // actor id → its role (2.x)
  const actorRole = (id) => { if (!actors.has(id)) actors.set(id, newRole(actorName(id))); return actors.get(id); };
  for (const proc of processesOf(lc)) {
    const performerOf = performersOf(proc, named);
    const own = new Map();
    byProcess.set(proc, own);
    const walk = (scope, parent) => {
      const container = { nodes: scope.nodes, edges: scope.edges, steps: new Map(), into: null, performed: null };
      for (const node of listOf(scope.nodes)) {
        if (!isNode(node)) continue;
        const actor = performsType === null ? undefined : listOf(node._assignments).find((a) => a.type === performsType)?.actor;
        const performer = performsType === null ? performerOf(node, parent === null) : actor === undefined ? null : actorRole(actor);
        const step = { node, order: all.length, last: all.length, container, own, inner: null, role: performer ?? parent?.role ?? null };
        all.push(step);
        for (const map of [container.steps, own, byId]) if (!map.has(node.id)) map.set(node.id, step);
        if (isApproval(node)) approvals.push(step);
        if (Array.isArray(node.nodes)) step.inner = walk(node, step);
        step.last = all.length - 1;
      }
      return container;
    };
    walk(proc, null);
  }
  return { byId, all, approvals, writers: null };
}

/** An activity marked as an approval; `control` on anything else is out of place, which S15 reports. */
const isApproval = (node) => isActivity(node.type) && isNode(node.control) && node.control.type === 'approval';

// ─── What an approval secures ───

/** Data item → the steps that write it. */
function writersOf(index, { dataAccess }) {
  if (index.writers === null) {
    index.writers = new Map();
    for (const step of index.all) {
      for (const { data, access } of dataAccess.get(step.node.id) ?? []) {
        if (access !== 'write') continue;
        if (!index.writers.has(data)) index.writers.set(data, []);
        index.writers.get(data).push(step);
      }
    }
  }
  return index.writers;
}

/** Node id → the ids one step before it: over a flow, from a boundary event to its host, from a link catch to its throws. */
function predecessorsIn(container) {
  if (container.into === null) {
    const into = new Map();
    const add = (id, before) => { if (!into.has(id)) into.set(id, []); into.get(id).push(before); };
    for (const edge of listOf(container.edges)) if (isNode(edge)) add(edge.target, edge.source);
    const links = new Map(); // link name → a key of its own between throws and catches, so many of one name stay linear
    for (const { node } of container.steps.values()) {
      if (isBoundaryEvent(node) && node.attachedTo) add(node.id, node.attachedTo);
      if (!isLinkThrowEvent(node) && !isLinkCatchEvent(node)) continue;
      const name = linkEventName(node);
      if (!name) continue;
      if (!links.has(name)) links.set(name, {});
      if (isLinkThrowEvent(node)) add(links.get(name), node.id);
      else add(node.id, links.get(name));
    }
    container.into = into;
  }
  return container.into;
}

/** The steps from which a path leads to `approval` in its container, loops included; one search, counted in `budget`. */
function stepsBefore(approval, budget) {
  const into = predecessorsIn(approval.container);
  const seen = new Set([approval.node.id]);
  const stack = [approval.node.id];
  const found = [];
  while (stack.length) {
    for (const id of into.get(stack.pop()) ?? []) {
      budget.left -= 1;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(id);
      const step = approval.container.steps.get(id);
      if (step && isActivity(step.node.type)) found.push(step);
    }
  }
  return found;
}

const isAutomatic = ({ node }, { performsType }) => isAutomaticStep(node.type, listOf(node._assignments), performsType);

/** What a subprocess stands for: its activities but the automatic ones, null without any activity; found once per container. */
function performedIn(container, context) {
  if (container.performed === null) {
    const activities = [...container.steps.values()].filter((s) => isActivity(s.node.type));
    container.performed = { steps: activities.length ? activities.filter((s) => s.inner !== null || !isAutomatic(s, context)) : null };
  }
  return container.performed.steps;
}

/** The steps a step stands for: a subprocess with activities in it for those that are not automatic, else itself. */
function performedSteps(step, context, budget, out = []) {
  if (--budget.left < 0) return out;
  const inner = step.inner === null ? null : performedIn(step.inner, context);
  if (inner === null) out.push(step);
  else for (const child of inner) performedSteps(child, context, budget, out);
  return out;
}

/**
 * The steps an approval secures, never itself: the activities in `secures`; the writers of the data item
 * named there; else the writers of what it reads; else every step that is not automatic and from which a
 * path leads to it.
 * @returns {{ steps: object[], reasons: string[] }} `reasons`: why some or all of them are not known
 */
function securedSteps(approval, index, context, budget) {
  const { secures } = approval.node.control;
  const reasons = [];
  const quote = (id) => quoteForMessage(id, CONTROL_LIMITS.name);
  const unknown = (id) => `secures names ${quote(id)}, which is no step or data object of this model`;
  const others = (steps) => steps.filter((s) => s !== approval);
  const spent = () => ({ steps: [], reasons: [secures === undefined ? 'the model has too many paths to follow; name the steps in secures' : 'the approvals of the model secure too many steps to compare'] });
  if (budget.left < 0) return spent();
  let targets;
  if (Array.isArray(secures)) {
    targets = [];
    for (const id of new Set(secures)) {
      budget.left -= 1;
      const step = approval.own.get(id) ?? index.byId.get(id);
      if (step && isActivity(step.node.type)) targets.push(step);
      else if (step) reasons.push(`secures names ${quote(id)}, which is no activity`);
      else reasons.push(context.isData(id) ? `secures lists ${quote(id)}, which is a data object and no step; name it alone, "secures": ${quote(id)}` : unknown(id));
    }
    targets = others(targets);
    if (!targets.length && !reasons.length) reasons.push('no other step is secured');
  } else if (secures !== undefined) {
    targets = others(writersOf(index, context).get(secures) ?? []);
    if (!targets.length) reasons.push(context.isData(secures) ? `no other step writes the data object ${quote(secures)}` : unknown(secures));
  } else {
    const reads = new Set((context.dataAccess.get(approval.node.id) ?? []).filter((a) => a.access === 'read').map((a) => a.data));
    targets = others([...reads].flatMap((data) => writersOf(index, context).get(data) ?? []));
    if (!targets.length) {
      targets = stepsBefore(approval, budget).filter((s) => !isAutomatic(s, context));
      if (!targets.length) reasons.push('no step that is not automatic leads to it; name the steps in secures');
    }
  }
  budget.left -= targets.length;
  const steps = new Set([...new Set(targets)].flatMap((step) => performedSteps(step, context, budget)));
  const allAutomatic = !steps.size;
  steps.delete(approval);
  for (const step of steps) if (isInside(step, approval)) steps.delete(step);
  if (budget.left < 0) return spent();
  if (!steps.size && !reasons.length) reasons.push(allAutomatic ? 'the steps it secures are all automatic' : 'no other step is secured');
  return { steps: [...steps].sort((a, b) => a.order - b.order), reasons };
}

/** Does `step` lie in the subprocess `outer`? What an approval itself consists of is not secured by it. */
const isInside = (step, outer) => step.order > outer.order && step.order <= outer.last;

/** Each approval with `securedSteps`, one after the other, within the work one run may do. */
function* withSecuredSteps(approvals, index, context) {
  // Apart, so that approvals without `secures` do not use up what those with it need.
  const [searching, listed] = [{ left: CONTROL_LIMITS.visits }, { left: CONTROL_LIMITS.visits }];
  for (const approval of approvals) {
    yield { approval, ...securedSteps(approval, index, context, approval.node.control.secures === undefined ? searching : listed) };
  }
}

/**
 * The approvals of a model that `wanted` picks, in document order, each with the steps it secures as K01
 * determines them; `role` of a step is its performer, which `roleLabels` names.
 */
export function controlledApprovals(lc, controls, wanted) {
  const context = controls ?? controlContextOf(lc);
  const { index, approvals } = approvalsOf(lc, context);
  return { approvals: withSecuredSteps(approvals.filter(wanted), index, context) };
}

// ─── Approvals by name ───

/** The words of a text in lower case, joined by blanks; hyphens and slashes divide, a soft hyphen does not. */
const wordsOf = (text) => wordKey(text.replace(/\p{Cf}/gu, '')).split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);

/**
 * The entries of the word list `approvalWords`, in lower case: the shipped ones, changed by the language
 * packs of the rule set. Without a language those of every language of the set `controls` and of the packs.
 * @param {string|null} language
 * @param {{ packs: Record<string, object[]> }|null} resolved - `resolvedSetOf` the profile
 * @returns {Set<string>}
 */
export function approvalWordsFor(language, resolved) {
  const packs = resolved?.packs ?? {};
  const languages = language !== null ? [language] : new Set([...REGISTER.sets.get('controls').set.languages, ...Object.keys(packs)]);
  const words = new Set();
  for (const tag of languages) {
    // Not `shippedLists`: a model without `language` reads no naming data.
    const { lists } = overlayLists({}, [...shippedPacks(tag), ...(Object.hasOwn(packs, tag) ? packs[tag] : [])], { lenient: true });
    for (const entry of Object.hasOwn(lists, 'approvalWords') ? lists.approvalWords : []) words.add(wordsOf(entry).join(' '));
  }
  words.delete('');
  return words;
}

/** The entries as a tree by their words; the key `END` marks a node at which an entry ends. */
const END = Symbol('end');
function entryTree(entries) {
  const root = new Map();
  for (const entry of entries) {
    let node = root;
    for (const word of entry.split(' ')) {
      if (!node.has(word)) node.set(word, new Map());
      node = node.get(word);
    }
    node.set(END, true);
  }
  return root;
}

/**
 * Does `name` have an entry of the tree in it, word for word? From every word the tree is followed as far
 * as the name goes along, so the work is the words of the name times the words of the longest entry and
 * does not grow with the number of entries.
 */
function hasEntry(name, tree) {
  const words = wordsOf(name.slice(0, CONTROL_LIMITS.nameSearched));
  for (let i = 0; i < words.length; i++) {
    let node = tree;
    for (let j = i; j < words.length; j++) {
      node = node.get(words[j]);
      if (node === undefined) break;
      if (node.has(END)) return true;
    }
  }
  return false;
}

/** The activities without `control` whose name has an approval word in it; an automatic step approves nothing. */
function approvalsByName(all, entries, context) {
  if (!entries.size) return [];
  const tree = entryTree(entries);
  return all.filter(({ node }) => isActivity(node.type) && !isAutomatic({ node }, context) && (node.control === undefined || node.control === null)
    && typeof node.name === 'string' && hasEntry(node.name, tree));
}

// ─── K01 ───

/** `list` as text, the first `max` written out and the rest counted. */
const named = (list, max, glue) => list.slice(0, max).join(glue) + (list.length > max ? ` and ${list.length - max} more` : '');

/**
 * K01 over a whole model.
 * @param {object} lc - Logic-Core, or the intermediate form of a 2.x model
 * @param {{ controls?: object|null, approvalWords?: Set<string>, hint: (h: object) => void }} ctx - `controls`:
 *   `controlContextOf` or `wholeModelContext`, by default that of a 1.x model; `approvalWords`: approvalWordsFor,
 *   by which unmarked approvals are recognised (H34); `hint` takes H32 to H34
 * @returns {{ pass: true } | { pass: false, messages: string[] }}
 */
export function checkK01(lc, { controls = null, approvalWords = new Set(), hint }) {
  const context = controls ?? controlContextOf(lc);
  const { index, drawn, approvals } = approvalsOf(lc, context);
  const hints = hintCollector();
  const messages = [];
  let found = 0;
  const quote = (text) => quoteForMessage(text, CONTROL_LIMITS.name);
  for (const { approval, steps, reasons } of withSecuredSteps(approvals, index, context)) {
    const { id, control } = approval.node;
    if (approval.role === null) reasons.splice(0, reasons.length, `step ${quote(id)} has no performer`);
    else for (const step of steps) if (step.role === null) reasons.push(`step ${quote(step.node.id)} has no performer`);
    if (reasons.length) {
      hints.add('H32', approval, () => `Approval step ${quote(id)} (K01): cannot decide — ${named(reasons, CONTROL_LIMITS.reasons, '; ')}.`, [id]);
    }
    const same = approval.role === null ? [] : steps.filter((s) => s.role === approval.role);
    if (!same.length) continue;
    const role = quote(approval.role.name);
    if (control.sameRoleAllowed === true) {
      const instead = typeof control.compensatingControl === 'string' ? `; compensating control: ${boundText(control.compensatingControl, CONTROL_LIMITS.text)}` : '';
      hints.add('H33', approval, () => `Approval step ${quote(id)} (K01): a second person of the role ${role} approves (sameRoleAllowed)${instead}.`,
        [id, ...same.slice(0, CONTROL_LIMITS.elements).map((s) => s.node.id)]);
    } else if (++found <= CONTROL_LIMITS.findings) {
      const performed = named(same.map((s) => quote(s.node.id)), CONTROL_LIMITS.steps, ', ');
      messages.push(`Approval step ${quote(id)} is performed by the role ${role}, which also performs the step(s) it secures: ${performed}.${control.secures === undefined ? ' If it approves other steps, name them in "secures" of its control.' : ''}`);
    }
  }
  for (const step of approvalsByName(drawn.all, approvalWords, context)) {
    const { id, name } = step.node;
    hints.add('H34', step, () => `Step ${quote(id)} (${quote(name)}) looks like an approval by its name; mark it with control { "type": "approval" } so K01 checks it; "secures" in it names the steps it approves.`, [id]);
  }
  for (const h of hints.all()) hint(h);
  const beyond = found - messages.length;
  if (beyond) messages.push(`${beyond} more approval steps are performed by a role that also performs a step they secure.`);
  return messages.length ? { pass: false, messages } : { pass: true };
}

/** The approvals of `lc` as steps of the model that judges them (`index`): `lc` itself (`drawn`), or the whole it is cut out of. */
function approvalsOf(lc, context) {
  const drawn = indexSteps(lc, context);
  const { index = drawn } = context;
  if (index === drawn) return { index, drawn, approvals: drawn.approvals };
  const ids = new Set(drawn.approvals.map((s) => s.node.id));
  return { index, drawn, approvals: index.approvals.filter((s) => ids.has(s.node.id)) };
}

export const CONTROLS_CHECKS = [
  { id: 'K01', scope: 'global', check: (_proc, lc, profile, ctx) => checkK01(lc, { ...ctx, approvalWords: approvalWordsFor(ctx.language, resolvedSetOf(profile)) }) },
];
