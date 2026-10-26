import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { CloseGuard } from '../../src/components/CloseGuard';
import { SourceView } from '../../src/features/source/SourceView';
import { NodeInspector } from '../../src/features/editor/NodeInspector';
import { createProject } from '../../src/domain/project';
import { parseGuide } from '../../src/parser';
import { useWorkspaceStore as workspace } from '../../src/stores/workspaceStore';
import { useUiStore } from '../../src/stores/uiStore';
import { saveQueue } from '../../src/storage/saveQueue';
import { projectRepository } from '../../src/storage/repository';
import { writeBarrier } from '../../src/storage/writeBarrier';
import { desktopPlatform, type WindowState } from '../../src/platform/desktop';
import { nativeReview } from './window';
import '../../src/styles.css';

const text = '第一章\n步骤甲\n步骤乙';
const a = createProject('隔离项目 A', text, parseGuide(text).graph);
const b = createProject('隔离项目 B', text, parseGuide(text).graph);
const open = (project: typeof a) => { workspace.getState().open(project); useUiStore.getState().selectNode(project.guide.nodes[1]!.id); useUiStore.getState().setView('source'); };
open(a);
let failSave = false; const save = projectRepository.save.bind(projectRepository);
projectRepository.save = async (project) => { if (failSave) throw new Error('隔离仓储模拟保存失败'); await save(project); };
let delayWindow = false; let releaseWindow: (() => void) | undefined;
desktopPlatform.getWindowState = async () => {
  if (delayWindow) await new Promise<void>((resolve) => { releaseWindow = resolve; });
  return { width: 1366, height: 900 } satisfies WindowState;
};
// Repository/platform selection above deliberately used the browser adapter.
window.__TAURI_INTERNALS__ = {};
Object.assign(window, { review: {
  close: () => nativeReview.close(),
  failSave: (value: boolean) => { failSave = value; },
  delayWindow: () => { delayWindow = true; },
  releaseWindow: () => { delayWindow = false; releaseWindow?.(); },
  resumeFixture: () => { writeBarrier.continueEditing(); },
  tryEdit: () => { workspace.getState().editSource('关闭期间不应接受的修改'); },
  snapshot: () => {
    const p = workspace.getState().project!;
    return { id: p.id, rawText: p.source.rawText, detail: p.guide.nodes[1]?.detail, closing: writeBarrier.closing, destroyed: nativeReview.destroyed, windowWaiting: Boolean(releaseWindow), pending: saveQueue.hasPendingWrites, saveStatus: workspace.getState().saveStatus, stored: localStorage.getItem(`galnavi.project.${p.id}`) };
  },
} });

function Harness() {
  const project = workspace((state) => state.project)!; const [generation, setGeneration] = useState(0);
  return <div style={{ padding: 20 }}>
    <h1>GalNavi · 2026-10-26 隔离界面回归</h1>
    <p>真实组件、独立浏览器仓储；窗口事件使用测试适配器。</p>
    <nav style={{ display: 'flex', gap: 12, margin: '16px 0' }}>
      <button onClick={() => open(a)}>打开项目 A</button><button onClick={() => open(b)}>打开项目 B</button>
      <button onClick={() => nativeReview.close()}>模拟原生关闭请求</button>
      <button onClick={() => { writeBarrier.continueEditing(); setGeneration(generation + 1); }}>复位验证界面</button>
      <strong>{project.title}</strong>
    </nav>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 320px', height: 620 }}><SourceView/><NodeInspector/></div>
    <CloseGuard key={generation}/>
  </div>;
}
createRoot(document.getElementById('root')!).render(<Harness/>);
