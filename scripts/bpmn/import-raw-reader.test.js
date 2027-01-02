/**
 * The small XML reader of import.js (the legacy importer, the markers on `definitions` and the N03
 * notice): CDATA is text, every loop moves on, and removing comments takes linear time. Inputs that
 * could keep the reader busy run in a child process with a hard kill, since a test timeout cannot stop a
 * synchronous loop.
 */
import { describe, test, expect } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { parseXml } from './import.js';
import { EXTENSION_NS } from '../shared/utils.js';

const MODULE = JSON.stringify(new URL('./import.js', import.meta.url).href);

/** What `body` returns, run in a child process with `m` as import.js; fails when the child had to be killed. */
function inChild(body, timeout = 3000) {
  const script = `const m = await import(${MODULE}); process.stdout.write(JSON.stringify(await (async () => { ${body} })()));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout, killSignal: 'SIGKILL' });
  expect([r.signal, r.status, r.stderr]).toEqual([null, 0, '']);
  return JSON.parse(r.stdout);
}

const definitions = (body, attrs = '') => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d" targetNamespace="urn:lending"${attrs}>
  <bpmn:process id="lend" name="Lend a book">${body}</bpmn:process>
</bpmn:definitions>`;
const script = (text) => `<bpmn:scriptTask id="fee" name="Compute fee"><bpmn:script>${text}</bpmn:script></bpmn:scriptTask>`;

describe('CDATA is read as text', () => {
  const cases = {
    'a slash': ['<![CDATA[days / 7]]>', 'days / 7'],
    'markup and an end tag': ['<![CDATA[if (a < b && c > d) </script> <x y="1"/>]]>', 'if (a < b && c > d) </script> <x y="1"/>'],
    'comment marks': ['<![CDATA[a <!-- b --> c]]>', 'a <!-- b --> c'],
    'an entity, kept as written': ['<![CDATA[&amp; &lt;]]>', '&amp; &lt;'],
    'an XML declaration': ['<![CDATA[<?xml version="1.0"?>]]>', '<?xml version="1.0"?>'],
    'two sections and plain text': ['<![CDATA[a/]]> or <![CDATA[/b]]>', 'a/ or /b'],
    'a CDATA mark inside a comment': ['<!-- <![CDATA[ -->free<!-- ]]> -->', 'free'],
  };

  test.each(Object.entries(cases))('%s, by both importers', (_name, [written, read]) => {
    const xml = definitions(script(written));
    const results = inChild(`const x = ${JSON.stringify(xml)};
      return [m.bpmnToLogicCoreLegacy(x), await m.bpmnToLogicCore(x), m.importNotices(x)];`);
    expect(results[0].nodes[0].script).toBe(read);
    expect(results[1].nodes[0].script).toBe(read);
    expect(results[2]).toEqual([]);
  });

  test('a file with CDATA keeps its language and origin notice', () => {
    const xml = definitions(script('<![CDATA[days / 7]]>'), ` xmlns:bg="${EXTENSION_NS}" bg:language="en" bg:modelVersion="2.0"`);
    const [language, codes, lc] = inChild(`const x = ${JSON.stringify(xml)};
      return [m.readModelLanguage(x), m.importNotices(x).map((n) => n.code), await m.bpmnToLogicCore(x)];`);
    expect([language, codes, lc.language]).toEqual(['en', ['N01'], 'en']);
  });
});

describe('the reader moves on whatever the input', () => {
  const inputs = {
    'a lone slash in a tag': definitions('<bpmn:task id="a" / name="Lend"/>'),
    'slashes after an unquoted value': definitions('<bpmn:task id=a/b / />'),
    'a DOCTYPE with an address': `<!DOCTYPE definitions SYSTEM "http://example.org/a.dtd">${definitions('')}`,
    'a processing instruction with a slash': definitions('<?layout a/b?>'),
    'a CDATA mark never closed': definitions('<bpmn:task id="a"><![CDATA[days / 7</bpmn:task>'),
    'a slash at the very end': '<bpmn:definitions /',
  };

  test.each(Object.entries(inputs))('%s', (_name, xml) => {
    expect(inChild(`const x = ${JSON.stringify(xml)};
      m.parseXml(x); m.importNotices(x);
      try { await m.bpmnToLogicCore(x); } catch { /* a file neither reader takes may be refused */ }
      return 'back';`)).toBe('back');
  });

  test('a stray slash is skipped, the attributes around it are read', () => {
    expect(inChild(`return m.parseXml('<a one="1" / two="2" /three="3"/>').attrs;`)).toEqual({ one: '1', two: '2', three: '3' });
  });
});

describe('processing instructions', () => {
  test('comment marks inside one open no comment', () => {
    const stylesheet = '<?xml-stylesheet href="a.xsl" title="<!--"?>';
    const xml = definitions('<!-- c --><bpmn:task id="a" name="Lend"/>', ` xmlns:bg="${EXTENSION_NS}" bg:language="en" bg:modelVersion="2.0"`)
      .replace('?>', `?>${stylesheet}`);
    const [language, codes, lc, legacy] = inChild(`const x = ${JSON.stringify(xml)};
      return [m.readModelLanguage(x), m.importNotices(x).map((n) => n.code), await m.bpmnToLogicCore(x), m.bpmnToLogicCoreLegacy(x)];`);
    expect([language, codes, lc.language]).toEqual(['en', ['N01'], 'en']);
    expect(legacy.nodes.map((n) => n.name)).toEqual(['Lend']);
  });

  test('neither a comment nor a CDATA mark inside one takes anything out after it', () => {
    const { children } = parseXml('<a><b/><?xml-note a="<!-- <![CDATA["?><!-- ]]> <d/> --><c/></a>');
    expect(children.map((child) => child.tag)).toEqual(['b', 'c']);
  });
});

describe('comments', () => {
  test('a declaration mark inside a comment removes nothing after it', () => {
    const { children } = parseXml('<a><!-- <?xml --><b/><c name="Why?>"/></a>');
    expect(children.map((child) => child.tag)).toEqual(['b', 'c']);
  });

  test('many comment marks that are never closed cost no quadratic time', () => {
    // 2 MB: a scan to the end for every mark takes far longer than the kill limit of the child.
    expect(inChild(`return m.parseXml('<a label="' + '<!--'.repeat(500000) + '"/>').tag;`, 8000)).toBe('a');
  });

  test('many instruction marks that are never closed cost no quadratic time', () => {
    expect(inChild(`return m.parseXml('<a label="' + '<?'.repeat(1000000) + '"/>').tag;`, 8000)).toBe('a');
  });

  test.each([['<!--', '<!-- <b/> -->'], ['<![CDATA[', '<!-- <b/> -->'], ['<!--', '<![CDATA[<b/>]]>'], ['<?', '<!-- <b/> -->']])(
    'after two %s without an end, %s is still taken out', (open, later) => {
      const { children } = parseXml(`<a one="${open}" two="${open}">${later}</a>`);
      expect(children).toEqual([]);
    });
});
