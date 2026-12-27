import { ArrowRight, Bookmark, CheckCircle2, ChevronRight, FileText, Flag, GitMerge, MapPin, Plus, Redo2, Scissors, Trash2, Undo2, Upload } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import { Modal } from '../../components/Modal';
import { getGraphIndex, getOrderedFlowEdges } from '../../domain/graphOrder';
import { EDGE_KIND_LABELS, ENDING_TYPE_LABELS, formatNodeKindLabel, NODE_KIND_LABELS } from '../../domain/labels';
import { deriveLoadBranchProjections } from '../../domain/loadProjection';
import { ENDING_TYPES, GUIDE_EDGE_KINDS, GUIDE_NODE_KINDS, type GuideEdgeKind, type GuideNodeKind } from '../../domain/model';
import { useUiStore } from '../../stores/uiStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { getMergeProblem } from '../../domain/project';

export const NodeInspector = memo(function NodeInspector({ collapsed = false }: { collapsed?: boolean } = {}) {
  const selectedId = useUiStore((state) => state.selectedNodeId); const selectNode = useUiStore((state) => state.selectNode);
  const requestNodeFocus = useUiStore((state) => state.requestNodeFocus); const setView = useUiStore((state) => state.setView);
  const graphMode = useUiStore((state) => state.graphMode); const view = useUiStore((state) => state.view);
  const guide = useWorkspaceStore((state) => state.project?.guide);
  const projectId = useWorkspaceStore((state) => state.project?.id);
  const sessions = useWorkspaceStore((state) => state.project?.sessions);
  const activeSessionId = useWorkspaceStore((state) => state.project?.activeSessionId);
  const store = useWorkspaceStore.getState(); const [targetId, setTargetId] = useState(''); const [edgeKind, setEdgeKind] = useState<GuideEdgeKind>('progress');
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  useEffect(() => { setTargetId(''); setDeleteConfirmOpen(false); }, [projectId, selectedId]);
  const validTarget = Boolean(targetId && targetId !== selectedId && guide?.nodes.some((node) => node.id === targetId));
  useEffect(() => { if (!validTarget) setTargetId(''); }, [validTarget]);
  const project = guide ? { guide, sessions: sessions ?? [], activeSessionId } : undefined;
  if (!project) return null;
  const graphIndex = getGraphIndex(project.guide);
  const node = selectedId ? graphIndex.nodes.get(selectedId) : undefined;
  const session = project.sessions.find((item) => item.id === project.activeSessionId) ?? project.sessions[0];
  const currentNode = session?.currentNodeId ? graphIndex.nodes.get(session.currentNodeId) : undefined;
  const isCurrent = Boolean(node && node.id === session?.currentNodeId);
  const readOnly = view === 'graph' && graphMode === 'play';
  const showHistoryInInspector = view !== 'graph';
  const hiddenProps = collapsed ? { 'aria-hidden': true as const, inert: true as const } : {};
  const inspectorClass = (extra = '') => `inspector${extra ? ` ${extra}` : ''}${collapsed ? ' collapsed' : ''}`;

  const focusAndSelect = (targetNodeId: string) => {
    const target = graphIndex.nodes.get(targetNodeId);
    if (!target) return;
    selectNode(target.id, target.source?.startLine);
    setView('graph');
    requestNodeFocus(target.id);
  };

  if (readOnly && !node) {
    return (
      <aside className={inspectorClass('play-inspector')} {...hiddenProps}>
        <h2>节点详情</h2>
        <p className="muted">点击路线图中的节点查看详情；使用“聚焦当前位置”确认你所在的位置。</p>
        {currentNode && (
          <div className="play-section">
            <h3>当前所在节点</h3>
            <button className="play-jump-card" onClick={() => focusAndSelect(currentNode.id)}>
              <span className={`node-kind-label kind-${currentNode.kind}`}>{formatNodeKindLabel(currentNode.kind, currentNode.endingType)}</span>
              <strong>{currentNode.label}</strong>
              <small>点击查看详情并定位</small>
            </button>
          </div>
        )}
      </aside>
    );
  }

  if (readOnly && node) {
    const loadTargetId = node.kind === 'load' ? (graphIndex.outgoing.get(node.id) ?? []).find((edge) => edge.kind === 'load_reference')?.target : undefined;
    const loadTargetNode = loadTargetId ? graphIndex.nodes.get(loadTargetId) : undefined;
    const linkedLoadNodes = node.kind === 'save'
      ? (graphIndex.incoming.get(node.id) ?? [])
        .filter((edge) => edge.kind === 'load_reference')
        .map((edge) => graphIndex.nodes.get(edge.source))
        .filter((item): item is NonNullable<typeof item> => Boolean(item && !item.ignored))
      : [];
    const flowEdges = getOrderedFlowEdges(project.guide, node.id).filter((edge) => {
      const target = graphIndex.nodes.get(edge.target);
      return Boolean(target && !target.ignored);
    });
    const loadProjection = node.kind === 'load' && flowEdges.length === 0
      ? deriveLoadBranchProjections(project.guide).find((item) => item.loadNodeId === node.id)
      : undefined;
    const loadBranchTarget = loadProjection ? graphIndex.nodes.get(loadProjection.branchEntryNodeId) : undefined;
    const isEndingCompleted = node.kind === 'ending' && Boolean(session?.completedEndingNodeIds.includes(node.id));

    return (
      <aside className={inspectorClass('play-inspector')} {...hiddenProps}>
        <div className="play-inspector-hero">
          <div className="play-inspector-badges">
            <span className={`node-kind-label kind-${node.kind}`}>{formatNodeKindLabel(node.kind, node.endingType)}</span>
            {node.saveSlot && <span className="slot-pill">{node.kind.toUpperCase()} {node.saveSlot}</span>}
          </div>
          <h3 className="play-node-title">{node.label}</h3>
          {node.detail && <p className="play-node-detail">{node.detail}</p>}
          {node.source && (
            <div className="play-source-row">
              <span className="muted">原文第 {node.source.startLine}{node.source.endLine !== node.source.startLine ? `–${node.source.endLine}` : ''} 行</span>
              <button className="ghost-button play-source-link" onClick={() => { selectNode(node.id, node.source?.startLine); setView('source'); }}>
                <FileText size={13}/>查看原文
              </button>
            </div>
          )}
        </div>

        <CurrentProgressButton isCurrent={isCurrent} onClick={() => void store.setCurrent(node.id)}/>

        {loadTargetNode && (
          <div className="play-section">
            <h3>关联存档</h3>
            <button className="play-link-button" onClick={() => focusAndSelect(loadTargetNode.id)}>
              <Bookmark size={14}/><span>定位对应 SAVE：{loadTargetNode.label}</span><ChevronRight size={14}/>
            </button>
          </div>
        )}

        {linkedLoadNodes.length > 0 && (
          <div className="play-section">
            <h3>关联读档分支</h3>
            <div className="play-next-list">
              {linkedLoadNodes.map((loadNode) => (
                <button key={loadNode.id} className="play-link-button" onClick={() => focusAndSelect(loadNode.id)}>
                  <Upload size={14}/><span>{loadNode.label}</span><ChevronRight size={14}/>
                </button>
              ))}
            </div>
          </div>
        )}

        {flowEdges.length > 0 && (
          <div className="play-section">
            <h3>{isCurrent ? (flowEdges.length > 1 ? '选择下一条路线' : '下一步操作') : '后续路线预览'}</h3>
            <div className="play-next-list">
              {flowEdges.map((edge, index) => {
                const target = graphIndex.nodes.get(edge.target)!;
                const title = edge.label || target.label;
                return (
                  <button
                    key={edge.id}
                    className={`play-next-option${isCurrent ? ' actionable' : ''}`}
                    onClick={() => {
                      if (isCurrent) void store.advance(edge.id);
                      else focusAndSelect(target.id);
                    }}
                  >
                    <span className="play-next-option-head">
                      {isCurrent && flowEdges.length > 1 && index < 9 ? (
                        <kbd className="branch-key">{index + 1}</kbd>
                      ) : (
                        <ArrowRight size={14} className="play-next-arrow" aria-hidden/>
                      )}
                      <strong>{title}</strong>
                    </span>
                    {target.detail && <small>{target.detail}</small>}
                    {!target.detail && title !== target.label && <small>{target.label}</small>}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {loadBranchTarget && (
          <div className="play-section">
            <h3>{isCurrent ? '读档并进入下一步' : '读档后续入口'}</h3>
            <button
              className={`play-next-option${isCurrent ? ' actionable' : ''}`}
              onClick={() => {
                if (isCurrent) void store.advance();
                else focusAndSelect(loadBranchTarget.id);
              }}
            >
              <span className="play-next-option-head">
                <ArrowRight size={14} className="play-next-arrow" aria-hidden/>
                <strong>{loadBranchTarget.label}</strong>
              </span>
              {loadBranchTarget.detail && <small>{loadBranchTarget.detail}</small>}
            </button>
          </div>
        )}

        {node.kind === 'ending' && flowEdges.length === 0 && (
          <div className={`play-ending-banner ${isEndingCompleted ? 'completed' : ''}`}>
            <Flag size={15} aria-hidden/>
            <span>{isEndingCompleted ? '已达成此结局' : '终点结局，点击“完成并前进”即可记录达成'}</span>
          </div>
        )}
      </aside>
    );
  }

  if (!node) return <aside className={inspectorClass()} {...hiddenProps}><div className="inspector-heading"><h2>节点属性</h2>{showHistoryInInspector && <HistoryButtons/>}</div><p className="muted">点击路线图节点或原文行以查看详情。</p><button onClick={() => void store.createNode().then((id) => selectNode(id))}><Plus size={15}/>创建节点</button><Diagnostics/></aside>;
  const relatedEdges = project.guide.edges.filter((edge) => edge.source === node.id || edge.target === node.id);
  const loadTargetId = node.kind === 'load' ? project.guide.edges.find((edge) => edge.source === node.id && edge.kind === 'load_reference')?.target : undefined;
  const update = (changes: Parameters<typeof store.editNode>[1]) => void store.editNode(node.id, changes);
  const confirmDeleteNode = () => {
    setDeleteConfirmOpen(false);
    void store.removeNode(node.id).then(() => selectNode());
  };
  return <aside className={inspectorClass()} {...hiddenProps}><div className="inspector-heading"><div className="inspector-title"><h2 title={node.label}>节点属性</h2><span title={node.label}>{node.label}</span></div>{showHistoryInInspector && <div className="inspector-history"><HistoryButtons/></div>}</div>
    <div className="inspector-section">
      <label>类型<select value={node.kind} onChange={(event) => update({ kind: event.target.value as GuideNodeKind })}>{GUIDE_NODE_KINDS.map((kind) => <option key={kind} value={kind}>{NODE_KIND_LABELS[kind]}</option>)}</select></label>
      <label>标题<input value={node.label} onChange={(event) => update({ label: event.target.value || '未命名节点' })}/></label>
      <label>详情<textarea rows={4} value={node.detail ?? ''} onChange={(event) => update({ detail: event.target.value })}/></label>
      {node.source && <button aria-pressed={Boolean(node.ignored)} onClick={() => update({ ignored: !node.ignored })}>{node.ignored ? '恢复对应原文节点' : '忽略对应原文节点'}</button>}
      {(node.kind === 'save' || node.kind === 'load') && <label>存档槽位<input value={node.saveSlot ?? ''} onChange={(event) => update({ saveSlot: event.target.value })}/></label>}
      {node.kind === 'ending' && <label>结局类型<select value={node.endingType ?? 'unknown'} onChange={(event) => update({ endingType: event.target.value as typeof ENDING_TYPES[number] })}>{ENDING_TYPES.map((type) => <option key={type} value={type}>{ENDING_TYPE_LABELS[type]}</option>)}</select></label>}
      {node.kind === 'load' && <label>对应 SAVE<select value={project.guide.edges.find((edge) => edge.source === node.id && edge.kind === 'load_reference')?.target ?? ''} onChange={(event) => void store.setLoadTarget(node.id, event.target.value || undefined, projectId)}><option value="">未绑定</option>{project.guide.nodes.filter((item) => item.kind === 'save').map((save) => <option key={save.id} value={save.id}>{save.label}</option>)}</select></label>}
      {loadTargetId && <button onClick={() => focusAndSelect(loadTargetId)}>定位对应 SAVE</button>}
    </div>
    <div className="inspector-section">
      <CurrentProgressButton isCurrent={isCurrent} onClick={() => void store.setCurrent(node.id)}/>
      <div className="editor-actions"><button onClick={() => void store.splitNode(node.id)}><Scissors size={14}/>拆分</button><button disabled={Boolean(getMergeProblem(project.guide, node.id))} title={getMergeProblem(project.guide, node.id) ?? '合并唯一相邻的同类型文本节点；若影响进度，将重置并可撤销'} onClick={() => void store.mergeNext(node.id)}><GitMerge size={14}/>合并相邻节点</button></div>
    </div>
    <div className="edge-editor"><h3>连接</h3>{relatedEdges.map((edge) => { const isOutgoing = edge.source === node.id; const relatedLabel = project.guide.nodes.find((item) => item.id === (isOutgoing ? edge.target : edge.source))?.label ?? '未命名节点'; const pointsToRelated = edge.kind === 'load_reference' ? !isOutgoing : isOutgoing; const edgeTitle = edge.kind === 'load_reference' ? (pointsToRelated ? `读档分支：由当前节点读档进入 ${relatedLabel}` : `读档来源：读取 ${relatedLabel}`) : (pointsToRelated ? `指向 ${relatedLabel}` : `来自 ${relatedLabel}`); return <div className="edge-row" key={edge.id}><span title={edgeTitle}>{pointsToRelated ? '→' : '←'} {relatedLabel}</span><select aria-label={`修改与 ${relatedLabel} 的连接类型`} value={edge.kind} onChange={(event) => void store.editEdge(edge.id, event.target.value as GuideEdgeKind)}>{GUIDE_EDGE_KINDS.map((kind) => <option key={kind} value={kind}>{EDGE_KIND_LABELS[kind]}</option>)}</select><button className="icon-button" title={`删除与 ${relatedLabel} 的连接`} aria-label={`删除与 ${relatedLabel} 的连接`} onClick={() => void store.removeEdge(edge.id)}><Trash2 size={13}/></button></div>; })}
      <div className="new-edge"><select aria-label="新连接的目标节点" value={targetId} onChange={(event) => setTargetId(event.target.value)}><option value="">选择目标节点</option>{project.guide.nodes.filter((item) => item.id !== node.id).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select><select aria-label="新连接的类型" value={edgeKind} onChange={(event) => setEdgeKind(event.target.value as GuideEdgeKind)}>{GUIDE_EDGE_KINDS.map((kind) => <option key={kind} value={kind}>{EDGE_KIND_LABELS[kind]}</option>)}</select><button title="添加连接" aria-label="添加连接" disabled={!validTarget} onClick={() => void store.addEdge(node.id, targetId, edgeKind, projectId)}><Plus size={14}/></button></div>
    </div><Diagnostics nodeId={node.id}/><div className="danger-zone"><span><strong>危险操作</strong><small>删除节点也会移除相关连接。</small></span><button className="danger" onClick={() => setDeleteConfirmOpen(true)}><Trash2 size={14}/>删除节点</button></div>
    {deleteConfirmOpen && <Modal title="删除节点" onClose={() => setDeleteConfirmOpen(false)}>
      <p>确定删除“{node.label}”吗？与它相关的 {relatedEdges.length} 条连接也会一并移除。删除后可通过图编辑撤销恢复。</p>
      <div className="dialog-actions">
        <button data-initial-focus onClick={() => setDeleteConfirmOpen(false)}>取消</button>
        <button className="danger-solid" onClick={confirmDeleteNode}>确认删除</button>
      </div>
    </Modal>}
  </aside>;
});

function CurrentProgressButton({ isCurrent, onClick }: { isCurrent: boolean; onClick: () => void }) {
  return <button className={`set-current-button ${isCurrent ? 'is-current' : ''}`} aria-pressed={isCurrent} disabled={isCurrent} onClick={onClick}>{isCurrent ? <CheckCircle2 size={16}/> : <MapPin size={16}/>} {isCurrent ? '当前进度' : '设为当前进度'}</button>;
}

function HistoryButtons() {
  const history = useWorkspaceStore((state) => state.guideHistory); const future = useWorkspaceStore((state) => state.guideFuture);
  const undo = useWorkspaceStore((state) => state.undoGuide); const redo = useWorkspaceStore((state) => state.redoGuide);
  return <span className="history-buttons"><button className="icon-button" aria-label="撤销图编辑" title="撤销图编辑 (Ctrl+Z)" disabled={history.length === 0} onClick={() => void undo()}><Undo2 size={15}/></button><button className="icon-button" aria-label="重做图编辑" title="重做图编辑 (Ctrl+Y)" disabled={future.length === 0} onClick={() => void redo()}><Redo2 size={15}/></button></span>;
}

function Diagnostics({ nodeId }: { nodeId?: string }) {
  const diagnostics = useWorkspaceStore((state) => state.diagnostics); const ignored = useWorkspaceStore((state) => state.ignoredDiagnosticIds); const selectNode = useUiStore((state) => state.selectNode); const setView = useUiStore((state) => state.setView);
  const visible = diagnostics.filter((item) => !ignored.includes(item.id));
  const shown = nodeId ? visible.filter((item) => item.relatedNodeIds?.includes(nodeId)) : visible;
  return <div className="diagnostics"><h3>解析诊断 <span>{shown.length}</span></h3>{shown.slice(0, 20).map((item) => <button key={item.id} className={`diagnostic ${item.severity}`} onClick={() => { selectNode(item.relatedNodeIds?.[0], item.sourceRange?.startLine); if (item.sourceRange && useUiStore.getState().focusedLine !== undefined) setView('source'); else if (item.relatedNodeIds?.length) setView('graph'); }}><strong>{item.code}</strong><span>{item.message}</span>{item.sourceRange && <small>第 {item.sourceRange.startLine} 行</small>}</button>)}{shown.length === 0 && <p className="muted">当前没有相关诊断。</p>}</div>;
}
