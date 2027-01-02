/**
 * DOT Format Support — Export (Logic-Core → DOT) and Import (DOT → Logic-Core)
 * Graphviz DOT language for visualization and interchange.
 */

import {
  isEvent, isGateway, isArtifact, SUPPORTED_NODE_TYPES,
  bpmnXmlTagOf, nodeTypeOfTag, isAdHocTag, isSubProcessTag,
} from './types.js';
import { flattenLanes, normalizeLaneAssignments, withProcessId } from './topology.js';

// ═══════════════════════════════════════════════════════════════════════
// EXPORT: Logic-Core → DOT
// ═══════════════════════════════════════════════════════════════════════

/**
 * Convert a Logic-Core JSON to Graphviz DOT format.
 * @param {object} lc - Logic-Core JSON
 * @returns {string} DOT string
 */
function logicCoreToDot(lc) {
  lc = withProcessId(lc);
  const lines = [];
  const isMultiPool = lc.pools && lc.pools.length > 0;

  lines.push('digraph BPMN {');
  lines.push('  rankdir=LR;');
  if (lc.language) lines.push(`  bpmnLanguage="${escapeDot(lc.language)}";`);
  lines.push('  node [fontname="Arial", fontsize=10];');
  lines.push('  edge [fontname="Arial", fontsize=9];');
  lines.push('');

  const processes = isMultiPool ? lc.pools : [lc];

  function emitProcess(proc, indent) {
    const nodes = (proc.nodes || []).map(n => ({ ...n }));
    normalizeLaneAssignments({ nodes, lanes: proc.lanes });
    const byLane = new Map(flattenLanes(proc.lanes).map(l => [l.id, []]));
    const unassigned = [];
    for (const node of nodes) (byLane.get(node.lane) ?? unassigned).push(node);

    function emitNodes(lanes, laneId, pad) {
      for (const lane of lanes) {
        lines.push(`${pad}subgraph ${dotId('cluster_' + lane.id)} {`);
        lines.push(`${pad}  label="${escapeDot(lane.name ?? lane.id)}";`);
        lines.push(`${pad}  style=dashed;`);
        lines.push(`${pad}  color="#999999";`);
        emitNodes(lane.children || [], lane.id, pad + '  ');
        lines.push(`${pad}}`);
      }
      for (const node of byLane.get(laneId) ?? unassigned) {
        lines.push(pad + dotNode(node));
        if (node.nodes) {
          // The task remains the endpoint of the parent's flows. Its own
          // flows live in a separate subgraph, even for a collapsed task.
          lines.push(`${pad}subgraph "cluster:${escapeDot(node.id)}" {`);
          lines.push(`${pad}  label="${escapeDot(node.name ?? node.id)}";`);
          lines.push(`${pad}  expanded=${!!node.isExpanded};`);
          emitProcess(node, pad + '  ');
          lines.push(`${pad}}`);
        }
      }
    }

    emitNodes(proc.lanes || [], undefined, indent);
    lines.push('');

    for (const edge of (proc.edges || [])) {
      const attrs = [];
      if (edge.label != null) attrs.push(`label="${escapeDot(edge.label)}"`);
      if (edge.isDefault) attrs.push('style=bold');
      if (edge.isHappyPath) attrs.push('color="#2D7BB6"');
      const attrStr = attrs.length > 0 ? ` [${attrs.join(', ')}]` : '';
      lines.push(`${indent}${dotId(edge.source)} -> ${dotId(edge.target)}${attrStr};`);
    }
  }

  for (const proc of processes) {
    if (isMultiPool || proc.lanes?.length) {
      lines.push(`  subgraph ${dotId('cluster_' + proc.id)} {`);
      // One pool and a single process with lanes otherwise look identical.
      if (!isMultiPool) lines.push('    bpmnProcess=true;');
      lines.push(`    label="${escapeDot(proc.name ?? proc.id)}";`);
      lines.push('    style=solid;');
      lines.push('    color="#333333";');
      lines.push('');
      emitProcess(proc, '    ');
      lines.push('  }');
    } else {
      emitProcess(proc, '  ');
    }
    lines.push('');
  }

  // Collapsed pools
  for (const cp of (lc.collapsedPools || [])) {
    lines.push(`  ${dotId(cp.id)} [label="${escapeDot(cp.name ?? cp.id)}", shape=box, style="filled,bold", fillcolor="#E8E8E8"];`);
  }

  // Message flows
  for (const mf of (lc.messageFlows || [])) {
    const attrs = ['style=dashed', 'color="#666666"'];
    if (mf.id) attrs.push('id="' + escapeDot(mf.id) + '"');
    if (mf.name != null) attrs.push(`label="${escapeDot(mf.name)}"`);
    lines.push(`  ${dotId(mf.source)} -> ${dotId(mf.target)} [${attrs.join(', ')}];`);
  }

  lines.push('}');
  return lines.join('\n');
}

