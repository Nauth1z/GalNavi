import type { GalNaviProject, GuideDocument } from '../domain/model';
import { CURRENT_SCHEMA_VERSION, ensureHistoricalSourceBaseline, galNaviProjectSchema } from '../domain/model';
import { createSession, startProgress } from '../domain/progress';

export interface ProjectExportOptions {
  includeProgress?: boolean;
}

export function exportProjectJson(project: GalNaviProject, options: ProjectExportOptions = {}): string {
  const exportProject = options.includeProgress === false ? resetProgressForExport(project) : project;
  const validated = galNaviProjectSchema.parse(exportProject);
  validateIntegrity(validated);
  const contents = JSON.stringify(validated, null, 2);
  if (new TextEncoder().encode(contents).byteLength > 10 * 1024 * 1024) throw new Error('项目文件超过 10 MB 限制；请精简内容后重试保存');
  return contents;
}

function resetProgressForExport(project: GalNaviProject): GalNaviProject {
  const root = project.guide.nodes.find((node) => node.kind === 'root') ?? project.guide.nodes[0];
  const session = createSession('第一周目', project.updatedAt);
  const started = root ? startProgress(session, root.id, project.guide, project.updatedAt) : session;
  return { ...project, sessions: [started], activeSessionId: started.id };
}

export function importProjectJson(contents: string): GalNaviProject {
  if (new TextEncoder().encode(contents).byteLength > 10 * 1024 * 1024) throw new Error('项目文件超过 10 MB 限制');
  let candidate: unknown;
  try { candidate = JSON.parse(contents); } catch { throw new Error('项目 JSON 已损坏，无法读取'); }
  if (!candidate || typeof candidate !== 'object') throw new Error('项目文件不是有效对象');
  const version = Reflect.get(candidate, 'schemaVersion');
  if (typeof version === 'number' && version > CURRENT_SCHEMA_VERSION) throw new Error(`不支持的项目版本：${version}，需要较新版本的 GalNavi`);
  if (version === 1) {
    // Schema 1 never recorded which source produced a manually edited graph.
    const source = Reflect.get(candidate, 'source');
    candidate = { ...candidate, schemaVersion: 2, source: { ...source, parsedRawText: null } };
  } else if (version !== CURRENT_SCHEMA_VERSION) throw new Error(`不支持的项目版本：${String(version)}`);
  const parsed = galNaviProjectSchema.safeParse(candidate);
  if (!parsed.success) throw new Error(`项目数据校验失败：${parsed.error.issues[0]?.message ?? '未知格式错误'}`);
  validateIntegrity(parsed.data);
  return ensureHistoricalSourceBaseline(parsed.data);
}

function uniqueIds(items: { id: string }[], label: string) {
    const ids = new Set(items.map((item) => item.id));
    if (ids.size !== items.length) throw new Error(`项目结构损坏：${label} ID 重复`);
    return ids;
}
export class ProgressReferenceError extends Error {}
export function validateGraphIntegrity(guide: GuideDocument): void {
  const nodes = uniqueIds(guide.nodes, '节点'); uniqueIds(guide.edges, '连接');
  for (const edge of guide.edges) if (!nodes.has(edge.source) || !nodes.has(edge.target)) throw new Error('项目结构损坏：连接引用不存在的节点');
}
export function validateIntegrity(project: GalNaviProject): void {
  validateGraphIntegrity(project.guide);
  const nodes = new Set(project.guide.nodes.map((node) => node.id));
  const edges = new Set(project.guide.edges.map((edge) => edge.id));
  const edgesById = new Map(project.guide.edges.map((edge) => [edge.id, edge]));
  const nodesById = new Map(project.guide.nodes.map((node) => [node.id, node]));
  const sessions = uniqueIds(project.sessions, '会话');
  const requireNode = (id: string | undefined) => { if (id !== undefined && !nodes.has(id)) throw new ProgressReferenceError('项目结构损坏：进度引用不存在的节点'); };
  const requireEdge = (id: string) => { if (!edges.has(id)) throw new ProgressReferenceError('项目结构损坏：进度引用不存在的连接'); };
  if (project.activeSessionId !== undefined && !sessions.has(project.activeSessionId)) throw new Error('项目结构损坏：活动会话不存在');
  const endings = new Set(project.guide.nodes.filter((node) => node.kind === 'ending').map((node) => node.id));
  for (const session of project.sessions) {
    uniqueIds(session.history, '进度事件');
    requireNode(session.currentNodeId);
    session.visitedNodeIds.forEach(requireNode);
    session.completedEndingNodeIds.forEach((id) => { if (!endings.has(id)) throw new ProgressReferenceError('项目结构损坏：结局引用无效'); });
    session.chosenEdgeIds.forEach(requireEdge);
    for (const event of session.history) {
      if (event.type === 'start') requireNode(event.nodeId);
      if (event.type === 'advance') {
        requireNode(event.fromNodeId); requireNode(event.toNodeId); requireEdge(event.edgeId);
        const edge = edgesById.get(event.edgeId)!;
        if (edge.source !== event.fromNodeId || edge.target !== event.toNodeId || edge.kind === 'load_reference') throw new ProgressReferenceError('项目结构损坏：历史推进与连接不一致');
      }
      if (event.type === 'load') { requireNode(event.fromNodeId); requireNode(event.saveNodeId); if (nodesById.get(event.fromNodeId)?.kind !== 'load' || nodesById.get(event.saveNodeId)?.kind !== 'save') throw new ProgressReferenceError('项目结构损坏：历史读档节点类型不一致'); }
      if (event.type === 'rollback' && event.toNodeId) requireNode(event.toNodeId);
    }
  }
}

export function copyProject(project: GalNaviProject): GalNaviProject {
  // IDs inside a project are local; keeping them preserves all graph/history references.
  return { ...project, id: `project-${crypto.randomUUID()}`, title: `${project.title}（副本）`, createdAt: Date.now(), updatedAt: Date.now() };
}
