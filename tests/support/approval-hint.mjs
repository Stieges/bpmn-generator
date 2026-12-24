import { readFileSync } from 'node:fs';

/** Hint H34, as generate gives it for a step that is called an approval and carries no `control`. */
export const h34 = (id, name) => ({
  code: 'H34',
  message: `Step "${id}" ("${name}") looks like an approval by its name; mark it with control { "type": "approval" } so K01 checks it; "secures" in it names the steps it approves.`,
  elements: [id],
});

/**
 * A model whose only hint is H34: a userTask called an approval, so every channel that shows hints can be
 * asked for it. `joined`: with a second flow into a step, for which a view with `joinGateways` adds an H01.
 */
export function approvalByName({ joined = false } = {}) {
  const lc = JSON.parse(readFileSync(new URL('../fixtures/controls/raumbuchung-genehmigen.json', import.meta.url), 'utf8'));
  if (joined) {
    lc.nodes.unshift({ id: 's2', type: 'startEvent', name: 'Termin verlegt', lane: 'L1' });
    lc.edges.push({ source: 's2', target: 'anfragen' });
  }
  return lc;
}

/** The H34 of `approvalByName()`. */
export const APPROVAL_BY_NAME = h34('genehmigen', 'Raumbuchung genehmigen');

/** The H34 of the fixtures in tests/fixtures/ that have one; an automatic step called an approval gives none. */
export const APPROVAL_HINTS = {
  'example-rechnungspruefung.json': [h34('r_freigabe', 'Rechnung freigeben')],
  'long-lane-names.json': [h34('t3', 'Freigeben')],
  'nested-lanes-role-system.json': [h34('freigeben', 'Antrag freigeben')],
};
