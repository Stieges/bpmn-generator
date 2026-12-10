/**
 * The language of a model selects the hyphenation of its labels (label-breaks.js, run by
 * runPipeline before layout): the SVG and the label boxes break a word that cannot fit its line at
 * a hyphenation point, while the XML, the import of it and every hint keep the names the author
 * wrote. A model without a supported language is laid out exactly as before.
 */

import { describe, test, expect, beforeAll } from '@jest/globals';
import { runPipeline } from './pipeline.js';
import { bpmnToLogicCore } from './import.js';
import { edgeLabelBox, edgeLabelTextStyle, labelBounds } from './coordinates.js';
import { rn } from '../shared/utils.js';

const SHY = '\u00AD';

/** The `<text>` lines of one element's group in our SVG. */
function svgLines(svg, id) {
  const g = svg.match(new RegExp(`<g data-element-id="${id}">([\\s\\S]*?)\\n</g>`));
  if (!g) throw new Error(`no ${id} in the SVG`);
  return [...g[1].matchAll(/<text [^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
}
/** The `<tspan>` lines of the first `<text>` after an element's id in our SVG (an external or flow label). */
function labelLines(svg, id) {
  const at = svg.indexOf(`data-element-id="${id}"`);
  if (at < 0) throw new Error(`no ${id} in the SVG`);
  const text = svg.slice(at).match(/<text [^>]*>([\s\S]*?)<\/text>/)[1];
  return [...text.matchAll(/<tspan [^>]*>([^<]*)<\/tspan>/g)].map((m) => m[1]);
}
const xmlName = (xml, id) => xml.match(new RegExp(`<bpmn:\\w+ id="${id}"[^>]*? name="([^"]*)"`))?.[1];
const hintsOf = (r, code) => r.validation.hints.filter((h) => h.code === code);
// The XML without its root tag, which alone carries the language (and the namespace it needs).
const withoutLanguage = (xml) => xml.replace(/<bpmn:definitions\b[^>]*>/, '<bpmn:definitions>');
const hasSoftHyphen = (text) => text.includes(SHY) || /&#(173|x[aA][dD]);/.test(text);

/** Every node name of an imported model, by id, at any depth. */
function importedNames(lc) {
  const names = {};
  const walk = (nodes) => {
    for (const n of nodes || []) {
      if (n.name !== undefined) names[n.id] = n.name;
      walk(n.nodes);
    }
  };
  for (const proc of lc.pools ?? [lc]) walk(proc.nodes);
  return names;
}

const chain = (ids) => ids.slice(1).map((t, i) => ({ id: `f_${ids[i]}_${t}`, source: ids[i], target: t }));

/**
 * Room booking: one process, one lane, two tasks whose first word cannot fit a task's line. The
 * nodes are listed against the flow (layout sorts them in place), so the XML shows whether the
 * names were restored on a copy taken after layout.
 */
function roomBooking(extra = {}) {
  const nodes = [
    { id: 'start', type: 'startEvent', name: 'Anfrage eingegangen', lane: 'L1' },
    { id: 't_confirm', type: 'userTask', name: 'Reservierungsbestätigung versenden', lane: 'L1' },
    { id: 't_check', type: 'userTask', name: 'Raumbelegungsübersicht prüfen', lane: 'L1' },
    { id: 'end', type: 'endEvent', name: 'Buchung abgeschlossen', lane: 'L1' },
  ];
  return {
    id: 'Process_RoomBooking', name: 'Raum buchen', lanes: [{ id: 'L1', name: 'Raumverwaltung' }],
    edges: chain(nodes.map((n) => n.id)), nodes: [...nodes].reverse(), ...extra,
  };
}

const ROOM_NAMES = {
  start: 'Anfrage eingegangen', t_confirm: 'Reservierungsbestätigung versenden',
  t_check: 'Raumbelegungsübersicht prüfen', end: 'Buchung abgeschlossen',
};

describe('a model with language "de"', () => {
  let tagged;
  let plain;
  let input;
  beforeAll(async () => {
    input = roomBooking({ language: 'de' });
    tagged = await runPipeline(input);
    plain = await runPipeline(roomBooking());
  }, 60000);

  test('the SVG breaks each long word at a hyphenation point; no H16', () => {
    expect(svgLines(tagged.svg, 't_confirm')).toEqual(['Reservierungs-', 'bestätigung', 'versenden']);
    expect(svgLines(tagged.svg, 't_check')).toEqual(['Raumbele-', 'gungsübersicht', 'prüfen']);
    expect(hintsOf(tagged, 'H16')).toEqual([]);
    expect(hasSoftHyphen(tagged.svg)).toBe(false);
  });

  test('the XML keeps the names byte for byte and differs from the plain run only in bg:language', () => {
    for (const [id, name] of Object.entries(ROOM_NAMES)) expect(xmlName(tagged.bpmnXml, id)).toBe(name);
    expect(hasSoftHyphen(tagged.bpmnXml)).toBe(false);
    expect(tagged.bpmnXml).toContain('bg:language="de"');
    expect(withoutLanguage(tagged.bpmnXml)).toBe(withoutLanguage(plain.bpmnXml));
  });

  test('importing the XML gives the model\'s names', async () => {
    const back = await bpmnToLogicCore(tagged.bpmnXml);
    expect(importedNames(back)).toEqual(ROOM_NAMES);
  });

  test('the caller\'s model is not changed', () => {
    expect(input).toEqual(roomBooking({ language: 'de' }));
  });

  test('a regional tag hyphenates by its primary language', async () => {
    const regional = await runPipeline(roomBooking({ language: 'de-AT' }));
    expect(regional.svg).toBe(tagged.svg);
  });
});

describe('a label whose cut the break points cannot remove', () => {
  test('is drawn as without a language, with no soft hyphen in the SVG', async () => {
    const stuck = (extra) => {
      const model = roomBooking(extra);
      model.nodes.find((n) => n.id === 't_check').name = 'WWWWWWWWWWWWWW-Bestätigungsschreiben';
      return model;
    };
    const tagged = await runPipeline(stuck({ language: 'de' }));
    const plain = await runPipeline(stuck());
    expect(svgLines(tagged.svg, 't_check')).toEqual(svgLines(plain.svg, 't_check'));
    expect(svgLines(tagged.svg, 't_confirm')).toEqual(['Reservierungs-', 'bestätigung', 'versenden']);
    expect(hintsOf(tagged, 'H16').map((h) => h.elements)).toEqual([['t_check']]);
    expect(hasSoftHyphen(tagged.svg)).toBe(false);
  }, 60000);
});

describe('a model without a supported language', () => {
  test('is laid out as before: the words are cut and two H16 name them', async () => {
    const plain = await runPipeline(roomBooking());
    expect(svgLines(plain.svg, 't_confirm')).toEqual(['Reservierungsb', 'estätigung', 'versenden']);
    expect(svgLines(plain.svg, 't_check')).toEqual(['Raumbelegung', 'sübersicht', 'prüfen']);
    expect(hintsOf(plain, 'H16').map((h) => h.elements)).toEqual([['t_confirm'], ['t_check']]);
    // A language without hyphenation rules gives the same result as no language.
    const french = await runPipeline(roomBooking({ language: 'fr' }));
    expect(french.svg).toBe(plain.svg);
    expect(withoutLanguage(french.bpmnXml)).toBe(withoutLanguage(plain.bpmnXml));
  }, 60000);

  test('an author\'s soft hyphen stays in the XML name, and the SVG breaks there', async () => {
    const name = `Raumbele${SHY}gungsübersicht prüfen`;
    const model = roomBooking();
    model.nodes.find((n) => n.id === 't_check').name = name;
    const r = await runPipeline(model);
    expect(xmlName(r.bpmnXml, 't_check')).toBe(name);
    expect(svgLines(r.svg, 't_check')).toEqual(['Raumbele-', 'gungsübersicht', 'prüfen']);
    expect(hintsOf(r, 'H16').map((h) => h.elements)).toEqual([['t_confirm']]);
    const back = await bpmnToLogicCore(r.bpmnXml);
    expect(importedNames(back).t_check).toBe(name);
  }, 60000);
});

/** Library lending: two pools; the library waits for two messages no message flow brings. */
function interLibraryLoan(language) {
  return {
    ...(language ? { language } : {}),
    pools: [
      {
        id: 'Process_Library', name: 'Bibliothek', lanes: [{ id: 'lib', name: 'Ausleihe' }],
        nodes: [
          { id: 'lib_start', type: 'startEvent', marker: 'message', name: 'Fernleihbestellung eingegangen', lane: 'lib' },
          { id: 'lib_wait', type: 'intermediateCatchEvent', marker: 'message', name: 'Fernleihbestellungsbestätigung eingegangen', lane: 'lib' },
          { id: 'lib_send', type: 'sendTask', name: 'Medium versenden', lane: 'lib' },
          { id: 'lib_end', type: 'endEvent', name: 'Medium versendet', lane: 'lib' },
        ],
        edges: chain(['lib_start', 'lib_wait', 'lib_send', 'lib_end']),
      },
      {
        id: 'Process_Reader', name: 'Leser', lanes: [{ id: 'rd', name: 'Leser' }],
        nodes: [
          { id: 'rd_start', type: 'startEvent', name: 'Medium gewünscht', lane: 'rd' },
          { id: 'rd_receive', type: 'receiveTask', name: 'Medium empfangen', lane: 'rd' },
          { id: 'rd_end', type: 'endEvent', name: 'Medium erhalten', lane: 'rd' },
        ],
        edges: chain(['rd_start', 'rd_receive', 'rd_end']),
      },
    ],
    messageFlows: [{ id: 'mf_medium', source: 'lib_send', target: 'rd_receive', name: 'Raumbelegungsübersicht' }],
  };
}

describe('hints and labels of a two-pool model with language "de"', () => {
  let r;
  let plain;
  beforeAll(async () => {
    r = await runPipeline(interLibraryLoan('de'));
    plain = await runPipeline(interLibraryLoan());
  }, 60000);

  test('H17 quotes the names without U+00AD', () => {
    const h17 = hintsOf(r, 'H17');
    expect(h17.map((h) => h.elements)).toEqual([['lib_start'], ['lib_wait']]);
    expect(h17[0].message).toContain('("Fernleihbestellung eingegangen")');
    expect(h17[1].message).toContain('("Fernleihbestellungsbestätigung eingegangen")');
    expect(h17.map((h) => h.message)).toEqual(hintsOf(plain, 'H17').map((h) => h.message));
    for (const h of r.validation.hints) expect(h.message).not.toContain(SHY);
    expect(hasSoftHyphen(r.svg)).toBe(false);
  });

  test('the catch event\'s label is hyphenated in the SVG only', () => {
    expect(labelLines(r.svg, 'lib_wait')).toEqual(['Fernleihbestel-', 'lungsbestätigung', 'eingegangen']);
    expect(xmlName(r.bpmnXml, 'lib_wait')).toBe('Fernleihbestellungsbestätigung eingegangen');
    expect(hasSoftHyphen(r.bpmnXml)).toBe(false);
  });

  test('the message flow label: BPMNLabel bounds are the box the SVG draws its two lines into, widened to the wrap width', () => {
    const label = r.coordMap.edgeLabels.mf_medium;
    expect(label.lines).toEqual(['Raumbelegungs-', 'übersicht']);
    expect(labelLines(r.svg, 'mf_medium')).toEqual(['Raumbelegungs-', 'übersicht']);
    expect(label.lines.filter((l) => l.endsWith('-'))).toEqual(['Raumbelegungs-']);
    const di = r.bpmnXml.match(/<bpmndi:BPMNEdge id="mf_medium_di"[\s\S]*?<\/bpmndi:BPMNEdge>/)[0];
    const bounds = di.match(/<bpmndi:BPMNLabel>\s*<dc:Bounds x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/);
    const box = edgeLabelBox(label);
    const written = labelBounds(box, label.lines);
    expect(Number(bounds[1])).toBe(rn(written.x));
    // Two lines: the width they were broken at, so bpmn-js breaks them there too.
    expect(Number(bounds[3])).toBe(edgeLabelTextStyle().wrapWidth);
    expect(Number(bounds[3])).toBe(written.w);
    expect(Number(bounds[4])).toBe(rn(box.h));
    expect(xmlName(r.bpmnXml, 'mf_medium')).toBe('Raumbelegungsübersicht');
    // The label returned to the caller carries the author's text; its lines are the drawn ones.
    expect(label.text).toBe('Raumbelegungsübersicht');
  });
});

describe('a format 2.0 model with language "de"', () => {
  const catalog = {
    scheme: 'demi',
    actors: [{ id: 'service', name: 'Raumservice', kind: 'role' }],
  };
  const model = () => ({
    $schemaVersion: '2.0', language: 'de', id: 'Process_RoomBooking2', name: 'Raum buchen',
    nodes: [
      { id: 'start', type: 'startEvent', name: 'Anfrage eingegangen' },
      { id: 't_confirm', type: 'userTask', name: 'Reservierungsbestätigung versenden', assignments: [{ type: 'D', actor: 'service' }] },
      { id: 'end', type: 'endEvent', name: 'Buchung abgeschlossen' },
    ],
    edges: [{ source: 'start', target: 't_confirm' }, { source: 't_confirm', target: 'end' }],
  });

  test('hyphenates the cut word in the SVG, keeps the name in the XML and leaves the input alone', async () => {
    const input = model();
    const r = await runPipeline(input, { catalog: structuredClone(catalog) });
    expect(r.validation.errors).toEqual([]);
    expect(svgLines(r.svg, 't_confirm')).toEqual(['Reservierungs-', 'bestätigung', 'versenden']);
    expect(hintsOf(r, 'H16')).toEqual([]);
    expect(xmlName(r.bpmnXml, 't_confirm')).toBe('Reservierungsbestätigung versenden');
    expect(hasSoftHyphen(r.bpmnXml)).toBe(false);
    expect(hasSoftHyphen(r.svg)).toBe(false);
    expect(input).toEqual(model());
  }, 60000);
});
