/**
 * applyLabelBreaks: U+00AD at the hyphenation points of the words that cannot fit their box, on a
 * pipeline-internal copy of the model; withOriginalText gives the names back for the XML.
 */

import { describe, test, expect } from '@jest/globals';
import { breakableText, applyLabelBreaks, withOriginalText } from './label-breaks.js';
import { hyphenationPoints } from '../shared/hyphenate.js';
import { lineWidth, layoutText } from '../shared/text-layout.js';

const SHY = '\u00AD';
const TASK_BOX = { fontSize: 12, wrapWidth: 86 };
const EXT_BOX = { fontSize: 11, wrapWidth: 90 };

/** `word` with U+00AD before each index of `points`. */
function withPoints(word, points) {
  let out = '';
  for (let i = 0; i < word.length; i++) out += (points.includes(i) ? SHY : '') + word[i];
  return out;
}
const hyphenated = (word, language = 'de') => withPoints(word, hyphenationPoints(word, language));

function lendingModel(extra = {}) {
  return {
    language: 'de',
    lanes: [{ id: 'l1', name: 'Fernleihbestellungsbearbeitungsstelle', nodes: ['s', 't1', 't2', 'gw', 'sp', 'e'] }],
    nodes: [
      { id: 's', type: 'startEvent', name: 'Bestellung eingegangen' },
      { id: 't1', type: 'userTask', name: 'Fernleihbestellung prüfen' },
      { id: 't2', type: 'task', name: 'Medium prüfen' },
      { id: 'gw', type: 'exclusiveGateway', name: 'Sitzplatzkontingent erschöpft?' },
      {
        id: 'sp', type: 'subProcess', isExpanded: true, name: 'Mahngebührenberechnungsverfahren',
        nodes: [
          { id: 'sp_s', type: 'startEvent', name: 'Start' },
          { id: 'sp_t', type: 'task', name: 'Reservierungsbestätigung versenden' },
          { id: 'sp_e', type: 'endEvent', name: 'Raumbelegungsübersicht erledigt' },
        ],
        edges: [
          { id: 'sp_f1', source: 'sp_s', target: 'sp_t' },
          { id: 'sp_f2', source: 'sp_t', target: 'sp_e', label: 'Reservierungsbestätigung' },
        ],
      },
      { id: 'e', type: 'endEvent', name: 'Ende' },
    ],
    edges: [
      { id: 'f1', source: 's', target: 't1' },
      { id: 'f2', source: 't1', target: 't2' },
      { id: 'f3', source: 't2', target: 'gw' },
      { id: 'f4', source: 'gw', target: 'sp', label: 'Mahngebührenberechnung' },
      { id: 'f5', source: 'sp', target: 'e', label: 'ja' },
    ],
    ...extra,
  };
}

const node = (lc, id) => {
  const find = (nodes) => {
    for (const n of nodes) {
      if (n.id === id) return n;
      const inner = n.nodes && find(n.nodes);
      if (inner) return inner;
    }
    return null;
  };
  return find(lc.nodes);
};

