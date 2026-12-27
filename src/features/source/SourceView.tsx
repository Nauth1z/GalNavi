import { ChevronDown, ChevronUp, Crosshair, Search, WrapText, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { sourceLocationMode } from '../../domain/model';
import { resolveSourceRange } from '../../domain/sourceLocations';
import { useUiStore } from '../../stores/uiStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';

export function SourceView() {
  const project = useWorkspaceStore((state) => state.project);
  const editSource = useWorkspaceStore((state) => state.editSource);
  const rebuilding = useWorkspaceStore((state) => state.rebuilding);
  const focusedLine = useUiStore((state) => state.focusedLine);
  const selectedNodeId = useUiStore((state) => state.selectedNodeId);
  const missingLocation = useUiStore((state) => state.sourceLocationMissing);
  const setView = useUiStore((state) => state.setView);
  const requestNodeFocus = useUiStore((state) => state.requestNodeFocus);
  const editor = useRef<HTMLTextAreaElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [unavailableLine, setUnavailableLine] = useState<number>();
  const [lineCount, setLineCount] = useState(1); const [scrollTop, setScrollTop] = useState(0); const [height, setHeight] = useState(600);
  const [wordWrap, setWordWrap] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(0);
  const text = useMemo(() => (project?.source.rawText ?? '').replace(/\r\n?/g, '\n'), [project?.source.rawText]);
  const locationMode = project ? sourceLocationMode(project) : 'stale';

  const matches = useMemo(() => {
    const query = findQuery.trim().toLowerCase();
    if (!findOpen || !query) return [];
    const lower = text.toLowerCase();
    const positions: number[] = [];
    let start = 0;
    while (positions.length < 500) {
      const found = lower.indexOf(query, start);
      if (found < 0) break;
      positions.push(found);
      start = found + query.length;
    }
    return positions;
  }, [findOpen, findQuery, text]);

  useEffect(() => { setMatchIndex(0); }, [findQuery, project?.id]);

  const focusMatch = useCallback((index: number) => {
    const area = editor.current;
    const query = findQuery.trim();
    if (!area || !query || matches.length === 0) return;
    const safeIndex = ((index % matches.length) + matches.length) % matches.length;
    const offset = matches[safeIndex]!;
    setMatchIndex(safeIndex);
    area.focus({ preventScroll: true });
    area.setSelectionRange(offset, offset + query.length);
    if (!wordWrap) {
      let line = 1;
      for (let i = 0; i < offset; i++) if (text[i] === '\n') line++;
      area.scrollTop = Math.max(0, 12 + (line - 1) * 24 - area.clientHeight / 2);
      setScrollTop(area.scrollTop);
    }
  }, [findQuery, matches, text, wordWrap]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f' || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      setFindOpen(true);
      requestAnimationFrame(() => searchInput.current?.focus());
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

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
  const selectedNode = selectedNodeId ? project.guide.nodes.find((node) => node.id === selectedNodeId && !node.ignored) : undefined;
  const first = Math.max(1, Math.floor(scrollTop / 24) + 1);
  const visible = Math.min(lineCount - first + 1, Math.ceil(height / 24) + 2);
  const statusLabel = locationMode === 'historical'
    ? '旧项目关联未确认，历史行号仅供参考'
    : locationMode === 'stale'
      ? '文字已实时同步 · 重新解析才更新结构'
      : '原文自动保存并同步节点文字';

  return <section className="source-editor" aria-label="攻略原文" data-source-location={locationMode}>
    <div className="source-toolbar">
      <div className="source-toolbar-meta">
        <span className={`source-status-pill mode-${locationMode}`} title="修改原文会实时同步关联节点文字，节点类型、连接与进度保持不变；重新解析才重建结构">{statusLabel}</span>
        <span className="source-line-total">{lineCount} 行</span>
      </div>
      <div className="source-toolbar-actions">
        {selectedNode && (
          <button
            className="ghost-button"
            title={`在路线图中定位：${selectedNode.label}`}
            onClick={() => { setView('graph'); requestNodeFocus(selectedNode.id); }}
          >
            <Crosshair size={14}/><span>定位节点</span>
          </button>
        )}
        <button
          className={`ghost-button ${findOpen ? 'active' : ''}`}
          title="在原文中查找 (Ctrl+F)"
          aria-label="查找原文"
          aria-expanded={findOpen}
          onClick={() => {
            const next = !findOpen;
            setFindOpen(next);
            if (next) requestAnimationFrame(() => searchInput.current?.focus());
          }}
        >
          <Search size={14}/><span>查找</span>
        </button>
        <button
          className={`ghost-button ${wordWrap ? 'active' : ''}`}
          title={wordWrap ? '关闭自动换行并显示行号' : '开启自动换行（长行阅读更方便）'}
          aria-label={wordWrap ? '关闭自动换行' : '开启自动换行'}
          aria-pressed={wordWrap}
          onClick={() => setWordWrap((current) => !current)}
        >
          <WrapText size={14}/><span>换行</span>
        </button>
      </div>
    </div>

    {findOpen && <div className="source-find-bar" role="search" aria-label="在原文中查找">
      <Search size={14} className="graph-search-icon" aria-hidden/>
      <input
        ref={searchInput}
        value={findQuery}
        placeholder="输入要查找的原文关键词…"
        aria-label="查找原文关键词"
        onChange={(event) => setFindQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { event.preventDefault(); setFindOpen(false); editor.current?.focus(); return; }
          if (event.key === 'Enter') { event.preventDefault(); focusMatch(event.shiftKey ? matchIndex - 1 : matchIndex + 1); }
        }}
      />
      <span className="source-find-count">
        {findQuery.trim() ? (matches.length ? `${matchIndex + 1}/${matches.length}` : '0 项') : ''}
      </span>
      <button className="icon-button" aria-label="上一个匹配" disabled={matches.length === 0} onClick={() => focusMatch(matchIndex - 1)}><ChevronUp size={15}/></button>
      <button className="icon-button" aria-label="下一个匹配" disabled={matches.length === 0} onClick={() => focusMatch(matchIndex + 1)}><ChevronDown size={15}/></button>
      <button className="icon-button" aria-label="关闭原文查找" onClick={() => { setFindOpen(false); editor.current?.focus(); }}><X size={15}/></button>
    </div>}

    {unavailableLine !== undefined && <p className="source-help" role="status">上次解析记录的第 {unavailableLine} 行超出当前原文范围，无法定位。</p>}
    {missingLocation && focusedLine === undefined && <p className="source-help" role="status">该节点没有可用的原文位置：原文可能已删除、超出当前原文范围，或修改后无法确认对应位置。其他节点仍可正常跳转。</p>}

    <div className={`source-edit-area${wordWrap ? ' word-wrap' : ''}`}>
      {!wordWrap && <div className="source-gutter" aria-hidden="true" data-line-count={lineCount}>{Array.from({ length: Math.max(0, visible) }, (_, index) => {
        const line = first + index;
        return <span key={line} style={{ top: (line - 1) * 24 - scrollTop + 12 }} className={line === focusedLine ? 'selected' : ''} onClick={() => {
          const node = project.guide.nodes.find((item) => { const range = resolveSourceRange(project, item.source); return range && range.startLine <= line && range.endLine >= line; });
          useUiStore.getState().selectSourceLine(node?.id, line);
        }}>{line}</span>;
      })}</div>}
      <textarea
        key={project.id}
        ref={editor}
        aria-label="编辑攻略原文"
        value={text}
        disabled={rebuilding}
        spellCheck={false}
        wrap={wordWrap ? 'soft' : 'off'}
        onChange={(event) => editSource(event.target.value)}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') return;
          if (event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) event.stopPropagation();
        }}
      />
    </div>
  </section>;
}
