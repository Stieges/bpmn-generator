/**
 * H35: an ad hoc subprocess (`type: "subProcess"` with `isAdHoc: true`) whose content BPMN does not
 * allow: a start or end event directly in it, or no activity (OMG BPMN 2.0.2 §10.3.5: at least one
 * activity, no start and no end event). A hint only: the file is written as modelled, no rule reports
 * it and `--strict` does not count it. Earlier versions of this generator asked for both events in an
 * expanded one, so many models have them.
 */
import { isActivity, isAdHocSubProcess } from './types.js';

const SHOWN = 3;
/** `the start event "a"`, `the end events "x", "y", "z" and 2 more`; null without one. */
function eventsOf(nodes, type, label) {
  const ids = nodes.filter((n) => n.type === type).map((n) => `"${n.id}"`);
  if (ids.length === 0) return null;
  const more = ids.length > SHOWN ? ` and ${ids.length - SHOWN} more` : '';
  return `the ${label}${ids.length > 1 ? 's' : ''} ${ids.slice(0, SHOWN).join(', ')}${more}`;
}

function messageFor(node) {
  const nodes = node.nodes || [];
  const name = typeof node.name === 'string' && node.name !== '' ? ` ("${node.name}")` : '';
  const who = `The ad hoc subprocess "${node.id}"${name}`;
  const sentences = [];
  const events = [eventsOf(nodes, 'startEvent', 'start event'), eventsOf(nodes, 'endEvent', 'end event')].filter(Boolean);
  if (events.length > 0) {
    // An event subprocess needs its start event, so there the advice is to choose one of the two kinds.
    const remedy = node.isEventSubProcess === true && nodes.some((n) => n.type === 'startEvent')
      ? 'It is also an event subprocess, which needs a start event: remove isAdHoc or isEventSubProcess.'
      : 'Remove the events and their flows: its steps need neither start nor end.';
    sentences.push(`${who} contains ${events.join(' and ')}: BPMN allows no start or end event there, and a process engine may refuse the file. ${remedy}`);
  }
  if (!nodes.some((n) => isActivity(n.type))) {
    sentences.push(events.length > 0
      ? 'It contains no activity either, and BPMN asks for at least one: add its steps, or remove isAdHoc.'
      : `${who} contains no activity: BPMN asks for at least one, and a process engine may refuse the file. Add its steps, or remove isAdHoc.`);
  }
  return sentences.join(' ');
}

/** One H35 per ad hoc subprocess with such content, in document order, at every depth; `elements` is `[id]`. */
export function adHocHints(lc) {
  const hints = [];
  const walk = (nodes) => {
    for (const node of nodes || []) {
      const message = isAdHocSubProcess(node) ? messageFor(node) : '';
      if (message) hints.push({ code: 'H35', message, elements: [node.id] });
      walk(node.nodes);
    }
  };
  for (const pool of lc.pools?.length ? lc.pools : [lc]) walk(pool.nodes);
  return hints;
}
