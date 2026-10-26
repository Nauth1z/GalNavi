import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createProject } from '../src/domain/project';
import { parseGuide } from '../src/parser';
import { useWorkspaceStore as workspace } from '../src/stores/workspaceStore';
import { useUiStore } from '../src/stores/uiStore';
import { NodeInspector } from '../src/features/editor/NodeInspector';
import { saveQueue } from '../src/storage/saveQueue';

const fresh = () => createProject('连接', '步骤甲\n步骤乙', parseGuide('步骤甲\n步骤乙').graph);
afterEach(async () => { cleanup(); await saveQueue.flushAll().catch(() => undefined); });
describe('connection validity at project boundaries', () => {
  it('clears a selected target when the mounted inspector changes project', () => {
    const a = fresh(); const b = fresh(); workspace.getState().open(a); useUiStore.getState().selectNode(a.guide.nodes[1]!.id); render(<NodeInspector/>);
    fireEvent.change(screen.getByLabelText('新连接的目标节点'), { target: { value: a.guide.nodes[2]!.id } });
    expect(screen.getByRole('button', { name: '添加连接' })).toBeEnabled();
    act(() => { workspace.getState().open(b); useUiStore.getState().selectNode(b.guide.nodes[1]!.id); });
    expect(screen.getByRole('button', { name: '添加连接' })).toBeDisabled();
    expect(screen.getByLabelText('新连接的目标节点')).toHaveValue('');
  });
  it('invalidates a removed target and refuses malformed graphs without resetting progress', async () => {
    const p = fresh(); workspace.getState().open(p); useUiStore.getState().selectNode(p.guide.nodes[1]!.id); render(<NodeInspector/>);
    fireEvent.change(screen.getByLabelText('新连接的目标节点'), { target: { value: p.guide.nodes[2]!.id } });
    await act(async () => workspace.getState().removeNode(p.guide.nodes[2]!.id));
    expect(screen.getByRole('button', { name: '添加连接' })).toBeDisabled();
    const before = workspace.getState(); const revision = saveQueue.state(p.id)!.revision;
    await workspace.getState().commitGuide({ ...before.project!.guide, edges: [...before.project!.guide.edges, { id: 'bad', source: 'missing', target: 'missing', kind: 'progress' }] });
    expect(workspace.getState().project).toBe(before.project); expect(workspace.getState().guideHistory).toBe(before.guideHistory);
    expect(saveQueue.state(p.id)!.revision).toBe(revision);
  });
  it('keeps legal edge edits and their undo, rejecting callbacks captured in another project', async () => {
    const p = fresh(); workspace.getState().open(p); const a = p.guide.nodes[0]!.id; const b = p.guide.nodes[2]!.id;
    await workspace.getState().addEdge(a, b, 'unlock', p.id); expect(workspace.getState().project!.guide.edges.length).toBe(p.guide.edges.length + 1);
    await workspace.getState().undoGuide(); expect(workspace.getState().project!.guide.edges).toEqual(p.guide.edges);
    await workspace.getState().redoGuide(); const before = workspace.getState().project!;
    await workspace.getState().addEdge(a, b, 'unlock', 'another-project'); expect(workspace.getState().project).toBe(before);
  });
  it('rejects invalid endpoints without touching graph, sessions, history or queue', async () => {
    const p = fresh(); workspace.getState().open(p); const before = workspace.getState(); const revision = saveQueue.state(p.id)!.revision;
    await workspace.getState().addEdge(p.guide.nodes[1]!.id, 'foreign-node', 'progress');
    expect(workspace.getState().project).toBe(before.project);
    expect(workspace.getState().guideHistory).toBe(before.guideHistory);
    expect(saveQueue.state(p.id)!.revision).toBe(revision);
    expect(useUiStore.getState().error).toMatch(/节点|端点|目标/);
  });
});
