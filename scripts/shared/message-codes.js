/**
 * The registry of message codes.
 *
 * A code names a kind of message, not its wording. A text carrier keeps its string and leads with
 * `[<code>] `; an object carrier (a schema-gate entry, a finding, a notice, an HTTP error body)
 * carries the code as a field of its own; a thrown error carries it as `messageCode`.
 * `message-codes.test.js` fences the sources: every bracketed code literal and every `coded(…)` /
 * `withCode(…)` names a code of this registry, and every code has a row in the "Message codes"
 * section of references/api-reference.md.
 *
 * No dependencies. Families: `catalogue` (C), `format` (F), `hint` (H), `migrate` (MG), `notice` (N).
 */

const entry = (family, summary) => Object.freeze({ family, summary });

export const MESSAGE_CODES = Object.freeze({
  C01: entry('catalogue', 'a reference to an actor or unit that the catalogue does not have, or assignments without a catalogue; a reference to an actor or unit that names a system or data item'),
  C02: entry('catalogue', 'an actor\'s unit is a role, not a unit'),
  C03: entry('catalogue', 'an id occurs more than once in the catalogue (actors, systems and data share one id space)'),
  C04: entry('catalogue', 'an assignment type outside the scheme, or more than one performer on a node'),
  C05: entry('catalogue', 'an assignment type not allowed on this kind of node'),
  C06: entry('catalogue', 'the responsibility scheme is unknown or malformed, or a count rule names an unknown type, itself, or lets the performer occur twice'),
  C07: entry('catalogue', 'units nest in a cycle: partOf leads back to the unit it started from'),
  C09: entry('catalogue', 'a step\'s assignments break a count rule of the responsibility scheme (more of a type than its max, or a type without one of the types it requires); information, never an error'),
  C10: entry('catalogue', 'a lane id collides with another id of the model'),
  C11: entry('catalogue', 'the catalogue cannot be read: missing, not a regular file, too large, not JSON, or an empty path'),
  C12: entry('catalogue', 'the catalogue content is refused: bounds or catalogue schema, also model-carried actors'),
  C13: entry('catalogue', 'the catalogue source is wrong for a 2.x model: a path without an object, the process file changing the scheme of a catalogue, or a catalog field on stdin'),
  C14: entry('catalogue', 'a system reference that names no system of the catalogue (an unknown id, an actor id, a data id), or systems without a catalogue'),
  C15: entry('catalogue', 'a step field on a node that cannot carry it: system off a task, data access off an activity'),
  C16: entry('catalogue', 'a data access that names no data item of the catalogue (an unknown id, an actor or system id), lists the same access twice or both recorded and not recorded, or data without a catalogue'),
  C17: entry('catalogue', 'an id derived for a data reference, its connection, placeholder, data object or data store collides with another id of the model'),
  F01: entry('format', 'a format 2.0 schema violation (one per schema error)'),
  F02: entry('format', 'a $schemaVersion of the 2 line other than "2.0", "2.1" and "2.2"'),
  F03: entry('format', 'format 2.0 is not accepted at this entry point'),
  F04: entry('format', 'an option or mode that is not available for format 2.0'),
  F05: entry('format', 'a decisions option that fails the Decision-Core schema'),
  F06: entry('format', 'a field of a later 2.x version in a model that declares an earlier one (system, systems, data or dataAccess in a "2.0" model, or control in a "2.0" or "2.1" model)'),
  H01: entry('hint', 'a join gateway was derived in front of a node that more than one flow enters, or split off a mixed gateway'),
  H02: entry('hint', 'a node has no performer and is placed in the unassigned lane'),
  H03: entry('hint', 'an automatic step has no performer and is placed in its neighbour\'s lane (view default; lanes.automatic "lane" gives it a lane of its own, H19)'),
  H04: entry('hint', 'the unit of a performer is not recorded'),
  H05: entry('hint', 'a lane name is longer than the lane name limit'),
  H06: entry('hint', 'a process has nothing the view forms lanes from (no performer; in the system view no system), so no lanes'),
  H07: entry('hint', 'migrate: a lane or a role became an actor without kind; check its kind'),
  H08: entry('hint', 'a node has no neighbour with a lane (or a boundary event no host with a lane) and is placed in the placeholder lane (unassigned; in the system view the system-not-recorded lane)'),
  H09: entry('hint', 'a catalogue entry (actor, system or data item) is replaced by an entry of the process file'),
  H10: entry('hint', 'the marker of an event was inferred from its name, under the declared language'),
  H11: entry('hint', 'the name of an event gave a marker before a language was declared and gives none or another one under it'),
  H12: entry('hint', 'the declared language has no naming conventions, so the naming rules M01, M05 and M06 are skipped'),
  H13: entry('hint', 'the task names follow the naming convention of another registered language than the declared one'),
  H14: entry('hint', 'task names pass the naming convention only because their first word is not on the verb list of the declared language'),
  H15: entry('hint', 'a message flow crosses an uninvolved participant in every order of the stacked participants; its DI05 does not fail --strict'),
  H16: entry('hint', 'a label is still broken inside a word: no blank, hyphen, soft hyphen or hyphenation point fits the line'),
  H17: entry('hint', 'a message start, catch or boundary event or a receive task has no incoming message flow in a model with more than one participant'),
  H18: entry('hint', 'a flow crosses a label, an edge label sits nearer to a foreign shape than to its own flow, or two labels overlap or nearly touch'),
  H19: entry('hint', 'an automatic step has no performer and is placed in the automatic lane (view option lanes.automatic "lane")'),
  H20: entry('hint', 'a task or other activity has no recorded system and is placed in the system-not-recorded lane (system view)'),
  H21: entry('hint', 'a data item used by a step has no recorded kind and is drawn as a data object'),
  H22: entry('hint', 'a step a view names to hide stays visible (its kind, its flows or its place keep it), or the view names a step the model does not have'),
  H23: entry('hint', 'a message flow of a hidden step now starts or ends at the step\'s pool instead, or a text annotation that belonged only to hidden steps is left out'),
  H24: entry('hint', 'a gateway stays drawn although, after hiding, all its branches lead to one node'),
  H25: entry('hint', 'an element uses a feature the BPMN XML does not carry (isAdHoc on an element that is no subProcess, the event marker multiple or parallelMultiple): the .bpmn and a re-import lose it; the SVG draws it, except inside a collapsed subprocess'),
  H26: entry('hint', 'a rule set names a former rule id; the setting applies to the renamed rule'),
  H27: entry('hint', 'a rule set names a deprecated rule'),
  H28: entry('hint', 'a rule set names a removed rule; the setting has no effect'),
  H29: entry('hint', 'rules new since the generator version a rule set was last checked against'),
  H30: entry('hint', 'the model declares no language and the rule set has several: a language-bound rule is not checked'),
  H31: entry('hint', 'no language pack, or no word list, for the check language: a rule that needs word lists is not checked'),
  H32: entry('hint', 'K01 cannot decide an approval step'),
  H33: entry('hint', 'an approval step declares that a second person of the same role approves'),
  H34: entry('hint', 'a step looks like an approval by its name but carries no control marking'),
  H35: entry('hint', 'an ad hoc subprocess contains a start or end event, or no activity'),
  MG01: entry('migrate', 'migrate refuses the input: not a valid 1.x model (a format 2.x model included), an id that occurs more than once in the document, a process or pool id outside the 2.0 pattern, a malformed catalogue, or a translation that fails the final self-check (the format 2.0 gate, the catalogue schema, the catalogue check including a derived data id that collides, or the lane formation of the lane comparison)'),
  MG02: entry('migrate', 'a field format 2.x cannot hold (a system off a task, a field of a data node other than name, isCollection, lane and role, a sequence or message flow touching a data node, an association linking one to anything but an activity); refused, or dropped and listed with dropUnsupported'),
  MG03: entry('migrate', 'an activity\'s role differs from its lane: the role\'s actor (a role actor, or the lane actor of the same process the role names) performs it; also says when that role actor gets no unit because its activities sit in several lanes'),
  MG04: entry('migrate', 'an event or gateway lands in another lane under the inheritance rule (view rollen) than in the 1.x model'),
  MG05: entry('migrate', 'an activity without a lane in a process with lanes (no assignment, or its role\'s actor as performer), or a role dropped from a node that gets no assignment'),
  MG06: entry('migrate', 'an id was renamed to fit format 2.0 (no actor id, or a collision with another actor id or a system or data id of the catalogue; a data node id that is no catalogue id or collides, renamed by the lane slug rule with the prefix D_), or a process without id was given one'),
  MG07: entry('migrate', 'a lane, role, system or data node was mapped by its exact name to an actor, system or data item of the given catalogue (the first one when several share the name)'),
  MG08: entry('migrate', 'a system text became a system of the catalogue supplement (once per distinct name)'),
  MG09: entry('migrate', 'a data node became a data item of the catalogue supplement (once per item; data nodes of the same name and kind become one item)'),
  MG10: entry('migrate', 'a data node is linked to no activity: its data item stays in the catalogue and is not drawn, unless another data node of that item is linked'),
  N01: entry('notice', 'a format 2.0 import notice'),
  N02: entry('notice', 'a reduced-view import notice'),
  N03: entry('notice', 'an imported ad hoc subprocess has an ordering, a completion condition or a cancel setting the model has no field for'),
});

const CODE_PREFIX = /^\[([A-Z]{1,2}\d{2})\] /;

/** `[code] text`; throws for a code that is not registered. */
export function coded(code, text) {
  if (!Object.hasOwn(MESSAGE_CODES, code)) throw new Error(`unregistered message code "${code}"`);
  return `[${code}] ${text}`;
}

/** The registered code of a leading bracketed one- or two-letter code prefix, else null. */
export function codeOf(text) {
  if (typeof text !== 'string') return null;
  const m = CODE_PREFIX.exec(text);
  return m && Object.hasOwn(MESSAGE_CODES, m[1]) ? m[1] : null;
}

/**
 * Sets `err.messageCode` and prefixes `err.message` with `[code] ` unless it already carries that
 * prefix. The class and any class code (`err.code`) stay. Returns `err`.
 */
export function withCode(err, code) {
  if (!Object.hasOwn(MESSAGE_CODES, code)) throw new Error(`unregistered message code "${code}"`);
  err.messageCode = code;
  const prefix = `[${code}] `;
  if (!err.message.startsWith(prefix)) err.message = prefix + err.message;
  return err;
}