describe('breakableText', () => {
  test('a word that fits is untouched and the same string comes back', () => {
    const text = 'Medium prüfen';
    expect(breakableText(text, TASK_BOX, 'de')).toBe(text);
  });

  test('a word that does not fit gets U+00AD at its hyphenation points', () => {
    const out = breakableText('Fernleihbestellung prüfen', TASK_BOX, 'de');
    expect(out).toBe(`${hyphenated('Fernleihbestellung')} prüfen`);
    expect(out.replaceAll(SHY, '-')).toBe('Fern-leih-be-stel-lung prüfen');
  });

  test('the fit test is the renderer\'s: width below round(wrapWidth) fits', () => {
    const word = 'Fernleihbestellung';
    const w = lineWidth(word, 12);
    expect(breakableText(word, { fontSize: 12, wrapWidth: Math.round(w) }, 'de')).not.toBe(word);
    expect(breakableText(word, { fontSize: 12, wrapWidth: Math.round(w) + 1 }, 'de')).toBe(word);
  });

  test.each(['E-Verlängerungen', 'E-Ausleihvorgang', 'E-Medienausgabe'])('%s: a last fragment that fits as drawn is not hyphenated', (word) => {
    expect(breakableText(word, TASK_BOX, 'de')).toBe(word);
    const style = { fontSize: 12, lineHeight: 1.2, wrapWidth: 86 };
    expect(layoutText(word, { ...style, wordBreaks: true })).toEqual(layoutText(word, style));
  });

  test('a fragment ending in "/" is tested with the "/"', () => {
    const word = 'Ausleihe/Rückgabe';
    const wrapWidth = Math.round(lineWidth('Ausleihe/', 12)); // "Ausleihe/" does not fit, "Ausleihe" does
    expect(breakableText(word, { fontSize: 12, wrapWidth }, 'de')).not.toBe(word);
  });

  test('a language other than de/en changes nothing', () => {
    const text = 'Fernleihbestellung prüfen';
    for (const language of [undefined, null, '', 'fr', 'de-AT', 'DE']) {
      expect(breakableText(text, TASK_BOX, language)).toBe(text);
    }
  });

  test('a fragment that fits with a trailing hyphen is not hyphenated', () => {
    // "Ausleihe/Rückgabeverbuchung": "Ausleihe/" and the rest are fragments of their own.
    const out = breakableText('Ausleihe/Rückgabeverbuchung', TASK_BOX, 'de');
    expect(out.startsWith('Ausleihe/Rück')).toBe(true);
    expect(out.slice(0, 'Ausleihe/'.length)).toBe('Ausleihe/');
    expect(out).toContain(SHY);
    expect(out).not.toContain('/' + SHY);
  });

  test('an author\'s U+00AD splits the word; the fragments are hyphenated alone and it is kept', () => {
    const word = `Fernleihbestellung${SHY}Mahngebührenberechnung`;
    const out = breakableText(word, TASK_BOX, 'de');
    expect(out).toBe(`${hyphenated('Fernleihbestellung')}${SHY}${hyphenated('Mahngebührenberechnung')}`);
  });

  test('an author\'s U+00AD between short fragments adds nothing: same string', () => {
    const text = `Raum${SHY}buchung`;
    expect(breakableText(text, EXT_BOX, 'de')).toBe(text);
  });

  test('a fragment ending in a hyphen: only the long fragment gets points', () => {
    const out = breakableText('Fernleihbestellung-Mahngebührenberechnung', EXT_BOX, 'de');
    expect(out).toBe(`${hyphenated('Fernleihbestellung')}-${hyphenated('Mahngebührenberechnung')}`);
  });

  test('English rules for an English text (pinned)', () => {
    // "interlibrary" fits 86 px and stays whole; "acknowledgement" gets the English points.
    const out = breakableText('Send interlibrary acknowledgement', TASK_BOX, 'en');
    expect(out.replaceAll(SHY, '-')).toBe('Send interlibrary ack-now-le-dge-ment');
    expect(out).toBe(`Send interlibrary ${hyphenated('acknowledgement', 'en')}`);
  });
});

