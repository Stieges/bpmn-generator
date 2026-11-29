import { describe, test, expect } from '@jest/globals';
import { hyphenationPoints } from './hyphenate.js';

// Word lists in neutral vocabulary (office, ordering, booking, library), each word written
// with its correct hyphenation points by the 1996/2006 rules.
const MAIN_LIST = [
  'Fern-leih-be-stel-lung', 'Mahn-ge-büh-ren-be-rech-nung', 'Raum-be-le-gungs-über-sicht',
  'Re-ser-vie-rungs-be-stä-ti-gung', 'Aus-leih-frist-ver-län-ge-rung', 'La-ger-be-stands-prü-fung',
  'Bi-b-li-o-theks-aus-weis', 'Sitz-platz-kon-tin-gent', 'Vor-mer-kungs-lis-te',
  'Rück-ga-be-quit-tung', 'Be-stell-ein-gang', 'Be-stell-num-mer', 'Be-stell-über-sicht',
  'Auf-trags-be-stä-ti-gung', 'Auf-trags-ein-gang', 'Auf-trags-num-mer', 'Lie-fer-ter-min',
  'Lie-fer-schein', 'Lie-fe-ran-ten-rech-nung', 'Lie-fe-ran-ten-aus-wahl', 'Lie-fe-rungs-ver-zug',
  'Rech-nungs-ein-gang', 'Rech-nungs-prü-fung', 'Rech-nungs-frei-ga-be', 'Rech-nungs-ad-res-se',
  'Zah-lungs-ein-gang', 'Zah-lungs-er-in-ne-rung', 'Zah-lungs-frist', 'Zah-lungs-frei-ga-be',
  'Zah-lungs-be-din-gun-gen', 'Wa-ren-ein-gang', 'Wa-ren-aus-gang', 'Wa-ren-korb-über-nah-me',
  'Wa-ren-ein-gangs-prü-fung', 'Ver-sand-be-stä-ti-gung', 'Ver-sand-ab-tei-lung', 'Ver-sand-kos-ten',
  'Ver-sand-auf-trag', 'Ein-gangs-rech-nung', 'Ein-gangs-stem-pel', 'Aus-gangs-post',
  'Post-ein-gang', 'Post-aus-gang', 'Kun-den-num-mer', 'Kun-den-an-fra-ge', 'Kun-den-kon-to',
  'Kun-den-ser-vice', 'Kun-den-da-ten', 'Kon-to-aus-zug', 'Kos-ten-stel-le', 'Kos-ten-vor-an-schlag',
  'Preis-an-fra-ge', 'Preis-lis-te', 'Preis-än-de-rung', 'An-ge-bots-er-stel-lung',
  'An-ge-bots-an-fra-ge', 'Be-stell-vor-schlag', 'Ein-kaufs-ab-tei-lung', 'Ein-kaufs-lei-tung',
  'Ar-beits-platz', 'Ar-beits-auf-trag', 'Ar-beits-an-wei-sung', 'Ar-beits-zeit-kon-to',
  'Ab-tei-lungs-lei-tung', 'Ab-we-sen-heits-ka-len-der', 'Ur-laubs-an-trag', 'Ur-laubs-ver-tre-tung',
  'Rei-se-kos-ten-ab-rech-nung', 'Spe-sen-ab-rech-nung', 'Ge-neh-mi-gungs-ver-fah-ren',
  'Frei-ga-be-ver-merk', 'Prüf-ver-merk', 'Ak-ten-ver-merk', 'Ak-ten-zei-chen',
  'Do-ku-men-ten-ab-la-ge', 'Ab-la-ge-sys-tem', 'Pro-zess-be-schrei-bung', 'Ter-min-ver-ein-ba-rung',
  'Ter-min-ab-sa-ge', 'Ter-min-an-fra-ge', 'Be-spre-chungs-raum', 'Be-spre-chungs-pro-to-koll',
  'Raum-bu-chung', 'Raum-re-ser-vie-rung', 'Raum-an-fra-ge', 'Sitz-platz-re-ser-vie-rung',
  'Bu-chungs-an-fra-ge', 'Bu-chungs-be-stä-ti-gung', 'Bu-chungs-num-mer', 'Bu-chungs-ka-len-der',
  'Bu-chungs-sys-tem', 'Stor-no-ge-bühr', 'Stor-nie-rungs-frist', 'War-te-lis-te',
  'Ein-la-dungs-schrei-ben', 'Teil-neh-mer-lis-te', 'Teil-neh-mer-zahl', 'Ver-an-stal-tungs-ort',
  'Ver-an-stal-tungs-raum', 'Ta-gungs-raum', 'Kon-fe-renz-raum', 'Schu-lungs-raum',
  'Me-di-en-rück-ga-be', 'Me-di-en-aus-lei-he', 'Aus-leih-sta-tus', 'Aus-lei-he-frist',
  'Ver-län-ge-rungs-an-trag', 'Le-ser-aus-weis', 'Le-se-saal', 'Buch-rück-ga-be', 'Buch-be-stand',
  'Zeit-schrif-ten-ab-tei-lung', 'Ma-ga-zin-be-stand', 'Be-stands-auf-nah-me', 'Be-stands-lis-te',
  'In-ven-tar-num-mer', 'Sig-na-tur-schild', 'Ka-ta-log-ein-trag', 'Ka-ta-log-su-che',
  'Such-an-fra-ge', 'Such-er-geb-nis', 'Fern-leih-schein', 'Mahn-schrei-ben', 'Mahn-stu-fe',
  'Ge-büh-ren-ord-nung', 'Nut-zer-kon-to', 'Nut-zungs-be-din-gun-gen', 'Pass-wort-än-de-rung',
  'An-mel-de-for-mu-lar', 'An-mel-de-da-ten', 'Re-gis-trie-rungs-for-mu-lar', 'Kon-takt-for-mu-lar',
  'Be-schwer-de-ma-nage-ment', 'Rück-mel-dung', 'Rück-ruf-bit-te', 'Rück-er-stat-tung',
  'Gut-schrift', 'Gut-schein-code', 'Ra-batt-ak-ti-on', 'Wa-ren-wert', 'Lie-fer-ad-res-se',
  'Ver-pa-ckungs-ein-heit', 'Pa-ket-dienst', 'Pa-ket-schein', 'Sen-dungs-ver-fol-gung',
  'Zu-stell-ter-min', 'Zu-stel-lungs-nach-weis', 'Emp-fangs-be-stä-ti-gung',
  'Ein-gangs-be-stä-ti-gung', 'Le-se-be-stä-ti-gung', 'Auf-trags-ab-wick-lung',
  'Auf-trags-ver-wal-tung', 'Be-stell-ab-wick-lung', 'Re-kla-ma-ti-ons-be-ar-bei-tung',
  'Um-tausch-an-trag', 'Er-satz-lie-fe-rung', 'Nach-lie-fe-rung', 'Teil-lie-fe-rung',
  'Vor-aus-kas-se', 'Kauf-ver-trag', 'Miet-ver-trag', 'Ver-trags-ab-schluss', 'Ver-trags-lauf-zeit',
  'Kün-di-gungs-frist', 'Ver-wal-tungs-ge-bühr', 'Be-ar-bei-tungs-zeit', 'Be-ar-bei-tungs-sta-tus',
  'Sta-tus-mel-dung', 'Feh-ler-mel-dung', 'Feh-ler-be-richt', 'Mo-nats-be-richt',
  'Jah-res-ab-schluss', 'Quar-tals-be-richt', 'Haus-halts-plan', 'Bud-get-frei-ga-be',
  'Per-so-nal-ab-tei-lung', 'Per-so-nal-ak-te', 'Ein-ar-bei-tungs-plan', 'Schu-lungs-plan',
  'Dienst-plan', 'Schicht-plan', 'Ar-beits-zeit-er-fas-sung', 'Zeit-er-fas-sung',
  'Te-le-fon-num-mer', 'Ruf-num-mer', 'Brief-kas-ten', 'Ein-schrei-ben', 'Ge-schäfts-brief',
  'Ge-schäfts-be-reich', 'Ge-schäfts-füh-rung', 'Un-ter-schrif-ten-map-pe',
  'Un-ter-schrifts-be-rech-ti-gung', 'Voll-macht', 'Sach-be-ar-bei-tung', 'Fach-ab-tei-lung',
  'Ver-tre-tungs-re-ge-lung', 'Zu-stän-dig-keits-be-reich', 'Ver-ant-wor-tungs-be-reich',
  'Ent-schei-dungs-vor-la-ge', 'Be-schluss-vor-la-ge', 'Sit-zungs-pro-to-koll', 'Ta-ges-ord-nung',
  'Pro-to-koll-füh-rung',
];
// Written after the rules were chosen, so it measures them on words they were not tuned on.
const HELD_OUT_LIST = [
  'Ein-kaufs-be-leg', 'Be-leg-num-mer', 'Mit-glieds-aus-weis', 'Mit-glieds-bei-trag', 'Ab-hol-fach',
  'Ab-hol-ter-min', 'Vor-merk-ge-bühr', 'Lehr-buch-samm-lung', 'Hand-bi-b-li-o-thek',
  'Prä-senz-be-stand', 'Aus-stel-lungs-flä-che', 'Gar-de-ro-ben-schrank', 'Schließ-fach-schlüs-sel',
  'Haus-mit-tei-lung', 'Rund-schrei-ben', 'Ver-tei-ler-lis-te', 'Ein-satz-pla-nung',
  'Res-sour-cen-pla-nung', 'Ka-pa-zi-täts-pla-nung', 'Lie-fer-ket-te', 'Nach-schub-be-stel-lung',
  'Min-dest-be-stand', 'Höchst-be-stand', 'Si-cher-heits-be-stand', 'La-ger-platz-ver-wal-tung',
  'Kom-mis-si-ons-lis-te', 'Pack-lis-te', 'Ver-sand-eti-kett', 'Zoll-er-klä-rung',
  'Ex-port-an-mel-dung', 'Ein-fuhr-ab-ga-be', 'Wäh-rungs-um-rech-nung', 'Über-wei-sungs-trä-ger',
  'Last-schrift-man-dat', 'Kre-dit-kar-ten-zah-lung', 'Rech-nungs-kor-rek-tur', 'Mahn-lauf',
  'Zah-lungs-ziel', 'Skon-to-frist', 'Brut-to-be-trag', 'Net-to-be-trag', 'Mehr-wert-steu-er',
  'Steu-er-num-mer', 'Kas-sen-buch', 'Bar-zah-lung', 'Wech-sel-geld', 'Quit-tungs-block',
  'Ti-cket-sys-tem', 'An-fra-ge-num-mer', 'Rück-fra-ge-frist', 'Be-ar-bei-tungs-ver-merk',
  'Wie-der-vor-la-ge', 'Fris-ten-kon-trol-le', 'Ter-min-über-wa-chung', 'Pro-jekt-lei-tung',
  'Pro-jekt-auf-trag', 'Len-kungs-kreis', 'Mei-len-stein-pla-nung', 'Ab-nah-me-pro-to-koll',
  'Über-ga-be-ter-min', 'Schlüs-sel-über-ga-be', 'Raum-schlüs-sel', 'Bea-mer-re-ser-vie-rung',
  'Gäs-te-lis-te', 'Ca-te-ring-be-stel-lung', 'Ver-pfle-gungs-pau-scha-le',
  'Fahrt-kos-ten-er-stat-tung', 'Park-platz-zu-wei-sung', 'Haus-ord-nung',
];

