import { CircleCheck, Download, Info, LoaderCircle, Moon, PanelLeft, PanelTop, Pencil, Pin, PinOff, Play, Sun, TriangleAlert, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import logoUrl from '../assets/galnavi-logo.svg';
import { desktopPlatform } from '../platform/desktop';
import { exportProjectToFile, importProjectFromFile } from '../platform/files';
import { projectRepository } from '../storage/repository';
import { useProjectListStore } from '../stores/projectListStore';
import { useUiStore } from '../stores/uiStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { ExportDialog } from './ExportDialog';
import { AboutDialog } from './AboutDialog';
import { Modal } from './Modal';
import { WindowChrome, useWindowControls } from './WindowChrome';
import { saveQueue } from '../storage/saveQueue';
import { copyProject } from '../storage/serialization';
import { writeBarrier } from '../storage/writeBarrier';
import type { GalNaviProject } from '../domain/model';

export function TopBar() {
  useWorkspaceStore(useShallow((state) => ({ projectId: state.project?.id, title: state.project?.title, saving: state.saving, saveError: state.saveError, saveStatus: state.saveStatus, rebuilding: state.rebuilding })));
  const store = useWorkspaceStore.getState();
  const { graphMode, alwaysOnTop, theme, sidebarDrawerOpen } = useUiStore(useShallow((state) => ({
    graphMode: state.graphMode,
    alwaysOnTop: state.alwaysOnTop,
    theme: state.theme,
    sidebarDrawerOpen: state.sidebarDrawerOpen,
  })));
  const ui = useUiStore.getState();
  const input = useRef<HTMLInputElement>(null); const replaceSummary = useProjectListStore((state) => state.replaceSummary);
  const windowControls = useWindowControls();
  const [exportDialogOpen, setExportDialogOpen] = useState(false); const [exporting, setExporting] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false); const [pendingImport, setPendingImport] = useState<GalNaviProject>(); const [replaceConfirm, setReplaceConfirm] = useState(false); const [importing, setImporting] = useState(false);
  const installImport = async (project: GalNaviProject, replace = false) => {
    if (importing || useWorkspaceStore.getState().rebuilding || writeBarrier.closing) return;
    setImporting(true); useWorkspaceStore.setState({ rebuilding: true });
    try { await writeBarrier.run(async () => { await saveQueue.flushAll(); if (replace) await saveQueue.replace(project); else await saveQueue.transaction(project); replaceSummary(project); store.open(project); setPendingImport(undefined); setReplaceConfirm(false); ui.setNotice(replace ? `已替换项目“${project.title}”` : `已导入项目“${project.title}”`, 'success'); }); }
    catch (error) { ui.setError(error instanceof Error ? error.message : '导入失败，原项目已保留'); }
    finally { setImporting(false); useWorkspaceStore.setState({ rebuilding: false }); }
  };
  const importFile = async (file?: File) => { try {
    const check = writeBarrier.ticket(); const project = await importProjectFromFile(file); check(); if (!project) return;
    const entries = await projectRepository.list(); check();
    if (saveQueue.latest(project.id) || entries.some((item) => item.id === project.id)) { setPendingImport(project); setReplaceConfirm(false); }
    else await installImport(project);
  } catch (error) { ui.setError(error instanceof Error ? error.message : '导入失败'); } };
  useEffect(() => { void desktopPlatform.getWindowState().then((state) => ui.setAlwaysOnTop(state.alwaysOnTop ?? false)).catch(() => undefined); }, []);
  const togglePin = async () => { try { await writeBarrier.run(async () => {
    const state = await desktopPlatform.getWindowState(); const next = !(state.alwaysOnTop ?? ui.alwaysOnTop);
    await desktopPlatform.setAlwaysOnTop(next);
    const confirmed = await desktopPlatform.getWindowState();
    if ((confirmed.alwaysOnTop ?? next) !== next) throw new Error('窗口未确认置顶状态');
    ui.setAlwaysOnTop(next); });
  } catch (error) { ui.setError(`窗口置顶失败：${error instanceof Error ? error.message : '权限未配置'}`); } };
  const enterMini = async () => { try { await writeBarrier.run(async () => { const check = writeBarrier.ticket(); await desktopPlatform.enterMiniMode(); check(); ui.setMiniMode(true); }); } catch (error) { ui.setError(`无法进入精简模式：${error instanceof Error ? error.message : '窗口权限不可用'}`); } };
  const exportProject = async (includeProgress: boolean) => {
    const current = useWorkspaceStore.getState().project;
    if (!current || exporting) return;
    setExporting(true);
    try { await writeBarrier.run(() => exportProjectToFile(current, { includeProgress })); setExportDialogOpen(false); ui.setNotice('项目导出已完成', 'success'); }
    catch (error) { ui.setError(error instanceof Error ? error.message : '导出失败'); }
    finally { setExporting(false); }
  };
  const SaveIcon = store.saving ? LoaderCircle : store.saveError ? TriangleAlert : CircleCheck;
  const startDrag = (event: React.MouseEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement | null)?.closest('button, input, a, select, textarea')) return;
    windowControls.run(() => desktopPlatform.startDragging(), '拖动窗口');
  };
  const toggleMaximizeOnDoubleClick = (event: React.MouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement | null)?.closest('button, input, a, select, textarea')) return;
    windowControls.run(windowControls.toggleWindowSize, '切换窗口大小');
  };
  return <header className="topbar" data-tauri-drag-region onMouseDown={startDrag} onDoubleClick={toggleMaximizeOnDoubleClick}>
    <div className="topbar-left" data-tauri-drag-region>
      <button
        className={`ghost-button icon-button sidebar-drawer-toggle ${sidebarDrawerOpen ? 'active' : ''}`}
        title={sidebarDrawerOpen ? '收起项目栏' : '展开项目栏'}
        aria-label={sidebarDrawerOpen ? '收起项目栏' : '展开项目栏'}
        aria-expanded={sidebarDrawerOpen}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={() => ui.toggleSidebarDrawer()}
      >
        <PanelLeft size={16}/>
      </button>
      <div className="brand" data-tauri-drag-region>
        <span className="brand-mark" aria-hidden><img src={logoUrl} alt=""/></span>
        <strong>GalNavi</strong>
        {store.project && <><span className="breadcrumb-separator" aria-hidden>/</span><em title={store.project.title}>{store.project.title}</em></>}
      </div>
    </div>
    <div className="topbar-right">
      <nav className="topbar-actions" aria-label="应用操作" onMouseDown={(event) => event.stopPropagation()}>
        <input ref={input} hidden type="file" accept="application/json,.json" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void importFile(file); }}/>
        <div className="topbar-tools">
          <button className="ghost-button" title="导入项目" aria-label="导入项目" disabled={store.rebuilding || importing} onClick={() => window.__TAURI_INTERNALS__ ? void importFile() : input.current?.click()}><Upload size={15}/><span className="button-label">导入</span></button>
          <button className="ghost-button" title="导出当前项目" aria-label="导出当前项目" disabled={!store.project} onClick={() => setExportDialogOpen(true)}><Download size={15}/><span className="button-label">导出</span></button>
          <button className={`ghost-button ${alwaysOnTop ? 'active' : ''}`} title="让 GalNavi 窗口始终显示在其他普通窗口上方" aria-label={alwaysOnTop ? '取消窗口置顶' : '窗口置顶'} aria-pressed={alwaysOnTop} onClick={() => void togglePin()}>{alwaysOnTop ? <Pin size={15}/> : <PinOff size={15}/>}<span className="button-label">{alwaysOnTop ? '已置顶' : '置顶'}</span></button>
          <button className="ghost-button" title="进入精简模式" aria-label="进入精简模式" disabled={!store.project} onClick={() => void enterMini()}><PanelTop size={15}/><span className="button-label">精简</span></button>
          <button className="ghost-button" title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'} aria-label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'} onClick={() => ui.toggleTheme()}>{theme === 'dark' ? <Sun size={15}/> : <Moon size={15}/>}</button>
          <button className="ghost-button" title="关于 GalNavi" aria-label="关于 GalNavi" aria-haspopup="dialog" onClick={() => setAboutOpen(true)}><Info size={16}/></button>
        </div>
        {store.project && <span role="status" className={`save-state ${store.saveStatus}`} title={store.saveError ?? '项目变更会自动保存'}><SaveIcon size={13}/><span>{{ modified: '待保存', waiting: '等待保存…', saving: '保存中…', failed: '保存失败', saved: '已保存' }[store.saveStatus]}</span>{store.saveStatus === 'failed' && <button className="save-retry-button" onClick={() => void store.retrySave()}>重试</button>}</span>}
        {store.project && <span className="topbar-mode-switch" aria-label="路线图模式"><button className={graphMode === 'play' ? 'active' : ''} aria-pressed={graphMode === 'play'} title="游玩模式" onClick={() => ui.setGraphMode('play')}><Play size={14}/><span className="mode-label">游玩</span></button><button className={graphMode === 'edit' ? 'active' : ''} aria-pressed={graphMode === 'edit'} title="编辑模式" onClick={() => ui.setGraphMode('edit')}><Pencil size={14}/><span className="mode-label">编辑</span></button></span>}
      </nav>
      <WindowChrome
        maximized={windowControls.maximized}
        onMinimize={() => windowControls.run(() => desktopPlatform.minimize(), '最小化窗口')}
        onToggleMaximize={() => windowControls.run(windowControls.toggleWindowSize, '切换窗口大小')}
        onClose={() => windowControls.run(() => desktopPlatform.close(), '关闭窗口')}
      />
    </div>
    {exportDialogOpen && store.project && <ExportDialog exporting={exporting} onClose={() => setExportDialogOpen(false)} onExport={(includeProgress) => void exportProject(includeProgress)}/>}
    {aboutOpen && <AboutDialog onClose={() => setAboutOpen(false)}/>}
    {pendingImport && <Modal title={replaceConfirm ? '确认替换现有项目' : '项目 ID 冲突'} busy={importing} onClose={() => setPendingImport(undefined)}><p>{replaceConfirm ? '替换会覆盖本机项目、人工修改和进度。继续前将创建独立的可恢复备份。' : '本机已存在相同 ID 的项目。建议导入为副本，避免旧备份覆盖当前进度。'}</p><div className="dialog-actions"><button disabled={importing} data-initial-focus={replaceConfirm || undefined} onClick={() => setPendingImport(undefined)}>取消</button>{replaceConfirm ? <button disabled={importing} className="danger" onClick={() => void installImport(pendingImport, true)}>确认替换现有项目</button> : <><button disabled={importing} data-initial-focus className="primary" onClick={() => void installImport(copyProject(pendingImport))}>导入为副本</button><button disabled={importing} onClick={() => setReplaceConfirm(true)}>替换现有项目</button></>}</div></Modal>}
  </header>;
}
