import { Copy, Minus, Square, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { desktopPlatform } from '../platform/desktop';
import { useUiStore } from '../stores/uiStore';

export function useWindowControls() {
  const setError = useUiStore((state) => state.setError);
  const [maximized, setMaximized] = useState(false);

  const run = useCallback(
    (action: () => Promise<void>, label: string) =>
      void action().catch((error: unknown) =>
        setError(`${label}失败：${error instanceof Error ? error.message : '窗口权限不可用'}`),
      ),
    [setError],
  );

  const refreshMaximized = useCallback(
    () =>
      void desktopPlatform
        .getWindowState()
        .then((state) => setMaximized(state.maximized === true))
        .catch(() => setMaximized(false)),
    [],
  );

  useEffect(() => {
    refreshMaximized();
    window.addEventListener('resize', refreshMaximized);
    return () => window.removeEventListener('resize', refreshMaximized);
  }, [refreshMaximized]);

  const toggleWindowSize = useCallback(async () => {
    await desktopPlatform.toggleMaximize();
    refreshMaximized();
  }, [refreshMaximized]);

  return { maximized, run, toggleWindowSize };
}

export function WindowChrome({
  maximized,
  onMinimize,
  onToggleMaximize,
  onClose,
}: {
  maximized?: boolean;
  onMinimize?: () => void;
  onToggleMaximize?: () => void;
  onClose?: () => void;
} = {}) {
  const internal = useWindowControls();
  const isMaximized = maximized ?? internal.maximized;
  const minimize = onMinimize ?? (() => internal.run(() => desktopPlatform.minimize(), '最小化窗口'));
  const toggleMaximize = onToggleMaximize ?? (() => internal.run(internal.toggleWindowSize, '切换窗口大小'));
  const close = onClose ?? (() => internal.run(() => desktopPlatform.close(), '关闭窗口'));

  return (
    <nav className={`window-controls ${isMaximized ? 'maximized' : 'windowed'}`} aria-label="窗口控制">
      <button
        className="icon-button"
        title="最小化"
        aria-label="最小化窗口"
        onMouseDown={(event) => event.stopPropagation()}
        onClick={minimize}
      >
        <Minus size={15}/>
      </button>
      <button
        className="icon-button"
        title={isMaximized ? '还原窗口' : '最大化窗口'}
        aria-label="最大化或还原窗口"
        onMouseDown={(event) => event.stopPropagation()}
        onClick={toggleMaximize}
      >
        {isMaximized ? <Copy size={13}/> : <Square size={13}/>}
      </button>
      <button
        className="icon-button window-close"
        title="关闭"
        aria-label="关闭窗口"
        onMouseDown={(event) => event.stopPropagation()}
        onClick={close}
      >
        <X size={16}/>
      </button>
    </nav>
  );
}
