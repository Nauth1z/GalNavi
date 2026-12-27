import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Background, BackgroundVariant, ControlButton, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow, useNodesState, useNodesInitialized, useReactFlow, type Connection, type Edge, type Node, type NodeProps, type OnNodeDrag } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { AlertTriangle, BookOpen, Bookmark, CheckCircle2, CircleDot, CircleX, CornerDownRight, Flag, Footprints, GitBranch, Layers, Lock, MapPin, Play, Plus, Redo2, RotateCcw, Search, Sparkles, StickyNote, Undo2, Unlock, Upload, X } from 'lucide-react';
import { Modal } from '../../components/Modal';
import { formatNodeKindLabel, NODE_KIND_LABELS } from '../../domain/labels';
import type { GuideNode, GuideNodeKind } from '../../domain/model';
import { deriveLoadBranchProjections } from '../../domain/loadProjection';
import { deriveGuideNodeVisualStates, type GuideNodeVisualState } from '../../domain/visualState';
import { GUIDE_NODE_HEIGHT, GUIDE_NODE_WIDTH, layoutGuide } from '../../layout/elkLayout';
import { writeBarrier } from '../../storage/writeBarrier';
import { getGraphFocusNodeId, requestCurrentProjectFocus, useUiStore, type GraphMode } from '../../stores/uiStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';

type GuideFlowData = { guide: GuideNode; visual: GuideNodeVisualState; editing: boolean; hasError: boolean };
type GuideFlowNode = Node<GuideFlowData, 'guide'>;
type SearchFilter = 'all' | 'section' | 'save' | 'load' | 'ending';

const icons: Record<GuideNodeKind, typeof Play> = {
  root: Play,
  section: BookOpen,
  step: Footprints,
  choice_group: GitBranch,
  choice: CornerDownRight,
  save: Bookmark,
  load: Upload,
  ending: Flag,
  condition: Sparkles,
  note: StickyNote,
};

const searchFilters: { id: SearchFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'section', label: '章节' },
  { id: 'save', label: 'SAVE' },
  { id: 'load', label: 'LOAD' },
  { id: 'ending', label: '结局' },
];

const emptyVisual: GuideNodeVisualState = { isCurrent: false, isVisited: false, isOnChosenRoute: false, isAvailableNext: false, isUnselectedBranch: false };

function GuideNodeCard({ data, selected }: NodeProps<GuideFlowNode>) {
  const Icon = icons[data.guide.kind]; const low = data.guide.parseConfidence < 0.6; const state = data.visual;
  const classes = ['flow-card', `kind-${data.guide.kind}`, data.guide.endingType && `ending-${data.guide.endingType}`, data.guide.detail && 'has-detail', state.isCurrent && 'current', state.isVisited && 'visited', state.isOnChosenRoute && 'chosen-route', state.isAvailableNext && 'available-next', state.isUnselectedBranch && 'unselected-branch', selected && 'selected'].filter(Boolean).join(' ');
  return <div className={classes} data-node-id={data.guide.id}>
    <Handle type="target" position={Position.Top}/><div className="flow-card-top"><span className="flow-kind"><Icon size={13}/>{NODE_KIND_LABELS[data.guide.kind]}</span><span className="flow-status">
      {state.isCurrent && <MapPin className="current-marker" size={15} aria-label="当前位置"/>}
      {state.isAvailableNext && !state.isCurrent && <CircleDot className="next-marker" size={15} aria-label="可执行下一步"/>}
      {state.isVisited && !state.isCurrent && <CheckCircle2 className="visited-marker" size={15} aria-label="已完成"/>}
      {data.hasError && data.editing && <CircleX className="error-marker" size={15} aria-label="解析错误"/>}
      {low && data.editing && !data.hasError && <AlertTriangle className="confidence" size={15} aria-label="低置信度"/>}
    </span></div><strong className="flow-title" title={data.guide.label}>{data.guide.label}</strong>
    {data.guide.saveSlot && <small className="slot">{data.guide.kind.toUpperCase()} {data.guide.saveSlot}</small>}
    {data.guide.detail && <small className="flow-detail">{data.guide.detail}</small>}
    {data.editing && data.guide.source && <small className="source-range">第 {data.guide.source.startLine} 行</small>}
    {state.isUnselectedBranch && <span className="sr-only">未选择分支</span>}<Handle type="source" position={Position.Bottom}/>
  </div>;
}
const nodeTypes = { guide: memo(GuideNodeCard, (left, right) => left.selected === right.selected && left.data.guide === right.data.guide && left.data.editing === right.data.editing && left.data.hasError === right.data.hasError && Object.keys(left.data.visual).every((key) => left.data.visual[key as keyof GuideNodeVisualState] === right.data.visual[key as keyof GuideNodeVisualState])) };