function dotNode(node) {
  const id = dotId(node.id);
  const label = node.name == null ? '' : 'label="' + escapeDot(node.name) + '", ';
  const type = node.type || 'task';

  if (isEvent(type)) {
    const isEnd = type === 'endEvent';
    return `${id} [${label}shape=${isEnd ? 'doublecircle' : 'circle'}, width=0.4, fixedsize=true];`;
  }
  if (isGateway(type)) {
    return `${id} [${label}shape=diamond, width=0.5, height=0.5];`;
  }
  if (isArtifact(type)) {
    if (type === 'textAnnotation') return `${id} [${label}shape=note];`;
    if (type === 'dataObjectReference') return `${id} [${label}shape=note, style=filled, fillcolor="#FFFFCC"];`;
    if (type === 'dataStoreReference') return `${id} [${label}shape=cylinder];`;
    return `${id} [${label}shape=box, style=dashed];`;
  }
  // A task and an ad hoc subprocess can both be a rounded box with no cluster.
  const style = type === 'callActivity' ? 'bold' : 'rounded';
  const tag = SUPPORTED_NODE_TYPES.has(node.type) ? `, bpmnType=${bpmnXmlTagOf(node)}` : '';
  return `${id} [${label}shape=box, style=${style}${tag}];`;
}

function dotId(id) {
  return /^[a-z_]\w*$/i.test(id) && !/^(node|edge|strict|graph|digraph|subgraph)$/i.test(id)
    ? id : '"' + escapeDot(id) + '"';
}

function escapeDot(s) {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
}

function unquote(value) {
  if (!value.startsWith('"')) return value;
  return value.slice(1, -1).replace(/\\([\\"nr])/g, (_, c) => c === 'n' ? '\n' : c === 'r' ? '\r' : c);
}

// Read whole values so a label containing "]" or "style=dashed" cannot
// end the attribute list or turn a sequence flow into a message flow.
function attributes(text) {
  const attrs = {};
  for (const [, key, value] of text.matchAll(/(\w+)\s*=\s*("(?:\\.|[^"\\])*"|[^\s,;"]+)/g)) {
    attrs[key] = unquote(value);
  }
  return attrs;
}

// ═══════════════════════════════════════════════════════════════════════
// IMPORT: DOT → Logic-Core (subset parser)
// ═══════════════════════════════════════════════════════════════════════

/**
 * Parse a DOT subset into a Logic-Core JSON.
 * Supports: digraph, subgraph cluster_, node declarations, edges.
 * NOT a full DOT parser — handles the output of logicCoreToDot.
 *
 * @param {string} dotString - DOT format string
 * @returns {object} Logic-Core JSON
 */
/**
 * Split a DOT body into statements: at newlines and `;`, after `{` and around `}`, but never
 * inside a quoted string or an attribute list. So `digraph { a -> b; a -> c; }` on one line and
 * the same graph over six lines produce the same statements (#66).
 */
function splitDotStatements(text) {
  const out = [];
  let cur = '';
  let quote = false;
  let depth = 0;
  const flush = () => { const t = cur.trim(); if (t) out.push(t); cur = ''; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      cur += c;
      if (c === '\\' && i + 1 < text.length) cur += text[++i];
      else if (c === '"') quote = false;
      continue;
    }
    if (c === '"') { quote = true; cur += c; }
    else if (c === '[') { depth++; cur += c; }
    else if (c === ']') { depth = Math.max(0, depth - 1); cur += c; }
    else if (depth > 0) cur += c === '\n' ? ' ' : c;
    else if (c === '\n' || c === ';') flush();
    else if (c === '{') { cur += c; flush(); }
    else if (c === '}') { flush(); out.push('}'); }
    else cur += c;
  }
  flush();
  return out;
}