describe('applyLabelBreaks, single process', () => {
  test('task text with a fixed box (86 px) gets points; a text that fits stays', () => {
    const lc = lendingModel();
    const originals = applyLabelBreaks(lc, 'de');
    expect(node(lc, 't1').name).toBe(`${hyphenated('Fernleihbestellung')} prüfen`);
    expect(node(lc, 't1').name.replaceAll(SHY, '-')).toBe('Fern-leih-be-stel-lung prüfen');
    expect(node(lc, 't2').name).toBe('Medium prüfen');
    expect(originals.nodes.get('t1')).toBe('Fernleihbestellung prüfen');
    expect(originals.nodes.has('t2')).toBe(false);
  });

  test('a gateway is measured in the 90 px edge-label box', () => {
    const lc = lendingModel();
    applyLabelBreaks(lc, 'de');
    expect(node(lc, 'gw').name).toBe(`${hyphenated('Sitzplatzkontingent')} erschöpft?`);
    expect(node(lc, 'gw').name).toContain(SHY);
  });

  test('an event is measured in the 90 px box: a word between 86 and 90 px is not broken', () => {
    const lc = lendingModel();
    applyLabelBreaks(lc, 'de');
    expect(node(lc, 's').name).toBe('Bestellung eingegangen');
    expect(node(lc, 'sp_e').name).toBe(`${hyphenated('Raumbelegungsübersicht')} erledigt`);
  });

  test('nested subprocess children and their edges are walked', () => {
    const lc = lendingModel();
    const originals = applyLabelBreaks(lc, 'de');
    expect(node(lc, 'sp_t').name).toBe(`${hyphenated('Reservierungsbestätigung')} versenden`);
    expect(originals.nodes.get('sp_t')).toBe('Reservierungsbestätigung versenden');
    expect(lc.nodes.find((n) => n.id === 'sp').edges[1].label).toBe(hyphenated('Reservierungsbestätigung'));
    expect(originals.edges.get('sp_f2')).toBe('Reservierungsbestätigung');
  });

  test('an expanded subprocess title and a lane name stay unchanged, however long', () => {
    const lc = lendingModel();
    const originals = applyLabelBreaks(lc, 'de');
    expect(node(lc, 'sp').name).toBe('Mahngebührenberechnungsverfahren');
    expect(lc.lanes[0].name).toBe('Fernleihbestellungsbearbeitungsstelle');
    expect(originals.nodes.has('sp')).toBe(false);
  });

  test('a collapsed subprocess and a call activity are measured like a task', () => {
    const lc = lendingModel();
    lc.nodes.push({ id: 'cs', type: 'subProcess', name: 'Fernleihbestellung prüfen' });
    lc.nodes.push({ id: 'ca', type: 'callActivity', name: 'Fernleihbestellung prüfen' });
    lc.nodes.push({ id: 'es', type: 'subProcess', isExpanded: true, name: 'Fernleihbestellung prüfen', nodes: [{ id: 'es_s', type: 'startEvent', name: 'Start' }] });
    applyLabelBreaks(lc, 'de');
    expect(node(lc, 'cs').name).toContain(SHY);
    expect(node(lc, 'ca').name).toContain(SHY);
    expect(node(lc, 'es').name).not.toContain(SHY);
  });

  test('a sequence flow label that cannot fit gets points; a short one stays', () => {
    const lc = lendingModel();
    const originals = applyLabelBreaks(lc, 'de');
    const f4 = lc.edges.find((e) => e.id === 'f4');
    expect(f4.label).toBe(hyphenated('Mahngebührenberechnung'));
    expect(f4.label).toContain(SHY);
    expect(lc.edges.find((e) => e.id === 'f5').label).toBe('ja');
    expect([...originals.edges.keys()].sort()).toEqual(['f4', 'sp_f2']);
  });

  test('a text annotation: a word wider than 166 px gets points, a narrower one stays', () => {
    const lc = lendingModel();
    const wide = 'Fernleihbestellungsbearbeitungsrichtlinie'; // > 166 px at 12 px
    const narrow = 'Fernleihbestellungsprüfung'; // < 166 px at 12 px
    expect(lineWidth(wide, 12)).toBeGreaterThan(166);
    expect(lineWidth(narrow, 12)).toBeLessThan(166);
    lc.nodes.push({ id: 'ta1', type: 'textAnnotation', name: wide });
    lc.nodes.push({ id: 'ta2', type: 'textAnnotation', name: narrow });
    applyLabelBreaks(lc, 'de');
    expect(node(lc, 'ta1').name).toBe(hyphenated(wide));
    expect(node(lc, 'ta1').name).toContain(SHY);
    expect(node(lc, 'ta2').name).toBe(narrow);
  });

  test('data object, data store and group use the edge-label box', () => {
    const lc = lendingModel();
    lc.nodes.push({ id: 'do', type: 'dataObjectReference', name: 'Raumbelegungsübersicht' });
    lc.nodes.push({ id: 'ds', type: 'dataStoreReference', name: 'Reservierungsbestätigung' });
    lc.nodes.push({ id: 'gr', type: 'group', name: 'Sitzplatzkontingent' });
    applyLabelBreaks(lc, 'de');
    expect(node(lc, 'do').name).toBe(hyphenated('Raumbelegungsübersicht'));
    expect(node(lc, 'ds').name).toBe(hyphenated('Reservierungsbestätigung'));
    expect(node(lc, 'gr').name).toBe(hyphenated('Sitzplatzkontingent'));
  });

  test('an edge without an id is given one, like every consumer does, and handled', () => {
    const lc = lendingModel();
    delete lc.edges[3].id;
    const originals = applyLabelBreaks(lc, 'de');
    expect(lc.edges[3].id).toBe('flow_gw_sp');
    expect(originals.edges.get('flow_gw_sp')).toBe('Mahngebührenberechnung');
  });

  test('language en: the German words get the English rules\' points or none (pinned)', () => {
    const lc = lendingModel();
    const originals = applyLabelBreaks(lc, 'en');
    expect(node(lc, 't1').name).toBe(`${hyphenated('Fernleihbestellung', 'en')} prüfen`);
    expect(node(lc, 't1').name.replaceAll(SHY, '-')).toBe('Fern-leih-bes-tel-lung prüfen');
    expect(node(lc, 't2').name).toBe('Medium prüfen');
    expect([...originals.nodes.keys()].sort()).toEqual(['gw', 'sp_e', 'sp_t', 't1']);
    expect([...originals.edges.keys()].sort()).toEqual(['f4', 'sp_f2']);
  });

  test.each([undefined, null, 'fr', 'de-AT', ''])('language %p: no change, empty maps', (language) => {
    const lc = lendingModel();
    const before = structuredClone(lc);
    const originals = applyLabelBreaks(lc, language);
    expect(lc).toEqual(before);
    expect(originals.nodes.size + originals.edges.size + originals.messageFlows.size).toBe(0);
  });
});

