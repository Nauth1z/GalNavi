import { create } from 'zustand';
import type { GalNaviProject } from '../domain/model';
import { projectRepository, summarize, type ProjectSummary } from '../storage/repository';

interface ProjectListState {
  projects: ProjectSummary[];
  loading: boolean;
  refresh: () => Promise<void>;
  replaceSummary: (project: GalNaviProject) => void;
  removeSummary: (id: string) => void;
}
const changedSummaries = new Map<string, ProjectSummary | undefined>();
let refreshVersion = 0;

export const useProjectListStore = create<ProjectListState>((set) => ({
  projects: [], loading: true,
  refresh: async () => {
    const version = ++refreshVersion; changedSummaries.clear(); set({ loading: true });
    try { const projects = await projectRepository.list(); if (version !== refreshVersion) return; const entries = new Map(projects.map((p) => [p.id, p])); for (const [id, summary] of changedSummaries) { if (summary) entries.set(id, summary); else entries.delete(id); } set({ projects: [...entries.values()].sort((a, b) => b.updatedAt - a.updatedAt) }); }
    finally { if (version === refreshVersion) set({ loading: false }); }
  },
  replaceSummary: (project) => { const summary = summarize(project); changedSummaries.set(project.id, summary); set((state) => ({ projects: [summary, ...state.projects.filter((item) => item.id !== project.id)].sort((a, b) => b.updatedAt - a.updatedAt) })); },
  removeSummary: (id) => { changedSummaries.set(id, undefined); set((state) => ({ projects: state.projects.filter((item) => item.id !== id) })); },
}));
