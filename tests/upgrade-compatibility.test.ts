import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import healthy from './fixtures/upgrade-020-healthy-schema1.json';
import stale from './fixtures/upgrade-020-stale-progress-schema1.json';
import { BrowserProjectRepository, storageNotices, TauriProjectRepository } from '../src/storage/repository';
import { exportProjectJson, importProjectJson, projectReadNotice } from '../src/storage/serialization';
import { synchronizeSourceContent } from '../src/domain/sourceContent';
import { resolveSourceLine } from '../src/domain/sourceLocations';
import { invoke } from '@tauri-apps/api/core';
import type { PlaySession } from '../src/domain/model';
import { advanceProgress, rollbackProgress } from '../src/domain/progress';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
// No browser quota or real user data: exercise repository policy independently of host storage.
class MemoryStorage {
  getItem(key: string) { return Object.hasOwn(this, key) ? Reflect.get(this, key) as string : null; }
  setItem(key: string, value: string) { Object.defineProperty(this, key, { value, configurable: true, enumerable: true }); }
  removeItem(key: string) { Reflect.deleteProperty(this, key); }
}
const key = `galnavi.project.${stale.id}`;
const json = (value: unknown) => JSON.stringify(value, null, 2);
const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
const migrationBackup = () => Object.keys(localStorage).find((key) => key.includes('.migration.'))!;