function twoPoolModel() {
  return {
    language: 'de',
    pools: [
      {
        id: 'p_user', name: 'Leserservice',
        lanes: [{ id: 'l_user', name: 'Leserservicebearbeitung', nodes: ['u_s', 'u_t', 'u_e'] }],
        nodes: [
          { id: 'u_s', type: 'startEvent', name: 'Bedarf erkannt' },
          { id: 'u_t', type: 'sendTask', name: 'Fernleihbestellung versenden' },
          { id: 'u_e', type: 'endEvent', name: 'Bestellung versendet' },
        ],
        edges: [
          { id: 'u_f1', source: 'u_s', target: 'u_t' },
          { id: 'u_f2', source: 'u_t', target: 'u_e', label: 'Mahngebührenberechnung' },
        ],
      },
      {
        id: 'p_lib', name: 'Bibliothek',
        lanes: [{ id: 'l_lib', name: 'Medienverwaltung', nodes: ['b_s', 'b_t', 'b_e'] }],
        nodes: [
          { id: 'b_s', type: 'startEvent', name: 'Bestellung erhalten', marker: 'message' },
          { id: 'b_t', type: 'userTask', name: 'Reservierungsbestätigung erstellen' },
          { id: 'b_e', type: 'endEvent', name: 'Ende' },
        ],
        edges: [
          { id: 'b_f1', source: 'b_s', target: 'b_t' },
          { id: 'b_f2', source: 'b_t', target: 'b_e' },
        ],
      },
    ],
    messageFlows: [
      { id: 'm1', source: 'u_t', target: 'b_s', name: 'Mahngebührenberechnung' },
      { id: 'm2', source: 'b_t', target: 'u_e', name: 'Rückmeldung' },
      { id: 'm3', source: 'b_t', target: 'u_e' },
    ],
  };
}

describe('applyLabelBreaks, pools and message flows', () => {
  test('walks every pool, its edges and the message flows; message flows are keyed by index', () => {
    const lc = twoPoolModel();
    const originals = applyLabelBreaks(lc, 'de');
    expect(lc.pools[0].nodes[1].name).toBe(`${hyphenated('Fernleihbestellung')} versenden`);
    expect(lc.pools[1].nodes[1].name).toBe(`${hyphenated('Reservierungsbestätigung')} erstellen`);
    expect(lc.pools[0].edges[1].label).toBe(hyphenated('Mahngebührenberechnung'));
    expect(lc.messageFlows[0].name).toBe(hyphenated('Mahngebührenberechnung'));
    expect(lc.messageFlows[0].name).toContain(SHY);
    expect(lc.messageFlows[1].name).toBe('Rückmeldung');
    expect(lc.messageFlows[2].name).toBeUndefined();
    expect([...originals.messageFlows]).toEqual([[0, 'Mahngebührenberechnung']]);
    expect([...originals.nodes.keys()].sort()).toEqual(['b_t', 'u_t']);
    expect([...originals.edges.keys()]).toEqual(['u_f2']);
  });

  test('pool and lane names stay unchanged', () => {
    const lc = twoPoolModel();
    lc.pools[0].name = 'Fernleihbestellungsannahmestelle';
    applyLabelBreaks(lc, 'de');
    expect(lc.pools[0].name).toBe('Fernleihbestellungsannahmestelle');
    expect(lc.pools[0].lanes[0].name).toBe('Leserservicebearbeitung');
  });

  test('a message flow label is measured in the 90 px box', () => {
    const lc = twoPoolModel();
    lc.messageFlows[1].name = 'Raumbelegungsübersicht';
    const originals = applyLabelBreaks(lc, 'de');
    expect(lc.messageFlows[1].name).toBe(hyphenated('Raumbelegungsübersicht'));
    expect(originals.messageFlows.get(1)).toBe('Raumbelegungsübersicht');
  });
});