const dehyphen = h => h.replace(/-/g, '');
const pointsOf = h => {
  const out = [];
  let i = 0;
  for (const ch of h) { if (ch === '-') out.push(i); else i++; }
  return out;
};
// The word with the points the rules give, written as a hyphenated string.
const show = (word, lang) => {
  let s = '';
  let prev = 0;
  for (const p of hyphenationPoints(word, lang)) { s += word.slice(prev, p) + '-'; prev = p; }
  return s + word.slice(prev);
};
// A point is wrong where the correct hyphenation has none; a missed point only costs space.
const wordsWithWrongPoint = list => list.filter(h => {
  const truth = new Set(pointsOf(h));
  return hyphenationPoints(dehyphen(h), 'de').some(p => !truth.has(p));
});

describe('hyphenationPoints: measured on the word lists', () => {
  test('the main list has 203 words', () => {
    expect(MAIN_LIST).toHaveLength(203);
  });
  test('8 of 203 main-list words get a wrong point', () => {
    expect(wordsWithWrongPoint(MAIN_LIST)).toHaveLength(8);
  });
  test('the held-out list has 69 words', () => {
    expect(HELD_OUT_LIST).toHaveLength(69);
  });
  test('6 of 69 held-out words get a wrong point', () => {
    expect(wordsWithWrongPoint(HELD_OUT_LIST)).toHaveLength(6);
  });
});

