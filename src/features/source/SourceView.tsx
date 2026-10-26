import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { sourceLocationMode } from '../../domain/model';
import { resolveSourceRange } from '../../domain/sourceLocations';
import { useUiStore } from '../../stores/uiStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';

export function SourceView() {
  const project = useWorkspaceStore((state) => state.project);
  const editSource = useWorkspaceStore((state) => state.editSource);
  const rebuilding = useWorkspaceStore((state) => state.rebuilding);
  const focusedLine = useUiStore((state) => state.focusedLine);
  const missingLocation = useUiStore((state) => state.sourceLocationMissing);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [unavailableLine, setUnavailableLine] = useState<number>();
  const [lineCount, setLineCount] = useState(1); const [scrollTop, setScrollTop] = useState(0); const [height, setHeight] = useState(600);
  const text = useMemo(() => (project?.source.rawText ?? '').replace(/\r\n?/g, '\n'), [project?.source.rawText]);
  const locationMode = project ? sourceLocationMode(project) : 'stale';
  useEffect(() => {
    const timer = setTimeout(() => { let count = 1; for (let i = 0; i < text.length; i++) if (text[i] === '\n') count++; setLineCount(count); }, 120);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => {
    const area = editor.current; if (!area || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setHeight(area.clientHeight)); observer.observe(area); return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    setUnavailableLine(undefined);
    const area = editor.current; if (!area || !focusedLine) return;
    let offset = 0; for (let line = 1; line < focusedLine; line++) { const end = text.indexOf('\n', offset); if (end < 0) { setUnavailableLine(focusedLine); return; } offset = end + 1; }
    area.focus({ preventScroll: true }); area.setSelectionRange(offset, text.indexOf('\n', offset) < 0 ? text.length : text.indexOf('\n', offset));
    const align = () => { area.scrollTop = Math.max(0, 12 + (focusedLine - 1) * 24 - area.clientHeight / 2); area.scrollLeft = 0; setScrollTop(area.scrollTop); };
    align(); const frame = requestAnimationFrame(align); return () => cancelAnimationFrame(frame);
  }, [focusedLine, project?.id, text]);
  if (!project) return null;
  const first = Math.max(1, Math.floor(scrollTop / 24) + 1);
  const visible = Math.min(lineCount - first + 1, Math.ceil(height / 24) + 2);
  return <section className="source-editor" aria-label="攻略原文" data-source-location={locationMode}>
    <p className="source-help">原文自动保存并同步节点文字；节点类型、连接及游玩进度保留，重新解析才更新结构。{project.source.parsedRawText === null && '原文与图的关联未经确认，历史行号仅供参考。'}{locationMode === 'stale' && '定位按文本变化调整；已删除或无法确认对应位置的内容不自动跳转。'}</p>
    {unavailableLine !== undefined && <p className="source-help" role="status">上次解析记录的第 {unavailableLine} 行超出当前原文范围，无法定位。</p>}
    {missingLocation && focusedLine === undefined && <p className="source-help" role="status">该节点没有可用的原文位置：原文可能已删除、超出当前原文范围，或修改后无法确认对应位置。其他节点仍可正常跳转。</p>}
    <div className="source-edit-area"><div className="source-gutter" aria-hidden="true" data-line-count={lineCount}>{Array.from({ length: Math.max(0, visible) }, (_, index) => {
      const line = first + index;
      return <span key={line} style={{ top: (line - 1) * 24 - scrollTop + 12 }} className={line === focusedLine ? 'selected' : ''} onClick={() => {
        const node = project.guide.nodes.find((item) => { const range = resolveSourceRange(project, item.source); return range && range.startLine <= line && range.endLine >= line; });
        useUiStore.getState().selectSourceLine(node?.id, line);
      }}>{line}</span>;
    })}</div><textarea key={project.id} ref={editor} aria-label="编辑攻略原文" value={text} disabled={rebuilding} spellCheck={false} wrap="off" onChange={(event) => editSource(event.target.value)} onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)} onKeyDown={(event) => { if (event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) event.stopPropagation(); }}/></div>
  </section>;
}
