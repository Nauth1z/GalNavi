import { writeBarrier } from '../storage/writeBarrier';
import { create } from 'zustand';
import type { GalNaviProject } from '../domain/model';
// Resolve baseline positions without importing the workspace store (which depends on UI).
let sourceLineForNode = (_nodeId?: string, originalLine?: number): number | undefined => originalLine;
export const setSourceLocationResolver = (resolveLine: typeof sourceLineForNode) => { sourceLineForNode = resolveLine; };

export type WorkspaceView = 'graph' | 'source';
export type GraphMode = 'play' | 'edit';
export type DiagnosticFilter = 'all' | 'warning' | 'error';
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
  diagnosticsOpen: boolean;
  diagnosticFilter: DiagnosticFilter;
  error?: string;
  setView: (view: WorkspaceView) => void;
  setGraphMode: (mode: GraphMode) => void;
  selectNode: (nodeId?: string, line?: number) => void;
  selectSourceLine: (nodeId: string | undefined, currentLine: number) => void;
  requestNodeFocus: (nodeId: string) => void;
  setMiniMode: (enabled: boolean) => void;
  setAlwaysOnTop: (enabled: boolean) => void;
  showDiagnostics: (filter?: DiagnosticFilter) => void;
  hideDiagnostics: () => void;
  setError: (error?: string) => void;
}

export const useUiStore = create<UiState>((set) => ({
  view: 'graph', graphMode: 'play', sourceLocationMissing: false, focusRequest: 0, miniMode: false, alwaysOnTop: false, diagnosticsOpen: false, diagnosticFilter: 'all',
  setView: (view) => set((state) => {
    if (view !== 'source') return { view };
    const focusedLine = state.focusedLine ?? sourceLineForNode(state.selectedNodeId);
    return { view, focusedLine, sourceLocationMissing: Boolean(state.selectedNodeId && focusedLine === undefined) };
  }),
  setGraphMode: (graphMode) => set({ graphMode }),
  selectNode: (selectedNodeId, originalLine) => {
    const focusedLine = sourceLineForNode(selectedNodeId, originalLine);
    set({ selectedNodeId, focusedLine, sourceLocationMissing: Boolean((selectedNodeId || originalLine !== undefined) && focusedLine === undefined) });
  },
  selectSourceLine: (selectedNodeId, focusedLine) => set({ selectedNodeId, focusedLine, sourceLocationMissing: false }),
  requestNodeFocus: (focusNodeId) => set((state) => ({ focusNodeId, focusRequest: state.focusRequest + 1 })),
  setMiniMode: (miniMode) => { if (!writeBarrier.closing) set({ miniMode }); },
  setAlwaysOnTop: (alwaysOnTop) => set({ alwaysOnTop }),
  showDiagnostics: (diagnosticFilter = 'all') => set({ diagnosticsOpen: true, diagnosticFilter }),
  hideDiagnostics: () => set({ diagnosticsOpen: false }),
  setError: (error) => set({ error }),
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
