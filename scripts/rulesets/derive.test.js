import { readFileSync } from 'node:fs';
import { deriveOntologyText } from './derive.mjs';
import { ontologyPath } from '../shared/resource-paths.js';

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
