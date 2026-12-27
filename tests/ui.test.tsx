import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { BranchDialog } from '../src/components/BranchDialog';
import { DiagnosticsPanel } from '../src/components/DiagnosticsPanel';
import { Toast } from '../src/components/Toast';
import { TopBar } from '../src/components/TopBar';
import { WindowChrome } from '../src/components/WindowChrome';
import { createProject } from '../src/domain/project';
import { NodeInspector } from '../src/features/editor/NodeInspector';
import { NewProjectPanel } from '../src/features/import/NewProjectPanel';
import { MiniMode } from '../src/features/mini-mode/MiniMode';
import { GraphView } from '../src/features/graph/GraphView';
import { SourceView } from '../src/features/source/SourceView';
import { ProjectSidebar } from '../src/features/projects/ProjectSidebar';
import { parseGuide } from '../src/parser';
import { projectRepository } from '../src/storage/repository';
import { useProjectListStore } from '../src/stores/projectListStore';
import { getGraphFocusNodeId, requestCurrentProjectFocus, useUiStore } from '../src/stores/uiStore';
import { useWorkspaceStore } from '../src/stores/workspaceStore';

describe('localized project UI', () => {
  const originalResizeObserver = globalThis.ResizeObserver;
  beforeAll(() => {
    if (!globalThis.ResizeObserver) {
      globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    }
  });
  afterAll(() => {
    globalThis.ResizeObserver = originalResizeObserver;
  });
  afterEach(cleanup);

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.dataset.theme = 'dark';
    useUiStore.setState({ view: 'graph', graphMode: 'play', selectedNodeId: undefined, focusedLine: undefined, focusNodeId: undefined, focusRequest: 0, theme: 'dark', sidebarDrawerOpen: false, inspectorCollapsed: false, diagnosticsOpen: false, diagnosticFilter: 'all', error: undefined, notice: undefined });
    useWorkspaceStore.setState({ project: undefined, diagnostics: [], ignoredDiagnosticIds: [], pendingBranchEdgeIds: [] });
    useProjectListStore.setState({ projects: [], loading: false });
  });

  it('renders the first-run project creator', () => {
    render(<NewProjectPanel/>);
    expect(screen.getByRole('heading', { name: '新建攻略项目' })).toBeInTheDocument();
    const createBtn = screen.getByRole('button', { name: '创建项目' });
    expect(createBtn).toBeEnabled();
    expect(createBtn).toHaveClass('is-inactive');
    expect(screen.getByRole('button', { name: '上传 TXT' })).toBeEnabled();
    expect(screen.getByPlaceholderText('在这里粘贴纯文本攻略…')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('例如：星灯町全路线'), { target: { value: '星灯町' } });
    expect(createBtn).toHaveClass('is-inactive');
    fireEvent.change(screen.getByPlaceholderText('在这里粘贴纯文本攻略…'), { target: { value: '第一章\n步骤甲' } });
    expect(createBtn).not.toHaveClass('is-inactive');
  });

  it('loads a local TXT file into the guide source field', async () => {
    render(<NewProjectPanel/>);
    const file = new File(['第一章\n步骤甲'], '攻略.txt', { type: 'text/plain' });
    Object.defineProperty(file, 'text', { value: () => Promise.resolve('第一章\n步骤甲') });

    fireEvent.change(screen.getByLabelText('上传 TXT 文件'), { target: { files: [file] } });

    await waitFor(() => expect(screen.getByPlaceholderText('在这里粘贴纯文本攻略…')).toHaveValue('第一章\n步骤甲'));
    expect(screen.getByText('已载入：攻略.txt')).toBeInTheDocument();
  });

  it('asks whether to include play progress before exporting', () => {
    const project = createProject('导出测试', '第一章\n步骤甲', parseGuide('第一章\n步骤甲').graph, 7);
    useWorkspaceStore.getState().open(project);
    render(<TopBar/>);

    fireEvent.click(screen.getByRole('button', { name: '导出当前项目' }));

    expect(screen.getByRole('dialog', { name: '导出项目' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '携带游玩进度导出' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '不携带游玩进度导出' })).toBeEnabled();
  });

  it('keeps inline window controls visible when windowed and shows maximize title', async () => {
    localStorage.setItem('galnavi.window-state', JSON.stringify({ width: 900, height: 650, maximized: false }));
    const { container } = render(<WindowChrome/>);

    await waitFor(() => expect(container.querySelector('.window-controls')).toHaveClass('windowed'));
    expect(screen.getByRole('button', { name: '最大化或还原窗口' })).toHaveAttribute('title', '最大化窗口');
    expect(screen.getByRole('button', { name: '关闭窗口' })).toBeEnabled();
  });

  it('keeps inline window controls visible when maximized and shows restore title', async () => {
    localStorage.setItem('galnavi.window-state', JSON.stringify({ width: 1366, height: 768, maximized: true }));
    const { container } = render(<WindowChrome/>);

    await waitFor(() => expect(container.querySelector('.window-controls')).toHaveClass('maximized'));
    expect(screen.getByRole('button', { name: '最大化或还原窗口' })).toHaveAttribute('title', '还原窗口');
  });

  it('saves and closes the active project before opening the project creator', async () => {
    const project = createProject('当前项目', '第一章\n步骤甲', parseGuide('第一章\n步骤甲').graph, 8);
    useWorkspaceStore.getState().open(project);
    useUiStore.setState({ view: 'source' });
    render(<App/>);

    fireEvent.click(screen.getByRole('button', { name: '新建项目' }));

    await waitFor(() => expect(screen.getByRole('heading', { name: '新建攻略项目' })).toBeInTheDocument());
    expect(useWorkspaceStore.getState().project).toBeUndefined();
    expect(screen.queryByText(/最近路径：/)).not.toBeInTheDocument();
    expect((await projectRepository.get(project.id))?.id).toBe(project.id);
  });

  it('shows the project sidebar in edit mode and hides it in play mode', () => {
    const project = createProject('模式测试', '第一章\n步骤甲', parseGuide('第一章\n步骤甲').graph, 9);
    useWorkspaceStore.getState().open(project);
    const { container } = render(<App/>);

    expect(useUiStore.getState().graphMode).toBe('edit');
    expect(screen.getByRole('complementary', { name: '项目栏' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新建项目' })).toBeInTheDocument();
    expect(container.querySelector('.app-shell')).not.toHaveClass('sidebar-hidden');

    fireEvent.click(screen.getByRole('button', { name: '游玩' }));
    expect(screen.queryByRole('complementary', { name: '项目栏' })).not.toBeInTheDocument();
    expect(container.querySelector('.app-shell')).toHaveClass('sidebar-hidden');
    expect(container.querySelector('.project-sidebar')).toHaveClass('mode-hidden');
    expect(container.querySelector('.project-sidebar')).toHaveAttribute('inert');
    expect(container.querySelector('.app-body')?.children).toHaveLength(2);
    expect(container.querySelector('.app-body')?.lastElementChild).toHaveClass('workspace');

    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    expect(screen.getByRole('complementary', { name: '项目栏' })).toBeInTheDocument();
    expect(container.querySelector('.project-sidebar')).not.toHaveClass('mode-hidden');
  });
  it('dismisses source warnings and hides them automatically in play mode', async () => {
    const p = createProject('提示关闭', '旧攻略', parseGuide('旧攻略').graph);
    p.source.parsedRawText = null; useWorkspaceStore.getState().open(p); render(<App/>);
    const dismiss = screen.getByRole('button', { name: '关闭原文同步提示' }); fireEvent.click(dismiss);
    expect(screen.queryByText(/旧项目的原文与路线图关联未知/)).not.toBeInTheDocument();
    useWorkspaceStore.getState().editSource('新的未解析文本');
    await waitFor(() => expect(screen.getByRole('button', { name: '关闭原文同步提示' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '游玩' })); expect(screen.queryByRole('button', { name: '关闭原文同步提示' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '编辑' })); expect(screen.getByRole('button', { name: '关闭原文同步提示' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭原文同步提示' })); fireEvent.click(screen.getByRole('button', { name: '游玩' })); fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    expect(screen.queryByRole('button', { name: '关闭原文同步提示' })).not.toBeInTheDocument();
  });

  it('focuses the current position whenever a project opens and defaults it to the start node', () => {
    const project = createProject('聚焦测试', '第一章\n步骤甲', parseGuide('第一章\n步骤甲').graph, 10);
    const root = project.guide.nodes.find((node) => node.kind === 'root');
    expect(root).toBeDefined();
    expect(project.sessions[0]?.currentNodeId).toBe(root?.id);

    useUiStore.setState({ view: 'source' });
    useWorkspaceStore.getState().open(project);
    expect(useUiStore.getState()).toMatchObject({ view: 'graph', focusNodeId: root?.id, focusRequest: 1 });

    useWorkspaceStore.getState().open(project);
    expect(useUiStore.getState()).toMatchObject({ focusNodeId: root?.id, focusRequest: 2 });
  });

  it('jumps from a warning to its source line', () => {
    useWorkspaceStore.setState({ diagnostics: [{ id: 'warning-1', severity: 'warning', code: 'W_TEST', message: '请检查这一行', sourceRange: { startLine: 7, endLine: 8 }, relatedNodeIds: ['node-1'] }] });
    useUiStore.getState().showDiagnostics('warning');
    render(<DiagnosticsPanel/>);

    fireEvent.click(screen.getByText('请检查这一行'));

    expect(useUiStore.getState()).toMatchObject({ view: 'source', selectedNodeId: 'node-1', focusedLine: 7, diagnosticsOpen: false });
  });

  it('hides an ignored warning while keeping errors visible', () => {
    useWorkspaceStore.setState({ diagnostics: [
      { id: 'warning-1', severity: 'warning', code: 'W_TEST', message: '可忽略警告' },
      { id: 'error-1', severity: 'error', code: 'E_TEST', message: '不可忽略错误' },
    ] });
    useUiStore.getState().showDiagnostics();
    render(<DiagnosticsPanel/>);

    fireEvent.click(screen.getByRole('button', { name: /忽略$/ }));

    expect(screen.queryByText('可忽略警告')).not.toBeInTheDocument();
    expect(screen.getByText('不可忽略错误')).toBeInTheDocument();
    expect(useWorkspaceStore.getState().ignoredDiagnosticIds).toEqual(['warning-1']);
  });

  it('focuses the selected node in edit mode and the progress position in play mode', () => {
    const p = createProject('聚焦模式', '步骤甲\n步骤乙', parseGuide('步骤甲\n步骤乙').graph);
    const current = p.sessions[0]!.currentNodeId!; const selected = p.guide.nodes.at(-1)!.id;
    expect(getGraphFocusNodeId(p, 'edit', selected)).toBe(selected);
    expect(getGraphFocusNodeId(p, 'play', selected)).toBe(current);
    expect(getGraphFocusNodeId(p, 'edit')).toBe(current);
    expect(getGraphFocusNodeId(p, 'edit', 'deleted')).toBe(current);
    useUiStore.setState({ graphMode: 'edit', selectedNodeId: selected, focusNodeId: current });
    expect(requestCurrentProjectFocus(p)).toBe(selected);
    expect(useUiStore.getState()).toMatchObject({ focusNodeId: selected, selectedNodeId: selected });
    useUiStore.getState().setGraphMode('play'); expect(requestCurrentProjectFocus(p)).toBe(current);
    expect(useUiStore.getState().selectedNodeId).toBe(selected);
  });
  it('does not focus hidden or removed nodes', () => {
    const p = createProject('隐藏聚焦', '步骤甲', parseGuide('步骤甲').graph);
    const step = p.guide.nodes.at(-1)!; step.ignored = true;
    expect(getGraphFocusNodeId(p, 'edit', step.id)).toBe(p.sessions[0]!.currentNodeId);
    expect(getGraphFocusNodeId({ ...p, guide: { nodes: [], edges: [] } }, 'play', step.id)).toBeUndefined();
  });
  it('emits a new focus request even for the same current node', () => {
    const ui = useUiStore.getState();
    ui.requestNodeFocus('node-1');
    useUiStore.getState().requestNodeFocus('node-1');

    expect(useUiStore.getState()).toMatchObject({ focusNodeId: 'node-1', focusRequest: 2 });
  });

  it('shows inline validation errors in NewProjectPanel without calling window.alert', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    render(<NewProjectPanel/>);

    fireEvent.click(screen.getByRole('button', { name: '创建项目' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('请先输入项目名称并粘贴攻略文本');

    fireEvent.change(screen.getByPlaceholderText('例如：星灯町全路线'), { target: { value: '测试项目' } });
    fireEvent.click(screen.getByRole('button', { name: '创建项目' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('请先粘贴攻略文本');
    expect(alertSpy).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  it('renames and deletes projects via in-app modals instead of native prompt/confirm', async () => {
    const promptSpy = vi.spyOn(window, 'prompt');
    const confirmSpy = vi.spyOn(window, 'confirm');
    const project = createProject('原名称', '第一章\n步骤甲', parseGuide('第一章\n步骤甲').graph, 11);
    await projectRepository.save(project);
    useWorkspaceStore.getState().open(project);
    useProjectListStore.getState().replaceSummary(project);
    render(<ProjectSidebar visible onNew={() => {}}/>);

    fireEvent.click(screen.getByRole('button', { name: '重命名 原名称' }));
    expect(screen.getByRole('dialog', { name: '重命名项目' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('项目名称'), { target: { value: '新名称' } });
    fireEvent.click(screen.getByRole('button', { name: '保存名称' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '重命名项目' })).not.toBeInTheDocument());
    expect(useWorkspaceStore.getState().project?.title).toBe('新名称');

    fireEvent.click(screen.getByRole('button', { name: '删除 新名称' }));
    expect(screen.getByRole('dialog', { name: '删除项目' })).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(useWorkspaceStore.getState().project).toBeUndefined());
    expect(promptSpy).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
    promptSpy.mockRestore();
    confirmSpy.mockRestore();
  });

  it('renders localized labels in NodeInspector and MiniMode and deletes nodes via modal', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    const project = createProject('标签测试', '第一章\n1. 选项甲\nGOOD END', parseGuide('第一章\n1. 选项甲\nGOOD END').graph, 12);
    useWorkspaceStore.getState().open(project);
    const ending = project.guide.nodes.find((node) => node.kind === 'ending')!;
    useUiStore.getState().selectNode(ending.id);
    const { rerender } = render(<NodeInspector/>);

    expect(screen.getByRole('option', { name: '选择组' })).toHaveValue('choice_group');
    expect(screen.getByRole('option', { name: 'GOOD END' })).toHaveValue('good');

    useUiStore.getState().setGraphMode('play');
    rerender(<NodeInspector/>);
    expect(screen.getByText('结局 · GOOD END')).toBeInTheDocument();

    useUiStore.getState().setGraphMode('edit');
    rerender(<NodeInspector/>);
    fireEvent.click(screen.getByRole('button', { name: '删除节点' }));
    expect(screen.getByRole('dialog', { name: '删除节点' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(useWorkspaceStore.getState().project?.guide.nodes.some((n) => n.id === ending.id)).toBe(false));
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();

    render(<MiniMode/>);
    expect(screen.getByText('起点')).toBeInTheDocument();
  });

  it('displays SAVE -> LOAD arrow direction consistently in NodeInspector for load_reference edges', () => {
    const text = 'SAVE 1\n1. 路线甲\nGOOD END\nLOAD 1\n2. 路线乙\nTRUE END';
    const project = createProject('读档箭头测试', text, parseGuide(text).graph, 15);
    useWorkspaceStore.getState().open(project);
    const saveNode = project.guide.nodes.find((node) => node.kind === 'save')!;
    const loadNode = project.guide.nodes.find((node) => node.kind === 'load')!;

    useUiStore.getState().selectNode(saveNode.id);
    const { rerender } = render(<NodeInspector/>);
    expect(screen.getByText(`→ ${loadNode.label}`)).toBeInTheDocument();

    useUiStore.getState().selectNode(loadNode.id);
    rerender(<NodeInspector/>);
    expect(screen.getByText(`← ${saveNode.label}`)).toBeInTheDocument();
  });

  it('closes ExportDialog, DiagnosticsPanel and BranchDialog with Escape and supports digit shortcuts', () => {
    const project = createProject('分支测试', '1. 路线甲\n2. 路线乙', parseGuide('1. 路线甲\n2. 路线乙').graph, 13);
    useWorkspaceStore.getState().open(project);
    const choiceEdges = project.guide.edges.filter((edge) => edge.kind === 'choice');
    useWorkspaceStore.setState({ pendingBranchEdgeIds: choiceEdges.map((edge) => edge.id) });
    const branch = render(<BranchDialog/>);
    const dialog = screen.getByRole('dialog', { name: '选择下一条路线' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(useWorkspaceStore.getState().pendingBranchEdgeIds).toEqual([]);
    branch.unmount();

    useUiStore.getState().showDiagnostics('all');
    const diag = render(<DiagnosticsPanel/>);
    fireEvent.keyDown(screen.getByRole('dialog', { name: '解析警告与错误' }), { key: 'Escape' });
    expect(useUiStore.getState().diagnosticsOpen).toBe(false);
    diag.unmount();
  });

  it('shows play progress summary in play mode and toggles sidebar drawer with Escape', () => {
    const project = createProject('摘要测试', '第一章\n步骤甲\nGOOD END', parseGuide('第一章\n步骤甲\nGOOD END').graph, 14);
    useWorkspaceStore.getState().open(project);
    useUiStore.setState({ view: 'source' });
    render(<App/>);

    expect(screen.getByRole('button', { name: '重新解析' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '游玩' }));
    expect(screen.queryByRole('button', { name: '重新解析' })).not.toBeInTheDocument();
    expect(screen.getByText(/已完成 0\//)).toBeInTheDocument();
    expect(screen.getByText('结局 0/1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '展开项目栏' }));
    expect(useUiStore.getState().sidebarDrawerOpen).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().sidebarDrawerOpen).toBe(false);
  });

  it('renders semantic toast notices for warning and error tones', () => {
    useUiStore.getState().setNotice('已从备份恢复项目', 'warning');
    const { container } = render(<Toast/>);
    expect(screen.getByRole('status')).toHaveTextContent('已从备份恢复项目');
    expect(container.querySelector('.toast')).toHaveClass('tone-warning');

    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('toggles collapsible inspector in App and updates layout state', () => {
    const project = createProject('折叠测试', '第一章\n步骤甲', parseGuide('第一章\n步骤甲').graph, 16);
    useWorkspaceStore.getState().open(project);
    useUiStore.setState({ view: 'source' });
    const { container } = render(<App/>);

    expect(container.querySelector('.app-shell')).not.toHaveClass('inspector-collapsed');
    fireEvent.click(screen.getByRole('button', { name: '收起右侧详情栏' }));
    expect(container.querySelector('.app-shell')).toHaveClass('inspector-collapsed');
    expect(screen.getByRole('button', { name: '展开右侧详情栏' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '展开右侧详情栏' }));
    expect(container.querySelector('.app-shell')).not.toHaveClass('inspector-collapsed');
  });

  it('lets players advance choices and jump SAVE/LOAD links directly from play-mode NodeInspector', async () => {
    const text = 'SAVE 1\n1. 路线甲\nGOOD END\nLOAD 1\n2. 路线乙\nTRUE END';
    const project = createProject('游玩详情测试', text, parseGuide(text).graph, 17);
    useWorkspaceStore.getState().open(project);
    useUiStore.getState().setGraphMode('play');
    const saveNode = project.guide.nodes.find((node) => node.kind === 'save')!;
    const loadNode = project.guide.nodes.find((node) => node.kind === 'load')!;
    await useWorkspaceStore.getState().setCurrent(saveNode.id);
    useUiStore.getState().selectNode(saveNode.id);

    const { rerender } = render(<NodeInspector/>);
    expect(screen.getByText('关联读档分支')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: loadNode.label })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: loadNode.label }));
    expect(useUiStore.getState().selectedNodeId).toBe(loadNode.id);
    rerender(<NodeInspector/>);
    expect(screen.getByRole('button', { name: new RegExp(`定位对应 SAVE：${saveNode.label}`) })).toBeInTheDocument();

    const choiceGroup = project.guide.nodes.find((node) => node.kind === 'choice_group');
    if (choiceGroup) {
      await useWorkspaceStore.getState().setCurrent(choiceGroup.id);
      useUiStore.getState().selectNode(choiceGroup.id);
      rerender(<NodeInspector/>);
      expect(screen.getByText('选择下一条路线')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /路线甲/ }));
      await waitFor(() => expect(useWorkspaceStore.getState().project?.sessions[0]?.currentNodeId).not.toBe(choiceGroup.id));
    }
  });

  it('shows next-step preview and inline branch options with digit shortcuts in MiniMode', async () => {
    const text = '序章\n1. 前往书店\n2. 去河边';
    const project = createProject('精简测试', text, parseGuide(text).graph, 18);
    useWorkspaceStore.getState().open(project);
    const { rerender } = render(<MiniMode/>);

    expect(screen.getByText(/下一步：序章/)).toBeInTheDocument();
    await useWorkspaceStore.getState().advance();
    await useWorkspaceStore.getState().advance();
    rerender(<MiniMode/>);

    expect(screen.getByText(/选择下一条路线/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '请选择分支' })).toBeDisabled();
    fireEvent.keyDown(window, { key: '2' });
    await waitFor(() => {
      const currentId = useWorkspaceStore.getState().project?.sessions[0]?.currentNodeId;
      const current = useWorkspaceStore.getState().project?.guide.nodes.find((node) => node.id === currentId);
      expect(current?.label).toContain('河边');
    });
  });

  it('filters and focuses nodes via GraphView search popover and toggles legend', () => {
    const text = '# 第一章\nSAVE 1\n1. 前往书店\nGOOD END\nLOAD 1\n2. 去河边\nTRUE END';
    const project = createProject('搜索测试', text, parseGuide(text).graph, 19);
    useWorkspaceStore.getState().open(project);
    useUiStore.getState().setGraphMode('play');
    render(<GraphView/>);

    fireEvent.click(screen.getByRole('button', { name: '查找节点' }));
    const searchInput = screen.getByLabelText('搜索路线图节点');
    fireEvent.change(searchInput, { target: { value: '河边' } });
    const resultButton = screen.getByRole('button', { name: /去河边/ });
    fireEvent.click(resultButton);

    const riverNode = project.guide.nodes.find((node) => node.label.includes('河边'))!;
    expect(useUiStore.getState().selectedNodeId).toBe(riverNode.id);
    expect(useUiStore.getState().focusNodeId).toBe(riverNode.id);

    // Selecting another node clears the stale explicit focus target.
    const saveNode = project.guide.nodes.find((node) => node.kind === 'save')!;
    useUiStore.getState().selectNode(saveNode.id);
    expect(useUiStore.getState().focusNodeId).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: '图例说明' }));
    expect(screen.getByRole('region', { name: '路线图状态图例' })).toBeInTheDocument();
    expect(screen.getByText('读档分支（SAVE → LOAD）')).toBeInTheDocument();
  });

  it('allows advancing directly from a current LOAD node in NodeInspector and MiniMode', async () => {
    const text = 'SAVE 1\n1. 前往书店\nGOOD END\nLOAD 1\n2. 去河边\nTRUE END';
    const project = createProject('读档继续测试', text, parseGuide(text).graph, 20);
    useWorkspaceStore.getState().open(project);
    useUiStore.getState().setGraphMode('play');
    const loadNode = project.guide.nodes.find((node) => node.kind === 'load')!;
    await useWorkspaceStore.getState().setCurrent(loadNode.id);
    useUiStore.getState().selectNode(loadNode.id);

    const mini = render(<MiniMode/>);
    expect(screen.getByText(/读档进入：/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '读档并继续' })).toBeEnabled();
    mini.unmount();

    render(<NodeInspector/>);
    expect(screen.getByText('读档并进入下一步')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /去河边|选择分支/ }));
    await waitFor(() => expect(useWorkspaceStore.getState().project?.sessions[0]?.currentNodeId).not.toBe(loadNode.id));
  });

  it('toggles dark/light theme from TopBar and persists preference', () => {
    render(<TopBar/>);
    fireEvent.click(screen.getByRole('button', { name: '切换到浅色主题' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('galnavi.theme')).toBe('light');

    fireEvent.click(screen.getByRole('button', { name: '切换到深色主题' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('galnavi.theme')).toBe('dark');
  });

  it('supports format cheatsheet, fill-demo preview, and drag-and-drop TXT import in NewProjectPanel', async () => {
    render(<NewProjectPanel/>);
    fireEvent.click(screen.getByRole('button', { name: /格式速查/ }));
    expect(screen.getByRole('region', { name: '推荐攻略格式速查' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '填入示例' }));
    expect(screen.queryByRole('button', { name: '载入示例' })).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('例如：星灯町全路线')).toHaveValue('星灯町体验路线');
    expect((screen.getByPlaceholderText('在这里粘贴纯文本攻略…') as HTMLTextAreaElement).value).toContain('SAVE 1');
    expect(useWorkspaceStore.getState().project).toBeUndefined();

    fireEvent.change(screen.getByPlaceholderText('例如：星灯町全路线'), { target: { value: '' } });
    const file = new File(['第一章\n拖入步骤'], '夏日路线.txt', { type: 'text/plain' });
    Object.defineProperty(file, 'text', { value: () => Promise.resolve('第一章\n拖入步骤') });
    fireEvent.drop(screen.getByPlaceholderText('在这里粘贴纯文本攻略…'), { dataTransfer: { files: [file] } });

    await waitFor(() => expect(screen.getByPlaceholderText('在这里粘贴纯文本攻略…')).toHaveValue('第一章\n拖入步骤'));
    expect(screen.getByPlaceholderText('例如：星灯町全路线')).toHaveValue('夏日路线');
    expect(screen.getByText('已载入：夏日路线.txt')).toBeInTheDocument();
  });

  it('provides source find bar, word wrap toggle, and hides floating StatusBar in SourceView', () => {
    const text = '第一章\n前往书店\n再次前往书店';
    const project = createProject('原文工具测试', text, parseGuide(text).graph, 21);
    useWorkspaceStore.getState().open(project);
    useUiStore.setState({ view: 'source' });

    const app = render(<App/>);
    expect(screen.queryByText(/最近路径：/)).not.toBeInTheDocument();
    app.unmount();

    render(<SourceView/>);
    fireEvent.click(screen.getByRole('button', { name: '查找原文' }));
    fireEvent.change(screen.getByLabelText('查找原文关键词'), { target: { value: '书店' } });
    expect(screen.getByText('1/2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '开启自动换行' }));
    expect(screen.getByRole('textbox', { name: '编辑攻略原文' })).toHaveAttribute('wrap', 'soft');
    expect(document.querySelector('.source-gutter')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '关闭自动换行' }));
    expect(screen.getByRole('textbox', { name: '编辑攻略原文' })).toHaveAttribute('wrap', 'off');
    expect(document.querySelector('.source-gutter')).toBeInTheDocument();
  });
});
