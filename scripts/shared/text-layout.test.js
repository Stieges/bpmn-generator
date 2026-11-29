import { describe, test, expect } from '@jest/globals';
import { layoutText, lineWidth } from './text-layout.js';

const SHY = '\u00AD';
/** A name written with `~` where it carries a soft hyphen (U+00AD). */
const shy = (s) => s.replaceAll('~', SHY);

// The two BPMN boxes: a task's text (12 px Arial, 100 px shape − 2 × 7 px padding) and an external
// or edge label (11 px Arial, wrapped at 90 px).
const TASK = { fontSize: 12, lineHeight: 1.2, wrapWidth: 86 };
const EXT = { fontSize: 11, lineHeight: 1.2, wrapWidth: 90 };
const words = (style) => ({ ...style, wordBreaks: true });

describe('lineWidth', () => {
  test('a soft hyphen has no width', () => {
    expect(lineWidth(`a${SHY}b`, 12)).toBe(lineWidth('ab', 12));
    expect(lineWidth(shy('Raum~be~le~gungs~über~sicht'), 11)).toBe(lineWidth('Raumbelegungsübersicht', 11));
  });
});

describe('layoutText without wordBreaks: the Text.js port, as before', () => {
  // Results of the port before the second breaker existed.
  test.each([
    ['Fernleihbestellung eingegangen', EXT, { lines: ['Fernleihbestellu', 'ng eingegangen'], w: 78.892, h: 27, cuts: ['Fernleihbestellung'] }],
    ['Ausleihe/Rückgabeverbuchung erfassen', TASK, { lines: ['Ausleihe/Rück', 'gabeverbuchu', 'ng erfassen'], w: 76.692, h: 44, cuts: ['Ausleihe/Rückgabeverbuchung'] }],
    [shy('Reservierungs~bestätigung versenden'), TASK, { lines: ['Reservierungs-', 'bestätigung', 'versenden'], w: 81.348, h: 44, cuts: [] }],
    [shy('Raumbelegungs~übersicht prüfen'), TASK, { lines: ['Raumbelegung', shy('s~übersicht'), 'prüfen'], w: 81.372, h: 44, cuts: ['Raumbelegungs'] }],
    ['Kosten-Nutzen-Analyse durchführen', EXT, { lines: ['Kosten-Nutzen-', 'Analyse', 'durchführen'], w: 76.417, h: 40, cuts: [] }],
    ['Medium prüfen', TASK, { lines: ['Medium prüfen'], w: 80.028, h: 15, cuts: [] }],
    ['Rückgabe\nverbuchen', EXT, { lines: ['Rückgabe', 'verbuchen'], w: 51.359, h: 27, cuts: [] }],
    ['', EXT, { lines: [''], w: 0, h: 14, cuts: [] }],
  ])('%j', (text, style, expected) => {
    expect(layoutText(text, style)).toEqual(expected);
    expect(layoutText(text, { ...style, wordBreaks: false })).toEqual(expected);
  });
});

