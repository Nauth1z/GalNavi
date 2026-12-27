import { ArrowLeft, ArrowRight, Check, Flag, Maximize2, Pin, PinOff } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { getGraphIndex, getOrderedFlowEdges } from '../../domain/graphOrder';
import { formatNodeKindLabel } from '../../domain/labels';
import { deriveLoadBranchProjections } from '../../domain/loadProjection';
import { countEffectiveVisitedNodes } from '../../domain/visualState';
import { writeBarrier } from '../../storage/writeBarrier';
import { desktopPlatform } from '../../platform/desktop';
import { useUiStore } from '../../stores/uiStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';

export function MiniMode() {
  const project = useWorkspaceStore((state) => state.project);
  const advance = useWorkspaceStore((state) => state.advance);
  const rollback = useWorkspaceStore((state) => state.rollback);
  const setMiniMode = useUiStore((state) => state.setMiniMode);
  const alwaysOnTop = useUiStore((state) => state.alwaysOnTop);
  const setAlwaysOnTop = useUiStore((state) => state.setAlwaysOnTop);
  const setError = useUiStore((state) => state.setError);

  useEffect(() => {
    void desktopPlatform.getWindowState().then((state) => setAlwaysOnTop(state.alwaysOnTop ?? true)).catch(() => undefined);
  }, [setAlwaysOnTop]);

  const session = project?.sessions.find((item) => item.id === project.activeSessionId) ?? project?.sessions[0];
  const graphIndex = useMemo(() => (project ? getGraphIndex(project.guide) : undefined), [project?.guide]);
  const current = session?.currentNodeId ? graphIndex?.nodes.get(session.currentNodeId) : undefined;

  const progressSummary = useMemo(() => {
    if (!project || !graphIndex) return { chapter: undefined as string | undefined, visited: 0, total: 0 };
    const { visited, total } = countEffectiveVisitedNodes(project.guide, session);
    const pathIds: string[] = [];
    for (const event of session?.history ?? []) {
      if (event.type === 'start') pathIds.push(event.nodeId);
      if (event.type === 'advance') pathIds.push(event.toNodeId);
      if (event.type === 'load') pathIds.push(event.saveNodeId);
      if (event.type === 'rollback' && event.toNodeId) pathIds.push(event.toNodeId);
    }
    const chapter = [...pathIds].reverse().map((id) => graphIndex.nodes.get(id)).find((node) => node?.kind === 'section')?.label;
    return { chapter, visited, total };
  }, [project, graphIndex, session]);

  const outgoingEdges = useMemo(() => {
    if (!project || !current || !graphIndex) return [];
    return getOrderedFlowEdges(project.guide, current.id).filter((edge) => {
      const target = graphIndex.nodes.get(edge.target);
      return Boolean(target && !target.ignored);
    });
  }, [project, current, graphIndex]);

  const hasBranches = outgoingEdges.length > 1;
  const singleNextPreview = useMemo(() => {
    if (!project || !current || !graphIndex) return undefined;
    if (outgoingEdges.length === 1) {
      const nextNode = graphIndex.nodes.get(outgoingEdges[0]!.target);
      return nextNode ? `下一步：${nextNode.label}` : undefined;
    }
    if (current.kind === 'load' && outgoingEdges.length === 0) {
      const projection = deriveLoadBranchProjections(project.guide).find((item) => item.loadNodeId === current.id);
      const branchEntry = projection ? graphIndex.nodes.get(projection.branchEntryNodeId) : undefined;
      if (branchEntry) return `读档进入：${branchEntry.label}`;
      const refs = (graphIndex.outgoing.get(current.id) ?? []).filter((edge) => edge.kind === 'load_reference');
      const saveNode = refs.length === 1 ? graphIndex.nodes.get(refs[0]!.target) : undefined;
      if (saveNode?.kind === 'save') return `读档返回：${saveNode.label}`;
    }
    return undefined;
  }, [project, current, graphIndex, outgoingEdges]);
  const isEndingCompleted = Boolean(current?.kind === 'ending' && session?.completedEndingNodeIds.includes(current.id));

  useEffect(() => {
    if (!hasBranches) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || document.querySelector('[role="dialog"]')) return;
      const digit = Number(event.key);
      if (digit >= 1 && digit <= 9 && digit <= outgoingEdges.length) {
        event.preventDefault();
        void advance(outgoingEdges[digit - 1]!.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasBranches, outgoingEdges, advance]);

  const togglePin = async () => {
    try {
      await writeBarrier.run(async () => {
        const state = await desktopPlatform.getWindowState();
        const next = !(state.alwaysOnTop ?? alwaysOnTop);
        await desktopPlatform.setAlwaysOnTop(next);
        setAlwaysOnTop(next);
      });
    } catch (error) {
      setError(`窗口置顶失败：${error instanceof Error ? error.message : '权限未配置'}`);
    }
  };

  const exit = async () => {
    try {
      await writeBarrier.run(async () => {
        const check = writeBarrier.ticket();
        await desktopPlatform.exitMiniMode();
        check();
        setMiniMode(false);
      });
    } catch (error) {
      setError(`无法恢复主窗口：${error instanceof Error ? error.message : '窗口权限不可用'}`);
    }
  };

  const subtitle = progressSummary.total > 0
    ? `${progressSummary.chapter ? `${progressSummary.chapter} · ` : ''}已完成 ${progressSummary.visited}/${progressSummary.total}`
    : (session?.name ?? '未开始');

  return (
    <main className="mini-mode">
      <header>
        <div className="mini-drag-handle" data-tauri-drag-region onMouseDown={() => void desktopPlatform.startDragging()}>
          <strong>{project?.title ?? 'GalNavi'}</strong>
          <small title={subtitle}>{subtitle}</small>
        </div>
        <div className="mini-header-actions">
          <button
            className={`icon-button ${alwaysOnTop ? 'active' : ''}`}
            title={alwaysOnTop ? '取消窗口置顶' : '窗口置顶'}
            aria-label={alwaysOnTop ? '取消窗口置顶' : '窗口置顶'}
            aria-pressed={alwaysOnTop}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => void togglePin()}
          >
            {alwaysOnTop ? <Pin size={15}/> : <PinOff size={15}/>}
          </button>
          <button
            className="icon-button"
            title="展开主窗口"
            aria-label="展开主窗口"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => void exit()}
          >
            <Maximize2 size={16}/>
          </button>
        </div>
      </header>
      <section>
        <div className="mini-badges">
          <span className={`mini-kind ${current ? `kind-${current.kind}` : ''}`}>
            {current ? formatNodeKindLabel(current.kind, current.endingType) : '未定位'}
          </span>
          {current?.saveSlot && <span className="slot-pill">{current.kind.toUpperCase()} {current.saveSlot}</span>}
        </div>
        <h1>{current?.label ?? '请选择当前步骤'}</h1>
        {current?.detail ? <p>{current.detail}</p> : (!hasBranches && <p className="muted">完成当前游戏操作后继续。</p>)}

        {hasBranches && (
          <div className="mini-branches" aria-label="选择下一条路线">
            <span className="mini-branches-title">选择下一条路线（可按 1–{Math.min(outgoingEdges.length, 9)}）</span>
            {outgoingEdges.map((edge, index) => {
              const target = graphIndex?.nodes.get(edge.target);
              const label = edge.label || target?.label || '未命名分支';
              return (
                <button key={edge.id} className="mini-branch-option" onClick={() => void advance(edge.id)}>
                  {index < 9 && <kbd className="branch-key">{index + 1}</kbd>}
                  <span className="mini-branch-text">
                    <strong>{label}</strong>
                    {target?.detail && <small>{target.detail}</small>}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {singleNextPreview && (
          <div className="mini-next-preview" title={singleNextPreview}>
            <ArrowRight size={13} aria-hidden/>
            <span>{singleNextPreview}</span>
          </div>
        )}

        {current?.kind === 'ending' && outgoingEdges.length === 0 && (
          <div className={`mini-ending-note ${isEndingCompleted ? 'completed' : ''}`}>
            <Flag size={13} aria-hidden/>
            <span>{isEndingCompleted ? '已达成此结局' : '终点结局，点击“完成并前进”记录'}</span>
          </div>
        )}
      </section>
      <footer>
        <button disabled={!session?.history.length} onClick={() => void rollback()}><ArrowLeft size={16}/>上一步</button>
        <button
          className="primary advance-button"
          disabled={!current || hasBranches}
          title={hasBranches ? '请先在上方选择一条分支' : '标记当前步骤完成并前进'}
          onClick={() => void advance()}
        >
          <Check size={16}/>{hasBranches ? '请选择分支' : (current?.kind === 'load' ? '读档并继续' : '完成并前进')}
        </button>
      </footer>
    </main>
  );
}
