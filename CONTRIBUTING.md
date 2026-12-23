# Contributing to BPMN Generator

Thank you for your interest in contributing! This guide will help you get started.

## Development Setup

```bash
cd scripts/
npm install          # installs runtime + dev dependencies (Node >=20)
npm test             # run all tests (Jest + ES Modules)
```

### Smoke Test

```bash
node bpmn/pipeline.js ../tests/fixtures/simple-approval.json /tmp/test
# outputs: /tmp/test.bpmn + /tmp/test.svg
```

## Project Structure

```
scripts/           Pipeline modules (ES Modules, no CommonJS)
references/        Schema docs, prompt templates, OMG compliance mapping
rules/             Rule engine profiles (default, strict)
tests/fixtures/    Test inputs (JSON Logic-Core) + golden files
docs/              Generated pipeline self-diagram
```

See [README.md](README.md) for the full module architecture and dependency graph.

## Code Style

- **ES Modules** — `import`/`export`, no `require()`
- **Pure functions** — no global state except `CFG` (loaded from config.json)
- **Minimal dependencies** — 6 at runtime (`elkjs`, `bpmn-moddle`, `dmn-moddle`, `@modelcontextprotocol/sdk`, `ajv`, `ajv-formats`) plus one optional renderer for `--png`, `@resvg/resvg-wasm` (one package, no dependencies, no install scripts, wasm; npm shows a registry signature but no provenance attestation); adding one needs prior discussion, see [SECURITY.md](SECURITY.md#dependencies-and-supply-chain)
- **Config over code** — visual constants live in `scripts/config.json`
- **XML escaping** — always use `esc()` from `utils.js`
- **IDs** — must match `^[a-zA-Z_][a-zA-Z0-9_-]*$`

## Making Changes

1. **Fork** the repository and create a feature branch
2. **Read** the relevant module before modifying it
3. **Run tests** after every change: `npm test`
4. **Golden files** — never regenerate blindly. Inspect the `diff` first, decide whether the
   change is intended, only then regenerate — and in its own commit. All 7 fixtures with
   `.expected.bpmn`/`.expected.svg` goldens:
   ```bash
   for f in simple-approval multi-pool-collaboration expanded-subprocess \
            dense-edge-labels long-lane-names sparse-lanes wide-pipeline; do
     node bpmn/pipeline.js ../tests/fixtures/$f.json ../tests/fixtures/$f.expected
   done
   ```
   The same 7 fixtures also carry `.refined.bpmn`/`.refined.svg` goldens (visual refinement
   enabled, plus ELK wrapping) — regenerate those with `--refine --wrap`:
   ```bash
   for f in simple-approval multi-pool-collaboration expanded-subprocess \
            dense-edge-labels long-lane-names sparse-lanes wide-pipeline; do
     node bpmn/pipeline.js ../tests/fixtures/$f.json ../tests/fixtures/$f.refined --refine --wrap
   done
   ```
5. **Submit a PR** with a clear description of what changed and why

## Adding a New Rule

A rule has two halves: the check in code and its metadata in the rule register.

1. Add the check to `scripts/bpmn/rules.js` (DMN: `scripts/dmn/rules.js`). The entry holds only
   `id`, `check` and, for BPMN, `scope`; `check` returns `{ pass: true }` or `{ pass: false, message: '...' }`
2. Add the metadata as `references/rulesets/<set>/rules/<ID>.json` (schema:
   `references/rule-schema.json`) and list the ID in `references/rulesets/<set>/set.json`.
   Layer, default severity, description and sources belong here. In code they make the import fail
3. In `scripts/`, run `node rulesets/derive.mjs --write` to update the rule nodes of
   `references/ontology.jsonld`
4. Document it in `references/fachliches-regelwerk.md`, which also explains the register fields
5. Add a test next to the checks

## Adding a New BPMN Element

1. `types.js` — extend `bpmnXmlTag` map, add type predicate if needed
2. `layout.js` — `buildElkNode` for layout dimensions
3. `bpmn-xml.js` — XML serialization
4. `svg.js` — SVG rendering
5. `icons.js` — if icon/marker needed
6. `import.js` — BPMN XML → Logic-Core parsing
7. `references/omg-compliance.md` — update OMG mapping
8. `references/input-schema.json` — extend schema

## Testing

- All tests use **Jest** with ES Modules (`--experimental-vm-modules`)
- **Golden file tests** compare generated SVG/BPMN against `.expected.*` files
- **Round-trip tests** verify XML → parse → re-serialize produces valid output
- Test fixtures live in `tests/fixtures/`

## Reporting Issues

- Use GitHub Issues for bug reports and feature requests
- Include the Logic-Core JSON input that triggers the bug
- Include the generated SVG/BPMN if it's a visual issue

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