describe('layoutText with wordBreaks', () => {
  // The names carry U+00AD at the hyphenation points of their overlong word
  // (hyphenate.js `hyphenationPoints`), as the BPMN pre-pass writes them.
  test.each([
    ['Fern~leih~be~stel~lung prüfen', TASK, ['Fernleihbestel-', 'lung prüfen']],
    ['Mahn~ge~büh~ren~be~rech~nung starten', TASK, ['Mahngebühren-', 'berechnung', 'starten']],
    ['Raum~be~le~gungs~über~sicht aktualisieren', TASK, ['Raumbele-', 'gungsübersicht', 'aktualisieren']],
    ['Re~ser~vie~rungs~be~stä~ti~gung versenden', TASK, ['Reservierungs-', 'bestätigung', 'versenden']],
    ['La~ger~be~stands~prü~fung durchführen', TASK, ['Lagerbestands-', 'prüfung', 'durchführen']],
    ['Bi~bli~otheks~aus~weis sperren', TASK, ['Bibliotheksaus-', 'weis sperren']],
    ['Ausleihe/Rück~ga~be~ver~bu~chung erfassen', TASK, ['Ausleihe/Rück-', 'gabeverbu-', 'chung erfassen']],
    ['Sitz~platz~kon~tin~gent erschöpft?', EXT, ['Sitzplatzkontin-', 'gent erschöpft?']],
    ['Send interlibrary ack~now~le~dge~ment', TASK, ['Send', 'interlibrary', 'acknowledge-', 'ment']],
    ['Raum~be~le~gungs~übersicht prüfen', TASK, ['Raumbele-', 'gungsübersicht', 'prüfen']],
  ])('%j', (name, style, lines) => {
    const r = layoutText(shy(name), words(style));
    expect(r.lines).toEqual(lines);
    expect(r.cuts).toEqual([]);
    expect(r.h).toBe(Math.ceil(lines.length * style.fontSize * style.lineHeight));
    expect(r.w).toBe(Math.max(...lines.map((l) => lineWidth(l, style.fontSize))));
    expect(r.lines.join('')).not.toContain(SHY);
  });

  test('a word that fits its line is not cut, even where Text.js cuts it', () => {
    expect(layoutText('Fernleihbestellung eingegangen', words(EXT)))
      .toEqual({ lines: ['Fernleihbestellung', 'eingegangen'], w: lineWidth('Fernleihbestellung', 11), h: 27, cuts: [] });
  });

  test('a word without a break point that is wider than the line: exactly the Text.js result', () => {
    for (const [text, style] of [
      ['Lagerbestandsprüfungsverfahrensanweisung', TASK],
      ['Mahngebührenberechnungsübersicht anfordern', EXT],
    ]) expect(layoutText(text, words(style))).toEqual(layoutText(text, style));
    expect(layoutText('Lagerbestandsprüfungsverfahrensanweisung', words(TASK)).cuts).toEqual(['Lagerbestandsprüfungsverfahrensanweisung']);
  });

  test('an unavoidable cut stays where Text.js puts it (the greedy breaker would not cut fewer words)', () => {
    // "Raumbelegungs-" does not fit the task line, so both breakers cut that fragment.
    const text = shy('Raumbelegungs~übersicht prüfen');
    expect(layoutText(text, words(TASK))).toEqual(layoutText(text, TASK));
    expect(layoutText(text, words(TASK)).cuts).toEqual(['Raumbelegungs']);
  });

  test('a name with a soft hyphen that fits on one line: as without wordBreaks, the soft hyphen stays', () => {
    for (const [text, style] of [[shy('Raum~buchung'), TASK], [shy('Medien~rückgabe'), EXT]]) {
      const r = layoutText(text, words(style));
      expect(r).toEqual(layoutText(text, style));
      expect(r.lines).toEqual([text]);
    }
  });

  test('the slash is a break point: a fragment after it may start the next line', () => {
    expect(layoutText('Fernleihe/Rückgabe', TASK).cuts).toEqual(['Fernleihe/Rückgabe']);
    expect(layoutText('Fernleihe/Rückgabe', words(TASK))).toEqual({
      lines: ['Fernleihe/', 'Rückgabe'], w: lineWidth('Rückgabe', 12), h: 29, cuts: [],
    });
  });

  test('a taken soft hyphen is drawn as "-", one not taken disappears', () => {
    const r = layoutText(shy('Sitz~platz~kon~tin~gent erschöpft?'), words(EXT));
    expect(r.lines[0].endsWith('-')).toBe(true);
    for (const l of r.lines) expect(l).not.toContain(SHY);
    expect(r.lines.join(' ').replaceAll('- ', '')).toBe('Sitzplatzkontingent erschöpft?');
  });

  test('explicit line breaks still split paragraphs', () => {
    expect(layoutText('Fernleihbestellung eingegangen\nRückgabe', words(EXT)).lines)
      .toEqual(['Fernleihbestellung', 'eingegangen', 'Rückgabe']);
  });

  test('a hard cut in the greedy breaker is named in cuts without U+00AD, once', () => {
    // Text.js cuts two words here, the greedy breaker one ("Fernleihbestellung" fits its line).
    const text = shy('Fernleihbestellung Lagerbestandsprüfungsverfahrensanweisung~liste');
    expect(layoutText(text, EXT).cuts).toHaveLength(2);
    const r = layoutText(text, words(EXT));
    expect(r.cuts).toEqual(['Lagerbestandsprüfungsverfahrensanweisung']);
    expect(r.lines[0]).toBe('Fernleihbestellung');
    for (const l of r.lines) {
      expect(l).not.toContain(SHY);
      expect(lineWidth(l, 11) < 90 || l.length < 2).toBe(true);
    }
    expect(r.lines.join('').replaceAll('-', '')).toBe('FernleihbestellungLagerbestandsprüfungsverfahrensanweisungliste');
  });
});

describe('layoutText ends for a text of soft hyphens in a box narrower than 0.5 px', () => {
  test.each([
    ['\u00AD\u00AD\u00AD', 0], ['\u00AD\n\u00AD\u00AD', 0], ['\u00AD\n\u00AD\u00AD', 0.3],
  ])('%j at %p px', (text, wrapWidth) => {
    for (const wordBreaks of [false, true]) {
      const r = layoutText(text, { fontSize: 12, lineHeight: 1.2, wrapWidth, wordBreaks });
      expect(r.lines.length).toBeGreaterThan(0);
      expect(r.cuts).toEqual([]);
    }
  });
});
