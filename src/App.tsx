import { AlertTriangle, CircleX, FileText, Flag, GitFork, MapPinned, PanelRightClose, PanelRightOpen, RefreshCw } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { BranchDialog } from './components/BranchDialog';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';
import { StatusBar } from './components/StatusBar';
import { Toast } from './components/Toast';
import { TopBar } from './components/TopBar';
import { NodeInspector } from './features/editor/NodeInspector';
import { NewProjectPanel } from './features/import/NewProjectPanel';
import { MiniMode } from './features/mini-mode/MiniMode';
import { ProjectSidebar } from './features/projects/ProjectSidebar';
import { SourceSyncNotice } from './components/SourceSyncNotice';
import { countEffectiveVisitedNodes } from './domain/visualState';
import { writeBarrier } from './storage/writeBarrier';
import { saveQueue } from './storage/saveQueue';
import { ReparseDialog } from './components/ReparseDialog';
import { CloseGuard } from './components/CloseGuard';
import { useProjectListStore } from './stores/projectListStore';
import { useUiStore, type WorkspaceView } from './stores/uiStore';
import { useWorkspaceStore } from './stores/workspaceStore';

const views: { id: WorkspaceView; label: string; icon: typeof GitFork }[] = [{ id: 'graph', label: '路线图', icon: GitFork }, { id: 'source', label: '原文', icon: FileText }];
const GraphView = lazy(() => import('./features/graph/GraphView').then((module) => ({ default: module.GraphView })));
const SourceView = lazy(() => import('./features/source/SourceView').then((module) => ({ default: module.SourceView })));

