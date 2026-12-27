import { LogicalPosition, LogicalSize, availableMonitors, getCurrentWindow, primaryMonitor, type Monitor } from '@tauri-apps/api/window';

export interface WindowState { width: number; height: number; x?: number; y?: number; maximized?: boolean; alwaysOnTop?: boolean }
export interface DesktopPlatform {
  setAlwaysOnTop(enabled: boolean): Promise<void>;
  enterMiniMode(): Promise<void>;
  exitMiniMode(): Promise<void>;
  getWindowState(): Promise<WindowState>;
  saveWindowState(state: WindowState): Promise<void>;
  startDragging(): Promise<void>;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
}

export interface MonitorBounds { x: number; y: number; width: number; height: number }

const browserStateKey = 'galnavi.window-state';
const DEFAULT_WIDTH = 1180;
const DEFAULT_HEIGHT = 760;
const MIN_WIDTH = 720;
const MIN_HEIGHT = 560;
const OFF_SCREEN_LIMIT = 10000;

function readStoredWindowState(): WindowState | undefined {
  try {
    const raw = localStorage.getItem(browserStateKey);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<WindowState>;
    if (!parsed || typeof parsed !== 'object') return undefined;
    return {
      width: Number.isFinite(parsed.width) && (parsed.width as number) >= 100 ? (parsed.width as number) : DEFAULT_WIDTH,
      height: Number.isFinite(parsed.height) && (parsed.height as number) >= 100 ? (parsed.height as number) : DEFAULT_HEIGHT,
      x: isPlausibleCoordinate(parsed.x) ? parsed.x : undefined,
      y: isPlausibleCoordinate(parsed.y) ? parsed.y : undefined,
      maximized: typeof parsed.maximized === 'boolean' ? parsed.maximized : undefined,
      alwaysOnTop: typeof parsed.alwaysOnTop === 'boolean' ? parsed.alwaysOnTop : undefined,
    };
  } catch {
    return undefined;
  }
}

export function isPlausibleCoordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < OFF_SCREEN_LIMIT;
}

export function toLogicalMonitorBounds(monitor: Pick<Monitor, 'position' | 'size' | 'scaleFactor'>): MonitorBounds {
  const factor = monitor.scaleFactor > 0 ? monitor.scaleFactor : 1;
  return {
    x: monitor.position.x / factor,
    y: monitor.position.y / factor,
    width: monitor.size.width / factor,
    height: monitor.size.height / factor,
  };
}

/**
 * Ensures at least part of the window's top bar is visible on an available monitor,
 * preventing Windows minimized (-32000, -32000) or disconnected-display coordinates
 * from placing the window off-screen.
 */
export function isWindowPositionVisible(
  x: number | undefined,
  y: number | undefined,
  width: number,
  height: number,
  monitors: MonitorBounds[],
): boolean {
  if (!isPlausibleCoordinate(x) || !isPlausibleCoordinate(y)) return false;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 100 || height < 100) return false;
  if (monitors.length === 0) return true;
  const titleBarHeight = Math.min(46, height);
  return monitors.some((monitor) => {
    const overlapX = Math.min(x + width, monitor.x + monitor.width) - Math.max(x, monitor.x);
    const overlapY = Math.min(y + titleBarHeight, monitor.y + monitor.height) - Math.max(y, monitor.y);
    return overlapX >= 80 && overlapY >= 20;
  });
}

export function sanitizeWindowState(state: WindowState, fallback?: WindowState): WindowState {
  const validSize = Number.isFinite(state.width) && Number.isFinite(state.height) && state.width >= 100 && state.height >= 100;
  const validPosition = isPlausibleCoordinate(state.x) && isPlausibleCoordinate(state.y);
  return {
    width: validSize ? state.width : (fallback?.width ?? DEFAULT_WIDTH),
    height: validSize ? state.height : (fallback?.height ?? DEFAULT_HEIGHT),
    x: validPosition ? state.x : fallback?.x,
    y: validPosition ? state.y : fallback?.y,
    maximized: state.maximized,
    alwaysOnTop: state.alwaysOnTop,
  };
}

class BrowserPlatform implements DesktopPlatform {
  async setAlwaysOnTop(enabled: boolean) {
    const current = await this.getWindowState(); await this.saveWindowState({ ...current, alwaysOnTop: enabled });
  }
  async enterMiniMode() { /* CSS-only preview */ }
  async exitMiniMode() { /* CSS-only preview */ }
  async getWindowState(): Promise<WindowState> { return readStoredWindowState() ?? { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT }; }
  async saveWindowState(state: WindowState) {
    const safe = sanitizeWindowState(state, readStoredWindowState());
    localStorage.setItem(browserStateKey, JSON.stringify(safe));
  }
  async startDragging() { /* unavailable in browser */ }
  async minimize() { /* unavailable in browser */ }
  async toggleMaximize() { /* unavailable in browser */ }
  async close() { /* unavailable in browser */ }
}

