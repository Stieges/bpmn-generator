/**
 * The flag check the generator CLIs share (bpmn/pipeline.js, dmn/pipeline.js, dmn/import.js,
 * scenarios/pipeline.js): `-h` or `--help` asks for the usage, and a `--` token that is no flag of
 * the command is a usage error that names it and the nearest known flag. A bare `--` ends the options
 * (the POSIX convention): every token after it is a file name, even one that starts with `-`. Before, each CLI read its
 * flags with `flags.includes('--strict')`, so a typo such as `--strcit` was ignored without a word
 * and the run went on without the check the caller asked for.
 *
 * Pure: the CLIs print and exit themselves (exit 0 for help, `UNKNOWN_FLAG_EXIT` for a flag).
 */

/** The exit status of an unknown flag: a usage error, distinct from a refused or failing model (1). */
export const UNKNOWN_FLAG_EXIT = 2;

/**
 * The command line split at the first bare `--`: `args` are the tokens before it, flags and file
 * names as given; `files` every token after it, each a file name even when it starts with `--`.
 * Without a `--`, `args` is the whole command line and `files` is empty.
 */
export function splitArgs(argv) {
  const end = argv.indexOf('--');
  return end < 0 ? { args: argv, files: [] } : { args: argv.slice(0, end), files: argv.slice(end + 1) };
}

/** True when `-h` or `--help` stands on the command line before a bare `--`. */
export const wantsHelp = (argv) => {
  const { args } = splitArgs(argv);
  return args.includes('-h') || args.includes('--help');
};

/**
 * The first token of `tokens` that starts with `--` and is no flag of the command, or null. The
 * search stops at a bare `--`, which ends the options. `known` lists the exact flags (`--strict`,
 * `--mode=soll`); `prefixes` the flags that carry their value after `=` and judge it themselves
 * (`--tables=` → "takes role or unit").
 */
export function unknownFlag(tokens, { known, prefixes = [] }) {
  const { args } = splitArgs(tokens);
  return args.find(t => t.startsWith('--') && !known.includes(t) && !prefixes.some(p => t.startsWith(p))) ?? null;
}

/** The flags of a rule set and its messages; their value stands after `=` only. For `prefixes` and for the suggestions. */
export const RULE_SET_FLAGS = Object.freeze(['--rules=', '--rules-dir=', '--message-language=']);

/** Edit distance with adjacent transpositions (optimal string alignment): `--strcit` is one step from `--strict`. */
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

const nameOf = (flag) => flag.split('=')[0];

/**
 * The known flag nearest to `flag`, or null when none is close. A flag is compared whole and by its
 * name before `=`, so `--veiw=rollen` finds `--view` and `--mode=sol` finds `--mode=soll`. Close
 * means at most two edits, and at most half the length of the name without its dashes.
 */
export function nearestFlag(flag, known) {
  const limit = Math.min(2, Math.ceil(nameOf(flag).replace(/^--/, '').length / 2));
  let best = null;
  for (const candidate of known) {
    const whole = editDistance(flag, candidate);
    const score = Math.min(whole, editDistance(nameOf(flag), nameOf(candidate)));
    if (score > limit) continue;
    if (!best || score < best.score || (score === best.score && whole < best.whole)) best = { candidate, score, whole };
  }
  return best ? best.candidate : null;
}

/** `unknown flag --strcit; did you mean --strict?` (without the suggestion when no flag is close). */
export function unknownFlagMessage(flag, known) {
  const near = nearestFlag(flag, known);
  return `unknown flag ${flag}${near ? `; did you mean ${near}?` : ''}`;
}
