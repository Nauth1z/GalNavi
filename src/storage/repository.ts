import { invokeStorage as invoke } from './native';
import type { GalNaviProject } from '../domain/model';
import { exportProjectJson, importProjectJson, projectReadNotice } from './serialization';
import { CURRENT_DISK_SCHEMA_VERSION } from './projectCodec';

export interface ProjectRepository {
  list(): Promise<ProjectSummary[]>;
  get(id: string): Promise<GalNaviProject | undefined>;
  save(project: GalNaviProject): Promise<void>;
  delete(id: string): Promise<void>;
  backup(id: string, reason: 'migration' | 'replacement'): Promise<void>;
}

export interface ProjectSummary { id: string; title: string; updatedAt: number; nodeCount: number; error?: string; notice?: string }
export const summarize = (project: GalNaviProject): ProjectSummary => ({ id: project.id, title: project.title, updatedAt: project.updatedAt, nodeCount: project.guide.nodes.length });

const key = (id: string) => `galnavi.project.${id}`;
export class BrowserProjectRepository implements ProjectRepository {
  async list(): Promise<ProjectSummary[]> {
    const projects: ProjectSummary[] = [];
    const ids = new Set(Object.keys(localStorage).filter((key) => key.startsWith('galnavi.project.')).map((key) => key.slice('galnavi.project.'.length).replace(/\.bak$/, '')));
    for (const id of ids) {
      try {
        const value = localStorage.getItem(key(id)); const backup = localStorage.getItem(`${key(id)}.bak`);
        let project: GalNaviProject; let recovered = false;
        try { if (value === null) throw new Error('正式文件缺失'); project = importProjectJson(value); if (project.id !== id) throw new Error('项目 ID 与文件不匹配'); }
        catch (error) { if ((value && isFuture(value)) || !backup) throw error; project = importProjectJson(backup); if (project.id !== id) throw new Error('备份项目 ID 与文件不匹配'); recovered = true; }
        projects.push({ ...summarize(project), notice: [recovered ? '正式文件不可读；打开时将从有效备份恢复' : undefined, projectReadNotice(project) ? '旧版进度含失效引用；打开时将备份并修复受影响会话' : undefined].filter(Boolean).join('；') || undefined });
      }
      catch (error) { projects.push({ id, title: id, updatedAt: 0, nodeCount: 0, error: error instanceof Error ? error.message : '读取失败' }); }
    }
    return projects.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  async get(id: string) {
    const value = localStorage.getItem(key(id)); const backup = localStorage.getItem(`${key(id)}.bak`);
    let selected = value;
    let project: GalNaviProject;
    try { if (value === null) { if (backup !== null) throw new Error('正式文件缺失'); return undefined; } project = importProjectJson(value); if (project.id !== id) throw new Error('项目 ID 与文件不匹配'); }
    catch (error) {
      // Future versions must never be rolled back to an older backup.
      if (value && isFuture(value)) throw error;
      if (!backup) throw error;
      project = importProjectJson(backup);
      if (project.id !== id) throw new Error('备份项目 ID 与文件不匹配');
      localStorage.setItem(key(id), backup);
      selected = backup;
      storageNotices.set(id, '已从验证有效的备份恢复项目');
    }
    const original = selected!;
    if (JSON.parse(original).schemaVersion < CURRENT_DISK_SCHEMA_VERSION) {
      await this.backup(id, 'migration');
      await this.save(project);
      storageNotices.set(id, migrationNotice(project, selected !== value));
    }
    return project;
  }
  async save(project: GalNaviProject) {
    const contents = exportProjectJson(project); const previous = localStorage.getItem(key(project.id));
    if (previous) { if (isFuture(previous)) throw new Error('需要较新版本，禁止覆盖'); let valid = false; try { valid = importProjectJson(previous).id === project.id; } catch { /* keep existing good backup */ } if (valid) localStorage.setItem(`${key(project.id)}.bak`, previous); }
    localStorage.setItem(key(project.id), contents);
  }
  async backup(id: string, reason: 'migration' | 'replacement') { const value = localStorage.getItem(key(id)); if (value) { importProjectJson(value); localStorage.setItem(`galnavi.backup.${id}.${reason}.${crypto.randomUUID()}`, value); } }
  async delete(id: string) { for (const item of [key(id), `${key(id)}.bak`]) localStorage.removeItem(item); for (const item of Object.keys(localStorage)) if (item.startsWith(`galnavi.backup.${id}.`)) localStorage.removeItem(item); }
}

export class TauriProjectRepository implements ProjectRepository {
  async list(): Promise<ProjectSummary[]> {
    return invoke<ProjectSummary[]>('list_projects');
  }
  async get(id: string) {
    const result = await invoke<{ contents: string; recovered: boolean } | null>('read_project', { projectId: id });
    if (!result) return undefined;
    const project = importProjectJson(result.contents);
    if (result.recovered) storageNotices.set(id, '已从验证有效的备份恢复项目');
    if (JSON.parse(result.contents).schemaVersion < CURRENT_DISK_SCHEMA_VERSION) { await this.backup(id, 'migration'); await this.save(project); storageNotices.set(id, migrationNotice(project, result.recovered)); }
    return project;
  }
  async save(project: GalNaviProject) { await invoke('save_project', { projectId: project.id, contents: exportProjectJson(project) }); }
  async delete(id: string) { await invoke('delete_project', { projectId: id }); }
  async backup(id: string, reason: 'migration' | 'replacement') { await invoke('backup_project', { projectId: id, reason }); }
}

export const storageNotices = new Map<string, string>();
const isFuture = (value: string) => { try { return JSON.parse(value).schemaVersion > CURRENT_DISK_SCHEMA_VERSION; } catch { return false; } };
const migrationNotice = (project: GalNaviProject, recovered: boolean) => `${recovered ? '已从备份恢复并迁移旧项目' : '已迁移旧项目'}至存储格式 3；原件已独立备份${project.source.parsedRawText === null ? '，可直接查看历史位置，原文与图的关联未经确认' : ''}${projectReadNotice(project) ? `；${projectReadNotice(project)}` : ''}`;

export const projectRepository: ProjectRepository = window.__TAURI_INTERNALS__ ? new TauriProjectRepository() : new BrowserProjectRepository();