class TauriDesktopPlatform implements DesktopPlatform {
  private previous: WindowState = { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
  async setAlwaysOnTop(enabled: boolean) {
    await getCurrentWindow().setAlwaysOnTop(enabled);
    await this.saveWindowState({ ...await this.getWindowState(), alwaysOnTop: enabled });
  }
  async enterMiniMode() {
    this.previous = await this.getWindowState();
    const window = getCurrentWindow();
    if (this.previous.maximized) await window.unmaximize();
    await window.setMinSize(new LogicalSize(360, 220));
    await window.setSize(new LogicalSize(420, 260));
    await window.setAlwaysOnTop(true);
  }
  async exitMiniMode() {
    const window = getCurrentWindow();
    const width = Math.max(MIN_WIDTH, this.previous.width);
    const height = Math.max(MIN_HEIGHT, this.previous.height);
    const monitors = (await availableMonitors().catch(() => [])).map(toLogicalMonitorBounds);
    await window.setMinSize(undefined);
    await window.setSize(new LogicalSize(width, height));
    if (isWindowPositionVisible(this.previous.x, this.previous.y, width, height, monitors)) {
      await window.setPosition(new LogicalPosition(this.previous.x!, this.previous.y!));
    }
    await window.setMinSize(new LogicalSize(MIN_WIDTH, MIN_HEIGHT));
    await window.setAlwaysOnTop(this.previous.alwaysOnTop ?? false);
    if (this.previous.maximized) await window.maximize();
  }
  async getWindowState(): Promise<WindowState> {
    const window = getCurrentWindow();
    const [size, position, maximized, alwaysOnTop, minimized] = await Promise.all([
      window.innerSize(),
      window.outerPosition(),
      window.isMaximized(),
      window.isAlwaysOnTop(),
      window.isMinimized().catch(() => false),
    ]);
    const previous = readStoredWindowState();
    if (minimized) {
      return {
        width: previous?.width ?? DEFAULT_WIDTH,
        height: previous?.height ?? DEFAULT_HEIGHT,
        x: previous?.x,
        y: previous?.y,
        maximized: previous?.maximized ?? false,
        alwaysOnTop,
      };
    }
    const factor = await window.scaleFactor();
    const candidate: WindowState = {
      width: size.width / factor,
      height: size.height / factor,
      x: position.x / factor,
      y: position.y / factor,
      maximized,
      alwaysOnTop,
    };
    return sanitizeWindowState(candidate, previous);
  }
  async saveWindowState(state: WindowState) {
    const safe = sanitizeWindowState(state, readStoredWindowState());
    localStorage.setItem(browserStateKey, JSON.stringify(safe));
  }
  async startDragging() { await getCurrentWindow().startDragging(); }
  async minimize() { await getCurrentWindow().minimize(); }
  async toggleMaximize() { await getCurrentWindow().toggleMaximize(); }
  async close() { await getCurrentWindow().close(); }
}

export const desktopPlatform: DesktopPlatform = window.__TAURI_INTERNALS__ ? new TauriDesktopPlatform() : new BrowserPlatform();

export async function restoreWindowState(): Promise<void> {
  if (!window.__TAURI_INTERNALS__) return;
  try {
    const state = readStoredWindowState();
    if (!state) return;
    const windowHandle = getCurrentWindow();
    const width = Math.max(MIN_WIDTH, state.width);
    const height = Math.max(MIN_HEIGHT, state.height);
    const monitors = (await availableMonitors().catch(() => [])).map(toLogicalMonitorBounds);

    await windowHandle.setSize(new LogicalSize(width, height));
    if (isWindowPositionVisible(state.x, state.y, width, height, monitors)) {
      await windowHandle.setPosition(new LogicalPosition(state.x!, state.y!));
    } else {
      const primary = (await primaryMonitor().catch(() => null)) ?? (monitors.length ? null : undefined);
      const fallbackMonitor = primary ? toLogicalMonitorBounds(primary) : monitors[0];
      const safeX = fallbackMonitor ? Math.round(fallbackMonitor.x + Math.max(0, (fallbackMonitor.width - width) / 2)) : 80;
      const safeY = fallbackMonitor ? Math.round(fallbackMonitor.y + Math.max(0, (fallbackMonitor.height - height) / 2)) : 60;
      await windowHandle.setPosition(new LogicalPosition(safeX, safeY));
      localStorage.setItem(browserStateKey, JSON.stringify({ ...state, width, height, x: safeX, y: safeY }));
    }
    await windowHandle.setAlwaysOnTop(state.alwaysOnTop ?? false);
    if (state.maximized) await windowHandle.maximize();
  } catch { /* retain Tauri defaults when stale window data is invalid */ }
}

export async function watchWindowState(): Promise<() => void> {
  if (!window.__TAURI_INTERNALS__) return () => undefined;
  const windowHandle = getCurrentWindow(); let timer: number | undefined;
  const schedule = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void desktopPlatform.getWindowState().then((state) => desktopPlatform.saveWindowState(state)).catch(() => undefined), 250);
  };
  const [unlistenResize, unlistenMove] = await Promise.all([windowHandle.onResized(schedule), windowHandle.onMoved(schedule)]);
  return () => { window.clearTimeout(timer); unlistenResize(); unlistenMove(); };
}
