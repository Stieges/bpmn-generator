/**
 * Every `bpmn:process` the generator writes carries the process's name, and both importers read it
 * back.
 *
 * The name is the Logic-Core `name` of the process: the top-level `name` of a single process, the
 * `name` of each pool in a collaboration — the text its participant (pool header) shows. Format 2.x
 * models project to the same fields, so their processes get it the same way. bpmn-js titles the
 * breadcrumb of a drilled-down subprocess with it (the process id showed there before), and a single
 * process without lanes has no participant: without the process name its name was lost on import.
 *
 * On import the participant name comes first (an editor renames a pool on its participant and
 * leaves the process name as it was), then the process name, then the id.
 */
import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPipeline } from './pipeline.js';
import { bpmnToLogicCore, bpmnToLogicCoreLegacy } from './import.js';

const here = dirname(fileURLToPath(import.meta.url));
const V2 = resolve(here, '../../tests/fixtures-v2');
const ROLLEN_VIEW = resolve(here, '../../views/rollen-view.json');

const READERS = [
  ['bpmnToLogicCore', bpmnToLogicCore],
  ['bpmnToLogicCoreLegacy', async (xml) => bpmnToLogicCoreLegacy(xml)],
];

// Neutral domain: a library loan.
const flow = (prefix = '', lane) => {
  const at = lane ? { lane } : {};
  return {
    nodes: [
      { id: `${prefix}start`, type: 'startEvent', name: 'Book requested', ...at },
      { id: `${prefix}lend`, type: 'userTask', name: 'Lend book', ...at },
      { id: `${prefix}end`, type: 'endEvent', name: 'Book lent', ...at },
    ],
    edges: [
      { id: `${prefix}f1`, source: `${prefix}start`, target: `${prefix}lend` },
      { id: `${prefix}f2`, source: `${prefix}lend`, target: `${prefix}end` },
    ],
  };
};

/** A single process without lanes: no collaboration, no participant. `laneless(undefined)` has no `name`. */
const laneless = (...name) => ({ id: 'p_loan', ...(name.length === 0 ? { name: 'Lend a book' } : name[0] === undefined ? {} : { name: name[0] }), ...flow() });

/** A single process with one lane: a collaboration with one participant. */
const withLane = () => ({
  id: 'p_loan', name: 'Lend a book',
  lanes: [{ id: 'l_desk', name: 'Loan desk' }],
  ...flow('', 'l_desk'),
});

/** Two expanded pools and a collapsed one. */
const collaboration = () => ({
  pools: [
    { id: 'p_library', name: 'Library', ...flow('a_') },
    { id: 'p_reader', name: 'Reader', ...flow('b_') },
  ],
  collapsedPools: [{ id: 'p_archive', name: 'Archive' }],
  messageFlows: [{ id: 'm1', source: 'a_lend', target: 'b_lend', name: 'Book' }],
});

/** The opening tag of every `bpmn:process`, in document order. */
const processTags = (xml) => xml.match(/<bpmn:process [^>]*>/g) ?? [];
const participantTags = (xml) => xml.match(/<bpmn:participant [^>]*>/g) ?? [];
const attr = (tag, name) => tag.match(new RegExp(` ${name}="([^"]*)"`))?.[1];

