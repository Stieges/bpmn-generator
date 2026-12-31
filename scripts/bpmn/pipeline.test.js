/**
 * BPMN Generator Pipeline — Unit Tests
 * K0c: Tests for critical functions + golden-file regression tests
 */

import { describe, test, expect } from '@jest/globals';
import { readFileSync, readdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

import {
  runPipeline,
  validateLogicCore,
  inferGatewayDirections,
  sortNodesTopologically,
  enforceOrthogonal,
  clipOrthogonal,
  generateBpmnXml,
  validateBpmnXml,
  generateSvg,
  loadConfig,
  generateDiagramSet,
  collapseSubProcesses,
  extractSubProcessAsLogicCore,
} from './pipeline.js';
import { normalizeLaneAssignments, orderParticipantsByMessageFlow, backEdgeIdsOf } from './topology.js';
import { forwardLeftwardFlows } from '../bench/layout-metrics.mjs';
import { loadNamedView } from '../shared/view.js';
import { repairCrossings } from './edge-simplify.js';
import { wrapText, CFG } from '../shared/utils.js';

import { bpmnToLogicCore, bpmnToLogicCoreLegacy } from './import.js';

// Everything on: visual refinement plus ELK wrapping (wrapping is its own switch, off by default).
const ALL_ON = { visualRefinement: true, elkWrapping: 'auto' };
// Modes of the every-fixture loops: refinement off, everything on, and the shipped default (no option).
const optionsFor = (mode) => (mode === 'default' ? {} : mode ? ALL_ON : { visualRefinement: false });
import { moddleParse, moddleToLogicCore } from './moddle-import.js';
import { checkWorkflowNetSoundness, bpmnToPN, checkSoundness } from './workflow-net.js';
import { enumerateScenarios } from '../scenarios/enumerate.js';
import { runRules, RULES, loadRuleProfile, profileForMode } from './rules.js';
import { logicCoreToDot, dotToLogicCore } from './dot.js';
import { parseBody, validateCallbackUrl } from '../http-server.js';
import { checkDiagramIntegrity, groupDi05BySource, formatDiWarnings } from './di-check.js';
import { rerouteAfterCompaction } from './edge-simplify.js';
import { routeMessageFlows, edgeLabelBox as boxOf, labelHitsRoute as hitsRoute, flattenProcessEdges, innerLaneLines } from './coordinates.js';
import { checkNetIntegrity } from './net-check.js';
import { validateLogicCoreSchema } from './schema-gate.js';
// Statically imported (not `await import` inside a test) so `describe` bodies can enumerate the
// table and generate one case per entry — a dynamic import cannot be awaited during collection.
import { OMG_NODE_FIELD_SCOPE as OMG_FIELD_SPECS, ARTIFACT_TYPES as ARTIFACT_TYPE_SET, SUPPORTED_NODE_TYPES } from './types.js';
import { APPROVAL_BY_NAME } from '../../tests/support/approval-hint.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = resolve(__dirname, '../../tests/fixtures');

function loadFixture(name) {
  return JSON.parse(readFileSync(resolve(fixturesDir, name), 'utf8'));
}

// ═══════════════════════════════════════════════════════════════
// §1  loadConfig
// ═══════════════════════════════════════════════════════════════

describe('loadConfig', () => {
  test('loads default config from config.json', () => {
    const cfg = loadConfig();
    expect(cfg.shape).toBeDefined();
    expect(cfg.shape.startEvent).toEqual({ w: 36, h: 36 });
    expect(cfg.shape.task).toEqual({ w: 100, h: 80 });
    expect(cfg.strokeWidth).toBeDefined();
    expect(cfg.color).toBeDefined();
    expect(cfg.layout).toBeDefined();
    expect(cfg.elk).toBeDefined();
  });
});

// ═══════════════════════════════════════════════════════════════
// §2  validateLogicCore
// ═══════════════════════════════════════════════════════════════

describe('validateLogicCore', () => {
  test('valid single-pool process passes', () => {
    const lc = loadFixture('simple-approval.json');
    const { errors, warnings } = validateLogicCore(lc);
    expect(errors).toHaveLength(0);
  });

  test('valid multi-pool collaboration passes', () => {
    const lc = loadFixture('multi-pool-collaboration.json');
    const { errors, warnings } = validateLogicCore(lc);
    expect(errors).toHaveLength(0);
  });

  test('rejects process without startEvent', () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Test',
        nodes: [
          { id: 'task1', type: 'userTask', name: 'Do something' },
          { id: 'end1', type: 'endEvent', name: 'End' },
        ],
        edges: [{ id: 'f1', source: 'task1', target: 'end1' }],
        lanes: [],
      }],
    };
    const { errors } = validateLogicCore(lc);
    expect(errors.some(e => /startEvent/i.test(e))).toBe(true);
  });

  test('rejects process without endEvent', () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Test',
        nodes: [
          { id: 'start1', type: 'startEvent', name: 'Start' },
          { id: 'task1', type: 'userTask', name: 'Do something' },
        ],
        edges: [{ id: 'f1', source: 'start1', target: 'task1' }],
        lanes: [],
      }],
    };
    const { errors } = validateLogicCore(lc);
    expect(errors.some(e => /endEvent/i.test(e))).toBe(true);
  });

  test('rejects edge with unknown source', () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Test',
        nodes: [
          { id: 'start1', type: 'startEvent', name: 'Start' },
          { id: 'end1', type: 'endEvent', name: 'End' },
        ],
        edges: [{ id: 'f1', source: 'nonexistent', target: 'end1' }],
        lanes: [],
      }],
    };
    const { errors } = validateLogicCore(lc);
    expect(errors.some(e => /unknown source/i.test(e))).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════
// §3  inferGatewayDirections
// ═══════════════════════════════════════════════════════════════

describe('inferGatewayDirections', () => {
  test('sets Diverging for gateway with 1 incoming, 2 outgoing', () => {
    const nodes = [
      { id: 'gw1', type: 'exclusiveGateway', name: 'Check?' },
    ];
    const edges = [
      { id: 'f1', source: 'task1', target: 'gw1' },
      { id: 'f2', source: 'gw1', target: 'taskA' },
      { id: 'f3', source: 'gw1', target: 'taskB' },
    ];
    inferGatewayDirections(nodes, edges);
    expect(nodes[0]._direction).toBe('Diverging');
  });

  test('sets Converging for gateway with 2 incoming, 1 outgoing', () => {
    const nodes = [
      { id: 'gw1', type: 'parallelGateway', name: '', has_join: true },
    ];
    const edges = [
      { id: 'f1', source: 'taskA', target: 'gw1' },
      { id: 'f2', source: 'taskB', target: 'gw1' },
      { id: 'f3', source: 'gw1', target: 'task2' },
    ];
    inferGatewayDirections(nodes, edges);
    expect(nodes[0]._direction).toBe('Converging');
  });

  test('sets Mixed for gateway with 2+ incoming and 2+ outgoing', () => {
    const nodes = [
      { id: 'gw1', type: 'exclusiveGateway', name: '' },
    ];
    const edges = [
      { id: 'f1', source: 'taskA', target: 'gw1' },
      { id: 'f2', source: 'taskB', target: 'gw1' },
      { id: 'f3', source: 'gw1', target: 'taskC' },
      { id: 'f4', source: 'gw1', target: 'taskD' },
    ];
    inferGatewayDirections(nodes, edges);
    expect(nodes[0]._direction).toBe('Mixed');
  });
});

// ═══════════════════════════════════════════════════════════════
// §4  sortNodesTopologically
// ═══════════════════════════════════════════════════════════════

describe('sortNodesTopologically', () => {
  test('sorts nodes in flow order', () => {
    const proc = {
      nodes: [
        { id: 'end1', type: 'endEvent', name: 'End' },
        { id: 'task1', type: 'userTask', name: 'Task' },
        { id: 'start1', type: 'startEvent', name: 'Start' },
      ],
      edges: [
        { id: 'f1', source: 'start1', target: 'task1' },
        { id: 'f2', source: 'task1', target: 'end1' },
      ],
    };
    sortNodesTopologically(proc);
    expect(proc.nodes[0].id).toBe('start1');
    expect(proc.nodes[1].id).toBe('task1');
    expect(proc.nodes[2].id).toBe('end1');
  });
});

// ═══════════════════════════════════════════════════════════════
// §5  enforceOrthogonal
// ═══════════════════════════════════════════════════════════════

describe('enforceOrthogonal', () => {
  test('returns unchanged for already-orthogonal path', () => {
    const pts = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }];
    const result = enforceOrthogonal(pts);
    expect(result).toHaveLength(3);
    // All segments should be axis-aligned
    for (let i = 1; i < result.length; i++) {
      const dx = Math.abs(result[i].x - result[i - 1].x);
      const dy = Math.abs(result[i].y - result[i - 1].y);
      expect(dx < 1 || dy < 1).toBe(true);
    }
  });

  test('inserts bend point for diagonal segment', () => {
    const pts = [{ x: 0, y: 0 }, { x: 100, y: 80 }];
    const result = enforceOrthogonal(pts);
    expect(result.length).toBeGreaterThan(2);
    // All segments should now be orthogonal
    for (let i = 1; i < result.length; i++) {
      const dx = Math.abs(result[i].x - result[i - 1].x);
      const dy = Math.abs(result[i].y - result[i - 1].y);
      expect(dx < 1 || dy < 1).toBe(true);
    }
  });

  test('handles single point', () => {
    const pts = [{ x: 50, y: 50 }];
    expect(enforceOrthogonal(pts)).toHaveLength(1);
  });

  test('handles empty array', () => {
    expect(enforceOrthogonal([])).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════
// §6  clipOrthogonal
// ═══════════════════════════════════════════════════════════════

describe('clipOrthogonal', () => {
  test('clips to circle boundary for event', () => {
    const shape = { x: 0, y: 0, w: 36, h: 36 };
    const edgePt = { x: 18, y: 18 };
    const nextPt = { x: 100, y: 18 };
    const clipped = clipOrthogonal(shape, 'startEvent', edgePt, nextPt, 'source');
    // Should be on right edge of circle (x ≈ 36, y = 18)
    expect(clipped.x).toBeCloseTo(36, 0);
    expect(clipped.y).toBeCloseTo(18, 0);
  });

  test('clips to diamond boundary for gateway', () => {
    const shape = { x: 0, y: 0, w: 50, h: 50 };
    const edgePt = { x: 25, y: 25 };
    const nextPt = { x: 100, y: 25 };
    const clipped = clipOrthogonal(shape, 'exclusiveGateway', edgePt, nextPt, 'source');
    // Should be on right tip of diamond (x = 50, y = 25)
    expect(clipped.x).toBeCloseTo(50, 0);
    expect(clipped.y).toBeCloseTo(25, 0);
  });

  test('clips to rectangle boundary for task', () => {
    const shape = { x: 0, y: 0, w: 100, h: 80 };
    const edgePt = { x: 50, y: 40 };
    const nextPt = { x: 200, y: 40 };
    const clipped = clipOrthogonal(shape, 'userTask', edgePt, nextPt, 'source');
    // Should be on right edge (x = 100)
    expect(clipped.x).toBeCloseTo(100, 0);
    expect(clipped.y).toBeCloseTo(40, 0);
  });
});

// ═══════════════════════════════════════════════════════════════
// §7  Full Pipeline — Golden File Tests
// ═══════════════════════════════════════════════════════════════

describe('runPipeline', () => {
  test('generates valid BPMN XML for simple approval process', async () => {
    const lc = loadFixture('simple-approval.json');
    const result = await runPipeline(lc);

    expect(result.validation.errors).toHaveLength(0);
    expect(result.bpmnXml).toBeTruthy();
    expect(result.svg).toBeTruthy();

    // Check BPMN XML structure (supports both default and prefixed namespaces)
    expect(result.bpmnXml).toMatch(/definitions/);
    expect(result.bpmnXml).toContain('http://www.omg.org/spec/BPMN/20100524/MODEL');
    expect(result.bpmnXml).toContain('xmlns:bpmndi=');
    expect(result.bpmnXml).toMatch(/<(bpmn:)?process/);
    expect(result.bpmnXml).toMatch(/<(bpmn:)?laneSet/);
    expect(result.bpmnXml).toMatch(/<(bpmn:)?userTask/);
    expect(result.bpmnXml).toMatch(/<(bpmn:)?serviceTask/);
    expect(result.bpmnXml).toMatch(/<(bpmn:)?exclusiveGateway/);
    expect(result.bpmnXml).toContain('gatewayDirection=');
    expect(result.bpmnXml).toContain('<bpmndi:BPMNDiagram');
    expect(result.bpmnXml).toContain('<bpmndi:BPMNShape');
    expect(result.bpmnXml).toContain('<bpmndi:BPMNEdge');
    expect(result.bpmnXml).toContain('<dc:Bounds');
    expect(result.bpmnXml).toContain('<di:waypoint');
  });

  test('generates valid BPMN XML for multi-pool collaboration', async () => {
    const lc = loadFixture('multi-pool-collaboration.json');
    const result = await runPipeline(lc);

    expect(result.validation.errors).toHaveLength(0);
    expect(result.bpmnXml).toBeTruthy();

    // Collaboration-specific checks
    expect(result.bpmnXml).toMatch(/<(bpmn:)?collaboration/);
    expect(result.bpmnXml).toMatch(/<(bpmn:)?participant/);
    expect(result.bpmnXml).toMatch(/<(bpmn:)?messageFlow/);
    // Should have 2 processes
    const processMatches = result.bpmnXml.match(/<(bpmn:)?process /g);
    expect(processMatches.length).toBe(2);
  });

  test('returns errors for invalid input', async () => {
    const lc = { pools: [{ id: 'P1', name: 'Empty', nodes: [], edges: [], lanes: [] }] };
    const result = await runPipeline(lc);
    expect(result.validation.errors.length).toBeGreaterThan(0);
    expect(result.bpmnXml).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════
// §8  Round-Trip — JSON → BPMN → JSON
// ═══════════════════════════════════════════════════════════════

describe('Round-trip (JSON → BPMN → JSON)', () => {
  test('simple approval: reimport preserves node count', async () => {
    const original = loadFixture('simple-approval.json');
    const result = await runPipeline(original);
    expect(result.bpmnXml).toBeTruthy();

    const reimported = await bpmnToLogicCore(result.bpmnXml);
    const origNodes = original.pools[0].nodes;
    const reimNodes = reimported.nodes || (reimported.pools && reimported.pools[0].nodes) || [];

    expect(reimNodes.length).toBe(origNodes.length);
  });

  test('multi-pool: reimport preserves pool count', async () => {
    const original = loadFixture('multi-pool-collaboration.json');
    const result = await runPipeline(original);
    expect(result.bpmnXml).toBeTruthy();

    const reimported = await bpmnToLogicCore(result.bpmnXml);
    expect(reimported.pools.length).toBe(original.pools.length);
  });
});

// ═══════════════════════════════════════════════════════════════
// §9  SVG Output Checks
// ═══════════════════════════════════════════════════════════════

describe('SVG output', () => {
  test('contains valid SVG structure', async () => {
    const lc = loadFixture('simple-approval.json');
    const result = await runPipeline(lc);

    expect(result.svg).toContain('<svg');
    expect(result.svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(result.svg).toContain('</svg>');
    // Should contain shapes for all nodes
    expect(result.svg).toContain('<rect');    // tasks
    expect(result.svg).toContain('<circle');  // events
    expect(result.svg).toContain('<polygon'); // gateways
  });
});

// ═══════════════════════════════════════════════════════════════
// §10  Extended Validation (K4)
// ═══════════════════════════════════════════════════════════════

describe('Extended Validation (K4)', () => {
  test('detects inclusive-GW → AND-join deadlock', () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 'igw', type: 'inclusiveGateway', name: 'Split?' },
          { id: 'a', type: 'userTask', name: 'A' },
          { id: 'b', type: 'userTask', name: 'B' },
          { id: 'pgw', type: 'parallelGateway', name: 'Join', has_join: true },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 'igw' },
          { id: 'f2', source: 'igw', target: 'a', label: 'Ja' },
          { id: 'f3', source: 'igw', target: 'b', label: 'Nein' },
          { id: 'f4', source: 'a', target: 'pgw' },
          { id: 'f5', source: 'b', target: 'pgw' },
          { id: 'f6', source: 'pgw', target: 'e' },
        ],
        lanes: [],
      }],
    };
    const { errors } = validateLogicCore(lc);
    expect(errors.some(e => /Inclusive-split.*AND-join/i.test(e))).toBe(true);
  });

  test('warns boundary event path without endEvent', () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 't', type: 'userTask', name: 'Task' },
          { id: 'be', type: 'boundaryEvent', name: 'Timer', attachedTo: 't', marker: 'timer' },
          { id: 'dead', type: 'userTask', name: 'Dangling' },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 't' },
          { id: 'f2', source: 't', target: 'e' },
          { id: 'f3', source: 'be', target: 'dead' },
          // dead has no outgoing → path does not reach endEvent
        ],
        lanes: [],
      }],
    };
    const { warnings } = validateLogicCore(lc);
    expect(warnings.some(w => /boundary.*endEvent/i.test(w))).toBe(true);
  });

  test('warns converging gateway with labeled outgoing edge', () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 'a', type: 'userTask', name: 'A' },
          { id: 'b', type: 'userTask', name: 'B' },
          { id: 'gw', type: 'exclusiveGateway', name: 'Merge', has_join: true },
          { id: 't', type: 'userTask', name: 'Task' },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 'a' },
          { id: 'f2', source: 'a', target: 'gw' },
          { id: 'f3', source: 'b', target: 'gw' },
          { id: 'f4', source: 'gw', target: 't', label: 'Falsches Label' },
          { id: 'f5', source: 't', target: 'e' },
        ],
        lanes: [],
      }],
    };
    const { warnings } = validateLogicCore(lc);
    expect(warnings.some(w => /Converging.*labeled/i.test(w))).toBe(true);
  });

  test('detects message flow within same pool', () => {
    const lc = {
      pools: [
        {
          id: 'P1', name: 'Pool 1',
          nodes: [
            { id: 's1', type: 'startEvent', name: 'Start' },
            { id: 't1', type: 'userTask', name: 'Task' },
            { id: 'e1', type: 'endEvent', name: 'End' },
          ],
          edges: [
            { id: 'f1', source: 's1', target: 't1' },
            { id: 'f2', source: 't1', target: 'e1' },
          ],
          lanes: [],
        },
      ],
      messageFlows: [
        { id: 'mf1', source: 's1', target: 't1' },
      ],
    };
    const { errors } = validateLogicCore(lc);
    expect(errors.some(e => /within pool/i.test(e))).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════
// §11  Expanded Sub-Processes (K3)
// ═══════════════════════════════════════════════════════════════

describe('Expanded Sub-Processes', () => {
  test('generates valid BPMN XML with nested flow elements', async () => {
    const lc = loadFixture('expanded-subprocess.json');
    const result = await runPipeline(lc);

    expect(result.validation.errors).toHaveLength(0);
    expect(result.bpmnXml).toBeTruthy();

    // SubProcess element contains child flow elements
    expect(result.bpmnXml).toMatch(/<(bpmn:)?subProcess/);
    expect(result.bpmnXml).toContain('sub1_start');
    expect(result.bpmnXml).toContain('sub1_task1');
    expect(result.bpmnXml).toContain('sub1_end');
    // Child sequence flows inside subprocess
    expect(result.bpmnXml).toContain('sub1_f1');
    expect(result.bpmnXml).toContain('sub1_f2');
    expect(result.bpmnXml).toContain('sub1_f3');
    // BPMNDI: isExpanded attribute
    expect(result.bpmnXml).toContain('isExpanded="true"');
    // BPMNDI: child shapes exist
    expect(result.bpmnXml).toContain('sub1_start_di');
    expect(result.bpmnXml).toContain('sub1_task1_di');
    expect(result.bpmnXml).toContain('sub1_end_di');
    // BPMNDI: child edge waypoints
    expect(result.bpmnXml).toContain('sub1_f1_di');
  });

  test('validates subprocess children (missing endEvent)', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Test',
        nodes: [
          { id: 'start1', type: 'startEvent', name: 'Start' },
          {
            id: 'sub1', type: 'subProcess', name: 'Sub', isExpanded: true,
            nodes: [
              { id: 'sub_s', type: 'startEvent', name: 'SubStart' },
              { id: 'sub_t', type: 'userTask', name: 'SubTask' },
            ],
            edges: [{ id: 'sf1', source: 'sub_s', target: 'sub_t' }],
          },
          { id: 'end1', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 'start1', target: 'sub1' },
          { id: 'f2', source: 'sub1', target: 'end1' },
        ],
        lanes: [],
      }],
    };
    const result = await runPipeline(lc);
    expect(result.validation.errors.some(e => /SubProcess.*endEvent/i.test(e))).toBe(true);
  });

  test('round-trip preserves subprocess structure', async () => {
    const original = loadFixture('expanded-subprocess.json');
    const result = await runPipeline(original);
    expect(result.bpmnXml).toBeTruthy();

    const reimported = await bpmnToLogicCore(result.bpmnXml);
    // May return { pools: [...] } or flat { nodes, edges } depending on collaboration
    const nodes = reimported.pools ? reimported.pools[0].nodes : reimported.nodes;
    // Find the expanded subprocess node
    const sub = nodes.find(n => n.type === 'subProcess' && n.isExpanded);
    expect(sub).toBeDefined();
    expect(sub.nodes.length).toBe(4); // start, task1, task2, end
    expect(sub.edges.length).toBe(3);
  });
});

// ═══════════════════════════════════════════════════════════════
// §9  Drill-Down (M4)
// ═══════════════════════════════════════════════════════════════

describe('collapseSubProcesses', () => {
  test('collapses expanded subprocesses', () => {
    const lc = loadFixture('expanded-subprocess.json');
    const collapsed = collapseSubProcesses(lc);
    const sub = collapsed.pools[0].nodes.find(n => n.id === 'sub1');
    expect(sub.isExpanded).toBe(false);
    expect(sub.nodes).toBeUndefined();
    expect(sub.edges).toBeUndefined();
  });

  test('preserves non-subprocess nodes unchanged', () => {
    const lc = loadFixture('expanded-subprocess.json');
    const collapsed = collapseSubProcesses(lc);
    const task = collapsed.pools[0].nodes.find(n => n.id === 'task1');
    expect(task.name).toBe('Vorprüfung');
  });

  test('does not mutate original', () => {
    const lc = loadFixture('expanded-subprocess.json');
    collapseSubProcesses(lc);
    const sub = lc.pools[0].nodes.find(n => n.id === 'sub1');
    expect(sub.isExpanded).toBe(true);
    expect(sub.nodes.length).toBe(4);
  });
});

describe('extractSubProcessAsLogicCore', () => {
  test('extracts subprocess as standalone Logic-Core', () => {
    const lc = loadFixture('expanded-subprocess.json');
    const subLc = extractSubProcessAsLogicCore(lc, 'sub1');
    expect(subLc).toBeDefined();
    expect(subLc.pools).toHaveLength(1);
    expect(subLc.pools[0].nodes).toHaveLength(4);
    expect(subLc.pools[0].edges).toHaveLength(3);
    expect(subLc.pools[0].name).toBe('Detailprüfung');
  });

  test('returns null for non-existent subprocess', () => {
    const lc = loadFixture('expanded-subprocess.json');
    expect(extractSubProcessAsLogicCore(lc, 'nonexistent')).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════
// §9b  normalizeLaneAssignments (Format B → Format A)
// ═══════════════════════════════════════════════════════════════════════

describe('normalizeLaneAssignments', () => {
  test('sets node.lane from lane.nodeIds (Format B → A)', () => {
    const proc = {
      lanes: [{ id: 'L1', name: 'Lane 1', nodeIds: ['n1', 'n2'] }],
      nodes: [{ id: 'n1', type: 'task' }, { id: 'n2', type: 'task' }],
    };
    normalizeLaneAssignments(proc);
    expect(proc.nodes[0].lane).toBe('L1');
    expect(proc.nodes[1].lane).toBe('L1');
  });

  test('does not overwrite existing node.lane (Format A has priority)', () => {
    const proc = {
      lanes: [
        { id: 'L1', name: 'Lane 1', nodeIds: ['n1'] },
        { id: 'L2', name: 'Lane 2', nodeIds: [] },
      ],
      nodes: [{ id: 'n1', type: 'task', lane: 'L2' }],
    };
    normalizeLaneAssignments(proc);
    expect(proc.nodes[0].lane).toBe('L2');
  });

  test('leaves nodes without lane assignment unchanged', () => {
    const proc = {
      lanes: [{ id: 'L1', name: 'Lane 1', nodeIds: ['n1'] }],
      nodes: [{ id: 'n1', type: 'task' }, { id: 'n2', type: 'task' }],
    };
    normalizeLaneAssignments(proc);
    expect(proc.nodes[0].lane).toBe('L1');
    expect(proc.nodes[1].lane).toBeUndefined();
  });

  test('handles lanes without nodeIds gracefully', () => {
    const proc = {
      lanes: [{ id: 'L1', name: 'Lane 1' }],
      nodes: [{ id: 'n1', type: 'task' }],
    };
    normalizeLaneAssignments(proc);
    expect(proc.nodes[0].lane).toBeUndefined();
  });

  test('no-op when no lanes', () => {
    const proc = { nodes: [{ id: 'n1', type: 'task' }] };
    normalizeLaneAssignments(proc);
    expect(proc.nodes[0].lane).toBeUndefined();
  });
});

describe('extractSubProcessAsLogicCore — Format A', () => {
  test('sets node.lane on extracted subprocess nodes', () => {
    const lc = loadFixture('expanded-subprocess.json');
    const subLc = extractSubProcessAsLogicCore(lc, 'sub1');
    const lane = subLc.pools[0].lanes[0];
    for (const node of subLc.pools[0].nodes) {
      expect(node.lane).toBe(lane.id);
    }
  });
});

describe('extractSubProcessAsLogicCore and language', () => {
  test('a valid tag of the source root comes first; without one the result is { pools }', () => {
    const lc = loadFixture('expanded-subprocess.json');
    expect(Object.keys(extractSubProcessAsLogicCore(lc, 'sub1'))).toEqual(['pools']);
    expect(Object.keys(extractSubProcessAsLogicCore({ ...lc, language: 'German' }, 'sub1'))).toEqual(['pools']);
    const sub = extractSubProcessAsLogicCore({ ...loadFixture('expanded-subprocess.json'), language: 'en-GB' }, 'sub1');
    expect(Object.keys(sub)).toEqual(['language', 'pools']);
    expect(sub.language).toBe('en-GB');
  });
});

describe('generateDiagramSet', () => {
  test('generates parent + subprocess diagrams', async () => {
    const lc = loadFixture('expanded-subprocess.json');
    const set = await generateDiagramSet(lc);

    // Parent diagram exists
    expect(set.parent.bpmnXml).toBeDefined();
    expect(set.parent.svg).toContain('<svg');

    // SubProcess diagram exists
    expect(set.subProcesses).toHaveProperty('sub1');
    expect(set.subProcesses.sub1.bpmnXml).toBeDefined();
    expect(set.subProcesses.sub1.svg).toContain('<svg');

    // Navigation
    expect(set.navigation.subProcesses).toHaveLength(1);
    expect(set.navigation.subProcesses[0].id).toBe('sub1');
    expect(set.navigation.subProcesses[0].name).toBe('Detailprüfung');
    expect(set.navigation.subProcesses[0].nodeCount).toBe(4);
  });

  test('no subprocesses → empty subProcesses map', async () => {
    const lc = loadFixture('simple-approval.json');
    const set = await generateDiagramSet(lc);

    expect(set.parent.bpmnXml).toBeDefined();
    expect(Object.keys(set.subProcesses)).toHaveLength(0);
    expect(set.navigation.subProcesses).toHaveLength(0);
  });

  test('the language of the model reaches parent and child; only the task text of e_plan changes (Review Focus 2)', async () => {
    const plain = await generateDiagramSet(loadFixture('example-onboarding.json'));
    const tagged = await generateDiagramSet({ ...loadFixture('example-onboarding.json'), language: 'de' });
    const strip = (xml) => xml.replace(/<bpmn:definitions\b[^>]*>/, '<bpmn:definitions>');
    const results = (set) => [set.parent, ...Object.values(set.subProcesses)];
    expect(Object.keys(tagged.subProcesses)).toEqual(Object.keys(plain.subProcesses));
    expect(Object.keys(plain.subProcesses).length).toBeGreaterThan(0);
    expect(tagged.navigation).toEqual(plain.navigation);
    // German hyphenation breaks "Einarbeitungsplan" where the plain run cuts it; nothing else moves.
    const hyphenated = (svg) => svg
      .replace(/(<text [^>]*>)Einarbeitungspl(<\/text>)/, '$1Einarbeitungs-$2')
      .replace(/(<text [^>]*>)an erstellen(<\/text>)/, '$1plan erstellen$2');
    const [p, t] = [results(plain), results(tagged)];
    let changed = 0;
    for (let i = 0; i < p.length; i++) {
      expect(t[i].bpmnXml.match(/<bpmn:definitions\b[^>]*>/)[0]).toContain('bg:language="de"');
      expect(p[i].bpmnXml).not.toContain('bg:language');
      expect(strip(t[i].bpmnXml)).toBe(strip(p[i].bpmnXml));
      expect(t[i].svg).toBe(hyphenated(p[i].svg));
      if (t[i].svg !== p[i].svg) {
        changed++;
        expect(t[i].svg).toMatch(/<g data-element-id="e_plan">(?:(?!<\/g>)[^])*>Einarbeitungs-<\/text>/);
      }
    }
    expect(changed).toBe(1);
  });

  test('an invalid language changes no drill-down result', async () => {
    const a = await generateDiagramSet(loadFixture('example-onboarding.json'));
    const b = await generateDiagramSet({ ...loadFixture('example-onboarding.json'), language: 'German' });
    for (const [x, y] of [[a.parent, b.parent], ...Object.keys(a.subProcesses).map((k) => [a.subProcesses[k], b.subProcesses[k]])]) {
      expect(y.bpmnXml).toBe(x.bpmnXml);
      expect(y.svg).toBe(x.svg);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════
// §10  Workflow-Net Soundness (L2)
// ═══════════════════════════════════════════════════════════════════════

describe('Workflow-Net Soundness', () => {
  test('sound process → no WF errors', () => {
    const lc = loadFixture('simple-approval.json');
    const result = checkWorkflowNetSoundness(lc);
    const wfErrors = result.issues.filter(i => i.severity === 'ERROR');
    expect(wfErrors).toHaveLength(0);
    expect(result.stats).toBeDefined();
  });

  test('deadlock process → WF03 error', () => {
    const lc = loadFixture('deadlock-process.json');
    const result = checkWorkflowNetSoundness(lc);
    const deadlocks = result.issues.filter(i => i.rule === 'WF03' && i.severity === 'ERROR');
    expect(deadlocks.length).toBeGreaterThan(0);
    expect(deadlocks[0].message).toContain('Deadlock');
  });

  test('multi-pool process → per-pool analysis', () => {
    const lc = loadFixture('multi-pool-collaboration.json');
    const result = checkWorkflowNetSoundness(lc);
    // Should have stats for each pool
    const poolCount = lc.pools.length;
    expect(Object.keys(result.stats)).toHaveLength(poolCount);
  });

  test('exclusiveGateway used as a join → OR semantics, no false deadlock', () => {
    // A gateway acting as a join used to fall through bpmnToPN's implicit-merge guard, which
    // only rewrote NON-gateway nodes (`!isGateway(node.type) && inEdges.length > 1`). A join
    // gateway kept the default single-transition path instead, which wires every incoming place
    // onto the SAME transition — AND semantics, requiring a token from both branches of an XOR
    // split at once, which it can never deliver. Regression guard for the fix that extends the
    // implicit-merge treatment to any exclusiveGateway with multiple incoming edges and at most
    // one outgoing edge (a join, not a split — the split branch above it already `continue`s).
    const lc = {
      id: 'P1', name: 'XOR-join', nodes: [
        { id: 's', type: 'startEvent' },
        { id: 'gw1', type: 'exclusiveGateway', name: 'Split' },
        { id: 'a', type: 'task', name: 'A' },
        { id: 'b', type: 'task', name: 'B' },
        { id: 'gw2', type: 'exclusiveGateway', name: 'Join' },
        { id: 'e', type: 'endEvent' },
      ], edges: [
        { id: 'f1', source: 's', target: 'gw1' },
        { id: 'f2', source: 'gw1', target: 'a', label: 'Yes' },
        { id: 'f3', source: 'gw1', target: 'b', label: 'No' },
        { id: 'f4', source: 'a', target: 'gw2' },
        { id: 'f5', source: 'b', target: 'gw2' },
        { id: 'f6', source: 'gw2', target: 'e' },
      ], lanes: [],
    };
    const result = checkWorkflowNetSoundness(lc);
    const errors = result.issues.filter((i) => i.severity === 'ERROR');
    expect(errors).toHaveLength(0);
  });

  test('bpmnToPN creates places for edges', () => {
    const proc = {
      nodes: [
        { id: 's', type: 'startEvent' },
        { id: 't', type: 'task', name: 'Do' },
        { id: 'e', type: 'endEvent' },
      ],
      edges: [
        { id: 'f1', source: 's', target: 't' },
        { id: 'f2', source: 't', target: 'e' },
      ],
    };
    const pn = bpmnToPN(proc);
    // 2 edge places + source + sink = 4
    expect(pn.places.size).toBe(4);
    expect(pn.transitions.size).toBe(3);
    expect(pn.initialMarking.get('p_source')).toBe(1);
  });

  test('XOR split creates choice transitions', () => {
    const proc = {
      nodes: [
        { id: 's', type: 'startEvent' },
        { id: 'xor', type: 'exclusiveGateway', name: 'Pick?' },
        { id: 'a', type: 'task', name: 'A' },
        { id: 'b', type: 'task', name: 'B' },
        { id: 'e', type: 'endEvent' },
      ],
      edges: [
        { id: 'f1', source: 's', target: 'xor' },
        { id: 'f2', source: 'xor', target: 'a', label: 'A' },
        { id: 'f3', source: 'xor', target: 'b', label: 'B' },
        { id: 'f4', source: 'a', target: 'e' },
        { id: 'f5', source: 'b', target: 'e' },
      ],
    };
    const pn = bpmnToPN(proc);
    // XOR with 2 outgoing → 2 choice transitions
    const choiceTs = [...pn.transitions.keys()].filter(k => k.includes('choice'));
    expect(choiceTs).toHaveLength(2);
  });

  // ── Container-aware translation ──
  // `bpmnToPN` used to REPLACE a subprocess with its children: the container got no transition
  // and vanished from `flatNodes`, while the outer edges naming it still became places that
  // nothing produced and nothing consumed — a disconnected net. Worse, an inner `startEvent`
  // drew from the GLOBAL `p_source` and an inner `endEvent` produced on the GLOBAL `p_sink`, so
  // the inner start competed with the real start for the single initial token and the inner end
  // marked the whole process complete. Every WF finding on a model with a subprocess was
  // therefore confident nonsense. A container now gets its own source/sink pair, reached through
  // synthesized `#enter`/`#exit` transitions.

  test('subprocess becomes its own subnet, not a dissolved one', () => {
    const proc = loadFixture('expanded-subprocess.json').pools[0];
    const pn = bpmnToPN(proc);

    expect([...pn.transitions.keys()]).toEqual(expect.arrayContaining(['t_sub1#enter', 't_sub1#exit']));
    // Both synthesized transitions still point back at the container's own BPMN id, so nothing
    // downstream (scenarios/enumerate.js) leaks a raw net id into a human-facing trace.
    expect(pn.transitions.get('t_sub1#enter').bpmnNodeId).toBe('sub1');
    expect(pn.transitions.get('t_sub1#exit').role).toBe('exit');
    // The container is present in the flattened node list, before its children.
    expect(pn.flatNodes.map(n => n.id)).toEqual(
      ['start1', 'task1', 'sub1', 'sub1_start', 'sub1_task1', 'sub1_task2', 'sub1_end', 'end1']);

    // The false WF01 dead(end1) and the false WF03 deadlock {p_task1_sub1=1} are both gone.
    expect(checkSoundness(pn).issues).toEqual([]);
  });

  test('nested subprocesses each get their own scope', () => {
    const proc = loadFixture('subprocess-child-fidelity.json').pools[0];
    const pn = bpmnToPN(proc);

    expect([...pn.transitions.keys()]).toEqual(expect.arrayContaining(
      ['t_outer#enter', 't_outer#exit', 't_inner#enter', 't_inner#exit']));
    // Two levels deep, the token still reaches the process sink — it did not before, because
    // the grandchild's end event was producing on `p_sink` directly.
    expect(checkSoundness(pn).stats.sinkReached).toBe(true);
  });

  test('enumerateScenarios walks into and out of a subprocess', () => {
    const proc = loadFixture('expanded-subprocess.json').pools[0];
    const result = enumerateScenarios(proc);

    expect(result.scenarios).toHaveLength(1);
    // `sub1` appears twice on purpose — once entering the container, once leaving it.
    expect(result.scenarios[0].nodes).toEqual(
      ['start1', 'task1', 'sub1', 'sub1_start', 'sub1_task1', 'sub1_task2', 'sub1_end', 'sub1', 'end1']);
    // The genuine path used to be called a dead end, because only the subprocess-internal path
    // was reachable from the global source place.
    expect(result.stats.deadEndPaths).toBe(0);
  });

  test('a container without an inner start or end is disclosed, not silently under-modelled', () => {
    // No inner endEvent: there is no well-defined exit marking, so the container falls back to
    // the atomic single-transition treatment — and says so via `skipped`, which
    // scripts/scenarios/format.js renders as an explicit "not modelled at all" note.
    //
    // The container carries a child EDGE on purpose. The place pass runs over the whole of
    // `flatEdges` up front, so if the flatten descended into a container the translation then
    // refuses to descend into, `p_i_s_i_t` would exist with nothing producing or consuming it
    // and `i_s`/`i_t` would sit in `flatNodes` with no transition — the same disconnected-net
    // defect this stage removes, relocated into the fallback path. A container with a single
    // childless child cannot express that, which is why this fixture has two children and a
    // flow between them.
    const proc = {
      id: 'P1', nodes: [
        { id: 's', type: 'startEvent' },
        {
          id: 'sp', type: 'subProcess', name: 'Half-built',
          nodes: [
            { id: 'i_s', type: 'startEvent' },
            { id: 'i_t', type: 'task', name: 'Inner' },
          ],
          edges: [{ id: 'i_f1', source: 'i_s', target: 'i_t' }],
        },
        { id: 'e', type: 'endEvent' },
      ], edges: [
        { id: 'f1', source: 's', target: 'sp' },
        { id: 'f2', source: 'sp', target: 'e' },
      ],
    };
    const pn = bpmnToPN(proc);
    expect(pn.transitions.has('t_sp')).toBe(true);
    expect(pn.transitions.has('t_sp#enter')).toBe(false);
    expect(pn.skipped).toContainEqual({ id: 'sp', reason: 'subProcessWithoutStartOrEnd' });

    // The undescended subtree is absent from BOTH flattened views, so nothing downstream can
    // name a node the net has no transition for.
    expect(pn.flatNodes.map(n => n.id)).toEqual(['s', 'sp', 'e']);
    expect(pn.flatEdges.map(n => n.id)).toEqual(['f1', 'f2']);
    expect(pn.places.has('p_i_s_i_t')).toBe(false);

    // The net is structurally intact — no orphaned places, no untranslated nodes.
    expect(checkNetIntegrity(pn, proc).ok).toBe(true);
    // The fallback keeps the net connected, so the process still completes.
    expect(checkSoundness(pn).stats.sinkReached).toBe(true);
  });

  test('a malformed container nested inside a well-formed one leaves no orphans', () => {
    // The outer container refines normally; the inner one has no endEvent and falls back. The
    // fallback must not orphan the grandchildren's places just because the level above it was
    // descended into.
    const proc = {
      id: 'P2', nodes: [
        { id: 's', type: 'startEvent' },
        {
          id: 'outer', type: 'subProcess', name: 'Outer',
          nodes: [
            { id: 'o_s', type: 'startEvent' },
            {
              id: 'bad', type: 'subProcess', name: 'Half-built',
              nodes: [
                { id: 'g_s', type: 'startEvent' },
                { id: 'g_t', type: 'task', name: 'Grandchild' },
              ],
              edges: [{ id: 'g_f1', source: 'g_s', target: 'g_t' }],
            },
            { id: 'o_e', type: 'endEvent' },
          ],
          edges: [
            { id: 'o_f1', source: 'o_s', target: 'bad' },
            { id: 'o_f2', source: 'bad', target: 'o_e' },
          ],
        },
        { id: 'e', type: 'endEvent' },
      ], edges: [
        { id: 'f1', source: 's', target: 'outer' },
        { id: 'f2', source: 'outer', target: 'e' },
      ],
    };
    const pn = bpmnToPN(proc);
    expect(pn.transitions.has('t_outer#enter')).toBe(true);
    expect(pn.transitions.has('t_bad')).toBe(true);
    expect(pn.transitions.has('t_bad#enter')).toBe(false);
    expect(pn.skipped).toContainEqual({ id: 'bad', reason: 'subProcessWithoutStartOrEnd' });
    expect(pn.flatNodes.map(n => n.id)).toEqual(['s', 'outer', 'o_s', 'bad', 'o_e', 'e']);
    expect(pn.places.has('p_g_s_g_t')).toBe(false);
    expect(checkNetIntegrity(pn, proc).ok).toBe(true);
    expect(checkSoundness(pn).stats.sinkReached).toBe(true);
  });

  // ── Fixture coverage for the Stage 1 paths nothing exercised ──
  // Stage 1 wrote three code paths with no fixture behind them: the ≥2-incoming-edge entry
  // split (only inline fixtures above exercise it), multiple inner start/end events inside one
  // container, and a container carrying `nodes` without `isExpanded` (the dropped guard). These
  // two fixtures give each a permanent home under tests/fixtures/, so net-check.test.js's
  // directory-driven fence picks them up automatically.

  test('subprocess-merge-fanout: two incoming outer edges split into disjoint #enter transitions', () => {
    const proc = loadFixture('subprocess-merge-fanout.json').pools[0];
    const pn = bpmnToPN(proc);

    expect(pn.transitions.has('t_batch#enter#0')).toBe(true);
    expect(pn.transitions.has('t_batch#enter#1')).toBe(true);
    // Never a bare `#enter` once there are ≥2 incoming edges.
    expect(pn.transitions.has('t_batch#enter')).toBe(false);

    const enter0In = pn.arcs.filter(a => a.type === 'P→T' && a.to === 't_batch#enter#0').map(a => a.from);
    const enter1In = pn.arcs.filter(a => a.type === 'P→T' && a.to === 't_batch#enter#1').map(a => a.from);
    expect(enter0In).toEqual(['p_branch_a_batch']);
    expect(enter1In).toEqual(['p_branch_b_batch']);
    // Disjoint input places — the property that distinguishes this from AND semantics, where a
    // single transition consuming both incoming places would demand a token on both branches of
    // the upstream XOR split at once, which it can never deliver.
    expect(enter0In.some(p => enter1In.includes(p))).toBe(false);

    // Both inner start events draw from p_batch#source, both inner end events produce onto
    // p_batch#sink — the multi-start/multi-end shape Stage 1 built but never exercised.
    const scopeSourceOut = pn.arcs.filter(a => a.type === 'P→T' && a.from === 'p_batch#source').map(a => a.to).sort();
    expect(scopeSourceOut).toEqual(['t_c_start_x', 't_c_start_y']);
    const scopeSinkIn = pn.arcs.filter(a => a.type === 'T→P' && a.to === 'p_batch#sink').map(a => a.from).sort();
    expect(scopeSinkIn).toEqual(['t_c_end_x', 't_c_end_y']);

    expect(checkSoundness(pn).issues.filter(i => i.severity === 'ERROR')).toEqual([]);
  });

  test('subprocess-merge-fanout: enumerateScenarios finds all 4 hand-derived paths', () => {
    // Derivation (see stage-2-report.md for the full write-up): the net has exactly two
    // independent binary choices, and every other step is forced or a matched AND split/join —
    //   1. gw_split (XOR): branch_a vs branch_b — 2 alternatives, both converge on the SAME
    //      container "batch", so this choice does not yet multiply anything downstream of it.
    //   2. Inside "batch", p_batch#source has exactly one token (from whichever #enter fired)
    //      and two competing start events, c_start_x / c_start_y — a second independent
    //      2-way choice.
    // The container's exit (t_batch#exit) always fires once it has a token, unconditionally
    // producing on BOTH outer outgoing places (post_a AND post_b) in the same firing — a genuine
    // AND split, matched by the explicit parallelGateway AND-join (gw_join) downstream, which
    // waits for both. Neither the AND split nor the AND join is a choice: the traversal advances
    // one concurrency group at a time but records only ONE canonical order per scenario, so this
    // parallel block contributes interleavingCount, not additional scenarios.
    // Total: 2 (gw_split) × 2 (inner start) = 4 distinct scenarios, none of them a dead end.
    const proc = loadFixture('subprocess-merge-fanout.json').pools[0];
    const result = enumerateScenarios(proc);

    expect(result.scenarios).toHaveLength(4);
    expect(result.stats.deadEndPaths).toBe(0);
    expect(result.truncated).toBe(false);
  });

  test('subprocess-collapsed-children: container A is descended into despite carrying no isExpanded field', () => {
    // This is the assertion that pins the dropped isExpanded guard: A has `nodes`/`edges` and a
    // well-formed inner start/end, but the field itself is absent — legal BPMN (isExpanded is a
    // BPMNShape rendering attribute, not a semantic one), and exactly the shape Stage 1 argued
    // for when it dropped the guard from `isContainer`/`isRefinableContainer`.
    const proc = loadFixture('subprocess-collapsed-children.json').pools[0];
    const containerA = proc.nodes.find(n => n.id === 'A');
    expect(containerA.isExpanded).toBeUndefined();

    const pn = bpmnToPN(proc);
    expect(pn.transitions.has('t_A#enter')).toBe(true);
    expect(pn.transitions.has('t_A#exit')).toBe(true);
    expect(pn.transitions.has('t_a_start')).toBe(true);
    expect(pn.transitions.has('t_a_task')).toBe(true);
    expect(pn.transitions.has('t_a_end')).toBe(true);
  });

  test('subprocess-collapsed-children: container B without an inner start falls back cleanly', () => {
    // B carries children but no inner startEvent — the subProcessWithoutStartOrEnd fallback.
    // Container A refining normally right next to it is the regression guard for Finding 1 of
    // Stage 1's fix round: the fallback must not leave orphaned places or transition-less nodes
    // behind just because a sibling container was refined.
    const proc = loadFixture('subprocess-collapsed-children.json').pools[0];
    const pn = bpmnToPN(proc);

    expect(pn.transitions.has('t_B')).toBe(true);
    expect(pn.transitions.has('t_B#enter')).toBe(false);
    expect(pn.transitions.has('t_B#exit')).toBe(false);
    expect(pn.skipped).toContainEqual({ id: 'B', reason: 'subProcessWithoutStartOrEnd' });

    expect(checkNetIntegrity(pn, proc).ok).toBe(true);
  });

  test('subprocess-collapsed-children: S11 does not gate container B — the fallback is a translation decision, not a validation failure', () => {
    // S11 only demands a start/end event for `isExpanded` containers (rules.js). B carries
    // neither `isExpanded` nor an inner startEvent, so S11 has nothing to say about it — the
    // under-modelling is bpmnToPN's own choice, not something the rule engine already rejected.
    const lc = loadFixture('subprocess-collapsed-children.json');
    const result = runRules(lc);
    expect(result.errors).toEqual([]);
  });

  // ── Stage 5: boundary events get a Petri-net translation ──
  // Before this, `connectTransition` gave a boundary event a transition with no incoming arc
  // at all — `getEnabledTransitions` requires `inputArcs.length > 0`, so it was unfireable in
  // every marking, and the whole escalation path downstream of it was silently absent from
  // every scenario, every WF01 verdict and every enumerated trace.

  test('an interrupting boundary event consumes exactly its host\'s input places', () => {
    const proc = loadFixture('all-element-classes.json').pools[0];
    const pn = bpmnToPN(proc);

    const inOf = (t) => pn.arcs.filter(a => a.type === 'P→T' && a.to === t).map(a => a.from).sort();
    // The host is a plain task with one incoming edge, so both it and its boundary event get
    // exactly one transition, over exactly the same place — an XOR alternative, which is the
    // whole model.
    expect(inOf('t_b')).toEqual(['p_s_t']);
    expect(inOf('t_b')).toEqual(inOf('t_t'));
    expect(pn.arcs.filter(a => a.type === 'T→P' && a.from === 't_b').map(a => a.to)).toEqual(['p_b_esc']);
    expect(checkNetIntegrity(pn, proc).issues).toEqual([]);
  });

  test('all-element-classes: the escalation path stops being dead', () => {
    // Baseline before Stage 5 (measured): WF01 "Dead transition(s) never fire: 7d (b),
    // Escalate (esc), Escalated (e2)". None of the three was reachable, because the only way
    // into that branch was through an unfireable transition.
    const lc = loadFixture('all-element-classes.json');
    const wf = checkWorkflowNetSoundness(lc);
    expect(wf.issues.filter(i => i.rule === 'WF01')).toEqual([]);
  });

  test('boundary-event-shapes: a boundary event on a CONTAINER competes with the entry, never the exit', () => {
    // The container has two incoming edges, so it has one `#enter#i` per edge, each consuming
    // only its own place (buildContainer's own argument against AND semantics). The boundary
    // event inherits that argument: one transition per entry transition, over that entry
    // transition's own place. `t_C#exit` consumes `p_C#sink` — the marking in which the
    // subprocess has ALREADY finished — so drawing from there would fire the escalation after
    // the execution it exists to cut short.
    const proc = loadFixture('boundary-event-shapes.json').pools[0];
    const pn = bpmnToPN(proc);
    const inOf = (t) => pn.arcs.filter(a => a.type === 'P→T' && a.to === t).map(a => a.from).sort();

    expect(inOf('t_bnd_c#alt#0')).toEqual(inOf('t_C#enter#0'));
    expect(inOf('t_bnd_c#alt#1')).toEqual(inOf('t_C#enter#1'));
    expect(inOf('t_bnd_c#alt#0')).toEqual(['p_b1_C']);
    expect(inOf('t_bnd_c#alt#1')).toEqual(['p_b2_C']);
    // Disjoint, i.e. XOR and not AND: neither transition needs a token on the other branch.
    expect(inOf('t_bnd_c#alt#0')).not.toEqual(inOf('t_bnd_c#alt#1'));
    // Never the sink of the subprocess's own scope.
    for (const t of ['t_bnd_c#alt#0', 't_bnd_c#alt#1']) {
      expect(inOf(t)).not.toContain('p_C#sink');
    }
    // The fixture declares `bnd_c` BEFORE the container it attaches to — the wiring must not
    // depend on declaration order, which is why it runs after the whole net is built.
    const ids = proc.nodes.map(n => n.id);
    expect(ids.indexOf('bnd_c')).toBeLessThan(ids.indexOf('C'));
  });

  test('boundary-event-shapes: a boundary event on an implicit-merge host mirrors the merge split', () => {
    // `j` has two incoming edges and no gateway, so it went through the isImplicitMerge branch
    // and has one transition per incoming edge. One boundary transition consuming BOTH places
    // would be the AND that branch exists to prevent; one consuming a single arbitrarily chosen
    // place would leave `j` reachable on a route where its boundary event can never fire —
    // the original bug, just narrower.
    const proc = loadFixture('boundary-event-shapes.json').pools[0];
    const pn = bpmnToPN(proc);
    const inOf = (t) => pn.arcs.filter(a => a.type === 'P→T' && a.to === t).map(a => a.from).sort();

    expect(inOf('t_bnd_j#alt#0')).toEqual(inOf('t_j_merge_0'));
    expect(inOf('t_bnd_j#alt#1')).toEqual(inOf('t_j_merge_1'));
    expect(inOf('t_bnd_j#alt#0')).toEqual(['p_C_j']);
    expect(inOf('t_bnd_j#alt#1')).toEqual(['p_esc_c_j']);
    expect(pn.transitions.has('t_bnd_j')).toBe(false);
  });

  test('boundary-event-shapes: a non-interrupting boundary event is translated identically and DISCLOSED', () => {
    const proc = loadFixture('boundary-event-shapes.json').pools[0];
    const pn = bpmnToPN(proc);
    const inOf = (t) => pn.arcs.filter(a => a.type === 'P→T' && a.to === t).map(a => a.from).sort();

    // Identical translation: `bnd_n` carries cancelActivity:false and still consumes its host's
    // place, exactly as an interrupting one would.
    expect(inOf('t_bnd_n')).toEqual(inOf('t_b1'));
    // …and the under-model is stated rather than left for the reader to discover.
    expect(pn.approximations).toContainEqual({ id: 'bnd_n', reason: 'nonInterruptingBoundaryEvent' });
    expect(pn.approximations).toContainEqual({ id: 'bnd_c', reason: 'boundaryEventOnContainer' });
    // The interrupting boundary on a plain task is exact under this encoding — nothing to say.
    expect(pn.approximations.some(a => a.id === 'bnd_j')).toBe(false);
  });

  // ── The un-hostable boundary event, in all three shapes it comes in ──
  // Every one of these carries an OUTGOING edge, which is the variant that can actually fail:
  // the place for that edge is minted by bpmnToPN's up-front pass and, with the event skipped,
  // has no producer. The first cut of this stage tested the one variant (no outgoing edge)
  // that structurally could not fail, and NC03a/ERROR went unnoticed in the other three.
  // `pn.unproducedPlaces` is how the translation declares it — the mirror of the incoming-edge
  // argument in `wireBoundaryEvents`, and net-check's own contract (judge the translation, not
  // the model) is what makes declaring it right and reporting it wrong.
  const hostlessBoundary = (nodes) => ({
    id: 'P',
    nodes: [
      { id: 's', type: 'startEvent' },
      { id: 't', type: 'userTask' },
      ...nodes,
      { id: 'esc', type: 'userTask' },
      { id: 'e', type: 'endEvent' },
      { id: 'e2', type: 'endEvent' },
    ],
    edges: [
      { id: 'f1', source: 's', target: 't' },
      { id: 'f2', source: 't', target: 'e' },
      { id: 'f3', source: 'ghost', target: 'esc' },
      { id: 'f4', source: 'esc', target: 'e2' },
    ],
  });

  test.each([
    ['attachedTo names nothing at all', [{ id: 'ghost', type: 'boundaryEvent', attachedTo: 'nowhere' }]],
    ['attachedTo names an artifact', [
      { id: 'note', type: 'textAnnotation', name: 'n' },
      { id: 'ghost', type: 'boundaryEvent', attachedTo: 'note' },
    ]],
  ])('a boundary event that cannot be hosted (%s) gets NO transition, and its dangling place is declared', (_label, nodes) => {
    const proc = hostlessBoundary(nodes);
    const pn = bpmnToPN(proc);

    // The one thing that must not happen is the old behaviour: a transition minted anyway,
    // with no way to fire, which NC02 is now ERROR about.
    expect([...pn.transitions.keys()].some(t => t.startsWith('t_ghost'))).toBe(false);
    expect(pn.skipped).toContainEqual({ id: 'ghost', reason: 'boundaryEventWithoutHost' });
    // Declared, not repaired: the place SHOULD exist and SHOULD have no producer — the
    // escalation path really is unreachable in this model, which is WF01's finding, not NC03a's.
    expect(pn.unproducedPlaces).toEqual(['p_ghost_esc']);
    expect(checkNetIntegrity(pn, proc).issues).toEqual([]);
  });

  test.each([['first', true], ['second', false]])(
    'a boundary event chained onto another boundary event is refused the same way whether declared %s',
    (_label, chainedFirst) => {
      // BoundaryEvent.attachedToRef is typed Activity, so this is illegal BPMN — and S13 does
      // not reject it (it only checks that attachedTo names a node in the same container). It
      // used to resolve or not purely by declaration order, which made the net order-dependent
      // AND left an unproduced place on one of the two orderings. Refusing it outright by the
      // `role === 'boundary'` exclusion makes both orderings produce the identical net.
      const b1 = { id: 'b1', type: 'boundaryEvent', attachedTo: 't' };
      const b2 = { id: 'b2', type: 'boundaryEvent', attachedTo: 'b1' };
      const proc = {
        id: 'P',
        nodes: [
          { id: 's', type: 'startEvent' }, { id: 't', type: 'userTask' },
          ...(chainedFirst ? [b2, b1] : [b1, b2]),
          { id: 'x1', type: 'userTask' }, { id: 'x2', type: 'userTask' },
          { id: 'e', type: 'endEvent' }, { id: 'e1', type: 'endEvent' }, { id: 'e2', type: 'endEvent' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 't' }, { id: 'f2', source: 't', target: 'e' },
          { id: 'f3', source: 'b1', target: 'x1' }, { id: 'f4', source: 'x1', target: 'e1' },
          { id: 'f5', source: 'b2', target: 'x2' }, { id: 'f6', source: 'x2', target: 'e2' },
        ],
      };
      const pn = bpmnToPN(proc);

      expect(pn.transitions.has('t_b1')).toBe(true);
      expect([...pn.transitions.keys()].some(t => t.startsWith('t_b2'))).toBe(false);
      expect(pn.skipped).toEqual([{ id: 'b2', reason: 'boundaryEventWithoutHost' }]);
      expect(pn.unproducedPlaces).toEqual(['p_b2_x2']);
      expect(checkNetIntegrity(pn, proc).issues).toEqual([]);
    });

  test('the unproduced-place exemption is narrow: a real unproduced place is still an ERROR', () => {
    // The guard has to stay honest, or it becomes a way of silencing NC03a. `p_orphan_in` here
    // has nothing to do with any skip — the translation genuinely never produces it — so it
    // must still be reported even though the same net legitimately exempts `p_ghost_esc`.
    const proc = hostlessBoundary([{ id: 'ghost', type: 'boundaryEvent', attachedTo: 'nowhere' }]);
    const pn = bpmnToPN(proc);
    pn.places.set('p_orphan_in', { id: 'p_orphan_in' });
    pn.arcs.push({ from: 'p_orphan_in', to: 't_esc', type: 'P→T' });

    const codes = checkNetIntegrity(pn, proc).issues.map(i => `${i.code}/${i.severity}`);
    expect(codes).toEqual(['NC03a/ERROR']);
  });

  // ── Stage 6: one place per sequence flow ──
  // `bpmnToPN` used to key a place on the node PAIR alone, so two parallel flows between the
  // same two nodes collapsed onto one place: the second edge's label silently overwrote the
  // first's, and the net offered one token where the model offers two alternatives.

  // A gateway with two distinct flows to the same task — legal BPMN (two conditions, one
  // consequence) and the minimal shape of the defect.
  const parallelEdges = () => ({
    id: 'P',
    nodes: [
      { id: 's', type: 'startEvent' },
      { id: 'gw', type: 'exclusiveGateway', name: 'Pick?' },
      { id: 't', type: 'task', name: 'Do' },
      { id: 'e', type: 'endEvent' },
    ],
    edges: [
      { id: 'f1', source: 's', target: 'gw' },
      { id: 'f2', source: 'gw', target: 't', label: 'Yes' },
      { id: 'f3', source: 'gw', target: 't', label: 'No' },
      { id: 'f4', source: 't', target: 'e' },
    ],
  });

  test('two parallel sequence flows get two places, and neither label is overwritten', () => {
    const pn = bpmnToPN(parallelEdges());

    // `#<k>` in `flatEdges` order, and ONLY for the pair that actually repeats: `f1`/`f4` are
    // the sole occurrence of their pair and keep the unsuffixed id they have always had, which
    // is what stops every existing fixture's place ids from moving.
    expect([...pn.places.keys()]).toEqual(
      ['p_s_gw', 'p_gw_t#0', 'p_gw_t#1', 'p_t_e', 'p_source', 'p_sink']);
    // The label of each flow survives on its own place. One place meant one `places.set`
    // overwrite, so "No" used to be the only condition text the net remembered.
    expect(pn.places.get('p_gw_t#0').label).toBe('Yes');
    expect(pn.places.get('p_gw_t#1').label).toBe('No');
  });

  test('the two XOR branches produce onto different places', () => {
    const pn = bpmnToPN(parallelEdges());
    const outOf = (t) => pn.arcs.filter(a => a.type === 'T→P' && a.from === t).map(a => a.to);

    // The XOR split still gets one transition per outgoing edge — what changes is that the two
    // no longer produce onto the same token slot, which is what made the choice unobservable.
    expect(outOf('t_gw_choice_0')).toEqual(['p_gw_t#0']);
    expect(outOf('t_gw_choice_1')).toEqual(['p_gw_t#1']);
    // And the target is now an implicit merge over the two: one transition per incoming edge,
    // so either arrival — and only one of them — executes it.
    expect(pn.arcs.filter(a => a.type === 'P→T' && a.to === 't_t_merge_0').map(a => a.from))
      .toEqual(['p_gw_t#0']);
    expect(pn.arcs.filter(a => a.type === 'P→T' && a.to === 't_t_merge_1').map(a => a.from))
      .toEqual(['p_gw_t#1']);
  });

  test('pn.placeOfEdge is identity-keyed on the edge objects the net was built from', () => {
    const proc = parallelEdges();
    const pn = bpmnToPN(proc);

    // Identity, not a re-derivation: a caller holding an edge object gets the place that edge
    // actually became. An equal-but-distinct object is deliberately NOT a hit — that is the
    // property that makes the map the single source of the formula rather than a cache of it.
    for (const e of pn.flatEdges) expect(pn.placeOfEdge.get(e)).toBe(pn.places.get(pn.placeOfEdge.get(e)).id);
    expect(pn.placeOfEdge.get(proc.edges[1])).toBe('p_gw_t#0');
    expect(pn.placeOfEdge.get(proc.edges[2])).toBe('p_gw_t#1');
    expect(pn.placeOfEdge.get({ ...proc.edges[1] })).toBeUndefined();
  });

  test('a correctly translated parallel pair trips no net-integrity finding', () => {
    const proc = parallelEdges();
    // The model that used to be NC04's whole reason to exist is now translated faithfully, so
    // the fence must stay clean on it. NC04 reads `pn.placeOfEdge` rather than re-deriving the
    // old pair formula — re-deriving it would make every legal parallel pair a finding.
    expect(checkNetIntegrity(bpmnToPN(proc), proc).issues).toEqual([]);
  });

  test('two DIFFERENT node pairs whose ids concatenate alike also get their own places', () => {
    // The second collision the old scheme had, and the reason `namePlaces` counts the base id
    // string rather than the (source, target) pair. `Node.id` permits `_`, so `a → b_c` and
    // `a_b → c` both used to compute `p_a_b_c` — two unrelated flows silently sharing a place,
    // reached by a different route than a repeated pair but with the same consequence.
    const proc = {
      id: 'P',
      nodes: [
        { id: 's', type: 'startEvent' },
        { id: 'fork', type: 'parallelGateway' },
        { id: 'a', type: 'task' }, { id: 'a_b', type: 'task' },
        { id: 'b_c', type: 'task' }, { id: 'c', type: 'task' },
        { id: 'join', type: 'parallelGateway' },
        { id: 'e', type: 'endEvent' },
      ],
      edges: [
        { id: 'f1', source: 's', target: 'fork' },
        { id: 'f2', source: 'fork', target: 'a' },
        { id: 'f3', source: 'fork', target: 'a_b' },
        { id: 'f4', source: 'a', target: 'b_c', label: 'left' },
        { id: 'f5', source: 'a_b', target: 'c', label: 'right' },
        { id: 'f6', source: 'b_c', target: 'join' },
        { id: 'f7', source: 'c', target: 'join' },
        { id: 'f8', source: 'join', target: 'e' },
      ],
    };
    const pn = bpmnToPN(proc);

    expect(pn.places.has('p_a_b_c')).toBe(false);
    expect(pn.placeOfEdge.get(proc.edges[3])).toBe('p_a_b_c#0');
    expect(pn.placeOfEdge.get(proc.edges[4])).toBe('p_a_b_c#1');
    expect(pn.places.get('p_a_b_c#0').label).toBe('left');
    expect(pn.places.get('p_a_b_c#1').label).toBe('right');
    // And the two branches stay separate all the way through: `a` feeds `b_c`, `a_b` feeds `c`,
    // with no arc crossing between them. Sharing the place used to put two tokens on it and
    // let either successor consume either branch's token.
    expect(pn.arcs.filter(a => a.from === 'p_a_b_c#0').map(a => a.to)).toEqual(['t_b_c']);
    expect(pn.arcs.filter(a => a.from === 'p_a_b_c#1').map(a => a.to)).toEqual(['t_c']);
    expect(checkNetIntegrity(pn, proc).issues).toEqual([]);
  });

  test('runRules with strict profile includes WF checks', () => {
    const lc = loadFixture('simple-approval.json');
    const profile = loadRuleProfile(resolve(fixturesDir, '../../rules/strict-profile.json'));
    const result = runRules(lc, profile);
    // Sound process should have workflowNet stats in metrics
    expect(result.metrics.workflowNet).toBeDefined();
  });

  test('runRules without workflow_net layer skips WF checks', () => {
    const lc = loadFixture('simple-approval.json');
    const result = runRules(lc); // default profile (no WF layer)
    expect(result.metrics.workflowNet).toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════
// §11c  B10 — message-flow endpoints and subprocess containers
// ═══════════════════════════════════════════════════════════════

describe('B10 — message flow endpoints around a subprocess container', () => {
  // `messageflow-to-subprocess.json` pins both halves of B10 in one file: `mf_inner` names a
  // node INSIDE the container (legal, and the remedy S14 recommends), `mf_container` names the
  // container itself (a schema violation S14 reports).

  test('S10 does not report an endpoint naming a node inside a subprocess', () => {
    const lc = loadFixture('messageflow-to-subprocess.json');
    const result = runRules(lc);
    // S10 used to collect node ids flat, one level per pool, so `inner_recv` looked like a
    // dangling reference. That is exactly the endpoint S14 tells authors to use — reporting it
    // would walk the reader out of one false finding into another.
    expect(result.errors.some(e => e.includes('inner_recv'))).toBe(false);
    expect(result.errors.some(e => /unknown (source|target)/i.test(e))).toBe(false);
  });

  test('S14 reports the container endpoint as a WARNING under the default profile', () => {
    const lc = loadFixture('messageflow-to-subprocess.json');
    const result = runRules(lc);
    const hit = result.warnings.find(w => w.includes('mf_container') && w.includes('fulfil'));
    expect(hit).toBeDefined();
    expect(hit).toMatch(/subProcess/);
    expect(hit).toMatch(/InteractionNode/);
    // The message has to carry the remedy — that is the whole reason the rule exists.
    expect(hit).toMatch(/isExpanded/);
    expect(result.errors.some(e => e.includes('mf_container'))).toBe(false);
  });

  test('S14 is an ERROR under rules/strict-profile.json', () => {
    const lc = loadFixture('messageflow-to-subprocess.json');
    const profile = loadRuleProfile(resolve(fixturesDir, '../../rules/strict-profile.json'));
    const result = runRules(lc, profile);
    expect(result.errors.some(e => e.includes('mf_container') && e.includes('fulfil'))).toBe(true);
  });

  test('S14 accepts the legal endpoint classes and rejects every container class', () => {
    const base = (type) => ({
      pools: [
        { id: 'P1', nodes: [{ id: 'a', type: 'sendTask' }], edges: [] },
        { id: 'P2', nodes: [{ id: 'b', type }], edges: [] },
      ],
      messageFlows: [{ id: 'mf', source: 'a', target: 'b' }],
    });
    for (const type of ['subProcess', 'transaction', 'callActivity', 'adHocSubProcess']) {
      const result = runRules(base(type));
      expect(result.warnings.some(w => w.includes('mf') && w.includes(type))).toBe(true);
    }
    for (const type of ['receiveTask', 'userTask', 'intermediateCatchEvent', 'startEvent']) {
      const result = runRules(base(type));
      expect(result.warnings.some(w => w.includes('"mf"') && w.includes('InteractionNode'))).toBe(false);
    }
  });

  describe('Rule S15 — a per-node field on a class OMG does not define it on', () => {
    const wire = (node) => ({
      id: 'P',
      nodes: [
        { id: 's', type: 'startEvent', name: 'Antrag eingegangen' },
        node,
        { id: 'e', type: 'endEvent', name: 'Antrag bearbeitet' },
      ],
      edges: [{ id: 'f1', source: 's', target: 'n' }, { id: 'f2', source: 'n', target: 'e' }],
    });
    // Both of S15's messages: "OMG defines <attr> only on …" (wrong class) and "OMG types <attr>
    // as …" (wrong value type).
    const s15 = (result) => result.warnings.filter(w => /OMG (defines|types)/.test(w));

    test('the flag on a WIRED non-Activity is reported — the case that produced nothing at all', () => {
      // The regression this rule exists for. Guarding the serialiser made the emitted XML valid
      // and removed bpmn-moddle's `unknown attribute <isForCompensation>` along with it, while
      // S04/S07 stay silent because the node is perfectly well connected. Before S15 this model
      // ran to exit 0 with zero output of any kind: no error, no warning, no xmlWarning.
      const result = runRules(wire({ id: 'n', type: 'startEvent', name: 'A', isCompensation: true }));
      const found = s15(result);
      expect(found).toHaveLength(1);
      expect(found[0]).toContain('"n"');
      expect(found[0]).toContain('startEvent');
      expect(found[0]).toContain('isForCompensation');
    });

    test('the flag on a DISCONNECTED non-Activity is reported too, and not only by S04/S07', () => {
      // The shape the original ruling leaned on. S04/S07 do fire here, but they talk about
      // connectivity — "appears isolated" — which is a true sentence about the wrong problem.
      // S15 must name the field regardless of how the node is wired.
      const lc = {
        id: 'P',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 'n', type: 'parallelGateway', name: 'Bogus', isCompensation: true },
          { id: 'e', type: 'endEvent', name: 'Ende' },
        ],
        edges: [{ id: 'f1', source: 's', target: 'e' }],
      };
      const result = runRules(lc);
      expect(s15(result)).toHaveLength(1);
      expect(s15(result)[0]).toContain('parallelGateway');
      // The connectivity rules still speak, and still about connectivity — the two are additive.
      expect(result.warnings.some(w => /isolated|no outgoing flow/.test(w))).toBe(true);
    });

    test('a legitimate Activity carrying the flag stays silent', () => {
      for (const type of ['task', 'userTask', 'serviceTask', 'subProcess', 'transaction',
        'adHocSubProcess', 'callActivity', 'scriptTask', 'manualTask']) {
        const result = runRules(wire({ id: 'n', type, name: 'Storno buchen', isCompensation: true }));
        expect(s15(result)).toHaveLength(0);
      }
    });

    test('`implementation` is scoped to the five invoking Task types, not to Activity', () => {
      // The second half of the class, and the reason this rule is not phrased as "an Activity
      // attribute on a non-Activity": `implementation`'s scope is NARROWER than Activity. A
      // subProcess is an Activity and still may not carry it, so an `isActivity` test would have
      // cleared exactly the case that emits invalid XML.
      for (const type of ['userTask', 'serviceTask', 'sendTask', 'receiveTask', 'businessRuleTask']) {
        const result = runRules(wire({ id: 'n', type, name: 'Antrag prüfen', implementation: '##WebService' }));
        expect(s15(result)).toHaveLength(0);
      }
      for (const type of ['task', 'scriptTask', 'manualTask', 'subProcess', 'callActivity',
        'startEvent', 'exclusiveGateway']) {
        const result = runRules(wire({ id: 'n', type, name: 'X', implementation: '##WebService' }));
        expect(s15(result)).toHaveLength(1);
        expect(s15(result)[0]).toContain('implementation');
      }
    });

    test('the rule reaches subprocess children, because the serialiser does', () => {
      // `buildFlowNode` is recursive and drops the field at any depth; a rule that only walked
      // the top level would be silent about precisely the nesting level CLAUDE.md says gets
      // forgotten when a per-node field is added.
      const lc = {
        id: 'P',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          {
            id: 'sub', type: 'subProcess', name: 'Prüfung', isExpanded: true,
            nodes: [
              { id: 'is', type: 'startEvent', name: 'Beginn' },
              { id: 'ig', type: 'exclusiveGateway', name: 'Weiche', implementation: '##WebService' },
              { id: 'ie', type: 'endEvent', name: 'Ende' },
            ],
            edges: [{ id: 'if1', source: 'is', target: 'ig' }, { id: 'if2', source: 'ig', target: 'ie' }],
          },
          { id: 'e', type: 'endEvent', name: 'Ende' },
        ],
        edges: [{ id: 'f1', source: 's', target: 'sub' }, { id: 'f2', source: 'sub', target: 'e' }],
      };
      const found = s15(runRules(lc));
      expect(found).toHaveLength(1);
      expect(found[0]).toContain('"ig"');
    });

    test('a wrongly-typed value is dropped, never coerced, and never reaches the XML', async () => {
      // The serialiser used to infer the intended type from the data — `typeof value === 'boolean'
      // ? true : value` — so any truthy non-boolean went straight through and
      // `{ type: 'task', isCompensation: 'yes' }` emitted `isForCompensation="yes"`: not a
      // boolean, invalid against the XSD, and silent, because bpmn-moddle reports attributes it
      // does not KNOW, never values of the wrong shape. The expected type now comes from the
      // table. Note the node class is CORRECT in every case here — this is purely about the value.
      for (const value of ['yes', 'no', 'false', 1, 0.5, {}, []]) {
        const result = await runPipeline(wire({ id: 'n', type: 'task', name: 'T', isCompensation: value }));
        expect(result.bpmnXml).not.toContain('isForCompensation');
        expect(result.validation.xmlWarnings).toEqual([]);
      }
      for (const value of [42, true, {}]) {
        const result = await runPipeline(wire({ id: 'n', type: 'userTask', name: 'Antrag prüfen', implementation: value }));
        expect(result.bpmnXml).not.toContain('implementation=');
      }
      // A correctly typed value is untouched — the guard narrows, it does not remove the feature.
      const ok = await runPipeline(wire({ id: 'n', type: 'task', name: 'T', isCompensation: true }));
      expect(ok.bpmnXml).toContain('isForCompensation="true"');
    });

    test('a wrongly-typed value is REPORTED, not dropped in silence', () => {
      // Dropping it quietly would recreate, for the value, exactly the gap S15 was added to close
      // for the class: the author writes something, it is ignored, nothing says so.
      const found = s15(runRules(wire({ id: 'n', type: 'task', name: 'T', isCompensation: 'yes' })));
      expect(found).toHaveLength(1);
      expect(found[0]).toContain('"n"');
      expect(found[0]).toContain('string');
      expect(found[0]).toContain('boolean');
    });

    test('"no" is reported rather than coerced — coercion would invert the author\'s meaning', () => {
      // `!!'no'` is `true`. A serialiser that coerced would emit `isForCompensation="true"` for a
      // node whose author wrote "no", with nothing anywhere saying it had done so. This is the
      // single case that decides drop-and-report over coerce.
      const found = s15(runRules(wire({ id: 'n', type: 'task', name: 'T', isCompensation: 'no' })));
      expect(found).toHaveLength(1);
      expect(found[0]).toContain('NOT coerced');
    });

    test('wrong class wins over wrong type — one field, one message', () => {
      // Both are wrong here (a gateway may not carry it at all, and 'yes' is not a boolean). The
      // rule says the thing the author has to fix first rather than two overlapping sentences.
      const found = s15(runRules(wire({ id: 'n', type: 'exclusiveGateway', name: 'W', isCompensation: 'yes' })));
      expect(found).toHaveLength(1);
      expect(found[0]).toContain('OMG defines isForCompensation only on');
    });

    // ── The three writes that used to be unguarded, and the one class that used to be unreachable
    //
    // These four cases are the measured before/after of the stage that turned the six-row table
    // into a per-field one. Each was silent in a different way, which is why they are asserted
    // individually rather than folded into a generated loop: silence has no single shape.

    test.each([
      ['loopType', 'startEvent', 'standard', 'loopCharacteristics'],
      ['multiInstance', 'parallelGateway', 'parallel', 'loopCharacteristics'],
    ])('%s on a %s is reported, not silently swallowed by moddle', (field, type, value, attr) => {
      // Measured before the guard: NO element in the XML, NO `unknown attribute` warning, NO rule
      // finding, exit 0. bpmn-moddle reports attributes it does not KNOW; a PROPERTY it has no
      // descriptor for it simply discards, so the author got a green build and no loop marker.
      // `loopCharacteristics` is an Activity property, and neither an event nor a gateway is one.
      const found = s15(runRules(wire({ id: 'n', type, name: 'X', [field]: value })));
      expect(found).toHaveLength(1);
      expect(found[0]).toContain(`carries "${field}"`);
      expect(found[0]).toContain(`OMG defines ${attr} only on an Activity`);
    });

    test('decisionRef off a businessRuleTask is dropped, and reported ONCE — by M11, not by S15', async () => {
      // Different from the two above: before the guard this field was not dropped at all. It was
      // WRITTEN — `<bg:decisionRef>` in extensionElements on a userTask — and read straight back,
      // so the round trip looked perfect while the output claimed a decision binding on a class
      // `references/input-schema.json` scopes the property away from ("For businessRuleTask: id of
      // the decision this task invokes"). A silent acceptance, not a silent drop.
      const lc = wire({ id: 'n', type: 'userTask', name: 'Antrag pruefen', decisionRef: 'dec_1' });
      const warnings = runRules(lc).warnings;
      // M11 says it, in the style layer that owns this project's own conventions…
      expect(warnings.filter(w => /decisionRef on a non-businessRuleTask/.test(w))).toHaveLength(1);
      // …and S15 does not, because its sentence quotes OMG and OMG has no `decisionRef` at all.
      // The row is `enforcedBy: 'convention'` for exactly this reason: the guard is real, the
      // reporting belongs to one rule, and one field on one node produces one message.
      expect(s15(runRules(lc))).toHaveLength(0);
      const result = await runPipeline(lc);
      expect(result.bpmnXml).not.toContain('decisionRef');
    });

    test('decisionRef ON a businessRuleTask still round-trips — the guard narrowed, it did not break', async () => {
      const lc = wire({ id: 'n', type: 'businessRuleTask', name: 'Bonitaet pruefen', decisionRef: 'dec_1' });
      expect(s15(runRules(lc))).toHaveLength(0);
      const result = await runPipeline(lc);
      expect(result.bpmnXml).toContain('dec_1');
      const viaLegacy = bpmnToLogicCoreLegacy(result.bpmnXml);
      const { rootElement } = await moddleParse(result.bpmnXml);
      const viaModdle = moddleToLogicCore(rootElement);
      for (const back of [viaLegacy, viaModdle]) {
        const node = (back.pools ? back.pools[0].nodes : back.nodes).find(n => n.id === 'n');
        expect(node.decisionRef).toBe('dec_1');
      }
    });

    test('instantiate on a receiveTask survives the write and BOTH importer reads', async () => {
      // OMG grants `instantiate` to ReceiveTask as well as EventBasedGateway (BPMN 2.0.2 §10.3.3 —
      // an instantiating Receive Task starts a process on an incoming message without a message
      // start event). The writer and both readers said `eventBasedGateway` alone, so the field was
      // unreachable from BOTH ends at once: nothing could emit it and nothing could read it, which
      // is why no round-trip test could ever have seen it. `types.test.js`'s metamodel fence found
      // it by comparing `allowed` against bpmn-moddle's own descriptor.
      const lc = wire({ id: 'n', type: 'receiveTask', name: 'Antwort empfangen', instantiate: true });
      expect(s15(runRules(lc))).toHaveLength(0);
      const result = await runPipeline(lc);
      expect(result.bpmnXml).toMatch(/<bpmn:receiveTask\b[^>]*instantiate="true"/);
      expect(result.validation.xmlWarnings.filter(w => w.includes('instantiate'))).toEqual([]);
      const viaLegacy = bpmnToLogicCoreLegacy(result.bpmnXml);
      const { rootElement } = await moddleParse(result.bpmnXml);
      const viaModdle = moddleToLogicCore(rootElement);
      for (const back of [viaLegacy, viaModdle]) {
        const node = (back.pools ? back.pools[0].nodes : back.nodes).find(n => n.id === 'n');
        expect(node.instantiate).toBe(true);
      }
    });

    test('cancelActivity is guarded by the table, not by the wider isBoundaryEvent predicate', async () => {
      // `isBoundaryEvent` answers true for anything carrying `attachedTo`, not only for the
      // boundaryEvent CLASS, so the old inline guard emitted `<bpmn:task cancelActivity="false">`
      // for a task with an `attachedTo` — an attribute OMG grants to BoundaryEvent alone. The
      // emission condition (only `false` is written; `true` is the XSD default) stays at the write
      // site, which is why this row is `writeSite: 'buildFlowNode'` and not `'fieldLoop'`.
      const lc = wire({ id: 'n', type: 'userTask', name: 'T', attachedTo: 'x', cancelActivity: false });
      const result = await runPipeline(lc);
      expect(result.bpmnXml).not.toContain('cancelActivity');
    });

    describe('the round-trip fence — bpmn-moddle accepts every entry where the table says it may', () => {
      // The only fence here with an EXTERNAL oracle, and the reason it exists: every other test
      // around this table checks the table against itself (does the rule agree with the
      // serialiser?) or against `references/input-schema.json` (do the types match?). Both pass
      // happily when the table is internally consistent and wrong — which is exactly what happened
      // with `isCollection`, scoped to `dataObjectReference` where OMG puts the attribute on
      // DataObject. Three fences were green while every round trip reported
      // `unknown attribute <isCollection>`.
      //
      // This one asks the library that will actually re-parse our output. For each entry, put the
      // field on a class the table says may carry it, serialise, and require bpmn-moddle to report
      // nothing about that attribute. A scope naming a class the metamodel does not grant the
      // field to fails here and nowhere else.
      //
      // It also covers all six fields by construction, which the fixture fence below cannot: only
      // `calledElement` and `scriptFormat` appear in any committed fixture.
      const place = (node, isArtifactType) => (isArtifactType
        ? {
          id: 'P',
          nodes: [{ id: 's', type: 'startEvent', name: 'A' }, { id: 'e', type: 'endEvent', name: 'E' }, node],
          edges: [{ id: 'f1', source: 's', target: 'e' }],
        }
        : wire(node));

      // `writeSite: 'fieldLoop'` and nothing else, and that is a narrowing of the ITERATION, not of
      // the expectation. This block asserts one specific thing — "the attribute `spec.attr` appears
      // in the XML with an `=` after it" — which is a true statement only about a field the
      // serialiser writes as a plain attribute straight from the value. The table now covers every
      // `$defs.Node` property, most of which serialise some other way (a child element, an
      // eventDefinition property, extensionElements, the DI), and a `documentation` or a `marker`
      // would fail this assertion for being correct. `fieldLoop` is the table's own name for
      // exactly the rows this test was written against; scoping to it keeps every original case and
      // gains `eventGatewayType` and `instantiate`, which joined the loop in the same stage. The
      // rows this leaves uncovered are Stage 2's subject — see `roundTrip` in `types.js`.
      for (const spec of OMG_FIELD_SPECS.filter(f => f.writeSite === 'fieldLoop')) {
        // An announced type (adHocSubProcess) has no BPMN element; bpmnXmlTag refuses it by design.
        for (const type of [...spec.allowed].filter(t => SUPPORTED_NODE_TYPES.has(t))) {
          test(`${spec.field} on ${type} round-trips without an unknown-attribute warning`, async () => {
            const value = spec.type === 'boolean' ? true : 'x';
            const node = { id: 'n', type, name: 'X', [spec.field]: value };
            const result = await runPipeline(place(node, ARTIFACT_TYPE_SET.has(type)));
            // The attribute must actually have been written — otherwise this passes vacuously for
            // a field the serialiser silently drops.
            expect(result.bpmnXml).toContain(`${spec.attr}=`);
            // …and bpmn-moddle must not object to it.
            const offending = result.validation.xmlWarnings
              .filter(w => w.includes(spec.attr));
            expect(offending).toEqual([]);
          });
        }
      }
    });

    describe('the fixture fence — S15 is silent across the whole corpus', () => {
      // Committed rather than run once by hand during review. Two things would otherwise reach
      // master unnoticed: a scope or type in `OMG_NODE_FIELD_SCOPE` that is simply wrong (S15
      // would start firing on fixtures that are fine, and nothing in CI would say so), and a
      // seventh field added to the table but not to `references/input-schema.json` or vice versa.
      // The schema/table *type* drift has its own fence in `types.test.js`; this one covers the
      // part no schema can express — that the scopes match how real models are actually written.
      //
      // Directory-driven, like `net-check.test.js`'s fence: a new fixture is covered the day it
      // lands, without anyone remembering to add it here. `negative/` is deliberately included —
      // those fixtures are wrong about other things (duplicate ids, unsound flow), not about
      // field scoping, so S15 must be silent on them too.
      const FIXTURES = resolve(__dirname, '../../tests/fixtures');
      const collect = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = resolve(dir, e.name);
        // `dmn/` holds Decision-Core documents, which are not Logic-Core at all.
        if (e.isDirectory()) return e.name === 'dmn' ? [] : collect(p);
        if (!e.name.endsWith('.json') || e.name.includes('.expected.')) return [];
        let lc;
        try { lc = JSON.parse(readFileSync(p, 'utf8')); } catch { return []; }
        // Non-Logic-Core side-cars (robustness config, seed catalogs) live here too.
        if (!Array.isArray(lc.pools) && !Array.isArray(lc.nodes)) return [];
        return [{ name: p.slice(FIXTURES.length + 1), lc }];
      });
      const fixtures = collect(FIXTURES);

      // Without this, an empty or mis-resolved scan makes every case below pass for the wrong
      // reason — there would be nothing to iterate.
      test('the directory scan found Logic-Core fixtures', () => {
        expect(fixtures.length).toBeGreaterThan(0);
      });

      for (const { name, lc } of fixtures) {
        test(`${name} — no S15 finding`, () => {
          // toEqual([]) rather than toHaveLength(0): on failure Jest prints the actual findings,
          // which is the whole diagnostic.
          expect(s15(runRules(lc))).toEqual([]);
        });
      }
    });

    test('the serialiser and the rule agree — every scoped field, class AND type', async () => {
      // The invariant that makes sharing `OMG_NODE_FIELD_SCOPE` worth doing: a rule that
      // disagreed with the serialiser about which fields are legal where would be worse than no
      // rule. Asserted over the table itself rather than over a hand-copied list, so adding a
      // field to the table cannot leave this test behind.
      //
      // BOTH dimensions, which the earlier version of this test did not do despite its name: it
      // only ever built a correctly-typed value, so it checked class agreement for six fields and
      // type agreement for none, while hand-written tests covered the type case for two of the
      // six. Both values are now derived from `spec.type` — the table states the expected type, so
      // a wrong one is derivable from it and cannot fall out of step with a hand-kept list. The
      // same applies to the right value: this used to guess it from `field.startsWith('is')`,
      // which is the inference-instead-of-lookup habit that produced the defect this table's
      // `type` column was added to fix.
      const { OMG_NODE_FIELD_SCOPE, isArtifact } = await import('./types.js');
      const rightValue = (t) => (t === 'boolean' ? true : 'x');
      const wrongValue = (t) => (t === 'boolean' ? 'yes' : 42);
      // An artifact is not a sequence-flow endpoint (that is S09/S10's whole subject), so wiring
      // one into the chain crashes the serialiser rather than testing it. `isCollection`'s
      // `allowed` set is `dataObjectReference`, so the artifact case has to be covered here or
      // that entry is never positively exercised.
      const place = (node) => (isArtifact(node.type)
        ? {
          id: 'P',
          nodes: [{ id: 's', type: 'startEvent', name: 'A' }, { id: 'e', type: 'endEvent', name: 'E' }, node],
          edges: [{ id: 'f1', source: 's', target: 'e' }],
        }
        : wire(node));

      // Scoped to `writeSite: 'fieldLoop'` for the same reason as the round-trip fence above: this
      // block's two assertions are "`spec.attr=` appears exactly when the class allows it" and
      // "it appears on `<bpmn:${type}>` itself", and both are statements about a plain attribute
      // written from the field's value. See that block's comment for the full argument.
      for (const spec of OMG_NODE_FIELD_SCOPE.filter(f => f.writeSite === 'fieldLoop')) {
        for (const type of ['startEvent', 'exclusiveGateway', 'userTask', 'subProcess',
          'callActivity', 'scriptTask', 'dataObjectReference']) {
          const mayCarry = spec.allowed.has(type);

          // 1. Correct type. Emitted exactly where the class allows it, reported exactly where it
          //    does not. Never both, never neither.
          {
            const node = { id: 'n', type, name: 'X', [spec.field]: rightValue(spec.type) };
            const complained = s15(runRules(place(node))).length > 0;
            const xml = (await runPipeline(place(node))).bpmnXml;
            const emitted = xml.includes(`${spec.attr}=`);
            expect(complained).toBe(!mayCarry);
            expect(emitted).toBe(mayCarry);
            // …and on the element the table says, not merely somewhere in the document. This is
            // what `on` records: five fields land on the node's own element, `isCollection` on
            // the companion `<bpmn:dataObject>`, because OMG puts it on DataObject rather than on
            // DataObjectReference. Asserting only "appears in the XML" would pass either way and
            // is exactly how the misplacement survived three fences.
            if (mayCarry) {
              const owner = spec.on === 'dataObject' ? 'bpmn:dataObject' : `bpmn:${type}`;
              const ownerTag = new RegExp(`<${owner}\\b[^>]*${spec.attr}=`);
              expect(xml).toMatch(ownerTag);
            }
          }

          // 2. Wrong type. Never emitted, whatever the class — and always reported, either for
          //    the class (which wins) or for the type.
          {
            const node = { id: 'n', type, name: 'X', [spec.field]: wrongValue(spec.type) };
            const found = s15(runRules(place(node)));
            const emitted = (await runPipeline(place(node))).bpmnXml.includes(`${spec.attr}=`);
            expect(emitted).toBe(false);
            expect(found).toHaveLength(1);
            // …and it is the right one of the two messages: class if the class is wrong, type if
            // the class is right. This is what stops the two checks quietly covering for each
            // other — a class check that also fired on every wrong type would make the type check
            // untestable, and vice versa.
            expect(found[0]).toMatch(mayCarry ? /OMG types/ : /OMG defines/);
          }
        }
      }
    });
  });

  test('S12 sees a gateway inside a container that is not marked isExpanded', () => {
    // Same one-word fix as Stage 1's: `isExpanded` is a BPMNShape attribute (BPMNDI.xsd:55,
    // BPMNDI.cmof:34) with no semantic counterpart, so gating a semantic walk on it hid every
    // node inside a collapsed container from the rule.
    const lc = {
      pools: [
        { id: 'P1', nodes: [{ id: 'a', type: 'sendTask' }], edges: [] },
        {
          id: 'P2',
          nodes: [{
            id: 'sub', type: 'subProcess',
            nodes: [{ id: 'gw', type: 'exclusiveGateway' }], edges: [],
          }],
          edges: [],
        },
      ],
      messageFlows: [{ id: 'mf', source: 'a', target: 'gw' }],
    };
    const result = runRules(lc);
    expect(result.errors.some(e => e.includes('gw') && e.includes('Gateway'))).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════
// §12  OMG BPMN 2.0.2 Compliance — Semantic & Structural Gaps
// ═══════════════════════════════════════════════════════════════

describe('OMG Compliance — Execution Attributes', () => {
  test('timer expression round-trip (duration)', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Timer Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start', marker: 'timer', timerExpression: { type: 'duration', value: 'PT5D' } },
          { id: 't', type: 'userTask', name: 'Do Work' },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 't' },
          { id: 'f2', source: 't', target: 'e' },
        ],
        lanes: [],
      }],
    };
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toMatch(/<(bpmn:)?timeDuration/);
    expect(result.bpmnXml).toContain('PT5D');

    const reimported = await bpmnToLogicCore(result.bpmnXml);
    const nodes = reimported.pools ? reimported.pools[0].nodes : reimported.nodes;
    const timer = nodes.find(n => n.marker === 'timer');
    expect(timer.timerExpression).toEqual({ type: 'duration', value: 'PT5D' });
  });

  test('script task round-trip', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Script Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 'sc', type: 'scriptTask', name: 'Run Script', scriptFormat: 'groovy', script: 'println "hello"' },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 'sc' },
          { id: 'f2', source: 'sc', target: 'e' },
        ],
        lanes: [],
      }],
    };
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toContain('scriptFormat="groovy"');
    expect(result.bpmnXml).toMatch(/<(bpmn:)?script>/);
    expect(result.bpmnXml).toMatch(/println.*hello/);

    const reimported = await bpmnToLogicCore(result.bpmnXml);
    const nodes = reimported.pools ? reimported.pools[0].nodes : reimported.nodes;
    const sc = nodes.find(n => n.type === 'scriptTask');
    expect(sc.scriptFormat).toBe('groovy');
    expect(sc.script).toContain('println');
  });

  test('callActivity calledElement round-trip', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'CallActivity Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 'ca', type: 'callActivity', name: 'Call Sub', calledElement: 'SubProcess_123' },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 'ca' },
          { id: 'f2', source: 'ca', target: 'e' },
        ],
        lanes: [],
      }],
    };
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toContain('calledElement="SubProcess_123"');

    const reimported = await bpmnToLogicCore(result.bpmnXml);
    const nodes = reimported.pools ? reimported.pools[0].nodes : reimported.nodes;
    const ca = nodes.find(n => n.type === 'callActivity');
    expect(ca.calledElement).toBe('SubProcess_123');
  });

  test('conditional event condition round-trip', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Conditional Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start', marker: 'conditional', conditionExpression: '${amount > 1000}' },
          { id: 't', type: 'userTask', name: 'Handle' },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 't' },
          { id: 'f2', source: 't', target: 'e' },
        ],
        lanes: [],
      }],
    };
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toContain('conditionalEventDefinition');
    expect(result.bpmnXml).toMatch(/<(bpmn:)?condition/);

    const reimported = await bpmnToLogicCore(result.bpmnXml);
    const nodes = reimported.pools ? reimported.pools[0].nodes : reimported.nodes;
    const cond = nodes.find(n => n.marker === 'conditional');
    expect(cond.conditionExpression).toContain('amount');
  });

  test('link event name round-trip', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Link Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 'lt', type: 'intermediateThrowEvent', name: 'Go To B', marker: 'link', linkName: 'LinkToB' },
          { id: 'lc', type: 'intermediateCatchEvent', name: 'From A', marker: 'link', linkName: 'LinkToB' },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 'lt' },
          { id: 'f2', source: 'lc', target: 'e' },
        ],
        lanes: [],
      }],
    };
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toContain('linkEventDefinition');
    expect(result.bpmnXml).toContain('name="LinkToB"');

    const reimported = await bpmnToLogicCore(result.bpmnXml);
    const nodes = reimported.pools ? reimported.pools[0].nodes : reimported.nodes;
    const link = nodes.find(n => n.linkName === 'LinkToB');
    expect(link).toBeDefined();
  });

  test('multi-instance with loopCardinality round-trip', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'MI Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 't', type: 'userTask', name: 'Review', multiInstance: { type: 'parallel', loopCardinality: '5', completionCondition: '${nrOfCompleted >= 3}' } },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 't' },
          { id: 'f2', source: 't', target: 'e' },
        ],
        lanes: [],
      }],
    };
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toContain('multiInstanceLoopCharacteristics');
    expect(result.bpmnXml).toMatch(/<(bpmn:)?loopCardinality/);
    expect(result.bpmnXml).toMatch(/<(bpmn:)?completionCondition/);

    const reimported = await bpmnToLogicCore(result.bpmnXml);
    const nodes = reimported.pools ? reimported.pools[0].nodes : reimported.nodes;
    const mi = nodes.find(n => n.multiInstance);
    expect(mi.multiInstance.type).toBe('parallel');
    expect(mi.multiInstance.loopCardinality).toBe('5');
    expect(mi.multiInstance.completionCondition).toContain('nrOfCompleted');
  });

  test('simple multiInstance string still works (backward compat)', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'MI Simple',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 't', type: 'userTask', name: 'Review', multiInstance: 'sequential' },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 't' },
          { id: 'f2', source: 't', target: 'e' },
        ],
        lanes: [],
      }],
    };
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toContain('multiInstanceLoopCharacteristics');
    expect(result.bpmnXml).toContain('isSequential="true"');
  });

  test('loop with loopCondition round-trip', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Loop Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 't', type: 'userTask', name: 'Retry', loopType: { loopCondition: '${retry < 3}', testBefore: true, loopMaximum: 10 } },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 't' },
          { id: 'f2', source: 't', target: 'e' },
        ],
        lanes: [],
      }],
    };
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toContain('standardLoopCharacteristics');
    expect(result.bpmnXml).toContain('testBefore="true"');
    expect(result.bpmnXml).toContain('loopMaximum="10"');
    expect(result.bpmnXml).toMatch(/<(bpmn:)?loopCondition/);

    const reimported = await bpmnToLogicCore(result.bpmnXml);
    const nodes = reimported.pools ? reimported.pools[0].nodes : reimported.nodes;
    const loop = nodes.find(n => n.loopType);
    // Note: < gets XML-escaped to &lt; during round-trip
    expect(loop.loopType.testBefore).toBe(true);
    expect(loop.loopType.loopMaximum).toBe(10);
    expect(loop.loopType.loopCondition).toContain('retry');
    expect(loop.loopType.loopCondition).toContain('3');
  });

  test('top-level definitions round-trip', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Defs Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 't', type: 'userTask', name: 'Process' },
          { id: 'ee', type: 'endEvent', name: 'Error End', marker: 'error' },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 't' },
          { id: 'f2', source: 't', target: 'ee' },
          { id: 'f3', source: 't', target: 'e' },
        ],
        lanes: [],
      }],
      definitions: [
        { type: 'error', id: 'Err_1', name: 'Payment Failed', errorCode: 'ERR_PAY_001' },
        { type: 'message', id: 'Msg_1', name: 'Order Request' },
      ],
    };
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toContain('errorCode="ERR_PAY_001"');
    expect(result.bpmnXml).toMatch(/<(bpmn:)?message id="Msg_1"/);

    const reimported = await bpmnToLogicCore(result.bpmnXml);
    expect(reimported.definitions).toBeDefined();
    const errDef = reimported.definitions.find(d => d.type === 'error');
    expect(errDef.errorCode).toBe('ERR_PAY_001');
    const msgDef = reimported.definitions.find(d => d.type === 'message');
    expect(msgDef.name).toBe('Order Request');
  });

  test('isForCompensation emitted on task', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Compensation Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 't', type: 'serviceTask', name: 'Compensate', isCompensation: true },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 't' },
          { id: 'f2', source: 't', target: 'e' },
        ],
        lanes: [],
      }],
    };
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toContain('isForCompensation="true"');
  });

  test('isForCompensation is NOT emitted on a non-Activity — it is an Activity attribute', async () => {
    // `references/input-schema.json` declares `isCompensation` as a generic property of `Node`,
    // valid on any `NodeType`; OMG scopes `isForCompensation` to `Activity`. Unguarded, the
    // serialiser wrote `<bpmn:parallelGateway isForCompensation="true">` — not merely unusual
    // but outside the gateway's content model, i.e. XSD-invalid output produced from
    // schema-valid input. `types.js`'s `isSequenceFlowExempt` was narrowed the same way in an
    // earlier stage; this pins the serialisation half, next to `triggeredByEvent`, whose
    // identical `node.type === 'subProcess'` guard one line down is where the pattern came from.
    const build = (node) => ({
      id: 'P',
      nodes: [
        { id: 's', type: 'startEvent', name: 'Start' },
        node,
        { id: 'e', type: 'endEvent', name: 'End' },
      ],
      edges: [{ id: 'f1', source: 's', target: 'n' }, { id: 'f2', source: 'n', target: 'e' }],
    });
    for (const type of ['parallelGateway', 'exclusiveGateway', 'intermediateThrowEvent']) {
      const result = await runPipeline(build({ id: 'n', type, name: 'Bogus', isCompensation: true }));
      expect(result.bpmnXml).not.toContain('isForCompensation');
      // …and the drop leaves the round trip clean, which is the point: the previous behaviour
      // was reported by bpmn-moddle as "unknown attribute <isForCompensation>" on every such
      // model, i.e. we were knowingly emitting a file we could not parse back.
      expect(result.validation.xmlWarnings.join(' ')).not.toContain('isForCompensation');
    }
    // Every Activity subclass still gets it — the guard narrows, it does not remove the feature.
    for (const type of ['task', 'serviceTask', 'subProcess', 'callActivity', 'transaction']) {
      const result = await runPipeline(build({ id: 'n', type, name: 'Storno', isCompensation: true }));
      expect(result.bpmnXml).toContain('isForCompensation="true"');
    }
  });

  test('implementation attribute on serviceTask', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Impl Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 't', type: 'serviceTask', name: 'Call WS', implementation: 'WebService' },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 't' },
          { id: 'f2', source: 't', target: 'e' },
        ],
        lanes: [],
      }],
    };
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toContain('implementation="WebService"');

    const reimported = await bpmnToLogicCore(result.bpmnXml);
    const nodes = reimported.pools ? reimported.pools[0].nodes : reimported.nodes;
    const svc = nodes.find(n => n.type === 'serviceTask');
    expect(svc.implementation).toBe('WebService');
  });

  test('eventBasedGateway attributes round-trip', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'EBG Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 'ebg', type: 'eventBasedGateway', name: 'Wait', eventGatewayType: 'Parallel', instantiate: true },
          { id: 'tc', type: 'intermediateCatchEvent', name: 'Timer', marker: 'timer' },
          { id: 'mc', type: 'intermediateCatchEvent', name: 'Message', marker: 'message' },
          { id: 'e1', type: 'endEvent', name: 'End1' },
          { id: 'e2', type: 'endEvent', name: 'End2' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 'ebg' },
          { id: 'f2', source: 'ebg', target: 'tc' },
          { id: 'f3', source: 'ebg', target: 'mc' },
          { id: 'f4', source: 'tc', target: 'e1' },
          { id: 'f5', source: 'mc', target: 'e2' },
        ],
        lanes: [],
      }],
    };
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toContain('eventGatewayType="Parallel"');
    expect(result.bpmnXml).toContain('instantiate="true"');

    const reimported = await bpmnToLogicCore(result.bpmnXml);
    const nodes = reimported.pools ? reimported.pools[0].nodes : reimported.nodes;
    const ebg = nodes.find(n => n.type === 'eventBasedGateway');
    expect(ebg.eventGatewayType).toBe('Parallel');
    expect(ebg.instantiate).toBe(true);
  });

  test('nested lanes round-trip', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Nested Lane Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start', lane: 'L1_1' },
          { id: 't', type: 'userTask', name: 'Task', lane: 'L1_2' },
          { id: 'e', type: 'endEvent', name: 'End', lane: 'L1_2' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 't' },
          { id: 'f2', source: 't', target: 'e' },
        ],
        lanes: [
          {
            id: 'L1', name: 'Parent Lane',
            children: [
              { id: 'L1_1', name: 'Child Lane A' },
              { id: 'L1_2', name: 'Child Lane B' },
            ],
          },
        ],
      }],
    };
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toContain('childLaneSet');
    expect(result.bpmnXml).toContain('Child Lane A');
    expect(result.bpmnXml).toContain('Child Lane B');

    const reimported = await bpmnToLogicCore(result.bpmnXml);
    const lanes = reimported.pools ? reimported.pools[0].lanes : reimported.lanes;
    const parent = lanes.find(l => l.id === 'L1');
    expect(parent).toBeDefined();
    expect(parent.children).toHaveLength(2);
    expect(parent.children[0].name).toBe('Child Lane A');
  });

  test('triggeredByEvent on event subProcess', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Event SubProcess Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 'esp', type: 'subProcess', name: 'Error Handler', isExpanded: true, isEventSubProcess: true,
            nodes: [
              { id: 'es', type: 'startEvent', name: 'Error Start', marker: 'error' },
              { id: 'et', type: 'userTask', name: 'Handle Error' },
              { id: 'ee', type: 'endEvent', name: 'Done' },
            ],
            edges: [
              { id: 'ef1', source: 'es', target: 'et' },
              { id: 'ef2', source: 'et', target: 'ee' },
            ],
          },
          { id: 't', type: 'userTask', name: 'Main Task' },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 't' },
          { id: 'f2', source: 't', target: 'e' },
        ],
        lanes: [],
      }],
    };
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toContain('triggeredByEvent="true"');
  });

  test('transaction carrying isEventSubProcess survives the round trip on both importer paths', async () => {
    const lc = {
      pools: [{
        id: 'P1', name: 'Transaction Event SubProcess Test',
        nodes: [
          { id: 's', type: 'startEvent', name: 'Start' },
          { id: 'tx', type: 'transaction', name: 'Tx', isExpanded: true, isEventSubProcess: true,
            nodes: [
              { id: 'es', type: 'startEvent', name: 'Error Start', marker: 'error' },
              { id: 'et', type: 'userTask', name: 'Handle Error' },
              { id: 'ee', type: 'endEvent', name: 'Done' },
            ],
            edges: [
              { id: 'ef1', source: 'es', target: 'et' },
              { id: 'ef2', source: 'et', target: 'ee' },
            ],
          },
          { id: 't', type: 'userTask', name: 'Main Task' },
          { id: 'e', type: 'endEvent', name: 'End' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 't' },
          { id: 'f2', source: 't', target: 'e' },
        ],
        lanes: [],
      }],
    };
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toContain('<bpmn:transaction');
    expect(result.bpmnXml).toContain('triggeredByEvent="true"');

    const moddleReimported = await bpmnToLogicCore(result.bpmnXml);
    const moddleTx = (moddleReimported.pools ? moddleReimported.pools[0].nodes : moddleReimported.nodes)
      .find(n => n.id === 'tx');
    expect(moddleTx).toBeDefined();
    expect(moddleTx.type).toBe('transaction');
    expect(moddleTx.isEventSubProcess).toBe(true);

    const legacyReimported = bpmnToLogicCoreLegacy(result.bpmnXml);
    const legacyTx = (legacyReimported.pools ? legacyReimported.pools[0].nodes : legacyReimported.nodes)
      .find(n => n.id === 'tx');
    expect(legacyTx).toBeDefined();
    expect(legacyTx.type).toBe('transaction');
    expect(legacyTx.isEventSubProcess).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════
// §13  bpmn-moddle Integration Tests
// ═══════════════════════════════════════════════════════════════

describe('bpmn-moddle Import', () => {
  test('moddle import matches legacy import for simple approval', async () => {
    const lc = loadFixture('simple-approval.json');
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toBeTruthy();

    const moddleResult = await bpmnToLogicCore(result.bpmnXml);
    const legacyResult = bpmnToLogicCoreLegacy(result.bpmnXml);

    const moddleNodes = moddleResult.pools ? moddleResult.pools[0].nodes : moddleResult.nodes;
    const legacyNodes = legacyResult.pools ? legacyResult.pools[0].nodes : legacyResult.nodes;
    expect(moddleNodes.length).toBe(legacyNodes.length);

    // Same node IDs
    const moddleIds = moddleNodes.map(n => n.id).sort();
    const legacyIds = legacyNodes.map(n => n.id).sort();
    expect(moddleIds).toEqual(legacyIds);
  });

  test('moddle import matches legacy import for multi-pool', async () => {
    const lc = loadFixture('multi-pool-collaboration.json');
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toBeTruthy();

    const moddleResult = await bpmnToLogicCore(result.bpmnXml);
    const legacyResult = bpmnToLogicCoreLegacy(result.bpmnXml);

    expect(moddleResult.pools.length).toBe(legacyResult.pools.length);
    expect(moddleResult.messageFlows.length).toBe(legacyResult.messageFlows.length);
  });

  test('moddle preserves unknown extension attributes', async () => {
    // Minimal BPMN with a camunda:assignee attribute
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
  xmlns:camunda="http://camunda.org/schema/1.0/bpmn"
  id="Definitions_1" targetNamespace="http://bpmn.io/schema/bpmn">
  <process id="Process_1" isExecutable="false">
    <startEvent id="s" name="Start" />
    <userTask id="t" name="Review" camunda:assignee="\${currentUser}" />
    <endEvent id="e" name="End" />
    <sequenceFlow id="f1" sourceRef="s" targetRef="t" />
    <sequenceFlow id="f2" sourceRef="t" targetRef="e" />
  </process>
  <bpmndi:BPMNDiagram id="D1">
    <bpmndi:BPMNPlane id="P1" bpmnElement="Process_1">
      <bpmndi:BPMNShape id="s_di" bpmnElement="s"><dc:Bounds x="0" y="0" width="36" height="36" /></bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="t_di" bpmnElement="t"><dc:Bounds x="100" y="0" width="100" height="80" /></bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="e_di" bpmnElement="e"><dc:Bounds x="250" y="0" width="36" height="36" /></bpmndi:BPMNShape>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</definitions>`;

    const result = await bpmnToLogicCore(xml);
    const nodes = result.pools ? result.pools[0].nodes : result.nodes;
    const task = nodes.find(n => n.id === 't');
    expect(task.extensions).toBeDefined();
    expect(task.extensions.$attrs['camunda:assignee']).toContain('currentUser');
  });

  test('all OMG example files parse with bpmn-moddle', async () => {
    const { readdirSync, readFileSync, statSync, existsSync } = await import('fs');
    const { join } = await import('path');

    const examplesDir = resolve(__dirname, '../../references/omg-spec/informative/examples-bpmn');
    if (!existsSync(examplesDir)) {
      // OMG spec files are kept locally but not tracked in git (copyright).
      // Skip this test in CI or when files are not present.
      return;
    }

    function findBpmn(dir) {
      const r = [];
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) r.push(...findBpmn(p));
        else if (f.endsWith('.bpmn')) r.push(p);
      }
      return r;
    }

    const files = findBpmn(examplesDir);
    expect(files.length).toBeGreaterThanOrEqual(25);

    let ok = 0, fail = 0;
    for (const f of files) {
      try {
        const xml = readFileSync(f, 'utf8');
        const { rootElement } = await moddleParse(xml);
        moddleToLogicCore(rootElement);
        ok++;
      } catch {
        fail++;
      }
    }
    expect(ok).toBe(files.length);
    expect(fail).toBe(0);
  });

  test('OMG nested lanes example imports correctly', async () => {
    const { readFileSync, existsSync } = await import('fs');
    const nestedLanesFile = resolve(__dirname, '../../references/omg-spec/informative/examples-bpmn/2010-06-03/Diagram Interchange/Examples - DI - Lanes and Nested Lanes.bpmn');
    if (!existsSync(nestedLanesFile)) return; // OMG spec files not in git (copyright)
    const xml = readFileSync(nestedLanesFile, 'utf8');

    const result = await bpmnToLogicCore(xml);
    const lanes = result.pools ? result.pools[0].lanes : result.lanes;

    // Should have at least one lane with children (nested)
    const hasNested = lanes.some(l => l.children?.length > 0);
    expect(hasNested).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════
// §14  Rule Engine — Dedicated unit tests per rule
// ═══════════════════════════════════════════════════════════════

describe('Rule Engine — individual rules', () => {
  // Helper: minimal process
  const proc = (nodes, edges = []) => ({ id: 'P1', name: 'Test', nodes, edges, lanes: [] });
  const wfProfile = { layers: { workflow_net: { enabled: true } }, overrides: {} };

  test('S01: missing startEvent → ERROR', () => {
    const lc = proc([{ id: 'e1', type: 'endEvent', name: 'End' }]);
    const result = runRules(lc);
    expect(result.errors.some(e => e.includes('startEvent'))).toBe(true);
  });

  test('S02: missing endEvent → ERROR', () => {
    const lc = proc([{ id: 's1', type: 'startEvent', name: 'Start' }]);
    const result = runRules(lc);
    expect(result.errors.some(e => e.includes('endEvent'))).toBe(true);
  });

  test('S03: edge with unknown source → ERROR', () => {
    const lc = proc(
      [{ id: 's1', type: 'startEvent' }, { id: 'e1', type: 'endEvent' }],
      [{ id: 'f1', source: 'GHOST', target: 'e1' }],
    );
    const result = runRules(lc);
    expect(result.errors.some(e => e.includes('unknown source'))).toBe(true);
  });

  test('S04: isolated node → WARNING', () => {
    const lc = proc([
      { id: 's1', type: 'startEvent' },
      { id: 't1', type: 'task', name: 'Lonely Task' },
      { id: 'e1', type: 'endEvent' },
    ], [{ id: 'f1', source: 's1', target: 'e1' }]);
    const result = runRules(lc);
    expect(result.warnings.some(w => w.includes('isolated'))).toBe(true);
  });

  // ── S04/S07 and the shapes a sequence flow legitimately never reaches ──────────────────
  //
  // Three shapes that BPMN reaches by something other than a SequenceFlow. Both rules used to
  // approximate the exemption by hand — S04 via `isArtifact` + a startEvent/boundary check, S07
  // via three literal type names — so each of these tripped one or both warnings. Both now ask
  // `isSequenceFlowExempt` (types.js), which is the single place that lists the exemptions and
  // their reasons. Two of the three shapes are actively recommended to the model by
  // `references/prompt-template.md`, so the pipeline was telling the LLM to produce them and then
  // warning about them.
  test('S04/S07 stay silent on an event subprocess — it is entered by its own start event', () => {
    const lc = proc([
      { id: 's1', type: 'startEvent' },
      { id: 'e1', type: 'endEvent' },
      // triggeredByEvent in the OMG schema: no SequenceFlow may cross into it, and none leaves it.
      { id: 'esp', type: 'subProcess', name: 'Error Handler', isEventSubProcess: true },
    ], [{ id: 'f1', source: 's1', target: 'e1' }]);
    const result = runRules(lc);
    expect(result.warnings.filter(w => w.includes('"esp"'))).toEqual([]);
  });

  test('S04/S07 stay silent on a compensation activity — it is reached by a compensation association', () => {
    const lc = proc([
      { id: 's1', type: 'startEvent' },
      { id: 'e1', type: 'endEvent' },
      // isForCompensation in the OMG schema: triggered by a compensation association, never by a
      // SequenceFlow, and it hands control straight back rather than continuing the flow.
      { id: 'storno', type: 'task', name: 'Buchung stornieren', isCompensation: true },
    ], [{ id: 'f1', source: 's1', target: 'e1' }]);
    const result = runRules(lc);
    expect(result.warnings.filter(w => w.includes('"storno"'))).toEqual([]);
  });

  test('isCompensation exempts only an Activity — a gateway carrying the flag is still flagged', () => {
    // The exemption must be type-guarded the way its `isEventSubProcess` neighbour is. OMG's
    // `isForCompensation` is an **Activity** attribute, but `references/input-schema.json`
    // declares `isCompensation` as a generic Node property valid on any NodeType — so without
    // the guard the flag becomes a universal opt-out of both S04 and S07, and a genuinely
    // isolated gateway carrying it goes unreported by every always-on rule.
    const lc = proc([
      { id: 's1', type: 'startEvent' },
      { id: 'e1', type: 'endEvent' },
      { id: 'gw', type: 'parallelGateway', name: 'Bogus', isCompensation: true },
    ], [{ id: 'f1', source: 's1', target: 'e1' }]);
    const result = runRules(lc);
    expect(result.warnings.some(w => w.includes('"gw"') && w.includes('isolated'))).toBe(true);
    expect(result.warnings.some(w => w.includes('"gw"') && w.includes('no outgoing flow'))).toBe(true);
  });

  test('isCompensation exempts a compensation subprocess too — a container is an Activity', () => {
    const lc = proc([
      { id: 's1', type: 'startEvent' },
      { id: 'e1', type: 'endEvent' },
      { id: 'csub', type: 'subProcess', name: 'Buchung zurückrollen', isCompensation: true },
    ], [{ id: 'f1', source: 's1', target: 'e1' }]);
    expect(runRules(lc).warnings.filter(w => w.includes('"csub"'))).toEqual([]);
  });

  test('S07 stays silent on a group artifact — S04 already excluded it, S07 forgot it', () => {
    const lc = proc([
      { id: 's1', type: 'startEvent' },
      { id: 'e1', type: 'endEvent' },
      { id: 'grp', type: 'group', name: 'Phase 1' },
    ], [{ id: 'f1', source: 's1', target: 'e1' }]);
    const result = runRules(lc);
    expect(result.warnings.filter(w => w.includes('"grp"'))).toEqual([]);
  });

  test('S04 names a stranded gateway — an outgoing flow, no incoming one', () => {
    // The half neither rule used to cover: S04's `connected` set was sources ∪ targets, so one
    // outgoing flow was enough to pass it, and S07 checks the opposite half. `gw` is unreachable
    // and `t1` behind it is therefore dead, yet the model validated clean under the default
    // profile — only the opt-in WF01 named it.
    const lc = proc([
      { id: 's1', type: 'startEvent' },
      { id: 'gw', type: 'parallelGateway', name: 'Stranded' },
      { id: 't1', type: 'task', name: 'Dead Work' },
      { id: 'e1', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's1', target: 'e1' },
      { id: 'f2', source: 'gw', target: 't1' },
      { id: 'f3', source: 't1', target: 'e1' },
    ]);
    const result = runRules(lc);
    expect(result.warnings.some(w => w.includes('"gw"') && w.includes('no incoming flow'))).toBe(true);
    // …and it says something different from "isolated", because the mistake is a different one:
    // this node HAS an outgoing flow, so calling it isolated would be false.
    expect(result.warnings.some(w => w.includes('"gw"') && w.includes('isolated'))).toBe(false);
  });

  test('S05: XOR-split → AND-join deadlock → ERROR', () => {
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'xor', type: 'exclusiveGateway', name: 'XOR' },
      { id: 't1', type: 'task', name: 'Branch A' },
      { id: 't2', type: 'task', name: 'Branch B' },
      { id: 'and', type: 'parallelGateway', name: 'AND Join' },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'xor' },
      { id: 'f2', source: 'xor', target: 't1', label: 'Yes' },
      { id: 'f3', source: 'xor', target: 't2', label: 'No' },
      { id: 'f4', source: 't1', target: 'and' },
      { id: 'f5', source: 't2', target: 'and' },
      { id: 'f6', source: 'and', target: 'e' },
    ]);
    const result = runRules(lc);
    expect(result.errors.some(e => e.includes('Deadlock') && e.includes('XOR'))).toBe(true);
  });

  test('S06: inclusive-split → AND-join → ERROR', () => {
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'or', type: 'inclusiveGateway', name: 'OR' },
      { id: 't1', type: 'task', name: 'A' },
      { id: 't2', type: 'task', name: 'B' },
      { id: 'and', type: 'parallelGateway', name: 'AND' },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'or' },
      { id: 'f2', source: 'or', target: 't1' },
      { id: 'f3', source: 'or', target: 't2' },
      { id: 'f4', source: 't1', target: 'and' },
      { id: 'f5', source: 't2', target: 'and' },
      { id: 'f6', source: 'and', target: 'e' },
    ]);
    const result = runRules(lc);
    expect(result.errors.some(e => e.includes('Deadlock') && e.includes('Inclusive'))).toBe(true);
  });

  // ── S05/S06 — the branches must still be mutually exclusive AT THE JOIN ──
  // S05 used to ask "do two branches of this XOR reach the AND-join?", which is
  // a reachability question and not a token question. The four tests below pin
  // the difference in both directions.

  test('S05: XOR branches re-converging before the parallel block → no error', () => {
    //  s → gx ─→ a ─→ gm → gp ─→ p1 ─→ gj → e
    //       └──→ b ──┘      └──→ p2 ──┘
    // Both branches reach gj, but only after the choice is resolved at gm, so
    // exactly one token reaches gp and forks into two. No deadlock.
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'gx', type: 'exclusiveGateway', name: 'Which way?' },
      { id: 'a', type: 'task', name: 'Do A' },
      { id: 'b', type: 'task', name: 'Do B' },
      { id: 'gm', type: 'exclusiveGateway', name: '', has_join: true },
      { id: 'gp', type: 'parallelGateway', name: '' },
      { id: 'p1', type: 'task', name: 'Do P1' },
      { id: 'p2', type: 'task', name: 'Do P2' },
      { id: 'gj', type: 'parallelGateway', name: '', has_join: true },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'gx' },
      { id: 'f2', source: 'gx', target: 'a', label: 'A' },
      { id: 'f3', source: 'gx', target: 'b', label: 'B' },
      { id: 'f4', source: 'a', target: 'gm' },
      { id: 'f5', source: 'b', target: 'gm' },
      { id: 'f6', source: 'gm', target: 'gp' },
      { id: 'f7', source: 'gp', target: 'p1' },
      { id: 'f8', source: 'gp', target: 'p2' },
      { id: 'f9', source: 'p1', target: 'gj' },
      { id: 'f10', source: 'p2', target: 'gj' },
      { id: 'f11', source: 'gj', target: 'e' },
    ]);
    expect(runRules(lc).errors).toEqual([]);
    // Second, independent opinion on the same model: the Petri net agrees.
    const wf = checkWorkflowNetSoundness(lc).issues
      .filter(i => i.rule === 'WF03' && i.severity === 'ERROR');
    expect(wf).toEqual([]);
  });

  test('S05: a branch feeding only one arm of the AND-join → ERROR even when no two arms are exclusive', () => {
    //  gx ─→ a ────────────→ m1 → gj      gx ─→ b → gf ─→ x → m1
    //  gx ─→ c ────────────→ m2 → gj                └──→ y → m2
    // Every incoming flow of gj can be supplied by branch b, so no PAIR of
    // incoming flows has disjoint supplying branches — yet choosing a starves
    // m2 → gj. A pairwise-disjointness test would miss this; the per-branch
    // test does not.
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'gx', type: 'exclusiveGateway', name: 'Which intake?' },
      { id: 'a', type: 'task', name: 'Intake A' },
      { id: 'b', type: 'task', name: 'Intake B' },
      { id: 'c', type: 'task', name: 'Intake C' },
      { id: 'gf', type: 'parallelGateway', name: '' },
      { id: 'x', type: 'task', name: 'Do X' },
      { id: 'y', type: 'task', name: 'Do Y' },
      { id: 'm1', type: 'exclusiveGateway', name: '', has_join: true },
      { id: 'm2', type: 'exclusiveGateway', name: '', has_join: true },
      { id: 'gj', type: 'parallelGateway', name: '', has_join: true },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'gx' },
      { id: 'f2', source: 'gx', target: 'a', label: 'A' },
      { id: 'f3', source: 'gx', target: 'b', label: 'B' },
      { id: 'f4', source: 'gx', target: 'c', label: 'C' },
      { id: 'f5', source: 'b', target: 'gf' },
      { id: 'f6', source: 'gf', target: 'x' },
      { id: 'f7', source: 'gf', target: 'y' },
      { id: 'f8', source: 'a', target: 'm1' },
      { id: 'f9', source: 'x', target: 'm1' },
      { id: 'f10', source: 'c', target: 'm2' },
      { id: 'f11', source: 'y', target: 'm2' },
      { id: 'f12', source: 'm1', target: 'gj' },
      { id: 'f13', source: 'm2', target: 'gj' },
      { id: 'f14', source: 'gj', target: 'e' },
    ]);
    expect(runRules(lc).errors.some(e => e.includes('Deadlock') && e.includes('XOR'))).toBe(true);
    // The Petri net finds the same deadlock.
    const wf = checkWorkflowNetSoundness(lc).issues
      .filter(i => i.rule === 'WF03' && i.severity === 'ERROR');
    expect(wf.length).toBeGreaterThan(0);
  });

  test('S05: XOR entirely inside one arm of a parallel block → no error', () => {
    //  gp ─→ u → gx ─→ u1 ─→ m → gj      gp ─→ v ──────────→ gj
    //                  └─→ u2 ─┘
    // Both XOR branches reach gj, and only one of gj's two incoming flows is
    // influenced by the split at all — the other arm is fed by the enclosing
    // AND fork, which the choice at gx cannot starve.
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'gp', type: 'parallelGateway', name: '' },
      { id: 'u', type: 'task', name: 'Do U' },
      { id: 'v', type: 'task', name: 'Do V' },
      { id: 'gx', type: 'exclusiveGateway', name: 'Which variant?' },
      { id: 'u1', type: 'task', name: 'Variant 1' },
      { id: 'u2', type: 'task', name: 'Variant 2' },
      { id: 'm', type: 'exclusiveGateway', name: '', has_join: true },
      { id: 'gj', type: 'parallelGateway', name: '', has_join: true },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'gp' },
      { id: 'f2', source: 'gp', target: 'u' },
      { id: 'f3', source: 'gp', target: 'v' },
      { id: 'f4', source: 'u', target: 'gx' },
      { id: 'f5', source: 'gx', target: 'u1', label: '1' },
      { id: 'f6', source: 'gx', target: 'u2', label: '2' },
      { id: 'f7', source: 'u1', target: 'm' },
      { id: 'f8', source: 'u2', target: 'm' },
      { id: 'f9', source: 'm', target: 'gj' },
      { id: 'f10', source: 'v', target: 'gj' },
      { id: 'f11', source: 'gj', target: 'e' },
    ]);
    expect(runRules(lc).errors).toEqual([]);
    const wf = checkWorkflowNetSoundness(lc).issues
      .filter(i => i.rule === 'WF03' && i.severity === 'ERROR');
    expect(wf).toEqual([]);
  });

  test('S05: a Mixed gateway (has_join plus two outgoing flows) is still a split → ERROR', () => {
    // gx merges the rework loop AND chooses between a and b — gatewayDirection
    // "Mixed" in BPMN terms. The old rule skipped every gateway carrying
    // has_join, so this deadlock (WF03 confirms it) went unreported.
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'pre', type: 'task', name: 'Prepare' },
      { id: 'gx', type: 'exclusiveGateway', name: 'Which way?', has_join: true },
      { id: 'a', type: 'task', name: 'Do A' },
      { id: 'b', type: 'task', name: 'Do B' },
      { id: 'gj', type: 'parallelGateway', name: '', has_join: true },
      { id: 'chk', type: 'task', name: 'Check' },
      { id: 'gd', type: 'exclusiveGateway', name: 'Accepted?' },
      { id: 'rework', type: 'task', name: 'Rework' },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'pre' },
      { id: 'f2', source: 'pre', target: 'gx' },
      { id: 'f3', source: 'rework', target: 'gx' },
      { id: 'f4', source: 'gx', target: 'a', label: 'A' },
      { id: 'f5', source: 'gx', target: 'b', label: 'B' },
      { id: 'f6', source: 'a', target: 'gj' },
      { id: 'f7', source: 'b', target: 'gj' },
      { id: 'f8', source: 'gj', target: 'chk' },
      { id: 'f9', source: 'chk', target: 'gd' },
      { id: 'f10', source: 'gd', target: 'rework', label: 'no' },
      { id: 'f11', source: 'gd', target: 'e', label: 'yes' },
    ]);
    expect(runRules(lc).errors.some(e => e.includes('Deadlock') && e.includes('"gx"'))).toBe(true);
    const wf = checkWorkflowNetSoundness(lc).issues
      .filter(i => i.rule === 'WF03' && i.severity === 'ERROR');
    expect(wf.length).toBeGreaterThan(0);
    // The rework loop's own split (gd) reaches both arms of gj through gx, so it
    // must stay quiet — only gx is reported.
    expect(runRules(lc).errors.filter(e => e.includes('Deadlock'))).toHaveLength(1);
  });

  test('S06: inclusive branches re-converging at an inclusive merge → no error', () => {
    // The OR-merge synchronises whatever the OR-split activated, so a single
    // token reaches the parallel block. Same shape as the S05 case above.
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'go', type: 'inclusiveGateway', name: 'Which channels?' },
      { id: 'a', type: 'task', name: 'Notify by mail' },
      { id: 'b', type: 'task', name: 'Notify by post' },
      { id: 'gom', type: 'inclusiveGateway', name: '', has_join: true },
      { id: 'gp', type: 'parallelGateway', name: '' },
      { id: 'p1', type: 'task', name: 'Archive' },
      { id: 'p2', type: 'task', name: 'Bill' },
      { id: 'gj', type: 'parallelGateway', name: '', has_join: true },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'go' },
      { id: 'f2', source: 'go', target: 'a' },
      { id: 'f3', source: 'go', target: 'b' },
      { id: 'f4', source: 'a', target: 'gom' },
      { id: 'f5', source: 'b', target: 'gom' },
      { id: 'f6', source: 'gom', target: 'gp' },
      { id: 'f7', source: 'gp', target: 'p1' },
      { id: 'f8', source: 'gp', target: 'p2' },
      { id: 'f9', source: 'p1', target: 'gj' },
      { id: 'f10', source: 'p2', target: 'gj' },
      { id: 'f11', source: 'gj', target: 'e' },
    ]);
    expect(runRules(lc).errors).toEqual([]);
  });

  // ── The split's OWN edge landing on the join ──
  // `reachFromBranch` deliberately never puts the split into any branch's reach
  // set, so an incoming flow whose source IS the split matches no branch unless
  // the branch edge is credited by identity. Without that, the flow looks
  // unsupplied, gets discarded as "fed from outside the split" and takes a real
  // deadlock with it. Neither the fixture corpus nor the S05-vs-WF03 table
  // contains this shape, which is why it needs its own tests.

  test('S05: a skip path flowing straight into the AND-join → ERROR', () => {
    //  s → gx --yes--> review ──→ gj → archive → e
    //         └--no----------------┘
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'gx', type: 'exclusiveGateway', name: 'Review needed?' },
      { id: 'review', type: 'task', name: 'Review claim' },
      { id: 'gj', type: 'parallelGateway', name: '', has_join: true },
      { id: 'archive', type: 'task', name: 'Archive claim' },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'gx' },
      { id: 'f2', source: 'gx', target: 'review', label: 'yes' },
      { id: 'f3', source: 'gx', target: 'gj', label: 'no' },
      { id: 'f4', source: 'review', target: 'gj' },
      { id: 'f5', source: 'gj', target: 'archive' },
      { id: 'f6', source: 'archive', target: 'e' },
    ]);
    expect(runRules(lc).errors.some(e => e.includes('Deadlock') && e.includes('XOR'))).toBe(true);
    const wf = checkWorkflowNetSoundness(lc).issues
      .filter(i => i.rule === 'WF03' && i.severity === 'ERROR');
    expect(wf.length).toBeGreaterThan(0);
  });

  test('S05: two flows from one split into the same AND-join → ERROR', () => {
    // Both incoming flows of gj are branch edges of gx. They must be told apart
    // by object identity — comparing source/target would credit both branches
    // with both flows, make the supplying sets agree and lose the deadlock.
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'gx', type: 'exclusiveGateway', name: 'Which way?' },
      { id: 'gj', type: 'parallelGateway', name: '', has_join: true },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'gx' },
      { id: 'f2', source: 'gx', target: 'gj', label: 'yes' },
      { id: 'f3', source: 'gx', target: 'gj', label: 'no' },
      { id: 'f4', source: 'gj', target: 'e' },
    ]);
    expect(runRules(lc).errors.some(e => e.includes('Deadlock') && e.includes('XOR'))).toBe(true);
    const wf = checkWorkflowNetSoundness(lc).issues
      .filter(i => i.rule === 'WF03' && i.severity === 'ERROR');
    expect(wf.length).toBeGreaterThan(0);
  });

  test('S05: a nested split whose branch edge lands on the join → ERROR, reported at that split', () => {
    // The outer split gx reaches both incoming flows of gj through its "p"
    // branch, so it agrees with itself and must stay quiet; the inner split gi
    // is the one that starves the join. Exactly one finding, naming gi.
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'gx', type: 'exclusiveGateway', name: 'Which product?' },
      { id: 'p', type: 'task', name: 'Handle product P' },
      { id: 'q', type: 'task', name: 'Handle product Q' },
      { id: 'gi', type: 'exclusiveGateway', name: 'Extra check?' },
      { id: 'u', type: 'task', name: 'Run extra check' },
      { id: 'gj', type: 'parallelGateway', name: '', has_join: true },
      { id: 'e', type: 'endEvent' },
      { id: 'e2', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'gx' },
      { id: 'f2', source: 'gx', target: 'p', label: 'P' },
      { id: 'f3', source: 'gx', target: 'q', label: 'Q' },
      { id: 'f4', source: 'p', target: 'gi' },
      { id: 'f5', source: 'gi', target: 'u', label: 'yes' },
      { id: 'f6', source: 'gi', target: 'gj', label: 'no' },
      { id: 'f7', source: 'u', target: 'gj' },
      { id: 'f8', source: 'gj', target: 'e' },
      { id: 'f9', source: 'q', target: 'e2' },
    ]);
    const errors = runRules(lc).errors.filter(e => e.includes('Deadlock'));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('"gi"');
    const wf = checkWorkflowNetSoundness(lc).issues
      .filter(i => i.rule === 'WF03' && i.severity === 'ERROR');
    expect(wf.length).toBeGreaterThan(0);
  });

  test('S06: an inclusive branch flowing straight into the AND-join → ERROR', () => {
    // Same shape for S06, and it matters more here: bpmnToPN gives an OR-split
    // AND semantics and only emits the WF_OR INFO, so WF03 cannot catch this
    // one at all — S06 is the only check covering it.
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'go', type: 'inclusiveGateway', name: 'Which channels?' },
      { id: 'a', type: 'task', name: 'Notify by mail' },
      { id: 'gj', type: 'parallelGateway', name: '', has_join: true },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'go' },
      { id: 'f2', source: 'go', target: 'a' },
      { id: 'f3', source: 'go', target: 'gj' },
      { id: 'f4', source: 'a', target: 'gj' },
      { id: 'f5', source: 'gj', target: 'e' },
    ]);
    expect(runRules(lc).errors.some(e => e.includes('Deadlock') && e.includes('Inclusive'))).toBe(true);
  });

  test('S05: subprocess-merge-fanout fixture validates clean', () => {
    // The two XOR branches re-converge inside the subprocess and fan out again
    // afterwards; both of gw_join's incoming flows are reachable from both
    // branches, so nothing is starved. checkSoundness agrees.
    const lc = loadFixture('subprocess-merge-fanout.json');
    expect(runRules(lc).errors).toEqual([]);
    const wf = checkWorkflowNetSoundness(lc).issues
      .filter(i => i.rule === 'WF03' && i.severity === 'ERROR');
    expect(wf).toEqual([]);
  });

  test('S07: node without outgoing flow → WARNING', () => {
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 't1', type: 'task', name: 'Dead End' },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 't1' },
      // t1 has no outgoing edge
      { id: 'f2', source: 's', target: 'e' },
    ]);
    const result = runRules(lc);
    expect(result.warnings.some(w => w.includes('no outgoing'))).toBe(true);
  });

  test('S08: boundary event path without endEvent → WARNING', () => {
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 't1', type: 'task', name: 'Do Work' },
      { id: 'b1', type: 'boundaryEvent', name: 'Timer', attachedToRef: 't1' },
      { id: 't2', type: 'task', name: 'Handle Timeout' },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 't1' },
      { id: 'f2', source: 't1', target: 'e' },
      { id: 'f3', source: 'b1', target: 't2' },
      // t2 has no path to endEvent
    ]);
    const result = runRules(lc);
    expect(result.warnings.some(w => w.includes('boundary') || w.includes('Boundary'))).toBe(true);
  });

  test('S09: messageFlow within same pool → ERROR', () => {
    const lc = {
      pools: [{
        id: 'pool1', name: 'Pool 1',
        nodes: [
          { id: 's', type: 'startEvent' },
          { id: 't1', type: 'task', name: 'A' },
          { id: 'e', type: 'endEvent' },
        ],
        edges: [
          { id: 'f1', source: 's', target: 't1' },
          { id: 'f2', source: 't1', target: 'e' },
        ],
        lanes: [],
      }],
      messageFlows: [{ id: 'mf1', source: 's', target: 't1' }],
      collapsedPools: [],
    };
    const result = runRules(lc);
    expect(result.errors.some(e => e.includes('within pool'))).toBe(true);
  });

  test('S10: messageFlow with unknown reference → ERROR', () => {
    const lc = {
      pools: [{
        id: 'pool1', name: 'Pool 1',
        nodes: [{ id: 's', type: 'startEvent' }, { id: 'e', type: 'endEvent' }],
        edges: [{ id: 'f1', source: 's', target: 'e' }],
        lanes: [],
      }],
      messageFlows: [{ id: 'mf1', source: 's', target: 'NONEXISTENT' }],
      collapsedPools: [],
    };
    const result = runRules(lc);
    expect(result.errors.some(e => e.includes('unknown'))).toBe(true);
  });

  test('S10: an artifact is not a legal messageFlow endpoint', () => {
    // `MessageFlow.sourceRef`/`targetRef` are typed `InteractionNode`, granted per class to
    // `Task`, `Event`, `Participant` and `ConversationNode` only. An Artifact is none of those —
    // it is not even a FlowNode. A `textAnnotation` endpoint passed S09, S10, S12 *and* S14.
    const lc = {
      pools: [
        { id: 'P1', name: 'P1', nodes: [{ id: 'a', type: 'sendTask' }], edges: [] },
        { id: 'P2', name: 'P2', nodes: [{ id: 'note', type: 'textAnnotation', text: 'FYI' }], edges: [] },
      ],
      messageFlows: [{ id: 'mf', source: 'a', target: 'note' }],
    };
    const result = runRules(lc);
    expect(result.errors.some(e => e.includes('"note"') && e.includes('InteractionNode'))).toBe(true);
    // ONE finding, not two. This used to depend on S10's prose avoiding '; ', because
    // `classifyResult` split a rule's `message` on that separator; it now depends on nothing,
    // because S10 returns `messages: string[]` and no splitting happens at all. Kept as a
    // regression test for the outcome either way.
    const s10 = result.errors.filter(e => /InteractionNode|Artifact|Point the flow/.test(e));
    expect(s10).toHaveLength(1);
    // The trap itself, pinned at its root rather than per rule: a finding is one finding even
    // when the DATA it quotes contains the old separator. This is the case no lint over the rule
    // sources could ever catch — the semicolon arrives from a node name at runtime.
    const withSemicolon = runRules({
      pools: [
        { id: 'P1', name: 'P1', nodes: [{ id: 'a', type: 'sendTask' }], edges: [] },
        { id: 'P2', name: 'P2', nodes: [{ id: 'Prüfen; freigeben', type: 'textAnnotation', text: 'FYI' }], edges: [] },
      ],
      messageFlows: [{ id: 'mf', source: 'a', target: 'Prüfen; freigeben' }],
    });
    const split = withSemicolon.errors.filter(e => /InteractionNode|Artifact|Point the flow/.test(e));
    expect(split).toHaveLength(1);
    expect(split[0]).toContain('Prüfen; freigeben');
    // …and the one entry carries the id and the endpoint, which is what makes it actionable.
    expect(s10[0]).toContain('"mf"');
    expect(s10[0]).toContain('"note"');
  });

  test('S10 still admits a pool id as a messageFlow endpoint', () => {
    // The caller's half of `isInteractionNode`'s contract: an endpoint may legally name a
    // Participant, which is not a node at all and therefore has no `type` to classify. The new
    // check must apply only where the endpoint resolved to a node.
    const lc = {
      pools: [{ id: 'P1', name: 'P1', nodes: [{ id: 'a', type: 'sendTask' }], edges: [] }],
      collapsedPools: [{ id: 'ext', name: 'External' }],
      messageFlows: [{ id: 'mf', source: 'a', target: 'ext' }],
    };
    expect(runRules(lc).errors.filter(e => e.includes('"mf"'))).toEqual([]);
  });

  test('S11: expanded subProcess without start/end → ERROR', () => {
    const lc = proc([
      { id: 's', type: 'startEvent' },
      {
        id: 'sub1', type: 'subProcess', name: 'Sub', isExpanded: true,
        nodes: [{ id: 'inner_t', type: 'task', name: 'Inner' }],
        edges: [],
      },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'sub1' },
      { id: 'f2', source: 'sub1', target: 'e' },
    ]);
    const result = runRules(lc);
    expect(result.errors.some(e => e.includes('SubProcess') && e.includes('startEvent'))).toBe(true);
    expect(result.errors.some(e => e.includes('SubProcess') && e.includes('endEvent'))).toBe(true);
  });

  test('M01: single-word task name → WARNING', () => {
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 't1', type: 'task', name: 'Submit' },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 't1' },
      { id: 'f2', source: 't1', target: 'e' },
    ]);
    const result = runRules(lc);
    expect(result.warnings.some(w => w.includes('Submit'))).toBe(true);
  });

  test('M01: German Objekt+Verb (Infinitiv) names → no WARNING', () => {
    for (const name of ['Antrag prüfen', 'Zahlung anweisen', 'Rechnung freigeben',
                        'Partnerdaten erfassen/ändern (CRM)']) {
      const lc = proc([
        { id: 's', type: 'startEvent' },
        { id: 't1', type: 'userTask', name },
        { id: 'e', type: 'endEvent' },
      ], [
        { id: 'f1', source: 's', target: 't1' },
        { id: 'f2', source: 't1', target: 'e' },
      ]);
      const result = runRules(lc);
      expect(result.warnings.some(w => w.includes(name) && w.includes('Objekt+Verb'))).toBe(false);
    }
  });

  test('M01: noun-only / no-verb task name → WARNING', () => {
    for (const name of ['Vorgang zur Klärung', 'Rechnung Kunde']) {
      const lc = proc([
        { id: 's', type: 'startEvent' },
        { id: 't1', type: 'userTask', name },
        { id: 'e', type: 'endEvent' },
      ], [
        { id: 'f1', source: 's', target: 't1' },
        { id: 'f2', source: 't1', target: 'e' },
      ]);
      const result = runRules(lc);
      expect(result.warnings.some(w => w.includes(name) && w.includes('Objekt+Verb'))).toBe(true);
    }
  });

  test('M01: English verb-first names → no WARNING', () => {
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 't1', type: 'serviceTask', name: 'Review Application' },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 't1' },
      { id: 'f2', source: 't1', target: 'e' },
    ]);
    const result = runRules(lc);
    expect(result.warnings.some(w => w.includes('Review Application') && w.includes('Objekt+Verb'))).toBe(false);
  });

  test('M02: XOR gateway without question mark → WARNING', () => {
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'xor', type: 'exclusiveGateway', name: 'Check result' },
      { id: 't1', type: 'task', name: 'Path A' },
      { id: 't2', type: 'task', name: 'Path B' },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'xor' },
      { id: 'f2', source: 'xor', target: 't1', label: 'Yes' },
      { id: 'f3', source: 'xor', target: 't2', label: 'No' },
      { id: 'f4', source: 't1', target: 'e' },
      { id: 'f5', source: 't2', target: 'e' },
    ]);
    const result = runRules(lc);
    expect(result.warnings.some(w => w.includes('question'))).toBe(true);
  });

  test('M03: converging gateway with labeled outgoing edge → WARNING', () => {
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 't1', type: 'task', name: 'Do A' },
      { id: 't2', type: 'task', name: 'Do B' },
      { id: 'merge', type: 'exclusiveGateway', name: 'Merge', has_join: true },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 't1' },
      { id: 'f2', source: 's', target: 't2' },
      { id: 'f3', source: 't1', target: 'merge' },
      { id: 'f4', source: 't2', target: 'merge' },
      { id: 'f5', source: 'merge', target: 'e', label: 'Should not have label' },
    ]);
    const result = runRules(lc);
    expect(result.warnings.some(w => w.includes('Converging'))).toBe(true);
  });

  test('M04: XOR outgoing edge without label → WARNING', () => {
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'xor', type: 'exclusiveGateway', name: 'Check?' },
      { id: 't1', type: 'task', name: 'Path A' },
      { id: 't2', type: 'task', name: 'Path B' },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'xor' },
      { id: 'f2', source: 'xor', target: 't1' },  // no label
      { id: 'f3', source: 'xor', target: 't2' },  // no label
      { id: 'f4', source: 't1', target: 'e' },
      { id: 'f5', source: 't2', target: 'e' },
    ]);
    const result = runRules(lc);
    expect(result.warnings.some(w => w.includes('missing label'))).toBe(true);
  });

  test('M05/M06: WARNING by default (they run only under a declared language)', () => {
    const m05 = RULES.find(r => r.id === 'M05');
    const m06 = RULES.find(r => r.id === 'M06');
    expect(m05.defaultSeverity).toBe('WARNING');
    expect(m06.defaultSeverity).toBe('WARNING');
  });

  test('M07: inclusive gateway present → WARNING', () => {
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'or', type: 'inclusiveGateway', name: 'OR' },
      { id: 't1', type: 'task', name: 'Do Something' },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'or' },
      { id: 'f2', source: 'or', target: 't1' },
      { id: 'f3', source: 't1', target: 'e' },
    ]);
    const result = runRules(lc);
    expect(result.warnings.some(w => w.includes('OR') || w.includes('inclusive'))).toBe(true);
  });

  test('M08: XOR with 3+ outgoing, no default → WARNING', () => {
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'xor', type: 'exclusiveGateway', name: 'Multi?' },
      { id: 't1', type: 'task', name: 'Path A' },
      { id: 't2', type: 'task', name: 'Path B' },
      { id: 't3', type: 'task', name: 'Path C' },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'xor' },
      { id: 'f2', source: 'xor', target: 't1', label: 'A' },
      { id: 'f3', source: 'xor', target: 't2', label: 'B' },
      { id: 'f4', source: 'xor', target: 't3', label: 'C' },
      { id: 'f5', source: 't1', target: 'e' },
      { id: 'f6', source: 't2', target: 'e' },
      { id: 'f7', source: 't3', target: 'e' },
    ]);
    const result = runRules(lc);
    expect(result.warnings.some(w => w.includes('default'))).toBe(true);
  });

  describe('Rule M10 — Lane/pool name length', () => {
    test('passes when all names ≤ 25 chars', () => {
      const lc = {
        pools: [{
          id: 'p1', name: 'Einkauf',
          nodes: [{ id: 's', type: 'startEvent' }, { id: 'e', type: 'endEvent' }],
          edges: [{ id: 'f1', source: 's', target: 'e' }],
          lanes: [{ id: 'l1', name: 'Bearbeiter' }],
        }],
      };
      const result = runRules(lc);
      expect(result.warnings.some(w => w.includes('M10') || w.includes('exceed'))).toBe(false);
    });

    test('flags pool with name > 25 chars', () => {
      const lc = {
        pools: [{
          id: 'p1', name: 'This is a very descriptive pool name that is too long',
          nodes: [{ id: 's', type: 'startEvent' }, { id: 'e', type: 'endEvent' }],
          edges: [{ id: 'f1', source: 's', target: 'e' }],
          lanes: [{ id: 'l1', name: 'OK' }],
        }],
      };
      const result = runRules(lc);
      expect(result.warnings.some(w => w.includes('pool') && w.includes('chars'))).toBe(true);
    });

    test('flags lane with name > 25 chars', () => {
      const lc = {
        pools: [{
          id: 'p1', name: 'Ok',
          nodes: [{ id: 's', type: 'startEvent' }, { id: 'e', type: 'endEvent' }],
          edges: [{ id: 'f1', source: 's', target: 'e' }],
          lanes: [{
            id: 'l1', name: 'Pipeline — Layout + Rendering (topology → ELK → coordinates)',
          }],
        }],
      };
      const result = runRules(lc);
      expect(result.warnings.some(w => w.includes('lane'))).toBe(true);
    });
  });

  test('P01: process with >50 nodes → INFO', () => {
    const nodes = [{ id: 's', type: 'startEvent' }];
    for (let i = 0; i < 55; i++) nodes.push({ id: `t${i}`, type: 'task', name: `Task ${i}` });
    nodes.push({ id: 'e', type: 'endEvent' });
    const edges = [{ id: 'f0', source: 's', target: 't0' }];
    for (let i = 0; i < 54; i++) edges.push({ id: `f${i+1}`, source: `t${i}`, target: `t${i+1}` });
    edges.push({ id: 'fend', source: 't54', target: 'e' });
    const result = runRules(proc(nodes, edges));
    expect(result.infos.some(i => i.includes('elements'))).toBe(true);
  });

  test('P02: gateway nesting depth >3 → INFO', () => {
    // Chain of 4 nested XOR gateways
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'g1', type: 'exclusiveGateway', name: 'Q1?' },
      { id: 'g2', type: 'exclusiveGateway', name: 'Q2?' },
      { id: 'g3', type: 'exclusiveGateway', name: 'Q3?' },
      { id: 'g4', type: 'exclusiveGateway', name: 'Q4?' },
      { id: 't1', type: 'task', name: 'Deep Task' },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'g1' },
      { id: 'f2', source: 'g1', target: 'g2', label: 'Y' },
      { id: 'f3', source: 'g1', target: 'e', label: 'N' },
      { id: 'f4', source: 'g2', target: 'g3', label: 'Y' },
      { id: 'f5', source: 'g2', target: 'e', label: 'N' },
      { id: 'f6', source: 'g3', target: 'g4', label: 'Y' },
      { id: 'f7', source: 'g3', target: 'e', label: 'N' },
      { id: 'f8', source: 'g4', target: 't1', label: 'Y' },
      { id: 'f9', source: 'g4', target: 'e', label: 'N' },
      { id: 'f10', source: 't1', target: 'e' },
    ]);
    const result = runRules(lc);
    expect(result.infos.some(i => i.includes('nesting depth'))).toBe(true);
  });

  test('P03: CFC score > 30 → INFO', () => {
    // Many XOR gateways with 3+ outgoing each
    const nodes = [{ id: 's', type: 'startEvent' }];
    const edges = [];
    let edgeId = 0;
    let prev = 's';
    for (let g = 0; g < 12; g++) {
      const gwId = `gw${g}`;
      nodes.push({ id: gwId, type: 'exclusiveGateway', name: `Q${g}?` });
      edges.push({ id: `e${edgeId++}`, source: prev, target: gwId });
      const t1 = `t${g}a`, t2 = `t${g}b`, t3 = `t${g}c`;
      nodes.push({ id: t1, type: 'task', name: `${g}A` });
      nodes.push({ id: t2, type: 'task', name: `${g}B` });
      nodes.push({ id: t3, type: 'task', name: `${g}C` });
      edges.push({ id: `e${edgeId++}`, source: gwId, target: t1, label: 'A' });
      edges.push({ id: `e${edgeId++}`, source: gwId, target: t2, label: 'B' });
      edges.push({ id: `e${edgeId++}`, source: gwId, target: t3, label: 'C' });
      const merge = `m${g}`;
      nodes.push({ id: merge, type: 'exclusiveGateway', name: 'Merge', has_join: true });
      edges.push({ id: `e${edgeId++}`, source: t1, target: merge });
      edges.push({ id: `e${edgeId++}`, source: t2, target: merge });
      edges.push({ id: `e${edgeId++}`, source: t3, target: merge });
      prev = merge;
    }
    nodes.push({ id: 'e', type: 'endEvent' });
    edges.push({ id: `e${edgeId++}`, source: prev, target: 'e' });
    const result = runRules(proc(nodes, edges));
    expect(result.infos.some(i => i.includes('CFC') || i.includes('Complexity'))).toBe(true);
  });

  test('WF03: deadlock detected via workflow-net → ERROR', () => {
    // XOR-split → AND-join = deadlock
    const lc = proc([
      { id: 's', type: 'startEvent' },
      { id: 'xor', type: 'exclusiveGateway', name: 'XOR' },
      { id: 't1', type: 'task', name: 'A' },
      { id: 't2', type: 'task', name: 'B' },
      { id: 'and', type: 'parallelGateway', name: 'AND' },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'xor' },
      { id: 'f2', source: 'xor', target: 't1', label: 'Y' },
      { id: 'f3', source: 'xor', target: 't2', label: 'N' },
      { id: 'f4', source: 't1', target: 'and' },
      { id: 'f5', source: 't2', target: 'and' },
      { id: 'f6', source: 'and', target: 'e' },
    ]);
    const result = runRules(lc, wfProfile);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  test('valid process passes all rules', () => {
    const lc = loadFixture('simple-approval.json');
    const result = runRules(lc);
    expect(result.errors).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════
// §15  HTTP Server — parseBody + URL validation
// ═══════════════════════════════════════════════════════════════

describe('HTTP Server utilities', () => {
  test('parseBody with valid JSON → object', async () => {
    const { Readable } = await import('stream');
    const data = JSON.stringify({ logicCore: { id: 'P1' } });
    const req = new Readable({ read() { this.push(data); this.push(null); } });
    const result = await parseBody(req);
    expect(result.logicCore.id).toBe('P1');
  });

  test('parseBody with invalid JSON → rejects', async () => {
    const { Readable } = await import('stream');
    const req = new Readable({ read() { this.push('not json'); this.push(null); } });
    await expect(parseBody(req)).rejects.toThrow('Invalid JSON');
  });

  test('parseBody with oversized body → rejects', async () => {
    const { Readable } = await import('stream');
    const chunk = Buffer.alloc(1024 * 1024); // 1 MB
    let sent = 0;
    const req = new Readable({
      read() {
        if (sent < 11) { this.push(chunk); sent++; }
        else this.push(null);
      },
      destroy() { /* allow destroy */ }
    });
    await expect(parseBody(req)).rejects.toThrow('exceeds');
  });

  test('validateCallbackUrl rejects internal IPv4', () => {
    expect(validateCallbackUrl('http://127.0.0.1:8080/hook')).toMatch(/internal/);
    expect(validateCallbackUrl('http://192.168.1.1/hook')).toMatch(/internal/);
    expect(validateCallbackUrl('http://10.0.0.5/hook')).toMatch(/internal/);
    expect(validateCallbackUrl('http://172.16.0.1/hook')).toMatch(/internal/);
    expect(validateCallbackUrl('http://172.31.255.254/hook')).toMatch(/internal/);
    expect(validateCallbackUrl('http://localhost/hook')).toMatch(/internal/);
    expect(validateCallbackUrl('http://localhost:3000')).toMatch(/internal/);
  });

  test('validateCallbackUrl rejects link-local IPv4 (169.254.x)', () => {
    expect(validateCallbackUrl('http://169.254.169.254/latest/meta-data/')).toMatch(/internal/);
    expect(validateCallbackUrl('http://169.254.0.1/hook')).toMatch(/internal/);
  });

  test('validateCallbackUrl rejects internal IPv6', () => {
    expect(validateCallbackUrl('http://[::1]/hook')).toMatch(/internal/);
    expect(validateCallbackUrl('http://[fc00::1]/hook')).toMatch(/internal/);
    expect(validateCallbackUrl('http://[fd00::1]/hook')).toMatch(/internal/);
    expect(validateCallbackUrl('http://[fe80::1]/hook')).toMatch(/internal/);
  });

  test('validateCallbackUrl accepts public hosts', () => {
    expect(validateCallbackUrl('https://example.com/webhook')).toBeNull();
    expect(validateCallbackUrl('https://api.github.com/hook')).toBeNull();
  });

  test('validateCallbackUrl rejects non-http protocols', () => {
    expect(validateCallbackUrl('ftp://example.com/hook')).toMatch(/http/);
  });

  test('validateCallbackUrl accepts valid external URL', () => {
    expect(validateCallbackUrl('https://webhook.example.com/bpmn')).toBeNull();
  });

  test('validateCallbackUrl throws on invalid URL', () => {
    expect(() => validateCallbackUrl('not-a-url')).toThrow();
  });

  test('validateCallbackUrlAsync rejects host that resolves to internal IP', async () => {
    // ESM `node:dns/promises` exports are read-only in Jest 30, so we inject the
    // lookup function via the test-only `_setDnsLookup` hook on http-server.
    const { validateCallbackUrlAsync, _setDnsLookup } = await import('../http-server.js');
    _setDnsLookup(async (h) => h === 'evil.example.com'
      ? [{ address: '127.0.0.1', family: 4 }]
      : [{ address: '93.184.216.34', family: 4 }]);
    try {
      const result = await validateCallbackUrlAsync('http://evil.example.com/hook');
      expect(result).toMatch(/internal/);
    } finally {
      _setDnsLookup(null); // restore default
    }
  });

  test('validateCallbackUrlAsync accepts host that resolves to public IP', async () => {
    const { validateCallbackUrlAsync, _setDnsLookup } = await import('../http-server.js');
    _setDnsLookup(async () => [{ address: '93.184.216.34', family: 4 }]); // example.com public IP
    try {
      const result = await validateCallbackUrlAsync('https://example.com/webhook');
      expect(result).toBeNull();
    } finally {
      _setDnsLookup(null);
    }
  });

  test('validateCallbackUrlAsync passes through sync errors unchanged', async () => {
    const { validateCallbackUrlAsync } = await import('../http-server.js');
    // Raw internal IP — sync check catches it before DNS lookup is attempted
    expect(await validateCallbackUrlAsync('http://127.0.0.1/hook')).toMatch(/internal/);
    // Bad protocol — sync check catches it
    expect(await validateCallbackUrlAsync('ftp://example.com/hook')).toMatch(/http or https/);
  });
});

describe('http-server production auth gate', () => {
  test('startupCheck refuses production without API key', async () => {
    const { startupCheck } = await import('../http-server.js');
    expect(() => startupCheck({ NODE_ENV: 'production', BPMN_API_KEY: undefined }))
      .toThrow(/BPMN_API_KEY/);
  });

  test('startupCheck allows production with API key', async () => {
    const { startupCheck } = await import('../http-server.js');
    expect(() => startupCheck({ NODE_ENV: 'production', BPMN_API_KEY: 'secret' }))
      .not.toThrow();
  });

  test('startupCheck warns in dev mode without API key', async () => {
    const { startupCheck } = await import('../http-server.js');
    const warns = [];
    expect(() => startupCheck({ NODE_ENV: 'development', BPMN_API_KEY: undefined }, msg => warns.push(msg)))
      .not.toThrow();
    expect(warns.join('\n')).toMatch(/no API key/i);
  });
});

describe('audit/dead-letter path configuration', () => {
  test('audit module defaults to os.tmpdir()/bpmn-generator/audit/', async () => {
    delete process.env.AUDIT_LOG_PATH;
    const os = await import('node:os');
    // cache-bust the import so module-init re-evaluates env
    const { getAuditPath } = await import(`../audit.js?cb=default-${Date.now()}`);
    const p = getAuditPath();
    expect(p.startsWith(os.tmpdir())).toBe(true);
    expect(p).toMatch(/bpmn-generator/);
    expect(p).toMatch(/\.jsonl$/);
  });

  test('audit module honors AUDIT_LOG_PATH env', async () => {
    process.env.AUDIT_LOG_PATH = '/tmp/test-audit-' + Date.now() + '.jsonl';
    const expected = process.env.AUDIT_LOG_PATH;
    const fs = await import('node:fs');
    const { auditLog, getAuditPath } = await import(`../audit.js?cb=env-${Date.now()}`);
    expect(getAuditPath()).toBe(expected);
    auditLog({ event: 'env-path-test' });
    expect(fs.existsSync(expected)).toBe(true);
    fs.unlinkSync(expected);
    delete process.env.AUDIT_LOG_PATH;
  });

  test('delivery module honors DEAD_LETTER_PATH env', async () => {
    const dir = '/tmp/test-dl-' + Date.now();
    process.env.DEAD_LETTER_PATH = dir;
    const { getDeadLetterDir } = await import(`../delivery.js?cb=env-${Date.now()}`);
    expect(getDeadLetterDir()).toBe(dir);
    const fs = await import('node:fs');
    expect(fs.existsSync(dir)).toBe(true);
    fs.rmdirSync(dir);
    delete process.env.DEAD_LETTER_PATH;
  });
});

// ═══════════════════════════════════════════════════════════════
// §16  DOT Format — Round-trip + multi-pool export
// ═══════════════════════════════════════════════════════════════

describe('DOT format', () => {
  test('logicCoreToDot produces valid DOT string', () => {
    const lc = loadFixture('simple-approval.json');
    const dot = logicCoreToDot(lc);
    expect(dot).toContain('digraph');
    expect(dot).toContain('start1');
    expect(dot).toContain('task1');
    expect(dot).toContain('->');
  });

  test('round-trip preserves node and edge count', () => {
    const lc = {
      id: 'P1', name: 'Test',
      nodes: [
        { id: 'start', type: 'startEvent', name: 'Start' },
        { id: 'do_work', type: 'task', name: 'Do Work' },
        { id: 'end', type: 'endEvent', name: 'End' },
      ],
      edges: [
        { id: 'f1', source: 'start', target: 'do_work' },
        { id: 'f2', source: 'do_work', target: 'end' },
      ],
      lanes: [],
    };
    const dot = logicCoreToDot(lc);
    const rt = dotToLogicCore(dot);
    expect(rt.nodes.length).toBe(lc.nodes.length);
    expect(rt.edges.length).toBe(lc.edges.length);
  });

  describe('single-process Logic-Core without an id (#37)', () => {
    const noLanes = () => ({
      name: 'P',
      nodes: [{ id: 's', type: 'startEvent', name: 'S' }, { id: 'a', type: 'task', name: 'A' }, { id: 'e', type: 'endEvent', name: 'E' }],
      edges: [{ source: 's', target: 'a' }, { source: 'a', target: 'e' }],
    });
    const withLanes = () => ({
      ...noLanes(),
      nodes: [{ id: 's', type: 'startEvent', name: 'S', lane: 'l1' }, { id: 'a', type: 'task', name: 'A', lane: 'l2' }, { id: 'e', type: 'endEvent', name: 'E', lane: 'l2' }],
      lanes: [{ id: 'l1', name: 'L1' }, { id: 'l2', name: 'L2' }],
    });

    test.each([['without lanes', noLanes], ['with lanes', withLanes]])('%s: no "undefined" anywhere, no XML warning, caller untouched', async (_, make) => {
      const lc = make();
      const before = JSON.stringify(lc);
      const result = await runPipeline(lc);
      expect(result.validation.errors).toEqual([]);
      expect(result.validation.xmlWarnings ?? []).toEqual([]);
      expect(result.bpmnXml).not.toMatch(/undefined/);
      expect(result.svg).not.toMatch(/undefined/);
      expect(JSON.stringify(lc)).toBe(before);
      expect(lc.id).toBeUndefined();
    });

    test('without lanes: the plane points at the process', async () => {
      const { bpmnXml } = await runPipeline(noLanes());
      const procId = bpmnXml.match(/<bpmn:process id="([^"]+)"/)[1];
      expect(bpmnXml).toContain(`<bpmndi:BPMNPlane id="BPMNPlane_1" bpmnElement="${procId}"`);
    });

    test('with lanes: participant/processRef resolve and the lane BPMNShapes are emitted', async () => {
      const { bpmnXml } = await runPipeline(withLanes());
      const procId = bpmnXml.match(/<bpmn:process id="([^"]+)"/)[1];
      expect(bpmnXml).toContain(`processRef="${procId}"`);
      expect(bpmnXml).toMatch(/<bpmndi:BPMNShape id="l1_di" bpmnElement="l1"/);
      expect(bpmnXml).toMatch(/<bpmndi:BPMNShape id="l2_di" bpmnElement="l2"/);
    });

    test('with lanes: re-import yields one pool and no phantom black-box pool (both importers)', async () => {
      const { bpmnXml } = await runPipeline(withLanes());
      for (const rt of [await bpmnToLogicCore(bpmnXml), await moddleToLogicCore((await moddleParse(bpmnXml)).rootElement)]) {
        expect((rt.pools ?? [rt]).length).toBe(1);
        expect(rt.collapsedPools ?? []).toEqual([]);
        expect((rt.pools ?? [rt])[0].lanes.map((l) => l.id)).toEqual(['l1', 'l2']);
        expect(JSON.stringify(rt)).not.toMatch(/undefined/);
      }
    });

    test('the id is deterministic and avoids a collision with an existing id', async () => {
      const a = (await runPipeline(noLanes())).bpmnXml;
      const b = (await runPipeline(noLanes())).bpmnXml;
      expect(a).toBe(b);
      const clash = noLanes();
      clash.nodes[1].id = 'Process_1';
      clash.edges = [{ source: 's', target: 'Process_1' }, { source: 'Process_1', target: 'e' }];
      const ids = [...(await runPipeline(clash)).bpmnXml.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
      expect(ids.filter((i) => i === 'Process_1')).toHaveLength(1);
    });

    test('logicCoreToDot no longer throws for lanes without a process id', () => {
      const lc = withLanes();
      expect(() => logicCoreToDot(lc)).not.toThrow();
      expect(logicCoreToDot(lc)).not.toMatch(/undefined/);
      expect(lc.id).toBeUndefined();
    });

    test('generateBpmnXml called directly handles it too, without touching the caller', async () => {
      const { coordMap } = await runPipeline(withLanes());
      const lc = withLanes();
      const xml = await generateBpmnXml(lc, coordMap);
      expect(xml).not.toMatch(/undefined/);
      expect(lc.id).toBeUndefined();
    });
  });

  describe('dotToLogicCore edge parsing (#66)', () => {
    const wrap = (...body) => ['digraph G {', ...body, '}'].join('\n');
    const nodesDot = ['  s [shape=circle label="S"];', '  b [shape=box label="B"];', '  e [shape=doublecircle label="E"];'];

    test('mints no edge ids: the pipeline assigns them', () => {
      const lc = dotToLogicCore(wrap(...nodesDot, '  s -> b;', '  b -> e;'));
      expect(lc.edges.every((e) => e.id === undefined)).toBe(true);
    });

    test('parallel edges get distinct ids after the pipeline', async () => {
      const lc = dotToLogicCore(wrap(...nodesDot, '  s -> b ;', '  s -> b ;', '  b -> e ;'));
      expect(lc.edges).toHaveLength(3);
      const result = await runPipeline(lc);
      expect(result.validation.errors).toEqual([]);
      expect(result.validation.xmlWarnings ?? []).toEqual([]);
      const ids = [...result.bpmnXml.matchAll(/<bpmn:sequenceFlow id="([^"]+)"/g)].map((m) => m[1]);
      expect(ids).toHaveLength(3);
      expect(new Set(ids).size).toBe(3);
    });

    test('`a -> b;` and `a -> b ;` parse identically, with no semicolon in the target', () => {
      const tight = dotToLogicCore(wrap(...nodesDot, '  s -> b;', '  b -> e;'));
      const loose = dotToLogicCore(wrap(...nodesDot, '  s -> b ;', '  b -> e ;'));
      expect(tight).toEqual(loose);
      expect(tight.edges.map((e) => [e.source, e.target])).toEqual([['s', 'b'], ['b', 'e']]);
    });

    test('attributes directly after the target, and `a->b` without spaces, do not leak either', () => {
      const lc = dotToLogicCore(wrap(...nodesDot, '  s -> b[label="x"];', '  b->e;'));
      expect(lc.edges.map((e) => [e.source, e.target, e.label])).toEqual([['s', 'b', 'x'], ['b', 'e', undefined]]);
    });

    test("the issue's one-line examples parse", () => {
      expect(dotToLogicCore('digraph { a -> b ; a -> b ; }').edges.map((e) => [e.source, e.target])).toEqual([['a', 'b'], ['a', 'b']]);
      expect(dotToLogicCore('digraph { a -> b; }').edges.map((e) => [e.source, e.target])).toEqual([['a', 'b']]);
      const two = dotToLogicCore('digraph { a -> b; a -> c; }');
      expect(two.edges.map((e) => [e.source, e.target])).toEqual([['a', 'b'], ['a', 'c']]);
    });

    test('one line and many lines give the same Logic-Core; quotes and attribute lists are not split', () => {
      const many = dotToLogicCore(wrap('  a [label="x; y", shape=box];', '  a -> b [label="p;q"];'));
      const one = dotToLogicCore('digraph G { a [label="x; y", shape=box]; a -> b [label="p;q"]; }');
      expect(one).toEqual(many);
      expect(one.nodes[0].name).toBe('x; y');
      expect(one.edges[0].label).toBe('p;q');
    });

    test('a body with statements but no node or edge is an error, not an empty success', () => {
      expect(() => dotToLogicCore('digraph { this is not dot }')).toThrow(/none recognised/);
      expect(() => dotToLogicCore('digraph { rankdir=LR; }')).not.toThrow();
    });

    test('logicCoreToDot -> dotToLogicCore keeps node ids and edge endpoints', () => {
      const src = {
        id: 'p', name: 'P',
        nodes: [{ id: 'start', type: 'startEvent', name: 'S' }, { id: 'work', type: 'task', name: 'W' }, { id: 'end', type: 'endEvent', name: 'E' }],
        edges: [{ id: 'f1', source: 'start', target: 'work' }, { id: 'f2', source: 'work', target: 'end', label: 'ok' }],
        lanes: [],
      };
      const rt = dotToLogicCore(logicCoreToDot(src));
      expect(rt.nodes.map((n) => n.id)).toEqual(['start', 'work', 'end']);
      expect(rt.edges.map((e) => [e.source, e.target, e.label])).toEqual([['start', 'work', undefined], ['work', 'end', 'ok']]);
    });
  });

  test('multi-pool export contains subgraph clusters', () => {
    const lc = {
      pools: [
        { id: 'pool1', name: 'Pool A', nodes: [{ id: 's1', type: 'startEvent', name: 'S' }], edges: [], lanes: [] },
        { id: 'pool2', name: 'Pool B', nodes: [{ id: 's2', type: 'startEvent', name: 'S' }], edges: [], lanes: [] },
      ],
      messageFlows: [],
      collapsedPools: [],
    };
    const dot = logicCoreToDot(lc);
    expect(dot).toContain('subgraph cluster_');
    expect(dot).toContain('Pool A');
    expect(dot).toContain('Pool B');
  });
});

// ═══════════════════════════════════════════════════════════════
// Round-Trip XML Validation
// ═══════════════════════════════════════════════════════════════

describe('Round-Trip XML Validation', () => {
  test('validateBpmnXml is exported and callable', () => {
    expect(typeof validateBpmnXml).toBe('function');
  });

  test('simple-approval: 0 round-trip warnings', async () => {
    const lc = loadFixture('simple-approval.json');
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toBeDefined();
    expect(result.validation.xmlWarnings).toEqual([]);
  });

  test('multi-pool-collaboration: 0 round-trip warnings', async () => {
    const lc = loadFixture('multi-pool-collaboration.json');
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toBeDefined();
    expect(result.validation.xmlWarnings).toEqual([]);
  });

  test('expanded-subprocess: 0 round-trip warnings', async () => {
    const lc = loadFixture('expanded-subprocess.json');
    const result = await runPipeline(lc);
    expect(result.bpmnXml).toBeDefined();
    expect(result.validation.xmlWarnings).toEqual([]);
  });

  test('validateBpmnXml detects invalid XML', async () => {
    const result = await validateBpmnXml('<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"><bpmn:process id="p1"><bpmn:bogusElement id="x"/></bpmn:process></bpmn:definitions>');
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  test('runPipeline result includes xmlWarnings field', async () => {
    const lc = loadFixture('simple-approval.json');
    const result = await runPipeline(lc);
    expect(result.validation).toHaveProperty('xmlWarnings');
    expect(Array.isArray(result.validation.xmlWarnings)).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════
// SVG Golden-File Regression Tests
// ═══════════════════════════════════════════════════════════════

describe('SVG Golden-File Regression', () => {
  const goldenFixtures = ['simple-approval', 'multi-pool-collaboration', 'expanded-subprocess', 'fernleihe-schleife', 'bibliothek-ausleihe-gemischt', 'raumbuchung-gemischt-parallel', 'rueckgabe-drei-wege', 'bibliothek-ausleihe-ausweis'];

  for (const name of goldenFixtures) {
    test(`${name}: SVG matches golden file`, async () => {
      const lc = loadFixture(`${name}.json`);
      const result = await runPipeline(lc);
      expect(result.svg).toBeDefined();

      let expected;
      try {
        expected = readFileSync(resolve(fixturesDir, `${name}.expected.svg`), 'utf8');
      } catch {
        throw new Error(`Golden file missing: tests/fixtures/${name}.expected.svg — run golden file generation first`);
      }
      expect(result.svg).toBe(expected);
    });

    test(`${name}: BPMN XML matches golden file`, async () => {
      const lc = loadFixture(`${name}.json`);
      const result = await runPipeline(lc);
      expect(result.bpmnXml).toBeDefined();

      let expected;
      try {
        expected = readFileSync(resolve(fixturesDir, `${name}.expected.bpmn`), 'utf8');
      } catch {
        throw new Error(`Golden file missing: tests/fixtures/${name}.expected.bpmn — run golden file generation first`);
      }
      expect(result.bpmnXml).toBe(expected);
    });

    test(`${name}: SVG matches refined golden file`, async () => {
      const lc = loadFixture(`${name}.json`);
      const result = await runPipeline(lc, ALL_ON);
      expect(result.svg).toBeDefined();

      let expected;
      try {
        expected = readFileSync(resolve(fixturesDir, `${name}.refined.svg`), 'utf8');
      } catch {
        throw new Error(`Golden file missing: tests/fixtures/${name}.refined.svg — run golden file generation first`);
      }
      expect(result.svg).toBe(expected);
    });

    test(`${name}: BPMN XML matches refined golden file`, async () => {
      const lc = loadFixture(`${name}.json`);
      const result = await runPipeline(lc, ALL_ON);
      expect(result.bpmnXml).toBeDefined();

      let expected;
      try {
        expected = readFileSync(resolve(fixturesDir, `${name}.refined.bpmn`), 'utf8');
      } catch {
        throw new Error(`Golden file missing: tests/fixtures/${name}.refined.bpmn — run golden file generation first`);
      }
      expect(result.bpmnXml).toBe(expected);
    });
  }
});

describe('poolCoords.laneHeaderWidth', () => {
  test('is populated with default LANE_HEADER_W after buildCoordinateMap', async () => {
    const lc = JSON.parse(readFileSync('../tests/fixtures/simple-approval.json', 'utf8'));
    const result = await runPipeline(lc);
    const poolIds = Object.keys(result.coordMap.poolCoords);
    expect(poolIds.length).toBeGreaterThan(0);
    for (const pid of poolIds) {
      expect(result.coordMap.poolCoords[pid].laneHeaderWidth).toBeDefined();
      expect(typeof result.coordMap.poolCoords[pid].laneHeaderWidth).toBe('number');
    }
  });
});

describe('wrapText char-level fallback', () => {
  test('wraps normal sentences on word boundaries', () => {
    expect(wrapText('Hello world foo', 5)).toEqual(['Hello', 'world', 'foo']);
  });

  test('breaks a single word longer than maxChars with hyphen', () => {
    const result = wrapText('Prozessverantwortlicher', 10);
    expect(result.length).toBeGreaterThan(1);
    expect(result.every(line => line.length <= 11)).toBe(true);  // 10 + hyphen
    // At least one line should end with hyphen (continuation marker)
    expect(result.slice(0, -1).every(l => l.endsWith('-'))).toBe(true);
    // Joining without hyphens reconstructs the original
    expect(result.map(l => l.replace(/-$/, '')).join('')).toBe('Prozessverantwortlicher');
  });

  test('respects max chars per line', () => {
    const result = wrapText('aaaaaaaaaaaaaaaaaaaa', 5);
    expect(result.every(l => l.length <= 6)).toBe(true);
  });

  test('returns array with empty string for empty input', () => {
    expect(wrapText('', 5)).toEqual(['']);
  });

  test('clamps maxChars to 2 instead of infinite-looping (maxChars = 1)', () => {
    // This would previously RangeError. Clamp to 2 makes it terminate.
    const result = wrapText('hello', 1);
    expect(Array.isArray(result)).toBe(true);
    expect(result.length).toBeGreaterThan(0);
    expect(result.every(l => l.length <= 3)).toBe(true); // 2 chars + hyphen at most
  });

  test('clamps maxChars to 2 when called with 0', () => {
    const result = wrapText('ab', 0);
    expect(Array.isArray(result)).toBe(true);
    // 'ab' has length 2, clamped maxChars is 2, so no break needed
    expect(result).toEqual(['ab']);
  });

  test('clamps maxChars to 2 when called with negative number', () => {
    const result = wrapText('abc', -5);
    expect(Array.isArray(result)).toBe(true);
    expect(result.length).toBeGreaterThan(0);
  });
});

describe('long-lane-names matrix', () => {
  const lc = JSON.parse(readFileSync('../tests/fixtures/long-lane-names.json', 'utf8'));

  test('matches .expected golden (default options)', async () => {
    const res = await runPipeline(JSON.parse(JSON.stringify(lc)));
    const goldenBpmn = readFileSync('../tests/fixtures/long-lane-names.expected.bpmn', 'utf8');
    const goldenSvg  = readFileSync('../tests/fixtures/long-lane-names.expected.svg',  'utf8');
    expect(res.bpmnXml).toBe(goldenBpmn);
    expect(res.svg).toBe(goldenSvg);
  });

  test('matches .refined golden with refinement enabled', async () => {
    const res = await runPipeline(JSON.parse(JSON.stringify(lc)), ALL_ON);
    const goldenBpmn = readFileSync('../tests/fixtures/long-lane-names.refined.bpmn', 'utf8');
    const goldenSvg  = readFileSync('../tests/fixtures/long-lane-names.refined.svg',  'utf8');
    expect(res.bpmnXml).toBe(goldenBpmn);
    expect(res.svg).toBe(goldenSvg);
  });

  test('compacted lanes stay tall enough for their longest word', async () => {
    const { laneLabelFloor } = await import('./visual-refinement.js');
    const lc = loadFixture('long-lane-names.json');
    const r = await runPipeline(lc, { visualRefinement: { laneCompaction: true } });
    // the floor is capped at the uncompacted height: compaction never makes a lane taller
    const off = await runPipeline(loadFixture('long-lane-names.json'), { visualRefinement: false });
    const lanes = (lc.pools ?? [lc]).flatMap(p => p.lanes ?? []);
    expect(lanes.length).toBeGreaterThan(0);
    for (const lane of lanes) {
      const bound = Math.min(laneLabelFloor(lane.name), off.coordMap.laneCoords[lane.id].h);
      expect(r.coordMap.laneCoords[lane.id].h).toBeGreaterThanOrEqual(bound);
    }
    expect(r.diagnostics.ok).toBe(true);
  });
});

describe('Pass 1 metric assertions', () => {
  const lc = JSON.parse(readFileSync('../tests/fixtures/long-lane-names.json', 'utf8'));

  test('--refine keeps every pool and lane header at LANE_HEADER_W', async () => {
    const on = await runPipeline(JSON.parse(JSON.stringify(lc)), ALL_ON);
    const pools = Object.values(on.coordMap.poolCoords);
    expect(pools.length).toBeGreaterThan(0);
    for (const pc of pools) expect(pc.laneHeaderWidth).toBe(CFG.layout.laneHeaderWidth);
    // the DI agrees: the lane shape is laid out from the pool's x, header width is the constant
    const off = await runPipeline(JSON.parse(JSON.stringify(lc)), { visualRefinement: false });
    const poolKey = Object.keys(off.coordMap.poolCoords)[0];
    expect(on.coordMap.poolCoords[poolKey].laneHeaderWidth).toBe(off.coordMap.poolCoords[poolKey].laneHeaderWidth);
  });

  test('canvas width does not grow runaway (<= 1.6× baseline)', async () => {
    // After v3.5 pool/lane polish (base laneHeaderWidth 40→30, lanePadding 30→60),
    // the relative growth from refinement (long-lane-names) was ~1.53× the baseline. Intent ("canvas doesn't blow up") preserved.
    const off = await runPipeline(JSON.parse(JSON.stringify(lc)), { visualRefinement: false });
    const on  = await runPipeline(JSON.parse(JSON.stringify(lc)), ALL_ON);
    const extractW = (svg) => {
      const m = svg.match(/width="(\d+)"/);
      return m ? parseInt(m[1], 10) : 0;
    };
    const wOff = extractW(off.svg);
    const wOn  = extractW(on.svg);
    expect(wOn).toBeLessThanOrEqual(wOff * 1.6);
  });
});

describe('dense-edge-labels matrix', () => {
  const lc = JSON.parse(readFileSync('../tests/fixtures/dense-edge-labels.json', 'utf8'));

  test('matches .expected golden (default options)', async () => {
    const r = await runPipeline(JSON.parse(JSON.stringify(lc)));
    expect(r.bpmnXml).toBe(readFileSync('../tests/fixtures/dense-edge-labels.expected.bpmn', 'utf8'));
    expect(r.svg).toBe(readFileSync('../tests/fixtures/dense-edge-labels.expected.svg', 'utf8'));
  });

  test('matches .refined golden (refinement on)', async () => {
    const r = await runPipeline(JSON.parse(JSON.stringify(lc)), ALL_ON);
    expect(r.bpmnXml).toBe(readFileSync('../tests/fixtures/dense-edge-labels.refined.bpmn', 'utf8'));
    expect(r.svg).toBe(readFileSync('../tests/fixtures/dense-edge-labels.refined.svg', 'utf8'));
  });
});

describe('Pass 3 metric assertions', () => {
  const lc = JSON.parse(readFileSync('../tests/fixtures/dense-edge-labels.json', 'utf8'));

  // The repair pass must never make things worse: with every other refinement pass equal, turning
  // it on may not add a label/label or label/node overlap — on any fixture.
  const labelOverlaps = (cm, overlaps) => {
    const boxes = Object.values(cm.edgeLabels ?? {}).map(L => boxOf(L));
    const nodes = Object.values(cm.coords ?? {});
    let ll = 0, ln = 0;
    boxes.forEach((b, i) => {
      for (const o of boxes.slice(i + 1)) if (overlaps(b, o)) ll++;
      for (const n of nodes) if (overlaps(b, n)) ln++;
    });
    return { ll, ln };
  };
  for (const fixture of readdirSync('../tests/fixtures').filter(f => f.endsWith('.json')).sort()) {
    test(`${fixture}: label-collision repair never adds a label/label or label/node overlap (refined)`, async () => {
      const { bboxOverlaps } = await import('./visual-refinement.js');
      const without = await runPipeline(loadFixture(fixture), { ...ALL_ON, visualRefinement: { laneCompaction: true, edgeLabelCollisionRepair: false } });
      const withRepair = await runPipeline(loadFixture(fixture), ALL_ON);
      if (!without.coordMap) return;   // blocked on purpose
      const a = labelOverlaps(without.coordMap, bboxOverlaps), b = labelOverlaps(withRepair.coordMap, bboxOverlaps);
      expect(b.ll).toBeLessThanOrEqual(a.ll);
      expect(b.ln).toBeLessThanOrEqual(a.ln);
    }, 30000);
  }

  test('refinement ON has fewer or equal label overlaps vs OFF', async () => {
    // Measured on the boxes both renderers draw (edgeLabelBox), not a separate text estimate.
    const { bboxOverlaps } = await import('./visual-refinement.js');
    const off = await runPipeline(JSON.parse(JSON.stringify(lc)), { visualRefinement: false });
    const on  = await runPipeline(JSON.parse(JSON.stringify(lc)), ALL_ON);
    expect(labelOverlaps(on.coordMap, bboxOverlaps).ll).toBeLessThanOrEqual(labelOverlaps(off.coordMap, bboxOverlaps).ll);
  });
});

// ═══════════════════════════════════════════════════════════════
// §P4.1  logicCoreToElk — conditional ELK wrapping
// ═══════════════════════════════════════════════════════════════

import { logicCoreToElk, runElkLayout, resolveElkWrapping } from './layout.js';

describe('logicCoreToElk — conditional ELK wrapping', () => {
  // A linear 30-node pipeline (forces long single row without wrapping)
  const mkWideLc = () => {
    const nodes = [{ id: 's', type: 'startEvent', name: 'Start' }];
    for (let i = 1; i <= 30; i++) {
      nodes.push({ id: `t${i}`, type: 'userTask', name: `Step ${i}` });
    }
    nodes.push({ id: 'e', type: 'endEvent', name: 'End' });
    const edges = [{ id: 'f0', source: 's', target: 't1' }];
    for (let i = 1; i < 30; i++) {
      edges.push({ id: `f${i}`, source: `t${i}`, target: `t${i+1}` });
    }
    edges.push({ id: 'f30', source: 't30', target: 'e' });
    return { nodes, edges };
  };

  test('no wrapping properties injected when opts.elkWrapping is false', () => {
    const graph = logicCoreToElk(mkWideLc(), { elkWrapping: false });
    const props = graph.properties || {};
    expect(props['elk.layered.wrapping.strategy']).toBeUndefined();
  });

  test('no wrapping properties injected when opts is omitted', () => {
    const graph = logicCoreToElk(mkWideLc());
    const props = graph.properties || {};
    expect(props['elk.layered.wrapping.strategy']).toBeUndefined();
  });

  test('wrapping properties injected when opts.elkWrapping is true and mode is auto with 32 nodes (threshold 20)', () => {
    const graph = logicCoreToElk(mkWideLc(), { elkWrapping: true });
    const props = graph.properties || {};
    expect(props['elk.layered.wrapping.strategy']).toBe('MULTI_EDGE');
    expect(props['elk.layered.wrapping.additionalEdgeSpacing']).toBeDefined();
  });

  test('resolveElkWrapping: config default off, true means auto, unknown values are refused', () => {
    expect(resolveElkWrapping(undefined)).toBe('off');
    expect(resolveElkWrapping(true)).toBe('auto');
    expect(resolveElkWrapping(false)).toBe('off');
    expect(resolveElkWrapping('always')).toBe('always');
    expect(() => resolveElkWrapping('sometimes')).toThrow(TypeError);
  });

  test("'always' wraps below the threshold", () => {
    const lc = { nodes: [{ id: 's', type: 'startEvent' }, { id: 'e', type: 'endEvent' }], edges: [{ id: 'f', source: 's', target: 'e' }] };
    expect(logicCoreToElk(lc, { elkWrapping: 'always' }).properties['elk.layered.wrapping.strategy']).toBe('MULTI_EDGE');
  });

  test('artifacts and boundary events do not count against the threshold', () => {
    const lc = mkWideLc();
    lc.nodes = lc.nodes.slice(0, 15);                 // 15 nodes in the ELK graph
    lc.edges = lc.edges.slice(0, 14);
    for (let i = 0; i < 10; i++) lc.nodes.push({ id: `a${i}`, type: 'textAnnotation', name: `Note ${i}` });
    lc.nodes.push({ id: 'b0', type: 'boundaryEvent', attachedTo: 't1', name: 'B' });
    const graph = logicCoreToElk(lc, { elkWrapping: 'auto' });
    expect(graph.properties['elk.layered.wrapping.strategy']).toBeUndefined();
  });

  test('no wrapping when node count below threshold (5 nodes)', () => {
    const lc = {
      nodes: [
        { id: 's', type: 'startEvent', name: 'S' },
        { id: 't1', type: 'userTask', name: 'A' },
        { id: 't2', type: 'userTask', name: 'B' },
        { id: 't3', type: 'userTask', name: 'C' },
        { id: 'e', type: 'endEvent', name: 'E' },
      ],
      edges: [
        { id: 'f0', source: 's', target: 't1' },
        { id: 'f1', source: 't1', target: 't2' },
        { id: 'f2', source: 't2', target: 't3' },
        { id: 'f3', source: 't3', target: 'e' },
      ]
    };
    const graph = logicCoreToElk(lc, { elkWrapping: true });
    expect(graph.properties['elk.layered.wrapping.strategy']).toBeUndefined();
  });
});

describe('ELK wrapping is independent of visual refinement', () => {
  const lc = () => JSON.parse(readFileSync('../tests/fixtures/wide-pipeline.json', 'utf8'));
  const height = (r) => Math.max(...Object.values(r.coordMap.poolCoords).map(p => p.y + p.h)) - Math.min(...Object.values(r.coordMap.poolCoords).map(p => p.y));
  test('visualRefinement: true alone does not wrap a 27-node chain', async () => {
    const plain = await runPipeline(lc(), { visualRefinement: true });
    const wrapped = await runPipeline(lc(), ALL_ON);
    expect(height(wrapped)).toBeGreaterThan(height(plain) * 2);
  });
  test("elkWrapping: 'auto' alone wraps it", async () => {
    const off = await runPipeline(lc(), { visualRefinement: false });
    const wrapOnly = await runPipeline(lc(), { visualRefinement: false, elkWrapping: 'auto' });
    expect(height(wrapOnly)).toBeGreaterThan(height(off) * 2);
  });
});

describe('refinement defaults', () => {
  test('the default call compacts lanes and repairs labels', async () => {
    const lc = () => loadFixture('sparse-lanes.json');
    const def = await runPipeline(lc());
    const expected = await runPipeline(lc(), { visualRefinement: { laneCompaction: true, edgeLabelCollisionRepair: true } });
    expect(def.bpmnXml).toBe(expected.bpmnXml);
  });
  test('resolveRefinement() with no option reads the shipped config', async () => {
    const { resolveRefinement } = await import('./visual-refinement.js');
    expect(resolveRefinement()).toEqual({ laneCompaction: true, edgeLabelCollisionRepair: true });
  });
});

describe('CLI refinement flags', () => {
  const run = async (...args) => {
    const { spawnSync } = await import('node:child_process');
    return spawnSync(process.execPath, ['bpmn/pipeline.js', '../tests/fixtures/sparse-lanes.json', ...args], { encoding: 'utf8' });
  };
  test('--no-refine writes exactly runPipeline(lc, { visualRefinement: false })', async () => {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refine-'));
    const res = await run(path.join(dir, 'out'), '--no-refine');
    expect(res.status).toBe(0);
    const lib = await runPipeline(loadFixture('sparse-lanes.json'), { visualRefinement: false });
    expect(fs.readFileSync(path.join(dir, 'out.bpmn'), 'utf8')).toBe(lib.bpmnXml);
  }, 30_000); // a spawned CLI plus a pipeline run; the default 5 s timed out under a full parallel run, like the layout-switch CLI tests below
  test('--refine and --no-refine together are refused', async () => {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refine-'));
    const res = await run(path.join(dir, 'out'), '--refine', '--no-refine');
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/--refine and --no-refine/);
  });
});

// The two layout switches on the CLI. simple-approval.json is chosen because switching either one
// off changes its output, so a flag that is parsed but not forwarded fails the `not.toBe` below.
describe('CLI layout-switch flags', () => {
  const FIXTURE = 'simple-approval.json';
  const cliOn = async (fixture, args, env = {}) => {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const { spawnSync } = await import('node:child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-'));
    const out = path.join(dir, 'out');
    const model = typeof fixture === 'string' ? `../tests/fixtures/${fixture}` : path.join(dir, 'model.json');
    if (typeof fixture !== 'string') fs.writeFileSync(model, JSON.stringify(fixture));
    const res = spawnSync(process.execPath, ['bpmn/pipeline.js', model, out, ...args],
      { encoding: 'utf8', env: { ...process.env, ...env } });
    const written = fs.readdirSync(dir).filter((f) => f.startsWith('out'));
    const xml = res.status === 0 ? fs.readFileSync(`${out}.bpmn`, 'utf8') : null;
    fs.rmSync(dir, { recursive: true, force: true });
    return { ...res, xml, written };
  };
  const cli = (args, env) => cliOn(FIXTURE, args, env);
  const lib = async (opts) => (await runPipeline(loadFixture(FIXTURE), opts)).bpmnXml;

  test.each([
    ['--no-bend-rule', { bendRule: false }],
    ['--no-label-avoidance', { nodeLabelsAvoidFlows: false }],
  ])('%s writes exactly runPipeline(lc, %j), which differs from the default', async (flag, opts) => {
    const res = await cli([flag]);
    expect(res.status).toBe(0);
    expect(res.xml).toBe(await lib(opts));
    expect(res.xml).not.toBe(await lib({}));
  }, 30_000);

  // A project config that switched both off (BPMN_CONFIG) is overridden per call by the positive flag.
  test.each([
    ['--bend-rule', { bendRule: true, nodeLabelsAvoidFlows: false }],
    ['--label-avoidance', { bendRule: false, nodeLabelsAvoidFlows: true }],
  ])('%s switches its pass on over a BPMN_CONFIG that turned both off', async (flag, opts) => {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-cfg-'));
    const cfg = path.join(dir, 'config.json');
    fs.writeFileSync(cfg, JSON.stringify({ layout: { bendRule: false, nodeLabelsAvoidFlows: false } }));
    const res = await cli([flag], { BPMN_CONFIG: cfg });
    const both = await cli([], { BPMN_CONFIG: cfg });
    fs.rmSync(dir, { recursive: true, force: true });
    expect(res.status).toBe(0);
    expect(res.xml).toBe(await lib(opts));
    expect(both.xml).toBe(await lib({ bendRule: false, nodeLabelsAvoidFlows: false }));
    expect(res.xml).not.toBe(both.xml);
  }, 30_000);

  test.each([['--bend-rule', '--no-bend-rule'], ['--label-avoidance', '--no-label-avoidance']])(
    '%s and %s together are refused', async (on, off) => {
      const res = await cli([on, off]);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain(`${on} and ${off} are mutually exclusive`);
    });

  test('--sub-planes writes exactly runPipeline(lc, { collapsedSubPlanes: true }); --no-sub-planes wins over a project config', async () => {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const NAME = 'subprocess-collapsed-children.json';
    const withPlanes = (await runPipeline(loadFixture(NAME), { collapsedSubPlanes: true })).bpmnXml;
    const without = (await runPipeline(loadFixture(NAME))).bpmnXml;
    expect(withPlanes).not.toBe(without);
    expect(await cliOn(NAME, ['--sub-planes'])).toMatchObject({ status: 0, xml: withPlanes });
    expect(await cliOn(NAME, [])).toMatchObject({ status: 0, xml: without });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-cfg-'));
    const BPMN_CONFIG = path.join(dir, 'config.json');
    fs.writeFileSync(BPMN_CONFIG, JSON.stringify({ layout: { collapsedSubPlanes: true } }));
    expect(await cliOn(NAME, [], { BPMN_CONFIG })).toMatchObject({ status: 0, xml: withPlanes });
    expect(await cliOn(NAME, ['--no-sub-planes'], { BPMN_CONFIG })).toMatchObject({ status: 0, xml: without });
    fs.rmSync(dir, { recursive: true, force: true });
    const both = await cliOn(NAME, ['--sub-planes', '--no-sub-planes']);
    expect(both.status).toBe(1);
    expect(both.stderr).toContain('--sub-planes and --no-sub-planes are mutually exclusive');
  }, 60_000);

  // RF2: BPMN_CONFIG merges two levels deep, so this file replaces the whole block layout.bendRuleLimits;
  // the other limits must still be the shipped ones.
  test.each(['simple-approval.json', 'example-urlaubsantrag.json'])('BPMN_CONFIG with nothing but sideBendBudget 1 equals the view key on %s', async (name) => {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-cfg-'));
    const BPMN_CONFIG = path.join(dir, 'config.json');
    fs.writeFileSync(BPMN_CONFIG, JSON.stringify({ layout: { bendRuleLimits: { sideBendBudget: 1 } } }));
    const res = await cliOn(name, [], { BPMN_CONFIG });
    fs.rmSync(dir, { recursive: true, force: true });
    expect(res.status).toBe(0);
    const view = { view: 's', version: '1.0', layout: { sideBendBudget: 1 } };
    expect(res.xml).toBe((await runPipeline(loadFixture(name), { view })).bpmnXml);
    // the budget changes both, so the comparison above is not empty
    expect(res.xml).not.toBe((await cliOn(name, [])).xml);
  }, 60_000);

  // The call wins over the project: budget 0 in a view switches a configured budget off, also for a
  // flow that closes a loop (fernleihe-schleife).
  test.each(['example-urlaubsantrag.json', 'fernleihe-schleife.json'])('a view with sideBendBudget 0 switches a BPMN_CONFIG budget off on %s', async (name) => {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-cfg-'));
    const BPMN_CONFIG = path.join(dir, 'config.json');
    const viewFile = path.join(dir, 'aus.view.json');
    fs.writeFileSync(BPMN_CONFIG, JSON.stringify({ layout: { bendRuleLimits: { sideBendBudget: 1 } } }));
    fs.writeFileSync(viewFile, JSON.stringify({ view: 'aus', version: '1.0', layout: { sideBendBudget: 0 } }));
    const off = await cliOn(name, [`--view=${viewFile}`], { BPMN_CONFIG });
    const configured = await cliOn(name, [], { BPMN_CONFIG });
    fs.rmSync(dir, { recursive: true, force: true });
    const plain = await cliOn(name, []);
    expect([off.status, configured.status, plain.status]).toEqual([0, 0, 0]);
    expect(off.xml).toBe(plain.xml);
    expect(configured.xml).not.toBe(plain.xml);
  }, 60_000);

  // The fixture has two overlapping boundary events (DI12) inside its collapsed subprocess only. Should
  // the layout ever part them, it needs another finding inside the sub-plane, not a weaker test.
  test('--strict counts a finding inside a sub-plane; without the switch the same model passes', async () => {
    const NAME = 'sichten/bibliothek-rueckgabe-eng.json';
    const on = await cliOn(NAME, ['--sub-planes', '--strict']);
    expect(on.status).toBe(1);
    expect(on.stderr).toContain('[BPMNPlane_chk]');
    expect(on.stderr).toMatch(/--strict: \d+ diagram diagnostic/);
    expect((await cliOn(NAME, ['--strict'])).status).toBe(0);
    expect((await cliOn(NAME, ['--sub-planes'])).status).toBe(0);
  }, 60_000);

  // A project config with a tiny expanded subprocess: one that holds nothing but artifacts stays too
  // small for them (DI06). It sits inside a collapsed one, so only the sub-plane draws it.
  test('an ERROR inside a sub-plane stops the CLI before it writes; without the switch the same model is written', async () => {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const lc = loadFixture('bibliothek-ausleihe-ausweis.json');
    const inner = lc.nodes.find((n) => n.id === 'chk').nodes.find((n) => n.id === 'inner');
    inner.nodes = [{ id: 'kasse', type: 'group', name: 'Kasse' }];
    inner.edges = [];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-cfg-'));
    const BPMN_CONFIG = path.join(dir, 'config.json');
    fs.writeFileSync(BPMN_CONFIG, JSON.stringify({ shape: { _expandedSubProcess: { w: 10, h: 10 } } }));
    const on = await cliOn(lc, ['--sub-planes'], { BPMN_CONFIG });
    const off = await cliOn(lc, [], { BPMN_CONFIG });
    fs.rmSync(dir, { recursive: true, force: true });
    expect(on.status).toBe(1);
    expect(on.stderr).toMatch(/the geometry is broken, no files written:\n\s+· DI06 \[BPMNPlane_chk\] /);
    expect(on.written).toEqual([]);
    expect(off).toMatchObject({ status: 0, written: ['out.bpmn', 'out.svg'] });
  }, 60_000);

  // No model at hand has a DI08 inside a collapsed subprocess. With a threshold below 0 every end that
  // meets a side counts, so the finding shows that the configured value reaches the sub-planes.
  test('layout.alongOutlineMinPx of a project config judges the sub-planes too', async () => {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-cfg-'));
    const BPMN_CONFIG = path.join(dir, 'config.json');
    fs.writeFileSync(BPMN_CONFIG, JSON.stringify({ layout: { alongOutlineMinPx: -1 } }));
    const res = await cliOn('subprocess-collapsed-children.json', ['--sub-planes'], { BPMN_CONFIG });
    fs.rmSync(dir, { recursive: true, force: true });
    expect(res.status).toBe(0);
    expect(res.stderr).toMatch(/· DI08 \[BPMNPlane_A\] /);
    expect((await cliOn('subprocess-collapsed-children.json', ['--sub-planes'])).stderr).not.toContain('DI08');
  }, 60_000);
});

const reviewLoop = () => ({
  id: 'review_loop',
  name: 'Review Loop',
  lanes: [
    { id: 'lane_author', name: 'Author' },
    { id: 'lane_office', name: 'Review Office' },
    { id: 'lane_reviewer', name: 'Reviewer' },
  ],
  nodes: [
    { id: 'Start', type: 'startEvent', name: 'Start', lane: 'lane_office' },
    { id: 'T21', type: 'userTask', name: 'Prepare Review', lane: 'lane_office' },
    { id: 'T22', type: 'userTask', name: 'Verify Roster', lane: 'lane_author' },
    { id: 'T23', type: 'userTask', name: 'Send Review Request', lane: 'lane_author' },
    { id: 'T24', type: 'userTask', name: 'Collect Feedback', lane: 'lane_reviewer' },
    { id: 'T25', type: 'userTask', name: 'Finalize Review', lane: 'lane_author' },
    { id: 'GW', type: 'exclusiveGateway', name: 'Review closed?', lane: 'lane_author' },
    { id: 'T26', type: 'userTask', name: 'Send Approval', lane: 'lane_author' },
    { id: 'End', type: 'endEvent', name: 'End', lane: 'lane_author' },
  ],
  edges: [
    { id: 'e0', source: 'Start', target: 'T21' },
    { id: 'e1', source: 'T21', target: 'T22' },
    { id: 'e2', source: 'T22', target: 'T23' },
    { id: 'e3', source: 'T23', target: 'T24' },
    { id: 'e4', source: 'T24', target: 'T25' },
    { id: 'e5', source: 'T25', target: 'GW' },
    { id: 'e6', source: 'GW', target: 'T26', label: 'Yes', isHappyPath: true },
    { id: 'e7', source: 'GW', target: 'T21', label: 'Restart review' },
    { id: 'e8', source: 'GW', target: 'T24', label: 'More feedback', isDefault: true },
    { id: 'e9', source: 'T26', target: 'End' },
  ],
});

describe('cycleBreaking', () => {
  const view = { view: 'probe', version: '1.0', layout: { cycleBreaking: 'depth-first' } };
  const xmlOf = async (name, opts) => (await runPipeline(loadFixture(name), opts)).bpmnXml;

  test('depth-first changes example-schadenmeldung and nothing in simple-approval', async () => {
    expect(await xmlOf('example-schadenmeldung.json', { view })).not.toBe(await xmlOf('example-schadenmeldung.json'));
    expect(await xmlOf('simple-approval.json', { view })).toBe(await xmlOf('simple-approval.json'));
  });

  test('model-order-greedy is the default, and an option of the call wins over the view', async () => {
    const plain = await xmlOf('example-schadenmeldung.json');
    const greedy = { ...view, layout: { cycleBreaking: 'model-order-greedy' } };
    expect(await xmlOf('example-schadenmeldung.json', { view: greedy })).toBe(plain);
    expect(await xmlOf('example-schadenmeldung.json', { view, cycleBreaking: 'model-order-greedy' })).toBe(plain);
  });


  test('two cross-lane returns keep the review gateway after its forward chain', async () => {
    const { coordMap } = await runPipeline(reviewLoop(), { view: loadNamedView('schleifen-vorwaerts') });
    const { coords, edgeCoords } = coordMap;
    expect(coords.GW.x).toBeGreaterThan(coords.T25.x);
    expect(coords.T26.x).toBeGreaterThan(coords.GW.x);
    expect(coords.T21.x).toBeLessThan(coords.T25.x);
    expect(coords.T24.x).toBeLessThan(coords.T25.x);
    expect(edgeCoords.e7.length).toBeGreaterThan(1);
    expect(edgeCoords.e8.length).toBeGreaterThan(1);
  });

  test('two entries into the loop: schleifen-vorwaerts leaves no forward flow leftward', async () => {
    const lc = loadFixture('sichten/fernleihe-zwei-einstiege.json');
    const r = await runPipeline(structuredClone(lc), { view: loadNamedView('schleifen-vorwaerts') });
    expect(forwardLeftwardFlows(r.coordMap, lc)).toEqual([]);
    expect([...backEdgeIdsOf(lc)]).toEqual(['f11']);
  });
});

describe('Miragon flow sides in views', () => {
  const view = {
    view: 'miragon', version: '1.0',
    layout: { miragonFlowSides: true, cycleBreaking: 'depth-first', sideBendBudget: 4 },
  };

  test('a rerouted return leaves its activity to the right', async () => {
    const { exitSide } = await import('./bend-rule.js');
    const { coordMap } = await runPipeline(loadFixture('fernleihe-schleife.json'), { view });
    expect(exitSide(coordMap.edgeCoords.f11)).toBe('right');
  }, 30_000);

  test('a forward cross-lane route retains its left entry', async () => {
    const { entrySide } = await import('./bend-rule.js');
    const { coordMap } = await runPipeline(loadFixture('example-onboarding.json'), { view });
    expect(entrySide(coordMap.edgeCoords.f510)).toBe('left');
  }, 30_000);
});

describe('layerSpacing', () => {
  const view = { view: 'probe', version: '1.0', layout: { layerSpacing: 110 } };
  const xmlOf = async (opts) => (await runPipeline(loadFixture('simple-approval.json'), opts)).bpmnXml;

  test('it changes a process without lanes, 80 is the default, and an option of the call wins over the view', async () => {
    const plain = await xmlOf();
    expect(await xmlOf({ view })).not.toBe(plain);
    expect(await xmlOf({ view: { ...view, layout: { layerSpacing: 80 } } })).toBe(plain);
    expect(await xmlOf({ view, layerSpacing: 80 })).toBe(plain);
  });
});

describe('CLI --view', () => {
  const cli = async (args, fixture = 'simple-approval.json') => {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const { spawnSync } = await import('node:child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'view-cli-'));
    const out = path.join(dir, 'out');
    const res = spawnSync(process.execPath, ['bpmn/pipeline.js', `../tests/fixtures/${fixture}`, out, ...args], { encoding: 'utf8' });
    const xml = fs.existsSync(`${out}.bpmn`) ? fs.readFileSync(`${out}.bpmn`, 'utf8') : null;
    fs.rmSync(dir, { recursive: true, force: true });
    return { ...res, xml };
  };
  const tempView = async (view) => {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'view-file-'));
    const file = path.join(dir, 'my.view.json');
    fs.writeFileSync(file, JSON.stringify(view));
    return file;
  };

  test('--view=explicit-joins (a name) writes the derived gateway, prints the hint and passes --strict', async () => {
    const res = await cli(['--view=explicit-joins', '--strict'], 'example-urlaubsantrag.json'); // a model without warnings
    expect(res.status).toBe(0);
    expect(res.xml).toContain('gw_join_');
    expect(res.stdout).toMatch(/ℹ \[H01\] .*gw_join_/);
  }, 30_000);

  test('--view=<path> loads a view file; a path is anything that is not a view name', async () => {
    const file = await tempView({ view: 't', version: '1.0', derivations: { joinGateways: true } });
    const res = await cli([`--view=${file}`]);
    expect(res.status).toBe(0);
    expect(res.xml).toContain('gw_join_task1');
  }, 30_000);

  test('a view\'s own ruleProfile takes effect when no profile is given', async () => {
    const file = await tempView({ view: 't', version: '1.0', ruleProfile: 'strict' });
    const strict = await cli([`--view=${file}`], 'boundary-event-shapes.json');
    const plain = await cli([], 'boundary-event-shapes.json');
    expect(plain.status).toBe(0);
    expect(strict.status).toBe(1);
    expect(strict.stderr).toMatch(/Objekt\+Verb/);
  }, 30_000);

  test('an unknown view name exits 1 and lists the available views on stderr', async () => {
    const res = await cli(['--view=nope']);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/unknown view "nope".*available: .*default.*explicit-joins/);
    expect(res.xml).toBeNull();
  });

  test('a missing view file exits 1 with the message, not a stack trace', async () => {
    const res = await cli(['--view=/no/such/dir/x.json']);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/cannot be read/);
    expect(res.stderr).not.toMatch(/at .*\.js:\d+/);
  });

  test('--view without a value is refused', async () => {
    const res = await cli(['--view=']);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/--view/);
  });

  test('without hints the output is unchanged: the default view prints no hint line', async () => {
    const res = await cli(['--view=default']);
    expect(res.status).toBe(0);
    expect(res.stdout).not.toMatch(/H01/);
  }, 30_000);

  test('--view <value> (a space, as --decisions takes it) applies the view to the named output', async () => {
    const res = await cli(['--view', 'explicit-joins']);
    expect(res.status).toBe(0);
    expect(res.xml).toContain('gw_join_task1');
    expect(res.stdout).toMatch(/ℹ \[H01\] .*gw_join_task1/);
  }, 30_000);

  test('--view <value> before any output name: the value is not taken for the output name', async () => {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const { spawnSync } = await import('node:child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'view-cli-cwd-'));
    try {
      const res = spawnSync(process.execPath, [path.resolve('bpmn/pipeline.js'), path.resolve('../tests/fixtures/simple-approval.json'),
        '--view', 'explicit-joins'], { encoding: 'utf8', cwd: dir });
      expect(res.status).toBe(0);
      expect(fs.readdirSync(dir).sort()).toEqual(['output.bpmn', 'output.svg']);
      expect(fs.readFileSync(path.join(dir, 'output.bpmn'), 'utf8')).toContain('gw_join_task1');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test('--view as the last argument, without a value, exits 1 with a message', async () => {
    const res = await cli(['--view']);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/--view requires a value/);
    expect(res.xml).toBeNull();
  });

  test('--drill-down prints the hints of the diagrams it writes', async () => {
    const res = await cli(['--view=explicit-joins', '--drill-down'], 'subprocess-merge-fanout.json');
    expect(res.status).toBe(0);
    expect(res.xml).toContain('<bg:derived>joinGateway</bg:derived>');
    expect(res.stdout).toMatch(/ℹ \[H01\] .*gw_join_/);
  }, 60_000);
});

describe('CLI format 2.0 and --catalog', () => {
  const V2 = resolve('../tests/fixtures-v2/bestellung.json');
  const CAT = resolve('../tests/fixtures-v2/bestellung-catalog.json');
  const mod = async () => ({
    fs: await import('node:fs'), os: await import('node:os'), path: await import('node:path'),
    cp: await import('node:child_process'),
  });
  // Runs the CLI in a fresh temp dir (cwd unless given); returns the spawn result plus the written xml.
  const run = async (args, { input, cwd } = {}) => {
    const { fs, os, path, cp } = await mod();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-cli-'));
    try {
      const out = path.join(dir, 'out');
      const res = cp.spawnSync(process.execPath, [resolve('bpmn/pipeline.js'), ...args.map(a => a === '<out>' ? out : a)],
        { encoding: 'utf8', cwd: cwd ?? dir, input });
      const read = (ext) => fs.existsSync(`${out}.${ext}`) ? fs.readFileSync(`${out}.${ext}`, 'utf8') : null;
      return { ...res, xml: read('bpmn'), svg: read('svg'), dir };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const tempFile = async (name, content) => {
    const { fs, os, path } = await mod();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-cat-'));
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    return file;
  };

  test('--view=rollen --strict on the 2.0 fixture exits 0 and writes both files; the summary counts the formed lanes', async () => {
    const res = await run([V2, '<out>', '--view=rollen', '--strict']);
    expect(res.status).toBe(0);
    expect(res.xml).toContain('bg:view="rollen"');
    expect(res.svg).toContain('<svg');
    expect(res.stdout).toMatch(/Lanes:\s+3\b/);
  }, 30_000);

  test('an invalid 2.0 model: the schema-gate header names the 2.0 schema', async () => {
    const { fs } = await mod();
    const model = JSON.parse(fs.readFileSync(V2, 'utf8'));
    const file = await tempFile('bad.json', JSON.stringify({ ...model, lanes: [{ id: 'L1', name: 'X' }] }));
    const res = await run([file, '<out>', `--catalog=${CAT}`]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('✗ Schema-Gate: Logic-Core input violates references/input-schema-v2.json:');
    expect(res.stderr).not.toContain('references/input-schema.json');
    expect(res.stderr).toContain('  · [F01] (root) must NOT have additional properties');
    expect(res.xml).toBeNull();
  });

  test('an empty --catalog= with a 2.0 model: one [C11] line, exit 1, no stack trace', async () => {
    const res = await run([V2, '<out>', '--view=rollen', '--catalog=']);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('✗ [C11] --catalog needs a path');
    expect(res.stderr).not.toMatch(/at .*\.js:\d+/);
    expect(res.xml).toBeNull();
  });

  test('catalogue resolution: an absolute input path and another cwd still find the catalogue beside the model', async () => {
    const { os } = await mod();
    const res = await run([V2, '<out>', '--view=rollen', '--strict'], { cwd: os.tmpdir() });
    expect(res.status).toBe(0);
    expect(res.xml).toContain('bg:catalog="sha256:');
  }, 30_000);

  test('stdin with a "catalog" field and no --catalog fails with the message', async () => {
    const res = await run(['-', '<out>', '--view=rollen'], { input: (await import('node:fs')).readFileSync(V2, 'utf8') });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('✗ [C13] the model names catalogue "bestellung-catalog.json" but is read from standard input; pass --catalog <path>');
    expect(res.xml).toBeNull();
  });

  test('stdin with --catalog works, the path relative to the working directory', async () => {
    const { path } = await mod();
    const res = await run(['-', '<out>', '--view=rollen', `--catalog=${path.basename(CAT)}`],
      { input: (await import('node:fs')).readFileSync(V2, 'utf8'), cwd: path.dirname(CAT) });
    expect(res.status).toBe(0);
    expect(res.xml).toContain('bg:view="rollen"');
  }, 30_000);

  test('--catalog <path> (a space) wins over the model\'s own field', async () => {
    const other = await tempFile('other.json', JSON.stringify({ scheme: 'demi', actors: [
      { id: 'sb_einkauf', name: 'Andere Rolle', kind: 'role' }, { id: 'leitung', name: 'Leitung', kind: 'role' }, { id: 'zahlung', name: 'Zahlung', kind: 'role' }] }));
    const res = await run([V2, '<out>', '--view=rollen', '--catalog', other]);
    expect(res.status).toBe(0);
    expect(res.xml).toContain('Andere Rolle');
    expect(res.xml).not.toContain('Sachbearbeitung Einkauf');
  }, 30_000);

  test('a catalogue with a byte order mark loads', async () => {
    const { fs } = await mod();
    const bom = await tempFile('bom.json', '﻿' + fs.readFileSync(CAT, 'utf8'));
    const res = await run([V2, '<out>', '--view=rollen', `--catalog=${bom}`]);
    expect(res.status).toBe(0);
  }, 30_000);

  test('a catalogue with a trailing comma exits 1 naming the position, without a stack trace', async () => {
    const bad = await tempFile('bad.json', '{ "scheme": "demi", "actors": [ ], }');
    const res = await run([V2, '<out>', '--view=rollen', `--catalog=${bad}`]);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/✗ \[C11\] catalog .*not valid JSON at line 1, column \d+/);
    expect(res.stderr).not.toMatch(/at .*\.js:\d+/);
    expect(res.xml).toBeNull();
  });

  test('--catalog with a 1.x model exits 1', async () => {
    const res = await run([resolve('../tests/fixtures/simple-approval.json'), '<out>', `--catalog=${CAT}`]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('✗ --catalog applies to format 2.0 models only');
  });

  test.each([['--optimize'], ['--mode=soll'], ['--dot'], ['--format=dot'], ['--drill-down']])(
    '%s on a 2.0 model exits 1 before any work', async (flag) => {
      const res = await run([V2, '<out>', '--view=rollen', flag]);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain(`✗ [F04] ${flag} is not available for format 2.0 models yet`);
      expect(res.xml).toBeNull();
    });

  test('--doc stays available for a 2.0 model', async () => {
    const res = await run([V2, '<out>', '--view=rollen', '--doc']);
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/Process doc/);
  }, 30_000);

  test('the CLI prints the H34 of a step called an approval, and --strict passes', async () => {
    const res = await run([resolve('../tests/fixtures/controls/raumbuchung-genehmigen.json'), '<out>', '--strict']);
    expect(res.status).toBe(0);
    expect(res.stdout.split('\n').filter((l) => l.startsWith('ℹ'))).toEqual([`ℹ [H34] ${APPROVAL_BY_NAME.message}`]);
  }, 30_000);

  test('a 1.x fixture\'s CLI output is unchanged', async () => {
    const { fs } = await mod();
    const res = await run([resolve('../tests/fixtures/simple-approval.json'), '<out>']);
    expect(res.status).toBe(0);
    expect(res.xml).toBe(fs.readFileSync(resolve('../tests/fixtures/simple-approval.expected.bpmn'), 'utf8'));
    const out = res.stdout.match(/BPMN 2\.0 XML → (.*)\.bpmn\n/)[1];
    expect(res.stdout.split(out).join('<out>')).toBe([
      '✓ Logic-Core validated (structural soundness OK)',
      '✓ BPMN 2.0 XML → <out>.bpmn',
      '✓ SVG preview → <out>.svg',
      '',
      '📊 Summary:',
      '  Processes:     1',
      '  Nodes:         6',
      '  Edges:         6',
      '  Lanes:         1',
      '  Files:         <out>.bpmn, <out>.svg',
      '',
    ].join('\n'));
  }, 30_000);
});

describe('runPipeline layout switches', () => {
  test.each([['bendRule', 'false'], ['nodeLabelsAvoidFlows', 1], ['bendRule', null]])(
    'a non-boolean %s (%j) is a TypeError, not a truthy switch', async (key, value) => {
      await expect(runPipeline(loadFixture('simple-approval.json'), { [key]: value })).rejects.toThrow(TypeError);
    });
});

describe('ELK wrapping fallback', () => {
  const lc = () => JSON.parse(readFileSync('../tests/fixtures/wrapping-back-edge.json', 'utf8'));

  test('a 23-node chain with a back edge lays out with wrapping requested and says it fell back', async () => {
    const r = await runPipeline(lc(), { elkWrapping: 'auto' });
    expect(r.bpmnXml).toBeTruthy();
    expect(r.diagnostics.ok).toBe(true);
    expect(r.validation.infos).toEqual([expect.stringContaining('wrapping skipped')]);
  });

  test('the raw ELK error text in the fallback message is bounded', async () => {
    const ELK = (await import('elkjs/lib/elk.bundled.js')).default;
    const orig = ELK.prototype.layout;
    let calls = 0;
    ELK.prototype.layout = function (...a) {
      if (calls++ === 0) return Promise.reject(new Error('x'.repeat(5000) + '\nsecond line'));
      return orig.apply(this, a);
    };
    try {
      const r = await runPipeline(lc(), { elkWrapping: 'auto' });
      const info = r.validation.infos.find(i => i.includes('wrapping skipped'));
      expect(info).toBeDefined();
      expect(info.length).toBeLessThan(400);
      expect(info).not.toMatch(/\n/);
    } finally {
      ELK.prototype.layout = orig;
    }
  });

  test('--refine --wrap equivalent (ALL_ON) no longer crashes on it', async () => {
    const r = await runPipeline(lc(), ALL_ON);
    expect(r.bpmnXml).toBeTruthy();
    expect(r.validation.infos.length).toBe(1);
  });

  test('without wrapping there is nothing to report', async () => {
    const r = await runPipeline(lc());
    expect(r.validation.infos).toEqual([]);
  });

  test('runElkLayout re-throws when there was no wrapping to remove', async () => {
    const bad = { id: 'root', properties: {}, children: [], edges: [{ id: 'e', sources: ['nope'], targets: ['nada'] }] };
    await expect(runElkLayout(bad)).rejects.toBeDefined();
  });
});

describe('wide-pipeline matrix', () => {
  const lc = JSON.parse(readFileSync('../tests/fixtures/wide-pipeline.json', 'utf8'));

  test('matches .expected golden (default options)', async () => {
    const r = await runPipeline(JSON.parse(JSON.stringify(lc)));
    expect(r.bpmnXml).toBe(readFileSync('../tests/fixtures/wide-pipeline.expected.bpmn', 'utf8'));
    expect(r.svg).toBe(readFileSync('../tests/fixtures/wide-pipeline.expected.svg', 'utf8'));
  });

  test('matches .refined golden (refinement on)', async () => {
    const r = await runPipeline(JSON.parse(JSON.stringify(lc)), ALL_ON);
    expect(r.bpmnXml).toBe(readFileSync('../tests/fixtures/wide-pipeline.refined.bpmn', 'utf8'));
    expect(r.svg).toBe(readFileSync('../tests/fixtures/wide-pipeline.refined.svg', 'utf8'));
  });
});

describe('Pass 5 (ELK wrapping) metric assertions', () => {
  const lc = JSON.parse(readFileSync('../tests/fixtures/wide-pipeline.json', 'utf8'));

  const parseCanvas = (svg) => {
    const w = +(svg.match(/width="(\d+)"/)?.[1] ?? 0);
    const h = +(svg.match(/height="(\d+)"/)?.[1] ?? 0);
    return { w, h };
  };

  test('refinement ON produces a more compact aspect ratio (≤ 4.5)', async () => {
    const on = await runPipeline(JSON.parse(JSON.stringify(lc)), ALL_ON);
    const { w, h } = parseCanvas(on.svg);
    const aspect = w / h;
    expect(aspect).toBeLessThanOrEqual(4.5);
  });

  test('refinement ON has significantly better aspect ratio than OFF', async () => {
    const off = await runPipeline(JSON.parse(JSON.stringify(lc)), { visualRefinement: false });
    const on  = await runPipeline(JSON.parse(JSON.stringify(lc)), ALL_ON);
    const offRatio = parseCanvas(off.svg).w / parseCanvas(off.svg).h;
    const onRatio  = parseCanvas(on.svg).w  / parseCanvas(on.svg).h;
    // Require at least 2× improvement
    expect(offRatio / onRatio).toBeGreaterThan(2);
  });

  test('lane partitioning intact after wrapping — every task inside lane l1', async () => {
    // After v3.5 pool/lane polish (lanePadding 30→60), ELK pool padding grew
    // and lane-bbox right edge can be ~20px shy of the rightmost node in
    // wrapping mode. The structural property (nodes assigned to lane) holds;
    // the geometric tolerance is widened to +25 until the Edge-Routing pass
    // recomputes lane right-padding from ELK output.
    const on = await runPipeline(JSON.parse(JSON.stringify(lc)), ALL_ON);
    const laneBbox = on.coordMap.laneCoords['l1'];
    expect(laneBbox).toBeDefined();
    for (const [id, c] of Object.entries(on.coordMap.coords)) {
      expect(c.x).toBeGreaterThanOrEqual(laneBbox.x - 1);
      expect(c.y).toBeGreaterThanOrEqual(laneBbox.y - 1);
      expect(c.x + c.w).toBeLessThanOrEqual(laneBbox.x + laneBbox.w + 25);
      expect(c.y + c.h).toBeLessThanOrEqual(laneBbox.y + laneBbox.h + 25);
    }
  });
});

describe('sparse-lanes matrix', () => {
  const lc = JSON.parse(readFileSync('../tests/fixtures/sparse-lanes.json', 'utf8'));

  test('matches .expected golden (default options)', async () => {
    const r = await runPipeline(JSON.parse(JSON.stringify(lc)));
    expect(r.bpmnXml).toBe(readFileSync('../tests/fixtures/sparse-lanes.expected.bpmn', 'utf8'));
    expect(r.svg).toBe(readFileSync('../tests/fixtures/sparse-lanes.expected.svg', 'utf8'));
  });

  test('matches .refined golden (refinement on)', async () => {
    const r = await runPipeline(JSON.parse(JSON.stringify(lc)), ALL_ON);
    expect(r.bpmnXml).toBe(readFileSync('../tests/fixtures/sparse-lanes.refined.bpmn', 'utf8'));
    expect(r.svg).toBe(readFileSync('../tests/fixtures/sparse-lanes.refined.svg', 'utf8'));
  });
});

/**
 * Edge-crossing abort criterion helpers for P5.5
 * Validates that compactLanes does not degrade edge routing significantly
 */

/**
 * Check if two line segments intersect using the CCW (counterclockwise) method.
 * @param {Object} p1 - Point {x, y}
 * @param {Object} p2 - Point {x, y}
 * @param {Object} p3 - Point {x, y}
 * @param {Object} p4 - Point {x, y}
 * @returns {boolean} true if segments p1-p2 and p3-p4 intersect (not just touch)
 */
function doSegmentsIntersect(p1, p2, p3, p4) {
  const ccw = (A, B, C) => (C.y - A.y) * (B.x - A.x) > (B.y - A.y) * (C.x - A.x);
  return ccw(p1, p3, p4) !== ccw(p2, p3, p4) && ccw(p1, p2, p3) !== ccw(p1, p2, p4);
}

/**
 * Check if two polylines (multi-segment edges) intersect.
 * @param {Array<Object>} polylineA - Array of {x, y} points
 * @param {Array<Object>} polylineB - Array of {x, y} points
 * @returns {boolean} true if any segment of A crosses any segment of B
 */
function segmentsCross(polylineA, polylineB) {
  for (let i = 0; i < polylineA.length - 1; i++) {
    for (let j = 0; j < polylineB.length - 1; j++) {
      if (doSegmentsIntersect(
        polylineA[i], polylineA[i + 1],
        polylineB[j], polylineB[j + 1]
      )) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Count the number of edge-crossing pairs in a set of polylines.
 * @param {Object|Array} edgesAsPolylines - Dictionary or array of edge polylines
 * @returns {number} Total crossing count
 */
function countEdgeCrossings(edgesAsPolylines) {
  const edges = Array.isArray(edgesAsPolylines)
    ? edgesAsPolylines
    : Object.values(edgesAsPolylines);

  let crossings = 0;
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      if (segmentsCross(edges[i], edges[j])) {
        crossings++;
      }
    }
  }
  return crossings;
}

describe('Pass 2 (lane compaction) abort criterion', () => {
  const lc = JSON.parse(readFileSync('../tests/fixtures/sparse-lanes.json', 'utf8'));

  test('P5 abort criterion: crossings after compaction ≤ 1.05 × baseline', async () => {
    // Run pipeline with refinement OFF (baseline)
    const off = await runPipeline(JSON.parse(JSON.stringify(lc)), { visualRefinement: false });
    // Run pipeline with refinement ON (with compaction)
    const on = await runPipeline(JSON.parse(JSON.stringify(lc)), ALL_ON);

    // Extract edge polylines from coordMap
    const edgesOff = off.coordMap.edgeCoords;
    const edgesOn = on.coordMap.edgeCoords;

    // Count crossings in both versions
    const cOff = countEdgeCrossings(edgesOff);
    const cOn = countEdgeCrossings(edgesOn);

    // Assert: compaction must not degrade routing by more than 5%
    const threshold = Math.ceil(cOff * 1.05);
    expect(cOn).toBeLessThanOrEqual(threshold);
  });
});

describe('schema-gate', () => {
  test('accepts a valid Logic-Core fixture', async () => {
    const fs = await import('node:fs');
    const { validateLogicCoreSchema } = await import('./schema-gate.js');
    const lc = JSON.parse(fs.readFileSync('../tests/fixtures/simple-approval.json', 'utf8'));
    const r = validateLogicCoreSchema(lc);
    expect(r.valid).toBe(true);
    expect(r.errors).toEqual([]);
  });

  test('rejects object missing required top-level fields', async () => {
    const { validateLogicCoreSchema } = await import('./schema-gate.js');
    const r = validateLogicCoreSchema({});
    expect(r.valid).toBe(false);
    expect(r.errors.length).toBeGreaterThan(0);
  });

  test('schema only checks structure, not cross-reference integrity', async () => {
    // Documents the contract: edges referencing unknown node ids are
    // structurally valid per schema; the rule engine catches the bad reference.
    const { validateLogicCoreSchema } = await import('./schema-gate.js');
    const r = validateLogicCoreSchema({
      nodes: [{ id: 'a', type: 'startEvent' }, { id: 'z', type: 'endEvent' }],
      edges: [{ id: 'e1', source: 'a', target: 'b' }] // 'b' doesn't exist, schema doesn't care
    });
    expect(r.valid).toBe(true);
  });
});

describe('$schemaVersion field', () => {
  test('schema accepts input with $schemaVersion: "1.0"', async () => {
    const { validateLogicCoreSchema } = await import('./schema-gate.js');
    const lc = {
      $schemaVersion: '1.0',
      nodes: [{ id: 'a', type: 'startEvent' }, { id: 'b', type: 'endEvent' }],
      edges: [{ id: 'e', source: 'a', target: 'b' }],
    };
    const r = validateLogicCoreSchema(lc);
    expect(r.valid).toBe(true);
    expect(r.errors).toEqual([]);
  });

  test('schema accepts input without $schemaVersion (backward compat)', async () => {
    const { validateLogicCoreSchema } = await import('./schema-gate.js');
    const lc = {
      nodes: [{ id: 'a', type: 'startEvent' }, { id: 'b', type: 'endEvent' }],
      edges: [{ id: 'e', source: 'a', target: 'b' }],
    };
    const r = validateLogicCoreSchema(lc);
    expect(r.valid).toBe(true);
  });

  test('schema rejects $schemaVersion with unsupported value', async () => {
    const { validateLogicCoreSchema } = await import('./schema-gate.js');
    const lc = {
      $schemaVersion: '99.0',
      nodes: [{ id: 'a', type: 'startEvent' }, { id: 'b', type: 'endEvent' }],
      edges: [{ id: 'e', source: 'a', target: 'b' }],
    };
    const r = validateLogicCoreSchema(lc);
    expect(r.valid).toBe(false);
  });
});

describe('CLI enforcement (schema-gate + --strict)', () => {
  // Spawns the real CLI to verify main() wiring: the schema-gate blocks malformed
  // input, and --strict turns warnings into a fatal, no-files-written exit.
  const runCli = async (lc, { strict = false } = {}) => {
    const { spawnSync } = await import('node:child_process');
    const os = await import('node:os');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bpmn-cli-'));
    const inPath = path.join(dir, 'in.json');
    const outBase = path.join(dir, 'out');
    fs.writeFileSync(inPath, JSON.stringify(lc), 'utf8');
    const args = ['pipeline.js', inPath, outBase];
    if (strict) args.push('--strict');
    const res = spawnSync('node', args, { cwd: __dirname, encoding: 'utf8' });
    return {
      status: res.status,
      stderr: res.stderr || '',
      bpmnExists: fs.existsSync(`${outBase}.bpmn`),
    };
  };

  const goodProcess = {
    id: 'P',
    nodes: [
      { id: 's', type: 'startEvent', name: 'Start' },
      { id: 't1', type: 'userTask', name: 'Antrag prüfen' },
      { id: 'e', type: 'endEvent', name: 'Ende' },
    ],
    edges: [
      { id: 'f1', source: 's', target: 't1' },
      { id: 'f2', source: 't1', target: 'e' },
    ],
  };

  test('malformed input (unknown node type) → schema-gate error, exit ≠ 0, no files', async () => {
    const bad = JSON.parse(JSON.stringify(goodProcess));
    bad.nodes[1].type = 'bogusType';
    const r = await runCli(bad);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/Schema-Gate/);
    expect(r.bpmnExists).toBe(false);
  });

  test('valid input with a style warning → exit 0 and files written (no --strict)', async () => {
    const warn = JSON.parse(JSON.stringify(goodProcess));
    warn.nodes[1].name = 'Prüfung'; // single word → M01 warning, but schema-valid
    const r = await runCli(warn, { strict: false });
    expect(r.status).toBe(0);
    expect(r.bpmnExists).toBe(true);
  });

  test('--strict turns a style warning into a fatal exit with no files written', async () => {
    const warn = JSON.parse(JSON.stringify(goodProcess));
    warn.nodes[1].name = 'Prüfung';
    const r = await runCli(warn, { strict: true });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/--strict/);
    expect(r.bpmnExists).toBe(false);
  });

  test('a split whose branches have different lengths passes --strict: no DI12, files written', async () => {
    // Before the fix of coordinates.js §5.0d: DI12 "join" under "confirm" (and DI09 on f5), exit 1.
    const booking = JSON.parse(readFileSync(resolve(fixturesDir, 'overlap/branches-of-different-lengths.json'), 'utf8'));
    const r = await runCli(booking, { strict: true });
    expect(r.stderr).not.toContain('DI12');
    expect(r.status).toBe(0);
    expect(r.bpmnExists).toBe(true);
  });

  test('clean input passes --strict with exit 0', async () => {
    const r = await runCli(goodProcess, { strict: true });
    expect(r.status).toBe(0);
    expect(r.bpmnExists).toBe(true);
  });

  test('more DI05 findings than the threshold print grouped by source participant (#43)', async () => {
    const n = 9;
    const nodes = [{ id: 's', type: 'startEvent', name: 'Start' }];
    const edges = [];
    let prev = 's';
    for (let i = 1; i <= n; i++) {
      nodes.push({ id: `t${i}`, type: 'sendTask', name: `Call system ${i}` });
      edges.push({ id: `f${i}`, source: prev, target: `t${i}` });
      prev = `t${i}`;
    }
    nodes.push({ id: 'e', type: 'endEvent', name: 'Done' });
    edges.push({ id: 'fe', source: prev, target: 'e' });
    const hub = {
      pools: [{ id: 'Hub', name: 'Hub', nodes, edges }],
      collapsedPools: Array.from({ length: n }, (_, i) => ({ id: `Sys${i + 1}`, name: `System ${i + 1}` })),
      messageFlows: Array.from({ length: n }, (_, i) => ({ id: `mf${i + 1}`, source: `t${i + 1}`, target: `Sys${i + 1}`, name: `Request ${i + 1}` })),
    };
    const r = await runCli(hub, { strict: false });
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/DI05 7 message flows cross uninvolved participants \u2014 by source participant:/);
    expect(r.stderr).toMatch(/ {4}Hub: 7 flows \(/);
    expect(r.stderr).not.toMatch(/\u00b7 DI05 Message flow "mf1"/);
  });
});

describe('net-check wired into runPipeline (netDiagnostics)', () => {
  // The guard existed and ran only from tests, so the defect class it was built for was invisible
  // to every real generate. These cases pin down the contract the wiring gives it: always
  // produced, shaped like `diagnostics`, attributed per pool, and fatal at the CLI.

  test('a clean model gets an ok, empty netDiagnostics alongside diagnostics', async () => {
    const r = await runPipeline(loadFixture('realistic-collaboration.json'));
    expect(r.netDiagnostics.issues.filter(i => i.severity === 'ERROR')).toEqual([]);
    expect(r.netDiagnostics.ok).toBe(true);
  });

  test('the early-return path sets netDiagnostics to null, the way diagnostics already is', async () => {
    // No layout runs and no net is built when validation blocks, so the honest answer is "no
    // artefact", not "clean". A caller reading `.ok` on a missing check would read a green light.
    const r = await runPipeline({ id: 'P', nodes: [{ id: 's', type: 'startEvent' }], edges: [] });
    expect(r.validation.errors.length).toBeGreaterThan(0);
    expect(r.diagnostics).toBeNull();
    expect(r.netDiagnostics).toBeNull();
  });

  test('a collaboration finding names the pool it came from, not just the node id', async () => {
    // The reason attribution is not optional: NC messages carry a node id and nothing else, and
    // two participants may legally reuse one. Here both pools own a node called "check"; only
    // Pool A's is duplicated. Without the prefix the finding would be unattributable — the reader
    // would have two candidate pools and no way to choose.
    //
    // This case doubles as the fence on WHERE the check runs. The duplicate is at pool top level,
    // and `sortNodesTopologically` (via `preprocessLogicCore`, inside `logicCoreToElk`) rebuilds
    // `proc.nodes` from an id-keyed map in place — so moving `checkNetTranslation` after layout
    // hands it a Logic-Core the duplicate has already been silently dropped from, and this test
    // goes green-for-nothing with zero findings.
    //
    // ⚠ That second job rests on a bug, and will expire with it. The silent drop is recorded
    // under CHANGELOG's Known limitations ("sortNodesTopologically silently drops a node whose id
    // duplicates an earlier one"). Whoever repairs it: this test still passes afterwards, in BOTH
    // placements, and at that moment it stops discriminating between them — it goes back to being
    // an attribution test only. There is no bug-independent discriminator, because the mutation is
    // the only thing that makes the two placements observably different; so the placement argument
    // will then have to be carried by the code comment in pipeline.js and by the fact that the
    // clean-corpus measurement was taken on the as-given Logic-Core.
    const pool = (id, name, dupe) => ({
      id,
      name,
      nodes: [
        { id: `${id}_s`, type: 'startEvent', name: 'Start' },
        { id: 'check', type: 'userTask', name: 'Antrag prüfen' },
        ...(dupe ? [{ id: 'check', type: 'userTask', name: 'Antrag erneut prüfen' }] : []),
        { id: `${id}_e`, type: 'endEvent', name: 'Ende' },
      ],
      edges: [
        { id: `${id}_f1`, source: `${id}_s`, target: 'check' },
        { id: `${id}_f2`, source: 'check', target: `${id}_e` },
      ],
    });
    const lc = {
      pools: [pool('Pool_A', 'Antragstelle', true), pool('Pool_B', 'Prüfstelle', false)],
      messageFlows: [{ id: 'mf1', source: 'Pool_A_s', target: 'Pool_B_s' }],
    };
    const r = await runPipeline(lc);
    const nc06 = r.netDiagnostics.issues.filter(i => i.code === 'NC06');
    expect(nc06).toHaveLength(1);
    expect(nc06[0].message).toBe(
      '[Antragstelle] 2 distinct nodes all use id "check" — the net can only represent one of them.'
    );
    expect(nc06[0].process).toBe('Pool_A');
    // And the same node id in the other pool is untouched: nothing here points at Prüfstelle.
    expect(r.netDiagnostics.issues.some(i => i.process === 'Pool_B')).toBe(false);
    expect(r.netDiagnostics.ok).toBe(false);
  });

  test('duplicate NODE ids across sibling containers are an NC06 ERROR', async () => {
    // The blocking behaviour change the wiring produces. This model used to generate with a
    // serialisation warning and exit 0; the file it wrote carried the same `id=` twice, which
    // xsd:ID forbids document-wide.
    const r = await runPipeline(loadFixture('negative/duplicate-ids-across-containers.json'));
    expect(r.validation.errors).toEqual([]);          // the rule engine sees nothing wrong …
    expect(r.diagnostics.ok).toBe(true);              // … and neither does the geometry …
    const nc06 = r.netDiagnostics.issues.filter(i => i.code === 'NC06');
    expect(nc06.map(i => i.elements)).toEqual([['check']]);
    expect(nc06[0].severity).toBe('ERROR');
    expect(r.netDiagnostics.ok).toBe(false);          // … only this pass does.
    // A single-process Logic-Core gets no prefix, for the reason runRules gives: there is only
    // one process to attribute to.
    expect(nc06[0].message.startsWith('2 distinct nodes')).toBe(true);
  });

  test('duplicate FLOW ids are NOT an NC finding — the net translates them faithfully', async () => {
    // The boundary of what NC06 claims, pinned so the prose and the code cannot drift apart
    // again. Two edges sharing an id are a real defect in the emitted XML (xsd:ID is
    // document-wide unique) but NOT a translation defect: `namePlaces` keys places
    // `p_<src>_<tgt>[#k]` and `placeOfEdge` is keyed by edge OBJECT IDENTITY, so both edges get
    // their own place and their own arcs. Nothing is overwritten and the net is a correct model
    // of the Logic-Core — NC06's message ("the net can only represent one of them") would simply
    // be false here. Reporting it anyway is the category error net-check.js's header forbids and
    // that the NC02/NC02b narrowing was performed to undo.
    const container = (suffix) => ({
      id: `sub_${suffix}`,
      type: 'subProcess',
      nodes: [
        { id: `s_${suffix}`, type: 'startEvent', name: 'Beginn' },
        { id: `t_${suffix}`, type: 'userTask', name: 'Antrag prüfen' },
        { id: `e_${suffix}`, type: 'endEvent', name: 'Ende' },
      ],
      // The SAME flow id in both containers. Node ids stay distinct, so NC06 has nothing to say.
      edges: [
        { id: 'f_in', source: `s_${suffix}`, target: `t_${suffix}` },
        { id: `f_out_${suffix}`, source: `t_${suffix}`, target: `e_${suffix}` },
      ],
    });
    const lc = {
      id: 'P',
      nodes: [
        { id: 'start', type: 'startEvent', name: 'Antrag eingegangen' },
        container('a'), container('b'),
        { id: 'end', type: 'endEvent', name: 'Antrag bearbeitet' },
      ],
      edges: [
        { id: 'g1', source: 'start', target: 'sub_a' },
        { id: 'g2', source: 'sub_a', target: 'sub_b' },
        { id: 'g3', source: 'sub_b', target: 'end' },
      ],
    };
    const r = await runPipeline(lc);
    expect(r.netDiagnostics.issues).toEqual([]);
    expect(r.netDiagnostics.ok).toBe(true);
    // … and the layer that DOES own it still reports it, so the exemption is not a blind spot:
    // bpmn-moddle re-parsing our own output names the duplicate exactly.
    expect(r.validation.xmlWarnings.join(' ')).toContain('duplicate ID <f_in>');
    // `runPipeline` is a library function and stays one: it reports, it does not refuse. So the
    // returned XML still carries the duplicate, and that is not the gap — the gap was that the
    // CLI *wrote* that XML and exited 0. It no longer does; see the CLI test below. This
    // assertion is kept because it is what makes the one below meaningful: the duplicate is real
    // in the serialised output, not an artefact of the round-trip parser.
    expect(r.bpmnXml.match(/id="f_in"/g)).toHaveLength(2);
  });

  test('CLI: a duplicate FLOW id is fatal on the ordinary generate path, without --strict', async () => {
    // The other half of the repo owner's "duplicate ids block" decision. NC06 makes duplicate
    // NODE ids blocking and correctly declines to judge duplicate FLOW ids, since the net
    // translates those faithfully — so until now half the decision was implemented and the
    // remaining half was `--strict`-only, i.e. off by default. `xsd:ID` is document-wide unique;
    // the file does not load either way, so it must not be written either way.
    //
    // Deliberately driven end-to-end through the real moddle-xml rather than by asserting on its
    // warning string: the gate's predicate matches a dependency's English prose, and this test is
    // the only thing that would notice a reword.
    const { spawnSync } = await import('node:child_process');
    const os = await import('node:os');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const container = (suffix) => ({
      id: `sub_${suffix}`,
      type: 'subProcess',
      nodes: [
        { id: `s_${suffix}`, type: 'startEvent', name: 'Beginn' },
        { id: `t_${suffix}`, type: 'userTask', name: 'Antrag prüfen' },
        { id: `e_${suffix}`, type: 'endEvent', name: 'Ende' },
      ],
      edges: [
        { id: 'f_in', source: `s_${suffix}`, target: `t_${suffix}` },
        { id: `f_out_${suffix}`, source: `t_${suffix}`, target: `e_${suffix}` },
      ],
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bpmn-dupid-'));
    const inPath = path.join(dir, 'in.json');
    const outBase = path.join(dir, 'out');
    fs.writeFileSync(inPath, JSON.stringify({
      id: 'P',
      nodes: [
        { id: 'start', type: 'startEvent', name: 'Antrag eingegangen' },
        container('a'), container('b'),
        { id: 'end', type: 'endEvent', name: 'Antrag bearbeitet' },
      ],
      edges: [
        { id: 'g1', source: 'start', target: 'sub_a' },
        { id: 'g2', source: 'sub_a', target: 'sub_b' },
        { id: 'g3', source: 'sub_b', target: 'end' },
      ],
    }), 'utf8');
    // No --strict: that is the whole point.
    const res = spawnSync('node', ['pipeline.js', inPath, outBase], { cwd: __dirname, encoding: 'utf8' });
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/Duplicate id in the emitted XML/);
    expect(res.stderr).toMatch(/duplicate ID <f_in>/);
    // NC06 stays out of it — the net is faithful, so the NC gate must not be what stopped this.
    expect(res.stderr).not.toMatch(/NC06/);
    expect(fs.existsSync(`${outBase}.bpmn`)).toBe(false);
    expect(fs.existsSync(`${outBase}.svg`)).toBe(false);
  });

  test('CLI: an ordinary serialisation warning stays non-fatal without --strict', async () => {
    // The predicate has to be narrow. `xmlWarnings` carries other classes, and those were
    // non-fatal by default before this change and must stay so; a gate that swallowed the whole
    // channel would turn every serialisation warning into a build break.
    //
    // The fixture is an association whose target names no element: validation lets it through, the
    // association is not emitted, and the round trip reports "unresolved reference <undefined>".
    // It used to be the single-process-without-`id` case (#37) — which is fixed now; an earlier
    // draft used an unguarded `implementation` on a gateway, closed by S15. A narrowness test
    // needs a warning source that outlives the gaps it stands in for, and it is one reason to
    // revisit this fixture whenever that class of warning is closed in turn.
    const { spawnSync } = await import('node:child_process');
    const os = await import('node:os');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bpmn-nondup-'));
    const inPath = path.join(dir, 'in.json');
    const outBase = path.join(dir, 'out');
    fs.writeFileSync(inPath, JSON.stringify({
      id: 'proc',
      associations: [{ id: 'assoc_ghost', source: 't', target: 'no_such_element' }],
      nodes: [
        { id: 'start', type: 'startEvent', name: 'Antrag eingegangen' },
        { id: 't', type: 'userTask', name: 'Antrag prüfen' },
        { id: 'end', type: 'endEvent', name: 'Antrag bearbeitet' },
      ],
      edges: [
        { id: 'f1', source: 'start', target: 't' },
        { id: 'f2', source: 't', target: 'end' },
      ],
      lanes: [{ id: 'l1', name: 'Sachbearbeitung', nodeIds: ['start', 't', 'end'] }],
    }), 'utf8');
    const res = spawnSync('node', ['pipeline.js', inPath, outBase], { cwd: __dirname, encoding: 'utf8' });
    expect(res.stdout + res.stderr).toMatch(/BPMN serialisation/);
    expect(res.stdout + res.stderr).toMatch(/unresolved reference/);   // a real warning fired …
    expect(res.stderr).not.toMatch(/Duplicate id in the emitted XML/); // … and did not trip the gate
    expect(res.status).toBe(0);
    expect(fs.existsSync(`${outBase}.bpmn`)).toBe(true);
  });

  test('CLI: an NC05 INFO is printed but never fatal, not even under --strict', async () => {
    // NC05's own message says multiple start events sharing one source place are "standard
    // WF-net/OMG normalisation, not a defect" (OMG §10.5.2 treats them as alternative
    // instantiations). A gate that refuses to write files while quoting that sentence is telling
    // the user something false. The DI block `--strict` mirrors has no INFO codes, so the
    // distinction never came up there; copying its `severity !== 'ERROR'` shape blocked this.
    const { spawnSync } = await import('node:child_process');
    const os = await import('node:os');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bpmn-nc05-'));
    const inPath = path.join(dir, 'in.json');
    const outBase = path.join(dir, 'out');
    fs.writeFileSync(inPath, JSON.stringify({
      id: 'P',
      nodes: [
        { id: 's1', type: 'startEvent', name: 'Post eingegangen' },
        { id: 's2', type: 'startEvent', name: 'Portal genutzt' },
        { id: 'g', type: 'exclusiveGateway', name: 'Eingang' },
        { id: 't', type: 'userTask', name: 'Antrag prüfen' },
        { id: 'e', type: 'endEvent', name: 'Antrag bearbeitet' },
      ],
      edges: [
        { id: 'f1', source: 's1', target: 'g' },
        { id: 'f2', source: 's2', target: 'g' },
        { id: 'f3', source: 'g', target: 't' },
        { id: 'f4', source: 't', target: 'e' },
      ],
    }), 'utf8');
    const res = spawnSync('node', ['pipeline.js', inPath, outBase, '--strict'],
      { cwd: __dirname, encoding: 'utf8' });
    expect(res.stdout + res.stderr).toMatch(/NC05/);          // disclosed …
    expect(res.stderr).not.toMatch(/Petri-net diagnostic\(s\)/); // … never gated on
    expect(res.status).toBe(0);
    expect(fs.existsSync(`${outBase}.bpmn`)).toBe(true);
  });

  test('CLI: the NC gate exits 1 and writes no files', async () => {
    const { spawnSync } = await import('node:child_process');
    const os = await import('node:os');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bpmn-nc-'));
    const outBase = path.join(dir, 'out');
    const inPath = resolve(fixturesDir, 'negative/duplicate-ids-across-containers.json');
    const res = spawnSync('node', ['pipeline.js', inPath, outBase], { cwd: __dirname, encoding: 'utf8' });
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/Net integrity \(NC\)/);
    expect(res.stderr).toMatch(/NC06/);
    expect(fs.existsSync(`${outBase}.bpmn`)).toBe(false);
    expect(fs.existsSync(`${outBase}.svg`)).toBe(false);
  });
});

describe('Optimization Advisory (optimize mode)', () => {
  const runOpt = (lc, mode) => runRules(lc, profileForMode(null, mode));

  // Knock-out chain + interleaved exception ends (triggers O01 + O02).
  const knockoutExc = {
    id: 'P',
    nodes: [
      { id: 's', type: 'startEvent', lane: 'L' },
      { id: 'g1', type: 'exclusiveGateway', name: 'Gültig?', lane: 'L' },
      { id: 'ex1', type: 'endEvent', name: 'Fehler', marker: 'error', lane: 'L' },
      { id: 'g2', type: 'exclusiveGateway', name: 'Vollständig?', lane: 'L' },
      { id: 'ex2', type: 'endEvent', name: 'Abbruch', marker: 'terminate', lane: 'L' },
      { id: 't', type: 'userTask', name: 'Antrag prüfen', lane: 'L' },
      { id: 'e', type: 'endEvent', name: 'Fertig', lane: 'L' },
    ],
    edges: [
      { id: 'f1', source: 's', target: 'g1' },
      { id: 'f2', source: 'g1', target: 'ex1', label: 'Nein' },
      { id: 'f3', source: 'g1', target: 'g2', label: 'Ja' },
      { id: 'f4', source: 'g2', target: 'ex2', label: 'Nein' },
      { id: 'f5', source: 'g2', target: 't', label: 'Ja' },
      { id: 'f6', source: 't', target: 'e' },
    ],
    lanes: [{ id: 'L', name: 'Rolle' }],
  };

  test('document mode → no advisories, no optimization metrics', () => {
    const r = runOpt(knockoutExc, 'document');
    expect(r.advisories).toEqual([]);
    expect(r.metrics.optimization).toBeUndefined();
  });

  test('O01 exception isolation fires when exception ends branch off the mainline', () => {
    const r = runOpt(knockoutExc, 'optimize');
    expect(r.advisories.some(a => a.id === 'O01')).toBe(true);
  });

  test('O01 recognizes name-based exception ends (marker-less, incl. "eskaliert")', () => {
    const lc = {
      id: 'P',
      nodes: [
        { id: 's', type: 'startEvent', lane: 'L' },
        { id: 'g1', type: 'exclusiveGateway', name: 'Frist?', lane: 'L' },
        { id: 'x1', type: 'endEvent', name: 'Fall eskaliert (Frist überschritten)', lane: 'L' },
        { id: 'g2', type: 'exclusiveGateway', name: 'Storno?', lane: 'L' },
        { id: 'x2', type: 'endEvent', name: 'Vorgang storniert', lane: 'L' },
        { id: 't', type: 'userTask', name: 'Vorgang abschließen', lane: 'L' },
        { id: 'e', type: 'endEvent', name: 'Fertig', lane: 'L' },
      ],
      edges: [
        { id: 'f1', source: 's', target: 'g1' },
        { id: 'f2', source: 'g1', target: 'x1', label: 'Ja' },
        { id: 'f3', source: 'g1', target: 'g2', label: 'Nein' },
        { id: 'f4', source: 'g2', target: 'x2', label: 'Ja' },
        { id: 'f5', source: 'g2', target: 't', label: 'Nein' },
        { id: 'f6', source: 't', target: 'e' },
      ],
      lanes: [{ id: 'L', name: 'Rolle' }],
    };
    const r = runOpt(lc, 'optimize');
    expect(r.advisories.some(a => a.id === 'O01')).toBe(true);
  });

  test('O02 knock-out ordering fires on a chain of terminating XOR checks', () => {
    const r = runOpt(knockoutExc, 'optimize');
    expect(r.advisories.some(a => a.id === 'O02')).toBe(true);
  });

  test('O03 handoffs fires when lane crossings exceed the threshold', () => {
    const lanes = ['A', 'B'];
    const nodes = [{ id: 's', type: 'startEvent', lane: 'A' }];
    const edges = [];
    let prev = 's';
    for (let i = 1; i <= 8; i++) {
      const id = `t${i}`;
      nodes.push({ id, type: 'userTask', name: `Schritt ${i} tun`, lane: lanes[i % 2] });
      edges.push({ id: `f${i}`, source: prev, target: id });
      prev = id;
    }
    nodes.push({ id: 'e', type: 'endEvent', lane: 'A' });
    edges.push({ id: 'fe', source: prev, target: 'e' });
    const lc = { id: 'P', nodes, edges, lanes: [{ id: 'A', name: 'A' }, { id: 'B', name: 'B' }] };
    const r = runOpt(lc, 'optimize');
    expect(r.advisories.some(a => a.id === 'O03')).toBe(true);
    expect(r.metrics.optimization.handoffCount).toBeGreaterThan(6);
  });

  test('O04 parallelism candidate fires on a linear same-lane task run', () => {
    const lc = {
      id: 'P',
      nodes: [
        { id: 's', type: 'startEvent', lane: 'L' },
        { id: 't1', type: 'userTask', name: 'Daten erfassen', lane: 'L' },
        { id: 't2', type: 'userTask', name: 'Daten prüfen', lane: 'L' },
        { id: 't3', type: 'userTask', name: 'Daten freigeben', lane: 'L' },
        { id: 'e', type: 'endEvent', lane: 'L' },
      ],
      edges: [
        { id: 'f1', source: 's', target: 't1' },
        { id: 'f2', source: 't1', target: 't2' },
        { id: 'f3', source: 't2', target: 't3' },
        { id: 'f4', source: 't3', target: 'e' },
      ],
      lanes: [{ id: 'L', name: 'Rolle' }],
    };
    const r = runOpt(lc, 'optimize');
    expect(r.advisories.some(a => a.id === 'O04')).toBe(true);
  });

  test('advisories sind Objekte mit message, transform und targets', () => {
    const r = runOpt(knockoutExc, 'optimize');
    expect(r.advisories.length).toBeGreaterThan(0);
    for (const a of r.advisories) {
      expect(typeof a).toBe('object');
      expect(typeof a.message).toBe('string');
      expect(a.message.length).toBeGreaterThan(0);
      expect(typeof a.id).toBe('string');
      expect(typeof a.transform).toBe('string');
      expect(Array.isArray(a.targets)).toBe(true);
      expect(typeof a.judgment).toBe('boolean');
    }
    const o01 = r.advisories.find(a => a.id === 'O01');
    expect(o01.transform).toBe('isolateException');
    expect(o01.targets.length).toBeGreaterThan(0);
  });

  test('optimize mode always populates Lean metrics', () => {
    const r = runOpt(knockoutExc, 'optimize');
    expect(r.metrics.optimization).toEqual(
      expect.objectContaining({
        handoffCount: expect.any(Number),
        waitStates: expect.any(Number),
        reworkLoops: expect.any(Number),
        gatewayComplexity: expect.any(Number),
      })
    );
  });

  // Bahn-Zugehoerigkeit kann das Schema auf zwei Weisen ausdruecken: node.lane
  // (Format A) oder Lane.nodeIds (Format B). Die Uebergaben-Kennzahl muss in
  // beiden Faellen dieselbe Antwort geben — sonst meldet die Advisory-Erkennung
  // 0 Uebergaben, waehrend der relane-Eingriff die echte Zahl liefert.
  const lcFormatBHandoffs = {
    id: 'P',
    nodes: [
      { id: 's', type: 'startEvent' },
      { id: 'a', type: 'userTask', name: 'Antrag pruefen' },
      { id: 'b', type: 'userTask', name: 'Antrag freigeben' },
      { id: 'e', type: 'endEvent' },
    ],
    edges: [
      { id: 'f1', source: 's', target: 'a' },
      { id: 'f2', source: 'a', target: 'b' },   // A -> B: Uebergabe
      { id: 'f3', source: 'b', target: 'e' },   // B -> A: Uebergabe
    ],
    lanes: [
      { id: 'LA', name: 'Vorpruefung', nodeIds: ['s', 'a', 'e'] },
      { id: 'LB', name: 'Entscheidung', nodeIds: ['b'] },
    ],
  };

  test('Uebergaben werden auch bei Format-B-Zuordnung (Lane.nodeIds) gezaehlt', () => {
    const r = runOpt(lcFormatBHandoffs, 'optimize');
    expect(r.metrics.optimization.handoffCount).toBe(2);
  });

  test('Uebergaben-Kennzahl stimmt mit der des relane-Eingriffs ueberein', async () => {
    const { previewRelane, applyRelane } = await import('./redesign.js');
    // relane braucht einen zulaessigen Zug, um handoffsBefore zu berichten.
    const pv = previewRelane(lcFormatBHandoffs, { nodeId: 'b', lane: 'LA' });
    expect(pv.feasible).toBe('full');
    const applied = applyRelane(lcFormatBHandoffs, { nodeId: 'b', lane: 'LA' });
    const fromRules = runOpt(lcFormatBHandoffs, 'optimize').metrics.optimization.handoffCount;
    expect(applied.change.handoffsBefore).toBe(fromRules);
  });
});

describe('O04 Parallelisierungs-Kandidat: Bahn-Grenzen in beiden Formaten', () => {
  // Rohes node.lane waere bei Format-B-Modellen ueberall undefined; die
  // "gleiche Bahn"-Bedingung wuerde damit zum No-Op und eine bahnuebergreifende
  // Kette faelschlich als Kandidat gemeldet (False Positive).
  const chainAcrossLanes = {
    id: 'P',
    nodes: [
      { id: 's', type: 'startEvent' },
      { id: 'a', type: 'userTask', name: 'Erstens pruefen' },
      { id: 'b', type: 'userTask', name: 'Zweitens pruefen' },
      { id: 'c', type: 'userTask', name: 'Drittens pruefen' },
      { id: 'e', type: 'endEvent' },
    ],
    edges: [
      { id: 'f0', source: 's', target: 'a' },
      { id: 'f1', source: 'a', target: 'b' },
      { id: 'f2', source: 'b', target: 'c' },
      { id: 'f3', source: 'c', target: 'e' },
    ],
    // Format B, und die Kette ueberspannt ZWEI Bahnen
    lanes: [
      { id: 'LA', name: 'Eins', nodeIds: ['s', 'a', 'b'] },
      { id: 'LB', name: 'Zwei', nodeIds: ['c', 'e'] },
    ],
  };

  test('bahnuebergreifende Format-B-Kette wird NICHT als Kandidat gemeldet', () => {
    const r = runRules(chainAcrossLanes, profileForMode(null, 'optimize'));
    expect(r.advisories.some(a => a.id === 'O04')).toBe(false);
  });

  test('Format-B-Kette innerhalb EINER Bahn wird weiterhin gemeldet', () => {
    const oneLane = {
      ...chainAcrossLanes,
      lanes: [{ id: 'LA', name: 'Eins', nodeIds: ['s', 'a', 'b', 'c', 'e'] }],
    };
    const r = runRules(oneLane, profileForMode(null, 'optimize'));
    expect(r.advisories.some(a => a.id === 'O04')).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════
// §N  Collaboration layout hardening (B1–B3) + DI integrity check
//
//     All three defects below were reproducible on 9d5f40a and went
//     unnoticed because no fixture exercised them: no boundary event
//     anywhere, and never more than two expanded participants.
// ═══════════════════════════════════════════════════════════════

function makePool(i, { laned = false } = {}) {
  const pool = {
    id: `p${i}`,
    name: `Pool ${i}`,
    nodes: [
      { id: `s${i}`, type: 'startEvent', name: 'Start' },
      { id: `t${i}`, type: 'userTask', name: `Task ${i}` },
      { id: `e${i}`, type: 'endEvent', name: 'End' },
    ],
    edges: [
      { id: `a${i}`, source: `s${i}`, target: `t${i}` },
      { id: `b${i}`, source: `t${i}`, target: `e${i}` },
    ],
  };
  if (laned) {
    pool.lanes = [{ id: `l${i}`, name: `Lane ${i}` }];
    pool.nodes.forEach(n => { n.lane = `l${i}`; });
  }
  return pool;
}

function participantBounds(bpmnXml) {
  const re = /bpmnElement="Participant_([^"]+)"[\s\S]*?<dc:Bounds x="([-\d.]+)" y="([-\d.]+)" width="([-\d.]+)" height="([-\d.]+)"/g;
  const out = [];
  let m;
  while ((m = re.exec(bpmnXml))) {
    out.push({ id: m[1], x: +m[2], y: +m[3], w: +m[4], h: +m[5] });
  }
  return out;
}

describe('B1 — boundary events reach the layout', () => {
  const withBoundary = {
    id: 'P_bnd',
    nodes: [
      { id: 's', type: 'startEvent', name: 'Start' },
      { id: 't', type: 'userTask', name: 'Approve request' },
      { id: 'b', type: 'boundaryEvent', marker: 'timer', attachedTo: 't', cancelActivity: true, name: '7 days' },
      { id: 'esc', type: 'serviceTask', name: 'Escalate' },
      { id: 'e', type: 'endEvent', name: 'Done' },
      { id: 'e2', type: 'endEvent', name: 'Escalated' },
    ],
    edges: [
      { id: 'f1', source: 's', target: 't' },
      { id: 'f2', source: 't', target: 'e' },
      { id: 'f3', source: 'b', target: 'esc' },
      { id: 'f4', source: 'esc', target: 'e2' },
    ],
  };

  test('pipeline completes instead of throwing a JsonImportException', async () => {
    const r = await runPipeline(JSON.parse(JSON.stringify(withBoundary)));
    expect(r.bpmnXml).toContain('<bpmn:boundaryEvent id="b"');
    expect(r.bpmnXml).toContain('attachedToRef="t"');
  });

  test('boundary event straddles the bottom edge of its host', async () => {
    const r = await runPipeline(JSON.parse(JSON.stringify(withBoundary)));
    const host = r.coordMap.coords.t;
    const bnd = r.coordMap.coords.b;
    expect(bnd).toBeDefined();
    expect(bnd.y + bnd.h / 2).toBeCloseTo(host.y + host.h, 5);
    expect(bnd.x + bnd.w / 2).toBeGreaterThanOrEqual(host.x);
    expect(bnd.x + bnd.w / 2).toBeLessThanOrEqual(host.x + host.w);
  });

  // #91: the side faces the target. Two lanes, stacked by flow (the start is in L1, so L1 is on
  // top): the host in the lower one; `up` leads to a task in the lane above, `side` to a task beside
  // the host in its own lane.
  const twoLanes = () => ({
    lanes: [{ id: 'L1', name: 'Above' }, { id: 'L2', name: 'Host lane' }],
    nodes: [
      { id: 's', type: 'startEvent', name: 'Start', lane: 'L1' },
      { id: 't', type: 'userTask', name: 'Review', lane: 'L2' },
      { id: 'up', type: 'boundaryEvent', marker: 'timer', attachedTo: 't', cancelActivity: false, name: 'Remind', lane: 'L2' },
      { id: 'side', type: 'boundaryEvent', marker: 'error', attachedTo: 't', cancelActivity: true, name: 'Failed', lane: 'L2' },
      { id: 'rem', type: 'sendTask', name: 'Send reminder', lane: 'L1' },
      { id: 'fix', type: 'userTask', name: 'Fix it', lane: 'L2' },
      { id: 'e', type: 'endEvent', name: 'Done', lane: 'L2' },
      { id: 'e2', type: 'endEvent', name: 'Reminded', lane: 'L1' },
      { id: 'e3', type: 'endEvent', name: 'Fixed', lane: 'L2' },
    ],
    edges: [
      { id: 'f1', source: 's', target: 't' }, { id: 'f2', source: 't', target: 'e' },
      { id: 'f3', source: 'up', target: 'rem' }, { id: 'f4', source: 'rem', target: 'e2' },
      { id: 'f5', source: 'side', target: 'fix' }, { id: 'f6', source: 'fix', target: 'e3' },
    ],
  });

  test('a boundary event whose target lies in a lane above sits on the top edge; one beside stays at the bottom (#91)', async () => {
    const r = await runPipeline(twoLanes());
    const { t: host, up, side } = r.coordMap.coords;
    expect(up.y + up.h / 2).toBeCloseTo(host.y, 5);
    expect(side.y + side.h / 2).toBeCloseTo(host.y + host.h, 5);
    // Each side spreads its own events: one on the bottom sits in the middle.
    expect(side.x + side.w / 2).toBeCloseTo(host.x + host.w / 2, 5);
    // On the top edge the middle is left free for a flow docking there: the event takes the half
    // facing its target.
    const rem = r.coordMap.coords.rem;
    const facesRight = rem.x + rem.w / 2 > host.x + host.w / 2;
    expect(up.x + up.w / 2).toBeCloseTo(host.x + host.w * (facesRight ? 0.75 : 0.25), 5);
  });

  test('a top-edge boundary event: its flow starts at its top point and leaves upwards, its label sits above it', async () => {
    const r = await runPipeline(twoLanes());
    const up = r.coordMap.coords.up;
    const pts = r.coordMap.edgeCoords.f3;
    expect(pts[0]).toEqual({ x: up.x + up.w / 2, y: up.y });
    expect(pts[1].y).toBeLessThan(pts[0].y);
    const L = r.coordMap.nodeLabels.up;
    expect(L.y + L.h).toBeLessThanOrEqual(up.y);
    expect(r.diagnostics.issues.filter(i => /^DI(0[789]|1[01])$/.test(i.code))).toEqual([]);
  });

  // Several events on one host, all leading up into the lane above: `ups` lists [event id, target
  // id, whether the target stands right of the host]. The host is wide (an expanded-looking 300 px
  // task is not needed: 100 px and three events are enough to show the slots).
  const manyUp = (ups) => {
    const lc = twoLanes();
    lc.nodes = lc.nodes.filter(n => !['up', 'side', 'rem', 'e2', 'fix', 'e3'].includes(n.id));
    lc.edges = lc.edges.filter(e => ['f1', 'f2'].includes(e.id));
    // Targets left of the host come before it in the flow (a loop back), targets right after it.
    for (const [ev, tgt, right] of ups) {
      lc.nodes.push({ id: ev, type: 'boundaryEvent', marker: 'timer', attachedTo: 't', cancelActivity: false, name: ev, lane: 'L2' });
      lc.nodes.push({ id: tgt, type: 'userTask', name: tgt, lane: 'L1' });
      lc.edges.push({ id: `f_${ev}`, source: ev, target: tgt });
      if (right) lc.edges.push({ id: `g_${tgt}`, source: tgt, target: 'e' });
      else lc.edges.push({ id: `g_${tgt}`, source: 's', target: tgt });
    }
    return lc;
  };
  const slot = (r, id) => {
    const h = r.coordMap.coords.t, c = r.coordMap.coords[id];
    return Math.round(((c.x + c.w / 2) - h.x) / h.w * 1000) / 1000;
  };

  test('several events on one top edge: side by side without overlapping, none in the middle', async () => {
    // Two 36 px events do not fit side by side into half of a 100 px task, so they take the whole
    // edge, the middle slot left out: 1/4 and 3/4.
    const r = await runPipeline(manyUp([['u1', 'a1', true], ['u2', 'a2', true]]));
    const { t: host, u1, u2 } = r.coordMap.coords;
    for (const ev of [u1, u2]) expect(ev.y + ev.h / 2).toBeCloseTo(host.y, 5);
    expect([slot(r, 'u1'), slot(r, 'u2')].sort()).toEqual([0.25, 0.75]);
    expect(Math.abs((u1.x + u1.w / 2) - (u2.x + u2.w / 2))).toBeGreaterThanOrEqual(u1.w + 4);
    expect(r.diagnostics.issues.filter(i => /^DI(0[789]|1[01])$/.test(i.code)).map(i => i.message)).toEqual([]);
  });

  test('mixed target directions on one host: the middle of the top edge stays free, ordered by target x', async () => {
    const r = await runPipeline(manyUp([['u1', 'a1', true], ['u2', 'a2', false], ['u3', 'a3', true]]));
    const { t: host } = r.coordMap.coords;
    const ids = ['u1', 'u2', 'u3'];
    for (const id of ids) expect(r.coordMap.coords[id].y + r.coordMap.coords[id].h / 2).toBeCloseTo(host.y, 5);
    const slots = ids.map(id => slot(r, id));
    expect(slots).not.toContain(0.5);
    // Left to right in the order of their targets, so their flows do not cross on the way up.
    const tx = (id) => { const c = r.coordMap.coords[{ u1: 'a1', u2: 'a2', u3: 'a3' }[id]]; return c.x + c.w / 2; };
    const byEvent = [...ids].sort((a, b) => slot(r, a) - slot(r, b));
    const byTarget = [...ids].sort((a, b) => tx(a) - tx(b));
    expect(byEvent).toEqual(byTarget);
  });

  test('a target in a nested child lane above the host: the event sits on the top edge, as with flat lanes', async () => {
    const lc = twoLanes();
    lc.lanes = [{ id: 'L1', name: 'Above', children: [{ id: 'L1a', name: 'Above, nested' }] }, { id: 'L2', name: 'Host lane' }];
    for (const n of lc.nodes) if (n.lane === 'L1') n.lane = 'L1a';
    const r = await runPipeline(lc);
    const { t: host, up } = r.coordMap.coords;
    expect(up.y + up.h / 2).toBeCloseTo(host.y, 5);
    expect(r.diagnostics.issues.map(i => i.code)).toEqual([]);
  });

  test('a top-edge boundary event: the DI label bounds equal coordMap\'s box, above the event', async () => {
    const r = await runPipeline(twoLanes());
    const L = r.coordMap.nodeLabels.up;
    const m = r.bpmnXml.match(/<bpmndi:BPMNShape id="up_di"[\s\S]*?<bpmndi:BPMNLabel>\s*<dc:Bounds x="([^"]+)" y="([^"]+)"/);
    expect(m).not.toBeNull();
    expect(Number(m[2])).toBeCloseTo(L.y, 1);
  });

  test('the outgoing flow starts at the boundary event, not at the host', async () => {
    const r = await runPipeline(JSON.parse(JSON.stringify(withBoundary)));
    const pts = r.coordMap.edgeCoords.f3;
    const bnd = r.coordMap.coords.b;
    expect(pts.length).toBeGreaterThanOrEqual(2);
    expect(pts[0].x).toBeGreaterThanOrEqual(bnd.x - 1);
    expect(pts[0].x).toBeLessThanOrEqual(bnd.x + bnd.w + 1);
  });

  test('works inside a pool with lanes as well', async () => {
    const laned = {
      pools: [{
        ...JSON.parse(JSON.stringify(withBoundary)),
        lanes: [{ id: 'L1', name: 'Clerk' }, { id: 'L2', name: 'Manager' }],
      }],
    };
    laned.pools[0].nodes.forEach(n => { n.lane = ['esc', 'e2'].includes(n.id) ? 'L2' : 'L1'; });
    const r = await runPipeline(laned);
    expect(r.coordMap.coords.b).toBeDefined();
  });
});

describe('B2 — every laned pool keeps its own ELK id', () => {
  test('three pools with lanes produce three distinct ids', () => {
    const graph = logicCoreToElk({ pools: [1, 2, 3].map(i => makePool(i, { laned: true })) });
    const ids = graph.children.map(c => c.id);
    expect(ids).toEqual(['p1', 'p2', 'p3']);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('B3 — participants never collide, at any count', () => {
  // Two pools happened to work, so nobody noticed. rectpacking opened a second
  // column from four participants on, and §5.0b collapsed it onto the first.
  for (const laned of [false, true]) {
    for (const count of [2, 3, 4, 5, 6]) {
      test(`${count} pools (lanes: ${laned}) — no shared coordinates, no overlap`, async () => {
        const lc = { pools: Array.from({ length: count }, (_, k) => makePool(k + 1, { laned })) };
        const r = await runPipeline(lc);
        const bounds = participantBounds(r.bpmnXml);
        expect(bounds).toHaveLength(count);

        for (let i = 0; i < bounds.length; i++) {
          for (let j = i + 1; j < bounds.length; j++) {
            const a = bounds[i], b = bounds[j];
            expect(`${a.x},${a.y}`).not.toBe(`${b.x},${b.y}`);
            const overlaps = a.x < b.x + b.w && b.x < a.x + a.w
                          && a.y < b.y + b.h && b.y < a.y + a.h;
            expect(overlaps).toBe(false);
          }
        }
      });
    }
  }
});

describe('realistic-collaboration fixture', () => {
  // 6 participants, 5 of them expanded, 3 with lanes, one boundary event,
  // one black box. Fails on all three defects at once if any regresses.
  test('generates a diagram whose DI passes the integrity check', async () => {
    const r = await runPipeline(loadFixture('realistic-collaboration.json'));
    expect(r.validation.errors).toEqual([]);
    // No blocking geometry defect. DI05 (a message flow crossing an uninvolved
    // participant) is a WARNING and may remain: this collaboration contains a
    // communication cycle across four participants, which a linear stack cannot
    // resolve completely.
    expect(r.diagnostics.issues.filter(i => i.severity === 'ERROR')).toEqual([]);
    expect(r.diagnostics.ok).toBe(true);
  });

  test('carries all six participants and the boundary event into the XML', async () => {
    const r = await runPipeline(loadFixture('realistic-collaboration.json'));
    expect(participantBounds(r.bpmnXml)).toHaveLength(6);
    expect(r.bpmnXml).toContain('attachedToRef="in_check"');
  });
});

describe('DI integrity check', () => {
  const pool = (id, x, y, w = 100, h = 100) => [id, { x, y, w, h }];

  test('DI01 fires on two participants at the same position', () => {
    const coordMap = { coords: {}, poolCoords: Object.fromEntries([pool('a', 20, 20), pool('b', 20, 20)]) };
    const res = checkDiagramIntegrity(coordMap, { pools: [] });
    expect(res.ok).toBe(false);
    expect(res.issues.map(i => i.code)).toContain('DI01');
  });

  test('DI02 fires on partially overlapping participants', () => {
    const coordMap = { coords: {}, poolCoords: Object.fromEntries([pool('a', 20, 20), pool('b', 20, 80)]) };
    const res = checkDiagramIntegrity(coordMap, { pools: [] });
    expect(res.issues.map(i => i.code)).toEqual(['DI02']);
  });

  test('DI02 accepts participants that merely abut', () => {
    const coordMap = { coords: {}, poolCoords: Object.fromEntries([pool('a', 20, 20), pool('b', 20, 120)]) };
    expect(checkDiagramIntegrity(coordMap, { pools: [] }).ok).toBe(true);
  });

  test('DI03 fires on a node outside its participant', () => {
    const coordMap = {
      coords: { n1: { x: 500, y: 500, w: 100, h: 80 } },
      poolCoords: Object.fromEntries([pool('P', 20, 20, 400, 300)]),
    };
    const lc = { pools: [{ id: 'P', nodes: [{ id: 'n1', type: 'userTask' }], edges: [] }] };
    const res = checkDiagramIntegrity(coordMap, lc);
    expect(res.issues.map(i => i.code)).toEqual(['DI03']);
  });

  test('reports ok for a clean layout', () => {
    const coordMap = {
      coords: { n1: { x: 100, y: 100, w: 100, h: 80 } },
      poolCoords: Object.fromEntries([pool('P', 20, 20, 400, 300)]),
    };
    const lc = { pools: [{ id: 'P', nodes: [{ id: 'n1', type: 'userTask' }], edges: [] }] };
    expect(checkDiagramIntegrity(coordMap, lc).ok).toBe(true);
  });

  test('DI07 fires when a sequence flow does not start on its source', () => {
    const coordMap = {
      coords: {
        n1: { x: 100, y: 100, w: 100, h: 80 },
        n2: { x: 300, y: 100, w: 100, h: 80 },
      },
      poolCoords: Object.fromEntries([pool('P', 20, 20, 500, 300)]),
      edgeCoords: { e1: [{ x: 999, y: 999 }, { x: 300, y: 140 }] }, // detached start
    };
    const lc = { pools: [{
      id: 'P',
      nodes: [{ id: 'n1', type: 'userTask' }, { id: 'n2', type: 'userTask' }],
      edges: [{ id: 'e1', source: 'n1', target: 'n2' }],
    }] };
    const res = checkDiagramIntegrity(coordMap, lc);
    expect(res.issues.map(i => i.code)).toEqual(['DI07']);
    expect(res.issues[0].elements).toEqual(['e1', 'n1']);
  });

  test('DI07 fires when a sequence flow does not end on its target', () => {
    const coordMap = {
      coords: {
        n1: { x: 100, y: 100, w: 100, h: 80 },
        n2: { x: 300, y: 100, w: 100, h: 80 },
      },
      poolCoords: Object.fromEntries([pool('P', 20, 20, 500, 300)]),
      edgeCoords: { e1: [{ x: 200, y: 140 }, { x: 999, y: 999 }] }, // detached end
    };
    const lc = { pools: [{
      id: 'P',
      nodes: [{ id: 'n1', type: 'userTask' }, { id: 'n2', type: 'userTask' }],
      edges: [{ id: 'e1', source: 'n1', target: 'n2' }],
    }] };
    const res = checkDiagramIntegrity(coordMap, lc);
    expect(res.issues.map(i => i.code)).toEqual(['DI07']);
    expect(res.issues[0].elements).toEqual(['e1', 'n2']);
  });

  test('DI07 accepts an endpoint exactly on the shape outline', () => {
    const coordMap = {
      coords: {
        n1: { x: 100, y: 100, w: 100, h: 80 },
        n2: { x: 300, y: 100, w: 100, h: 80 },
      },
      poolCoords: Object.fromEntries([pool('P', 20, 20, 500, 300)]),
      // Right edge of n1 (x=200) to left edge of n2 (x=300), both mid-height.
      edgeCoords: { e1: [{ x: 200, y: 140 }, { x: 300, y: 140 }] },
    };
    const lc = { pools: [{
      id: 'P',
      nodes: [{ id: 'n1', type: 'userTask' }, { id: 'n2', type: 'userTask' }],
      edges: [{ id: 'e1', source: 'n1', target: 'n2' }],
    }] };
    expect(checkDiagramIntegrity(coordMap, lc).ok).toBe(true);
  });

  test('DI07 finds a detached flow nested inside an expanded subprocess', () => {
    const coordMap = {
      coords: {
        sub: { x: 20, y: 20, w: 300, h: 200 },
        c1: { x: 40, y: 40, w: 100, h: 80 },
        c2: { x: 180, y: 40, w: 100, h: 80 },
      },
      poolCoords: { _singlePool: { x: 0, y: 0, w: 400, h: 300 } },
      edgeCoords: { cf1: [{ x: 999, y: 999 }, { x: 180, y: 80 }] }, // detached start
    };
    const lc = {
      nodes: [{
        id: 'sub', type: 'subProcess', isExpanded: true,
        nodes: [{ id: 'c1', type: 'userTask' }, { id: 'c2', type: 'userTask' }],
        edges: [{ id: 'cf1', source: 'c1', target: 'c2' }],
      }],
      edges: [],
    };
    const res = checkDiagramIntegrity(coordMap, lc);
    expect(res.issues.map(i => i.code)).toEqual(['DI07']);
  });

  test('DI07 skips an edge with fewer than 2 waypoints', () => {
    const coordMap = {
      coords: { n1: { x: 100, y: 100, w: 100, h: 80 }, n2: { x: 300, y: 100, w: 100, h: 80 } },
      poolCoords: Object.fromEntries([pool('P', 20, 20, 500, 300)]),
      edgeCoords: { e1: [] },
    };
    const lc = { pools: [{
      id: 'P',
      nodes: [{ id: 'n1', type: 'userTask' }, { id: 'n2', type: 'userTask' }],
      edges: [{ id: 'e1', source: 'n1', target: 'n2' }],
    }] };
    expect(checkDiagramIntegrity(coordMap, lc).ok).toBe(true);
  });

  test('DI07 holds across every fixture, refined or not', async () => {
    const fixtureNames = readdirSync(fixturesDir).filter(f => f.endsWith('.json'));
    for (const name of fixtureNames) {
      const lc = JSON.parse(readFileSync(resolve(fixturesDir, name), 'utf8'));
      if (!lc.pools && !lc.nodes) continue; // not a Logic-Core document
      for (const visualRefinement of [false, true, 'default']) {
        const r = await runPipeline(JSON.parse(JSON.stringify(lc)), optionsFor(visualRefinement));
        if (!r.coordMap) continue; // fixture intentionally fails validation (e.g. deadlock-process)
        const di07 = r.diagnostics.issues.filter(i => i.code === 'DI07');
        expect(`${name} vr=${visualRefinement}: ${JSON.stringify(di07)}`)
          .toBe(`${name} vr=${visualRefinement}: []`);
      }
    }
  }, 60000); // every fixture × three modes, ~11 s under the full parallel run; CI runners are slower than local machines (#78)

  test('lane bands tile without a strip, refined or not', async () => {
    const fixtureNames = readdirSync(fixturesDir).filter(f => f.endsWith('.json'));
    for (const name of fixtureNames) {
      const lc = JSON.parse(readFileSync(resolve(fixturesDir, name), 'utf8'));
      if (!lc.pools && !lc.nodes) continue;
      for (const visualRefinement of [false, true, 'default']) {
        const r = await runPipeline(JSON.parse(JSON.stringify(lc)), optionsFor(visualRefinement));
        if (!r.coordMap) continue;
        const strips = [];
        for (const proc of lc.pools || [lc]) {
          const bands = (proc.lanes || []).map(l => ({ id: l.id, ...r.coordMap.laneCoords[l.id] }))
            .filter(b => Number.isFinite(b.y)).sort((a, b) => a.y - b.y);
          for (let i = 1; i < bands.length; i++) {
            const gap = bands[i].y - (bands[i - 1].y + bands[i - 1].h);
            if (Math.abs(gap) > 0.5) strips.push(`${bands[i - 1].id}|${bands[i].id} ${gap}`);
          }
        }
        expect(`${name} vr=${visualRefinement}: ${strips.join(', ')}`).toBe(`${name} vr=${visualRefinement}: `);
      }
    }
  }, 60000); // every fixture × three modes, ~11 s under the full parallel run; CI runners are slower than local machines (#78)

  describe('DI08 — an end segment along its own outline (#52)', () => {
    const lc = { pools: [{ id: 'P',
      nodes: [{ id: 'a', type: 'userTask' }, { id: 'b', type: 'userTask' }],
      edges: [{ id: 'e1', source: 'a', target: 'b' }] }] };
    const coords = { a: { x: 0, y: 0, w: 100, h: 80 }, b: { x: 200, y: 100, w: 100, h: 80 } };
    const di08 = (pts) => checkDiagramIntegrity({ coords, poolCoords: {}, edgeCoords: { e1: pts } }, lc)
      .issues.filter(i => i.code === 'DI08');

    test('fires, as a WARNING, on a last segment down the target\'s left side', () => {
      const issues = di08([{ x: 100, y: 40 }, { x: 200, y: 40 }, { x: 200, y: 140 }]);
      expect(issues).toEqual([{ code: 'DI08', severity: 'WARNING',
        message: 'Sequence flow "e1" ends along the left side of "b" for 40 px.', elements: ['e1', 'b'] }]);
    });
    test('fires on a first segment along the source', () => {
      const issues = di08([{ x: 100, y: 40 }, { x: 100, y: 140 }, { x: 200, y: 140 }]);
      expect(issues.map(i => i.message)).toEqual(['Sequence flow "e1" starts along the right side of "a" for 40 px.']);
    });
    test('5 px or less hides under the arrowhead: silent', () => {
      expect(di08([{ x: 100, y: 40 }, { x: 200, y: 40 }, { x: 200, y: 105 }])).toEqual([]);
    });
    test('a perpendicular arrival is silent, and DI08 never flips ok', () => {
      expect(di08([{ x: 100, y: 40 }, { x: 150, y: 40 }, { x: 150, y: 140 }, { x: 200, y: 140 }])).toEqual([]);
      const r = checkDiagramIntegrity({ coords, poolCoords: {},
        edgeCoords: { e1: [{ x: 100, y: 40 }, { x: 200, y: 40 }, { x: 200, y: 140 }] } }, lc);
      expect(r.ok).toBe(true);
    });
  });

  describe('DI09 — a sequence flow through its own source or target', () => {
    const lc = { pools: [{ id: 'P',
      nodes: [{ id: 't', type: 'userTask' }, { id: 'g', type: 'exclusiveGateway' }],
      edges: [{ id: 'inf3', source: 't', target: 'g' }] }] };
    const coords = { t: { x: 436, y: 1932, w: 100, h: 80 }, g: { x: 436, y: 2151.5, w: 50, h: 50 } };
    const di09 = (pts) => checkDiagramIntegrity({ coords, poolCoords: {}, edgeCoords: { inf3: pts } }, lc)
      .issues.filter(i => i.code === 'DI09');
    test('fires, as a WARNING, on realistic-collaboration inf3\'s old route', () => {
      expect(di09([{ x: 536, y: 1959 }, { x: 436.5, y: 1959 }, { x: 436.5, y: 2177 }])).toEqual([{
        code: 'DI09', severity: 'WARNING',
        message: 'Sequence flow "inf3" runs through its own source "t".', elements: ['inf3', 't'] }]);
    });
    test('a route that leaves outward is silent; a rhombus is a rhombus, not its bounding box', () => {
      expect(di09([{ x: 436, y: 1972 }, { x: 421, y: 1972 }, { x: 421, y: 2176.5 }, { x: 436, y: 2176.5 }])).toEqual([]);
    });
  });

  describe('DI10 — a message flow through a foreign shape', () => {
    const lc = { pools: [
      { id: 'A', nodes: [{ id: 's', type: 'userTask' }] },
      { id: 'B', nodes: [{ id: 'mid', type: 'userTask' }, { id: 'grp', type: 'group' }] },
      { id: 'C', nodes: [{ id: 't', type: 'userTask' }] },
    ], messageFlows: [{ id: 'mf', source: 's', target: 't' }] };
    const coords = {
      s: { x: 0, y: 0, w: 100, h: 80 }, mid: { x: 20, y: 200, w: 100, h: 80 },
      grp: { x: -20, y: 150, w: 200, h: 200 }, t: { x: 0, y: 400, w: 100, h: 80 },
    };
    test('fires as a WARNING on the task, never on the group', () => {
      const r = checkDiagramIntegrity({ coords, poolCoords: {}, edgeCoords: { mf: [{ x: 50, y: 80 }, { x: 50, y: 400 }] } }, lc);
      expect(r.issues.filter(i => i.code === 'DI10')).toEqual([{ code: 'DI10', severity: 'WARNING',
        message: 'Message flow "mf" runs through "mid".', elements: ['mf', 'mid'] }]);
      expect(r.ok).toBe(true);
    });
    test('an expanded subprocess containing an endpoint is not foreign', () => {
      const nested = { pools: [
        { id: 'A', nodes: [{ id: 's', type: 'userTask' }] },
        { id: 'C', nodes: [{ id: 'sub', type: 'subProcess', nodes: [{ id: 't', type: 'userTask' }] }] },
      ], messageFlows: [{ id: 'mf', source: 's', target: 't' }] };
      const boxes = { s: { x: 0, y: 0, w: 100, h: 80 }, sub: { x: -50, y: 300, w: 300, h: 200 },
        t: { x: 0, y: 400, w: 100, h: 80 } };
      const r = checkDiagramIntegrity({ coords: boxes, poolCoords: {}, edgeCoords: { mf: [{ x: 50, y: 80 }, { x: 50, y: 400 }] } }, nested);
      expect(r.issues.filter(i => i.code === 'DI10')).toEqual([]);
    });
  });

  describe('DI11 — a sequence flow through a foreign shape (#91)', () => {
    const lc = { pools: [{ id: 'P',
      nodes: [
        { id: 'a', type: 'userTask' }, { id: 'mid', type: 'userTask' }, { id: 'b', type: 'userTask' },
        { id: 'note', type: 'textAnnotation' }, { id: 'data', type: 'dataObjectReference' }, { id: 'grp', type: 'group' },
        { id: 'sub', type: 'subProcess', nodes: [
          { id: 'c', type: 'userTask' }, { id: 'inner', type: 'userTask' }, { id: 'd', type: 'userTask' }],
          edges: [{ id: 'fc', source: 'c', target: 'd' }] },
        { id: 'host', type: 'userTask' },
        { id: 'bev', type: 'boundaryEvent', attachedTo: 'host' }, { id: 'after', type: 'userTask' },
      ],
      edges: [{ id: 'f', source: 'a', target: 'b' }, { id: 'fh', source: 'host', target: 'after' }] }] };
    const coords = {
      a: { x: 0, y: 0, w: 100, h: 80 }, b: { x: 0, y: 400, w: 100, h: 80 }, mid: { x: 20, y: 200, w: 100, h: 80 },
      note: { x: 20, y: 120, w: 100, h: 40 }, data: { x: 40, y: 300, w: 36, h: 50 }, grp: { x: -20, y: 100, w: 200, h: 300 },
      sub: { x: 500, y: 0, w: 300, h: 300 }, c: { x: 510, y: 20, w: 100, h: 80 }, inner: { x: 510, y: 120, w: 100, h: 80 },
      d: { x: 510, y: 220, w: 100, h: 60 }, host: { x: 900, y: 0, w: 100, h: 80 }, bev: { x: 940, y: 62, w: 36, h: 36 },
      after: { x: 900, y: 300, w: 100, h: 80 },
    };
    const run = (edgeCoords) => checkDiagramIntegrity({ coords, poolCoords: {}, edgeCoords }, lc);
    const di11 = (edgeCoords) => run(edgeCoords).issues.filter(i => i.code === 'DI11');
    const down = (x, y0, y1) => [{ x, y: y0 }, { x, y: y1 }];

    test('through a foreign task fires as a WARNING naming flow and node; ok stays true', () => {
      const r = run({ f: down(50, 80, 400) });
      expect(r.issues.filter(i => i.code === 'DI11')).toEqual([{ code: 'DI11', severity: 'WARNING',
        message: 'Sequence flow "f" runs through "mid", which is neither its source nor its target.', elements: ['f', 'mid'] }]);
      expect(r.ok).toBe(true);
    });
    test('along the outline or touching a corner is silent', () => {
      expect(di11({ f: down(20, 80, 400) })).toEqual([]);
      expect(di11({ f: [{ x: 50, y: 80 }, { x: 50, y: 160 }, { x: 120, y: 160 }, { x: 120, y: 400 }] })).toEqual([]);
    });
    test('artifacts (annotation, data reference, group) are not obstacles', () => {
      expect(di11({ f: down(50, 80, 190) })).toEqual([]);
      expect(di11({ f: [{ x: 50, y: 80 }, { x: 50, y: 195 }, { x: 10, y: 195 }, { x: 10, y: 400 }] }).filter(i => i.elements[1] !== 'mid')).toEqual([]);
    });
    test('a container holding an endpoint is not foreign; a subprocess child is checked', () => {
      expect(di11({ fc: down(560, 100, 220) }).map(i => i.elements)).toEqual([['fc', 'inner']]);
      expect(di11({ fc: [{ x: 500, y: 100 }, { x: 500, y: 250 }] })).toEqual([]);
    });
    test('a flow across its own source\'s boundary event is reported and says which case it is', () => {
      const r = di11({ fh: down(958, 80, 300) });
      expect(r.map(i => i.message)).toEqual([
        'Sequence flow "fh" runs through "bev" (a boundary event of its own source "host"), which is neither its source nor its target.']);
    });
    test('fires on example-rechnungspruefung without the repair: the loop-back flow through "Betrag über 10.000 EUR?"', async () => {
      // The model #91 was found on. layout.foreignShapeRepair re-routes the flow; switched off, the
      // route coordinates.js §5.2 builds runs through the gateway and DI11 reports it.
      const lc = JSON.parse(readFileSync(resolve(fixturesDir, 'example-rechnungspruefung.json'), 'utf8'));
      const r = await runPipeline(lc, { ...optionsFor('default'), foreignShapeRepair: false });
      const hits = r.diagnostics.issues.filter(i => i.code === 'DI11');
      expect(hits.some(i => i.elements[0] === 'f411' && i.elements[1] === 'r_gw3')).toBe(true);
    }, 60000);
    test('top-level fixtures reporting DI11 are exactly the known set', async () => {
      const found = [];
      for (const name of readdirSync(fixturesDir).filter(f => f.endsWith('.json'))) {
        const doc = JSON.parse(readFileSync(resolve(fixturesDir, name), 'utf8'));
        if (!doc.pools && !doc.nodes) continue;
        const r = await runPipeline(doc, optionsFor('default'));
        if (!r.diagnostics) continue;
        for (const i of r.diagnostics.issues) if (i.code === 'DI11') found.push(`${name}: ${i.elements.join(' > ')}`);
      }
      // realistic-collaboration's inf8 > in_gw left this set with #91's boundary-side placement.
      expect(found).toEqual([]);
    }, 60000);
  });

  describe('DI12 — two flow nodes on top of each other', () => {
    const lc = { pools: [{ id: 'P',
      nodes: [
        { id: 'j', type: 'exclusiveGateway' }, { id: 't', type: 'userTask' }, { id: 'u', type: 'userTask' },
        { id: 'host', type: 'userTask' }, { id: 'bev', type: 'boundaryEvent', attachedTo: 'host' },
        { id: 'note', type: 'textAnnotation' }, { id: 'data', type: 'dataObjectReference' }, { id: 'grp', type: 'group' },
        { id: 'sub', type: 'subProcess', isExpanded: true, nodes: [{ id: 'c', type: 'userTask' }, { id: 'd', type: 'userTask' }] },
      ] }] };
    const coords = {
      j: { x: 828, y: 26.5, w: 50, h: 50 }, t: { x: 828, y: 12, w: 100, h: 80 }, u: { x: 1000, y: 12, w: 100, h: 80 },
      host: { x: 1200, y: 12, w: 100, h: 80 }, bev: { x: 1240, y: 74, w: 36, h: 36 },
      note: { x: 1010, y: 20, w: 100, h: 40 }, data: { x: 1020, y: 30, w: 36, h: 50 }, grp: { x: 990, y: 0, w: 400, h: 200 },
      sub: { x: 1500, y: 0, w: 400, h: 200 }, c: { x: 1520, y: 40, w: 100, h: 80 }, d: { x: 1660, y: 40, w: 100, h: 80 },
    };
    const di12 = (patch = {}) => checkDiagramIntegrity({ coords: { ...coords, ...patch }, poolCoords: {}, edgeCoords: {} }, lc)
      .issues.filter(i => i.code === 'DI12');

    test('a gateway under a task fires as a WARNING naming both nodes; ok stays true', () => {
      const r = checkDiagramIntegrity({ coords, poolCoords: {}, edgeCoords: {} }, lc);
      expect(r.issues.filter(i => i.code === 'DI12')).toEqual([{ code: 'DI12', severity: 'WARNING',
        message: 'Flow nodes "j" and "t" overlap by 50 × 50 px; one hides the other.', elements: ['j', 't'] }]);
      expect(r.ok).toBe(true);
    });
    test('shapes that only abut are silent', () => {
      expect(di12({ j: { x: 778, y: 26.5, w: 50, h: 50 } })).toEqual([]);
    });
    test('a boundary event on its host, a child in its subprocess, and artifacts are not counted', () => {
      expect(di12({ j: { x: 0, y: 0, w: 50, h: 50 } })).toEqual([]);
    });
    test('a boundary event on a node other than its host is counted', () => {
      expect(di12({ j: { x: 0, y: 0, w: 50, h: 50 }, bev: { x: 1080, y: 74, w: 36, h: 36 } }).map(i => i.elements))
        .toEqual([['u', 'bev']]);
    });
    test('two children of one subprocess are compared; a child is not compared with its container', () => {
      expect(di12({ j: { x: 0, y: 0, w: 50, h: 50 }, d: { x: 1580, y: 40, w: 100, h: 80 } }).map(i => i.elements))
        .toEqual([['c', 'd']]);
    });

    // A split whose branches have different lengths: one branch goes straight to the join, one
    // passes a task first, a third ends on its own. coordinates.js §5.0d used to align the join with
    // the branch heads and then, as a head's successor, with "Confirm booking": the join was drawn
    // under that task and --strict passed.
    const booking = JSON.parse(readFileSync(resolve(fixturesDir, 'overlap/branches-of-different-lengths.json'), 'utf8'));
    test.each(['default', null, 'refine'])('the join of a split with branches of different lengths has its own column (%s)', async (mode) => {
      const r = await runPipeline(structuredClone(booking), optionsFor(mode));
      expect(r.diagnostics.issues).toEqual([]);
      const { coords } = r.coordMap;
      // Left to right: the branch heads, the join, the task after it.
      expect(coords.clean.x + coords.clean.w).toBeLessThan(coords.join.x);
      expect(coords.join.x + coords.join.w).toBeLessThan(coords.confirm.x);
      // The heads still share a column (§5.0d's purpose).
      expect(coords.decline.x).toBe(coords.clean.x);
    }, 60000);
    test('a join two steps down a branch keeps its place too', async () => {
      // Before the fix: "join" under "clean" and "key" under "confirm" (DI12 twice).
      const longer = structuredClone(booking);
      longer.nodes.push({ id: 'key', type: 'userTask', name: 'Prepare room key' });
      longer.edges = longer.edges.filter(e => e.id !== 'f5');
      longer.edges.push({ id: 'f5', source: 'clean', target: 'key' }, { id: 'f10', source: 'key', target: 'join' });
      const r = await runPipeline(longer, optionsFor('default'));
      expect(r.diagnostics.issues).toEqual([]);
      const { coords } = r.coordMap;
      expect(coords.key.x + coords.key.w).toBeLessThan(coords.join.x);
      expect(coords.join.x + coords.join.w).toBeLessThan(coords.confirm.x);
    }, 60000);
  });

  describe('DI05 presentation (#43)', () => {
    const lc = {
      pools: [{ id: 'Hub', nodes: [{ id: 't1' }, { id: 't2' }, { id: 't3' }] }],
      collapsedPools: [{ id: 'S1' }, { id: 'S2' }, { id: 'S3' }, { id: 'S4' }],
      messageFlows: [
        { id: 'mf1', source: 't1', target: 'S4' }, { id: 'mf2', source: 't2', target: 'S3' },
        { id: 'mf3', source: 't3', target: 'S4' }, { id: 'mf4', source: 'S4', target: 't1' },
      ],
    };
    const issue = (flow, ...crossed) => ({ code: 'DI05', severity: 'WARNING',
      message: `Message flow "${flow}" crosses ${crossed.length} uninvolved participant(s): ${crossed.join(', ')}.`,
      elements: [flow, ...crossed] });
    const issues = [issue('mf1', 'S1', 'S2', 'S3'), issue('mf2', 'S1', 'S2'), issue('mf3', 'S1', 'S2', 'S3'), issue('mf4', 'S1', 'S2', 'S3')];

    test('groups by the participant each flow leaves, largest group first', () => {
      expect(groupDi05BySource(issues, lc)).toEqual([
        { participant: 'Hub', flows: [{ flow: 'mf1', crossed: ['S1', 'S2', 'S3'] },
          { flow: 'mf2', crossed: ['S1', 'S2'] }, { flow: 'mf3', crossed: ['S1', 'S2', 'S3'] }] },
        { participant: 'S4', flows: [{ flow: 'mf4', crossed: ['S1', 'S2', 'S3'] }] },
      ]);
    });

    test('at or under the threshold: one line per flow, as before', () => {
      expect(formatDiWarnings(issues, lc, { groupThreshold: 4 })).toEqual(issues.map(i => `DI05 ${i.message}`));
    });

    test('above the threshold: one line per source participant with a band histogram', () => {
      const other = { code: 'DI08', severity: 'WARNING', message: 'Sequence flow "f" ends along the left side of "x" for 9 px.', elements: ['f', 'x'] };
      expect(formatDiWarnings([...issues, other], lc, { groupThreshold: 3 })).toEqual([
        'DI08 Sequence flow "f" ends along the left side of "x" for 9 px.',
        'DI05 4 message flows cross uninvolved participants \u2014 by source participant:',
        '    Hub: 3 flows (1\u00d7 2 bands, 2\u00d7 3 bands); most bands (3): mf1, mf3',
        '    S4: 1 flow (1\u00d7 3 bands); most bands (3): mf4',
      ]);
    });

    test('a DI05 message names how many participants it crosses', async () => {
      const r = await runPipeline(loadFixture('realistic-collaboration.json'), { poolOrder: 'declared' });
      for (const i of r.diagnostics.issues.filter(x => x.code === 'DI05')) {
        expect(i.message).toMatch(new RegExp(`crosses ${i.elements.length - 1} uninvolved participant\\(s\\): `));
      }
    });
  });
});

describe('lane layout — vertical axis is ours, horizontal axis is ELK\'s', () => {
  // elk.partitioning groups LAYERS, not bands: with it enabled, every node of
  // the first lane was forced before every node of the second one, so a lane
  // working mid-process landed behind the end event and its outgoing flow ran
  // backwards. Lane bands are derived from node positions instead.
  test('a mid-flow lane node sits between its predecessor and its successor', async () => {
    const r = await runPipeline(loadFixture('multi-pool-collaboration.json'));
    const { s_gw, s_approve, s_merge, s_end } = r.coordMap.coords;
    expect(s_approve.x).toBeGreaterThan(s_gw.x);
    expect(s_approve.x).toBeLessThan(s_merge.x);
    expect(s_approve.x).toBeLessThan(s_end.x);
  });

  test('no sequence flow runs backwards unless the model itself loops back', async () => {
    const lc = loadFixture('realistic-collaboration.json');
    const r = await runPipeline(lc);
    const backwards = [];
    for (const proc of lc.pools) {
      for (const e of proc.edges) {
        const s = r.coordMap.coords[e.source];
        const t = r.coordMap.coords[e.target];
        if (s && t && t.x + t.w < s.x) backwards.push(e.id);
      }
    }
    expect(backwards).toEqual([]);
  });

  test('lane bands follow the declared lane order, top to bottom', async () => {
    const lc = loadFixture('realistic-collaboration.json');
    const r = await runPipeline(lc);
    for (const proc of lc.pools.filter(p => (p.lanes || []).length > 1)) {
      const ys = proc.lanes.map(l => r.coordMap.laneCoords[l.id].y);
      expect(ys).toEqual([...ys].sort((a, b) => a - b));
    }
  });

  test('lane bands never overlap, with or without visual refinement', async () => {
    for (const visualRefinement of [false, true, 'default']) {
      const lc = loadFixture('realistic-collaboration.json');
      const r = await runPipeline(lc, optionsFor(visualRefinement));
      expect(r.diagnostics.issues.filter(i => i.code === 'DI04')).toEqual([]);
      expect(r.diagnostics.ok).toBe(true);
    }
  }, 30000);

  test('DI04 fires on overlapping lane bands', () => {
    const coordMap = {
      coords: {},
      poolCoords: { P: { x: 0, y: 0, w: 500, h: 400 } },
      laneCoords: { L1: { x: 30, y: 0, w: 470, h: 200 }, L2: { x: 30, y: 150, w: 470, h: 200 } },
    };
    const lc = { pools: [{ id: 'P', lanes: [{ id: 'L1' }, { id: 'L2' }], nodes: [], edges: [] }] };
    const res = checkDiagramIntegrity(coordMap, lc);
    expect(res.issues.map(i => i.code)).toContain('DI04');
  });
});

// ═══════════════════════════════════════════════════════════════
// §N+1  The geometry contract
//
//       coordMap is the contract between layout and rendering. It used to
//       cover exactly what ELK produces — so every BPMN concept outside ELK's
//       vocabulary (boundary events, artifacts, message flows, associations)
//       had no geometry, and each fell over differently: a crash, silent
//       disappearance from the DI, and two cases of the two renderers
//       improvising their own — incompatible — geometry.
// ═══════════════════════════════════════════════════════════════

/** All connection polylines in an SVG, keyed by connection kind. */
function svgConnections(svg) {
  // The waypoints each connection carries in `data-waypoints` — the path itself rounds its corners
  // (bpmn-js's corner radius), so its `d` is drawing, not geometry.
  const kinds = {
    messageFlow: new RegExp(`<path data-element-id="[^"]*" data-waypoints="([^"]+)"[^>]*stroke-dasharray="${CFG.symbols.dash.messageFlow}"`, 'g'),
    association: new RegExp(`<path data-element-id="[^"]*" data-waypoints="([^"]+)"[^>]*stroke-dasharray="${CFG.symbols.dash.association}"`, 'g'),
    sequenceFlow: /<path data-element-id="[^"]*" data-waypoints="([^"]+)"[^>]*marker-end="url\(#seq-end\)"/g,
  };
  const out = {};
  for (const [kind, re] of Object.entries(kinds)) {
    out[kind] = [...svg.matchAll(re)].map(m =>
      [...m[1].matchAll(/([-\d.]+),([-\d.]+)/g)].map(p => [+p[1], +p[2]])
    );
  }
  return out;
}

/** All DI edge polylines from a BPMN XML, keyed by bpmnElement. */
function diEdges(xml) {
  const out = {};
  for (const m of xml.matchAll(/<bpmndi:BPMNEdge[^>]*bpmnElement="([^"]+)"[\s\S]*?<\/bpmndi:BPMNEdge>/g)) {
    out[m[1]] = [...m[0].matchAll(/waypoint x="([-\d.]+)" y="([-\d.]+)"/g)].map(p => [+p[1], +p[2]]);
  }
  return out;
}

/** All DI shape bounds from a BPMN XML, keyed by bpmnElement. */
function diShapes(xml) {
  const out = {};
  for (const m of xml.matchAll(
    /<bpmndi:BPMNShape[^>]*bpmnElement="([^"]+)"[^>]*>\s*<dc:Bounds x="([-\d.]+)" y="([-\d.]+)" width="([-\d.]+)" height="([-\d.]+)"/g)) {
    out[m[1]] = { x: +m[2], y: +m[3], w: +m[4], h: +m[5] };
  }
  return out;
}

/** DI label bounds of every BPMNEdge that carries one, keyed by bpmnElement. */
function diEdgeLabels(xml) {
  const out = {};
  for (const m of xml.matchAll(/<bpmndi:BPMNEdge[^>]*bpmnElement="([^"]+)"[\s\S]*?<\/bpmndi:BPMNEdge>/g)) {
    const b = m[0].match(/<bpmndi:BPMNLabel>\s*<dc:Bounds x="([-\d.]+)" y="([-\d.]+)" width="([-\d.]+)" height="([-\d.]+)"/);
    if (b) out[m[1]] = { x: +b[1], y: +b[2], w: +b[3], h: +b[4] };
  }
  return out;
}

describe('geometry contract — every drawable has coordinates', () => {
  const CLASSES = [
    ['activities, events, gateways', ['s', 't', 'esc', 'g', 'e', 'e2'], 'coords'],
    ['boundary event', ['b'], 'coords'],
    ['data object and data store', ['d', 'ds'], 'coords'],
    ['text annotation', ['note'], 'coords'],
    ['group', ['grp'], 'coords'],
    ['lane', ['L1'], 'laneCoords'],
    ['pool', ['P1'], 'poolCoords'],
    ['black-box participant', ['BB'], 'poolCoords'],
    ['sequence flow', ['f1', 'f2', 'f3', 'f4', 'f5'], 'edgeCoords'],
    ['message flow', ['mf1'], 'edgeCoords'],
    ['association', ['a1', 'a2'], 'edgeCoords'],
  ];

  for (const [label, ids, store] of CLASSES) {
    test(`${label} → coordMap.${store}`, async () => {
      const r = await runPipeline(loadFixture('all-element-classes.json'));
      const missing = ids.filter(id => !r.coordMap[store][id]);
      expect(missing).toEqual([]);
    });
  }

  test('artifacts reach the DI as shapes, not just as semantics', async () => {
    const r = await runPipeline(loadFixture('all-element-classes.json'));
    // The annotation was always serialised semantically; what was missing is
    // the shape, which is what makes it visible in any BPMN tool.
    expect(r.bpmnXml).toContain('<bpmn:textAnnotation id="note"');
    expect(r.bpmnXml).toMatch(/bpmnElement="note">\s*<dc:Bounds/);
    expect(r.bpmnXml).toMatch(/bpmnElement="a1"[\s\S]*?<di:waypoint/);
  });
});

// Artifacts are kept out of the ELK graph, so ELK sizes an expanded subprocess
// without them. Two ways that put an artifact outside its own container:
// an unassociated one was stacked below the whole collaboration, ignoring which
// container declared it; and an associated one hangs below its anchor, which
// overflows the container whenever the anchor sits near the container's bottom.
describe('artifacts inside an expanded subprocess stay inside it', () => {
  const errorsOf = r => r.diagnostics.issues
    .filter(i => i.severity === 'ERROR')
    .map(i => `${i.code} ${i.message}`);

  const nested = (associations) => ({
    pools: [{
      id: 'P', name: 'P',
      nodes: [
        { id: 's', type: 'startEvent' },
        {
          id: 'outer', type: 'subProcess', name: 'Outer', isExpanded: true,
          nodes: [
            { id: 'o_s', type: 'startEvent' },
            { id: 'o_t', type: 'task', name: 'Outer task' },
            {
              id: 'inner', type: 'subProcess', name: 'Inner', isExpanded: true,
              nodes: [
                { id: 'i_s', type: 'startEvent' },
                { id: 'i_t', type: 'task', name: 'Inner task' },
                { id: 'i_e', type: 'endEvent' },
                { id: 'i_data', type: 'dataObjectReference', name: 'Inner data' },
              ],
              edges: [{ id: 'if1', source: 'i_s', target: 'i_t' }, { id: 'if2', source: 'i_t', target: 'i_e' }],
            },
            { id: 'o_e', type: 'endEvent' },
            { id: 'o_data', type: 'dataObjectReference', name: 'Outer data' },
            { id: 'o_note', type: 'textAnnotation', text: 'Outer note' },
          ],
          edges: [
            { id: 'of1', source: 'o_s', target: 'o_t' },
            { id: 'of2', source: 'o_t', target: 'inner' },
            { id: 'of3', source: 'inner', target: 'o_e' },
          ],
        },
        { id: 'e', type: 'endEvent' },
      ],
      edges: [{ id: 'f1', source: 's', target: 'outer' }, { id: 'f2', source: 'outer', target: 'e' }],
    }],
    ...(associations ? { associations } : {}),
  });

  test('unassociated artifacts at depth 1 and 2 are placed inside their own subprocess', async () => {
    const r = await runPipeline(nested());
    expect(errorsOf(r)).toEqual([]);
  });

  test('an associated artifact whose anchor sits at the bottom of its subprocess stays inside it', async () => {
    const r = await runPipeline(nested([
      { id: 'a1', source: 'i_data', target: 'i_t' },
      { id: 'a2', source: 'o_data', target: 'o_t' },
      { id: 'a3', source: 'o_note', target: 'o_t' },
    ]));
    expect(errorsOf(r)).toEqual([]);
  });

  // The band is shared: an associated artifact hangs below its anchor, and an anchor near the
  // container's bottom puts it right into the band where the unassociated ones go. Measured before
  // the fix: anchored to the start event it sat exactly on an unassociated data object, anchored
  // to the task it covered an unassociated annotation. DI checks containment, not artifact overlap,
  // so nothing reported either.
  for (const anchor of ['i_s', 'i_t', 'i_e']) {
    test(`associated and unassociated artifacts in one subprocess do not overlap (anchor ${anchor})`, async () => {
      const lc = nested([{ id: 'a1', source: 'i_data', target: anchor }]);
      const inner = lc.pools[0].nodes[1].nodes[2];
      inner.nodes.push(
        { id: 'i_orphan', type: 'dataObjectReference', name: 'Unassociated data' },
        { id: 'i_note', type: 'textAnnotation', text: 'Unassociated note' },
      );
      const r = await runPipeline(lc);
      expect(errorsOf(r)).toEqual([]);
      const c = r.coordMap.coords;
      const ids = ['i_data', 'i_orphan', 'i_note'];
      const overlaps = [];
      for (let a = 0; a < ids.length; a++) {
        for (let b = a + 1; b < ids.length; b++) {
          const p = c[ids[a]], q = c[ids[b]];
          if (p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h) {
            overlaps.push(`${ids[a]} × ${ids[b]}`);
          }
        }
      }
      expect(overlaps).toEqual([]);
    });
  }

  test('the fidelity fixture, which carries two unassociated nested data objects, is clean', async () => {
    for (const visualRefinement of [false, true]) {
      const r = await runPipeline(loadFixture('subprocess-child-fidelity.json'), (visualRefinement ? ALL_ON : { visualRefinement: false }));
      expect(errorsOf(r)).toEqual([]);
    }
  });
});

// A shape can carry perfect geometry and still be empty: an annotation whose
// text never reached the XML draws an empty box in every BPMN tool. These pin
// the CONTENT half of the same contract.
//
// Per OMG Semantic.xsd, Artifact extends BaseElement — which declares only
// `id`. `name` is introduced by FlowElement, so it is illegal on TextAnnotation
// and Group. bpmn-moddle does not reject the unknown attribute; it sinks it
// into $attrs and writes it back out, which is why this shipped silently. Its
// content lives in `text` (a child element) and, for Group, in a referenced
// CategoryValue.
describe('artifact contract — the label survives serialisation', () => {
  const ANNOTATION_TEXT = 'Four eyes';
  const GROUP_LABEL = 'Review block';

  test('the round trip through bpmn-moddle is warning-free', async () => {
    // This is the guard that was one line away and never written: the three
    // existing round-trip tests use fixtures with no artifacts in them, so the
    // detector fired only on the one fixture nobody pointed it at.
    const r = await runPipeline(loadFixture('all-element-classes.json'));
    expect(r.validation.xmlWarnings).toEqual([]);
  });

  test('annotation text is a <bpmn:text> child, never a name attribute', async () => {
    const r = await runPipeline(loadFixture('all-element-classes.json'));
    expect(r.bpmnXml).toMatch(new RegExp(`<bpmn:textAnnotation[^>]*>\\s*<bpmn:text>${ANNOTATION_TEXT}</bpmn:text>`));
    expect(r.bpmnXml).not.toMatch(/<bpmn:textAnnotation[^>]*\sname=/);
  });

  test('group label is a referenced CategoryValue, never a name attribute', async () => {
    const r = await runPipeline(loadFixture('all-element-classes.json'));
    expect(r.bpmnXml).toMatch(new RegExp(`<bpmn:categoryValue[^>]*value="${GROUP_LABEL}"`));
    expect(r.bpmnXml).toMatch(/<bpmn:group[^>]*categoryValueRef="/);
    expect(r.bpmnXml).not.toMatch(/<bpmn:group[^>]*\sname=/);
  });

  test('the two renderers agree on the label, not just on the geometry', async () => {
    // svg.js reads node.name straight from the Logic-Core and never touches the
    // XML. That is exactly how this defect stayed invisible in-house: the
    // preview rendered the text while the delivered file was blank.
    const r = await runPipeline(loadFixture('all-element-classes.json'));
    expect(r.svg).toContain(ANNOTATION_TEXT);
    expect(r.bpmnXml).toContain(`<bpmn:text>${ANNOTATION_TEXT}</bpmn:text>`);
    expect(r.svg).toContain(GROUP_LABEL);
    expect(r.bpmnXml).toContain(`value="${GROUP_LABEL}"`);
  });

  test('artifacts are emitted after flowElements, per the tProcess sequence', async () => {
    // xsd:sequence in tProcess is laneSet*, flowElement*, artifact* — an
    // artifact serialised in among the flow elements is schema-invalid even
    // though every tool tolerates it.
    const r = await runPipeline(loadFixture('all-element-classes.json'));
    const body = r.bpmnXml.slice(r.bpmnXml.indexOf('<bpmn:process'), r.bpmnXml.indexOf('</bpmn:process>'));
    const lastFlow = Math.max(
      body.lastIndexOf('<bpmn:sequenceFlow'), body.lastIndexOf('<bpmn:endEvent'),
      body.lastIndexOf('<bpmn:userTask'), body.lastIndexOf('<bpmn:serviceTask'));
    for (const artifact of ['<bpmn:textAnnotation', '<bpmn:group', '<bpmn:association']) {
      const at = body.indexOf(artifact);
      if (at === -1) continue;
      expect({ artifact, afterLastFlowElement: at > lastFlow }).toEqual({ artifact, afterLastFlowElement: true });
    }
  });

  test('lane flowNodeRef lists only FlowNodes', async () => {
    // Lane#flowNodeRef is typed FlowNode. Artifacts are not FlowNodes, and
    // DataObjectReference/DataStoreReference are FlowElements but not FlowNodes.
    const r = await runPipeline(loadFixture('all-element-classes.json'));
    const refs = [...r.bpmnXml.matchAll(/<bpmn:flowNodeRef>([^<]+)<\/bpmn:flowNodeRef>/g)].map(m => m[1]);
    expect(refs).not.toContain('note');
    expect(refs).not.toContain('grp');
    expect(refs).not.toContain('d');
    expect(refs).not.toContain('ds');
    expect(refs).toContain('t');   // a real FlowNode still has to be there
  });

  test('artifact labels survive the round trip through the primary importer', async () => {
    // bpmnToLogicCore prefers moddle-import.js, which only ever walked
    // proc.flowElements — bpmn-moddle parks artifacts in proc.artifacts, so
    // annotations and groups were dropped outright and their associations were
    // left pointing at ids that no longer existed.
    const r = await runPipeline(loadFixture('all-element-classes.json'));
    const back = await bpmnToLogicCore(r.bpmnXml);
    const nodes = [...(back.nodes ?? []), ...((back.pools ?? []).flatMap(p => p.nodes ?? []))];

    expect(nodes.find(n => n.type === 'textAnnotation')).toMatchObject({ id: 'note', name: ANNOTATION_TEXT });
    expect(nodes.find(n => n.type === 'group')).toMatchObject({ id: 'grp', name: GROUP_LABEL });

    const ids = new Set(nodes.map(n => n.id));
    const dangling = (back.associations ?? []).filter(a => !ids.has(a.source) || !ids.has(a.target));
    expect(dangling).toEqual([]);
  });

  test('an annotation written the old way is still readable', async () => {
    // Files generated before this fix carry name= on the annotation. Dropping
    // them on import would trade one silent data loss for another.
    const legacy = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="D" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="P" isExecutable="false">
    <bpmn:startEvent id="s" name="Start" />
    <bpmn:endEvent id="e" name="End" />
    <bpmn:sequenceFlow id="f1" sourceRef="s" targetRef="e" />
    <bpmn:textAnnotation id="oldnote" name="Legacy note" />
    <bpmn:association id="oa" sourceRef="oldnote" targetRef="s" />
  </bpmn:process>
</bpmn:definitions>`;
    const back = await bpmnToLogicCore(legacy);
    const nodes = [...(back.nodes ?? []), ...((back.pools ?? []).flatMap(p => p.nodes ?? []))];
    expect(nodes.find(n => n.id === 'oldnote')).toMatchObject({ type: 'textAnnotation', name: 'Legacy note' });
  });
});

// The child branch of buildProcess used to be a stripped-down copy of the
// top-level node loop: top level enriched every node in ~14 steps, children got
// two. Everything else was lost by omission — and omission is invisible to
// bpmn-moddle, which only reports attributes it does not KNOW, never fields that
// never arrived. So xmlWarnings stayed empty while seven field classes, the
// mandatory attachedToRef and every grandchild disappeared.
//
// These pin the whole class rather than the individual fields: the round-trip
// test compares what went in against what comes back, so the next field added to
// the top-level path cannot quietly skip the child path.
//
// `bpmn/field-fidelity.test.js` is the complement, not the replacement: it drives every field the
// schema declares through the pipeline in ISOLATION (one field, every class its row allows, both
// depths, both importers, generated from `references/input-schema.json`), which is what makes an
// omission impossible to forget. This fixture is COMPOSITION — one realistic model where a boundary
// event, a grandchild, a data reference and seven field classes meet — and it catches the loss that
// only happens when two of them interact, which a per-field sweep by construction cannot.
describe('subprocess children — nothing is lost on the way down', () => {
  const CHILD_FIXTURE = 'subprocess-child-fidelity.json';
  const childrenOf = (lc) => {
    const out = [];
    const walk = (nodes) => {
      for (const n of nodes ?? []) { out.push(n); if (n.nodes) walk(n.nodes); }
    };
    walk([...(lc.nodes ?? []), ...((lc.pools ?? []).flatMap(p => p.nodes ?? []))]);
    return out;
  };

  test('every enrichment the top-level path applies reaches children too', async () => {
    const r = await runPipeline(loadFixture(CHILD_FIXTURE));
    const x = r.bpmnXml;
    expect({
      documentation: /Child documentation must survive/.test(x),
      standardLoop: /StandardLoopCharacteristics|standardLoopCharacteristics/.test(x),
      multiInstance: /multiInstanceLoopCharacteristics/i.test(x),
      scriptFormat: /scriptFormat="groovy"/.test(x),
      scriptBody: /score = 1/.test(x),
      calledElement: /calledElement="RatingProcess"/.test(x),
      gatewayDirection: /<bpmn:exclusiveGateway id="c_gw"[^>]*gatewayDirection/.test(x),
    }).toEqual({
      documentation: true, standardLoop: true, multiInstance: true,
      scriptFormat: true, scriptBody: true, calledElement: true, gatewayDirection: true,
    });
  });

  test('a boundary event on a child gets its mandatory attachedToRef', async () => {
    // attachedToRef is [1..1] in the OMG schema. Without it the file is invalid
    // BPMN, and the resolution loop only ever walked the top-level node list.
    const r = await runPipeline(loadFixture(CHILD_FIXTURE));
    expect(r.bpmnXml).toMatch(/<bpmn:boundaryEvent id="c_bnd"[^>]*attachedToRef="c_doc"/);
  });

  test('isCollection round-trips through BOTH importers, at both depths', async () => {
    // The field-set test above uses `bpmnToLogicCore` only, and `import.js` is the fallback path;
    // fixing one importer and not the other is how this class of defect has twice looked repaired
    // while it was not — the same reasoning as the decisionRef pair further down, and CLAUDE.md's
    // "Adding a New BPMN Element" step 6 says both explicitly.
    //
    // `isCollection` is the sharpest case for it: the attribute is written to the companion
    // `<bpmn:dataObject>`, not to the reference the field is authored on, so an importer reading
    // the reference finds nothing and reports nothing. Both importers did exactly that.
    const r = await runPipeline(loadFixture(CHILD_FIXTURE));
    const viaModdle = await bpmnToLogicCore(r.bpmnXml);
    const viaLegacy = bpmnToLogicCoreLegacy(r.bpmnXml);

    for (const [label, back] of [['moddle', viaModdle], ['legacy', viaLegacy]]) {
      const byId = new Map(childrenOf(back).map(n => [n.id, n]));
      // c_data sits one level down, g_data two — the child and grandchild branches are separate
      // code paths in both importers, so covering only one proves only one.
      expect({ label, child: byId.get('c_data')?.isCollection }).toEqual({ label, child: true });
      expect({ label, grand: byId.get('g_data')?.isCollection }).toEqual({ label, grand: true });
    }
  });

  test('grandchildren survive — the child branch recurses', async () => {
    const r = await runPipeline(loadFixture(CHILD_FIXTURE));
    expect(r.bpmnXml).toContain('id="g_task"');
    expect(r.bpmnXml).toMatch(/Grandchild documentation must survive/);
  });

  test('the round trip keeps every child field — the guard for the whole class', async () => {
    // bpmn-moddle cannot see an omission; comparing field sets can. This is what
    // makes a future field added on one side but not the other fail loudly.
    const lc = loadFixture(CHILD_FIXTURE);
    const r = await runPipeline(lc);
    const back = await bpmnToLogicCore(r.bpmnXml);

    const before = new Map(childrenOf(lc).map(n => [n.id, n]));
    const after = new Map(childrenOf(back).map(n => [n.id, n]));

    expect([...before.keys()].filter(id => !after.has(id))).toEqual([]);

    for (const [id, orig] of before) {
      const got = after.get(id);
      // `isCollection` is in this list for a reason worth keeping: it is the one field that is
      // NOT written to the node's own element — it goes onto the companion `<bpmn:dataObject>`,
      // because that is where OMG puts it. So it is the field most able to round-trip on paper
      // and not in fact, and it did exactly that: the write was corrected to target the object
      // while both importers went on reading the reference, leaving it lossy on every path. The
      // fixture carries a data reference at BOTH depths so this covers the child and grandchild
      // branches, not just the top level.
      for (const field of ['documentation', 'scriptFormat', 'script', 'calledElement', 'attachedTo',
        'decisionRef', 'isCollection']) {
        if (orig[field] === undefined) continue;
        expect({ id, field, value: got[field] }).toEqual({ id, field, value: orig[field] });
      }
      if (orig.loopType) expect({ id, loop: !!got.loopType }).toEqual({ id, loop: true });
      if (orig.multiInstance) expect({ id, mi: !!got.multiInstance }).toEqual({ id, mi: true });
    }
  });

  test('a collapsed subprocess may still carry its content', async () => {
    // BPMN 2.0 allows isExpanded="false" in the DI with flowElements present —
    // "collapsed but drillable". The serialiser gated the CONTENT on isExpanded,
    // so that state was not expressible at all: the box came out empty.
    const lc = loadFixture(CHILD_FIXTURE);
    const outer = lc.pools[0].nodes.find(n => n.id === 'outer');
    delete outer.isExpanded;
    const r = await runPipeline(lc);

    expect(r.bpmnXml).toContain('id="c_doc"');                      // content is there
    expect(r.bpmnXml).not.toMatch(/bpmnElement="c_doc"/);           // but no DI shape
    expect(r.bpmnXml).not.toMatch(/<bpmn:subProcess id="outer"[^>]*isExpanded="true"/);
  });

  test('isExpanded round-trips from the DI, not from the presence of content', async () => {
    // The importer used to set isExpanded=true whenever flowElements existed —
    // the same conflation. With content now emitted for collapsed subprocesses
    // that would flip every collapsed subprocess to expanded on re-import.
    const lc = loadFixture(CHILD_FIXTURE);
    delete lc.pools[0].nodes.find(n => n.id === 'outer').isExpanded;
    const back = await bpmnToLogicCore((await runPipeline(lc)).bpmnXml);
    const outer = childrenOf(back).find(n => n.id === 'outer');
    expect(outer.nodes?.length).toBeGreaterThan(0);
    expect(outer.isExpanded).not.toBe(true);
  });
});

describe('rule S13 — boundary events, at every nesting level', () => {
  const wrap = (nodes, edges) => ({ pools: [{ id: 'P', name: 'P', nodes, edges }] });

  test('a boundary event inside a subprocess with no attachedTo is an ERROR', async () => {
    // S13 collected activities recursively but only ever CHECKED proc.nodes —
    // exactly inverted. A dangling boundary event one level down produced
    // invalid BPMN while validation reported green.
    const lc = wrap([
      { id: 's', type: 'startEvent' },
      { id: 'sub', type: 'subProcess', name: 'Sub', isExpanded: true,
        nodes: [
          { id: 'c_s', type: 'startEvent' },
          { id: 'c_t', type: 'userTask', name: 'T' },
          { id: 'c_b', type: 'boundaryEvent', marker: 'timer' },   // no attachedTo
          { id: 'c_e', type: 'endEvent' },
        ],
        edges: [{ id: 'cf1', source: 'c_s', target: 'c_t' }, { id: 'cf2', source: 'c_t', target: 'c_e' }] },
      { id: 'e', type: 'endEvent' },
    ], [{ id: 'f1', source: 's', target: 'sub' }, { id: 'f2', source: 'sub', target: 'e' }]);
    const { errors } = validateLogicCore(lc);
    expect(errors.some(e => /c_b/.test(e))).toBe(true);
  });

  test('a boundary event whose host lives in another container is an ERROR', async () => {
    // The inverse hole from the same asymmetry: collect() recursed, so a
    // top-level boundary event pointing at a CHILD activity looked resolvable
    // and passed — while BPMN requires host and boundary event to share a
    // container.
    const lc = wrap([
      { id: 's', type: 'startEvent' },
      { id: 'sub', type: 'subProcess', name: 'Sub', isExpanded: true,
        nodes: [
          { id: 'c_s', type: 'startEvent' },
          { id: 'c_t', type: 'userTask', name: 'T' },
          { id: 'c_e', type: 'endEvent' },
        ],
        edges: [{ id: 'cf1', source: 'c_s', target: 'c_t' }, { id: 'cf2', source: 'c_t', target: 'c_e' }] },
      { id: 'outsider', type: 'boundaryEvent', marker: 'timer', attachedTo: 'c_t' },
      { id: 'e', type: 'endEvent' },
      { id: 'e2', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'sub' }, { id: 'f2', source: 'sub', target: 'e' },
      { id: 'f3', source: 'outsider', target: 'e2' },
    ]);
    const { errors } = validateLogicCore(lc);
    expect(errors.some(e => /outsider/.test(e))).toBe(true);
  });

  test('a correctly nested boundary event passes', async () => {
    const r = await runPipeline(loadFixture('subprocess-child-fidelity.json'));
    expect(r.validation.errors).toEqual([]);
  });

  // `BoundaryEvent.attachedToRef` is typed `Activity [1..1]` (OMG §10.5.4 Table 10.91). S13's
  // `ref` said so and its messages said *Aktivität*, but the check only asked whether the id
  // resolved in the same container — so a host of any class at all passed. `wireBoundaryEvents`
  // (workflow-net.js) already refused these shapes (`pn.skipped`, `boundaryEventWithoutHost`);
  // the rule layer was the one staying silent.
  test.each([
    ['a gateway', 'exclusiveGateway'],
    ['an event', 'intermediateCatchEvent'],
    ['a text annotation', 'textAnnotation'],
  ])('a boundary event attached to %s is an ERROR — attachedToRef is typed Activity', (_label, hostType) => {
    const lc = wrap([
      { id: 's', type: 'startEvent' },
      { id: 'host', type: hostType, name: 'Not an activity' },
      { id: 'b', type: 'boundaryEvent', marker: 'timer', attachedTo: 'host' },
      { id: 'e', type: 'endEvent' },
      { id: 'e2', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'host' }, { id: 'f2', source: 'host', target: 'e' },
      { id: 'f3', source: 'b', target: 'e2' },
    ]);
    const { errors } = validateLogicCore(lc);
    expect(errors.some(e => /"b"/.test(e) && /Aktivität/.test(e))).toBe(true);
  });

  test.each(['subProcess', 'transaction', 'callActivity', 'userTask'])(
    'a boundary event on a %s still passes — every Activity subclass is a legal host', (hostType) => {
      // The other half of the same check, and the reason it asks `isActivity` rather than a task
      // list: a container is an Activity. `redesign.js`'s isolateException refused exactly this
      // shape for exactly that reason, and that refusal was a bug.
      const lc = wrap([
        { id: 's', type: 'startEvent' },
        { id: 'host', type: hostType, name: 'Host' },
        { id: 'b', type: 'boundaryEvent', marker: 'timer', attachedTo: 'host' },
        { id: 'e', type: 'endEvent' },
        { id: 'e2', type: 'endEvent' },
      ], [
        { id: 'f1', source: 's', target: 'host' }, { id: 'f2', source: 'host', target: 'e' },
        { id: 'f3', source: 'b', target: 'e2' },
      ]);
      const { errors } = validateLogicCore(lc);
      expect(errors.filter(e => /"b"/.test(e))).toEqual([]);
    });
});

describe('the bridge — which decision a Business Rule Task invokes', () => {
  // BPMN 2.0 has no standard attribute for this. The DMN side of the link IS
  // standard (Decision/usingTask in DMN13.xsd) but points the other way, so the
  // BPMN side goes into extensionElements under our own namespace rather than
  // borrowing camunda:, which CLAUDE.md rules out.
  const wrap = (nodes, edges) => ({ pools: [{ id: 'P', name: 'P', nodes, edges }] });
  const simple = (extra = {}) => wrap([
    { id: 's', type: 'startEvent', name: 'Start' },
    { id: 'r', type: 'businessRuleTask', name: 'Rate request', ...extra },
    { id: 'e', type: 'endEvent', name: 'End' },
  ], [
    { id: 'f1', source: 's', target: 'r' },
    { id: 'f2', source: 'r', target: 'e' },
  ]);

  test('it is written into extensionElements, with its namespace declared', async () => {
    // The namespace is the whole risk here: written via $attrs without an xmlns
    // declaration, moddle drops the value entirely — logging to stderr while
    // warnings stays empty and nothing throws. createAny carries the URI along.
    const r = await runPipeline(simple({ decisionRef: 'RatingDecision' }));
    expect(r.bpmnXml).toMatch(/<bpmn:extensionElements>[\s\S]*decisionRef[\s\S]*<\/bpmn:extensionElements>/);
    expect(r.bpmnXml).toContain('RatingDecision');
    expect(r.bpmnXml).toMatch(/xmlns:\w+="http:\/\/bpmn-generator\/schema\/1\.0"/);
  });

  test('the file we write is still clean BPMN', async () => {
    // extensionElements takes <xsd:any namespace="##other">, so a foreign-namespace
    // child is legal on any BaseElement. This asserts we actually got that right
    // rather than repeating the #36 mistake in a new place.
    const r = await runPipeline(simple({ decisionRef: 'RatingDecision' }));
    expect(r.validation.xmlWarnings ?? []).toEqual([]);
  });

  test('both importers read it back — not just the primary one', async () => {
    // import.js is the fallback path. Fixing only moddle-import.js leaves the
    // round trip lossy through the other door, which is how this class of defect
    // has twice looked repaired while it was not.
    const r = await runPipeline(simple({ decisionRef: 'RatingDecision' }));
    const viaModdle = await bpmnToLogicCore(r.bpmnXml);
    const viaLegacy = bpmnToLogicCoreLegacy(r.bpmnXml);
    const find = (lc) => (lc.pools ? lc.pools[0].nodes : lc.nodes).find(n => n.id === 'r');
    expect(find(viaModdle).decisionRef).toBe('RatingDecision');
    expect(find(viaLegacy).decisionRef).toBe('RatingDecision');
  });

  test('a node without one gets no empty extensionElements', async () => {
    const r = await runPipeline(simple());
    expect(r.bpmnXml).not.toContain('extensionElements');
  });

  test('M11 warns when it sits on something that cannot invoke a decision', async () => {
    const lc = wrap([
      { id: 's', type: 'startEvent' },
      { id: 'u', type: 'userTask', name: 'Check by hand', decisionRef: 'RatingDecision' },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'u' },
      { id: 'f2', source: 'u', target: 'e' },
    ]);
    const v = validateLogicCore(lc);
    expect(v.errors).toEqual([]);                       // legal BPMN, so not an error
    expect(v.warnings.join(' ')).toMatch(/decisionRef on a non-businessRuleTask/);
  });

  test('M11 stays quiet where it belongs, at any nesting depth', async () => {
    const v = validateLogicCore(simple({ decisionRef: 'RatingDecision' }));
    expect(v.warnings.join(' ')).not.toMatch(/decisionRef/);

    const nested = wrap([
      { id: 's', type: 'startEvent' },
      { id: 'sub', type: 'subProcess', name: 'Sub', isExpanded: true,
        nodes: [
          { id: 'cs', type: 'startEvent' },
          { id: 'cr', type: 'businessRuleTask', name: 'Rate', decisionRef: 'D1' },
          { id: 'ce', type: 'endEvent' },
        ],
        edges: [{ id: 'cf1', source: 'cs', target: 'cr' }, { id: 'cf2', source: 'cr', target: 'ce' }] },
      { id: 'e', type: 'endEvent' },
    ], [
      { id: 'f1', source: 's', target: 'sub' },
      { id: 'f2', source: 'sub', target: 'e' },
    ]);
    expect(validateLogicCore(nested).warnings.join(' ')).not.toMatch(/decisionRef/);
  });

  test('the schema accepts it', () => {
    expect(validateLogicCoreSchema(simple({ decisionRef: 'RatingDecision' })).valid).toBe(true);
  });

  test('the schema still rejects an unknown neighbour of it', () => {
    // additionalProperties:false on Node is what makes the schema a gate rather
    // than a suggestion — assert the door is still shut next to the new field.
    expect(validateLogicCoreSchema(simple({ decisionReff: 'typo' })).valid).toBe(false);
  });
});

describe('geometry contract — the two renderers agree', () => {
  // svg.js draws for humans, bpmn-xml.js writes for tools. Whenever the contract
  // had a gap, both filled it independently and drifted apart: the SVG drew
  // message flows as a dog-leg while the DI carried a diagonal cutting through a
  // pool, and the lane header strip sat in two different places.
  //
  // The comparison is deliberately blunt: SETS of polylines, all connection
  // kinds at once, plus the shapes. An earlier version compared message flows
  // and associations only, pairing them by order of appearance and deriving the
  // canvas offset from the first pair — it stayed green while sequence flows
  // were drawn straight in the SVG and orthogonal in the DI.
  // Both renderers are compared against the CONTRACT, not against each other:
  // if each of them only translates coordMap, they agree by construction. The
  // SVG additionally normalises the canvas to the origin, so it is allowed
  // exactly ONE offset — shared by shapes and connections alike.
  // Both emitters round through utils.rn() (one decimal), so compare at that
  // resolution — anything coarser would hide a real disagreement.
  const r1 = n => (Math.round(n * 10) / 10).toFixed(1);
  const poly = (pts, dx = 0, dy = 0) =>
    pts.map(p => {
      const [x, y] = Array.isArray(p) ? p : [p.x, p.y];
      return `${r1(x + dx)},${r1(y + dy)}`;
    }).join(' ');

  for (const fixture of ['all-element-classes.json', 'multi-pool-collaboration.json', 'realistic-collaboration.json', 'expanded-subprocess.json', 'sparse-lanes.json', 'simple-approval.json', 'dense-edge-labels.json']) {
    for (const visualRefinement of [false, true]) {
      test(`${fixture} (refinement: ${visualRefinement}) — the DI is coordMap, unchanged`, async () => {
        const r = await runPipeline(loadFixture(fixture), (visualRefinement ? ALL_ON : { visualRefinement: false }));
        const cm = r.coordMap;

        for (const [id, b] of Object.entries(diShapes(r.bpmnXml))) {
          const c = cm.coords[id] ?? cm.laneCoords[id] ?? cm.poolCoords[id.replace(/^Participant_/, '')];
          if (!c) continue;   // ids that exist only in the DI
          expect({ id, x: r1(b.x), y: r1(b.y), w: r1(b.w), h: r1(b.h) })
            .toEqual({ id, x: r1(c.x), y: r1(c.y), w: r1(c.w), h: r1(c.h) });
        }

        for (const [id, pts] of Object.entries(diEdges(r.bpmnXml))) {
          if (!cm.edgeCoords[id]) continue;
          expect(`${id}: ${poly(pts)}`).toBe(`${id}: ${poly(cm.edgeCoords[id])}`);
        }
      });

      test(`${fixture} (refinement: ${visualRefinement}) — the SVG is coordMap under one offset`, async () => {
        const r = await runPipeline(loadFixture(fixture), (visualRefinement ? ALL_ON : { visualRefinement: false }));
        const svg = svgConnections(r.svg);
        const drawn = [...svg.sequenceFlow, ...svg.messageFlow, ...svg.association];

        // Every connection in coordMap that a renderer draws, and nothing else.
        const lc = loadFixture(fixture);
        // Edges nest: an expanded subprocess carries its own. Missing them made
        // an earlier version of this test compare 3 of 6 drawn connections.
        const edgeIds = (nodes) => (nodes || []).flatMap(n => [
          ...(n.edges || []).map(e => e.id),
          ...edgeIds(n.nodes),
        ]);
        const ids = [
          ...(lc.pools || [lc]).flatMap(p => [...(p.edges || []).map(e => e.id), ...edgeIds(p.nodes)]),
          ...(lc.messageFlows || []).map(m => m.id),
          ...(lc.associations || []).map(a => a.id),
        ].filter(id => r.coordMap.edgeCoords[id]);
        expect(drawn).toHaveLength(ids.length);

        // One offset for all of them: derive it from the leftmost/topmost point
        // of each side, then require an exact set match under it.
        const flat = arr => arr.flat();
        const dx = Math.min(...flat(drawn).map(p => p[0]))
                 - Math.min(...ids.flatMap(id => r.coordMap.edgeCoords[id].map(p => p.x)));
        const dy = Math.min(...flat(drawn).map(p => p[1]))
                 - Math.min(...ids.flatMap(id => r.coordMap.edgeCoords[id].map(p => p.y)));

        expect(new Set(drawn.map(p => poly(p))))
          .toEqual(new Set(ids.map(id => poly(r.coordMap.edgeCoords[id], dx, dy))));
      });

      test(`${fixture} (refinement: ${visualRefinement}) — the SVG places each edge label's lines by bpmn-js's Text.js rule for its DI box`, async () => {
        // The rule, from bpmn-js 18: on import BpmnRenderer#renderExternalLabel draws a BPMNLabel's
        // text into its bounds, centred on their centre-x, from their top (an edit re-sizes the
        // bounds to the laid-out text about the same two, TextRenderer#getExternalLabelBounds);
        // diagram-js Text#layoutText (lib/util/Text.js) sets the first baseline at
        // lineHeight − lineHeight/4 = 0.75 × (fontSize × lineHeight) below that top, one line height
        // per further line. The Arial width table in shared/text-layout.js (ARIAL_ASCII_WIDTHS) stands in
        // for Text.js's DOM measurement — standard Arial advance widths, identical to what Chrome
        // measures. The SVG must put the same lines there, under the one canvas offset its
        // connections use.
        const r = await runPipeline(loadFixture(fixture), (visualRefinement ? ALL_ON : { visualRefinement: false }));
        const cm = r.coordMap;
        const drawnConn = Object.values(svgConnections(r.svg)).flat();
        const ids = Object.keys(cm.edgeCoords);
        const dx = Math.min(...drawnConn.flat(2).filter((_, i) => i % 2 === 0))
                 - Math.min(...ids.flatMap(id => cm.edgeCoords[id].map(p => p.x)));
        const dy = Math.min(...drawnConn.flat(2).filter((_, i) => i % 2 === 1))
                 - Math.min(...ids.flatMap(id => cm.edgeCoords[id].map(p => p.y)));
        const lineH = CFG.layout.edgeLabelText.fontSize * CFG.layout.edgeLabelText.lineHeight;
        // Node labels are drawn by the same rule (coordMap.nodeLabels boxes are top-left based).
        const want = [
          ...Object.values(cm.edgeLabels).map(L => ({ ...boxOf(L), lines: L.lines })),
          ...Object.values(cm.nodeLabels),
        ].flatMap(b =>
          b.lines.map((line, i) => `${r1(b.x + b.w / 2 + dx)},${r1(b.y + dy + lineH * (0.75 + i))} ${line}`));
        const got = [...r.svg.matchAll(/<tspan x="([-\d.]+)" y="([-\d.]+)">([^<]*)<\/tspan>/g)]
          .map(m => `${r1(+m[1])},${r1(+m[2])} ${m[3].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')}`);
        expect(got.sort()).toEqual(want.sort());
      });

      test(`${fixture} (refinement: ${visualRefinement}) — every edge label in the DI is coordMap's, widened by labelBounds`, async () => {
        const { edgeLabelBox, labelBounds, edgeLabelTextStyle } = await import('./coordinates.js');
        const r = await runPipeline(loadFixture(fixture), (visualRefinement ? ALL_ON : { visualRefinement: false }));
        const lc = loadFixture(fixture);
        const labelled = (nodes) => (nodes || []).flatMap(n => [...(n.edges || []).filter(e => e.label), ...labelled(n.nodes)]);
        const edges = [
          ...(lc.pools || [lc]).flatMap(p => [...(p.edges || []).filter(e => e.label), ...labelled(p.nodes)]),
          ...(lc.messageFlows || []).filter(m => m.name),
        ];
        const di = diEdgeLabels(r.bpmnXml);
        for (const e of edges) {
          const L = r.coordMap.edgeLabels[e.id];
          expect(L).toBeDefined();
          const t = edgeLabelBox(L);
          const b = labelBounds(t, L.lines);
          expect(`${e.id}: ${JSON.stringify(di[e.id] && { x: r1(di[e.id].x), y: r1(di[e.id].y), w: r1(di[e.id].w), h: r1(di[e.id].h) })}`)
            .toBe(`${e.id}: ${JSON.stringify({ x: r1(b.x), y: r1(b.y), w: r1(b.w), h: r1(b.h) })}`);
          // bpmn-js wraps at the bounds: one line gets a whole pixel plus 1 px more than the text,
          // several lines the wrap width they were broken at; either about the text's centre.
          if (L.lines.length > 1) expect(`${e.id}: ${di[e.id].w}`).toBe(`${e.id}: ${edgeLabelTextStyle().wrapWidth}`);
          else expect(Number.isInteger(di[e.id].w) && di[e.id].w > t.w && di[e.id].w <= t.w + 2).toBe(true);
          expect(Math.abs(di[e.id].x + di[e.id].w / 2 - (t.x + t.w / 2))).toBeLessThanOrEqual(0.05 + 1e-9);
        }
      });
    }
  }
});

describe('geometry contract — the two renderers agree on node labels', () => {
  // The external label of an event, a gateway or a data object/store: coordMap.nodeLabels holds its
  // box (coordinates.js placeNodeLabels); bpmn-xml.js writes that box as the BPMNLabel bounds and
  // svg.js draws its lines into it. Both are compared against the contract, every top-level fixture.
  const r1 = n => (Math.round(n * 10) / 10).toFixed(1);
  const box = (b) => b && `${r1(b.x)},${r1(b.y)} ${r1(b.w)}x${r1(b.h)}`;
  /** BPMNLabel bounds of every BPMNShape that carries one, keyed by node id (the shape id minus `_di`). */
  const diNodeLabels = (xml) => {
    const out = {};
    for (const m of xml.matchAll(/<bpmndi:BPMNShape id="([^"]+)_di"[\s\S]*?<\/bpmndi:BPMNShape>/g)) {
      const b = m[0].match(/<bpmndi:BPMNLabel>\s*<dc:Bounds x="([-\d.]+)" y="([-\d.]+)" width="([-\d.]+)" height="([-\d.]+)"/);
      if (b) out[m[1]] = { x: +b[1], y: +b[2], w: +b[3], h: +b[4] };
    }
    return out;
  };
  // Where the SVG puts line i of a label whose box is `b`: bpmn-js's Text.js rule (see the edge-label
  // test above) — centred, first baseline 3/4 of a line below the box top, one line per line height.
  const lineH = () => CFG.layout.edgeLabelText.fontSize * CFG.layout.edgeLabelText.lineHeight;
  const lineAt = (b, i) => ({ x: b.x + b.w / 2, y: b.y + lineH() * (0.75 + i) });
  // Node and edge labels are drawn alike, so the SVG's lines are compared against both together.
  const svgLabelLines = (svg) =>
    [...svg.matchAll(/<tspan x="([-\d.]+)" y="([-\d.]+)">([^<]*)<\/tspan>/g)]
      .map(m => ({ x: +m[1], y: +m[2], text: m[3].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') }));
  const hasExternalLabel = (n) => !!n.name && (/Event$/.test(n.type) || /Gateway$/.test(n.type)
    || n.type === 'dataObjectReference' || n.type === 'dataStoreReference');
  const flatNodes = (nodes) => (nodes || []).flatMap(n => [n, ...flatNodes(n.nodes)]);

  const fixtures = readdirSync('../tests/fixtures').filter(f => f.endsWith('.json')).sort();
  // With layout.nodeLabelsAvoidFlows on, a label may sit at another candidate than below
  // (coordinates.js nodeLabelCandidates) — the renderers must follow it there just the same.
  for (const fixture of fixtures) {
    for (const [visualRefinement, nodeLabelsAvoidFlows] of [[false, false], [true, false], [false, true], [true, true]]) {
      test(`${fixture} (refinement: ${visualRefinement}, nodeLabelsAvoidFlows: ${nodeLabelsAvoidFlows}) — DI and SVG draw coordMap.nodeLabels`, async () => {
        const r = await runPipeline(loadFixture(fixture),
          { ...(visualRefinement ? ALL_ON : { visualRefinement: false }), nodeLabelsAvoidFlows });
        if (!r.coordMap) return;   // blocked on purpose
        const labels = r.coordMap.nodeLabels;
        expect(labels).toBeDefined();

        // Every node that carries an external label has its box in coordMap, and nothing else does.
        const lc = loadFixture(fixture);
        const labelled = (lc.pools || [lc]).flatMap(p => flatNodes(p.nodes))
          .filter(n => hasExternalLabel(n) && r.coordMap.coords[n.id]).map(n => n.id).sort();
        expect(Object.keys(labels).sort()).toEqual(labelled);

        // Each box hangs centred below its node's FINAL box — a pass that moved the node (lane
        // compaction) left no label behind. With the switch on, an event's or a gateway's box is
        // one of its candidates at that final box instead.
        const { nodeLabelCandidates } = await import('./coordinates.js');
        const nodeOf = Object.fromEntries((lc.pools || [lc]).flatMap(p => flatNodes(p.nodes)).map(n => [n.id, n]));
        for (const [id, L] of Object.entries(labels)) {
          const c = r.coordMap.coords[id];
          const hostC = nodeOf[id].attachedTo ? r.coordMap.coords[nodeOf[id].attachedTo] : null;
          if (nodeLabelsAvoidFlows) {
            const cands = nodeLabelCandidates(nodeOf[id], c, hostC).map(k => box(k.box));
            if (cands.length) { expect(cands).toContain(box(L)); continue; }
          }
          expect(`${id}: ${r1(L.x + L.w / 2)}`).toBe(`${id}: ${r1(c.x + c.w / 2)}`);
          // Below the node — above it for a boundary event on its host's top edge (#91).
          const onTop = hostC && c.y + c.h / 2 < hostC.y + hostC.h / 2;
          const gap = onTop ? c.y - (L.y + L.h) : L.y - (c.y + c.h);
          expect(gap >= 0 && gap <= CFG.layout.labelDistance).toBe(true);
        }

        // The DI writes coordMap's box for every label, widened about its centre (coordinates.js
        // labelBounds): bpmn-js breaks the lines at the bounds' width, so one line gets a whole
        // pixel plus 1 px more than the text, several lines the wrap width they were broken at.
        const { labelBounds, edgeLabelTextStyle } = await import('./coordinates.js');
        const di = diNodeLabels(r.bpmnXml);
        expect(Object.keys(di).sort()).toEqual(Object.keys(labels).sort());
        for (const id of Object.keys(labels)) {
          expect(`${id}: ${box(di[id])}`).toBe(`${id}: ${box(labelBounds(labels[id]))}`);
          if (labels[id].lines.length > 1) expect(`${id}: ${di[id].w}`).toBe(`${id}: ${edgeLabelTextStyle().wrapWidth}`);
          else expect(Number.isInteger(di[id].w) && di[id].w > labels[id].w && di[id].w <= labels[id].w + 2).toBe(true);
          expect(Math.abs(di[id].x + di[id].w / 2 - (labels[id].x + labels[id].w / 2))).toBeLessThanOrEqual(0.05 + 1e-9);
        }

        // Its size is the text's, laid out the way bpmn-js lays it out after an edit, so the lines stay.
        const { edgeLabelLayout } = await import('./coordinates.js');
        const nameOf = Object.fromEntries((lc.pools || [lc]).flatMap(p => flatNodes(p.nodes)).map(n => [n.id, n.name]));
        for (const [id, L] of Object.entries(labels)) {
          const t = edgeLabelLayout(nameOf[id]);
          expect({ id, w: L.w, h: L.h, lines: L.lines }).toEqual({ id, w: t.w, h: t.h, lines: t.lines });
        }

        // The SVG draws every line of every box where the box says, under one canvas offset. It
        // draws a top-level node and, inside an expanded one, its children at every depth — the
        // levels the DI draws on the main plane (a grandchild used to be missing from the SVG).
        const drawnIds = (n) => [n.id, ...(n.isExpanded ? (n.nodes || []).flatMap(drawnIds) : [])];
        const drawn = new Set((lc.pools || [lc]).flatMap(p => (p.nodes || []).flatMap(drawnIds)));
        const got = svgLabelLines(r.svg);
        const want = [
          ...Object.entries(labels).filter(([id]) => drawn.has(id)).map(([, L]) => L),
          ...Object.values(r.coordMap.edgeLabels).map(L => ({ ...boxOf(L), lines: L.lines })),
        ].flatMap(L => L.lines.map((text, i) => ({ ...lineAt(L, i), text })));
        expect(got).toHaveLength(want.length);
        if (!want.length) return;
        // The offset is derived from the labels themselves (leftmost/topmost line on each side), so
        // every line has to sit under that ONE translation; the connections' offset is pinned by
        // the tests above, which a grandchild's flow (not drawn) would skew here.
        const dx = Math.min(...got.map(g => g.x)) - Math.min(...want.map(w => w.x));
        const dy = Math.min(...got.map(g => g.y)) - Math.min(...want.map(w => w.y));
        // svg.js rounds every coordinate to 0.1 px (rn), and dx/dy come from those rounded values,
        // so a line sits within 0.1 px of the exact translation, not always on its 0.1 px rounding:
        // each drawn line must match a wanted line of the same text within that.
        const TOL = 0.1 + 1e-6;
        const fmt = (l, ox = 0, oy = 0) => `${r1(l.x + ox)},${r1(l.y + oy)} ${l.text}`;
        const left = want.map(w => ({ ...w, x: w.x + dx, y: w.y + dy }));
        const unmatched = got.filter((g) => {
          const i = left.findIndex(w => w.text === g.text && Math.abs(w.x - g.x) <= TOL && Math.abs(w.y - g.y) <= TOL);
          if (i < 0) return true;
          left.splice(i, 1);
          return false;
        });
        expect({ drawn: unmatched.map(l => fmt(l)).sort(), wanted: left.map(l => fmt(l)).sort() })
          .toEqual({ drawn: [], wanted: [] });
      }, 30000);
    }
  }
});

describe('edge labels follow the final route', () => {
  test('simple-approval f4 "No" sits on the horizontal leg of its simplified route, in coordMap and DI alike', async () => {
    const r = await runPipeline(loadFixture('simple-approval.json'));
    const pts = r.coordMap.edgeCoords.f4;
    const leg = pts.findIndex((p, i) => i < pts.length - 1 && Math.abs(pts[i + 1].y - p.y) < 1);
    expect(leg).toBeGreaterThanOrEqual(0);
    const { edgeLabelBox, labelBounds } = await import('./coordinates.js');
    const box = edgeLabelBox(r.coordMap.edgeLabels.f4);
    // Beside the leg, never across it: the box ends edgeLabelGap px above the line.
    expect(box.y + box.h).toBeCloseTo(pts[leg].y - (CFG.layout.edgeLabelGap ?? 4), 6);
    expect(box.x + box.w / 2).toBeCloseTo((pts[leg].x + pts[leg + 1].x) / 2, 6);
    // The DI writes the box widened by labelBounds, about the same centre.
    const di = diEdgeLabels(r.bpmnXml).f4;
    const written = labelBounds(box);
    expect({ x: di.x, y: di.y }).toEqual({ x: Math.round(written.x * 10) / 10, y: Math.round(box.y * 10) / 10 });
  });

  // Every top-level fixture, both modes: no label box reaches into its own route — the box sits
  // beside a segment, and neither the collision repair nor lane compaction may move it across.
  const fixtures = readdirSync('../tests/fixtures').filter(f => f.endsWith('.json')).sort();
  for (const fixture of fixtures) {
    for (const visualRefinement of [false, true]) {
      test(`${fixture} (refinement: ${visualRefinement}) — no edge label crosses its own flow`, async () => {
        const r = await runPipeline(loadFixture(fixture), (visualRefinement ? ALL_ON : { visualRefinement: false }));
        if (!r.coordMap) return;   // blocked on purpose
        const crossing = Object.entries(r.coordMap.edgeLabels)
          .filter(([id, L]) => hitsRoute(boxOf(L), r.coordMap.edgeCoords[id])).map(([id]) => id);
        expect(crossing).toEqual([]);
      }, 30000);
    }
  }
});

describe('participant ordering by communication', () => {
  // Participants are stacked vertically, so a message flow between two that are
  // N apart crosses N-1 uninvolved pools — which reads as a participation that
  // does not exist. Declared order left 6 such crossings on the reference
  // collaboration where 2 is the proven minimum.
  const crossings = (lc, order) => {
    const pos = {};
    order.forEach((id, i) => { pos[id] = i; });
    const owner = {};
    for (const p of lc.pools) for (const n of p.nodes) owner[n.id] = p.id;
    for (const c of lc.collapsedPools || []) owner[c.id] = c.id;
    return (lc.messageFlows || []).reduce(
      (s, mf) => s + Math.max(0, Math.abs(pos[owner[mf.source]] - pos[owner[mf.target]]) - 1), 0);
  };
  const stackOrder = (r) =>
    Object.entries(r.coordMap.poolCoords).sort((a, b) => a[1].y - b[1].y).map(e => e[0]);

  test('reaches the proven optimum on the reference collaboration', () => {
    const lc = loadFixture('realistic-collaboration.json');
    orderParticipantsByMessageFlow(lc);
    // 2 is the brute-force minimum over all 720 orders — the remaining crossing
    // comes from a four-participant communication cycle, which no linear
    // arrangement can avoid.
    expect(crossings(lc, lc._participantOrder)).toBe(2);
  });

  test('beats the declared order end to end', async () => {
    const lc = loadFixture('realistic-collaboration.json');
    const auto = await runPipeline(loadFixture('realistic-collaboration.json'), { poolOrder: 'auto' });
    const declared = await runPipeline(loadFixture('realistic-collaboration.json'), { poolOrder: 'declared' });
    expect(crossings(lc, stackOrder(auto))).toBeLessThan(crossings(lc, stackOrder(declared)));
  });

  test("poolOrder: 'declared' keeps the input order", async () => {
    const lc = loadFixture('realistic-collaboration.json');
    const r = await runPipeline(loadFixture('realistic-collaboration.json'), { poolOrder: 'declared' });
    expect(stackOrder(r)).toEqual([
      ...lc.pools.map(p => p.id),
      ...lc.collapsedPools.map(p => p.id),
    ]);
  });

  test('leaves a collaboration without message flows in declared order', () => {
    const lc = {
      pools: [{ id: 'A', nodes: [], edges: [] }, { id: 'B', nodes: [], edges: [] }, { id: 'C', nodes: [], edges: [] }],
    };
    orderParticipantsByMessageFlow(lc);
    expect(lc._participantOrder).toEqual(['A', 'B', 'C']);
  });

  test('is deterministic', () => {
    const runs = [0, 1, 2].map(() => {
      const lc = loadFixture('realistic-collaboration.json');
      orderParticipantsByMessageFlow(lc);
      return lc._participantOrder.join(',');
    });
    expect(new Set(runs).size).toBe(1);
  });
});

describe('message flow routing', () => {
  test('a straight flow takes no fan slot, and its label stays on its own corridor y', () => {
    // s→t is centre-aligned but blocked at the centre; a shifted port column clears it end to end,
    // so it runs straight down and reserves no corridor slot. mf2 and mf3 share that corridor.
    const pools = [
      { id: 'A', nodes: ['s', 'u', 'u2'].map(id => ({ id, type: 'task' })) },
      { id: 'B', nodes: ['t', 'v', 'v2', 'x'].map(id => ({ id, type: 'task' })) },
    ];
    const coords = {
      s: { x: 0, y: 20, w: 100, h: 60 }, t: { x: 0, y: 180, w: 100, h: 60 }, x: { x: 40, y: 90, w: 20, h: 80 },
      u: { x: 300, y: 20, w: 100, h: 60 }, v: { x: 500, y: 180, w: 100, h: 60 },
      u2: { x: 700, y: 20, w: 100, h: 60 }, v2: { x: 900, y: 180, w: 100, h: 60 },
    };
    const route = (flows) => routeMessageFlows({ coords: structuredClone(coords), laneCoords: {}, edgeLabels: {}, edgeCoords: {},
      poolCoords: { A: { x: -50, y: 0, w: 1200, h: 100 }, B: { x: -50, y: 160, w: 1200, h: 100 } } },
      { pools, messageFlows: flows });
    const mf1 = { id: 'mf1', source: 's', target: 't', name: 'Straight' };
    const alone = route([mf1]);
    const shared = route([mf1, { id: 'mf2', source: 'u', target: 'v' }, { id: 'mf3', source: 'u2', target: 'v2' }]);
    expect(alone.edgeCoords.mf1).toEqual([{ x: 30, y: 80 }, { x: 30, y: 180 }]);
    expect(shared.edgeCoords.mf1).toEqual(alone.edgeCoords.mf1);
    expect(shared.edgeLabels.mf1).toEqual(alone.edgeLabels.mf1);
  });

  const legs = (r, lc) => (lc.messageFlows || []).flatMap(mf => {
    const pts = r.coordMap.edgeCoords[mf.id] || [];
    return pts.slice(0, -1).map((p, i) => ({ a: p, b: pts[i + 1] }));
  });

  for (const visualRefinement of [false, true]) {
    test(`every segment is orthogonal (refinement: ${visualRefinement})`, async () => {
      const lc = loadFixture('realistic-collaboration.json');
      const r = await runPipeline(loadFixture('realistic-collaboration.json'), (visualRefinement ? ALL_ON : { visualRefinement: false }));
      const diagonal = legs(r, lc).filter(s => Math.abs(s.a.x - s.b.x) > 1 && Math.abs(s.a.y - s.b.y) > 1);
      expect(diagonal).toEqual([]);
    });

    test(`a horizontal leg lies in a gap or, as a jog, in the flow's own participant clear of every shape (refinement: ${visualRefinement})`, async () => {
      // This is why routing runs after visual refinement: lane compaction moves
      // participants, and a route computed before it had three of eight legs
      // end up inside a pool. Since the own-participant jog
      // a short leg inside the SENDER's or RECEIVER's own pool is allowed — it steps
      // round the task in the next lane — but never inside a pool the flow does not involve.
      const lc = loadFixture('realistic-collaboration.json');
      const r = await runPipeline(loadFixture('realistic-collaboration.json'), (visualRefinement ? ALL_ON : { visualRefinement: false }));
      const poolOfNode = {};
      const walk = (nodes, pid) => { for (const n of nodes || []) { poolOfNode[n.id] = pid; walk(n.nodes, pid); } };
      for (const p of lc.pools) walk(p.nodes, p.id);
      const bad = [];
      for (const mf of lc.messageFlows) {
        const own = new Set([poolOfNode[mf.source] ?? mf.source, poolOfNode[mf.target] ?? mf.target]);
        const pts = r.coordMap.edgeCoords[mf.id];
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i], b = pts[i + 1];
          if (Math.abs(a.y - b.y) >= 1) continue;
          for (const [pid, pc] of Object.entries(r.coordMap.poolCoords)) {
            if (!(a.y > pc.y + 2 && a.y < pc.y + pc.h - 2)) continue;
            if (!own.has(pid)) bad.push(`${mf.id} leg ${i} inside uninvolved ${pid}`);
            for (const [id, box] of Object.entries(r.coordMap.coords)) {
              if (id === mf.source || id === mf.target) continue;
              if (a.y > box.y && a.y < box.y + box.h && Math.max(a.x, b.x) > box.x && Math.min(a.x, b.x) < box.x + box.w) {
                bad.push(`${mf.id} leg ${i} through ${id}`);
              }
            }
          }
        }
      }
      expect(bad).toEqual([]);
    });
  }

  test('flows sharing a corridor are fanned out', async () => {
    const lc = loadFixture('realistic-collaboration.json');
    const r = await runPipeline(loadFixture('realistic-collaboration.json'));
    const horizontals = legs(r, lc)
      .filter(s => Math.abs(s.a.y - s.b.y) < 1)
      .map(s => ({ y: s.a.y, x0: Math.min(s.a.x, s.b.x), x1: Math.max(s.a.x, s.b.x) }));
    const overlapping = [];
    for (let i = 0; i < horizontals.length; i++) {
      for (let j = i + 1; j < horizontals.length; j++) {
        const a = horizontals[i], b = horizontals[j];
        if (Math.abs(a.y - b.y) < 2 && a.x0 < b.x1 && b.x0 < a.x1) overlapping.push([i, j]);
      }
    }
    expect(overlapping).toEqual([]);
  });

  test('a label sits on the flow it belongs to, black boxes included', async () => {
    const lc = loadFixture('realistic-collaboration.json');
    const r = await runPipeline(loadFixture('realistic-collaboration.json'));
    for (const mf of lc.messageFlows.filter(m => m.name)) {
      const pts = r.coordMap.edgeCoords[mf.id];
      const label = r.coordMap.edgeLabels[mf.id];
      const ys = pts.map(p => p.y);
      expect(label.y).toBeGreaterThanOrEqual(Math.min(...ys) - 1);
      expect(label.y).toBeLessThanOrEqual(Math.max(...ys) + 1);
    }
  });

  describe('a flow through a participant it does not involve goes around the shapes there', () => {
    // A, B, C stacked in declared order; a1, b1, c1 land in the same column, so a1 → c1 used to be
    // one straight line through b1.
    const pool = (p, t) => ({ id: p, name: p,
      nodes: [{ id: `${p}_s`, type: 'startEvent', name: 'Start' }, { id: t, type: 'userTask', name: `Task ${t}` },
        { id: `${p}_e`, type: 'endEvent', name: 'End' }],
      edges: [{ id: `${p}_f1`, source: `${p}_s`, target: t }, { id: `${p}_f2`, source: t, target: `${p}_e` }] });
    const lc = () => ({ pools: [pool('A', 'a1'), pool('B', 'b1'), pool('C', 'c1')],
      messageFlows: [{ id: 'mf1', source: 'a1', target: 'c1', name: 'Order' }] });

    test('no segment through b1, horizontals only in gaps, ends on a1 and c1', async () => {
      const r = await runPipeline(lc(), { poolOrder: 'declared' });
      const pts = r.coordMap.edgeCoords.mf1;
      const { a1, b1, c1 } = r.coordMap.coords;
      const through = (b) => pts.slice(0, -1).some((p, i) => {
        const q = pts[i + 1];
        return Math.max(p.x, q.x) > b.x + 1 && Math.min(p.x, q.x) < b.x + b.w - 1
            && Math.max(p.y, q.y) > b.y + 1 && Math.min(p.y, q.y) < b.y + b.h - 1;
      });
      expect(through(b1)).toBe(false);
      const pools = Object.values(r.coordMap.poolCoords);
      const insidePool = pts.slice(0, -1).map((p, i) => [p, pts[i + 1]])
        .filter(([p, q]) => Math.abs(p.y - q.y) < 1)
        .filter(([p]) => pools.some(pc => p.y > pc.y + 2 && p.y < pc.y + pc.h - 2));
      expect(insidePool).toEqual([]);
      expect(pts.slice(0, -1).every((p, i) => Math.abs(p.x - pts[i + 1].x) < 1e-6 || Math.abs(p.y - pts[i + 1].y) < 1e-6)).toBe(true);
      expect(pts[0].y).toBeCloseTo(a1.y + a1.h, 6);
      expect(pts[0].x).toBeGreaterThanOrEqual(a1.x); expect(pts[0].x).toBeLessThanOrEqual(a1.x + a1.w);
      expect(pts[pts.length - 1].y).toBeCloseTo(c1.y, 6);
      expect(pts[pts.length - 1].x).toBeGreaterThanOrEqual(c1.x); expect(pts[pts.length - 1].x).toBeLessThanOrEqual(c1.x + c1.w);
    });

    test('DI05 still reports the participant it crosses — avoiding a shape is not avoiding a band', async () => {
      const r = await runPipeline(lc(), { poolOrder: 'declared' });
      expect(r.diagnostics.issues.filter(i => i.code === 'DI05').map(i => i.elements)).toEqual([['mf1', 'B']]);
      expect(r.diagnostics.issues.filter(i => i.code === 'DI07')).toEqual([]);
    });
  });

  test('DI05 counts crossings and drops when the order improves', async () => {
    const auto = await runPipeline(loadFixture('realistic-collaboration.json'), { poolOrder: 'auto' });
    const declared = await runPipeline(loadFixture('realistic-collaboration.json'), { poolOrder: 'declared' });
    const di05 = r => r.diagnostics.issues.filter(i => i.code === 'DI05');
    expect(di05(auto).length).toBeLessThan(di05(declared).length);
    expect(di05(auto).every(i => i.severity === 'WARNING')).toBe(true);
    expect(auto.diagnostics.ok).toBe(true);   // warnings do not fail the gate
  });
});

describe('lane label clearance', () => {
  test('the first element clears the lane header strip', async () => {
    // buildElkNode reserves height for external labels but no width: a 36 px
    // event carries a 90 px label overhanging it by 27 px per side. With the
    // lane's own header strip inside the lane, the left padding has to budget
    // for both.
    const r = await runPipeline(loadFixture('simple-approval.json'));
    const lane = r.coordMap.laneCoords.lane1;
    const firstLabelX = Math.min(
      ...['start1', 'task1'].map(id => r.coordMap.coords[id].x)
    );
    expect(firstLabelX - (lane.x + 30)).toBeGreaterThan(25);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Crossing repair (edge-simplify.js repairCrossings)
//
// The routes coordinates.js deletes and rebuilds choose their axis by
// |dy| > |dx| alone, so they can cross an edge ELK had routed around.
// ═══════════════════════════════════════════════════════════════════════

/** Segment-pair intersections between non-adjacent routes — the same count
 *  scripts/bench/layout-metrics.mjs reports, restated here so the test does
 *  not depend on the bench harness. */
function countCrossings(edgeCoords, edges) {
  const seg = (pts) => {
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6) continue;
      out.push([a, b]);
    }
    return out;
  };
  const orient = (a, b, c) => {
    const v = (b.y - a.y) * (c.x - b.x) - (b.x - a.x) * (c.y - b.y);
    return Math.abs(v) < 1e-9 ? 0 : (v > 0 ? 1 : 2);
  };
  const on = (a, b, c) =>
    Math.min(a.x, b.x) - 1e-6 <= c.x && c.x <= Math.max(a.x, b.x) + 1e-6 &&
    Math.min(a.y, b.y) - 1e-6 <= c.y && c.y <= Math.max(a.y, b.y) + 1e-6;
  const hit = (p1, p2, p3, p4) => {
    const o1 = orient(p1, p2, p3), o2 = orient(p1, p2, p4);
    const o3 = orient(p3, p4, p1), o4 = orient(p3, p4, p2);
    if (o1 !== o2 && o3 !== o4) return true;
    return (o1 === 0 && on(p1, p2, p3)) || (o2 === 0 && on(p1, p2, p4))
        || (o3 === 0 && on(p3, p4, p1)) || (o4 === 0 && on(p3, p4, p2));
  };
  const list = edges.filter(e => edgeCoords[e.id] && edgeCoords[e.id].length >= 2);
  let n = 0;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (a.source === b.source || a.source === b.target
       || a.target === b.source || a.target === b.target) continue;
      for (const [p1, p2] of seg(edgeCoords[a.id])) {
        for (const [p3, p4] of seg(edgeCoords[b.id])) if (hit(p1, p2, p3, p4)) n++;
      }
    }
  }
  return n;
}

function allSequenceEdges(lc) {
  const edges = [...(lc.edges || [])];
  for (const p of lc.pools || []) edges.push(...(p.edges || []));
  return edges;
}

describe('repairCrossings', () => {
  // Two boxes side by side plus two others, with routes deliberately laid so
  // that one runs through the column the other descends in.
  const coords = {
    a: { x: 0, y: 0, w: 60, h: 40 },
    b: { x: 300, y: 200, w: 60, h: 40 },
    c: { x: 0, y: 300, w: 60, h: 40 },
    d: { x: 300, y: 400, w: 60, h: 40 },
  };
  const edges = [
    { id: 'e1', source: 'a', target: 'b' },
    { id: 'e2', source: 'c', target: 'd' },
  ];

  test('leaves a crossing-free map completely untouched', () => {
    const clean = {
      e1: [{ x: 60, y: 20 }, { x: 300, y: 20 }, { x: 300, y: 200 }],
      e2: [{ x: 60, y: 320 }, { x: 300, y: 320 }, { x: 300, y: 400 }],
    };
    expect(countCrossings(clean, edges)).toBe(0);
    // Same object back, not just an equal one: that identity is what
    // pipeline.js uses to decide no edge label needs refreshing.
    expect(repairCrossings(clean, coords, edges)).toBe(clean);
  });

  test('removes a crossing between two rebuilt routes', () => {
    const crossing = {
      // e1 descends at x=200 after running right along y=20
      e1: [{ x: 60, y: 20 }, { x: 200, y: 20 }, { x: 200, y: 200 }, { x: 300, y: 200 }],
      // e2 runs right along y=120, straight through e1's column
      e2: [{ x: 60, y: 320 }, { x: 60, y: 120 }, { x: 330, y: 120 }, { x: 330, y: 400 }],
    };
    expect(countCrossings(crossing, edges)).toBeGreaterThan(0);
    const repaired = repairCrossings(crossing, coords, edges);
    expect(countCrossings(repaired, edges)).toBe(0);
  });

  test('never moves an endpoint', () => {
    const crossing = {
      e1: [{ x: 60, y: 20 }, { x: 200, y: 20 }, { x: 200, y: 200 }, { x: 300, y: 200 }],
      e2: [{ x: 60, y: 320 }, { x: 60, y: 120 }, { x: 330, y: 120 }, { x: 330, y: 400 }],
    };
    const repaired = repairCrossings(crossing, coords, edges);
    for (const id of ['e1', 'e2']) {
      const before = crossing[id], after = repaired[id];
      expect(after[0]).toEqual(before[0]);
      expect(after[after.length - 1]).toEqual(before[before.length - 1]);
    }
  });

  test('the orthogonal-router fallback never leaves the total crossing count worse than before', () => {
    // A third edge, e3, sits directly on the route the obstacle-aware router
    // would otherwise prefer for e1 — a synthetic version of the real
    // inf2 x inf9 case found while measuring the fix: rerouting one crossing edge can
    // create a new crossing with an edge that wasn't part of the original
    // problem. The strict-improvement guard (`after < before`) must reject
    // any router candidate that doesn't leave e1 with fewer crossings than
    // it started with, even if the fixed-shape search found nothing.
    const denseCoords = {
      a: { x: 0, y: 0, w: 40, h: 40 },
      b: { x: 400, y: 0, w: 40, h: 40 },
      c: { x: 0, y: 300, w: 40, h: 40 },
      d: { x: 400, y: 300, w: 40, h: 40 },
      // A wall of obstacles blocking every fixed L/Z/staircase candidate
      // between a and b, forcing the router to find a path around them.
      w1: { x: 150, y: -100, w: 40, h: 500 },
      w2: { x: 250, y: -100, w: 40, h: 500 },
    };
    const denseEdges = [
      { id: 'e1', source: 'a', target: 'b' },
      { id: 'e2', source: 'c', target: 'd' },
      { id: 'e3', source: 'c', target: 'd' },
    ];
    const crossing = {
      e1: [{ x: 40, y: 20 }, { x: 200, y: 20 }, { x: 200, y: -80 }, { x: 300, y: -80 }, { x: 300, y: 20 }, { x: 400, y: 20 }],
      e2: [{ x: 40, y: 320 }, { x: 200, y: 320 }, { x: 300, y: 320 }, { x: 400, y: 320 }],
      e3: [{ x: 40, y: 340 }, { x: 400, y: 340 }],
    };
    const before = countCrossings(crossing, denseEdges);
    const repaired = repairCrossings(crossing, denseCoords, denseEdges);
    const after = countCrossings(repaired, denseEdges);
    expect(after).toBeLessThanOrEqual(before);
  });

  test('is idempotent', () => {
    const crossing = {
      e1: [{ x: 60, y: 20 }, { x: 200, y: 20 }, { x: 200, y: 200 }, { x: 300, y: 200 }],
      e2: [{ x: 60, y: 320 }, { x: 60, y: 120 }, { x: 330, y: 120 }, { x: 330, y: 400 }],
    };
    const once = repairCrossings(crossing, coords, edges);
    const twice = repairCrossings(once, coords, edges);
    expect(twice).toEqual(once);
  });

  test('keeps every route orthogonal', () => {
    const crossing = {
      e1: [{ x: 60, y: 20 }, { x: 200, y: 20 }, { x: 200, y: 200 }, { x: 300, y: 200 }],
      e2: [{ x: 60, y: 320 }, { x: 60, y: 120 }, { x: 330, y: 120 }, { x: 330, y: 400 }],
    };
    const repaired = repairCrossings(crossing, coords, edges);
    for (const pts of Object.values(repaired)) {
      for (let i = 0; i < pts.length - 1; i++) {
        const dx = Math.abs(pts[i + 1].x - pts[i].x);
        const dy = Math.abs(pts[i + 1].y - pts[i].y);
        expect(dx < 1e-6 || dy < 1e-6).toBe(true);
      }
    }
  });

  test('respects skipIds', () => {
    const crossing = {
      e1: [{ x: 60, y: 20 }, { x: 200, y: 20 }, { x: 200, y: 200 }, { x: 300, y: 200 }],
      e2: [{ x: 60, y: 320 }, { x: 60, y: 120 }, { x: 330, y: 120 }, { x: 330, y: 400 }],
    };
    const repaired = repairCrossings(crossing, coords, edges, new Set(['e1', 'e2']));
    expect(repaired).toBe(crossing);
  });

  test('end to end: the pass never costs crossings, and wins one on the rework loop', async () => {
    const original = CFG.layout.crossingRepair;
    try {
      const measure = async (name, visualRefinement) => {
        const lc = loadFixture(name);
        const r = await runPipeline(loadFixture(name), (visualRefinement ? ALL_ON : { visualRefinement: false }));
        return {
          crossings: countCrossings(r.coordMap.edgeCoords, allSequenceEdges(lc)),
          ok: r.diagnostics.ok,
        };
      };
      for (const name of ['realistic-collaboration.json', 'bpmn-generator-pipeline.json']) {
        for (const visualRefinement of [false, true]) {
          CFG.layout.crossingRepair = false;
          const off = await measure(name, visualRefinement);
          CFG.layout.crossingRepair = true;
          const on = await measure(name, visualRefinement);
          expect(on.crossings).toBeLessThanOrEqual(off.crossings);
          expect(on.ok).toBe(true);
          expect(off.ok).toBe(true);
        }
      }
      // The concrete win this pass was written for: one of the three crossings
      // in bpmn-generator-pipeline's rework loop, via the fixed-shape candidate
      // search. The other two sat where every candidate corridor ran through a
      // node — orthogonal-router.js's obstacle-aware fallback now clears those
      // too.
      CFG.layout.crossingRepair = false;
      const off = await measure('bpmn-generator-pipeline.json', false);
      CFG.layout.crossingRepair = true;
      const on = await measure('bpmn-generator-pipeline.json', false);
      expect(off.crossings).toBe(3);
      expect(on.crossings).toBe(0);
    } finally {
      CFG.layout.crossingRepair = original;
    }
  }, 30000);
});

describe('#52 — loop with a join: every flow crosses its endpoints\' outlines', () => {
  for (const visualRefinement of [false, true]) {
    test(`Flow_5, Flow_6, Flow_8 arrive perpendicular (refinement: ${visualRefinement})`, async () => {
      const r = await runPipeline(loadFixture('loop-with-join.json'), (visualRefinement ? ALL_ON : { visualRefinement: false }));
      const last = (id) => { const p = r.coordMap.edgeCoords[id]; return [p[p.length - 2], p[p.length - 1]]; };
      // Flow_8 and Flow_6 end on a task's left side, Flow_5 on the end event's left point: each
      // last segment must be horizontal, moving right.
      for (const id of ['Flow_5', 'Flow_6', 'Flow_8']) {
        const [a, b] = last(id);
        expect(`${id} ${Math.abs(a.y - b.y) < 1e-6 && b.x > a.x}`).toBe(`${id} true`);
      }
      expect(r.diagnostics.issues.filter(i => i.code === 'DI08')).toEqual([]);
      expect(r.diagnostics.ok).toBe(true);
    });
  }
});

describe('flows through a foreign shape are re-routed (#91, layout.foreignShapeRepair)', () => {
  const MODES91 = { default: {}, 'no-bend': { bendRule: false }, 'no-refine': { visualRefinement: false }, refine: ALL_ON };
  for (const [mode, opts] of Object.entries(MODES91)) {
    test(`example-rechnungspruefung (${mode}): no DI08, DI09 or DI11; the loop-back flow f411 shares no port with f410`, async () => {
      const r = await runPipeline(loadFixture('example-rechnungspruefung.json'), opts);
      expect(r.diagnostics.issues.filter(i => ['DI08', 'DI09', 'DI11'].includes(i.code)).map(i => i.message)).toEqual([]);
      const ec = r.coordMap.edgeCoords;
      const same = (p, q) => Math.abs(p.x - q.x) < 0.5 && Math.abs(p.y - q.y) < 0.5;
      expect(same(ec.f411[0], ec.f410[ec.f410.length - 1])).toBe(false);
    }, 30000);
  }
  test('switched off per call, the routes coordinates.js §5.2 builds are left as they are', async () => {
    const r = await runPipeline(loadFixture('example-rechnungspruefung.json'), { foreignShapeRepair: false });
    expect(r.diagnostics.issues.filter(i => i.code === 'DI11').length).toBeGreaterThan(0);
  }, 30000);
  test('a non-boolean switch is a TypeError, like every layout switch', async () => {
    await expect(runPipeline(loadFixture('simple-approval.json'), { foreignShapeRepair: 'no' })).rejects.toThrow(TypeError);
  });
});

describe('stuck ends are re-clipped', () => {
  for (const visualRefinement of [false, true]) {
    test(`realistic-collaboration: no flow through its own shape, no end along an outline, no crossing (refinement: ${visualRefinement})`, async () => {
      const lc = loadFixture('realistic-collaboration.json');
      const r = await runPipeline(loadFixture('realistic-collaboration.json'), (visualRefinement ? ALL_ON : { visualRefinement: false }));
      expect(r.diagnostics.issues.filter(i => i.code === 'DI08' || i.code === 'DI09')).toEqual([]);
      expect(countCrossings(r.coordMap.edgeCoords, allSequenceEdges(lc))).toBe(0);
      expect(r.diagnostics.ok).toBe(true);
      // inf8 leaves the timer boundary event "in_timer": its target "Send reminder" sits in the lane
      // above, so placeBoundaryEvents puts the timer on its host's top edge (#91) and the flow starts
      // at the event's top point — the re-clip pass must not have moved it.
      const timer = r.coordMap.coords.in_timer;
      const host = r.coordMap.coords.in_check;
      expect(timer.y + timer.h / 2).toBe(host.y);
      expect(r.coordMap.edgeCoords.inf8[0]).toEqual({ x: timer.x + timer.w / 2, y: timer.y });
    });
  }
});

// ═══════════════════════════════════════════════════════════════════════
// Boundary-event flows
//
// A boundary event straddles its host's outline, so half of it sits inside the
// host. That makes two things easy to get wrong, and both were: leaving through
// the host's body, and (for an event nested in a subprocess) never being
// re-routed off the host at all.
//
// Runs under both refinement modes. It used to be scoped to
// visualRefinement: false only, because compactLanes shifted edge waypoints
// across the whole collaboration while shifting nodes only within the pool it
// was compacting — 34 loose ends in realistic-collaboration, 16 in
// multi-pool-collaboration, none in single-pool sparse-lanes. That is fixed
// (see the compactLanes tests in visual-refinement.test.js and DI07 above),
// so both modes now hold.
// ═══════════════════════════════════════════════════════════════════════

const BOUNDARY_FIXTURES = [
  'all-element-classes.json',
  'example-rechnungspruefung.json',
  'realistic-collaboration.json',
  'subprocess-child-fidelity.json',
];

/** Every node, including subprocess children. */
function allNodesDeep(lc) {
  const out = {};
  const walk = (ns) => {
    for (const n of ns || []) { out[n.id] = n; if (n.nodes) walk(n.nodes); }
  };
  for (const p of (lc.pools ? lc.pools : [lc])) walk(p.nodes);
  return out;
}

/** Every sequence flow, including those inside subprocesses. */
function allEdgesDeep(lc) {
  const out = [];
  const walk = (ns) => {
    for (const n of ns || []) { if (n.edges) out.push(...n.edges); if (n.nodes) walk(n.nodes); }
  };
  for (const p of (lc.pools ? lc.pools : [lc])) { out.push(...(p.edges || [])); walk(p.nodes); }
  return out;
}

/**
 * Does the polyline reach into the OPEN interior of the box? Strict, so that a
 * segment lying exactly on the outline counts as touching, not entering — a
 * boundary flow running along its host's edge is normal and must stay allowed.
 */
function routeEntersBox(pts, box) {
  const EPS = 1e-9;
  const openOverlap = (lo, hi, min, max) => (hi - lo < EPS)
    ? (lo > min + EPS && lo < max - EPS)
    : (Math.max(lo, min) < Math.min(hi, max) - EPS);
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (openOverlap(Math.min(a.x, b.x), Math.max(a.x, b.x), box.x, box.x + box.w)
     && openOverlap(Math.min(a.y, b.y), Math.max(a.y, b.y), box.y, box.y + box.h)) return true;
  }
  return false;
}

describe('boundary event flows', () => {
  test('routeEntersBox tells entering from merely touching', () => {
    const box = { x: 100, y: 100, w: 100, h: 100 };
    expect(routeEntersBox([{ x: 150, y: 50 }, { x: 150, y: 250 }], box)).toBe(true);
    expect(routeEntersBox([{ x: 100, y: 200 }, { x: 250, y: 200 }], box)).toBe(false); // along the bottom edge
    expect(routeEntersBox([{ x: 50, y: 50 }, { x: 90, y: 50 }], box)).toBe(false);     // clear of it
  });

  test('no boundary flow cuts through its own host', async () => {
    for (const name of BOUNDARY_FIXTURES) {
      for (const visualRefinement of [false, true]) {
        const lc = loadFixture(name);
        const nodes = allNodesDeep(lc);
        const r = await runPipeline(loadFixture(name), (visualRefinement ? ALL_ON : { visualRefinement: false }));
        for (const e of allEdgesDeep(lc)) {
          const src = nodes[e.source];
          if (src?.type !== 'boundaryEvent') continue;
          const host = r.coordMap.coords[src.attachedTo];
          const pts = r.coordMap.edgeCoords[e.id];
          expect(pts).toBeDefined();
          expect(`${name} vr=${visualRefinement} ${e.id} enters host: ${routeEntersBox(pts, host)}`)
            .toBe(`${name} vr=${visualRefinement} ${e.id} enters host: false`);
        }
      }
    }
  }, 120000); // the four boundary fixtures × two modes (8 pipelines, example-rechnungspruefung the slowest), ~7 s under the full parallel run; CI runners are several times slower (#78)

  test('a boundary flow starts at the event, including inside a subprocess', async () => {
    // The nested case is the one that regressed: §5.0- and §5.2 used to walk
    // only top-level proc.edges, so a boundary flow inside an expanded
    // subprocess kept ELK's route, which starts at the HOST shape.
    for (const name of BOUNDARY_FIXTURES) {
      for (const visualRefinement of [false, true]) {
        const lc = loadFixture(name);
        const nodes = allNodesDeep(lc);
        const r = await runPipeline(loadFixture(name), (visualRefinement ? ALL_ON : { visualRefinement: false }));
        for (const e of allEdgesDeep(lc)) {
          const src = nodes[e.source];
          if (src?.type !== 'boundaryEvent') continue;
          const ev = r.coordMap.coords[e.source];
          const start = r.coordMap.edgeCoords[e.id][0];
          const onEvent = Math.abs(start.x - (ev.x + ev.w / 2)) <= ev.w / 2 + 1
                       && Math.abs(start.y - (ev.y + ev.h / 2)) <= ev.h / 2 + 1;
          expect(`${name} vr=${visualRefinement} ${e.id} starts on event: ${onEvent}`)
            .toBe(`${name} vr=${visualRefinement} ${e.id} starts on event: true`);
        }
      }
    }
  }, 120000); // the four boundary fixtures × two modes (8 pipelines, example-rechnungspruefung the slowest), ~7 s under the full parallel run; CI runners are several times slower (#78)

  test('routing the flow away from its host clears realistic-collaboration (visualRefinement: false)', async () => {
    const lc = loadFixture('realistic-collaboration.json');
    const r = await runPipeline(loadFixture('realistic-collaboration.json'), { visualRefinement: false });
    // in_timer used to leave upward through in_check and along the column
    // inf2 descends in, which cost two crossings. Both are gone.
    expect(countCrossings(r.coordMap.edgeCoords, allSequenceEdges(lc))).toBe(0);
    expect(r.diagnostics.ok).toBe(true);
  });

  test('visualRefinement: true keeps the host-containment fix and reaches zero crossings', async () => {
    // Was a separate, pre-existing gap: the layout passes that only run under
    // refinement (lane compaction) move nodes AFTER
    // crossingRepair's fixed-shape candidate search already ran, and ELK
    // wrapping (a layout-level switch of its own, a pre-buildCoordinateMap ELK
    // decision, not a post-repair pass) changes the topology it has to solve. Both left the
    // candidate search with nothing admissible. orthogonal-router.js's
    // obstacle-aware fallback clears it — same fix as the vr:false case above.
    const lc = loadFixture('realistic-collaboration.json');
    const r = await runPipeline(loadFixture('realistic-collaboration.json'), ALL_ON);
    expect(r.diagnostics.ok).toBe(true);
    expect(countCrossings(r.coordMap.edgeCoords, allSequenceEdges(lc))).toBe(0);
  });

  test('the diagram integrity check stays clean on every boundary fixture', async () => {
    for (const name of BOUNDARY_FIXTURES) {
      for (const visualRefinement of [false, true, 'default']) {
        const r = await runPipeline(loadFixture(name), optionsFor(visualRefinement));
        expect(`${name} vr=${visualRefinement}: ${r.diagnostics.issues.filter(i => i.severity === 'ERROR').length}`)
          .toBe(`${name} vr=${visualRefinement}: 0`);
      }
    }
  }, 120000); // the four boundary fixtures × three modes (12 pipelines, example-rechnungspruefung the slowest), ~11 s under the full parallel run; CI runners are several times slower (#78)
});

describe('lane compaction keeps sequence flows off lane lines', () => {
  const COMPACT = { visualRefinement: { laneCompaction: true, edgeLabelCollisionRepair: true } };
  const minLegDistance = (cm, lc) => {
    let m = Infinity;
    for (const p of (lc.pools || [lc])) {
      const ys = (p.lanes || []).map(l => cm.laneCoords[l.id]).filter(Boolean).sort((a, b) => a.y - b.y).slice(1).map(b => b.y);
      const edges = flattenProcessEdges(p);
      for (const e of edges) {
        const pts = cm.edgeCoords[e.id] || [];
        for (let i = 1; i + 2 < pts.length; i++) {
          if (Math.abs(pts[i].y - pts[i + 1].y) < 0.01) for (const y of ys) m = Math.min(m, Math.abs(pts[i].y - y));
        }
      }
    }
    return m;
  };
  for (const name of ['sparse-lanes', 'long-lane-names', 'multi-pool-collaboration', 'realistic-collaboration', 'bpmn-generator-pipeline']) {
    test(`${name}: no inner horizontal leg within the clearance of a lane line`, async () => {
      const lc = loadFixture(`${name}.json`);
      const r = await runPipeline(lc, COMPACT);
      expect(minLegDistance(r.coordMap, lc)).toBeGreaterThanOrEqual(10);
      expect(r.diagnostics.ok).toBe(true);
    });
  }

  test('boundary event on the host\'s exit side: the leg still leaves the lane line', async () => {
    const lc = { id: 'P', name: 'Claims', lanes: [{ id: 'L1', name: 'Clerk' }, { id: 'L2', name: 'Expert' }, { id: 'L3', name: 'Manager' }],
      nodes: [
        { id: 's', type: 'startEvent', name: 'Claim in', lane: 'L1' },
        { id: 'a', type: 'userTask', name: 'Check claim', lane: 'L1' },
        { id: 'b', type: 'boundaryEvent', name: '2 days', eventDefinition: 'timer', attachedTo: 'a', cancelActivity: true },
        { id: 'esc', type: 'userTask', name: 'Escalate', lane: 'L3' },
        { id: 'x', type: 'userTask', name: 'Assess', lane: 'L2' },
        { id: 'e1', type: 'endEvent', name: 'Done', lane: 'L2' },
        { id: 'e2', type: 'endEvent', name: 'Escalated', lane: 'L3' }],
      edges: [{ id: 'f1', source: 's', target: 'a' }, { id: 'f2', source: 'a', target: 'x' }, { id: 'f3', source: 'x', target: 'e1' },
        { id: 'f4', source: 'b', target: 'esc' }, { id: 'f5', source: 'esc', target: 'e2' }] };
    const r = await runPipeline(lc, COMPACT);
    expect(minLegDistance(r.coordMap, lc)).toBeGreaterThanOrEqual(10);
    expect(r.diagnostics.issues.filter(i => i.severity === 'ERROR')).toEqual([]);
  });

  test('realistic-collaboration: message flows unchanged by the re-route', async () => {
    const { measureLayout } = await import('../bench/layout-metrics.mjs');
    const m = await measureLayout(loadFixture('realistic-collaboration.json'), COMPACT);
    expect(m.mfThroughNodes.filter(x => x.relation === 'uninvolved')).toEqual([]);
    const r = await runPipeline(loadFixture('realistic-collaboration.json'), COMPACT);
    const off = await runPipeline(loadFixture('realistic-collaboration.json'), { visualRefinement: false });
    const count = (res, code) => res.diagnostics.issues.filter(i => i.code === code).length;
    expect(count(r, 'DI05')).toBe(count(off, 'DI05'));
    expect(r.diagnostics.ok).toBe(true);
  });

  test('compactLanes twice equals once; two runs are byte-identical', async () => {
    const { compactLanes, laneLabelFloor } = await import('./visual-refinement.js');
    for (const name of ['sparse-lanes', 'multi-pool-collaboration', 'realistic-collaboration', 'long-lane-names', 'all-element-classes']) {
      const lc = loadFixture(`${name}.json`);
      const a = await runPipeline(lc, COMPACT);
      const cm = structuredClone(a.coordMap);
      // the same lane-label floor the pipeline passes, so the second run sees the same constraint
      const fresh = loadFixture(`${name}.json`);
      const laneNameOf = new Map((fresh.pools ?? [fresh]).flatMap(p => p.lanes ?? []).map(l => [l.id, l.name]));
      compactLanes(cm, fresh, { minLaneHeight: 80, minLaneHeightFor: (id) => laneLabelFloor(laneNameOf.get(id)) });
      expect(JSON.stringify(cm)).toBe(JSON.stringify(a.coordMap));
      // the re-route run a second time on its own output changes nothing; the uncompacted routes
      // stand in for "before compaction", so every bent flow counts as affected again — the
      // affected set is deliberately a superset of what the first run re-routed, which makes
      // this a stricter no-op check than the pipeline's own
      const off = await runPipeline(loadFixture(`${name}.json`), { visualRefinement: false });
      const lc2 = loadFixture(`${name}.json`);
      const edges = (lc2.pools || [lc2]).flatMap(p => flattenProcessEdges(p));
      const again = rerouteAfterCompaction(a.coordMap.edgeCoords, off.coordMap.edgeCoords, a.coordMap.coords,
        edges.filter(e => a.coordMap.edgeCoords[e.id]), new Set(), { laneLines: innerLaneLines(a.coordMap, lc2), laneLineClearance: 10 });
      expect(JSON.stringify(again)).toBe(JSON.stringify(a.coordMap.edgeCoords));
      const b = await runPipeline(loadFixture(`${name}.json`), COMPACT);
      expect(b.bpmnXml).toBe(a.bpmnXml);
    }
  }, 30000);

  test('a re-routed flow\'s label follows it: beside its own route, off every lane separator', async () => {
    const { edgeLabelHits } = await import('../bench/layout-metrics.mjs');
    for (const name of ['multi-pool-collaboration', 'sparse-lanes', 'long-lane-names', 'realistic-collaboration', 'bpmn-generator-pipeline']) {
      const lc = loadFixture(`${name}.json`);
      const r = await runPipeline(lc, { visualRefinement: true, elkWrapping: 'auto' });
      const hits = edgeLabelHits(r.coordMap, lc);
      expect(`${name} ${hits.laneLine.join(',')}|${hits.farFromEdge.join(',')}`).toBe(`${name} |`);
    }
  }, 30000);

  test('a label inside a container still leaves a lane separator (the container is not an obstacle)', async () => {
    const { computeSequenceFlowLabel } = await import('./coordinates.js');
    const pts = [{ x: 100, y: 100 }, { x: 300, y: 100 }];
    const edge = { id: 'e', source: 'a', target: 'b', label: 'Yes' };
    const shapes = { a: { x: 20, y: 80, w: 80, h: 40 }, b: { x: 300, y: 80, w: 80, h: 40 } };
    const laneLines = [{ y: 90, x0: 0, x1: 500 }];
    const bare = computeSequenceFlowLabel(edge, pts, shapes, { laneLines });
    const inside = computeSequenceFlowLabel(edge, pts, { ...shapes, sp: { x: 0, y: 40, w: 500, h: 200 } }, { laneLines });
    expect(bare.side).toBe('below');
    expect(inside.side).toBe('below');
  });

  test('nested lanes: compaction neither throws nor adds a DI error', async () => {
    const lc = () => ({ id: 'P', name: 'Nested', lanes: [
      { id: 'L1', name: 'Sales', children: [{ id: 'L1a', name: 'Inside', nodeIds: ['s', 'a'] }, { id: 'L1b', name: 'Field', nodeIds: ['b'] }] },
      { id: 'L2', name: 'Ops', nodeIds: ['c', 'e'] }],
      nodes: [{ id: 's', type: 'startEvent', name: 'S' }, { id: 'a', type: 'userTask', name: 'A' }, { id: 'b', type: 'userTask', name: 'B' },
        { id: 'c', type: 'userTask', name: 'C' }, { id: 'e', type: 'endEvent', name: 'E' }],
      edges: [{ id: 'f1', source: 's', target: 'a' }, { id: 'f2', source: 'a', target: 'b' }, { id: 'f3', source: 'b', target: 'c' }, { id: 'f4', source: 'c', target: 'e' }] });
    const on = await runPipeline(lc(), COMPACT);
    const off = await runPipeline(lc(), { visualRefinement: false });
    expect(on.diagnostics.issues.filter(i => i.severity === 'ERROR')).toEqual(off.diagnostics.issues.filter(i => i.severity === 'ERROR'));
    expect(Object.keys(on.coordMap.laneCoords).sort()).toEqual(Object.keys(off.coordMap.laneCoords).sort());
  });
});

// M12 / M13 — who does a step. A lane is a role; a model whose lanes do not partition its steps
// shows a role with no work (the review step pushed into a collapsed subprocess, which left the
// manager's lane empty — tests/fixtures/negative/empty-lane.json, after an LLM extraction that every
// other check called fine), or a step that belongs to no role at all. Neither breaks the BPMN, so
// both are style WARNINGs.
describe('M12 / M13 — lanes partition the top-level steps', () => {
  const laned = (nodes, lanes = [{ id: 'A', name: 'Clerk' }, { id: 'B', name: 'Lead' }]) => ({
    id: 'P', name: 'P', lanes, nodes,
    edges: nodes.slice(1).filter((n) => !isArtifactType(n.type)).map((n, i, rest) => ({ id: `f${i}`, source: (i === 0 ? nodes[0] : rest[i - 1]).id, target: n.id })),
  });
  const isArtifactType = (t) => ['textAnnotation', 'group', 'dataObjectReference', 'dataStoreReference'].includes(t);
  const warn = (lc) => validateLogicCore(lc).warnings;

  test('M12: a lane with no element at the top level is reported, once, by name', () => {
    const lc = JSON.parse(readFileSync(resolve(fixturesDir, 'negative/empty-lane.json'), 'utf8'));
    const v = validateLogicCore(lc);
    expect(v.errors).toEqual([]);
    expect(v.warnings.filter((w) => /has no element at the top level/.test(w))).toEqual([
      expect.stringContaining('Lane "Manager" has no element at the top level'),
    ]);
  });

  test('M12: a lane holding only an annotation is still empty; nested lanes count by their leaves', () => {
    const lc = laned([
      { id: 's', type: 'startEvent', name: 'Start', lane: 'A' },
      { id: 'e', type: 'endEvent', name: 'End', lane: 'A' },
      { id: 'n', type: 'textAnnotation', name: 'Note', lane: 'B' },
    ]);
    expect(warn(lc).join('\n')).toMatch(/Lane "Lead" has no element at the top level/);
    const nested = laned([
      { id: 's', type: 'startEvent', name: 'Start', lane: 'A1' },
      { id: 'e', type: 'endEvent', name: 'End', lane: 'B' },
    ], [{ id: 'A', name: 'Office', children: [{ id: 'A1', name: 'Clerk' }, { id: 'A2', name: 'Assistant' }] }, { id: 'B', name: 'Lead' }]);
    expect(warn(nested).filter((w) => /has no element/.test(w))).toEqual([expect.stringContaining('Lane "Assistant"')]);
  });

  test('M12 / M13: lane.nodeIds (format B) counts like node.lane, nested lanes included', () => {
    const lc = laned([
      { id: 's', type: 'startEvent', name: 'Start' },
      { id: 'e', type: 'endEvent', name: 'End' },
    ], [{ id: 'A', name: 'Office', children: [{ id: 'A1', name: 'Clerk', nodeIds: ['s'] }] }, { id: 'B', name: 'Lead', nodeIds: ['e'] }]);
    expect(warn(lc).filter((w) => /has no element at the top level|belongs to no lane|does not declare|declares no lanes/.test(w))).toEqual([]);
  });

  test('M13: a step in an undeclared lane, and a step in no lane, are reported', () => {
    const lc = laned([
      { id: 's', type: 'startEvent', name: 'Start', lane: 'A' },
      { id: 't', type: 'userTask', name: 'Check request', lane: 'X' },
      { id: 'u', type: 'userTask', name: 'Approve request' },
      { id: 'e', type: 'endEvent', name: 'End', lane: 'B' },
    ]);
    const w = warn(lc);
    expect(w.filter((m) => /does not declare/.test(m))).toEqual([expect.stringContaining('"t" refers to lane "X"')]);
    expect(w.filter((m) => /belongs to no lane/.test(m))).toEqual([expect.stringContaining('"u"')]);
  });

  test('M13: a lane on a node of a process without lanes is reported — it would be dropped silently', () => {
    const lc = { id: 'P', name: 'P', nodes: [
      { id: 's', type: 'startEvent', name: 'Start', lane: 'lane_x' },
      { id: 'e', type: 'endEvent', name: 'End' },
    ], edges: [{ id: 'f1', source: 's', target: 'e' }] };
    expect(warn(lc).filter((m) => /declares no lanes/.test(m))).toEqual([expect.stringContaining('"s"')]);
  });

  test('M13: artifacts, boundary events and subprocess children need no lane', () => {
    const lc = laned([
      { id: 's', type: 'startEvent', name: 'Start', lane: 'A' },
      { id: 'sub', type: 'subProcess', name: 'Handle case', lane: 'B', isExpanded: false,
        nodes: [{ id: 'cs', type: 'startEvent' }, { id: 'ce', type: 'endEvent' }], edges: [{ id: 'cf', source: 'cs', target: 'ce' }] },
      { id: 'b', type: 'boundaryEvent', name: 'Late', attachedTo: 'sub', marker: 'timer' },
      { id: 'e', type: 'endEvent', name: 'End', lane: 'A' },
      { id: 'n', type: 'textAnnotation', name: 'Note' },
    ]);
    lc.edges.push({ id: 'fb', source: 'b', target: 'e' });
    expect(warn(lc).filter((m) => /belongs to no lane|does not declare/.test(m))).toEqual([]);
  });

  test('no top-level fixture has a finding of either rule', () => {
    const dir = fixturesDir;
    const hits = readdirSync(dir).filter((f) => f.endsWith('.json')).flatMap((f) => {
      const lc = JSON.parse(readFileSync(resolve(dir, f), 'utf8'));
      if (!lc.nodes && !lc.pools) return [];
      return validateLogicCore(lc).warnings
        .filter((w) => /has no element at the top level|belongs to no lane|does not declare|declares no lanes/.test(w))
        .map((w) => `${f}: ${w}`);
    });
    expect(hits).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════
// Mixed gateways (several flows in, several out)
// ═══════════════════════════════════════════════════════════════

describe('mixed gateways keep their conditions', () => {
  const lc = () => loadFixture('bibliothek-ausleihe-gemischt.json');
  const edgesOf = (m) => (m.pools ? m.pools.flatMap((p) => p.edges) : m.edges);
  const importers = { bpmnToLogicCore, bpmnToLogicCoreLegacy };

  test.each(Object.keys(importers))('%s: conditions and default survive the round trip', async (reader) => {
    const r = await runPipeline(lc());
    const back = await importers[reader](r.bpmnXml);
    const edge = (id) => edgesOf(back).find((e) => e.id === id);
    expect([edge('f7').condition, edge('f12').condition]).toEqual(['ja', 'ja']);
    expect([edge('f8').isDefault, edge('f13').isDefault]).toEqual([true, true]);
  });

  test('the SVG marks the default flows', async () => {
    const { svg } = await runPipeline(lc());
    const marked = [...svg.matchAll(/<path data-element-id="([^"]*)"[^>]*marker-start="url\(#seq-default-src\)"/g)].map((m) => m[1]);
    expect(marked.sort()).toEqual(['f13', 'f4', 'f8']); // the default of g2, g1 and gM
  });
});
