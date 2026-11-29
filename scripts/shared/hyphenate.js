// Rule-based hyphenation points for German and English.
//
// hyphenationPoints(word, language) returns the sorted indices i at which the word may
// break before word[i]. `language` is 'de' or 'en' (the caller reduces 'de-AT' to 'de');
// any other language gives []. Characters that are not letters split the word into letter
// runs; each run is handled alone and its points are mapped back to the whole word.
//
// This is a small rule set, not dictionary hyphenation. It has no word list beyond a few
// dozen German word stems and gets a share of words slightly wrong, mostly at a compound
// joint in front of a vowel (a stem missing from the list). A point is only ever offered,
// never forced: an author's soft hyphen (U+00AD) in a name wins inside its fragment, so an
// author can always correct a word. Pure, no I/O, no dependencies.
//
// Rules, on the lower-cased letters of a run:
// - Units: vowel groups are one nucleus (de: eau ei ai au äu eu ie aa ee oo ey ay), and
//   consonant groups stay together (de: sch ch ck ph qu th rh).
// - Between two nuclei: no consonant gives a break between them (de only); one consonant
//   unit gives a break before it; two units break before the last, unless they form an
//   obstruent + liquid onset (schr, pl, tr, ...); three or more break before the shortest
//   onset at the end of the cluster, else before the last unit.
// - German joints: after ungs heits keits schafts tions täts ings lings nis when at least
//   3 letters follow; the prefixes zer ver ent emp be ge at the start of a word; be, ge
//   and zu before "st" keep their syllable. A list of vowel-initial stems of compound
//   parts (eingang, ausweis, ...) puts the point right before the stem.
// - English: before the suffixes tion sion ment ness ance ence able ible ity ful less ing;
//   after the prefixes inter under over pre dis mis non sub re un; between double consonants.
// - Never a syllable of one letter; at least 2 letters before and 3 after a point.

const VOWEL = /[aeiouyäöüéèêàáâîïôûù]/;
const RUN = /[A-Za-zÄÖÜäöüßéèêàáâîïôûùÉÈÊÀÁÂÎÏÔÛÙ]+/g;

const DE_VOWEL_GROUPS = ['eau', 'ei', 'ai', 'au', 'äu', 'eu', 'ie', 'aa', 'ee', 'oo', 'ey', 'ay'];
const DE_CONS_UNITS = ['sch', 'ch', 'ck', 'ph', 'qu', 'th', 'rh'];
const EN_VOWEL_GROUPS = ['eau', 'ea', 'ee', 'oo', 'ou', 'ai', 'ay', 'ei', 'ey', 'oa', 'oi', 'oy', 'au', 'aw', 'ie', 'ue', 'ui'];
const EN_CONS_UNITS = ['tch', 'sch', 'ch', 'sh', 'th', 'ph', 'wh', 'ck', 'qu', 'gh', 'dg'];

// Consonant clusters a syllable may start with (obstruent + liquid, s-clusters). A cluster
// ending in one breaks before it. "chr" is no onset: it occurs only in Greek loans.
const ONSETS = new Set(['schr', 'schl', 'spr', 'str', 'pl', 'pr', 'bl', 'br', 'fl', 'fr', 'gl', 'gr', 'kl', 'kr', 'tr', 'dr', 'cl', 'cr', 'sp', 'st', 'sk', 'zw', 'kn', 'wr', 'thr']);
const LIQUID_ONSET = /^(sch[rl]|[pbfgkdtc][rl]|thr)$/;

// German joints: the linking s and frequent suffixes; a break after them when more letters follow.
const DE_JOINTS = ['ungs', 'heits', 'keits', 'schafts', 'tions', 'täts', 'ings', 'lings', 'nis'];
const DE_PREFIXES = ['zer', 'ver', 'ent', 'emp', 'be', 'ge'];
// Vowel-initial word stems that often start the second part of a compound. Only found after
// a consonant; the point goes before them, not one letter later. Short generic stems (ein,
// aus, an, ...) are deliberately absent: they cause more wrong points than they fix.
const DE_VOWEL_STEMS = ['eingang', 'eintrag', 'einheit', 'einkauf', 'ausgang', 'ausweis', 'auswahl', 'ausleih', 'auftrag', 'aufnahme', 'anfrage', 'antrag', 'anweisung', 'anmeld', 'anzeige', 'abteilung', 'absage', 'abschluss', 'abwicklung', 'abrechnung', 'ablage', 'abgabe', 'übernahme', 'übersicht', 'übergabe', 'erstellung', 'ergebnis', 'erfassung', 'erstattung', 'erinnerung', 'ordnung', 'adresse', 'akte', 'aktion', 'änderung', 'umtausch', 'eingabe', 'ausgabe', 'auskunft', 'angebot', 'urlaub'];

const EN_SUFFIXES = ['tion', 'sion', 'ment', 'ness', 'ance', 'ence', 'able', 'ible', 'ity', 'ful', 'less', 'ing'];
const EN_PREFIXES = ['inter', 'under', 'over', 'pre', 'dis', 'mis', 'non', 'sub', 're', 'un'];

const MIN_LEFT = 2;
const MIN_RIGHT = 3;

// Splits a word into units: a vowel group or a consonant unit, each with its start index.
function unitsOf(w, vowelGroups, consUnits) {
  const out = [];
  let i = 0;
  while (i < w.length) {
    const isVowel = VOWEL.test(w[i]);
    const s = (isVowel ? vowelGroups : consUnits).find(g => w.startsWith(g, i)) ?? w[i];
    out.push({ s, i, v: isVowel });
    i += s.length;
  }
  return out;
}