export const GraphView = memo(function GraphView() {
  const guide = useWorkspaceStore((state) => state.project?.guide);
  const projectId = useWorkspaceStore((state) => state.project?.id);
  const sessions = useWorkspaceStore((state) => state.project?.sessions);
  const activeSessionId = useWorkspaceStore((state) => state.project?.activeSessionId);
  const rebuilding = useWorkspaceStore((state) => state.rebuilding);
  const project = useMemo(() => projectId && guide ? { id: projectId, guide, sessions: sessions ?? [], activeSessionId } : undefined, [projectId, guide, sessions, activeSessionId]);
  const { diagnostics, savePosition, savePositions, guideHistory, guideFuture, undoGuide, redoGuide, addEdge, removeEdge, createNode } = useWorkspaceStore(useShallow((state) => ({ diagnostics: state.diagnostics, savePosition: state.savePosition, savePositions: state.savePositions, guideHistory: state.guideHistory, guideFuture: state.guideFuture, undoGuide: state.undoGuide, redoGuide: state.redoGuide, addEdge: state.addEdge, removeEdge: state.removeEdge, createNode: state.createNode })));
  const { selectNode, selectedNodeId, focusNodeId, focusRequest, requestNodeFocus, graphMode, theme } = useUiStore(useShallow((state) => ({ selectNode: state.selectNode, selectedNodeId: state.selectedNodeId, focusNodeId: state.focusNodeId, focusRequest: state.focusRequest, requestNodeFocus: state.requestNodeFocus, graphMode: state.graphMode, theme: state.theme }))); const editing = graphMode === 'edit' && !rebuilding;
  const [layouting, setLayouting] = useState(false); const [relayoutConfirmOpen, setRelayoutConfirmOpen] = useState(false); const [canvasInteractive, setCanvasInteractive] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false); const [searchQuery, setSearchQuery] = useState(''); const [searchFilter, setSearchFilter] = useState<SearchFilter>('all'); const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [legendOpen, setLegendOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setSearchOpen(false);
    setSearchQuery('');
    setSearchFilter('all');
    setActiveMatchIndex(0);
  }, [projectId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f' || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      setSearchOpen(true);
      setLegendOpen(false);
      requestAnimationFrame(() => searchInputRef.current?.focus());
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const visibleGuideNodes = useMemo(() => project?.guide.nodes.filter((item) => !item.ignored) ?? [], [project?.guide.nodes]);
  const explicitFocusTarget = focusNodeId && visibleGuideNodes.some((node) => node.id === focusNodeId) ? focusNodeId : undefined;
  const focusTarget = project ? (explicitFocusTarget ?? getGraphFocusNodeId(project, graphMode, selectedNodeId)) : undefined;
  const session = project?.sessions.find((item) => item.id === project.activeSessionId) ?? project?.sessions[0];
  const chosenEdgeIds = useMemo(() => new Set(session?.chosenEdgeIds ?? []), [session?.chosenEdgeIds]);
  const loadProjections = useMemo(() => project ? deriveLoadBranchProjections(project.guide) : [], [project?.guide]);
  const visualStates = useMemo(() => project ? deriveGuideNodeVisualStates(project.guide, session) : new Map<string, GuideNodeVisualState>(), [project?.guide, session]);
  const errorNodeIds = useMemo(() => new Set(diagnostics.filter((item) => item.severity === 'error').flatMap((item) => item.relatedNodeIds ?? [])), [diagnostics]);

  const searchMatches = useMemo(() => {
    if (!searchOpen) return [];
    const normalized = searchQuery.trim().toLowerCase();
    return visibleGuideNodes.filter((node) => {
      if (searchFilter !== 'all' && node.kind !== searchFilter) return false;
      if (!normalized) return true;
      return (
        node.label.toLowerCase().includes(normalized) ||
        (node.detail?.toLowerCase().includes(normalized) ?? false) ||
        (node.saveSlot?.toLowerCase().includes(normalized) ?? false) ||
        NODE_KIND_LABELS[node.kind].toLowerCase().includes(normalized)
      );
    });
  }, [searchOpen, visibleGuideNodes, searchFilter, searchQuery]);

  useEffect(() => { setActiveMatchIndex(0); }, [searchQuery, searchFilter, searchOpen]);

  const jumpToNode = useCallback((node: GuideNode) => {
    selectNode(node.id, node.source?.startLine);
    requestNodeFocus(node.id);
  }, [selectNode, requestNodeFocus]);

  const prevFlowNodesRef = useRef<Map<string, GuideFlowNode>>(new Map());
  const sourceNodes = useMemo<GuideFlowNode[]>(() => {
    const prevMap = prevFlowNodesRef.current;
    const nextMap = new Map<string, GuideFlowNode>();
    const result = visibleGuideNodes.map((item, index) => {
      const visual = visualStates.get(item.id) ?? emptyVisual;
      const hasError = errorNodeIds.has(item.id);
      const selected = item.id === selectedNodeId;
      const prev = prevMap.get(item.id);
      const posX = item.position ? item.position.x : (index % 5) * 230;
      const posY = item.position ? item.position.y : Math.floor(index / 5) * 130;
      if (
        prev &&
        prev.selected === selected &&
        prev.position.x === posX &&
        prev.position.y === posY &&
        prev.data.guide === item &&
        prev.data.editing === editing &&
        prev.data.hasError === hasError &&
        prev.data.visual.isCurrent === visual.isCurrent &&
        prev.data.visual.isVisited === visual.isVisited &&
        prev.data.visual.isOnChosenRoute === visual.isOnChosenRoute &&
        prev.data.visual.isAvailableNext === visual.isAvailableNext &&
        prev.data.visual.isUnselectedBranch === visual.isUnselectedBranch
      ) {
        nextMap.set(item.id, prev);
        return prev;
      }
      const created: GuideFlowNode = {
        id: item.id,
        type: 'guide',
        position: item.position ?? { x: posX, y: posY },
        data: { guide: item, visual, editing, hasError },
        selected,
      };
      nextMap.set(item.id, created);
      return created;
    });
    prevFlowNodesRef.current = nextMap;
    return result;
  }, [visibleGuideNodes, visualStates, editing, errorNodeIds, selectedNodeId]);
  const [nodes, setNodes, onNodesChange] = useNodesState<GuideFlowNode>(sourceNodes);
  useEffect(() => setNodes(sourceNodes), [setNodes, sourceNodes]);
  const edges = useMemo<Edge[]>(() => {
    if (!project) return [];
    const projectionsByFlowEdge = new Map(loadProjections.map((projection) => [projection.flowEdgeId, projection]));
    const actualEdges = project.guide.edges.flatMap<Edge>((edge) => {
      if (projectionsByFlowEdge.has(edge.id) || edge.kind === 'load_reference') return [];
      const chosen = chosenEdgeIds.has(edge.id); const unselected = visualStates.get(edge.target)?.isUnselectedBranch ?? false;
      return [{ id: edge.id, source: edge.source, target: edge.target, label: edge.label,
        className: `flow-edge kind-${edge.kind} ${chosen ? 'chosen' : ''} ${unselected ? 'unselected' : ''}`,
        markerEnd: { type: MarkerType.ArrowClosed }, deletable: editing }];
    });
    const proxyEdges = loadProjections.flatMap<Edge>((projection) => {
      const chosen = chosenEdgeIds.has(projection.flowEdgeId);
      const unselected = Boolean(
        visualStates.get(projection.loadNodeId)?.isUnselectedBranch ||
        visualStates.get(projection.branchEntryNodeId)?.isUnselectedBranch ||
        visualStates.get(projection.saveNodeId)?.isUnselectedBranch,
      );
      const className = `flow-edge kind-load_branch ${chosen ? 'chosen' : ''} ${unselected ? 'unselected' : ''}`;
      return [
        { id: projection.saveToLoadEdgeId, source: projection.saveNodeId, target: projection.loadNodeId, className, markerEnd: { type: MarkerType.ArrowClosed }, deletable: false },
        { id: projection.loadToBranchEdgeId, source: projection.loadNodeId, target: projection.branchEntryNodeId, className, markerEnd: { type: MarkerType.ArrowClosed }, deletable: false },
      ];
    });
    return [...actualEdges, ...proxyEdges];
  }, [project, loadProjections, chosenEdgeIds, visualStates, editing]);
  const onDragStop: OnNodeDrag<GuideFlowNode> = useCallback((_event, node) => { if (editing && canvasInteractive) void savePosition(node.id, node.position); }, [editing, canvasInteractive, savePosition]);
  const relayout = async () => {
    if (writeBarrier.closing || !project || layouting) return;
    setLayouting(true);
    try {
      const check = writeBarrier.ticket(); const positions = await layoutGuide(project.guide); check();
      const latest = useWorkspaceStore.getState().project;
      if (latest?.id !== project.id || latest.guide !== project.guide || useWorkspaceStore.getState().rebuilding) throw new Error('项目或路线图已变化，旧布局结果已废弃');
      await savePositions(positions);
      setRelayoutConfirmOpen(false);
      useUiStore.getState().setNotice('已完成重新自动布局', 'success');
      const current = useWorkspaceStore.getState().project; if (current?.id === project.id) requestCurrentProjectFocus(current);
    }
    catch (error) {
      setRelayoutConfirmOpen(false);
      useUiStore.getState().setError(`自动布局失败，原坐标已保留：${error instanceof Error ? error.message : '未知错误'}`);
    } finally { setLayouting(false); }
  };
  const onNodeClick = (_event: React.MouseEvent, node: GuideFlowNode) => {
    if (!canvasInteractive) return;
    selectNode(node.id);
  };
  const onConnect = useCallback((connection: Connection) => { if (editing && canvasInteractive && connection.source && connection.target) void addEdge(connection.source, connection.target, 'progress', projectId); }, [editing, canvasInteractive, addEdge, projectId]);
  const shownMatches = searchMatches.slice(0, 30);

  return <section data-focus-node-id={focusTarget} className={`graph-view mode-${graphMode} ${canvasInteractive ? '' : 'canvas-locked'}`}>
    <div className="graph-nav-overlay">
      <div className="graph-nav-bar">
        <button
          className={searchOpen ? 'active' : ''}
          title="查找路线图节点 (Ctrl+F)"
          aria-label="查找节点"
          aria-expanded={searchOpen}
          onClick={() => {
            const next = !searchOpen;
            setSearchOpen(next);
            if (next) {
              setLegendOpen(false);
              requestAnimationFrame(() => searchInputRef.current?.focus());
            }
          }}
        >
          <Search size={14}/><span>查找</span>
        </button>
        <button
          className={legendOpen ? 'active' : ''}
          title="查看路线图状态图例"
          aria-label="图例说明"
          aria-expanded={legendOpen}
          onClick={() => {
            const next = !legendOpen;
            setLegendOpen(next);
            if (next) setSearchOpen(false);
          }}
        >
          <Layers size={14}/><span>图例</span>
        </button>
      </div>

      {searchOpen && <div className="graph-search-popover" role="search" aria-label="查找路线图节点">
        <div className="graph-search-input-row">
          <Search size={14} className="graph-search-icon" aria-hidden/>
          <input
            ref={searchInputRef}
            value={searchQuery}
            placeholder="搜索标题、备注或槽位…"
            aria-label="搜索路线图节点"
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') { event.preventDefault(); setSearchOpen(false); return; }
              if (event.key === 'ArrowDown' && shownMatches.length > 0) { event.preventDefault(); setActiveMatchIndex((index) => (index + 1) % shownMatches.length); return; }
              if (event.key === 'ArrowUp' && shownMatches.length > 0) { event.preventDefault(); setActiveMatchIndex((index) => (index - 1 + shownMatches.length) % shownMatches.length); return; }
              if (event.key === 'Enter' && shownMatches[activeMatchIndex]) { event.preventDefault(); jumpToNode(shownMatches[activeMatchIndex]!); }
            }}
          />
          {searchQuery && <button className="icon-button" aria-label="清空搜索" onClick={() => setSearchQuery('')}><X size={13}/></button>}
          <button className="icon-button" aria-label="关闭搜索" onClick={() => setSearchOpen(false)}><X size={14}/></button>
        </div>
        <div className="graph-search-filters" role="group" aria-label="按节点类型筛选">
          {searchFilters.map((filter) => (
            <button
              key={filter.id}
              className={searchFilter === filter.id ? 'active' : ''}
              aria-pressed={searchFilter === filter.id}
              onClick={() => setSearchFilter(filter.id)}
            >
              {filter.label}
            </button>
          ))}
        </div>
        <div className="graph-search-results">
          {shownMatches.map((node, index) => {
            const Icon = icons[node.kind];
            return (
              <button
                key={node.id}
                className={`graph-search-item ${index === activeMatchIndex ? 'active' : ''}`}
                onMouseEnter={() => setActiveMatchIndex(index)}
                onClick={() => jumpToNode(node)}
              >
                <span className={`graph-search-badge kind-${node.kind}`}><Icon size={12}/>{formatNodeKindLabel(node.kind, node.endingType)}</span>
                <strong className="graph-search-label">{node.label}</strong>
                {node.saveSlot && <small className="slot-pill">{node.kind.toUpperCase()} {node.saveSlot}</small>}
              </button>
            );
          })}
          {shownMatches.length === 0 && <p className="empty-state">没有匹配的节点。</p>}
        </div>
        <div className="graph-search-footer">
          <span>共 {searchMatches.length} 个匹配节点{searchMatches.length > shownMatches.length ? `（显示前 ${shownMatches.length} 个）` : ''}</span>
          <span>Enter 定位 · Esc 关闭</span>
        </div>
      </div>}

      {legendOpen && <div className="graph-legend-popover" role="region" aria-label="路线图状态图例">
        <div className="graph-legend-header">
          <strong>状态图例</strong>
          <button className="icon-button" aria-label="关闭图例" onClick={() => setLegendOpen(false)}><X size={14}/></button>
        </div>
        <ul className="graph-legend-list">
          <li><span className="legend-dot current"/>当前位置</li>
          <li><span className="legend-dot next"/>可执行下一步</li>
          <li><span className="legend-dot visited"/>已完成节点</li>
          <li><span className="legend-dot unselected"/>未选择分支</li>
          <li><span className="legend-line load-branch"/>读档分支（SAVE → LOAD）</li>
        </ul>
      </div>}
    </div>

    {editing && <div className="graph-toolbar"><span className="graph-edit-tools"><button aria-label="撤销图编辑" title="撤销图编辑 (Ctrl+Z)" onClick={() => void undoGuide()} disabled={guideHistory.length === 0}><Undo2 size={15}/></button><button aria-label="重做图编辑" title="重做图编辑 (Ctrl+Y)" onClick={() => void redoGuide()} disabled={guideFuture.length === 0}><Redo2 size={15}/></button><button title="创建节点" onClick={() => void createNode().then((id) => selectNode(id))}><Plus size={15}/>节点</button><button title="重新自动布局" onClick={() => setRelayoutConfirmOpen(true)} disabled={layouting}><RotateCcw size={15}/>{layouting ? '布局中…' : '自动布局'}</button></span></div>}
    <ReactFlow<GuideFlowNode> nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onNodeClick={onNodeClick} onNodeDragStop={onDragStop} onConnect={onConnect} onEdgesDelete={(deleted) => { if (editing && canvasInteractive) deleted.forEach((edge) => void removeEdge(edge.id)); }} nodesDraggable={editing && canvasInteractive} nodesConnectable={editing && canvasInteractive} elementsSelectable={canvasInteractive} fitView minZoom={0.15} maxZoom={2} onlyRenderVisibleElements><GraphFocus projectId={projectId} currentNodeId={session?.currentNodeId} targetId={focusTarget} mode={graphMode} request={focusRequest}/><Background variant={BackgroundVariant.Dots} gap={22} size={1} color={theme === 'light' ? 'rgba(100, 116, 139, 0.28)' : 'rgba(148, 163, 184, 0.16)'}/><Controls showInteractive={false}><ControlButton className="react-flow__controls-interactive" title={canvasInteractive ? '锁定节点交互（仍可平移和缩放）' : '解锁节点交互'} aria-label={canvasInteractive ? '锁定路线图节点交互' : '解锁路线图节点交互'} aria-pressed={!canvasInteractive} onClick={() => setCanvasInteractive((current) => !current)}>{canvasInteractive ? <Unlock/> : <Lock/>}</ControlButton></Controls><MiniMap<GuideFlowNode> pannable zoomable ariaLabel="路线图缩略导航" bgColor={theme === 'light' ? '#ffffff' : '#111827'} maskColor={theme === 'light' ? 'rgba(226, 232, 240, 0.62)' : 'rgba(11, 15, 25, 0.68)'} maskStrokeColor={theme === 'light' ? '#94a3b8' : '#64748b'} maskStrokeWidth={2} nodeBorderRadius={4} nodeStrokeColor={theme === 'light' ? '#64748b' : '#94a3b8'} nodeStrokeWidth={3} offsetScale={10} nodeColor={(node) => {
      const visual = node.data.visual;
      if (visual.isCurrent) return '#8b5cf6';
      if (visual.isAvailableNext) return '#06b6d4';
      if (visual.isVisited) return '#22c55e';
      if (visual.isUnselectedBranch) return theme === 'light' ? '#cbd5e1' : '#334155';
      return theme === 'light' ? '#94a3b8' : '#64748b';
    }}/></ReactFlow>
    {relayoutConfirmOpen && <Modal title="重新自动布局" busy={layouting} onClose={() => setRelayoutConfirmOpen(false)}>
      <p>重新自动布局会替换全部已保存的节点坐标。完成后仍可通过图编辑撤销恢复之前的摆放位置。</p>
      {layouting && <p role="status">正在计算新布局…</p>}
      <div className="dialog-actions">
        <button data-initial-focus disabled={layouting} onClick={() => setRelayoutConfirmOpen(false)}>取消</button>
        <button className="primary" disabled={layouting} onClick={() => void relayout()}>{layouting ? '布局中…' : '确认自动布局'}</button>
      </div>
    </Modal>}
  </section>;
});

