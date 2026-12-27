import { BookOpen, FilePlus2, Pencil, Trash2, X } from 'lucide-react';
import { memo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Modal } from '../../components/Modal';
import { projectRepository, storageNotices } from '../../storage/repository';
import { useProjectListStore } from '../../stores/projectListStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { saveQueue } from '../../storage/saveQueue';
import { writeBarrier } from '../../storage/writeBarrier';
import { useUiStore } from '../../stores/uiStore';

export const ProjectSidebar = memo(function ProjectSidebar({
  visible,
  drawerOpen = false,
  onCloseDrawer,
  onNew,
}: {
  visible: boolean;
  drawerOpen?: boolean;
  onCloseDrawer?: () => void;
  onNew: () => void;
}) {
  const { projects, loading, removeSummary } = useProjectListStore(useShallow((state) => ({
    projects: state.projects,
    loading: state.loading,
    removeSummary: state.removeSummary,
  })));
  const activeProjectId = useWorkspaceStore((state) => state.project?.id);
  const openRequest = useRef(0);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string }>();
  const [renameTarget, setRenameTarget] = useState<{ id: string; title: string }>();
  const [renameDraft, setRenameDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const confirmDelete = async () => {
    if (!deleteTarget || busy || writeBarrier.closing) return;
    if (useWorkspaceStore.getState().rebuilding) return;
    setBusy(true);
    try {
      await saveQueue.remove(deleteTarget.id);
      removeSummary(deleteTarget.id);
      if (useWorkspaceStore.getState().project?.id === deleteTarget.id) useWorkspaceStore.getState().close();
      useUiStore.getState().setNotice(`已删除项目“${deleteTarget.title}”`, 'success');
      setDeleteTarget(undefined);
    } catch (error) {
      useUiStore.getState().setError(error instanceof Error ? error.message : '删除失败');
    } finally {
      setBusy(false);
    }
  };

  const openProject = async (id: string) => {
    const request = ++openRequest.current;
    try {
      if (useWorkspaceStore.getState().rebuilding) return;
      const check = writeBarrier.ticket(); const old = useWorkspaceStore.getState().project;
      if (old) await saveQueue.flush(old.id);
      check(); const project = saveQueue.latest(id) ?? await writeBarrier.run(() => projectRepository.get(id)); check();
      if (request !== openRequest.current || useWorkspaceStore.getState().rebuilding) return;
      if (!project) throw new Error('项目不存在');
      useWorkspaceStore.getState().open(project);
      onCloseDrawer?.();
      const notice = storageNotices.get(id);
      if (notice) { useUiStore.getState().setNotice(notice, 'warning'); storageNotices.delete(id); }
    } catch (error) { useUiStore.getState().setError(error instanceof Error ? error.message : '打开项目失败'); }
  };

  const confirmRename = async () => {
    const trimmed = renameDraft.trim();
    if (!renameTarget || !trimmed || busy || writeBarrier.closing) return;
    if (useWorkspaceStore.getState().rebuilding) return;
    setBusy(true);
    try {
      if (useWorkspaceStore.getState().project?.id === renameTarget.id) {
        await useWorkspaceStore.getState().rename(trimmed);
      } else {
        const check = writeBarrier.ticket();
        const old = useWorkspaceStore.getState().project;
        if (old) await saveQueue.flush(old.id);
        check();
        const project = saveQueue.latest(renameTarget.id) ?? await writeBarrier.run(() => projectRepository.get(renameTarget.id));
        check();
        if (!project) throw new Error('项目不存在');
        useWorkspaceStore.getState().open(project);
        await useWorkspaceStore.getState().rename(trimmed);
      }
      useUiStore.getState().setNotice(`已重命名为“${trimmed}”`, 'success');
      setRenameTarget(undefined);
    } catch (error) {
      useUiStore.getState().setError(error instanceof Error ? error.message : '重命名失败');
    } finally {
      setBusy(false);
    }
  };

  const startRename = (id: string, title: string) => {
    setRenameTarget({ id, title });
    setRenameDraft(title);
  };

  return <aside
    className={`project-sidebar${visible ? '' : ' mode-hidden'}${drawerOpen ? ' drawer-open' : ''}`}
    aria-label="项目栏"
    aria-hidden={!visible}
    inert={!visible}
  >
    <div className="sidebar-title">
      <span><BookOpen size={17}/>项目</span>
      <div className="sidebar-title-actions">
        <button className="icon-button" onClick={onNew} title="新建项目" aria-label="新建项目"><FilePlus2 size={16}/></button>
        {drawerOpen && <button className="icon-button drawer-close-button" onClick={onCloseDrawer} title="收起项目栏" aria-label="关闭项目栏抽屉"><X size={16}/></button>}
      </div>
    </div>
    <div className="project-list">
      {loading && <p className="muted">正在读取本机项目…</p>}
      {!loading && projects.length === 0 && <p className="muted">尚无项目</p>}
      {projects.map((project) => <div key={project.id} className={`project-item ${activeProjectId === project.id ? 'active' : ''}`}>
        <button className="project-open" title={project.error ?? project.notice ?? project.title} onClick={() => void openProject(project.id)}><strong>{project.title}</strong><small>{project.error ? project.error : `${project.nodeCount} 个节点`}</small>{project.notice && <small>{project.notice}</small>}</button>
        <button className="icon-button project-action" disabled={busy || Boolean(project.error)} title={`重命名 ${project.title}`} aria-label={`重命名 ${project.title}`} onClick={() => startRename(project.id, project.title)}><Pencil size={14}/></button>
        <button className="icon-button danger project-action" disabled={busy} title={`删除 ${project.title}`} aria-label={`删除 ${project.title}`} onClick={() => setDeleteTarget({ id: project.id, title: project.title })}><Trash2 size={14}/></button>
      </div>)}
    </div>
    {deleteTarget && <Modal title="删除项目" busy={busy} onClose={() => setDeleteTarget(undefined)}>
      <p>确定删除“{deleteTarget.title}”吗？本机项目文件及备份会一并删除，此操作无法在应用内撤销。</p>
      <div className="dialog-actions">
        <button data-initial-focus disabled={busy} onClick={() => setDeleteTarget(undefined)}>取消</button>
        <button className="danger-solid" disabled={busy} onClick={() => void confirmDelete()}>{busy ? '删除中…' : '确认删除'}</button>
      </div>
    </Modal>}
    {renameTarget && <Modal title="重命名项目" busy={busy} onClose={() => setRenameTarget(undefined)}>
      <form className="modal-form" onSubmit={(event) => { event.preventDefault(); void confirmRename(); }}>
        <label>
          项目名称
          <input
            data-initial-focus
            value={renameDraft}
            disabled={busy}
            onChange={(event) => setRenameDraft(event.target.value)}
            onFocus={(event) => event.currentTarget.select()}
          />
        </label>
        <div className="dialog-actions">
          <button type="button" disabled={busy} onClick={() => setRenameTarget(undefined)}>取消</button>
          <button type="submit" className="primary" disabled={busy || !renameDraft.trim()}>{busy ? '保存中…' : '保存名称'}</button>
        </div>
      </form>
    </Modal>}
  </aside>;
});
