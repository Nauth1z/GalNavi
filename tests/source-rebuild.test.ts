import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProject, getMergeProblem } from '../src/domain/project';
import { sourceIsCurrent, sourceLocationMode } from '../src/domain/model';
import { parseGuide } from '../src/parser';
import { useWorkspaceStore } from '../src/stores/workspaceStore';
import { useUiStore } from '../src/stores/uiStore';
import { saveQueue } from '../src/storage/saveQueue';
import { projectRepository } from '../src/storage/repository';
import { copyProject, exportProjectJson, importProjectJson, validateIntegrity } from '../src/storage/serialization';
import * as layout from '../src/layout/elkLayout';

const source = '第一章\n步骤甲\n步骤乙\nGOOD END';
const fresh = () => createProject('重建测试', source, parseGuide(source).graph);
describe('source association and rebuild transactions', () => {
  beforeEach(() => { localStorage.clear(); useWorkspaceStore.getState().close(); useUiStore.getState().setError(); });
  afterEach(async () => { vi.restoreAllMocks(); await saveQueue.flushAll(); });
  it('allows legacy historical locations without rebuilding or changing manual edits and progress', () => {
    const p = fresh(); p.source.parsedRawText = null;
    const node = p.guide.nodes.find((n) => n.kind === 'step')!;
    node.label = '人工标题'; node.userEdited = true;
    useWorkspaceStore.getState().open(p);
    useUiStore.getState().selectNode(node.id); useUiStore.getState().setView('source');
    const opened = useWorkspaceStore.getState().project!;
    expect(useUiStore.getState().focusedLine).toBe(node.source!.startLine);
    expect(sourceLocationMode(opened)).toBe('historical'); expect(sourceIsCurrent(opened)).toBe(false);
    expect(opened.guide).toBe(p.guide); expect(opened.sessions).toBe(p.sessions);
    expect(opened.source.parsedRawText).toBeNull(); expect(useWorkspaceStore.getState().guideHistory).toHaveLength(0);
  });
  it('persists the legacy edit baseline across save, reopen, copy and exports and resumes on text restoration', async () => {
    const p = fresh(); p.source.parsedRawText = null; useWorkspaceStore.getState().open(p);
    useWorkspaceStore.getState().editSource(`新增行\n${source}`);
    const draft = useWorkspaceStore.getState().project!;
    expect(sourceLocationMode(draft)).toBe('stale');
    useUiStore.getState().selectNode(p.guide.nodes[1]!.id); useUiStore.getState().setView('source');
    expect(useUiStore.getState().focusedLine).toBe(p.guide.nodes[1]!.source!.startLine + 1);
    await saveQueue.flush(p.id);
    const saved = (await projectRepository.get(p.id))!;
    expect(saved.source.historicalRawText).toBe(source); expect(sourceLocationMode(saved)).toBe('stale');
    for (const project of [saved, copyProject(saved), importProjectJson(exportProjectJson(saved, { includeProgress: false }))]) {
      expect(sourceLocationMode(project)).toBe('stale'); expect(project.source.parsedRawText).toBeNull();
      useWorkspaceStore.getState().open(project); useUiStore.getState().selectNode(project.guide.nodes[1]!.id);
      expect(useUiStore.getState().focusedLine).toBe(p.guide.nodes[1]!.source!.startLine + 1);
    }
    useWorkspaceStore.getState().close(); saveQueue.release(p.id); useWorkspaceStore.getState().open(saved);
    useWorkspaceStore.getState().editSource(source);
    useUiStore.getState().selectNode(p.guide.nodes[1]!.id); useUiStore.getState().setView('source');
    expect(sourceLocationMode(useWorkspaceStore.getState().project!)).toBe('historical');
    expect(useUiStore.getState().focusedLine).toBe(p.guide.nodes[1]!.source!.startLine);
    expect(useWorkspaceStore.getState().project?.guide).toEqual(p.guide); expect(useWorkspaceStore.getState().project?.sessions).toEqual(p.sessions);
  });
  it('restores legacy location status when undoing an explicit rebuild without discarding the newest draft', async () => {
    const p = fresh(); p.source.parsedRawText = null; useWorkspaceStore.getState().open(p);
    await useWorkspaceStore.getState().reparse();
    expect(useWorkspaceStore.getState().project?.source.historicalRawText).toBeUndefined();
    await useWorkspaceStore.getState().undoGuide();
    expect(sourceLocationMode(useWorkspaceStore.getState().project!)).toBe('historical');
    useWorkspaceStore.getState().editSource('最新草稿');
    await useWorkspaceStore.getState().redoGuide(); await useWorkspaceStore.getState().undoGuide();
    const undone = useWorkspaceStore.getState().project!;
    expect(undone.source.rawText).toBe('最新草稿'); expect(undone.source.historicalRawText).toBe(source);
    expect(sourceLocationMode(undone)).toBe('stale'); expect(undone.sessions).toEqual(p.sessions);
  });
  it('edits source without changing graph or progress, persists and recognizes reverting to the parsed text', async () => {
    const p = fresh(); useWorkspaceStore.getState().open(p);
    useWorkspaceStore.getState().editSource('修改后的原文');
    const draft = useWorkspaceStore.getState().project!;
    expect(draft.guide).toBe(p.guide); expect(draft.sessions).toBe(p.sessions); expect(sourceIsCurrent(draft)).toBe(false);
    await saveQueue.flush(p.id); expect((await projectRepository.get(p.id))?.source.rawText).toBe('修改后的原文');
    expect(sourceIsCurrent(importProjectJson(exportProjectJson(draft, { includeProgress: false })))).toBe(false);
    useWorkspaceStore.getState().editSource(source); expect(sourceIsCurrent(useWorkspaceStore.getState().project!)).toBe(true);
  });
  it('preserves failed source saves in memory and isolates completion from another project', async () => {
    const p = fresh(); useWorkspaceStore.getState().open(p); useWorkspaceStore.getState().editSource('保留我');
    vi.spyOn(projectRepository, 'save').mockRejectedValueOnce(new Error('失败'));
    await expect(saveQueue.flush(p.id)).rejects.toThrow('失败'); expect(useWorkspaceStore.getState().saveStatus).toBe('failed');
    const other = fresh(); useWorkspaceStore.getState().open(other);
    await saveQueue.flush(p.id); expect(useWorkspaceStore.getState().project?.id).toBe(other.id); expect(useWorkspaceStore.getState().saveStatus).toBe('saved');
    useWorkspaceStore.getState().open((await projectRepository.get(p.id))!); expect(useWorkspaceStore.getState().project?.source.rawText).toBe('保留我');
  });
  it('rebuilds current source, clears manual changes, resets progress and undoes/redoes the entire transaction', async () => {
    const p = fresh(); useWorkspaceStore.getState().open(p);
    const node = p.guide.nodes.find((n) => n.kind === 'step')!;
    await useWorkspaceStore.getState().editNode(node.id, { label: '人工修正', ignored: true });
    await useWorkspaceStore.getState().setCurrent(node.id);
    useWorkspaceStore.getState().editSource('全新的攻略\nTRUE END');
    const before = useWorkspaceStore.getState().project!;
    await useWorkspaceStore.getState().reparse();
    const rebuilt = useWorkspaceStore.getState().project!;
    expect(rebuilt.id).toBe(p.id); expect(rebuilt.title).toBe(p.title); expect(sourceIsCurrent(rebuilt)).toBe(true);
    expect(rebuilt.guide.nodes.some((n) => n.label === '人工修正')).toBe(false);
    expect(rebuilt.guide.nodes.every((n) => n.position && !n.userEdited && !n.ignored)).toBe(true);
    expect(rebuilt.sessions[0]?.currentNodeId).toBe(rebuilt.guide.nodes.find((n) => n.kind === 'root')?.id);
    useWorkspaceStore.getState().editSource('最新草稿');
    await useWorkspaceStore.getState().undoGuide();
    const undone = useWorkspaceStore.getState().project!;
    expect(undone.guide).toEqual(before.guide); expect(undone.sessions).toEqual(before.sessions); expect(undone.source.rawText).toBe('最新草稿'); expect(sourceIsCurrent(undone)).toBe(false);
    await useWorkspaceStore.getState().redoGuide();
    expect(useWorkspaceStore.getState().project?.guide).toEqual(rebuilt.guide); expect(useWorkspaceStore.getState().project?.sessions).toEqual(rebuilt.sessions); expect(useWorkspaceStore.getState().project?.source.rawText).toBe('最新草稿');
  });
  it.each(['layout', 'save'])('retains the previous graph, progress and draft when %s fails', async (failure) => {
    const p = fresh(); useWorkspaceStore.getState().open(p); useWorkspaceStore.getState().editSource('新攻略'); await saveQueue.flush(p.id);
    const before = useWorkspaceStore.getState().project!;
    if (failure === 'layout') vi.spyOn(layout, 'layoutGuide').mockRejectedValueOnce(new Error('布局失败'));
    else vi.spyOn(projectRepository, 'save').mockRejectedValueOnce(new Error('写盘失败'));
    await useWorkspaceStore.getState().reparse(); expect(useWorkspaceStore.getState().project).toBe(before); expect(useWorkspaceStore.getState().guideHistory).toHaveLength(0); expect(useUiStore.getState().error).toContain('原图和进度已保留');
  });
  it('discards layout results if the project changes during rebuild', async () => {
    const p = fresh(); useWorkspaceStore.getState().open(p); const other = fresh();
    let resolve!: (positions: Map<string, { x: number; y: number }>) => void;
    vi.spyOn(layout, 'layoutGuide').mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    const task = useWorkspaceStore.getState().reparse(); await vi.waitFor(() => expect(resolve).toBeDefined());
    useWorkspaceStore.getState().open(other); resolve(new Map()); await task;
    expect(useWorkspaceStore.getState().project?.id).toBe(other.id); expect(useUiStore.getState().error).toContain('废弃');
  });
  it('allows blank drafts, disables precise stale source location, and refuses blank rebuilds', async () => {
    const p = fresh(); useWorkspaceStore.getState().open(p); useWorkspaceStore.getState().editSource(' \n\t'); await saveQueue.flush(p.id);
    useUiStore.getState().selectNode(p.guide.nodes[0]?.id, 100); expect(useUiStore.getState().focusedLine).toBeUndefined();
    await useWorkspaceStore.getState().reparse(); expect(useWorkspaceStore.getState().project?.guide).toBe(p.guide); expect(useUiStore.getState().error).toContain('空白');
  });
  it('migrates schema 1 without parsing or changing edits, positions, LOAD references and progress', () => {
    const p = createProject('旧版', 'SAVE 1\n1. 甲\nGOOD END\nLOAD 1\n2. 乙\nBAD END', parseGuide('SAVE 1\n1. 甲\nGOOD END\nLOAD 1\n2. 乙\nBAD END').graph);
    p.guide.nodes[1] = { ...p.guide.nodes[1]!, label: '人工旧标题', userEdited: true, position: { x: 42, y: 66 } };
    const legacy = { ...p, schemaVersion: 1, source: { rawText: p.source.rawText, format: 'plain_text' } };
    const migrated = importProjectJson(JSON.stringify(legacy)); expect(migrated.schemaVersion).toBe(2); expect(migrated.source.parsedRawText).toBeNull(); expect(migrated.guide).toEqual(p.guide); expect(migrated.sessions).toEqual(p.sessions);
    const copy = copyProject(migrated); expect(copy.id).not.toBe(migrated.id); expect(() => validateIntegrity(copy)).not.toThrow();
  });
  it('deleting a current node resets references atomically and undo restores progress', async () => {
    const p = fresh(); const step = p.guide.nodes.find((n) => n.kind === 'step')!; useWorkspaceStore.getState().open(p); await useWorkspaceStore.getState().setCurrent(step.id);
    const before = useWorkspaceStore.getState().project!; await useWorkspaceStore.getState().removeNode(step.id);
    expect(() => validateIntegrity(useWorkspaceStore.getState().project!)).not.toThrow();
    await useWorkspaceStore.getState().undoGuide(); expect(useWorkspaceStore.getState().project?.sessions).toEqual(before.sessions);
    await useWorkspaceStore.getState().redoGuide(); expect(() => validateIntegrity(useWorkspaceStore.getState().project!)).not.toThrow();
  });
  it('refuses merging nodes with other incoming routes', () => {
    const p = fresh(); const steps = p.guide.nodes.filter((n) => n.kind === 'step');
    expect(getMergeProblem(p.guide, steps[0]!.id)).toBeUndefined();
    p.guide.edges.push({ id: 'extra', source: p.guide.nodes[0]!.id, target: steps[1]!.id, kind: 'progress' });
    expect(getMergeProblem(p.guide, steps[0]!.id)).toContain('其他入边');
  });
});
