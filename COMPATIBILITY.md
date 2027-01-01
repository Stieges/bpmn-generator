# BPMN Compatibility Report

## Target: bpmn.io (bpmn-js)

The generated `.bpmn` files are designed to be compatible with [bpmn.io](https://bpmn.io/) / bpmn-js, the de-facto standard BPMN viewer/editor.

### Namespace Compliance

| Namespace | URI | Status |
|-----------|-----|--------|
| BPMN 2.0 Model | `http://www.omg.org/spec/BPMN/20100524/MODEL` | OK |
| BPMN DI | `http://www.omg.org/spec/BPMN/20100524/DI` | OK |
| DC | `http://www.omg.org/spec/DD/20100524/DC` | OK |
| DI | `http://www.omg.org/spec/DD/20100524/DI` | OK |
| XSI | `http://www.w3.org/2001/XMLSchema-instance` | OK |
| Target Namespace | `http://bpmn.io/schema/bpmn` | OK |

### Element Support

| Element | Generated | bpmn.io Compatible | Notes |
|---------|-----------|-------------------|-------|
| Task types (user, service, script, send, receive, manual, business rule) | Yes | Yes | |
| Call Activity | Yes | Yes | Bold border |
| Sub-Process (collapsed) | Yes | Partly | [+] marker. Its children are in the XML but have no diagram interchange (no `BPMNShape`/`BPMNEdge`, no plane of their own), so bpmn.io and the Camunda Modeler open an empty drill-down level; the children stay in the file. Set `isExpanded: true` to draw them, or give them a diagram of their own with `layout.collapsedSubPlanes` (view `lint-sauber`) |
| Sub-Process (expanded) | Yes | Yes | Inline children |
| Transaction | Yes | Yes | Double border (§10.3.5) |
| Event Sub-Process | Yes | Yes | Dashed border |
| Ad-hoc Sub-Process | Yes | Yes | Tilde marker; `isAdHoc` on a `subProcess`, written as `bpmn:adHocSubProcess` (§10.3.5) |
| Start/End Events | Yes | Yes | All marker types |
| Intermediate Events (catch/throw) | Yes | Yes | |
| Boundary Events (interrupting/non-interrupting) | Yes | Yes | |
| Gateways (XOR, AND, OR, Event-Based, Complex) | Yes | Yes | |
| Sequence Flows | Yes | Yes | With conditions, defaults |
| Message Flows | Yes | Yes | Cross-pool |
| Lanes/LaneSets | Yes | Yes | Single laneSet per process |
| Pools (expanded) | Yes | Yes | Horizontal |
| Pools (collapsed/black-box) | Yes | Yes | No processRef |
| Data Objects | Yes | Yes | With collection marker |
| Data Stores | Yes | Yes | |
| Text Annotations | Yes | Yes | |
| Groups | Yes | Yes | |
| Associations | Yes | Yes | Directed/undirected |
| Data input/output associations | Format 2.1 only | Yes | Read on import as directed associations, regenerated as plain directed associations; a format 2.1 model writes them natively (see references/omg-compliance.md) |

### DI (Diagram Interchange) Support

| Feature | Status | Notes |
|---------|--------|-------|
| BPMNShape with Bounds | OK | |
| isHorizontal on pools/lanes | OK | |
| isMarkerVisible on XOR gateways | OK | |
| isExpanded on sub-processes | OK | |
| BPMNEdge with waypoints | OK | Orthogonal routing |
| BPMNLabel Bounds | OK | Events, gateways, edge labels |

### Known Limitations

1. **No Camunda extensions** — No `camunda:` namespace attributes (formKey, assignee, etc.)
2. **Timer expressions** — Timer events have empty `<timerEventDefinition/>` (no duration/cycle)
3. **Conditional expressions** — Uses `tFormalExpression` with label text as expression body

### Verification

To verify compatibility, open generated `.bpmn` files at:
- https://demo.bpmn.io/ (online viewer)
- Camunda Modeler (desktop)

```bash
# Generate test output
node scripts/bpmn/pipeline.js tests/fixtures/simple-approval.json /tmp/test
# Open /tmp/test.bpmn in bpmn.io
```
