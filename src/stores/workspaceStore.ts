import { create } from 'zustand';
import type { GalNaviProject, GuideDocument, GuideEdge, GuideNode, ParserDiagnostic } from '../domain/model';
import { ensureHistoricalSourceBaseline, stableId } from '../domain/model';
import { resolveSourceLine, resolveSourceRange, resolveSourceText } from '../domain/sourceLocations';
import { mergeSourceContent, synchronizeSourceContent } from '../domain/sourceContent';
import { writeBarrier } from '../storage/writeBarrier';
import { deleteNode, getMergeProblem, namespacedNodeId, namespaceGuide, updateNode, upsertEdge } from '../domain/project';
import { advanceProgress, createSession, rollbackProgress, startProgress } from '../domain/progress';
import { validateGraph } from '../domain/validation';
import { parseGuide } from '../parser';
import { saveQueue, type SaveStatus } from '../storage/saveQueue';
import { applyPositions, layoutGuide } from '../layout/elkLayout';
import { ProgressReferenceError, projectReadNotice, validateIntegrity } from '../storage/serialization';
import { useProjectListStore } from './projectListStore';
import { requestCurrentProjectFocus, setSourceLocationResolver, useUiStore } from './uiStore';

interface WorkspaceState {
  project?: GalNaviProject;
  diagnostics: ParserDiagnostic[];
  ignoredDiagnosticIds: string[];
  pendingBranchEdgeIds: string[];
  saving: boolean;
  saveStatus: SaveStatus;
  rebuilding: boolean;
  saveError?: string;
  guideHistory: GraphSnapshot[];
  guideFuture: GraphSnapshot[];
  editSource: (rawText: string) => void;
  retrySave: () => Promise<void>;
  open: (project: GalNaviProject, diagnostics?: ParserDiagnostic[]) => void;
  close: () => void;
  commit: (project: GalNaviProject, diagnostics?: ParserDiagnostic[]) => Promise<void>;
  commitGuide: (guide: GuideDocument, diagnostics?: ParserDiagnostic[]) => Promise<void>;
  undoGuide: () => Promise<void>;
  redoGuide: () => Promise<void>;
  reparse: () => Promise<void>;
  ignoreDiagnostic: (id: string) => void;
  rename: (title: string) => Promise<void>;
  editNode: (id: string, changes: Partial<Omit<GuideNode, 'id'>>) => Promise<void>;
  removeNode: (id: string) => Promise<void>;
  createNode: (kind?: GuideNode['kind']) => Promise<string | undefined>;
  splitNode: (id: string) => Promise<void>;
  mergeNext: (id: string) => Promise<void>;
  savePosition: (id: string, position: { x: number; y: number }) => Promise<void>;
  savePositions: (positions: Map<string, { x: number; y: number }>) => Promise<void>;
  setLoadTarget: (loadId: string, saveId?: string, expectedProjectId?: string) => Promise<void>;
  addEdge: (source: string, target: string, kind: GuideEdge['kind'], expectedProjectId?: string) => Promise<void>;
  editEdge: (id: string, kind: GuideEdge['kind']) => Promise<void>;
  removeEdge: (id: string) => Promise<void>;
  dismissBranch: () => void;
  advance: (edgeId?: string) => Promise<void>;
  rollback: () => Promise<void>;
  setCurrent: (nodeId: string) => Promise<void>;
}

