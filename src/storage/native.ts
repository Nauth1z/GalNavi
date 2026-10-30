import { invoke } from '@tauri-apps/api/core';

// Tauri rejects Rust Result errors as strings. Preserve that explanation when
// callers display Error.message; migration failures must not become generic UI errors.
export async function invokeStorage<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try { return await invoke<T>(command, args); }
  catch (error) { throw error instanceof Error ? error : new Error(typeof error === 'string' ? error : '项目存储操作失败'); }
}
