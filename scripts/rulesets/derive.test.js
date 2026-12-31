import { readFileSync, rmSync } from 'node:fs';
import { deriveOntologyText } from './derive.mjs';
import { ontologyPath } from '../shared/resource-paths.js';
import { scriptsCopy } from '../../tests/support/scripts-copy.mjs';

const text = readFileSync(ontologyPath(), 'utf8');
test('the ontology rule and layer nodes are exactly what the register derives', () => {
  expect(deriveOntologyText(text)).toBe(text);
});
test('a changed default severity shows up in the derived text', async () => {
  const { REGISTER } = await import('../shared/rule-register.js');
  const rules = new Map(REGISTER.rules); rules.set('S14', { ...rules.get('S14'), severity: 'ERROR' });
  const out = deriveOntologyText(text, { ...REGISTER, rules });
  expect(JSON.parse(out)['@graph'].find((n) => n.name === 'S14' && n['@type'] === 'bg:Rule').defaultSeverity).toBe('bg:severity-ERROR');
});
test('WF_OR and WF_LIMIT are never derived', () => expect(deriveOntologyText(text)).not.toMatch(/WF_(OR|LIMIT)/));
test('a layer the notation does not have is refused instead of derived', async () => {
  const { REGISTER } = await import('../shared/rule-register.js');
  const rules = new Map(REGISTER.rules); rules.set('S01', { ...rules.get('S01'), layer: 'controls' });
  expect(() => deriveOntologyText(text, { ...REGISTER, rules })).toThrow(/^the derived ontology is not valid: .*S01.*controls/);
});

describe('the command line, on a copy', () => {
  const ONTO = 'references/ontology.jsonld';
  const S14 = 'references/rulesets/generator-bpmn/rules/S14.json';
  let copy;
  beforeEach(() => { copy = scriptsCopy(); });
  afterEach(() => rmSync(copy.root, { recursive: true, force: true }));
  const derive = (mode) => copy.node('rulesets/derive.mjs', mode);

  test('--check exits 1 on drift and writes nothing; --write writes; then --check exits 0', () => {
    expect(derive('--check').status).toBe(0);
    copy.write(S14, copy.read(S14).replace('"severity": "WARNING"', '"severity": "ERROR"'));
    const drift = derive('--check');
    expect(drift.status).toBe(1);
    expect(drift.stderr).toContain('+       "defaultSeverity": "bg:severity-ERROR"');
    expect(copy.read(ONTO)).toBe(text);
    expect(derive('--write').status).toBe(0);
    expect(JSON.parse(copy.read(ONTO))['@graph'].find((n) => n['@id'] === 'bg:rule-S14').defaultSeverity).toBe('bg:severity-ERROR');
    expect(derive('--check').status).toBe(0);
  }, 60000);

  test('--write with an unknown layer names rule and file, leaves the ontology alone and works again after the correction', () => {
    const good = copy.read(S14);
    copy.write(S14, good.replace('"layer": "soundness"', '"layer": "semantics"'));
    const refused = derive('--write');
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain('generator-bpmn/rules/S14.json: rule S14');
    expect(copy.read(ONTO)).toBe(text);
    copy.write(S14, good.replace('"severity": "WARNING"', '"severity": "ERROR"'));
    expect(derive('--write').status).toBe(0);
    expect(copy.read(ONTO)).not.toBe(text);
  }, 60000);
});