describe('hyphenationPoints: pinned German words', () => {
  test.each([
    'Fern-leih-be-stel-lung',
    'Mahn-ge-büh-ren-be-rech-nung',
    'Raum-be-le-gungs-über-sicht',
    'Re-ser-vie-rungs-be-stä-ti-gung',
    'Aus-leih-frist',
    'Lie-fe-ran-ten-rech-nung',
    'Ver-sand-be-stä-ti-gung',
    'Rück-ga-be-quit-tung',
    'Rech-nungs-da-ten',
    'Ein-gangs-rech-nung',
    'Ab-we-sen-heits-ka-len-der',
    'Pro-zess-be-schrei-bung',
    'zu-sam-men-stel-len',
    'Vor-mer-kungs-liste',
    'Me-dien-rück-gabe',
    'Bu-chungs-an-frage',
    'Raum-re-ser-vie-rung',
    'Sitz-platz-kon-tin-gent',
    'La-ger-be-stands-prü-fung',
    'Aus-leih-frist-ver-län-ge-rung',
    // The stem list puts the point before "aus", "über", "erin" (no point inside it).
    'Bi-bli-otheks-aus-weis',
    'Wa-ren-korb-über-nahme',
    'Zah-lungs-erin-ne-rung',
    // Known wrong points: the rules cannot see these joints before a vowel. An author fixes
    // such a word with a soft hyphen in the name, which wins inside its fragment.
    'Ei-nar-bei-tungs-plan', // correct: Ein-ar-bei-tungs-plan
    'Kos-ten-vo-ran-schlag', // correct: Kos-ten-vor-an-schlag
  ])('%s', h => {
    expect(show(dehyphen(h), 'de')).toBe(h);
  });

  test('a name with a slash gets points only inside its letter runs', () => {
    expect(show('Ausleihe/Rückgabeverbuchung', 'de')).toBe('Aus-leihe/Rück-ga-be-ver-bu-chung');
    expect(hyphenationPoints('Ausleihe/Rückgabeverbuchung', 'de').every(p => p !== 8 && p !== 9)).toBe(true);
  });

  test('a name with hyphens and digits keeps its non-letters out of the runs', () => {
    expect(show('E-Mail-Adresse', 'de')).toBe('E-Mail-Adresse');
    const word = 'Raum2Reservierung';
    const pts = hyphenationPoints(word, 'de');
    expect(pts.every(p => p >= 6)).toBe(true);
    expect(pts).toEqual(hyphenationPoints('Reservierung', 'de').map(p => p + 5));
  });
});