export default function App() {
  const refresh = useProjectListStore((state) => state.refresh);
  const { project, diagnostics, ignoredDiagnosticIds, rebuilding } = useWorkspaceStore(useShallow((state) => ({
    project: state.project,
    diagnostics: state.diagnostics,
    ignoredDiagnosticIds: state.ignoredDiagnosticIds,
    rebuilding: state.rebuilding,
  })));
  const { view, graphMode, miniMode, sidebarDrawerOpen, inspectorCollapsed } = useUiStore(useShallow((state) => ({
    view: state.view,
    graphMode: state.graphMode,
    miniMode: state.miniMode,
    sidebarDrawerOpen: state.sidebarDrawerOpen,
    inspectorCollapsed: state.inspectorCollapsed,
  })));
  const [showNew, setShowNew] = useState(false);
  const [reparseOpen, setReparseOpen] = useState(false);

  useEffect(() => {
    void refresh().catch((error: unknown) => useUiStore.getState().setError(error instanceof Error ? error.message : '项目列表读取失败'));
  }, [refresh]);
  useEffect(() => { if (project) setShowNew(false); }, [project?.id]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && useUiStore.getState().sidebarDrawerOpen && !document.querySelector('[role="dialog"]')) {
        event.preventDefault();
        useUiStore.getState().setSidebarDrawerOpen(false);
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.isComposing || document.querySelector('[role="dialog"]')) return;
      const target = event.target as HTMLElement | null;
      if (target?.matches('input, textarea, select, [contenteditable="true"]')) return;
      if (useUiStore.getState().graphMode !== 'edit') return;
      if (event.key.toLowerCase() === 'z') { event.preventDefault(); void (event.shiftKey ? useWorkspaceStore.getState().redoGuide() : useWorkspaceStore.getState().undoGuide()); }
      if (event.key.toLowerCase() === 'y') { event.preventDefault(); void useWorkspaceStore.getState().redoGuide(); }
    };
    window.addEventListener('keydown', onKeyDown); return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Single-pass static guide stats; never re-runs on progress updates.
  const guideStats = useMemo(() => {
    if (!project) return undefined;
    let choiceGroups = 0;
    let saves = 0;
    let loads = 0;
    let endings = 0;
    const activeEndingIds = new Set<string>();
    for (const node of project.guide.nodes) {
      if (node.kind === 'choice_group') choiceGroups++;
      else if (node.kind === 'save') saves++;
      else if (node.kind === 'load') loads++;
      else if (node.kind === 'ending' && !node.ignored) { endings++; activeEndingIds.add(node.id); }
    }
    return { nodes: project.guide.nodes.length, choiceGroups, saves, loads, endings, activeEndingIds };
  }, [project?.guide]);

  const diagnosticStats = useMemo(() => {
    const ignored = new Set(ignoredDiagnosticIds);
    let warnings = 0;
    let errors = 0;
    for (const item of diagnostics) {
      if (ignored.has(item.id)) continue;
      if (item.severity === 'warning') warnings++;
      else if (item.severity === 'error') errors++;
    }
    return { warnings, errors };
  }, [diagnostics, ignoredDiagnosticIds]);

  const playStats = useMemo(() => {
    if (!project || !guideStats || graphMode !== 'play') return undefined;
    const session = project.sessions.find((item) => item.id === project.activeSessionId) ?? project.sessions[0];
    const { visited: visitedCount, total: activeNodes } = countEffectiveVisitedNodes(project.guide, session);
    let completedEndings = 0;
    for (const id of session?.completedEndingNodeIds ?? []) {
      if (guideStats.activeEndingIds.has(id)) completedEndings++;
    }
    return { visitedCount, activeNodes, completedEndings };
  }, [project?.guide, project?.sessions, project?.activeSessionId, guideStats, graphMode]);

  const beginNewProject = async () => {
    if (useWorkspaceStore.getState().rebuilding) return;
    const ui = useUiStore.getState();
    try {
      const check = writeBarrier.ticket(); const workspace = useWorkspaceStore.getState(); const current = workspace.project;
      if (current) { saveQueue.stage(current); await saveQueue.flush(current.id); }
      check(); workspace.close(); ui.selectNode(); ui.setSidebarDrawerOpen(false); setShowNew(true);
    } catch (error) { ui.setError(`无法保存并退出当前项目：${error instanceof Error ? error.message : '本地存储不可用'}`); }
  };

  if (miniMode) return <><MiniMode/><CloseGuard/><Toast/></>;
  const uiActions = useUiStore.getState();
  const sidebarVisible = !project || graphMode === 'edit' || sidebarDrawerOpen;
  const inspectorHidden = Boolean(project && !showNew && inspectorCollapsed);
  return <div className={`app-shell${sidebarVisible ? '' : ' sidebar-hidden'}${sidebarDrawerOpen ? ' drawer-open' : ''}${inspectorHidden ? ' inspector-collapsed' : ''}`}>
    <TopBar/>
    {sidebarDrawerOpen && <div className="sidebar-backdrop" aria-hidden onClick={() => uiActions.setSidebarDrawerOpen(false)}/>}
    <div className="app-body">
      <ProjectSidebar visible={sidebarVisible} drawerOpen={sidebarDrawerOpen} onCloseDrawer={() => uiActions.setSidebarDrawerOpen(false)} onNew={() => void beginNewProject()}/>
      <main className="workspace">
        {!project || showNew ? <NewProjectPanel onCreated={() => setShowNew(false)}/> : <>
          <div className="view-tabs">
            <nav aria-label="工作区视图">{views.map(({ id, label, icon: Icon }) => <button key={id} className={view === id ? 'active' : ''} aria-pressed={view === id} onClick={() => uiActions.setView(id)}><Icon size={16}/>{label}</button>)}</nav>
            <div className="view-tabs-right">
              {guideStats && playStats && graphMode === 'play' && <div className="play-stats" aria-label="游玩进度摘要">
                <span className="stat-pill"><MapPinned size={13} aria-hidden/>已完成 {playStats.visitedCount}/{playStats.activeNodes}</span>
                {guideStats.endings > 0 && <span className="stat-pill"><Flag size={13} aria-hidden/>结局 {playStats.completedEndings}/{guideStats.endings}</span>}
                {diagnosticStats.errors > 0 && <button className="error" onClick={() => uiActions.showDiagnostics('error')}><CircleX size={13} aria-hidden/>错误 {diagnosticStats.errors}</button>}
              </div>}
              {guideStats && graphMode === 'edit' && <div className="parse-stats">
                <span>{guideStats.nodes} 节点</span><span>{guideStats.choiceGroups} 选择组</span><span>{guideStats.saves} SAVE</span><span>{guideStats.loads} LOAD</span><span>{guideStats.endings} 结局</span>
                <button className="warning" onClick={() => uiActions.showDiagnostics('warning')}><AlertTriangle size={13} aria-hidden/>警告 {diagnosticStats.warnings}</button>
                <button className="error" onClick={() => uiActions.showDiagnostics('error')}><CircleX size={13} aria-hidden/>错误 {diagnosticStats.errors}</button>
                <button title={!project.source.rawText.trim() ? '原文为空或只有空白，不能重新解析' : '从当前原文重建路线图并重置进度'} disabled={rebuilding || !project.source.rawText.trim()} onClick={() => setReparseOpen(true)}><RefreshCw size={13} aria-hidden/>重新解析</button>
              </div>}
              <button
                className={`ghost-button icon-button inspector-toggle-button ${inspectorCollapsed ? 'active' : ''}`}
                title={inspectorCollapsed ? '展开右侧详情栏' : '收起右侧详情栏'}
                aria-label={inspectorCollapsed ? '展开右侧详情栏' : '收起右侧详情栏'}
                aria-expanded={!inspectorCollapsed}
                onClick={() => uiActions.toggleInspector()}
              >
                {inspectorCollapsed ? <PanelRightOpen size={16}/> : <PanelRightClose size={16}/>}
              </button>
            </div>
          </div>
          <SourceSyncNotice key={project.id} project={project} mode={graphMode}/>
          <div className="workspace-grid">
            <div className="main-view"><Suspense fallback={<p className="view-loading">正在打开视图…</p>}>{view === 'graph' && <GraphView/>}{view === 'source' && <SourceView/>}</Suspense></div>
            <fieldset className="inspector-lock" disabled={rebuilding}><NodeInspector collapsed={inspectorCollapsed}/></fieldset>
          </div>
        </>}
      </main>
    </div>
    <StatusBar/><BranchDialog/><DiagnosticsPanel/><CloseGuard/>
    {reparseOpen && project && <ReparseDialog onClose={() => setReparseOpen(false)}/>}
    <Toast/>
  </div>;
}
