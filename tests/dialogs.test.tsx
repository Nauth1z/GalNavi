import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TopBar } from '../src/components/TopBar';
import { ReparseDialog } from '../src/components/ReparseDialog';
import { DiagnosticsPanel } from '../src/components/DiagnosticsPanel';
import { SourceView } from '../src/features/source/SourceView';
import { createProject } from '../src/domain/project';
import { parseGuide } from '../src/parser';
import { useWorkspaceStore } from '../src/stores/workspaceStore';
import { useUiStore } from '../src/stores/uiStore';
import * as about from '../src/platform/about';
import { BUILD_VERSION, GITHUB_URL } from '../src/config/app';
import { saveQueue } from '../src/storage/saveQueue';
import { projectRepository } from '../src/storage/repository';
import { exportProjectJson } from '../src/storage/serialization';

describe('source, reparse and about interactions', () => {
  beforeEach(() => { localStorage.clear(); useWorkspaceStore.getState().close(); useWorkspaceStore.setState({ rebuilding: false }); });
  afterEach(async () => { cleanup(); vi.restoreAllMocks(); await saveQueue.flushAll(); });
  it('opens About without a project, reads metadata and restores keyboard focus', async () => {
    const network = vi.spyOn(window, 'fetch'); render(<TopBar/>);
    const entry = screen.getByRole('button', { name: '关于 GalNavi' }); entry.focus(); fireEvent.click(entry);
    expect(await screen.findByText(`版本 ${BUILD_VERSION}`)).toBeInTheDocument();
    expect(screen.queryByLabelText('GitHub 项目地址')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '关闭' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'GitHub 项目' })).toHaveLength(1);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'GitHub 项目' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(document.activeElement).toBe(entry); expect(network).not.toHaveBeenCalled();
  });
  it('shows external browser errors and retains a copyable repository address', async () => {
    vi.spyOn(about, 'openGitHub').mockRejectedValue(new Error('系统浏览器失败')); render(<TopBar/>); fireEvent.click(screen.getByRole('button', { name: '关于 GalNavi' })); fireEvent.click(screen.getByRole('button', { name: 'GitHub 项目' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('打开 GitHub 失败'); expect(screen.getByLabelText('GitHub 项目地址')).toHaveValue(GITHUB_URL);
  });
  it('focuses Cancel and cancellation leaves edited source, graph and progress intact', () => {
    const p = createProject('取消测试', '旧攻略', parseGuide('旧攻略').graph); useWorkspaceStore.getState().open(p); useWorkspaceStore.getState().editSource('新原文'); const before = useWorkspaceStore.getState().project;
    const close = vi.fn(); render(<ReparseDialog onClose={close}/>); expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消' })); fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }); expect(close).toHaveBeenCalledOnce(); expect(useWorkspaceStore.getState().project).toBe(before);
  });
  it('keeps Chinese composition and text shortcuts inside the editor', async () => {
    const p = createProject('输入测试', '旧攻略', parseGuide('旧攻略').graph); useWorkspaceStore.getState().open(p); const graphUndo = vi.fn(); window.addEventListener('keydown', graphUndo);
    render(<SourceView/>); const editor = screen.getByRole('textbox', { name: '编辑攻略原文' });
    fireEvent.compositionStart(editor); fireEvent.change(editor, { target: { value: '中文输入\n粘贴文本' } }); fireEvent.keyDown(editor, { key: 'z', ctrlKey: true, isComposing: true }); fireEvent.compositionEnd(editor);
    expect(graphUndo).not.toHaveBeenCalled(); expect(useWorkspaceStore.getState().project?.guide.nodes.find((node) => node.kind === 'step')).toMatchObject({ label: '中文输入', detail: '粘贴文本' }); expect(useWorkspaceStore.getState().project?.source.rawText).toBe('中文输入\n粘贴文本');
    window.removeEventListener('keydown', graphUndo);
    useUiStore.getState().selectNode(p.guide.nodes[0]?.id, 2); expect(useUiStore.getState().focusedLine).toBeUndefined();
    await waitFor(() => expect(document.querySelectorAll('.source-gutter span')).toHaveLength(2));
  });
  it('locates a selected node on source entry and re-entry, including distant lines', () => {
    const text = Array.from({ length: 120 }, (_, index) => `步骤 ${index + 1}`).join('\n');
    const p = createProject('节点原文定位', text, parseGuide(text).graph); useWorkspaceStore.getState().open(p);
    const node = p.guide.nodes.find((item) => item.source && item.source.startLine > 80)!;
    useUiStore.getState().selectNode(node.id); useUiStore.getState().setView('source');
    const first = render(<SourceView/>); const area = screen.getByRole('textbox', { name: '编辑攻略原文' }) as HTMLTextAreaElement;
    expect(area.value.slice(area.selectionStart, area.selectionEnd)).toBe(`步骤 ${node.source!.startLine}`);
    expect(area.scrollTop).toBeGreaterThan(0); first.unmount();
    useUiStore.setState({ selectedNodeId: node.id, focusedLine: undefined, view: 'graph' }); useUiStore.getState().setView('source');
    render(<SourceView/>); const reopened = screen.getByRole('textbox', { name: '编辑攻略原文' }) as HTMLTextAreaElement;
    expect(reopened.value.slice(reopened.selectionStart, reopened.selectionEnd)).toBe(`步骤 ${node.source!.startLine}`);
  });
  it('selects a legacy historical source line with a persistent explanation', () => {
    const text = '第一章\n步骤甲\n步骤乙'; const p = createProject('旧项目定位', text, parseGuide(text).graph);
    p.source.parsedRawText = null; useWorkspaceStore.getState().open(p);
    const node = p.guide.nodes.find((n) => n.source?.startLine === 3)!;
    useUiStore.getState().selectNode(node.id); useUiStore.getState().setView('source');
    render(<SourceView/>); const area = screen.getByRole('textbox', { name: '编辑攻略原文' }) as HTMLTextAreaElement;
    expect(area.value.slice(area.selectionStart, area.selectionEnd)).toBe('步骤乙');
    expect(screen.getByText(/历史行号仅供参考/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '攻略原文' })).toHaveAttribute('data-source-location', 'historical');
    expect(useWorkspaceStore.getState().project?.guide).toBe(p.guide); expect(useWorkspaceStore.getState().project?.sessions).toBe(p.sessions);
  });
  it('explains unavailable historical lines without jumping to another line', () => {
    const p = createProject('越界定位', '只有一行', parseGuide('只有一行').graph); p.source.parsedRawText = null;
    useWorkspaceStore.getState().open(p); useUiStore.getState().selectNode(p.guide.nodes[0]!.id, 20);
    render(<SourceView/>);
    expect(screen.getByRole('status')).toHaveTextContent('超出当前原文范围');
    const area = screen.getByRole('textbox', { name: '编辑攻略原文' }) as HTMLTextAreaElement;
    expect(area.selectionStart).toBe(area.selectionEnd);
  });
  it('adjusts historical diagnostic rows after editing and falls back to the graph only for deleted text', () => {
    const text = '第一章\n步骤甲'; const p = createProject('旧诊断', text, parseGuide(text).graph); p.source.parsedRawText = null;
    const node = p.guide.nodes.find((n) => n.source?.startLine === 2)!;
    useWorkspaceStore.getState().open(p, [{ id: 'historical-warning', code: 'OLD', message: '旧诊断测试', severity: 'warning', sourceRange: { startLine: 2, endLine: 2 }, relatedNodeIds: [node.id] }]);
    useUiStore.getState().showDiagnostics('all'); const first = render(<DiagnosticsPanel/>);
    fireEvent.click(screen.getByText('旧诊断测试'));
    expect(useUiStore.getState().view).toBe('source'); expect(useUiStore.getState().focusedLine).toBe(2); first.unmount();
    useWorkspaceStore.getState().editSource(`新增\n${text}`); useUiStore.getState().showDiagnostics('all'); const second = render(<DiagnosticsPanel/>);
    fireEvent.click(screen.getByText('旧诊断测试'));
    expect(useUiStore.getState().view).toBe('source'); expect(useUiStore.getState().focusedLine).toBe(3); second.unmount();
    useWorkspaceStore.getState().editSource('第一章'); useUiStore.getState().showDiagnostics('all'); render(<DiagnosticsPanel/>);
    fireEvent.click(screen.getByText('旧诊断测试'));
    expect(useUiStore.getState().view).toBe('graph'); expect(useUiStore.getState().selectedNodeId).toBe(node.id); expect(useUiStore.getState().focusedLine).toBeUndefined();
  });
  it.each([false, true])('edits one node then locates another node without rebuilding (legacy=%s)', async (legacy) => {
    const text = '第一章\n步骤甲\n步骤乙\nGOOD END'; const p = createProject('连续编辑定位', text, parseGuide(text).graph);
    if (legacy) p.source.parsedRawText = null;
    const firstNode = p.guide.nodes.find((n) => n.source?.startLine === 2)!; const secondNode = p.guide.nodes.find((n) => n.source?.startLine === 3)!;
    useWorkspaceStore.getState().open(p); useUiStore.getState().selectNode(firstNode.id); useUiStore.getState().setView('source');
    const first = render(<SourceView/>);
    fireEvent.change(screen.getByRole('textbox', { name: '编辑攻略原文' }), { target: { value: '第一章\n修改后的甲\n补充一行\n步骤乙\nGOOD END' } });
    expect(useUiStore.getState().focusedLine).toBeUndefined(); first.unmount();
    useUiStore.getState().setView('graph'); useUiStore.getState().selectNode(secondNode.id, secondNode.source!.startLine); useUiStore.getState().setView('source');
    const second = render(<SourceView/>); const area = screen.getByRole('textbox', { name: '编辑攻略原文' }) as HTMLTextAreaElement;
    expect(area.value.slice(area.selectionStart, area.selectionEnd)).toBe('步骤乙'); expect(useUiStore.getState().focusedLine).toBe(4);
    await waitFor(() => expect(document.querySelector('.source-gutter')).toHaveAttribute('data-line-count', '5'));
    fireEvent.click([...document.querySelectorAll('.source-gutter span')].find((el) => el.textContent === '4')!);
    expect(useUiStore.getState().selectedNodeId).toBe(secondNode.id); expect(useUiStore.getState().focusedLine).toBe(4);
    second.unmount(); await saveQueue.flush(p.id);
    useWorkspaceStore.getState().close(); saveQueue.release(p.id); useWorkspaceStore.getState().open((await projectRepository.get(p.id))!);
    useUiStore.getState().selectNode(secondNode.id); useUiStore.getState().setView('source'); render(<SourceView/>);
    const reopened = screen.getByRole('textbox', { name: '编辑攻略原文' }) as HTMLTextAreaElement;
    expect(reopened.value.slice(reopened.selectionStart, reopened.selectionEnd)).toBe('步骤乙');
    const reopenedGuide = useWorkspaceStore.getState().project!.guide;
    expect(reopenedGuide.nodes.find((node) => node.id === firstNode.id)).toMatchObject({ label: '修改后的甲', detail: '补充一行', kind: firstNode.kind });
    expect(reopenedGuide.nodes.map((node) => node.id)).toEqual(p.guide.nodes.map((node) => node.id));
    expect(reopenedGuide.edges).toEqual(p.guide.edges); expect(useWorkspaceStore.getState().project?.sessions).toEqual(p.sessions);
  });
  it('defaults conflicting imports to a copy and keeps the latest local draft', async () => {
    const p = createProject('导入冲突', '旧攻略', parseGuide('旧攻略').graph); await projectRepository.save(p); useWorkspaceStore.getState().open(p); useWorkspaceStore.getState().editSource('本机最新草稿');
    const file = new File([exportProjectJson(p)], 'backup.json', { type: 'application/json' }); Object.defineProperty(file, 'text', { value: async () => exportProjectJson(p) });
    const { container } = render(<TopBar/>); fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
    await screen.findByRole('dialog', { name: '项目 ID 冲突' }); expect(document.activeElement).toBe(screen.getByRole('button', { name: '导入为副本' }));
    fireEvent.click(screen.getByRole('button', { name: '导入为副本' })); await waitFor(() => expect(useWorkspaceStore.getState().project?.id).not.toBe(p.id));
    expect((await projectRepository.get(p.id))?.source.rawText).toBe('本机最新草稿'); expect(useWorkspaceStore.getState().project?.source.rawText).toBe('旧攻略');
  });
  it('requires a second replacement confirmation and creates an independent backup', async () => {
    const p = createProject('替换确认', '旧攻略', parseGuide('旧攻略').graph); await projectRepository.save(p); useWorkspaceStore.getState().open(p); useWorkspaceStore.getState().editSource('本机最新草稿');
    const file = new File([exportProjectJson(p)], 'backup.json'); Object.defineProperty(file, 'text', { value: async () => exportProjectJson(p) });
    const { container } = render(<TopBar/>); fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
    await screen.findByRole('dialog', { name: '项目 ID 冲突' }); fireEvent.click(screen.getByRole('button', { name: '替换现有项目' })); expect(screen.getByRole('dialog', { name: '确认替换现有项目' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认替换现有项目' })); await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const backupKey = Object.keys(localStorage).find((key) => key.includes('.replacement.'))!; expect(JSON.parse(localStorage.getItem(backupKey)!).source.rawText).toBe('本机最新草稿');
  });
});
