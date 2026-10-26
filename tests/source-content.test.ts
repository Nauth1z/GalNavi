import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProject } from '../src/domain/project';
import { sourceIsCurrent } from '../src/domain/model';
import { resolveSourceRange } from '../src/domain/sourceLocations';
import * as parser from '../src/parser';
import { useWorkspaceStore as workspace } from '../src/stores/workspaceStore';
import { saveQueue } from '../src/storage/saveQueue';
import { projectRepository } from '../src/storage/repository';
import { copyProject, exportProjectJson, importProjectJson } from '../src/storage/serialization';

const source = 'SAVE 1\n步骤甲\nGOOD END\nLOAD 1\n收尾';
const fresh = () => createProject('原文同步', source, parser.parseGuide(source).graph);
describe('source text updates existing node content', () => {
  beforeEach(() => { workspace.getState().close(); localStorage.clear(); });
  afterEach(async () => { vi.restoreAllMocks(); await saveQueue.flushAll(); });
  it('preserves the newest manual note after an initial source snapshot, including explicit clearing', async () => {
    const p = fresh(); workspace.getState().open(p); const step = p.guide.nodes.find((n) => n.label === '步骤甲')!;
    workspace.getState().editSource(source.replace('步骤甲', '第一次修改'));
    await workspace.getState().editNode(step.id, { detail: '后来添加的人工备注' });
    workspace.getState().editSource(source.replace('步骤甲', '第二次修改'));
    expect(workspace.getState().project!.guide.nodes.find((n) => n.id === step.id)?.detail).toBe('后来添加的人工备注');
    await workspace.getState().editNode(step.id, { detail: '' });
    workspace.getState().editSource(source.replace('步骤甲', '第三次修改'));
    workspace.getState().editSource(source);
    expect(workspace.getState().project!.guide.nodes.find((n) => n.id === step.id)?.detail ?? '').toBe('');
  });
  it('keeps manual and source-derived details distinct through deletion, restoration, undo and serialization', async () => {
    const p = fresh(); const step = p.guide.nodes.find((n) => n.label === '步骤甲')!; workspace.getState().open(p);
    workspace.getState().editSource(source.replace('步骤甲', '新标题\n原文详情一'));
    await workspace.getState().editNode(step.id, { detail: '人工备注一\n原文详情一' });
    workspace.getState().editSource(source.replace('步骤甲', '新标题二\n原文详情二'));
    const node = () => workspace.getState().project!.guide.nodes.find((n) => n.id === step.id)!;
    expect(node().detail).toBe('人工备注一\n原文详情二');
    await workspace.getState().editNode(step.id, { detail: '人工备注二\n原文详情二' });
    workspace.getState().editSource(source.replace('步骤甲', '新标题三\n原文详情三'));
    expect(node().detail).toBe('人工备注二\n原文详情三');
    await workspace.getState().undoGuide(); expect(node().detail).toBe('人工备注一\n原文详情三');
    await workspace.getState().redoGuide(); expect(node().detail).toBe('人工备注二\n原文详情三');
    workspace.getState().editSource(source.replace('步骤甲\n', '')); expect(node().detail).toBe('人工备注二');
    workspace.getState().editSource(source); expect(node().detail).toBe('人工备注二');
    await saveQueue.flush(p.id); const saved = (await projectRepository.get(p.id))!;
    workspace.getState().close(); saveQueue.release(p.id); workspace.getState().open(importProjectJson(exportProjectJson(saved)));
    await workspace.getState().editNode(step.id, { detail: '' });
    for (let i = 0; i < 3; i++) workspace.getState().editSource(source.replace('步骤甲', `标题${i}\n新派生详情`));
    expect(node().detail).toBe('新派生详情');
    workspace.getState().editSource(source); expect(node().detail ?? '').toBe('');
  });
  it('recovers later manual details from old snapshots without the new optional fields', () => {
    const p = fresh(); const step = p.guide.nodes.find((n) => n.label === '步骤甲')!;
    p.source.rawText = source.replace('步骤甲', '旧版同步标题'); step.label = '旧版同步标题'; step.detail = '旧版后来添加的最新备注';
    step.sourceContent = { rawText: '步骤甲', label: '步骤甲', detail: '过期备注' };
    workspace.getState().open(p); workspace.getState().editSource(source.replace('步骤甲', '本次再次修改'));
    expect(workspace.getState().project!.guide.nodes.find((n) => n.id === step.id)!.detail).toBe('旧版后来添加的最新备注');
  });
  it.each([false, true])('updates labels while freezing types, references, layout and progress (legacy=%s)', async (legacy) => {
    const p = fresh(); if (legacy) p.source.parsedRawText = null;
    p.guide.nodes.forEach((node, index) => { node.position = { x: 10, y: index * 100 }; });
    workspace.getState().open(p); const step = p.guide.nodes.find((node) => node.label === '步骤甲')!;
    await workspace.getState().setCurrent(step.id); const sessions = workspace.getState().project!.sessions;
    const parse = vi.spyOn(parser, 'parseGuide');
    workspace.getState().editSource('LOAD 9\nSAVE 7\n普通文本\nSAVE 2\n收尾');
    const updated = workspace.getState().project!;
    expect(parse).not.toHaveBeenCalled(); expect(sourceIsCurrent(updated)).toBe(false);
    expect(updated.guide.nodes.find((node) => node.id === step.id)).toMatchObject({ kind: 'step', label: 'SAVE 7' });
    for (const node of p.guide.nodes) {
      const next = updated.guide.nodes.find((item) => item.id === node.id)!;
      expect([next.id, next.kind, next.source, next.position, next.saveSlot, next.endingType, next.parseConfidence]).toEqual([node.id, node.kind, node.source, node.position, node.saveSlot, node.endingType, node.parseConfidence]);
    }
    expect(updated.guide.edges).toBe(p.guide.edges); expect(updated.sessions).toBe(sessions);
    await saveQueue.flush(p.id); const saved = (await projectRepository.get(p.id))!;
    for (const project of [saved, copyProject(saved), importProjectJson(exportProjectJson(saved)), importProjectJson(exportProjectJson(saved, { includeProgress: false }))]) {
      expect(project.guide).toEqual(updated.guide); expect(project.source).toEqual(updated.source);
    }
  });
  it('updates multi-line text and deletion markers, and restores original content on text undo', () => {
    const text = '甲\n乙\n丙'; const p = createProject('续行', text, parser.parseGuide(text).graph);
    const node = p.guide.nodes.find((n) => n.label === '乙')!; node.label = '人工乙'; node.detail = '人工备注';
    workspace.getState().open(p);
    workspace.getState().editSource('甲\n修改乙\n补充内容\n丙');
    let next = workspace.getState().project!;
    expect(next.guide.nodes.find((n) => n.id === node.id)).toMatchObject({ label: '修改乙', detail: '人工备注\n补充内容', kind: node.kind });
    expect(resolveSourceRange(next, node.source)).toEqual({ startLine: 2, endLine: 3 });
    workspace.getState().editSource('甲\n丙'); next = workspace.getState().project!;
    expect(next.guide.nodes.find((n) => n.id === node.id)?.label).toBe('原文已删除');
    expect(resolveSourceRange(next, node.source)).toBeUndefined();
    workspace.getState().editSource(text); next = workspace.getState().project!;
    expect(next.guide.nodes.find((n) => n.id === node.id)).toMatchObject({ label: '人工乙', detail: '人工备注' });
    expect(next.sessions).toBe(p.sessions); expect(next.guide.edges).toEqual(p.guide.edges);
  });
  it('preserves unrelated manual content and synthetic containers; choice edge labels follow their target', () => {
    const text = '1. 甲\n2. 乙\n步骤'; const p = createProject('选项文字', text, parser.parseGuide(text).graph);
    const choice = p.guide.nodes.find((n) => n.kind === 'choice')!; const step = p.guide.nodes.find((n) => n.kind === 'step')!;
    step.label = '人工步骤'; step.userEdited = true; workspace.getState().open(p);
    workspace.getState().editSource('1. 新甲\n2. 乙\n步骤');
    const next = workspace.getState().project!;
    expect(next.guide.nodes.find((n) => n.id === choice.id)).toMatchObject({ label: '新甲', kind: 'choice' });
    expect(next.guide.nodes.find((n) => n.id === step.id)).toBe(step);
    expect(next.guide.nodes.find((n) => n.kind === 'choice_group')).toBe(p.guide.nodes.find((n) => n.kind === 'choice_group'));
    expect(next.guide.edges.find((edge) => edge.kind === 'choice' && edge.target === choice.id)?.label).toBe('新甲');
  });
  it('updates a whole multi-line node through an unequal replacement without assigning it to individual lines', async () => {
    const text = '甲\n乙\n丙\n丁'; const p = createProject('多行替换', text, parser.parseGuide(text).graph);
    const node = p.guide.nodes.find((n) => n.label === '乙')!; workspace.getState().open(p);
    await workspace.getState().mergeNext(node.id);
    workspace.getState().editSource('甲\n新乙\n补充一\n补充二\n丁');
    const updated = workspace.getState().project!;
    expect(updated.guide.nodes.find((n) => n.id === node.id)).toMatchObject({ label: '新乙', detail: '补充一\n补充二', kind: 'step' });
    expect(resolveSourceRange(updated, { startLine: 2, endLine: 3 })).toEqual({ startLine: 2, endLine: 4 });
  });
  it('retains latest source text when undoing ordinary graph edits', async () => {
    const p = fresh(); workspace.getState().open(p); const step = p.guide.nodes.find((n) => n.label === '步骤甲')!;
    await workspace.getState().editNode(step.id, { label: '人工标题' });
    workspace.getState().editSource(source.replace('步骤甲', '原文新标题'));
    await workspace.getState().undoGuide();
    expect(workspace.getState().project!.guide.nodes.find((n) => n.id === step.id)?.label).toBe('原文新标题');
    await workspace.getState().redoGuide();
    expect(workspace.getState().project!.guide.nodes.find((n) => n.id === step.id)?.label).toBe('原文新标题');
  });
  it('changes types only during explicit rebuild and undo restores old types with latest text', async () => {
    const text = '普通步骤\nGOOD END'; const p = createProject('类型冻结', text, parser.parseGuide(text).graph);
    const step = p.guide.nodes.find((n) => n.kind === 'step')!; workspace.getState().open(p);
    workspace.getState().editSource('SAVE 7\nGOOD END');
    expect(workspace.getState().project!.guide.nodes.find((n) => n.id === step.id)).toMatchObject({ kind: 'step', label: 'SAVE 7' });
    await workspace.getState().reparse();
    expect(workspace.getState().project!.guide.nodes.some((n) => n.kind === 'save' && n.saveSlot === '7')).toBe(true);
    workspace.getState().editSource('LOAD 8\nGOOD END'); await workspace.getState().undoGuide();
    expect(workspace.getState().project!.guide.nodes.find((n) => n.id === step.id)).toMatchObject({ kind: 'step', label: 'LOAD 8' });
    expect(workspace.getState().project!.source.rawText).toBe('LOAD 8\nGOOD END');
    expect(workspace.getState().project!.sessions).toEqual(p.sessions);
  });
});