describe('hyphenationPoints: pinned English words', () => {
  test.each([
    're-ser-va-tion',
    'con-fir-ma-tion',
    'inter-li-brary',
    'can-cel-la-tion',
    'no-ti-fi-ca-tion',
    'over-due',
    'pro-ces-sing',
    'under-stand-ing',
    're-gis-tra-tion',
    // Known wrong points; an author fixes such a word with a soft hyphen.
    'ack-now-le-dge-ment', // correct: ac-knowl-edge-ment
    'avai-la-bil-ity', // correct: avail-abil-i-ty
    're-im-bur-se-ment', // correct: re-im-burse-ment
  ])('%s', h => {
    expect(show(dehyphen(h), 'en')).toBe(h);
  });
});

describe('hyphenationPoints: language and input', () => {
  test('a language other than de or en gives no points', () => {
    expect(hyphenationPoints('Fernleihbestellung', 'fr')).toEqual([]);
    expect(hyphenationPoints('Fernleihbestellung', 'de-AT')).toEqual([]);
    expect(hyphenationPoints('Fernleihbestellung', undefined)).toEqual([]);
  });
  test('an empty word and a word without letters give no points', () => {
    expect(hyphenationPoints('', 'de')).toEqual([]);
    expect(hyphenationPoints('123 / 456', 'en')).toEqual([]);
  });
});

describe('hyphenationPoints: properties over every list word', () => {
  const words = [...MAIN_LIST, ...HELD_OUT_LIST, 'Ausleihe/Rückgabeverbuchung', 'Raum2Reservierung']
    .map(dehyphen);
  const english = ['interlibrary', 'acknowledgement', 'reservation', 'cancellation', 'availability'];
  const cases = [...words.map(w => [w, 'de']), ...english.map(w => [w, 'en'])];

  test('points are sorted and unique', () => {
    for (const [w, l] of cases) {
      const pts = hyphenationPoints(w, l);
      expect(pts).toEqual([...new Set(pts)].sort((a, b) => a - b));
    }
  });
  test('a point leaves letters on both sides: 2 before, 3 after, inside its letter run', () => {
    for (const [w, l] of cases) {
      for (const p of hyphenationPoints(w, l)) {
        const left = w.slice(0, p).match(/[A-Za-zÄÖÜäöüß]*$/)[0];
        const right = w.slice(p).match(/^[A-Za-zÄÖÜäöüß]*/)[0];
        expect(left.length).toBeGreaterThanOrEqual(2);
        expect(right.length).toBeGreaterThanOrEqual(3);
      }
    }
  });
  test('no one-letter syllable between two points', () => {
    for (const [w, l] of cases) {
      const pts = hyphenationPoints(w, l);
      for (let k = 0; k + 1 < pts.length; k++) expect(pts[k + 1] - pts[k]).toBeGreaterThan(1);
    }
  });
  test('points lie inside the word', () => {
    for (const [w, l] of cases) {
      for (const p of hyphenationPoints(w, l)) {
        expect(p).toBeGreaterThan(0);
        expect(p).toBeLessThan(w.length);
      }
    }
  });
});
