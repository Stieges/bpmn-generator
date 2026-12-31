/**
 * BPMN Validation — Thin wrapper around the Rule Engine.
 * Delegates all checks to rules.js, returns { errors, warnings }. `validateModel` is the one
 * judgement for both formats: a format 2.0 model is checked against its catalogue first.
 */

import { runRules, loadRuleProfile, resolveRuleProfile } from './rules.js';
import { resolveFields, responsibilityNotes } from './model-v2.js';
import { controlContextOf } from './controls.js';
import { modelFormat } from './schema-gate.js';
import { codeOf } from '../shared/message-codes.js';
import { resolvedSetOf } from '../shared/rule-profile.js';
import { fingerprintPart, warnHints } from '../shared/rule-sets.js';
import { assertMessageLanguage } from '../shared/data-rules.js';
import { validateWorkflowNetOptions } from './workflow-net.js';

/**
 * Validate a Logic-Core document.
 * @param {object} lc - Logic-Core JSON
 * @param {string|object|null} profileOrPath - Rule profile object, file path, or null for defaults
 * @param {{ withFindings?: boolean, workflowNet?: { maxStates?: number }, hints?: object[], messageLanguage?: string }} [options] - `withFindings`:
 *   pass runRules' `findings` through; `workflowNet`: the state limit of the workflow-net layer, and `hints`:
 *   the list the hints of the run go to, and `messageLanguage`, all as runRules
 * @returns {{ errors: string[], warnings: string[], infos: string[], advisories: object[], metrics: object,
 *   findings?: Array<{code: string, severity: string, message: string}> }}
 */
function validateLogicCore(lc, profileOrPath = null, { withFindings = false, workflowNet, hints, messageLanguage, controls } = {}) {
  let profile = null;
  if (typeof profileOrPath === 'string') {
    profile = loadRuleProfile(profileOrPath);
  } else if (profileOrPath && typeof profileOrPath === 'object') {
    profile = profileOrPath;
  }

  const result = runRules(lc, profile, undefined, { withFindings, workflowNet, hints, messageLanguage, controls });
  // Pass advisories/infos/metrics through (additive; existing callers that only
  // read errors/warnings are unaffected). Advisories are populated only when the
  // opt-in optimization layer is enabled (via profileForMode / "optimize" mode).
  return {
    errors: result.errors,
    warnings: result.warnings,
    infos: result.infos,
    advisories: result.advisories,
    metrics: result.metrics,
    ...(withFindings ? { findings: result.findings } : {}),
  };
}

/**
 * The verdict on a model of either format, as `/validate`, `validate_bpmn`, the reviewer and
 * compliance give it. A 1.x model: `validateLogicCore(model, profile)`, unchanged. A format 2.0
 * model passes resolveFields (format schema, catalogue, assignments, systems and data access: C01–C07, C12–C17); its errors
 * are the verdict, else the rules judge the resolved model with `findings` of every severity, and
 * the C09 lines of the scheme's count rules lead `infos` and `findings` (also beside rule errors).
 * No lanes are formed: C10 depends on the view, so only generate reports it.
 * @param {object} model - Logic-Core of format 1.x or 2.0
 * @param {string|object|null} profileOrPath - as validateLogicCore
 * @param {{ catalog?: object, workflowNet?: { maxStates?: number }, rules?: string|object, rulesDirs?: string[],
 *   mode?: string, channel?: 'library'|'mcp'|'http', register?: object, messageLanguage?: string }} [options] - `catalog`: the actor
 *   catalogue object of a 2.0 model, as runPipeline takes it: a non-object, or a catalogue with a 1.x
 *   model, throws a TypeError. `workflowNet`: the state limit of the workflow-net layer, as runRules;
 *   checked before the model is (TypeError, RangeError). `rules`: a rule set instead of a profile (both are an
 *   error), found in `rulesDirs`, allowed what `channel` allows (rule-sets.js) and run in `mode`, which
 *   counts only here (a profile gets its mode from the caller). Its hints (H26–H33; H34 is for
 *   generate only) go to stderr and come back as `hints`, a key only a call with `rules` has. `messageLanguage`: as runRules. When a rule set is
 *   behind the verdict, `rulesFingerprint` is the last key of the result
 * @throws {RuleSetRejectedError} before the model is read
 */
function validateModel(model, profileOrPath = null, { catalog, workflowNet, rules = null, rulesDirs, mode, channel, register, messageLanguage } = {}) {
  validateWorkflowNetOptions(workflowNet);
  assertMessageLanguage(messageLanguage);
  const profile = rules === null ? profileOrPath : resolveRuleProfile(profileOrPath, mode, { rules, rulesDirs, channel, register });
  const hints = [];
  const verdict = judge(model, profile, { catalog, workflowNet, hints, messageLanguage });
  if (rules === null) return { ...verdict, ...fingerprintPart(profile) };
  // H34 (a step looks like an approval by its name) is for generate only; everything a verdict says about hints reads `shown`.
  const shown = [...resolvedSetOf(profile).hints, ...hints].filter((h) => h.code !== 'H34');
  warnHints(shown);
  return { ...verdict, hints: shown, ...fingerprintPart(profile) };
}

/** validateModel without what a rule set adds to it. */
function judge(model, profile, { catalog, ...run }) {
  if (catalog != null && (typeof catalog !== 'object' || Array.isArray(catalog))) {
    throw new TypeError('catalog must be a catalogue object; read a file with loadCatalog');
  }
  if (modelFormat(model) !== '2') {
    if (catalog != null) throw new TypeError('catalog applies to format 2.0 models only');
    return validateLogicCore(model, profile, run);
  }
  const fields = resolveFields(model, { catalog: catalog ?? undefined });
  if (fields.errors.length) {
    return {
      errors: fields.errors, warnings: [], infos: [], advisories: [], metrics: {},
      findings: fields.errors.map((message) => ({ code: codeOf(message), severity: 'ERROR', message })),
    };
  }
  // C09 (information): reported whenever the model resolved, rule errors or not; first in `infos`
  // and first among the findings, so the INFO findings list `infos` in order.
  const notes = responsibilityNotes(fields.lc, fields.resolved);
  const result = validateLogicCore(fields.lc, profile, { withFindings: true, controls: controlContextOf(model, fields.resolved), ...run });
  if (notes.length === 0) return result;
  return {
    ...result,
    infos: [...notes, ...result.infos],
    findings: [...notes.map((message) => ({ code: 'C09', severity: 'INFO', message })), ...result.findings],
  };
}

export { validateLogicCore, validateModel };
