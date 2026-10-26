import type { GalNaviProject } from '../domain/model';
import { projectRepository, type ProjectRepository } from './repository';
import { writeBarrier, type WritePermit } from './writeBarrier';

export type SaveStatus = 'modified' | 'waiting' | 'saving' | 'failed' | 'saved';
type Entry = { project: GalNaviProject; revision: number; saved: number; status: SaveStatus; error?: string; timer?: ReturnType<typeof setTimeout>; running?: Promise<void>; deleted?: boolean; waiters?: { revision: number; resolve: () => void; reject: (error: Error) => void }[] };

/** One writer per project. Latest drafts remain authoritative until persisted. */
export class SaveQueue {
  private entries = new Map<string, Entry>();
  private listeners = new Set<(id: string) => void>();
  constructor(private repository: ProjectRepository, private delay = 350) {}
  subscribe(listener: (id: string) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private emit(id: string) { this.listeners.forEach((listener) => listener(id)); }
  state(id: string) { return this.entries.get(id); }
  latest(id: string) { return this.entries.get(id)?.project; }
  seed(project: GalNaviProject) {
    writeBarrier.assertWritable();
    if (!this.entries.has(project.id)) this.entries.set(project.id, { project, revision: 0, saved: 0, status: 'saved' });
    return this.entries.get(project.id)!.project;
  }
  stage(project: GalNaviProject, permit?: WritePermit) {
    writeBarrier.assertWritable(permit);
    const entry = this.entries.get(project.id) ?? { project, revision: 0, saved: 0, status: 'saved' as SaveStatus };
    if (entry.deleted) throw new Error('项目已删除');
    clearTimeout(entry.timer);
    entry.project = project; entry.revision++; entry.status = 'modified'; entry.error = undefined;
    this.entries.set(project.id, entry); this.emit(project.id);
    entry.status = entry.running ? 'saving' : 'waiting'; this.emit(project.id);
    entry.timer = setTimeout(() => { void this.flush(project.id).catch(() => undefined); }, this.delay);
  }
  whenSaved(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry || entry.deleted) return Promise.reject(new Error('项目已删除'));
    if (entry.saved === entry.revision) return Promise.resolve();
    if (entry.status === 'failed') return Promise.reject(new Error(entry.error));
    return new Promise((resolve, reject) => { (entry.waiters ??= []).push({ revision: entry.revision, resolve, reject }); });
  }
  async flush(id: string): Promise<void> {
    const entry = this.entries.get(id); if (!entry || entry.deleted) return;
    clearTimeout(entry.timer);
    if (entry.running) { await entry.running; return this.flush(id); }
    if (entry.saved === entry.revision) return;
    const revision = entry.revision; const project = entry.project;
    entry.status = 'saving'; entry.error = undefined; this.emit(id);
    entry.running = this.repository.save(project).then(() => {
      entry.saved = revision;
      entry.status = entry.revision === revision ? 'saved' : 'waiting';
      entry.waiters = entry.waiters?.filter((waiter) => { if (waiter.revision > revision) return true; waiter.resolve(); return false; });
    }, (error: unknown) => {
      entry.status = 'failed'; entry.error = error instanceof Error ? error.message : '本地存储不可用';
      entry.waiters?.forEach((waiter) => waiter.reject(new Error(entry.error))); entry.waiters = [];
      throw error;
    }).finally(() => { entry.running = undefined; this.emit(id); });
    await entry.running;
    if (entry.revision !== revision) await this.flush(id);
  }
  async flushAll() {
    const results = await Promise.allSettled([...this.entries.keys()].map((id) => this.flush(id)));
    const failure = results.find((result) => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
  }
  async remove(id: string) {
    return writeBarrier.run(async () => {
    const entry = this.entries.get(id);
    if (entry) { entry.deleted = true; clearTimeout(entry.timer); entry.waiters?.forEach((waiter) => waiter.reject(new Error('项目已删除'))); entry.waiters = []; await entry.running?.catch(() => undefined); }
    try { await this.repository.delete(id); this.entries.delete(id); }
    catch (error) { if (entry) { entry.deleted = false; entry.status = 'failed'; entry.error = '删除失败，请重试保存或删除'; this.emit(id); } throw error; }
    });
  }
  async replace(project: GalNaviProject) {
    return writeBarrier.run(async () => {
    await this.flush(project.id);
    await this.repository.backup(project.id, 'replacement');
    await this.repository.save(project);
    this.entries.set(project.id, { project, revision: 0, saved: 0, status: 'saved' }); this.emit(project.id);
    });
  }
  /** Transaction result is published only after durable save. Callers lock edits. */
  async transaction(project: GalNaviProject) {
    return writeBarrier.run(async () => {
    await this.flush(project.id);
    await this.repository.save(project);
    this.entries.set(project.id, { project, revision: 0, saved: 0, status: 'saved' }); this.emit(project.id);
    });
  }
  get hasPendingWrites() { return [...this.entries.values()].some((entry) => entry.running || (!entry.deleted && entry.saved !== entry.revision)); }
  async waitForRunning() { await Promise.allSettled([...this.entries.values()].flatMap((entry) => entry.running ? [entry.running] : [])); }
  cancelPendingTimers() { for (const entry of this.entries.values()) clearTimeout(entry.timer); }
  release(id: string) { const entry = this.entries.get(id); if (entry?.status === 'saved') this.entries.delete(id); }
}

export const saveQueue = new SaveQueue(projectRepository);
