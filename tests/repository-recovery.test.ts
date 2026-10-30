import { beforeEach, describe, expect, it } from 'vitest';
import { BrowserProjectRepository } from '../src/storage/repository';
import { createProject } from '../src/domain/project';
import { parseGuide } from '../src/parser';
import { exportProjectJson, importProjectJson } from '../src/storage/serialization';
import legacyFixture from './fixtures/legacy-project.json';

const fresh = () => createProject('恢复测试', 'SAVE 1\n步骤甲\nLOAD 1\n步骤乙', parseGuide('SAVE 1\n步骤甲\nLOAD 1\n步骤乙').graph);
describe('repository recovery, migrations and structural validation', () => {
  it('uses the same public historical fixture as the Rust recovery tests', () => {
    const project = importProjectJson(JSON.stringify(legacyFixture)); expect(project.guide).toEqual(legacyFixture.guide); expect(project.sessions).toEqual(legacyFixture.sessions); expect(project.source.parsedRawText).toBeNull();
  });
  beforeEach(() => localStorage.clear());
  it.each([1, 2, 3])('recovers a truncated primary on the first get and migrates a schema %s backup', async (version) => {
    const repo = new BrowserProjectRepository(); const p = fresh(); const key = `galnavi.project.${p.id}`;
    const backup = version === 1 ? JSON.stringify({ ...p, schemaVersion: 1, source: { rawText: p.source.rawText, format: 'plain_text' } }) : version === 2 ? JSON.stringify(p) : exportProjectJson(p);
    localStorage.setItem(key, '{"schemaVersion":'); localStorage.setItem(`${key}.bak`, backup);
    const recovered = (await repo.get(p.id))!;
    expect(recovered.guide).toEqual(p.guide); expect(recovered.sessions).toEqual(p.sessions);
    expect(JSON.parse(localStorage.getItem(key)!).schemaVersion).toBe(3);
    expect(() => importProjectJson(localStorage.getItem(`${key}.bak`)!)).not.toThrow();
    if (version < 3) {
      const independent = Object.keys(localStorage).find((key) => key.includes('.migration.'))!;
      expect(localStorage.getItem(independent)).toBe(backup);
    }
  });
  it('discovers a backup-only project and keeps recovery backups valid across saves', async () => {
    const repo = new BrowserProjectRepository(); const p = fresh(); const key = `galnavi.project.${p.id}`;
    localStorage.setItem(`${key}.bak`, exportProjectJson(p));
    const summaries = await repo.list(); expect(summaries).toHaveLength(1); expect(summaries[0]?.id).toBe(p.id);
    expect(await repo.get(p.id)).toEqual(p); localStorage.setItem(key, '{}');
    expect(await repo.get(p.id)).toEqual(p); await repo.save({ ...p, title: '恢复后继续保存' });
    expect(() => importProjectJson(localStorage.getItem(`${key}.bak`)!)).not.toThrow();
  });
  it('migrates a backup-only old project and refuses future or doubly corrupt primaries', async () => {
    const repo = new BrowserProjectRepository(); const p = fresh(); const key = `galnavi.project.${p.id}`;
    const legacy = JSON.stringify({ ...p, schemaVersion: 1, source: { rawText: p.source.rawText, format: 'plain_text' } });
    localStorage.setItem(`${key}.bak`, legacy); expect((await repo.get(p.id))!.schemaVersion).toBe(2);
    expect(Object.keys(localStorage).some((key) => key.includes('.migration.'))).toBe(true);
    const future = JSON.stringify({ ...p, schemaVersion: 99 }); localStorage.setItem(key, future);
    await expect(repo.get(p.id)).rejects.toThrow('需要较新版本'); expect(localStorage.getItem(key)).toBe(future);
    localStorage.setItem(key, '{'); localStorage.setItem(`${key}.bak`, '{');
    await expect(repo.get(p.id)).rejects.toThrow('JSON'); expect(localStorage.getItem(`${key}.bak`)).toBe('{');
    localStorage.setItem(key, ''); localStorage.removeItem(`${key}.bak`);
    await expect(repo.get(p.id)).rejects.toThrow('JSON');
  });
  it('retains unreadable and future projects in the list and refuses future overwrite', async () => {
    const repo = new BrowserProjectRepository(); const p = fresh(); const key = `galnavi.project.${p.id}`;
    localStorage.setItem(key, JSON.stringify({ ...p, schemaVersion: 99 })); localStorage.setItem(`${key}.bak`, exportProjectJson(p));
    expect((await repo.list())[0]?.error).toContain('需要较新版本'); await expect(repo.save(p)).rejects.toThrow('禁止覆盖'); expect(JSON.parse(localStorage.getItem(key)!).schemaVersion).toBe(99);
  });
  it('creates an independent schema 1 backup before migrating and never reparses', async () => {
    const repo = new BrowserProjectRepository(); const p = fresh(); p.guide.nodes[1] = { ...p.guide.nodes[1]!, label: '旧人工修正', userEdited: true, position: { x: 123, y: 456 } };
    const legacy = { ...p, schemaVersion: 1, source: { rawText: '未确认关联的旧原文', format: 'plain_text' } };
    localStorage.setItem(`galnavi.project.${p.id}`, JSON.stringify(legacy)); const migrated = (await repo.get(p.id))!;
    expect(migrated.source.parsedRawText).toBeNull(); expect(migrated.guide).toEqual(p.guide); expect(migrated.sessions).toEqual(p.sessions);
    const backupKey = Object.keys(localStorage).find((key) => key.includes('.migration.'))!; expect(JSON.parse(localStorage.getItem(backupKey)!)).toEqual(legacy);
    await repo.save(migrated); await repo.save(migrated); expect(JSON.parse(localStorage.getItem(backupKey)!)).toEqual(legacy);
  });
  it.each(['duplicateNode', 'duplicateEdge', 'duplicateSession', 'danglingEdge', 'missingActive', 'missingCurrent', 'missingHistory'])('rejects structural damage: %s', (kind) => {
    const p = fresh();
    if (kind === 'duplicateNode') p.guide.nodes.push(p.guide.nodes[0]!);
    if (kind === 'duplicateEdge') p.guide.edges.push(p.guide.edges[0]!);
    if (kind === 'duplicateSession') p.sessions.push(p.sessions[0]!);
    if (kind === 'danglingEdge') p.guide.edges[0]!.target = 'missing';
    if (kind === 'missingActive') p.activeSessionId = 'missing';
    if (kind === 'missingCurrent') p.sessions[0]!.currentNodeId = 'missing';
    if (kind === 'missingHistory') p.sessions[0]!.history.push({ id: 'bad', type: 'advance', fromNodeId: p.guide.nodes[0]!.id, toNodeId: 'missing', edgeId: p.guide.edges[0]!.id, timestamp: 1 });
    expect(() => importProjectJson(JSON.stringify(p))).toThrow('结构损坏');
  });
  it('accepts graph diagnostics that users can repair and rejects oversized imports', () => {
    const p = fresh(); p.guide.edges = []; // Isolated nodes/unmatched LOAD are diagnostics, not dangling IDs.
    expect(() => importProjectJson(JSON.stringify(p))).not.toThrow();
    expect(() => importProjectJson(' '.repeat(32 * 1024 * 1024 + 1))).toThrow('32 MiB');
    p.source.rawText = 'a'.repeat(32 * 1024 * 1024);
    expect(() => exportProjectJson(p)).toThrow('32 MiB');
  });
});
