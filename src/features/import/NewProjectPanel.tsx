import { BookText, ChevronDown, ChevronUp, CircleAlert, FileUp, Sparkles, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { createProject, namespacedNodeId } from '../../domain/project';
import { applyPositions, layoutGuide } from '../../layout/elkLayout';
import { parseGuide } from '../../parser';
import { saveQueue } from '../../storage/saveQueue';
import { ClosingError, writeBarrier } from '../../storage/writeBarrier';
import { useUiStore } from '../../stores/uiStore';
import { useProjectListStore } from '../../stores/projectListStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';

const demo = `# 星灯町体验路线
序章：抵达星灯町
阅读开场剧情
SAVE 1
1. 前往旧书店
与少女交换线索
TRUE END
LOAD 1
2. 去河边散步
确认最后的约定
GOOD END`;

export function NewProjectPanel({ onCreated }: { onCreated?: () => void }) {
  const openProject = useWorkspaceStore((state) => state.open);
  const replaceSummary = useProjectListStore((state) => state.replaceSummary);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const [guideHelpOpen, setGuideHelpOpen] = useState(false);
  const [hasTitle, setHasTitle] = useState(false);
  const [hasSource, setHasSource] = useState(false);
  const pendingProjectId = useRef<string | undefined>(undefined);
  const titleInput = useRef<HTMLInputElement>(null);
  const sourceInput = useRef<HTMLTextAreaElement>(null); const fileInput = useRef<HTMLInputElement>(null); const [sourceFileName, setSourceFileName] = useState<string>();
  const canSubmit = hasTitle && hasSource;

  const reportError = (error: unknown, fallback: string) => {
    const message = error instanceof Error ? error.message : fallback;
    if (writeBarrier.closing || error instanceof ClosingError) useUiStore.getState().setError(message);
    else setFormError(message);
  };

  const loadTextFile = async (file?: File) => {
    if (!file) return;
    const isTextLike = !file.type || file.type.startsWith('text/') || file.name.toLowerCase().endsWith('.txt');
    if (!isTextLike) {
      setFormError('仅支持拖入或上传 .txt 纯文本攻略文件');
      return;
    }
    setFormError(undefined);
    const check = writeBarrier.ticket(); const text = await file.text(); check();
    if (sourceInput.current) sourceInput.current.value = text;
    if (titleInput.current && !titleInput.current.value.trim()) {
      titleInput.current.value = file.name.replace(/\.txt$/i, '');
    }
    setHasSource(text.trim().length > 0);
    setHasTitle(Boolean(titleInput.current?.value.trim()));
    setSourceFileName(file.name);
  };

  const fillDemo = () => {
    setFormError(undefined);
    if (titleInput.current && !titleInput.current.value.trim()) titleInput.current.value = '星灯町体验路线';
    if (sourceInput.current) sourceInput.current.value = demo;
    setHasTitle(Boolean(titleInput.current?.value.trim()));
    setHasSource(true);
    setSourceFileName(undefined);
  };

  const create = async (form: HTMLFormElement) => writeBarrier.run(async (permit) => {
    const check = writeBarrier.ticket();
    if (creating) return;
    setFormError(undefined);
    setCreating(true);
    try {
      const data = new FormData(form); const title = String(data.get('title') || '').trim(); const rawText = String(data.get('source') || '');
      if (!title && !rawText.trim()) { titleInput.current?.focus(); throw new Error('请先输入项目名称并粘贴攻略文本'); }
      if (!title) { titleInput.current?.focus(); throw new Error('请先输入项目名称'); }
      if (!rawText.trim()) { sourceInput.current?.focus(); throw new Error('请先粘贴攻略文本'); }
      const parsed = parseGuide(rawText);
      let guide = parsed.graph;
      try { guide = applyPositions(guide, await layoutGuide(guide)); } catch { /* Keep a usable graph when layout fails. */ }
      const project = createProject(title || '未命名攻略', rawText, guide, Date.now(), pendingProjectId.current);
      pendingProjectId.current = project.id;
      const idMap = new Map(parsed.graph.nodes.map((node) => [node.id, namespacedNodeId(project.id, node)]));
      const diagnostics = parsed.diagnostics.map((item) => ({ ...item, relatedNodeIds: item.relatedNodeIds?.map((id) => idMap.get(id) ?? id) }));
      project.diagnostics = diagnostics;
      // Creation owns this draft before close. Retain it on save failure so close
      // can retry it, rather than discarding the already accepted form contents.
      saveQueue.stage(project, permit); await saveQueue.flush(project.id); replaceSummary(project); check(); openProject(project, diagnostics); pendingProjectId.current = undefined; onCreated?.();
    } finally { setCreating(false); }
  });
  return <section className="welcome-panel">
    <header className="welcome-copy">
      <div>
        <h1>新建攻略项目</h1>
        <p>输入项目名称并粘贴或拖入纯文本攻略。所有数据仅保存在本机。</p>
      </div>
      <button
        type="button"
        className={`ghost-button guide-help-toggle ${guideHelpOpen ? 'active' : ''}`}
        aria-expanded={guideHelpOpen}
        onClick={() => setGuideHelpOpen((open) => !open)}
      >
        <BookText size={14}/><span>格式速查</span>{guideHelpOpen ? <ChevronUp size={14}/> : <ChevronDown size={14}/>}
      </button>
    </header>

    {guideHelpOpen && <div className="format-cheatsheet" role="region" aria-label="推荐攻略格式速查">
      <div className="cheatsheet-grid">
        <div><code># 第一章 / 路线名</code><span>识别为章节标题</span></div>
        <div><code>SAVE 1</code> / <code>LOAD 1</code><span>自动配对存档与读档分支</span></div>
        <div><code>1. 选项甲</code> / <code>- 选项乙</code><span>识别为选择分支组</span></div>
        <div><code>TRUE END</code> / <code>GOOD END</code> / <code>BAD END</code><span>识别为结局节点并区分类型</span></div>
      </div>
    </div>}

    <form onSubmit={(event) => { event.preventDefault(); void create(event.currentTarget).catch((error: unknown) => reportError(error, '创建失败')); }}>
      <label>项目名称<input ref={titleInput} name="title" placeholder="例如：星灯町全路线" autoFocus onChange={(event) => { setFormError(undefined); setHasTitle(event.target.value.trim().length > 0); }}/></label>
      <div
        className={`source-field${dragging ? ' dragging' : ''}`}
        onDragOver={(event) => { event.preventDefault(); if (!dragging) setDragging(true); }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files?.[0];
          void loadTextFile(file).catch((error: unknown) => reportError(error, 'TXT 文件读取失败'));
        }}
      >
        <div className="source-field-header">
          <label htmlFor="guide-source">攻略原文</label>
          <div className="source-field-actions">
            <button type="button" className="text-upload" onClick={fillDemo}><Sparkles size={14}/>填入示例</button>
            <button type="button" className="text-upload" onClick={() => fileInput.current?.click()}><FileUp size={15}/>上传 TXT</button>
          </div>
        </div>
        <input ref={fileInput} hidden type="file" accept="text/plain,.txt" aria-label="上传 TXT 文件" onChange={(event) => { const file = event.target.files?.[0]; event.currentTarget.value = ''; void loadTextFile(file).catch((error: unknown) => reportError(error, 'TXT 文件读取失败')); }}/>
        <div className="source-drop-wrap">
          <textarea ref={sourceInput} id="guide-source" name="source" rows={13} placeholder="在这里粘贴纯文本攻略…" onChange={(event) => { setFormError(undefined); setHasSource(event.target.value.trim().length > 0); }}/>
          {dragging && <div className="source-drop-overlay" aria-hidden>松开鼠标以载入 TXT 攻略文件</div>}
        </div>
        {sourceFileName && <small className="source-file-name" title={sourceFileName}>已载入：{sourceFileName}</small>}
      </div>
      {formError && <div role="alert" className="form-error"><CircleAlert size={15} aria-hidden/><span>{formError}</span><button type="button" className="icon-button" aria-label="关闭表单提示" onClick={() => setFormError(undefined)}><X size={14}/></button></div>}
      <div className="welcome-actions"><button type="submit" disabled={creating} className={`primary${canSubmit ? '' : ' is-inactive'}`}>{creating ? '创建中…' : '创建项目'}</button></div>
    </form>
  </section>;
}
