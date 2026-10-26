import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProject } from '../src/domain/project';
import { parseGuide } from '../src/parser';
import { useWorkspaceStore as workspace } from '../src/stores/workspaceStore';
import { saveQueue } from '../src/storage/saveQueue';
import { projectRepository } from '../src/storage/repository';
import { exportProjectJson, importProjectJson } from '../src/storage/serialization';

const initial = '甲\n乙\n丙';
async function setup(withDerived = false) {
  const project = createProject('合并同步回归', initial, parseGuide(initial).graph);
  workspace.getState().open(project);
  const first = project.guide.nodes.find((node) => node.label === '甲')!;
  const second = project.guide.nodes.find((node) => node.label === '乙')!;
  const text = withDerived ? '甲\n甲派生\n乙\n乙派生\n丙' : '甲一\n乙一\n丙';
  workspace.getState().editSource(text);
  await workspace.getState().editNode(first.id, { detail: withDerived ? '甲备注\n甲派生' : '甲备注' });
  await workspace.getState().editNode(second.id, { detail: withDerived ? '乙备注\n乙派生' : '乙备注' });
  return { project, first, second, text };
}
const node = (id: string) => workspace.getState().project!.guide.nodes.find((item) => item.id === id)!;

describe('merged nodes retain manual notes during source synchronization', () => {
  beforeEach(() => { workspace.getState().close(); localStorage.clear(); });
  afterEach(async () => { vi.restoreAllMocks(); await saveQueue.flushAll(); });
  it('preserves both notes after source synchronization, merging and another source edit', async () => {
    const { first } = await setup();
    await workspace.getState().mergeNext(first.id);
    workspace.getState().editSource('甲二\n乙二\n丙');
    expect(node(first.id)).toMatchObject({ label: '甲二', detail: '甲备注\n乙备注\n乙二', kind: 'step' });
    for (let edit = 0; edit < 3; edit++) {
      workspace.getState().editSource(`甲修改${edit}\n乙修改${edit}\n丙`);
      expect(node(first.id).detail).toBe(`甲备注\n乙备注\n乙修改${edit}`);
    }
  });
  it('keeps manual and derived details separate across undo, redo, deletion, restoration and reopen', async () => {
    const { project, first, second, text } = await setup(true);
    const sessions = workspace.getState().project!.sessions;
    await workspace.getState().mergeNext(first.id);
    expect(node(first.id).detail).toBe('甲备注\n乙备注\n甲派生\n乙\n乙派生');
    const edited = '甲新\n甲新派生\n乙\n乙新派生\n丙';
    workspace.getState().editSource(edited);
    expect(node(first.id).detail).toBe('甲备注\n乙备注\n甲新派生\n乙\n乙新派生');
    await workspace.getState().undoGuide();
    expect(node(first.id).detail).toBe('甲备注\n甲新派生');
    expect(node(second.id).detail).toBe('乙备注\n乙新派生');
    await workspace.getState().redoGuide();
    expect(node(first.id).detail).toBe('甲备注\n乙备注\n甲新派生\n乙\n乙新派生');
    expect(workspace.getState().project!.source.rawText).toBe(edited);
    workspace.getState().editSource('丙'); expect(node(first.id).detail).toBe('甲备注\n乙备注');
    workspace.getState().editSource(text); expect(node(first.id).detail).toBe('甲备注\n乙备注\n甲派生\n乙\n乙派生');
    await saveQueue.flush(project.id); const saved = (await projectRepository.get(project.id))!;
    workspace.getState().close(); saveQueue.release(project.id); workspace.getState().open(importProjectJson(exportProjectJson(saved)));
    workspace.getState().editSource(edited);
    expect(node(first.id).detail).toBe('甲备注\n乙备注\n甲新派生\n乙\n乙新派生');
    expect(workspace.getState().project!.sessions).toEqual(sessions);
    expect(node(first.id).source).toEqual({ startLine: 1, endLine: 2 });
  });
  it('respects cleared notes and never revives stale details from either old snapshot', async () => {
    const project = createProject('清空备注', initial, parseGuide(initial).graph);
    const first = project.guide.nodes.find((item) => item.label === '甲')!;
    const second = project.guide.nodes.find((item) => item.label === '乙')!;
    first.detail = '旧甲备注'; second.detail = '旧乙备注'; workspace.getState().open(project);
    workspace.getState().editSource('甲一\n乙一\n丙');
    await workspace.getState().editNode(first.id, { detail: '最新甲备注' });
    await workspace.getState().editNode(second.id, { detail: '' });
    await workspace.getState().mergeNext(first.id);
    for (const text of ['甲二\n乙二\n丙', initial, '甲一\n乙一\n丙']) {
      workspace.getState().editSource(text);
      expect(node(first.id).detail).toBe(`最新甲备注\n${text.split('\n')[1]}`);
    }
    await workspace.getState().editNode(first.id, { detail: '' });
    workspace.getState().editSource('甲三\n乙三\n丙'); expect(node(first.id).detail).toBe('乙三');
  });
  it('preserves notes from a node that has not yet acquired a source snapshot', async () => {
    const project = createProject('混合同步状态', initial, parseGuide(initial).graph);
    const first = project.guide.nodes.find((item) => item.label === '甲')!;
    const second = project.guide.nodes.find((item) => item.label === '乙')!;
    workspace.getState().open(project); workspace.getState().editSource('甲一\n乙\n丙');
    await workspace.getState().editNode(first.id, { detail: '已同步节点备注' });
    await workspace.getState().editNode(second.id, { detail: '未同步节点备注' });
    expect(node(second.id).sourceContent).toBeUndefined();
    await workspace.getState().mergeNext(first.id);
    workspace.getState().editSource('甲二\n乙二\n丙');
    expect(node(first.id).detail).toBe('已同步节点备注\n未同步节点备注\n乙二');
    expect(node(first.id).sourceContent).toMatchObject({ rawText: '甲一\n乙', manualDetail: '已同步节点备注\n未同步节点备注', derivedDetail: '乙二' });
  });
  it('does not discard a manually entered note merely because it equals its source line', async () => {
    const project = createProject('相同文字的备注', initial, parseGuide(initial).graph);
    const first = project.guide.nodes.find((item) => item.label === '甲')!;
    const second = project.guide.nodes.find((item) => item.label === '乙')!;
    workspace.getState().open(project); workspace.getState().editSource('甲一\n乙\n丙');
    await workspace.getState().editNode(first.id, { detail: '甲备注' });
    await workspace.getState().editNode(second.id, { detail: '乙' });
    await workspace.getState().mergeNext(first.id); workspace.getState().editSource('甲二\n乙二\n丙');
    expect(node(first.id).detail).toBe('甲备注\n乙\n乙二');
  });
});