describe('withOriginalText', () => {
  test.each([['lending model', lendingModel], ['two pools', twoPoolModel]])('%s: restores every changed field', (_, build) => {
    const original = build();
    const lc = build();
    const originals = applyLabelBreaks(lc, 'de');
    expect(lc).not.toEqual(original);
    const restored = withOriginalText(lc, originals);
    expect(restored).toEqual(original);
    expect(restored).not.toBe(lc);
  });

  test('leaves its argument untouched', () => {
    const lc = twoPoolModel();
    const originals = applyLabelBreaks(lc, 'de');
    const before = structuredClone(lc);
    const clone = withOriginalText(lc, originals);
    expect(lc).toEqual(before);
    clone.pools[0].nodes[1].name = 'changed';
    expect(lc).toEqual(before);
  });

  test('an id that occurs twice: both elements are left untouched', () => {
    const lc = lendingModel();
    lc.edges[3].id = 'f5'; // f4 and f5 now share an id; f4 carries the long label
    lc.nodes.push({ id: 't1', type: 'task', name: 'Fernleihbestellung prüfen' });
    const originals = applyLabelBreaks(lc, 'de');
    expect(lc.edges[3].label).toBe('Mahngebührenberechnung');
    expect(lc.nodes.filter((n) => n.id === 't1').map((n) => n.name)).toEqual(['Fernleihbestellung prüfen', 'Fernleihbestellung prüfen']);
    expect(originals.edges.has('f5')).toBe(false);
    expect(originals.nodes.has('t1')).toBe(false);
  });

  test('no changes: an equal clone', () => {
    const lc = lendingModel();
    const originals = applyLabelBreaks(lc, 'fr');
    const clone = withOriginalText(lc, originals);
    expect(clone).toEqual(lc);
    expect(clone).not.toBe(lc);
  });

  test('keeps the node order of the argument', () => {
    const lc = lendingModel();
    const originals = applyLabelBreaks(lc, 'de');
    lc.nodes.reverse();
    expect(withOriginalText(lc, originals).nodes.map((n) => n.id)).toEqual(lc.nodes.map((n) => n.id));
  });
});

describe('applyLabelBreaks, a cut the break points cannot remove', () => {
  // The run of W has no break point; with it in the label the layout keeps its Text.js result,
  // which would draw the added U+00AD and move the cut of the other word.
  const STUCK = 'WWWWWWWWWWWWWW-Bestätigungsschreiben';
  const MIXED = 'Reservierungsbestätigung WWWWWWWWWWWWWWWW';
  const model = () => ({
    language: 'de',
    nodes: [
      { id: 't_stuck', type: 'task', name: STUCK },
      { id: 's_stuck', type: 'startEvent', name: STUCK },
      { id: 't_mixed', type: 'task', name: MIXED },
      { id: 't_ok', type: 'task', name: 'Reservierungsbestätigung versenden' },
    ],
    edges: [],
  });

  test('the hyphenated text would cut fewer words but draw the added soft hyphens', () => {
    for (const box of [TASK_BOX, EXT_BOX]) {
      const style = { ...box, lineHeight: 1.2, wordBreaks: true };
      const after = layoutText(breakableText(STUCK, box, 'de'), style);
      expect(after.cuts.length).toBeLessThan(layoutText(STUCK, style).cuts.length);
      expect(after.lines.join('')).toContain(SHY);
    }
  });

  test('such a label keeps its text, in a task box and in an external label box', () => {
    const lc = model();
    const originals = applyLabelBreaks(lc, 'de');
    const byId = Object.fromEntries(lc.nodes.map((n) => [n.id, n.name]));
    expect(byId.t_stuck).toBe(STUCK);
    expect(byId.s_stuck).toBe(STUCK);
    expect(originals.nodes.has('t_stuck')).toBe(false);
    expect(originals.nodes.has('s_stuck')).toBe(false);
    // One word could be hyphenated, the other is still cut: drawn as written, too.
    expect(byId.t_mixed).toBe(MIXED);
    expect(originals.nodes.has('t_mixed')).toBe(false);
    // A label whose every cut goes away is hyphenated as before.
    expect(byId.t_ok).toBe(`${hyphenated('Reservierungsbestätigung')} versenden`);
    expect([...originals.nodes.keys()]).toEqual(['t_ok']);
  });
});
