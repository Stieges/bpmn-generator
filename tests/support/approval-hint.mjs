/** Hint H34, as generate gives it for a step that is called an approval and carries no `control`. */
export const h34 = (id, name) => ({
  code: 'H34',
  message: `Step "${id}" ("${name}") looks like an approval by its name; mark it with control { "type": "approval" } so K01 checks it.`,
  elements: [id],
});

/** The H34 of the fixtures in tests/fixtures/ that have one. */
export const APPROVAL_HINTS = {
  'example-rechnungspruefung.json': [h34('r_freigabe', 'Rechnung freigeben')],
  'long-lane-names.json': [h34('t3', 'Freigeben')],
  'multi-pool-collaboration.json': [h34('s_approve', 'Approve request')],
  'nested-lanes-role-system.json': [h34('freigeben', 'Antrag freigeben')],
  'simple-approval.json': [h34('task2', 'Approve document')],
};