type GraphSnapshot = Pick<GalNaviProject, 'guide' | 'sessions' | 'activeSessionId' | 'diagnostics' | 'ignoredDiagnosticIds'> & { parsedRawText: string | null; historicalRawText?: string; rawText: string; restoreProgress: boolean };
const snapshot = (project: GalNaviProject, restoreProgress = false): GraphSnapshot => ({ guide: project.guide, sessions: project.sessions, activeSessionId: project.activeSessionId, diagnostics: project.diagnostics, ignoredDiagnosticIds: project.ignoredDiagnosticIds, parsedRawText: project.source.parsedRawText, historicalRawText: project.source.historicalRawText, rawText: project.source.rawText, restoreProgress });
const resetSessions = (project: GalNaviProject, guide: GuideDocument) => project.sessions.map((session) => {
  const reset = createSession(session.name); const root = guide.nodes.find((node) => node.kind === 'root') ?? guide.nodes[0];
  return { ...(root ? startProgress(reset, root.id, guide) : reset), id: session.id, createdAt: session.createdAt };
});
const restore = (project: GalNaviProject, saved: GraphSnapshot): GalNaviProject => {
  const restored = { ...project, guide: saved.guide, diagnostics: saved.diagnostics, ignoredDiagnosticIds: saved.ignoredDiagnosticIds, sessions: saved.restoreProgress ? saved.sessions : project.sessions, activeSessionId: saved.restoreProgress ? saved.activeSessionId : project.activeSessionId, source: { ...project.source, parsedRawText: saved.parsedRawText, historicalRawText: saved.historicalRawText } };
  try { validateIntegrity(restored); } catch (error) { if (!(error instanceof ProgressReferenceError)) throw error; restored.sessions = resetSessions(restored, restored.guide); validateIntegrity(restored); useUiStore.getState().setNotice('恢复图结构影响了当前游玩引用，进度已重置到起点。', 'warning'); }
  return synchronizeSourceContent({ ...restored, source: { ...restored.source, rawText: saved.rawText } }, restored);
};
let lastEdit: { id: string; at: number } | undefined;
const boundedHistory = (history: GraphSnapshot[], item: GraphSnapshot) => {
  const entries = [...history, item].slice(-100);
  // Structural sharing helps, but large graphs and distinct large rawText copies still need a finite budget.
  let weight = 0;
  const seenTexts = new Set<string>();
  return entries.reverse().filter((entry, index) => {
    weight += entry.guide.nodes.length + entry.guide.edges.length + entry.sessions.reduce((n, s) => n + s.history.length, 0);
    if (entry.rawText.length > 4096 && !seenTexts.has(entry.rawText)) {
      seenTexts.add(entry.rawText);
      weight += Math.ceil(entry.rawText.length / 512);
    }
    return index === 0 || weight < 250000;
  }).reverse();
};

const activeSession = (project: GalNaviProject) => project.sessions.find((item) => item.id === project.activeSessionId) ?? project.sessions[0];
const replaceSession = (project: GalNaviProject, session: NonNullable<ReturnType<typeof activeSession>>): GalNaviProject => ({ ...project, sessions: project.sessions.map((item) => item.id === session.id ? session : item), activeSessionId: session.id, updatedAt: Date.now() });