function dotToLogicCore(dotString) {
  const withoutComments = dotString.split('\n').filter(l => !l.trim().startsWith('//')).join('\n');
  const lines = splitDotStatements(withoutComments);
  let unrecognized = 0;
  let recognized = 0; // node and edge statements, wherever they landed

  const root = { id: 'Process_1', name: 'Process', nodes: [], edges: [], lanes: [] };
  const pools = [];
  const messageFlows = [];
  const collapsedPools = [];
  let singleProcess = false;
  let language;

  // Keep the model separate from the stack: closing a cluster changes
  // where the next statement belongs, not which clusters we return.
  const stack = [{ proc: root }];
  for (const line of lines) {
    if (/^(di)?graph\s|^rankdir=|^(node|edge)\s*\[/.test(line)) continue;
    if (line === '{' || line === '}') {
      if (line === '}' && stack.length > 1) stack.pop();
      continue;
    }

    const { proc, lane } = stack.at(-1);
    const cluster = line.match(/^subgraph\s+("cluster[_:](?:\\.|[^"\\])*"|cluster_[^\s{]+)\s*\{?$/);
    if (cluster) {
      const name = unquote(cluster[1]);
      const id = name.slice('cluster_'.length);
      if (name.startsWith('cluster:')) {
        const task = proc.nodes.at(-1);
        if (task?.id !== id) throw new Error('DOT import: no preceding subprocess ' + id);
        if (!isSubProcessTag(task.type)) task.type = 'subProcess';
        task.nodes = [];
        task.edges = [];
        stack.push({ proc: task });
      } else if (proc === root) {
        const pool = { id, name: id, nodes: [], edges: [], lanes: [] };
        pools.push(pool);
        stack.push({ proc: pool });
      } else {
        const child = { id, name: id };
        const lanes = lane ? (lane.children ??= []) : (proc.lanes ??= []);
        lanes.push(child);
        stack.push({ proc, lane: child });
      }
      continue;
    }

    if (line.startsWith('bpmnLanguage=')) {
      language = unquote(line.slice('bpmnLanguage='.length));
      continue;
    }
    if (line === 'bpmnProcess=true') { singleProcess = true; continue; }
    if (line.startsWith('expanded=')) { proc.isExpanded = line === 'expanded=true'; continue; }
    if (line.startsWith('label=')) {
      if (lane) lane.name = unquote(line.slice(6));
      else if (proc !== root && !isSubProcessTag(proc.type)) proc.name = unquote(line.slice(6));
      continue;
    }
    if (/^(style|color|fillcolor)=/.test(line)) continue;

    // splitDotStatements already found the end of the attribute list,
    // including any quoted brackets. Parse node and edge attributes alike.
    const bracket = line.indexOf('[');
    if (bracket !== -1 && !line.endsWith(']')) { unrecognized++; continue; }
    const head = bracket === -1 ? line : line.slice(0, bracket).trim();
    const attrs = bracket === -1 ? {} : attributes(line.slice(bracket + 1, -1));
    const edge = head.match(/^(\S+?)\s*->\s*(\S+)$/);
    if (edge) {
      recognized++;
      const source = unquote(edge[1]);
      const target = unquote(edge[2]);
      if (attrs.style === 'dashed') {
        const flow = { id: attrs.id ?? 'MessageFlow_' + (messageFlows.length + 1), source, target };
        if (attrs.label != null) flow.name = attrs.label;
        messageFlows.push(flow);
      } else {
        // normalizeEdgeIds assigns unique ids later, also for parallel edges (#66).
        const flow = { source, target };
        if (attrs.label != null) flow.label = attrs.label;
        if (attrs.style === 'bold') flow.isDefault = true;
        if (attrs.color === '#2D7BB6') flow.isHappyPath = true;
        proc.edges.push(flow);
      }
    } else if (bracket !== -1 && /^\S+$/.test(head)) {
      recognized++;
      const id = unquote(head);
      if (proc === root && pools.length && !singleProcess && attrs.style === 'filled,bold') {
        collapsedPools.push({ id, name: attrs.label ?? id });
        continue;
      }
      const node = { id, type: nodeTypeOfTag(attrs.bpmnType) ?? inferTypeFromDotShape(attrs, id) };
      if (isAdHocTag(attrs.bpmnType)) node.isAdHoc = true;
      if (attrs.label != null) node.name = attrs.label;
      if (lane) node.lane = lane.id;
      proc.nodes.push(node);
    } else {
      unrecognized++;
    }
  }

  if (unrecognized > 0 && recognized === 0) {
    throw new Error(`DOT import: ${unrecognized} statement(s) found, none recognised as a node or an edge — `
      + 'only the output of logicCoreToDot is guaranteed to parse');
  }

  const model = singleProcess && pools.length === 1 ? pools[0]
    : pools.length ? { pools, messageFlows, collapsedPools } : root;
  if (language) model.language = language;
  return model;
}

function inferTypeFromDotShape({ shape = 'box', style }, nodeId) {
  const id = (nodeId || '').toLowerCase();
  switch (shape) {
    case 'circle':
      return id.includes('end') ? 'endEvent' : 'startEvent';
    case 'doublecircle':
      return 'endEvent';
    case 'diamond':
      if (id.includes('parallel') || id.includes('and')) return 'parallelGateway';
      if (id.includes('inclusive') || id.includes('or')) return 'inclusiveGateway';
      return 'exclusiveGateway';
    case 'note':
      return style === 'filled' ? 'dataObjectReference' : 'textAnnotation';
    case 'cylinder':
      return 'dataStoreReference';
    default:
      if (shape === 'box' && style === 'bold') return 'callActivity';
      if (shape === 'box' && style === 'dashed') return 'group';
      if (id.includes('service')) return 'serviceTask';
      if (id.includes('user')) return 'userTask';
      if (id.includes('script')) return 'scriptTask';
      if (id.includes('send')) return 'sendTask';
      if (id.includes('receive')) return 'receiveTask';
      if (id.includes('rule')) return 'businessRuleTask';
      return 'task';
  }
}

export { logicCoreToDot, dotToLogicCore };
