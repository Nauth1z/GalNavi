import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { BUILD_VERSION, GITHUB_URL } from '../config/app';

export const applicationVersion = () => window.__TAURI_INTERNALS__ ? getVersion() : Promise.resolve(BUILD_VERSION);
export async function openGitHub() {
  if (window.__TAURI_INTERNALS__) await invoke('open_github');
  else {
    window.open(GITHUB_URL, '_blank', 'noopener,noreferrer');
  }
}
