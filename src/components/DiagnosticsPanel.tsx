import { AlertTriangle, CircleX, EyeOff } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import type { ParserDiagnostic } from '../domain/model';
import { sourceLocationMode } from '../domain/model';
import { useUiStore } from '../stores/uiStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { Modal } from './Modal';

export function DiagnosticsPanel() {
  const { diagnosticsOpen, diagnosticFilter } = useUiStore(useShallow((state) => ({
    diagnosticsOpen: state.diagnosticsOpen,
    diagnosticFilter: state.diagnosticFilter,
  })));
  const diagnostics = useWorkspaceStore((state) => state.diagnostics);
  const ignored = useWorkspaceStore((state) => state.ignoredDiagnosticIds);
  const locationMode = useWorkspaceStore((state) => state.project ? sourceLocationMode(state.project) : 'current');
  if (!diagnosticsOpen) return null;
  const ignoreDiagnostic = useWorkspaceStore.getState().ignoreDiagnostic;
  const { hideDiagnostics, showDiagnostics, selectNode, setView } = useUiStore.getState();
  const ignoredSet = new Set(ignored);
  const visible = diagnostics.filter((item) => !ignoredSet.has(item.id));
  const shown = visible.filter((item) => diagnosticFilter === 'all' || item.severity === diagnosticFilter);
  const warnings = visible.filter((item) => item.severity === 'warning').length;
  const errors = visible.filter((item) => item.severity === 'error').length;
  const navigate = (item: ParserDiagnostic) => {
    const nodeId = item.relatedNodeIds?.[0];
    selectNode(nodeId, item.sourceRange?.startLine);
    if (item.sourceRange && useUiStore.getState().focusedLine !== undefined) setView('source'); else if (nodeId) setView('graph');
    hideDiagnostics();
  };
  return (
    <Modal
      title="解析警告与错误"
      subtitle="点击项目可跳转到对应原文或节点。"
      className="diagnostics-panel"
      backdropClassName="diagnostics-backdrop"
      closeLabel="关闭诊断"
      onClose={hideDiagnostics}
    >
      {locationMode !== 'current' && <p className="source-sync-notice">{locationMode === 'historical' ? '诊断可跳转到上次解析位置；原文与图的关联未经确认，历史行号仅供参考。' : '诊断位置按原文变化调整；已删除或无法确认对应位置时查看原图节点。'}</p>}
      <nav className="diagnostic-filters" aria-label="诊断筛选">
        <button data-initial-focus className={diagnosticFilter === 'all' ? 'active' : ''} onClick={() => showDiagnostics('all')}>全部 {visible.length}</button>
        <button className={`warning ${diagnosticFilter === 'warning' ? 'active' : ''}`} onClick={() => showDiagnostics('warning')}><AlertTriangle size={14}/>警告 {warnings}</button>
        <button className={`error ${diagnosticFilter === 'error' ? 'active' : ''}`} onClick={() => showDiagnostics('error')}><CircleX size={14}/>错误 {errors}</button>
      </nav>
      <div className="diagnostic-list">
        {shown.map((item) => <article key={item.id} className={`diagnostic-list-item ${item.severity}`}>
          <button className="diagnostic-jump" onClick={() => navigate(item)}><strong>{item.code}</strong><span>{item.message}</span>{item.sourceRange && <small>原文第 {item.sourceRange.startLine}{item.sourceRange.endLine !== item.sourceRange.startLine ? `–${item.sourceRange.endLine}` : ''} 行</small>}</button>
          {item.severity === 'warning' && <button className="ignore-warning" title="忽略到下次重新解析" onClick={() => ignoreDiagnostic(item.id)}><EyeOff size={14}/>忽略</button>}
        </article>)}
        {shown.length === 0 && <p className="empty-state">当前筛选下没有未忽略的诊断。</p>}
      </div>
      <footer className="diagnostics-footer"><span>已忽略 {ignored.length} 条警告；重新解析后恢复。</span><button onClick={hideDiagnostics}>完成</button></footer>
    </Modal>
  );
}