describe('historical 0.2.0 upgrade compatibility', () => {
  beforeEach(() => { vi.stubGlobal('localStorage', new MemoryStorage()); storageNotices.clear(); });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.mocked(invoke).mockReset(); });

  it('migrates stale primary and backup without rolling back the graph or valid current progress', async () => {
    const original = json(stale); const backup = json({ ...stale, title: '更旧的备份' });
    localStorage.setItem(key, original); localStorage.setItem(`${key}.bak`, backup);
    const repo = new BrowserProjectRepository();
    expect((await repo.list())[0]?.error).toBeUndefined();
    const project = (await repo.get(stale.id))!;
    expect(project.title).toBe(stale.title); expect(project.guide).toEqual(stale.guide);
    expect(project.source.rawText).toBe(stale.source.rawText);
    expect(project.sessions[0]?.currentNodeId).toBe(stale.sessions[0]?.currentNodeId);
    expect(project.sessions[0]?.visitedNodeIds).toEqual([]);
    expect(project.sessions[0]?.chosenEdgeIds).toEqual([]);
    expect(project.sessions[0]?.history).toEqual([expect.objectContaining({ type: 'start', nodeId: stale.sessions[0]!.currentNodeId })]);
    expect(storageNotices.get(stale.id)).toMatch(/第一周目.*历史/);
    expect(storageNotices.get(stale.id)).not.toContain('从备份恢复');
    expect(localStorage.getItem(migrationBackup())).toBe(original);
    expect(await repo.get(stale.id)).toEqual(project);
    await repo.save(project); expect(await repo.get(stale.id)).toEqual(project);
    expect(localStorage.getItem(migrationBackup())).toBe(original);
  });

  it('repairs a stale backup when the primary is missing or truncated, retaining the selected original', async () => {
    const repo = new BrowserProjectRepository(); const original = json(stale);
    for (const primary of [null, '{']) {
      if (primary === null) localStorage.removeItem(key); else localStorage.setItem(key, primary);
      localStorage.setItem(`${key}.bak`, original);
      const project = (await repo.get(stale.id))!;
      expect(project.guide).toEqual(stale.guide); expect(storageNotices.get(stale.id)).toMatch(/备份.*迁移/);
      expect(() => importProjectJson(exportProjectJson(project))).not.toThrow();
      expect(Object.keys(localStorage).filter((key) => key.includes('.migration.')).some((key) => localStorage.getItem(key) === original)).toBe(true);
    }
  });

  it('preserves the primary and an independent original if migration save fails, then retries safely', async () => {
    const original = json(stale); localStorage.setItem(key, original); localStorage.setItem(`${key}.bak`, original);
    const repo = new BrowserProjectRepository(); const failure = vi.spyOn(repo, 'save').mockRejectedValueOnce(new Error('测试写入失败'));
    await expect(repo.get(stale.id)).rejects.toThrow('测试写入失败');
    expect(localStorage.getItem(key)).toBe(original); expect(localStorage.getItem(`${key}.bak`)).toBe(original);
    expect(localStorage.getItem(migrationBackup())).toBe(original);
    failure.mockRestore(); expect((await repo.get(stale.id))?.schemaVersion).toBe(2);
  });

  it('leaves healthy legacy source, notes, layout, connections and sessions exactly unchanged', async () => {
    localStorage.setItem(key, json(healthy)); const project = (await new BrowserProjectRepository().get(healthy.id))!;
    expect(project.guide).toEqual(healthy.guide); expect(project.sessions).toEqual(healthy.sessions);
    expect(project.activeSessionId).toBe(healthy.activeSessionId);
    expect(project.source).toEqual({ ...healthy.source, parsedRawText: null, historicalRawText: healthy.source.rawText });
  });

  it('keeps valid session data, resets only an unavailable current position and rejects genuine damage/newer data', () => {
    const mixed = structuredClone(stale);
    mixed.sessions.push({ ...healthy.sessions[0]!, id: 'unaffected' }); // Its references need the healthy graph.
    mixed.guide = structuredClone(healthy.guide);
    mixed.sessions[0]!.currentNodeId = 'removed';
    mixed.sessions[0]!.visitedNodeIds = [healthy.guide.nodes[0]!.id, 'removed'];
    const project = importProjectJson(json(mixed));
    expect(project.sessions[1]).toEqual(mixed.sessions[1]);
    expect(project.sessions[0]?.currentNodeId).toBe(healthy.guide.nodes[0]?.id);
    expect(project.sessions[0]?.visitedNodeIds).toEqual([healthy.guide.nodes[0]!.id]);
    const damaged = structuredClone(stale); damaged.guide.edges[0]!.target = 'removed';
    expect(() => importProjectJson(json(damaged))).toThrow();
    const duplicate = structuredClone(stale); duplicate.sessions[0]!.history.push(duplicate.sessions[0]!.history[0]!);
    expect(() => importProjectJson(json(duplicate))).toThrow();
    expect(() => importProjectJson(json({ ...stale, schemaVersion: 2, source: { ...stale.source, parsedRawText: null } }))).toThrow();
    expect(() => importProjectJson(json({ ...stale, schemaVersion: 99 }))).toThrow('较新版本');
  });

  it('prunes only stale aggregate references when history is valid, preserving exact events and valid records', () => {
    const candidate = structuredClone(healthy);
    const session = candidate.sessions[0]! as PlaySession;
    session.visitedNodeIds.push('deleted'); session.chosenEdgeIds.push('deleted-edge');
    session.completedEndingNodeIds.push('deleted-ending');
    const project = importProjectJson(json(candidate));
    expect(project.sessions).toEqual(healthy.sessions);
    expect(projectReadNotice(project)).toContain('清理 3 条');
    expect(projectReadNotice(project)).toContain('保留有效历史和当前位置');
  });

  it('retains valid migrated progress after a new advance and rollback, without crossing the repair boundary', () => {
    const candidate = structuredClone(stale); const session = candidate.sessions[0]! as PlaySession;
    session.visitedNodeIds.push('root-12whfwz'); session.chosenEdgeIds.push('edge-1vy2eiq');
    session.completedEndingNodeIds.push('ending-1v9dt3q');
    const project = importProjectJson(json(candidate)); const repaired = project.sessions[0]!;
    const advanced = advanceProgress(repaired, project.guide, undefined, 4).session;
    const rolled = rollbackProgress(advanced, project.guide, 5);
    expect(rolled.currentNodeId).toBe(repaired.currentNodeId);
    expect(rolled.visitedNodeIds).toEqual(repaired.visitedNodeIds);
    expect(rolled.chosenEdgeIds).toEqual(repaired.chosenEdgeIds);
    expect(rolled.completedEndingNodeIds).toEqual(repaired.completedEndingNodeIds);
    expect(rollbackProgress(rolled, project.guide)).toEqual(rolled);
    expect(importProjectJson(exportProjectJson({ ...project, sessions: [rolled] })).sessions[0]).toEqual(rolled);
  });

  it('retains the schema 1 input limit and the finite schema 2 limit', () => {
    const large = structuredClone(healthy); large.source.rawText = 'x'.repeat(10 * 1024 * 1024);
    expect(() => importProjectJson(json(large))).toThrow('10 MiB');
    expect(() => importProjectJson(' '.repeat(32 * 1024 * 1024 + 1))).toThrow('32 MiB');
  });

  it('strictly validates checkpoint references and shape in schema 2', () => {
    const project = importProjectJson(json(stale)); const event = project.sessions[0]!.history[0]!;
    if (event.type !== 'start' || !event.checkpoint) throw Error('missing migration checkpoint');
    event.checkpoint.visitedNodeIds = ['deleted'];
    expect(() => importProjectJson(json(project))).toThrow('进度引用');
    event.checkpoint.visitedNodeIds = [];
    event.checkpoint.completedEndingNodeIds = [project.guide.nodes[0]!.id];
    expect(() => exportProjectJson(project)).toThrow('检查点结局');
    Reflect.set(event, 'checkpoint', { visitedNodeIds: [] });
    expect(() => importProjectJson(json(project))).toThrow('数据校验');
  });

  it('migrates the historical 8 MiB shape, saves/reopens and synchronizes the first source edit', async () => {
    // Same shape as fa81444's large-schema1.json, generated to avoid an 8 MiB fixture in Git.
    const longText = '# ' + 'x'.repeat(4 * 1024 * 1024);
    const large = structuredClone(healthy);
    large.source.rawText = longText;
    large.guide.nodes = [large.guide.nodes[0]!, { ...large.guide.nodes[1]!, label: longText }];
    large.guide.edges = [large.guide.edges[0]!]; large.sessions = [];
    Reflect.deleteProperty(large, 'activeSessionId');
    const original = json(large); expect(bytes(original)).toBeLessThan(10 * 1024 * 1024);
    localStorage.setItem(key, original); const repo = new BrowserProjectRepository();
    const project = (await repo.get(large.id))!;
    expect(bytes(json(project))).toBeGreaterThan(10 * 1024 * 1024);
    expect(bytes(exportProjectJson(project))).toBeLessThan(bytes(json(project)) / 2);
    expect(await repo.get(large.id)).toEqual(project);
    const node = project.guide.nodes[1]!; const changed = { ...project, source: { ...project.source, rawText: longText + ' edited' } };
    changed.guide = synchronizeSourceContent(project, changed).guide;
    expect(resolveSourceLine(changed, node.source!.startLine)).toBe(1);
    expect(changed.guide.nodes[1]?.label).toBe(longText + ' edited');
    expect(changed.guide.nodes[1]?.kind).toBe(node.kind);
    expect(changed.source.historicalRawText).toBe(longText); expect(changed.source.parsedRawText).toBeNull();
    await repo.save(changed); expect(await repo.get(large.id)).toEqual(changed);
    expect(localStorage.getItem(migrationBackup())).toBe(original);
  }, 20000);

  it('coordinates native read, original backup and migration save, including failure before publication', async () => {
    const original = json(stale); const calls: string[] = [];
    vi.mocked(invoke).mockImplementation(async (command) => {
      calls.push(command);
      if (command === 'read_project') return { contents: original, recovered: false };
      if (command === 'save_project') throw new Error('native write failed');
      return undefined;
    });
    await expect(new TauriProjectRepository().get(stale.id)).rejects.toThrow('native write failed');
    expect(calls).toEqual(['read_project', 'backup_project', 'save_project']);
    expect(storageNotices.get(stale.id)).toBeUndefined();
  });

  it('does not attempt native migration if original preservation fails, then reports repair after a successful retry', async () => {
    const original = json(stale); const calls: string[] = []; let failBackup = true;
    vi.mocked(invoke).mockImplementation(async (command) => {
      calls.push(command);
      if (command === 'read_project') return { contents: original, recovered: false };
      if (command === 'backup_project' && failBackup) throw new Error('原件备份失败');
      return undefined;
    });
    const repo = new TauriProjectRepository(); await expect(repo.get(stale.id)).rejects.toThrow('原件备份失败');
    expect(calls).toEqual(['read_project', 'backup_project']); expect(storageNotices.get(stale.id)).toBeUndefined();
    failBackup = false; const project = (await repo.get(stale.id))!;
    expect(project.guide).toEqual(stale.guide); expect(storageNotices.get(stale.id)).toContain('旧回退历史');
    const saveCall = vi.mocked(invoke).mock.calls.find(([command]) => command === 'save_project')!;
    const contents = (saveCall[1] as { contents: string }).contents;
    expect(importProjectJson(contents)).toEqual(project);
  });
});
