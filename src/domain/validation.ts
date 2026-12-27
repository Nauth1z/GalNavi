import type { GuideDocument, GuideEdge, ParserDiagnostic } from './model';
import { stableId } from './model';
import { deriveLoadBranchProjections } from './loadProjection';
import { getGraphIndex, isPlayableFlowEdge } from './graphOrder';

const diagnostic = (code: string, message: string, severity: ParserDiagnostic['severity'], relatedNodeIds?: string[]): ParserDiagnostic => ({
  id: stableId('diag', `${code}:${message}:${relatedNodeIds?.join(',') ?? ''}`), code, message, severity, relatedNodeIds,
});

export function validateGraph(graph: GuideDocument): ParserDiagnostic[] {
  const cached = validationCache.get(graph); if (cached) return cached;
  const result: ParserDiagnostic[] = [];
  const { nodes: nodesById, outgoing: indexedOutgoing, savesBySlot } = getGraphIndex(graph);
  const projections = deriveLoadBranchProjections(graph);
  const projectedLoadIds = new Set<string>();
  for (let i = 0; i < projections.length; i++) projectedLoadIds.add(projections[i]!.loadNodeId);

  const incident = new Set<string>();
  const flowIncoming = new Set<string>();
  const flowOutgoing = new Map<string, GuideEdge[]>();
  const degrees = new Map<string, number>();
  for (let i = 0; i < graph.nodes.length; i++) degrees.set(graph.nodes[i]!.id, 0);

  for (let i = 0; i < graph.edges.length; i++) {
    const edge = graph.edges[i]!;
    incident.add(edge.source);
    incident.add(edge.target);
    const validEndpoints = nodesById.has(edge.source) && nodesById.has(edge.target);
    if (!validEndpoints) {
      result.push(diagnostic('INVALID_EDGE_REFERENCE', `连接 ${edge.id} 引用了不存在的节点`, 'error'));
      continue;
    }
    if (isPlayableFlowEdge(edge)) {
      flowIncoming.add(edge.target);
      let entries = flowOutgoing.get(edge.source);
      if (!entries) { entries = []; flowOutgoing.set(edge.source, entries); }
      entries.push(edge);
      degrees.set(edge.target, degrees.get(edge.target)! + 1);
    }
  }

  for (let i = 0; i < graph.nodes.length; i++) {
    const node = graph.nodes[i]!;
    if (node.kind === 'load') {
      const nodeOut = indexedOutgoing.get(node.id);
      const references: GuideEdge[] = [];
      if (nodeOut) {
        for (let j = 0; j < nodeOut.length; j++) if (nodeOut[j]!.kind === 'load_reference') references.push(nodeOut[j]!);
      }
      const candidates = node.saveSlot ? savesBySlot.get(node.saveSlot) ?? [] : [];
      if (references.length === 0) {
        if (candidates.length > 1) result.push({ ...diagnostic('AMBIGUOUS_LOAD', `“${node.label}”对应多个存档候选`, 'warning', [node.id, ...candidates.map((candidate) => candidate.id)]), sourceRange: node.source });
        else result.push({ ...diagnostic('UNMATCHED_LOAD', `无法为“${node.label}”找到对应存档`, 'error', [node.id]), sourceRange: node.source });
      } else if (references.length > 1) {
        const targets = references.map((edge) => edge.target).filter((id, index, items) => nodesById.has(id) && items.indexOf(id) === index);
        result.push({ ...diagnostic('AMBIGUOUS_LOAD', `“${node.label}”存在多个读档引用`, 'warning', [node.id, ...targets]), sourceRange: node.source });
      } else {
        const reference = references[0]!;
        const target = nodesById.get(reference.target);
        const slotsMatch = !node.saveSlot || node.saveSlot === target?.saveSlot;
        if (target?.kind !== 'save' || !slotsMatch) {
          result.push({ ...diagnostic('INVALID_LOAD_REFERENCE', `“${node.label}”没有指向同槽位的有效 SAVE`, 'error', [node.id, reference.target]), sourceRange: node.source });
        } else if (!projectedLoadIds.has(node.id)) {
          result.push({ ...diagnostic('LOAD_BRANCH_NOT_FOUND', `“${node.label}”之后没有可显示的读档分支`, 'warning', [node.id, target.id]), sourceRange: node.source });
        }
      }
      continue;
    }
    if (node.kind !== 'root' && !incident.has(node.id)) result.push(diagnostic('ISOLATED_NODE', `“${node.label}”是孤立节点`, 'warning', [node.id]));
    if (node.kind !== 'root' && !flowIncoming.has(node.id)) result.push(diagnostic('NO_ENTRY', `“${node.label}”没有流程入口`, 'warning', [node.id]));
    if (node.kind === 'ending' && flowOutgoing.has(node.id)) result.push(diagnostic('ENDING_HAS_OUTGOING', `结局“${node.label}”仍有流程出边`, 'error', [node.id]));
    if (node.kind === 'choice_group') {
      const out = flowOutgoing.get(node.id);
      let choiceCount = 0;
      if (out) for (let j = 0; j < out.length; j++) if (out[j]!.kind === 'choice') choiceCount++;
      if (choiceCount < 2) result.push(diagnostic('INCOMPLETE_CHOICE_GROUP', `选择组“${node.label}”不足两个分支`, 'warning', [node.id]));
    }
    if (node.parseConfidence < 0.6) result.push({ ...diagnostic('LOW_CONFIDENCE', `“${node.label}”的解析置信度较低`, 'warning', [node.id]), sourceRange: node.source });
  }

  // Kahn's algorithm avoids recursion limits on long walkthroughs.
  const queue: string[] = [];
  for (let i = 0; i < graph.nodes.length; i++) {
    const id = graph.nodes[i]!.id;
    if (degrees.get(id) === 0) queue.push(id);
  }
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const out = flowOutgoing.get(queue[cursor]!);
    if (!out) continue;
    for (let j = 0; j < out.length; j++) {
      const target = out[j]!.target;
      const remaining = degrees.get(target)! - 1;
      degrees.set(target, remaining);
      if (remaining === 0) queue.push(target);
    }
  }
  if (queue.length !== graph.nodes.length) result.push(diagnostic('FLOW_CYCLE', '普通流程边中存在环', 'error'));
  const diagnostics = dedupe(result); validationCache.set(graph, diagnostics); return diagnostics;
}

const validationCache = new WeakMap<GuideDocument, ParserDiagnostic[]>();

function dedupe(items: ParserDiagnostic[]): ParserDiagnostic[] {
  if (items.length <= 1) return items;
  const seen = new Set<string>();
  return items.filter((item) => !seen.has(item.id) && Boolean(seen.add(item.id)));
}