function GraphFocus({ projectId, currentNodeId, targetId, mode, request }: { projectId?: string; currentNodeId?: string; targetId?: string; mode: GraphMode; request: number }) {
  const { getNode, setCenter } = useReactFlow<GuideFlowNode>();
  const initialized = useNodesInitialized();
  const lastFocusedRef = useRef<{ projectId?: string; currentNodeId?: string; mode: GraphMode; request: number } | undefined>(undefined);

  useEffect(() => {
    if (!initialized || !targetId) return;
    const previous = lastFocusedRef.current;
    if (
      previous &&
      previous.projectId === projectId &&
      previous.currentNodeId === currentNodeId &&
      previous.mode === mode &&
      previous.request === request
    ) {
      return;
    }
    lastFocusedRef.current = { projectId, currentNodeId, mode, request };
    const frame = requestAnimationFrame(() => {
      const node = getNode(targetId); if (!node) return;
      const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      void setCenter(node.position.x + (node.measured?.width ?? GUIDE_NODE_WIDTH) / 2, node.position.y + (node.measured?.height ?? GUIDE_NODE_HEIGHT) / 2, {
        zoom: 0.9, duration: reducedMotion ? 0 : 1000, interpolate: 'smooth', ease: (progress) => 1 - Math.pow(1 - progress, 3),
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [getNode, setCenter, initialized, projectId, currentNodeId, targetId, mode, request]);
  return null;
}
