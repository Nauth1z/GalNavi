import { writeBarrier } from '../storage/writeBarrier';
import { create } from 'zustand';
import type { GalNaviProject } from '../domain/model';
// Resolve baseline positions without importing the workspace store (which depends on UI).
let sourceLineForNode = (_nodeId?: string, originalLine?: number): number | undefined => originalLine;
export const setSourceLocationResolver = (resolveLine: typeof sourceLineForNode) => { sourceLineForNode = resolveLine; };

export type WorkspaceView = 'graph' | 'source';
export type GraphMode = 'play' | 'edit';
export type DiagnosticFilter = 'all' | 'warning' | 'error';
export type NoticeTone = 'info' | 'success' | 'warning' | 'error';
export type AppTheme = 'dark' | 'light';
export interface UiNotice { id: number; message: string; tone: NoticeTone }

const THEME_STORAGE_KEY = 'galnavi.theme';

export function loadInitialTheme(): AppTheme {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function applyDocumentTheme(theme: AppTheme): void {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = theme;
  }
}

function persistTheme(theme: AppTheme): void {
  applyDocumentTheme(theme);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch { /* ignore storage quota or privacy mode errors */ }
}

let nextNoticeId = 1;

interface UiState {
  view: WorkspaceView;
  graphMode: GraphMode;
  selectedNodeId?: string;
  focusedLine?: number;
  sourceLocationMissing: boolean;
  focusNodeId?: string;
  focusRequest: number;
  miniMode: boolean;
  alwaysOnTop: boolean;
  theme: AppTheme;
  sidebarDrawerOpen: boolean;
  inspectorCollapsed: boolean;
  diagnosticsOpen: boolean;
  diagnosticFilter: DiagnosticFilter;
  error?: string;
  notice?: UiNotice;
  setView: (view: WorkspaceView) => void;
  setGraphMode: (mode: GraphMode) => void;
  selectNode: (nodeId?: string, line?: number) => void;
  selectSourceLine: (nodeId: string | undefined, currentLine: number) => void;
  requestNodeFocus: (nodeId: string) => void;
  setMiniMode: (enabled: boolean) => void;
  setAlwaysOnTop: (enabled: boolean) => void;
  setTheme: (theme: AppTheme) => void;
  toggleTheme: () => void;
  setSidebarDrawerOpen: (open: boolean) => void;
  toggleSidebarDrawer: () => void;
  setInspectorCollapsed: (collapsed: boolean) => void;
  toggleInspector: () => void;
  showDiagnostics: (filter?: DiagnosticFilter) => void;
  hideDiagnostics: () => void;
  setError: (error?: string) => void;
  setNotice: (message?: string, tone?: NoticeTone) => void;
}

export const useUiStore = create<UiState>((set) => ({
  view: 'graph', graphMode: 'play', sourceLocationMissing: false, focusRequest: 0, miniMode: false, alwaysOnTop: false, theme: loadInitialTheme(), sidebarDrawerOpen: false, inspectorCollapsed: false, diagnosticsOpen: false, diagnosticFilter: 'all',
  setView: (view) => set((state) => {
    if (view !== 'source') return { view };
    const focusedLine = state.focusedLine ?? sourceLineForNode(state.selectedNodeId);
    return { view, focusedLine, sourceLocationMissing: Boolean(state.selectedNodeId && focusedLine === undefined) };
  }),
  setGraphMode: (graphMode) => set((state) => ({ graphMode, focusNodeId: undefined, sidebarDrawerOpen: graphMode === 'play' ? false : state.sidebarDrawerOpen })),
  selectNode: (selectedNodeId, originalLine) => {
    const focusedLine = sourceLineForNode(selectedNodeId, originalLine);
    set({ selectedNodeId, focusNodeId: undefined, focusedLine, sourceLocationMissing: Boolean((selectedNodeId || originalLine !== undefined) && focusedLine === undefined) });
  },
  selectSourceLine: (selectedNodeId, focusedLine) => set({ selectedNodeId, focusNodeId: undefined, focusedLine, sourceLocationMissing: false }),
  requestNodeFocus: (focusNodeId) => set((state) => ({ focusNodeId, focusRequest: state.focusRequest + 1 })),
  setMiniMode: (miniMode) => { if (!writeBarrier.closing) set({ miniMode, sidebarDrawerOpen: false }); },
  setAlwaysOnTop: (alwaysOnTop) => set({ alwaysOnTop }),
  setTheme: (theme) => { persistTheme(theme); set({ theme }); },
  toggleTheme: () => set((state) => {
    const next: AppTheme = state.theme === 'dark' ? 'light' : 'dark';
    persistTheme(next);
    return { theme: next };
  }),
  setSidebarDrawerOpen: (sidebarDrawerOpen) => set({ sidebarDrawerOpen }),
  toggleSidebarDrawer: () => set((state) => ({ sidebarDrawerOpen: !state.sidebarDrawerOpen })),
  setInspectorCollapsed: (inspectorCollapsed) => set({ inspectorCollapsed }),
  toggleInspector: () => set((state) => ({ inspectorCollapsed: !state.inspectorCollapsed })),
  showDiagnostics: (diagnosticFilter = 'all') => set({ diagnosticsOpen: true, diagnosticFilter }),
  hideDiagnostics: () => set({ diagnosticsOpen: false }),
  setError: (error) => set({ error, notice: error ? { id: nextNoticeId++, message: error, tone: 'error' } : undefined }),
  setNotice: (message, tone = 'info') => set({
    error: message && tone === 'error' ? message : undefined,
    notice: message ? { id: nextNoticeId++, message, tone } : undefined,
  }),
}));

export function getGraphFocusNodeId(project: Pick<GalNaviProject, 'guide' | 'sessions' | 'activeSessionId'>, mode: GraphMode, selectedNodeId?: string): string | undefined {
  const visible = project.guide.nodes.filter((node) => !node.ignored);
  if (mode === 'edit' && visible.some((node) => node.id === selectedNodeId)) return selectedNodeId;
  const session = project.sessions.find((item) => item.id === project.activeSessionId) ?? project.sessions[0];
  return visible.find((node) => node.id === session?.currentNodeId)?.id ?? visible.find((node) => node.kind === 'root')?.id ?? visible[0]?.id;
}

export function requestCurrentProjectFocus(project: GalNaviProject): string | undefined {
  const ui = useUiStore.getState(); const target = getGraphFocusNodeId(project, ui.graphMode, ui.selectedNodeId);
  if (!target) return undefined;
  useUiStore.setState((state) => ({ view: 'graph', focusNodeId: target, focusRequest: state.focusRequest + 1 }));
  return target;
}
