/**
 * Derives the layer and rule nodes of references/ontology.jsonld from the rule register
 * (references/rulesets/). Development tool, not part of the package.
 *
 *   node rulesets/derive.mjs --check   exit 1 when the ontology differs from the register
 *   node rulesets/derive.mjs --write   write the derived nodes into the ontology
 *
 * The layer and rule nodes stand together in the `@graph`; exactly that stretch of text is replaced,
 * so the rest of the file keeps its form. Rules with `export: false` are never derived. A result the
 * ontology loader would refuse is never written: with such a file this tool could not start again.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { REGISTER, registerVocabulary } from '../shared/rule-register.js';
import { ontologyPath } from '../shared/resource-paths.js';
import { checkReferences, validateOntology } from '../shared/ontology.js';
import { isMainModule } from '../shared/entry-point.js';

const layerId = ({ kind, notations, name }) => `bg:layer-${kind === 'crossNotation' ? 'cross' : notations[0]}-${name}`;
const notationIds = (notations) => notations.map((n) => `bg:notation-${n}`);

function derivedNodes(register) {
  const { layers, rules } = registerVocabulary(register);
  return [
    ...layers.map((l) => ({
      '@id': layerId(l), '@type': 'bg:Layer', name: l.name, label: l.label, kind: l.kind, notation: notationIds(l.notations), ...(l.set && { set: l.set }),
    })),
    ...rules.map((r) => ({
      '@id': `bg:rule-${r.id}`, '@type': 'bg:Rule', name: r.id, kind: r.kind, notation: notationIds(r.notations),
      layer: layerId({ ...r, name: r.layer }), defaultSeverity: `bg:severity-${r.defaultSeverity}`, runsIn: r.runsIn, ...(r.set && { set: r.set }),
    })),
  ];
}

const FIRST = '"@id": "bg:layer-';
const LAST = '"@type": "bg:Rule"';
const NODE_END = '\n    }';

/**
 * The ontology text with its layer and rule nodes replaced by those of the register. Pure. Throws
 * when the result is not a valid ontology.
 * @param {string} ontologyText
 * @param {object} [register]
 * @returns {string}
 */
export function deriveOntologyText(ontologyText, register = REGISTER) {
  const first = ontologyText.indexOf(FIRST);
  const last = ontologyText.lastIndexOf(LAST);
  if (first === -1 || last < first) throw new Error('the ontology has no layer and rule nodes to replace');
  // The node opens with a line holding only "{", the line before its @id.
  const start = ontologyText.lastIndexOf('\n', ontologyText.lastIndexOf('{', first)) + 1;
  const end = ontologyText.indexOf(NODE_END, last) + NODE_END.length;
  const nodes = derivedNodes(register).map((n) => JSON.stringify(n, null, 2).replace(/^/gm, '    '));
  const derived = ontologyText.slice(0, start) + nodes.join(',\n') + ontologyText.slice(end);
  const onto = JSON.parse(derived);
  const problems = validateOntology(onto);
  if (!problems.length) problems.push(...checkReferences(onto));
  if (problems.length) throw new Error(`the derived ontology is not valid: ${problems.join('; ')}`);
  return derived;
}

function main(mode) {
  const path = ontologyPath();
  const text = readFileSync(path, 'utf8');
  const derived = deriveOntologyText(text);
  if (mode === '--write') {
    writeFileSync(path, derived);
    return 0;
  }
  if (mode !== '--check') {
    console.error('usage: node rulesets/derive.mjs --check | --write');
    return 2;
  }
  if (derived === text) return 0;
  const [a, b] = [text.split('\n'), derived.split('\n')];
  const line = a.findIndex((l, i) => l !== b[i]);
  console.error(`references/ontology.jsonld differs from the rule register, first at line ${line + 1}:\n- ${a[line]}\n+ ${b[line]}\nRun: node rulesets/derive.mjs --write`);
  return 1;
}

if (isMainModule(import.meta.url, process.argv[1])) process.exitCode = main(process.argv[2]);
