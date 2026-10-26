// Real NSIS cover-install/restart check with a distinct product and bundle ID.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const config = JSON.parse(readFileSync('tests/desktop-isolation.conf.json', 'utf8'));
const appVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const artifactDir = resolve(process.argv[2] ?? `docs/release-${appVersion}`); mkdirSync(artifactDir, { recursive: true });
assert.equal(config.identifier, 'com.galnavi.verification.20261022'); assert.equal(config.productName, 'GalNaviVerification');
const installDir = resolve('.verification/install'); assert.ok(installDir.startsWith(resolve('.verification') + '\\'));
mkdirSync(installDir, { recursive: true });
const installer = resolve(`src-tauri/target/release/bundle/nsis/${config.productName}_${appVersion}_x64-setup.exe`);
assert.ok(existsSync(installer), 'Build the isolation installer first');
const dataDir = join(process.env.APPDATA, config.identifier, 'projects');
const run = (exe, args) => new Promise((resolveRun, reject) => { const child = spawn(exe, args, { windowsHide: true, stdio: 'ignore' }); child.on('error', reject); child.on('exit', (code) => code === 0 ? resolveRun() : reject(new Error(`Process exited ${code}: ${exe}`))); });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (check, label) => { for (let i = 0; i < 300; i++) { try { const result = await check(); if (result) return result; } catch { /* startup/navigation */ } await pause(100); } throw new Error(`Timeout: ${label}`); };
let app; let socket;
const launch = async () => {
  app = spawn(join(installDir, 'galnavi.exe'), [], { windowsHide: true, stdio: 'ignore', env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9224' } });
  const targets = await until(async () => { const result = await (await fetch('http://127.0.0.1:9224/json/list')).json(); return result.some((t) => t.type === 'page') ? result : undefined; }, 'WebView2');
  socket = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r) => socket.addEventListener('open', r, { once: true }));
  let id = 0; const pending = new Map();
  socket.addEventListener('message', ({ data }) => { const result = JSON.parse(data); if (result.id) { const callback = pending.get(result.id); pending.delete(result.id); if (result.error) callback.reject(new Error(JSON.stringify(result.error))); else callback.resolve(result.result); } });
  const cdp = (method, params = {}) => new Promise((resolveCall, reject) => { const key = ++id; const timer = setTimeout(() => reject(new Error(`CDP timeout ${method}`)), 15000); pending.set(key, { resolve: (result) => { clearTimeout(timer); resolveCall(result); }, reject }); socket.send(JSON.stringify({ id: key, method, params })); });
  const evaluate = async (expression) => { const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text); return result.result.value; };
  await until(() => evaluate(`!!window.__TAURI_INTERNALS__?.invoke && !!document.querySelector('[aria-label="关于 GalNavi"]')`), 'Tauri app');
  return { evaluate, cdp, invoke: (command, args = {}) => evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`) };
};
const close = async (driver) => {
  const exited = new Promise((r) => app.once('exit', r));
  await driver.evaluate(`document.querySelector('[aria-label="关闭窗口"]').click()`); await exited; socket?.close(); await pause(700);
};

try {
  console.log('Installing isolated product'); await run(installer, ['/S', `/D=${installDir}`]);
  let driver = await launch();
  const built = await build({ stdin: { contents: "export { createProject } from './src/domain/project'; export { parseGuide } from './src/parser'; export { advanceProgress } from './src/domain/progress';", resolveDir: process.cwd() }, bundle: true, platform: 'node', format: 'esm', write: false });
  const api = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
  const raw = '序章\n步骤甲\nSAVE 1\n1. 甲路线\nGOOD END\nLOAD 1\n2. 乙路线\nBAD END';
  const original = api.createProject('隔离旧版项目', raw, api.parseGuide(raw).graph, 1);
  original.id = 'isolated-upgrade-fixture';
  original.guide.nodes = original.guide.nodes.map((node, index) => ({ ...node, label: node.kind === 'step' ? '保留的人工标题' : node.label, userEdited: node.kind === 'step', position: { x: index * 20, y: index * 100 } }));
  original.sessions[0] = api.advanceProgress(original.sessions[0], original.guide).session;
  const legacy = JSON.parse(JSON.stringify({ ...original, schemaVersion: 1, source: { rawText: raw, format: 'plain_text' } }));
  await driver.invoke('save_project', { projectId: legacy.id, contents: JSON.stringify(legacy) });
  await driver.cdp('Page.reload'); await until(() => driver.evaluate(`!!document.querySelector('.project-open')`), 'legacy list'); await driver.evaluate(`document.querySelector('.project-open').click()`);
  await until(() => driver.evaluate(`!!document.querySelector('.view-tabs')`), 'migrated project');
  let persisted = JSON.parse((await driver.invoke('read_project', { projectId: legacy.id })).contents);
  assert.equal(persisted.schemaVersion, 2); assert.equal(persisted.source.parsedRawText, null); assert.deepEqual(persisted.guide, legacy.guide); assert.deepEqual(persisted.sessions, legacy.sessions);
  assert.ok(readdirSync(dataDir).some((name) => name.includes('.migration-')));
  // Create a pending source edit through the real desktop editor and immediately close.
  await driver.evaluate(`[...document.querySelectorAll('button')].find(button => button.textContent.trim() === '原文').click()`);
  await until(() => driver.evaluate(`!!document.querySelector('[aria-label="编辑攻略原文"]')`), 'desktop source');
  await driver.evaluate(`document.querySelector('[aria-label="编辑攻略原文"]').focus()`);
  await driver.cdp('Input.insertText', { text: '尚未重新解析的桌面草稿\n' });
  await close(driver);
  persisted = JSON.parse(readFileSync(join(dataDir, `${legacy.id}.json`), 'utf8')); assert.ok(persisted.source.rawText.includes('尚未重新解析的桌面草稿')); assert.deepEqual(persisted.guide, legacy.guide); assert.deepEqual(persisted.sessions, legacy.sessions);
  console.log('Cover-installing isolated product'); await run(installer, ['/S', `/D=${installDir}`]);
  driver = await launch();
  const after = JSON.parse((await driver.invoke('read_project', { projectId: legacy.id })).contents); assert.deepEqual(after, persisted);
  assert.equal(await driver.invoke('plugin:app|version'), appVersion);
  await close(driver);
  const script = readFileSync('src-tauri/target/release/nsis/x64/installer.nsi', 'utf8');
  assert.match(script, /\$DeleteAppDataCheckboxState = 1[\s\S]{0,100}\$UpdateMode <> 1[\s\S]{0,600}RmDir \/r "\$APPDATA\\\$\{BUNDLEID\}"/);
  writeFileSync(join(artifactDir, 'desktop-verification.json'), JSON.stringify({ appVersion, productName: config.productName, identifier: config.identifier, installer, installDir, dataDir, checks: ['real silent NSIS install', 'schema 1 migration with independent backup', 'manual title, layout, LOAD references and progress preserved', 'pending source flushed by native close guard', 'real silent NSIS cover install', 'restart preserves draft, graph and progress', 'actual packaged version', 'generated NSIS cleanup conditional'], limitations: ['Same-version isolated cover installation, not a historical 0.1.0 binary upgrade; actual OS IME and system-browser launch were not automated.'] }, null, 2) + '\n');
  console.log('Desktop install, migration, close and restart checks passed');
} finally {
  socket?.close(); if (app && app.exitCode === null) app.kill();
  const uninstaller = join(installDir, 'uninstall.exe'); if (existsSync(uninstaller)) { try { await run(uninstaller, ['/S']); } catch { /* preserve test evidence */ } }
}
