import type { GuideDocument, ParserDiagnostic } from './model';
import { stableId } from './model';
import { deriveLoadBranchProjections } from './loadProjection';
import { getGraphIndex, isPlayableFlowEdge } from './graphOrder';

const diagnostic = (code: string, message: string, severity: ParserDiagnostic['severity'], relatedNodeIds?: string[]): ParserDiagnostic => ({
  id: stableId('diag', `${code}:${message}:${relatedNodeIds?.join(',') ?? ''}`), code, message, severity, relatedNodeIds,
});

export function validateGraph(graph: GuideDocument): ParserDiagnostic[] {
  const cached = validationCache.get(graph); if (cached) return cached;
  const result: ParserDiagnostic[] = [];
  const ids = new Set(graph.nodes.map((node) => node.id));
  const { nodes: nodesById, outgoing: indexedOutgoing, savesBySlot } = getGraphIndex(graph);
  const validFlow = graph.edges.filter((edge) => isPlayableFlowEdge(edge) && ids.has(edge.source) && ids.has(edge.target));
  const projectedLoadIds = new Set(deriveLoadBranchProjections(graph).map((projection) => projection.loadNodeId));
  for (const edge of graph.edges) {
    if (!ids.has(edge.source) || !ids.has(edge.target)) result.push(diagnostic('INVALID_EDGE_REFERENCE', `连接 ${edge.id} 引用了不存在的节点`, 'error'));
  }
  const incident = new Set(graph.edges.flatMap((edge) => [edge.source, edge.target]));
  const flowIncoming = new Set(validFlow.map((edge) => edge.target));
  const flowOutgoing = new Map<string, typeof validFlow>();
  for (const edge of validFlow) { const entries = flowOutgoing.get(edge.source) ?? []; entries.push(edge); flowOutgoing.set(edge.source, entries); }
  for (const node of graph.nodes) {
    if (node.kind === 'load') {
      const references = (indexedOutgoing.get(node.id) ?? []).filter((edge) => edge.kind === 'load_reference');
      const candidates = node.saveSlot ? savesBySlot.get(node.saveSlot) ?? [] : [];
      if (references.length === 0) {
        if (candidates.length > 1) result.push({ ...diagnostic('AMBIGUOUS_LOAD', `“${node.label}”对应多个存档候选`, 'warning', [node.id, ...candidates.map((candidate) => candidate.id)]), sourceRange: node.source });
        else result.push({ ...diagnostic('UNMATCHED_LOAD', `无法为“${node.label}”找到对应存档`, 'error', [node.id]), sourceRange: node.source });
      } else if (references.length > 1) {
        const targets = references.map((edge) => edge.target).filter((id, index, items) => ids.has(id) && items.indexOf(id) === index);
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
    if (node.kind === 'choice_group' && (flowOutgoing.get(node.id) ?? []).filter((edge) => edge.kind === 'choice').length < 2) result.push(diagnostic('INCOMPLETE_CHOICE_GROUP', `选择组“${node.label}”不足两个分支`, 'warning', [node.id]));
    if (node.parseConfidence < 0.6) result.push({ ...diagnostic('LOW_CONFIDENCE', `“${node.label}”的解析置信度较低`, 'warning', [node.id]), sourceRange: node.source });
  }
  // Kahn's algorithm avoids recursion limits on long walkthroughs.
  const degrees = new Map(graph.nodes.map((node) => [node.id, 0]));
  for (const edge of validFlow) degrees.set(edge.target, degrees.get(edge.target)! + 1);
  const queue = graph.nodes.filter((node) => degrees.get(node.id) === 0).map((node) => node.id);
  for (let cursor = 0; cursor < queue.length; cursor++) for (const edge of flowOutgoing.get(queue[cursor]!) ?? []) {
    const remaining = degrees.get(edge.target)! - 1; degrees.set(edge.target, remaining); if (!remaining) queue.push(edge.target);
  }
  if (queue.length !== graph.nodes.length) result.push(diagnostic('FLOW_CYCLE', '普通流程边中存在环', 'error'));
  const diagnostics = dedupe(result); validationCache.set(graph, diagnostics); return diagnostics;
}

const validationCache = new WeakMap<GuideDocument, ParserDiagnostic[]>();

function dedupe(items: ParserDiagnostic[]): ParserDiagnostic[] {
  const seen = new Set<string>();
  return items.filter((item) => !seen.has(item.id) && Boolean(seen.add(item.id)));
}
