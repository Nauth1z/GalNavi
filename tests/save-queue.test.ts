import { describe, expect, it, vi } from 'vitest';
import { SaveQueue } from '../src/storage/saveQueue';
import { createProject } from '../src/domain/project';
import { parseGuide } from '../src/parser';
import type { ProjectRepository } from '../src/storage/repository';
import type { GalNaviProject } from '../src/domain/model';

const project = () => createProject('保存测试', '开始', parseGuide('开始').graph);
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>((r) => { resolve = r; }); return { promise, resolve }; };
const repository = () => ({ list: vi.fn(async () => []), get: vi.fn(), save: vi.fn(async (_project: GalNaviProject): Promise<void> => {}), delete: vi.fn(async (_id: string): Promise<void> => {}), backup: vi.fn(async (_id: string, _reason: 'migration' | 'replacement'): Promise<void> => {}) } satisfies ProjectRepository);

describe('ordered project save queue', () => {
  it('continuous inputs share a single trailing save and resolve all revision waiters', async () => {
    vi.useFakeTimers();
    try {
      const repo = repository(); const queue = new SaveQueue(repo); const p = project();
      queue.stage(p); const first = queue.whenSaved(p.id);
      await vi.advanceTimersByTimeAsync(200); queue.stage({ ...p, title: '连续输入' }); const second = queue.whenSaved(p.id);
      await vi.advanceTimersByTimeAsync(200); expect(repo.save).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(150); await Promise.all([first, second]); expect(repo.save).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it('coalesces drafts, orders writes and does not mark a newer revision saved early', async () => {
    const repo = repository(); const first = deferred(); repo.save.mockImplementationOnce(() => first.promise);
    const queue = new SaveQueue(repo, 60000); const p = project();
    queue.stage(p); const saving = queue.flush(p.id);
    queue.stage({ ...p, title: '最新名称' });
    expect(queue.latest(p.id)?.title).toBe('最新名称'); expect(repo.save).toHaveBeenCalledTimes(1);
    first.resolve(); await saving;
    expect(repo.save).toHaveBeenCalledTimes(2); expect(repo.save.mock.calls[1]?.[0].title).toBe('最新名称');
    expect(queue.state(p.id)?.status).toBe('saved');
  });
  it('retains failed edits and allows explicit retry', async () => {
    const repo = repository(); repo.save.mockRejectedValueOnce(new Error('磁盘不可写'));
    const queue = new SaveQueue(repo, 60000); const p = project(); queue.stage(p);
    await expect(queue.flush(p.id)).rejects.toThrow('磁盘不可写');
    expect(queue.state(p.id)).toMatchObject({ project: p, status: 'failed', error: '磁盘不可写' });
    await queue.flush(p.id); expect(queue.state(p.id)?.status).toBe('saved');
  });
  it('keeps other projects independent and flushes all pending projects before closing', async () => {
    const repo = repository(); const queue = new SaveQueue(repo, 60000); const a = project(); const b = project();
    queue.stage(a); queue.stage(b); await queue.flushAll();
    expect(repo.save).toHaveBeenCalledTimes(2); expect(queue.state(a.id)?.status).toBe('saved'); expect(queue.state(b.id)?.status).toBe('saved');
  });
  it('waits for in-flight saves before deletion and cancels queued drafts', async () => {
    const repo = repository(); const first = deferred(); repo.save.mockImplementationOnce(() => first.promise);
    const queue = new SaveQueue(repo, 60000); const p = project(); queue.stage(p); const saving = queue.flush(p.id);
    queue.stage({ ...p, title: '删除前草稿' }); const deleting = queue.remove(p.id);
    expect(repo.delete).not.toHaveBeenCalled(); first.resolve(); await Promise.all([saving, deleting]);
    expect(repo.delete).toHaveBeenCalledWith(p.id); expect(repo.save).toHaveBeenCalledTimes(1); expect(queue.latest(p.id)).toBeUndefined();
  });
  it('backs up replacements after draining older writes', async () => {
    const repo = repository(); const queue = new SaveQueue(repo, 60000); const p = project(); queue.stage(p);
    await queue.replace({ ...p, title: '导入的旧备份' });
    expect(repo.backup).toHaveBeenCalledWith(p.id, 'replacement');
    expect(repo.backup.mock.invocationCallOrder[0]).toBeGreaterThan(repo.save.mock.invocationCallOrder[0]!);
    expect(queue.latest(p.id)?.title).toBe('导入的旧备份');
  });
});