describe('the generator writes the name of every process', () => {
  test('a single process without lanes', async () => {
    const { bpmnXml } = await runPipeline(laneless());
    expect(bpmnXml).not.toMatch(/<bpmn:collaboration/);
    expect(processTags(bpmnXml)).toEqual(['<bpmn:process id="p_loan" name="Lend a book" isExecutable="false">']);
  });

  test('a single process with lanes: the process and its participant carry the same name', async () => {
    const { bpmnXml } = await runPipeline(withLane());
    expect(processTags(bpmnXml)).toEqual(['<bpmn:process id="p_loan" name="Lend a book" isExecutable="false">']);
    expect(participantTags(bpmnXml).map((t) => attr(t, 'name'))).toEqual(['Lend a book']);
  });

  test('a collaboration: each expanded pool\'s process carries the pool name; a collapsed pool has no process', async () => {
    const { bpmnXml } = await runPipeline(collaboration());
    expect(processTags(bpmnXml).map((t) => [attr(t, 'id'), attr(t, 'name')]))
      .toEqual([['p_library', 'Library'], ['p_reader', 'Reader']]);
    for (const tag of participantTags(bpmnXml)) {
      const ref = attr(tag, 'processRef');
      if (ref === undefined) continue;
      expect(attr(processTags(bpmnXml).find((t) => attr(t, 'id') === ref), 'name')).toBe(attr(tag, 'name'));
    }
  });

  test('a format 2.x model: the process carries the name its participant shows', async () => {
    const hub = JSON.parse(readFileSync(join(V2, 'message-hub.json'), 'utf8'));
    const catalog = JSON.parse(readFileSync(join(V2, 'message-hub-catalog.json'), 'utf8'));
    const { bpmnXml } = await runPipeline(hub, { catalog, view: ROLLEN_VIEW });
    expect(processTags(bpmnXml)).toEqual(['<bpmn:process id="Pool_Desk" name="Service desk" isExecutable="false">']);
    expect(participantTags(bpmnXml).find((t) => attr(t, 'processRef') === 'Pool_Desk')).toMatch(/ name="Service desk"/);
  });

  test('the name is escaped like every other name', async () => {
    const { bpmnXml } = await runPipeline(laneless('Loans & "returns" <desk>'));
    expect(processTags(bpmnXml)).toEqual(['<bpmn:process id="p_loan" name="Loans &#38; &#34;returns&#34; &#60;desk&#62;" isExecutable="false">']);
  });

  test.each([
    ['no name', undefined],
    ['an empty name', ''],
  ])('a process with %s gets no name attribute', async (_label, name) => {
    const { bpmnXml } = await runPipeline(laneless(name));
    expect(processTags(bpmnXml)).toEqual(['<bpmn:process id="p_loan" isExecutable="false">']);
  });
});

describe.each(READERS)('%s reads the process name', (_reader, read) => {
  const singleProcess = (processAttrs) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d" targetNamespace="http://example.org/library">
  <bpmn:process id="p_loan"${processAttrs} isExecutable="false">
    <bpmn:startEvent id="start" name="Book requested" />
  </bpmn:process>
</bpmn:definitions>`;
  const pool = (participantName, processName) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d" targetNamespace="http://example.org/library">
  <bpmn:collaboration id="c">
    <bpmn:participant id="Participant_p_loan"${participantName === null ? '' : ` name="${participantName}"`} processRef="p_loan" />
  </bpmn:collaboration>
  <bpmn:process id="p_loan"${processName === null ? '' : ` name="${processName}"`} isExecutable="false">
    <bpmn:laneSet id="ls"><bpmn:lane id="l_desk" name="Loan desk"><bpmn:flowNodeRef>start</bpmn:flowNodeRef></bpmn:lane></bpmn:laneSet>
    <bpmn:startEvent id="start" name="Book requested" />
  </bpmn:process>
</bpmn:definitions>`;

  test('a single process without a participant takes the process name', async () => {
    expect((await read(singleProcess(' name="Lend a book"'))).name).toBe('Lend a book');
  });

  test('an escaped process name is read unescaped', async () => {
    expect((await read(singleProcess(' name="Loans &#38; &#34;returns&#34; &#60;desk&#62;"'))).name).toBe('Loans & "returns" <desk>');
  });

  test('without a process name the id stands in, as before', async () => {
    expect((await read(singleProcess(''))).name).toBe('p_loan');
  });

  test('the participant name wins over the process name: a pool renamed in an editor keeps its new name', async () => {
    expect((await read(pool('Lend and return', 'Lend a book'))).name).toBe('Lend and return');
  });

  test('a participant without a name falls back to the process name, then to the id', async () => {
    expect((await read(pool(null, 'Lend a book'))).name).toBe('Lend a book');
    expect((await read(pool('', 'Lend a book'))).name).toBe('Lend a book');
    expect((await read(pool(null, null))).name).toBe('p_loan');
  });
});

describe.each(READERS)('round trip through %s', (_reader, read) => {
  test('a single process without lanes keeps its name, and regenerating writes it again', async () => {
    const first = await runPipeline(laneless('Loans & "returns"'));
    const back = await read(first.bpmnXml);
    expect(back.id).toBe('p_loan');
    expect(back.name).toBe('Loans & "returns"');
    const second = await runPipeline(back);
    expect(processTags(second.bpmnXml)).toEqual(processTags(first.bpmnXml));
  });

  test('a collaboration keeps every pool name', async () => {
    const back = await read((await runPipeline(collaboration())).bpmnXml);
    expect(back.pools.map((p) => [p.id, p.name])).toEqual([['p_library', 'Library'], ['p_reader', 'Reader']]);
  });
});
