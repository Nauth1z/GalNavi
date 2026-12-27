import type { GalNaviProject, GuideDocument, GuideEdge, GuideNode } from '../domain/model';
import { CURRENT_SCHEMA_VERSION, ensureHistoricalSourceBaseline, galNaviProjectSchema } from '../domain/model';
import { createSession, startProgress } from '../domain/progress';
import { assertLogicalSize, CURRENT_DISK_SCHEMA_VERSION, decodeProjectDto, encodeProjectDto, utf8ByteLength } from './projectCodec';
import { LEGACY_PROJECT_SIZE, MAX_PROJECT_SIZE } from './projectLimits';
export { LEGACY_PROJECT_SIZE, MAX_PROJECT_SIZE } from './projectLimits';

// Schema 2 also stores source baselines and per-node synchronization snapshots.
// Keep the historical input bound; reserve finite space for these extra copies.
const readNotices = new WeakMap<GalNaviProject, string>();
export const projectReadNotice = (project: GalNaviProject): string | undefined => readNotices.get(project);

interface ValidatedGraphIndex {
  nodesById: Map<string, GuideNode>;
  edgesById: Map<string, GuideEdge>;
  endings: Set<string>;
}
const validatedGraphCache = new WeakMap<GuideDocument, ValidatedGraphIndex>();

export interface ProjectExportOptions {
  includeProgress?: boolean;
}

export function exportProjectJson(project: GalNaviProject, options: ProjectExportOptions = {}): string {
  const exportProject = options.includeProgress === false ? resetProgressForExport(project) : project;
  const validated = galNaviProjectSchema.parse(exportProject);
  validateIntegrity(validated);
  const contents = JSON.stringify(encodeProjectDto(validated), null, 2);
  if (utf8ByteLength(contents) > MAX_PROJECT_SIZE) throw new Error('项目文件超过 32 MiB 限制；请精简内容后重试保存');
  return contents;
}

function resetProgressForExport(project: GalNaviProject): GalNaviProject {
  const root = project.guide.nodes.find((node) => node.kind === 'root') ?? project.guide.nodes[0];
  const session = createSession('第一周目', project.updatedAt);
  const started = root ? startProgress(session, root.id, project.guide, project.updatedAt) : session;
  return { ...project, sessions: [started], activeSessionId: started.id };
}

export function importProjectJson(contents: string): GalNaviProject {
  return readProjectJson(contents).project;
}

export function readProjectJson(contents: string): { project: GalNaviProject; migrated: boolean; repairs: string[] } {
  const size = utf8ByteLength(contents);
  if (size > MAX_PROJECT_SIZE) throw new Error('项目文件超过 32 MiB 限制');
  let candidate: unknown;
  try { candidate = JSON.parse(contents); } catch { throw new Error('项目 JSON 已损坏，无法读取'); }
  if (!candidate || typeof candidate !== 'object') throw new Error('项目文件不是有效对象');
  const version = Reflect.get(candidate, 'schemaVersion');
  if (typeof version === 'number' && version > CURRENT_DISK_SCHEMA_VERSION) throw new Error(`不支持的项目版本：${version}，需要较新版本的 GalNavi`);
  if (version === 1) {
    if (size > LEGACY_PROJECT_SIZE) throw new Error('旧格式项目文件超过 10 MiB 限制');
    // Schema 1 never recorded which source produced a manually edited graph.
    const source = Reflect.get(candidate, 'source');
    candidate = { ...candidate, schemaVersion: 2, source: { ...source, parsedRawText: null } };
  } else if (version === CURRENT_DISK_SCHEMA_VERSION) candidate = decodeProjectDto(candidate);
  else if (version !== CURRENT_SCHEMA_VERSION) throw new Error(`不支持的项目版本：${String(version)}`);
  const parsed = galNaviProjectSchema.safeParse(candidate);
  if (!parsed.success) throw new Error(`项目数据校验失败：${parsed.error.issues[0]?.message ?? '未知格式错误'}`);
  const repairs: string[] = [];
  const project = ensureHistoricalSourceBaseline(version === 1 ? repairLegacyProgress(parsed.data, repairs) : parsed.data);
  validateIntegrity(project);
  if (version !== CURRENT_DISK_SCHEMA_VERSION || project !== parsed.data) assertLogicalSize(project);
  if (repairs.length) readNotices.set(project, repairs.join('；'));
  return { project, migrated: version === 1 || version === 2, repairs };
}

