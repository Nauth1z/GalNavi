import { beforeEach, describe, expect, it } from 'vitest';
import { desktopPlatform, isWindowPositionVisible, sanitizeWindowState } from '../src/platform/desktop';

describe('desktop window state', () => {
  beforeEach(() => localStorage.clear());

  it('persists the lock state in the browser adapter', async () => {
    await desktopPlatform.setAlwaysOnTop(true);
    expect(await desktopPlatform.getWindowState()).toMatchObject({ alwaysOnTop: true });

    await desktopPlatform.setAlwaysOnTop(false);
    expect(await desktopPlatform.getWindowState()).toMatchObject({ alwaysOnTop: false });
  });

  it('rejects Windows minimized (-32000, -32000) and off-screen monitor coordinates', () => {
    const primary = [{ x: 0, y: 0, width: 1920, height: 1080 }];
    expect(isWindowPositionVisible(-32000, -32000, 1180, 760, primary)).toBe(false);
    expect(isWindowPositionVisible(2400, 100, 1180, 760, primary)).toBe(false);
    expect(isWindowPositionVisible(120, 80, 1180, 760, primary)).toBe(true);
    expect(isWindowPositionVisible(-8, -8, 1920, 1040, primary)).toBe(true);
  });

  it('preserves previous valid geometry when sanitizing minimized or zero-sized window state', () => {
    const previous = { width: 1200, height: 800, x: 150, y: 90, maximized: false, alwaysOnTop: false };
    const sanitized = sanitizeWindowState({ width: 0, height: 0, x: -32000, y: -32000, maximized: false, alwaysOnTop: true }, previous);
    expect(sanitized).toEqual({ width: 1200, height: 800, x: 150, y: 90, maximized: false, alwaysOnTop: true });
  });
});
