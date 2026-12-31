/**
 * Which steps run without a person: read by the lanes and tables of format 2.x (model-v2.js,
 * tables.js, view-reduce.js) and by rule K01 (controls.js). A module of its own, because model-v2.js
 * imports rules.js, which imports controls.js.
 */

/** The automatic activities of design 7.2 step 5: without performer they inherit instead of taking the placeholder. */
export const AUTOMATIC_ACTIVITY_TYPES = new Set(['serviceTask', 'scriptTask', 'businessRuleTask', 'sendTask', 'receiveTask']);

/**
 * An automatic step (design 7.2 step 5, as H03 and `lanes.automatic` see it): an automatic activity
 * type whose `assignments` name no performer. `assignments` is the list as written (or `_assignments`).
 */
export function isAutomaticStep(type, assignments, performsType) {
  return AUTOMATIC_ACTIVITY_TYPES.has(type) && !(assignments ?? []).some((a) => a.type === performsType);
}