export const useWorkspaceStore = create<WorkspaceState>((set, get) => {
  const state: WorkspaceState = {
  diagnostics: [], ignoredDiagnosticIds: [], pendingBranchEdgeIds: [], saving: false, saveStatus: 'saved', rebuilding: false, guideHistory: [], guideFuture: [],
  open: (project, diagnostics) => {
    const migrationNotice = projectReadNotice(project);
    const oldId = get().project?.id;
    if (oldId && oldId !== project.id) { void saveQueue.flush(oldId).then(() => { if (get().project?.id !== oldId) saveQueue.release(oldId); }).catch(() => undefined); }
    project = ensureHistoricalSourceBaseline(saveQueue.seed(ensureHistoricalSourceBaseline(project)));
    const status = saveQueue.state(project.id)!;
    lastEdit = undefined;
    set({ project, diagnostics: diagnostics ?? project.diagnostics ?? validateGraph(project.guide), ignoredDiagnosticIds: project.ignoredDiagnosticIds ?? [], pendingBranchEdgeIds: [], saving: status.status === 'saving', saveStatus: status.status, saveError: status.error, guideHistory: [], guideFuture: [] });
    const ui = useUiStore.getState();
    if (migrationNotice) ui.setNotice(migrationNotice, 'warning');
    ui.setGraphMode('edit');
    ui.selectNode();
    requestCurrentProjectFocus(project);
  },
  close: () => { const id = get().project?.id; if (id) void saveQueue.flush(id).then(() => { if (get().project?.id !== id) saveQueue.release(id); }).catch(() => undefined); set({ project: undefined, diagnostics: [], ignoredDiagnosticIds: [], pendingBranchEdgeIds: [], saving: false, saveStatus: 'saved', saveError: undefined, guideHistory: [], guideFuture: [] }); },
  editSource: (rawText) => {
    const project = get().project; if (!project || get().rebuilding || saveQueue.state(project.id)?.deleted) return;
    lastEdit = undefined;
    const updated = synchronizeSourceContent(project, { ...project, source: { ...ensureHistoricalSourceBaseline(project).source, rawText }, updatedAt: Date.now() });
    set({ project: updated }); useUiStore.setState({ focusedLine: undefined, sourceLocationMissing: false });
    useProjectListStore.getState().replaceSummary(updated); saveQueue.stage(updated);
  },
  retrySave: async () => { const id = get().project?.id; if (id) try { await saveQueue.flush(id); } catch (error) { useUiStore.getState().setError(`保存失败：${error instanceof Error ? error.message : '未知错误'}`); } },
  commit: async (project, diagnostics) => {
    if (get().rebuilding || get().project?.id !== project.id || saveQueue.state(project.id)?.deleted) return;
    try { validateIntegrity(project); } catch (error) { useUiStore.getState().setError(error instanceof Error ? error.message : '项目数据无效'); return; }
    const updated = { ...project, diagnostics: diagnostics ?? get().diagnostics, ignoredDiagnosticIds: get().ignoredDiagnosticIds, updatedAt: Date.now() };
    set({ project: updated, diagnostics: updated.diagnostics });
    useProjectListStore.getState().replaceSummary(updated); saveQueue.stage(updated);
    try { await saveQueue.whenSaved(updated.id); } catch { /* queue retains the latest draft and exposes failure */ }
  },
  commitGuide: async (guide, diagnostics = validateGraph(guide)) => {
    const project = get().project; if (!project || guide === project.guide) return;
    if (get().rebuilding || saveQueue.state(project.id)?.deleted) return;
    lastEdit = undefined;
    const candidate = { ...project, guide }; let progressReset = false;
    try { validateIntegrity(project); } catch (error) { useUiStore.getState().setError(error instanceof Error ? error.message : '当前项目数据无效'); return; }
    try { validateIntegrity(candidate); } catch (error) {
      if (!(error instanceof ProgressReferenceError)) { useUiStore.getState().setError(error instanceof Error ? error.message : '路线图结构无效'); return; }
      candidate.sessions = resetSessions(project, guide); progressReset = true;
      useUiStore.getState().setNotice('图结构修改影响了游玩引用，进度已重置到起点；撤销可恢复图及进度。', 'warning');
    }
    set((state) => ({ guideHistory: boundedHistory(state.guideHistory, snapshot({ ...project, diagnostics: state.diagnostics, ignoredDiagnosticIds: state.ignoredDiagnosticIds }, progressReset)), guideFuture: [], pendingBranchEdgeIds: [] }));
    await get().commit(candidate, diagnostics);
  },
  undoGuide: async () => {
    const project = get().project; const history = get().guideHistory; const previous = history.at(-1); if (!project || !previous) return;
    if (get().rebuilding) return; lastEdit = undefined;
    let candidate: GalNaviProject; try { candidate = restore(project, previous); } catch (error) { useUiStore.getState().setError(error instanceof Error ? error.message : '无法恢复图结构'); return; }
    set((state) => ({ guideHistory: state.guideHistory.slice(0, -1), guideFuture: boundedHistory(state.guideFuture, snapshot(project, previous.restoreProgress)), ignoredDiagnosticIds: previous.ignoredDiagnosticIds ?? [], pendingBranchEdgeIds: [] }));
    await get().commit(candidate, previous.diagnostics ?? validateGraph(previous.guide));
  },
  redoGuide: async () => {
    const project = get().project; const future = get().guideFuture; const next = future.at(-1); if (!project || !next) return;
    if (get().rebuilding) return; lastEdit = undefined;
    let candidate: GalNaviProject; try { candidate = restore(project, next); } catch (error) { useUiStore.getState().setError(error instanceof Error ? error.message : '无法恢复图结构'); return; }
    set((state) => ({ guideHistory: boundedHistory(state.guideHistory, snapshot(project, next.restoreProgress)), guideFuture: state.guideFuture.slice(0, -1), ignoredDiagnosticIds: next.ignoredDiagnosticIds ?? [], pendingBranchEdgeIds: [] }));
    await get().commit(candidate, next.diagnostics ?? validateGraph(next.guide));
  },
  reparse: async () => {
    const project = get().project; if (!project) return;
    if (get().rebuilding) return;
    if (!project.source.rawText.trim()) { useUiStore.getState().setError('原文为空或只有空白，不能重新解析；可以继续编辑和保存。'); return; }
    set({ rebuilding: true });
    try {
      await saveQueue.flush(project.id);
      const parsed = parseGuide(project.source.rawText);
      const idMap = new Map(parsed.graph.nodes.map((node) => [node.id, namespacedNodeId(project.id, node)]));
      const graph = namespaceGuide(parsed.graph, project.id);
      const guide = applyPositions(graph, await layoutGuide(graph));
      if (get().project !== project) throw new Error('项目或内容已变化，本次解析结果已废弃');
      const diagnostics = parsed.diagnostics.map((item) => ({ ...item, relatedNodeIds: item.relatedNodeIds?.map((id) => idMap.get(id) ?? id) }));
      const session = createSession(); const root = guide.nodes.find((node) => node.kind === 'root') ?? guide.nodes[0];
      const candidate: GalNaviProject = { ...project, guide, source: { rawText: project.source.rawText, format: project.source.format, parsedRawText: project.source.rawText }, sessions: [root ? startProgress(session, root.id, guide) : session], activeSessionId: session.id, diagnostics, ignoredDiagnosticIds: [], updatedAt: Date.now() };
      await saveQueue.transaction(candidate);
      useProjectListStore.getState().replaceSummary(candidate);
      if (get().project === project) {
        set((state) => ({ project: candidate, diagnostics, ignoredDiagnosticIds: [], pendingBranchEdgeIds: [], guideHistory: boundedHistory(state.guideHistory, snapshot({ ...project, diagnostics: state.diagnostics, ignoredDiagnosticIds: state.ignoredDiagnosticIds }, true)), guideFuture: [] }));
        lastEdit = undefined; useUiStore.getState().selectNode(); requestCurrentProjectFocus(candidate);
      }
    } catch (error) { useUiStore.getState().setError(`重新解析失败，原图和进度已保留：${error instanceof Error ? error.message : '未知错误'}`); }
    finally { set({ rebuilding: false }); }
  },
  ignoreDiagnostic: (id) => {
    const diagnostic = get().diagnostics.find((item) => item.id === id);
    if (diagnostic?.severity === 'warning') { set((state) => ({ ignoredDiagnosticIds: [...new Set([...state.ignoredDiagnosticIds, id])] })); const project = get().project; if (project) void get().commit(project); }
  },
  rename: async (title) => { const project = get().project; if (project && title.trim()) await get().commit({ ...project, title: title.trim() }); },
  editNode: async (id, changes) => {
    const project = get().project; if (!project || get().rebuilding) return;
    const contentOnly = Object.keys(changes).every((key) => ['label', 'detail'].includes(key));
    const coalesce = contentOnly && lastEdit?.id === id && Date.now() - lastEdit.at < 800;
    const original = project.guide.nodes.find((node) => node.id === id);
    const guide = updateNode(project.guide, id, changes, original?.source ? resolveSourceText(project, original.source) : undefined);
    const operation = coalesce ? get().commit({ ...project, guide }, get().diagnostics) : get().commitGuide(guide, contentOnly ? get().diagnostics : validateGraph(guide));
    lastEdit = contentOnly ? { id, at: Date.now() } : undefined;
    await operation;
  },
  removeNode: async (id) => { const project = get().project; if (project) await get().commitGuide(deleteNode(project.guide, id)); },
  createNode: async (kind = 'step') => {
    const project = get().project; if (!project || get().rebuilding) return undefined;
    const id = stableId('manual', `${project.id}:${Date.now()}:${Math.random()}`);
    const node: GuideNode = { id, kind, label: '新建节点', parseConfidence: 1, parseWarnings: [], userEdited: true, position: { x: 120, y: 120 } };
    await get().commitGuide({ ...project.guide, nodes: [...project.guide.nodes, node] }); return id;
  },
  splitNode: async (id) => {
    const project = get().project; const original = project?.guide.nodes.find((node) => node.id === id); if (!project || !original || original.label.length < 2) return;
    const at = Math.ceil(original.label.length / 2); const secondId = stableId('manual', `${project.id}:${id}:split:${Date.now()}`);
    const first = { ...original, label: original.label.slice(0, at).trim() || '拆分节点', userEdited: true };
    const second: GuideNode = { ...original, id: secondId, label: original.label.slice(at).trim() || '拆分节点', userEdited: true, position: original.position ? { x: original.position.x, y: original.position.y + 140 } : undefined };
    const outgoing = project.guide.edges.filter((edge) => edge.source === id);
    const retained = project.guide.edges.filter((edge) => edge.source !== id);
    const bridge: GuideEdge = { id: stableId('edge', `${id}:${secondId}:progress`), source: id, target: secondId, kind: 'progress' };
    await get().commitGuide({ nodes: project.guide.nodes.map((node) => node.id === id ? first : node).concat(second), edges: [...retained, bridge, ...outgoing.map((edge) => ({ ...edge, source: secondId }))] });
  },
  mergeNext: async (id) => {
    const project = get().project; if (!project) return;
    const problem = getMergeProblem(project.guide, id); if (problem) { useUiStore.getState().setError(problem); return; }
    const link = project.guide.edges.find((edge) => edge.source === id && edge.kind === 'progress');
    const first = project.guide.nodes.find((node) => node.id === id); const second = link && project.guide.nodes.find((node) => node.id === link.target);
    if (!link || !first || !second) return;
    const merged = mergeSourceContent(project, first, second, { ...first, label: `${first.label} / ${second.label}`, detail: [first.detail, second.detail].filter(Boolean).join('\n'), source: first.source && second.source ? { startLine: Math.min(first.source.startLine, second.source.startLine), endLine: Math.max(first.source.endLine, second.source.endLine) } : first.source ?? second.source, userEdited: true });
    const edges = project.guide.edges.filter((edge) => edge.id !== link.id && edge.source !== second.id && edge.target !== second.id);
    for (const edge of project.guide.edges.filter((item) => item.source === second.id)) edges.push({ ...edge, source: id });
    await get().commitGuide({ nodes: project.guide.nodes.filter((node) => node.id !== second.id).map((node) => node.id === id ? merged : node), edges });
  },
  savePosition: async (id, position) => {
    const project = get().project; if (!project) return;
    await get().commitGuide({ ...project.guide, nodes: project.guide.nodes.map((node) => node.id === id ? { ...node, position } : node) }, get().diagnostics);
  },
  savePositions: async (positions) => {
    const project = get().project; if (!project) return;
    await get().commitGuide({ ...project.guide, nodes: project.guide.nodes.map((node) => positions.has(node.id) ? { ...node, position: positions.get(node.id) } : node) }, get().diagnostics);
  },
  setLoadTarget: async (loadId, saveId, expectedProjectId) => {
    const project = get().project; if (!project) return;
    if ((expectedProjectId && project.id !== expectedProjectId) || project.guide.nodes.find((node) => node.id === loadId)?.kind !== 'load' || (saveId && project.guide.nodes.find((node) => node.id === saveId)?.kind !== 'save')) { useUiStore.getState().setError('LOAD/SAVE 目标已失效，操作已取消'); return; }
    const edges = project.guide.edges.filter((edge) => !(edge.source === loadId && edge.kind === 'load_reference'));
    if (saveId) edges.push({ id: stableId('edge', `${loadId}:${saveId}:load_reference`), source: loadId, target: saveId, kind: 'load_reference' });
    await get().commitGuide({ ...project.guide, edges });
  },
  addEdge: async (source, target, kind, expectedProjectId) => {
    const project = get().project; if (!project || get().rebuilding) return;
    if (expectedProjectId && expectedProjectId !== project.id) { useUiStore.getState().setError('项目已切换，连接操作已取消'); return; }
    try { await get().commitGuide(upsertEdge(project.guide, { id: stableId('edge', `${source}:${target}:${kind}`), source, target, kind })); }
    catch (error) { useUiStore.getState().setError(error instanceof Error ? error.message : '连接端点无效'); }
  },
  editEdge: async (id, kind) => { const project = get().project; const edge = project?.guide.edges.find((item) => item.id === id); if (project && edge) await get().commitGuide(upsertEdge(project.guide, { ...edge, kind })); },
  removeEdge: async (id) => { const project = get().project; if (project) await get().commitGuide({ ...project.guide, edges: project.guide.edges.filter((edge) => edge.id !== id) }); },
  dismissBranch: () => set({ pendingBranchEdgeIds: [] }),
  advance: async (edgeId) => {
    if (get().rebuilding) return;
    const project = get().project; const session = project && activeSession(project); if (!project || !session) return;
    try {
      const result = advanceProgress(session, project.guide, edgeId);
      if (result.status === 'branch_required') set({ pendingBranchEdgeIds: result.edgeIds });
      else {
        set({ pendingBranchEdgeIds: [] }); await get().commit(replaceSession(project, result.session));
        if (get().project?.id !== project.id) return;
        const current = project.guide.nodes.find((node) => node.id === result.session.currentNodeId);
        useUiStore.getState().selectNode(current?.id, current?.source?.startLine);
      }
    } catch (error) { useUiStore.getState().setError(error instanceof Error ? error.message : '进度更新失败'); }
  },
  rollback: async () => {
    if (get().rebuilding) return;
    const project = get().project; const session = project && activeSession(project); if (!project || !session) return;
    let rolledBack;
    try { rolledBack = rollbackProgress(session, project.guide); } catch (error) { useUiStore.getState().setError(error instanceof Error ? error.message : '回退失败'); return; }
    await get().commit(replaceSession(project, rolledBack));
    if (get().project?.id !== project.id) return;
    const current = project.guide.nodes.find((node) => node.id === rolledBack.currentNodeId);
    useUiStore.getState().selectNode(current?.id, current?.source?.startLine);
  },
  setCurrent: async (nodeId) => {
    if (get().rebuilding) return;
    const project = get().project; const session = project && activeSession(project); const node = project?.guide.nodes.find((candidate) => candidate.id === nodeId);
    if (project && session && node) { await get().commit(replaceSession(project, startProgress(session, nodeId, project.guide))); if (get().project?.id === project.id) useUiStore.getState().selectNode(node.id, node.source?.startLine); }
  },
  };
  const synchronous = new Set(['open', 'close', 'editSource', 'ignoreDiagnostic', 'dismissBranch']);
  for (const [name, action] of Object.entries(state)) {
    if (typeof action !== 'function') continue;
    Reflect.set(state, name, (...args: unknown[]) => {
      // Complete cleanup of an already admitted deletion even if close began
      // while its filesystem request was pending.
      const deletedCleanup = name === 'close' && get().project && !saveQueue.latest(get().project!.id);
      if (writeBarrier.closing && !deletedCleanup) {
        useUiStore.getState().setError('正在关闭窗口，新的修改或项目切换已阻止');
        return synchronous.has(name) ? undefined : Promise.resolve(undefined);
      }
      const result = Reflect.apply(action, undefined, args);
      return result instanceof Promise ? writeBarrier.track(result) : result;
    });
  }
  return state;
});

saveQueue.subscribe((id) => {
  const entry = saveQueue.state(id); if (!entry || useWorkspaceStore.getState().project?.id !== id) return;
  useWorkspaceStore.setState({ saving: entry.status === 'saving', saveStatus: entry.status, saveError: entry.error });
});
setSourceLocationResolver((nodeId, originalLine) => {
  const project = useWorkspaceStore.getState().project;
  if (!project) return originalLine;
  return originalLine !== undefined ? resolveSourceLine(project, originalLine)
    : resolveSourceRange(project, project.guide.nodes.find((node) => node.id === nodeId)?.source)?.startLine;
});
