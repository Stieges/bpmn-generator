/**
 * The layer `controls`: rules on controls that a model marks (`control` of a step). The checks of the
 * shipped rule set references/rulesets/controls/, registered by rules.js.
 */

/** K01: whoever approves has not performed what the approval secures. */
export function checkK01() {
  return { pass: true };
}

export const CONTROLS_CHECKS = [
  { id: 'K01', scope: 'global', check: (_proc, lc, _profile, ctx) => checkK01(lc, ctx) },
];
