/**
 * strict-verdict.js
 *
 * The verdict of the CLI's `--strict` as a pure function of a runPipeline result, so a test or a bench
 * can ask "would `--strict` pass this?" without spawning the CLI. The CLI (pipeline.js main) takes its
 * `--strict` counts from here; what it prints stays its own. Internal: not in the package exports.
 *
 * One finding per reason the CLI ends with a non-zero exit, in the order the CLI checks its channels:
 * - `rules`: on a blocked result (no diagram) its rule and gate errors, fatal without `--strict`;
 *   otherwise every rule warning (`validation.warnings`). Rule infos never count.
 * - `di`: every geometry finding (di-check.js). An ERROR is fatal without `--strict`; any other
 *   counts under it, except a DI05 that hint H15 names (no order of the participants avoids it).
 * - `net`: Petri-net translation findings (net-check.js). An ERROR is fatal; a WARNING counts under
 *   `--strict`; an INFO (NC05) never does.
 * - `xml`: serialisation warnings from the bpmn-moddle round-trip (`validation.xmlWarnings`). A
 *   duplicate id is fatal (the file would not load); any other counts under `--strict`.
 *
 * Not covered: a view the model refuses (runPipeline throws ViewRejectedError, the CLI exits 1) and the
 * CLI's argument and file errors; neither produces a result.
 */
import { codeOf } from '../shared/message-codes.js';

/**
 * moddle-xml's text for a duplicate id (`duplicate ID <id>`, verbatim or nested in an `unparsable
 * content` wrapper, hence a substring match). Why it is fatal and why a match on a dependency's prose:
 * the comment at its use in pipeline.js main.
 */
export const DUPLICATE_ID_WARNING = /duplicate ID </;

/**
 * @param {object} result - a runPipeline result
 * @returns {Array<{channel: 'rules'|'di'|'net'|'xml', code: string|null, severity: string,
 *   fatal: boolean, message: string, elements?: string[]}>} empty exactly when `--strict` passes.
 *   `fatal`: the CLI exits 1 for this finding even without `--strict`. `code`: the rule, DI or NC
 *   code; for a rule message the code of its 2.x finding or of a registered `[code] ` prefix, else
 *   null; null for a serialisation warning. `elements` on DI findings only.
 */
export function strictFindings(result) {
  const v = result.validation ?? {};
  const ruleCode = (message, severity) =>
    v.findings?.find((f) => f.message === message && f.severity === severity)?.code ?? codeOf(message);

  if (!result.bpmnXml) {
    const errors = v.errors ?? [];
    // A blocked run without an error message would still exit 1; say so rather than return "passes".
    if (!errors.length) return [{ channel: 'rules', code: null, severity: 'ERROR', fatal: true, message: 'pipeline blocked: no diagram' }];
    return errors.map((message) => ({ channel: 'rules', code: ruleCode(message, 'ERROR'), severity: 'ERROR', fatal: true, message }));
  }

  const out = [];
  for (const message of v.warnings ?? []) {
    out.push({ channel: 'rules', code: ruleCode(message, 'WARNING'), severity: 'WARNING', fatal: false, message });
  }

  const unavoidable = new Set((v.hints ?? []).filter((h) => h.code === 'H15').flatMap((h) => h.elements));
  for (const i of result.diagnostics?.issues ?? []) {
    const fatal = i.severity === 'ERROR';
    if (!fatal && i.code === 'DI05' && unavoidable.has(i.elements[0])) continue;
    out.push({ channel: 'di', code: i.code, severity: i.severity, fatal, message: i.message, elements: [...(i.elements ?? [])] });
  }

  for (const i of result.netDiagnostics?.issues ?? []) {
    if (i.severity !== 'ERROR' && i.severity !== 'WARNING') continue;
    out.push({ channel: 'net', code: i.code, severity: i.severity, fatal: i.severity === 'ERROR', message: i.message });
  }

  for (const message of v.xmlWarnings ?? []) {
    out.push({ channel: 'xml', code: null, severity: 'WARNING', fatal: DUPLICATE_ID_WARNING.test(message), message });
  }
  return out;
}