// Syllable points between the nuclei of a run.
function syllablePoints(w, de) {
  const u = unitsOf(w, de ? DE_VOWEL_GROUPS : EN_VOWEL_GROUPS, de ? DE_CONS_UNITS : EN_CONS_UNITS);
  const pts = new Set();
  const nuclei = u.map((x, k) => (x.v ? k : -1)).filter(k => k >= 0);
  for (let n = 0; n + 1 < nuclei.length; n++) {
    const next = nuclei[n + 1];
    const cluster = u.slice(nuclei[n] + 1, next);
    if (cluster.length === 0) {
      if (de) pts.add(u[next].i);
    } else if (cluster.length === 1) {
      pts.add(cluster[0].i);
    } else {
      // VC-CV: before the last consonant unit, unless the cluster ends in an onset
      // ("be-schrei-bung", not "Ka-sten" for a plain two-unit cluster).
      const last2 = cluster.slice(-2).map(x => x.s).join('');
      const last3 = cluster.length >= 3 ? cluster.slice(-3).map(x => x.s).join('') : null;
      if (cluster.length >= 3 && ONSETS.has(last2)) pts.add(cluster[cluster.length - 2].i);
      else if (cluster.length >= 4 && ONSETS.has(last3)) pts.add(cluster[cluster.length - 3].i);
      else if (cluster.length === 2 && LIQUID_ONSET.test(last2)) pts.add(cluster[0].i);
      else pts.add(cluster[cluster.length - 1].i);
    }
  }
  return pts;
}

function germanPoints(w, pts) {
  for (const j of DE_JOINTS) {
    let at = w.indexOf(j);
    while (at >= 0) {
      const end = at + j.length;
      if (end <= w.length - 3) {
        // replace the syllable points inside the joint's last letters by one after the joint
        for (let p = at + 1; p < end; p++) {
          if ((!VOWEL.test(w[p - 1]) || !VOWEL.test(w[p])) && p > end - 3) pts.delete(p);
        }
        pts.add(end);
      }
      at = w.indexOf(j, at + 1);
    }
  }
  for (const p of DE_PREFIXES) {
    // a prefix breaks before a consonant; ver, zer, ent, emp also before a vowel
    if (w.startsWith(p) && w.length > p.length + 3 && (!VOWEL.test(w[p.length]) || p.length === 3)) {
      for (let q = 1; q <= p.length + 2; q++) pts.delete(q);
      pts.add(p.length);
      break;
    }
  }
}

function englishPoints(w, pts) {
  for (const s of EN_SUFFIXES) {
    if (w.endsWith(s) && w.length - s.length >= 3) {
      const at = w.length - s.length;
      for (let q = at - 1; q < w.length; q++) pts.delete(q);
      pts.add(at);
    }
  }
  for (const p of EN_PREFIXES) {
    if (w.startsWith(p) && w.length > p.length + 4) {
      for (let q = 1; q <= p.length + 1; q++) pts.delete(q);
      pts.add(p.length);
      break;
    }
  }
  for (let i = 1; i < w.length; i++) {
    if (w[i] === w[i - 1] && !VOWEL.test(w[i])) { pts.delete(i - 1); pts.delete(i + 1); pts.add(i); }
  }
}

// The points of one run of letters.
function runPoints(word, de) {
  const w = word.toLowerCase();
  const pts = syllablePoints(w, de);
  if (de) germanPoints(w, pts); else englishPoints(w, pts);
  if (de) {
    // be, ge and zu before "st" keep their syllable ("Fernleih-be-stel-lung", "Zu-stellung")
    const re = /(?:^|[^aeiouyäöü])([bg]e|zu)st/g;
    let m;
    while ((m = re.exec(w))) { const at = m.index + m[0].length - 2; pts.delete(at + 1); pts.add(at); }
  }
  // no syllable of one letter between two points ("Raumbelegungs-über", not "-ü-ber")
  let sorted = [...pts].sort((a, b) => a - b);
  for (let k = 0; k < sorted.length; k++) {
    if (sorted[k] - (k === 0 ? 0 : sorted[k - 1]) === 1) pts.delete(sorted[k]);
  }
  sorted = [...pts].sort((a, b) => a - b);
  for (let k = 0; k + 1 < sorted.length; k++) {
    if (sorted[k + 1] - sorted[k] === 1) pts.delete(sorted[k + 1]);
  }
  if (de) {
    for (const stem of DE_VOWEL_STEMS) {
      let at = w.indexOf(stem, 3);
      while (at >= 3) {
        // a joint only after a consonant (the linking s, n, the end of the first word)
        if (!VOWEL.test(w[at - 1]) && w.length - at >= 3) {
          pts.delete(at - 2); pts.delete(at - 1); pts.delete(at + 1); pts.add(at);
        }
        at = w.indexOf(stem, at + 1);
      }
    }
  }
  return [...pts].filter(p => p >= MIN_LEFT && p <= w.length - MIN_RIGHT).sort((a, b) => a - b);
}

export function hyphenationPoints(word, language) {
  if ((language !== 'de' && language !== 'en') || typeof word !== 'string') return [];
  const out = [];
  for (const m of word.matchAll(RUN)) {
    for (const p of runPoints(m[0], language === 'de')) out.push(m.index + p);
  }
  return out;
}
