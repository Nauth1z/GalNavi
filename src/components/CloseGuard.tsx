import { useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { saveQueue } from '../storage/saveQueue';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { Modal } from './Modal';
import { desktopPlatform } from '../platform/desktop';
import { useWriteBarrier, writeBarrier } from '../storage/writeBarrier';

export function CloseGuard() {
  const [error, setError] = useState<string>(); const [busy, setBusy] = useState(false); const running = useRef(false);
  const closing = useWriteBarrier((state) => state.closing);
  const finish = async () => { if (window.__TAURI_INTERNALS__) await getCurrentWindow().destroy(); };
  const attempt = async () => {
    if (running.current) return;
    writeBarrier.beginClose();
    running.current = true; setBusy(true);
    try {
      await writeBarrier.drain(); await saveQueue.flushAll();
      if (window.__TAURI_INTERNALS__) await desktopPlatform.saveWindowState(await desktopPlatform.getWindowState());
      await writeBarrier.drain(); await saveQueue.flushAll();
      if (saveQueue.hasPendingWrites || writeBarrier.hasPendingOperations) throw new Error('仍有未完成的写入，窗口未关闭');
      await finish(); setError(undefined);
    }
    catch (reason) { setError(`待保存内容仍保留在内存：${reason instanceof Error ? reason.message : '保存失败'}`); }
    finally { running.current = false; setBusy(false); }
  };
  const resume = () => { if (running.current) return; writeBarrier.continueEditing(); setError(undefined); };
  const discard = async () => {
    if (running.current) return; running.current = true; setBusy(true); writeBarrier.beginClose();
    try { saveQueue.cancelPendingTimers(); await writeBarrier.drain().catch(() => undefined); await saveQueue.waitForRunning(); await finish(); }
    catch (reason) { setError(`窗口未关闭：${reason instanceof Error ? reason.message : '关闭失败'}`); }
    finally { running.current = false; setBusy(false); }
  };
  const handler = useRef(attempt); handler.current = attempt;
  useEffect(() => {
    let disposed = false; let unlisten: (() => void) | undefined;
    if (window.__TAURI_INTERNALS__) void getCurrentWindow().onCloseRequested((event) => { event.preventDefault(); void handler.current(); }).then((stop) => { if (disposed) stop(); else unlisten = stop; });
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (window.__TAURI_INTERNALS__) return;
      const current = useWorkspaceStore.getState();
      void saveQueue.flushAll().catch(() => undefined);
      if (saveQueue.hasPendingWrites || writeBarrier.hasPendingOperations || current.rebuilding) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => { disposed = true; unlisten?.(); window.removeEventListener('beforeunload', beforeUnload); };
  }, []);
  if (!closing && !error) return null;
  if (!error) return <Modal title="正在保存并关闭" busy onClose={() => {}}><p role="status">正在等待项目操作和保存完成，请稍候…</p></Modal>;
  return <Modal title="关闭前保存失败" onClose={resume} busy={busy}><p role="alert">{error}</p><p>最新内容仍在内存。重试会保存最新修改；明确放弃会丢失尚未写入磁盘的内容。</p><div className="dialog-actions"><button data-initial-focus disabled={busy} onClick={resume}>继续编辑</button><button disabled={busy} onClick={() => void attempt()}>重试保存并退出</button><button className="danger" disabled={busy} onClick={() => void discard()}>放弃未保存内容并退出</button></div></Modal>;
}