function repairLegacyProgress(project: GalNaviProject, repairs: string[]): GalNaviProject {
  // Structural and identity errors remain fatal even when another session has stale references.
  const graphIndex = getValidatedGraphIndex(project.guide);
  const sessionIds = uniqueIds(project.sessions, '会话');
  if (project.activeSessionId !== undefined && !sessionIds.has(project.activeSessionId)) throw new Error('项目结构损坏：活动会话不存在');
  project.sessions.forEach((session) => uniqueIds(session.history, '进度事件'));
  const root = project.guide.nodes.find((node) => node.kind === 'root') ?? project.guide.nodes[0];
  const validateSession = (session: GalNaviProject['sessions'][number]) => validateIntegrity({ ...project, sessions: [session], activeSessionId: undefined });
  const sessions = project.sessions.map((session) => {
    try { validateSession(session); return session; }
    catch (error) { if (!(error instanceof ProgressReferenceError)) throw error; }
    const cleaned = { ...session,
      visitedNodeIds: session.visitedNodeIds.filter((id) => graphIndex.nodesById.has(id)),
      chosenEdgeIds: session.chosenEdgeIds.filter((id) => graphIndex.edgesById.has(id)),
      completedEndingNodeIds: session.completedEndingNodeIds.filter((id) => graphIndex.endings.has(id)),
    };
    const removed = session.visitedNodeIds.length + session.chosenEdgeIds.length + session.completedEndingNodeIds.length
      - cleaned.visitedNodeIds.length - cleaned.chosenEdgeIds.length - cleaned.completedEndingNodeIds.length;
    let invalidHistory = false;
    try { validateSession({ ...cleaned, currentNodeId: undefined }); }
    catch (error) { if (!(error instanceof ProgressReferenceError)) throw error; invalidHistory = true; }
    const missingCurrent = session.currentNodeId !== undefined && !graphIndex.nodesById.has(session.currentNodeId);
    if (invalidHistory || missingCurrent) {
      cleaned.currentNodeId = missingCurrent ? root?.id : session.currentNodeId;
      cleaned.history = cleaned.currentNodeId === undefined ? [] : [{ id: 'migration-start', type: 'start', nodeId: cleaned.currentNodeId, timestamp: session.updatedAt,
        checkpoint: { visitedNodeIds: cleaned.visitedNodeIds, chosenEdgeIds: cleaned.chosenEdgeIds, completedEndingNodeIds: cleaned.completedEndingNodeIds },
      }];
    }
    repairs.push(`会话“${session.name}”（${session.id}）：清理 ${removed} 条失效进度记录${invalidHistory || missingCurrent ? `，${invalidHistory ? '旧回退历史含失效引用' : '原当前位置已不存在'}，已重建回退起点（${missingCurrent ? '当前位置已重置至图起点' : '保留当前位置'}），不能回退至迁移前` : '，保留有效历史和当前位置'}`);
    return cleaned;
  });
  return { ...project, sessions };
}

function uniqueIds(items: { id: string }[], label: string) {
  const ids = new Set<string>();
  for (let i = 0; i < items.length; i++) {
    const id = items[i]!.id;
    if (ids.has(id)) throw new Error(`项目结构损坏：${label} ID 重复`);
    ids.add(id);
  }
  return ids;
}

function getValidatedGraphIndex(guide: GuideDocument): ValidatedGraphIndex {
  const cached = validatedGraphCache.get(guide);
  if (cached) return cached;
  const nodesById = new Map<string, GuideNode>();
  const endings = new Set<string>();
  for (let i = 0; i < guide.nodes.length; i++) {
    const node = guide.nodes[i]!;
    if (nodesById.has(node.id)) throw new Error('项目结构损坏：节点 ID 重复');
    nodesById.set(node.id, node);
    if (node.kind === 'ending') endings.add(node.id);
  }
  const edgesById = new Map<string, GuideEdge>();
  for (let i = 0; i < guide.edges.length; i++) {
    const edge = guide.edges[i]!;
    if (edgesById.has(edge.id)) throw new Error('项目结构损坏：连接 ID 重复');
    if (!nodesById.has(edge.source) || !nodesById.has(edge.target)) throw new Error('项目结构损坏：连接引用不存在的节点');
    edgesById.set(edge.id, edge);
  }
  const result: ValidatedGraphIndex = { nodesById, edgesById, endings };
  validatedGraphCache.set(guide, result);
  return result;
}

export class ProgressReferenceError extends Error {}
export function validateGraphIntegrity(guide: GuideDocument): void {
  getValidatedGraphIndex(guide);
}

export function validateIntegrity(project: GalNaviProject): void {
  const { nodesById, edgesById, endings } = getValidatedGraphIndex(project.guide);
  const sessions = uniqueIds(project.sessions, '会话');
  const requireNode = (id: string | undefined) => { if (id !== undefined && !nodesById.has(id)) throw new ProgressReferenceError('项目结构损坏：进度引用不存在的节点'); };
  const requireEdge = (id: string) => { if (!edgesById.has(id)) throw new ProgressReferenceError('项目结构损坏：进度引用不存在的连接'); };
  if (project.activeSessionId !== undefined && !sessions.has(project.activeSessionId)) throw new Error('项目结构损坏：活动会话不存在');
  for (const session of project.sessions) {
    uniqueIds(session.history, '进度事件');
    requireNode(session.currentNodeId);
    for (let i = 0; i < session.visitedNodeIds.length; i++) requireNode(session.visitedNodeIds[i]);
    for (let i = 0; i < session.completedEndingNodeIds.length; i++) {
      if (!endings.has(session.completedEndingNodeIds[i]!)) throw new ProgressReferenceError('项目结构损坏：结局引用无效');
    }
    for (let i = 0; i < session.chosenEdgeIds.length; i++) requireEdge(session.chosenEdgeIds[i]!);
    for (const event of session.history) {
      if (event.type === 'start') {
        requireNode(event.nodeId);
        if (event.checkpoint) {
          for (let i = 0; i < event.checkpoint.visitedNodeIds.length; i++) requireNode(event.checkpoint.visitedNodeIds[i]);
          for (let i = 0; i < event.checkpoint.chosenEdgeIds.length; i++) requireEdge(event.checkpoint.chosenEdgeIds[i]!);
          for (let i = 0; i < event.checkpoint.completedEndingNodeIds.length; i++) {
            if (!endings.has(event.checkpoint.completedEndingNodeIds[i]!)) throw new ProgressReferenceError('项目结构损坏：检查点结局引用无效');
          }
        }
      }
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
  const copy = { ...project, id: `project-${crypto.randomUUID()}`, title: `${project.title}（副本）`, createdAt: Date.now(), updatedAt: Date.now() };
  const notice = readNotices.get(project); if (notice) readNotices.set(copy, notice);
  return copy;
}
