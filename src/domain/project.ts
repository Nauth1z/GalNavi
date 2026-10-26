import type { GalNaviProject, GuideDocument, GuideEdge, GuideNode } from './model';
import { CURRENT_SCHEMA_VERSION, stableId } from './model';
import { createSession, startProgress } from './progress';
import { manualDetailFromEditor, sourceDetail } from './sourceContent';

export function createProject(title: string, rawText: string, guide: GuideDocument, now = Date.now(), pendingProjectId?: string): GalNaviProject {
  const id = pendingProjectId ?? stableId('project', `${title}:${now}:${cryptoRandom()}`);
  const scopedGuide = namespaceGuide(guide, id);
  const session = createSession('第一周目', now);
  const root = scopedGuide.nodes.find((node) => node.kind === 'root') ?? scopedGuide.nodes[0];
  const started = root ? startProgress(session, root.id, scopedGuide, now) : session;
  return { schemaVersion: CURRENT_SCHEMA_VERSION, id, title, source: { rawText, format: 'plain_text', parsedRawText: rawText }, guide: scopedGuide, sessions: [started], activeSessionId: started.id, createdAt: now, updatedAt: now };
}

export function namespacedNodeId(projectId: string, node: Pick<GuideNode, 'id' | 'kind'>): string {
  return stableId(node.kind, `${projectId}:${node.id}`);
}

export function namespaceGuide(guide: GuideDocument, projectId: string): GuideDocument {
  const idMap = new Map(guide.nodes.map((node) => [node.id, namespacedNodeId(projectId, node)]));
  return {
    nodes: guide.nodes.map((node) => ({ ...node, id: idMap.get(node.id)! })),
    edges: guide.edges.map((edge) => ({ ...edge, id: stableId('edge', `${projectId}:${edge.id}`), source: idMap.get(edge.source) ?? edge.source, target: idMap.get(edge.target) ?? edge.target })),
  };
}

export function updateNode(graph: GuideDocument, nodeId: string, changes: Partial<Omit<GuideNode, 'id'>>, currentSourceText?: string): GuideDocument {
  return { ...graph, nodes: graph.nodes.map((node) => {
    if (node.id !== nodeId) return node;
    const updated = { ...node, ...changes, userEdited: true };
    if (node.sourceContent && Object.hasOwn(changes, 'detail')) {
      const derived = currentSourceText !== undefined ? sourceDetail(currentSourceText) : node.sourceContent.derivedDetail ?? '';
      updated.sourceContent = { ...node.sourceContent, manualDetail: manualDetailFromEditor(changes.detail, derived), derivedDetail: derived };
    }
    return updated;
  }) };
}
export function deleteNode(graph: GuideDocument, nodeId: string): GuideDocument {
  return { nodes: graph.nodes.filter((node) => node.id !== nodeId), edges: graph.edges.filter((edge) => edge.source !== nodeId && edge.target !== nodeId) };
}
export function upsertEdge(graph: GuideDocument, edge: GuideEdge): GuideDocument {
  if (!graph.nodes.some((node) => node.id === edge.source) || !graph.nodes.some((node) => node.id === edge.target)) throw new Error('连接端点已失效：源节点或目标节点不属于当前项目');
  return { ...graph, edges: [...graph.edges.filter((item) => item.id !== edge.id), edge] };
}
export function getMergeProblem(graph: GuideDocument, id: string): string | undefined {
  const first = graph.nodes.find((node) => node.id === id);
  const outgoing = graph.edges.filter((edge) => edge.source === id);
  const link = outgoing[0];
  const second = graph.nodes.find((node) => node.id === link?.target);
  const textKinds = new Set(['step', 'note']);
  if (!first || !second || !textKinds.has(first.kind) || first.kind !== second.kind || first.id === second.id) return '仅支持合并同类型的相邻步骤或注记文本节点';
  if (outgoing.length !== 1 || link?.kind !== 'progress' || link.condition) return '第一个节点必须只有一条无条件的普通流程出边';
  if (graph.edges.filter((edge) => edge.target === second.id).length !== 1) return '第二个节点存在其他入边，合并会破坏路线';
  if (graph.edges.some((edge) => edge.source === second.id && edge.target === id)) return '不能合并带回连的节点';
  return undefined;
}
const cryptoRandom = () => globalThis.crypto?.randomUUID?.() ?? `${Math.random()}`;
