import { BookOpen, FilePlus2, Pencil, Trash2 } from 'lucide-react';
import { useRef } from 'react';
import { projectRepository } from '../../storage/repository';
import { useProjectListStore } from '../../stores/projectListStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { saveQueue } from '../../storage/saveQueue';
import { storageNotices } from '../../storage/repository';
import { writeBarrier } from '../../storage/writeBarrier';
import { useUiStore } from '../../stores/uiStore';

export function ProjectSidebar({ visible, onNew }: { visible: boolean; onNew: () => void }) {
  const { projects, loading, removeSummary } = useProjectListStore();
  const workspace = useWorkspaceStore();
  const openRequest = useRef(0);
  const remove = async (id: string, title: string) => {
    if (writeBarrier.closing) return;
    if (!confirm(`确定删除“${title}”吗？本机项目文件及备份会一并删除，此操作无法在应用内撤销。`)) return;
    if (useWorkspaceStore.getState().rebuilding) return;
    try { await saveQueue.remove(id); removeSummary(id); if (useWorkspaceStore.getState().project?.id === id) workspace.close(); } catch (error) { useUiStore.getState().setError(error instanceof Error ? error.message : '删除失败'); }
  };
  const openProject = async (id: string, rename = false) => {
    const request = ++openRequest.current;
    try {
      if (useWorkspaceStore.getState().rebuilding) return;
      const check = writeBarrier.ticket(); const old = useWorkspaceStore.getState().project;
      if (old) await saveQueue.flush(old.id);
      check(); const project = saveQueue.latest(id) ?? await writeBarrier.run(() => projectRepository.get(id)); check();
      if (request !== openRequest.current || useWorkspaceStore.getState().rebuilding) return;
      if (!project) throw new Error('项目不存在');
      if (rename) { const title = prompt('项目名称', project.title); if (!title?.trim()) return; workspace.open(project); await useWorkspaceStore.getState().rename(title); }
      else workspace.open(project);
      const notice = storageNotices.get(id); if (notice) { useUiStore.getState().setError(notice); storageNotices.delete(id); }
    } catch (error) { useUiStore.getState().setError(error instanceof Error ? error.message : '打开项目失败'); }
  };
  return <aside className={`project-sidebar${visible ? '' : ' mode-hidden'}`} aria-label="项目栏" aria-hidden={!visible} inert={!visible}>
    <div className="sidebar-title"><span><BookOpen size={18}/>项目</span><button className="icon-button" onClick={onNew} title="新建项目" aria-label="新建项目"><FilePlus2 size={17}/></button></div>
    <div className="project-list">
      {loading && <p className="muted">正在读取本机项目…</p>}
      {!loading && projects.length === 0 && <p className="muted">尚无项目</p>}
      {projects.map((project) => <div key={project.id} className={`project-item ${workspace.project?.id === project.id ? 'active' : ''}`}>
        <button className="project-open" title={project.error ?? project.notice ?? project.title} onClick={() => void openProject(project.id)}><strong>{project.title}</strong><small>{project.error ? project.error : `${project.nodeCount} 个节点`}</small>{project.notice && <small>{project.notice}</small>}</button>
        <button className="icon-button project-action" disabled={Boolean(project.error)} title={`重命名 ${project.title}`} aria-label={`重命名 ${project.title}`} onClick={() => void openProject(project.id, true)}><Pencil size={14}/></button>
        <button className="icon-button danger project-action" title={`删除 ${project.title}`} aria-label={`删除 ${project.title}`} onClick={() => void remove(project.id, project.title)}><Trash2 size={14}/></button>
      </div>)}
    </div>
  </aside>;
}
