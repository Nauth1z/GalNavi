// Uses the installed browser and CDP, with a new isolated profile. No user data.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import assert from 'node:assert/strict';

const appVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const artifactDir = resolve(process.argv[2] ?? `docs/upgrade-2026-10-27`);

const browserPath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const profile = mkdtempSync(join(tmpdir(), 'galnavi-upgrade-ui-'));
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '1421', '--strictPort'], { windowsHide: true, stdio: 'ignore' });
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1366,900', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check, label) => { for (let i = 0; i < 300; i++) { const value = await check(); if (value) return value; await pause(100); } throw new Error(`Timeout: ${label}`); };
let socket;
try {
  console.log('Waiting for isolated browser');
  await until(() => existsSync(join(profile, 'DevToolsActivePort')), 'browser CDP');
  const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
  console.log(`CDP port ${port}`);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }));
  let seq = 0; const pending = new Map(); const remoteRequests = [];
  socket.addEventListener('message', ({ data }) => { const message = JSON.parse(data); if (message.id) { const callback = pending.get(message.id); pending.delete(message.id); if (message.error) callback.reject(new Error(JSON.stringify(message.error))); else callback.resolve(message.result); } if (message.method === 'Network.requestWillBeSent' && /^https?:/.test(message.params.request.url) && !message.params.request.url.startsWith('http://127.0.0.1:1421')) remoteRequests.push(message.params.request.url); });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 60000); pending.set(id, { resolve: (value) => { clearTimeout(timeout); resolve(value); }, reject: (error) => { clearTimeout(timeout); reject(error); } }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => { const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ': ' + result.exceptionDetails.exception?.description); return result.result.value; };
  const click = (label) => evaluate(`(() => { const button = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === ${JSON.stringify(label)} || b.textContent.trim() === ${JSON.stringify(label)}); if (!button) throw new Error('Button not found: '+${JSON.stringify(label)}); button.click(); return true; })()`);
  const key = async (letter, modifiers = 0) => { const code = letter.length === 1 ? letter.toUpperCase().charCodeAt(0) : letter === 'Escape' ? 27 : 9; await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: letter, code: letter.length === 1 ? `Key${letter.toUpperCase()}` : letter, windowsVirtualKeyCode: code, modifiers }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: letter, windowsVirtualKeyCode: code, modifiers }); };
  const enter = async (selector, text) => { await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`); await key('a', 2); await cdp('Input.insertText', { text }); };
  const screenshot = async (name) => { const result = await cdp('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(artifactDir, `${name}.png`), Buffer.from(result.data, 'base64')); };
  await cdp('Page.enable'); await cdp('Network.enable');
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  console.log('Waiting for Vite');
  await until(async () => { try { return (await fetch('http://127.0.0.1:1421')).ok; } catch { return false; } }, 'Vite');
  await cdp('Page.navigate', { url: 'http://127.0.0.1:1421' });
  await until(() => evaluate(`!!document.querySelector('[aria-label="关于 GalNavi"]')`), 'app');


  mkdirSync(artifactDir, { recursive: true });
  const staleText = readFileSync('tests/fixtures/upgrade-020-stale-progress-schema1.json', 'utf8');
  const healthyText = readFileSync('tests/fixtures/upgrade-020-healthy-schema1.json', 'utf8');
  const stale = JSON.parse(staleText); const healthy = JSON.parse(healthyText);
  const storageKey = 'galnavi.project.' + stale.id;
  const stored = () => evaluate(`JSON.parse(localStorage.getItem(${JSON.stringify(storageKey)}))`);
  const install = async (text, backup) => {
    await evaluate(`localStorage.clear(); localStorage.setItem(${JSON.stringify(storageKey)}, ${JSON.stringify(text)}); ${backup ? `localStorage.setItem(${JSON.stringify(storageKey + '.bak')}, ${JSON.stringify(backup)})` : ''}`);
    await cdp('Page.reload');
    await until(() => evaluate(`!!document.querySelector('.project-open')`), 'legacy project listed');
  };
  const openProject = async () => {
    await evaluate("document.querySelector('.project-open').click()");
    await until(() => evaluate("!!document.querySelector('.view-tabs')"), 'legacy project opened');
    await until(async () => (await stored()).schemaVersion === 3, 'migration saved');
  };
  const selectLine = async (line) => {
    await click('原文');
    await until(() => evaluate(`!!document.querySelector('textarea[aria-label="编辑攻略原文"]')`), 'source editor');
    await until(() => evaluate(`[...document.querySelectorAll('.source-gutter span')].some(n => n.textContent === ${JSON.stringify(String(line))})`), 'source line rendered');
    await evaluate(`[...document.querySelectorAll('.source-gutter span')].find(n => n.textContent === ${JSON.stringify(String(line))}).click()`);
    await until(() => evaluate("!!document.querySelector('.inspector input')"), 'node inspector');
  };

  await install(staleText, JSON.stringify({ ...stale, title: '旧备份不可覆盖当前图' }));
  assert.match(await evaluate("document.querySelector('.project-open').textContent"), /失效引用/);
  await openProject(); let project = await stored();
  assert.deepEqual(project.guide, stale.guide); assert.equal(project.title, stale.title);
  assert.equal(project.sessions[0].currentNodeId, stale.sessions[0].currentNodeId);
  assert.match(await evaluate("document.querySelector('[role=alert]').textContent"), /第一周目.*旧回退历史/);
  assert.ok(await evaluate(`Object.keys(localStorage).some(k => k.includes('.migration.') && localStorage.getItem(k) === ${JSON.stringify(staleText)})`));
  await until(() => evaluate("!!document.querySelector('[data-node-id]')"), 'legacy graph rendered');
  await screenshot('legacy-progress-repair-notice');
  await evaluate("document.querySelector('[role=alert] button').click()");
  await selectLine(3);
  assert.equal(await evaluate("(() => { const e=document.querySelector('.source-edit-area textarea'); return e.value.slice(e.selectionStart,e.selectionEnd); })()"), '步骤乙');
  const revised = stale.source.rawText.replace('步骤乙', 'SAVE 7');
  await enter('textarea[aria-label="编辑攻略原文"]', revised);
  await until(async () => (await stored()).source.rawText === revised, 'first edited source saved');
  project = await stored(); const changedNode = project.guide.nodes.find(n => n.id === 'step-dwt5la');
  assert.equal(changedNode.label, 'SAVE 7'); assert.equal(changedNode.kind, 'step');
  assert.deepEqual(project.guide.edges, stale.guide.edges);
  assert.equal(project.source.parsedRawText, null); assert.equal(project.source.historicalRawText, stale.source.rawText);
  await screenshot('legacy-first-source-edit');
  const saved = project; await cdp('Page.reload');
  await until(() => evaluate("!!document.querySelector('.project-open')"), 'saved project listed');
  await openProject(); assert.deepEqual(await stored(), saved);

  await install(healthyText); await openProject(); project = await stored();
  assert.deepEqual(project.guide, healthy.guide); assert.deepEqual(project.sessions, healthy.sessions);
  assert.equal(project.source.rawText, healthy.source.rawText);
  await selectLine(2); await screenshot('healthy-legacy-preserved');
  await enter('.inspector input', '独立人工图标题');
  await until(async () => (await stored()).guide.nodes.find(n => n.id === 'step-112ukle').label === '独立人工图标题', 'manual graph edit');
  assert.equal((await stored()).source.rawText, healthy.source.rawText);
  const healthyRevised = healthy.source.rawText.replace('步骤甲', '步骤甲修订');
  await enter('textarea[aria-label="编辑攻略原文"]', healthyRevised);
  await until(async () => (await stored()).source.rawText === healthyRevised, 'healthy first source edit saved');
  project = await stored(); const manual = project.guide.nodes.find(n => n.id === 'step-112ukle');
  assert.equal(manual.label, '步骤甲修订'); assert.equal(manual.detail, '必须保留的人工备注');
  assert.deepEqual(manual.position, { x:321, y:654 });
  assert.deepEqual(project.guide.edges, healthy.guide.edges); assert.deepEqual(project.sessions, healthy.sessions);
  await screenshot('healthy-source-sync-keeps-notes');
  assert.deepEqual(remoteRequests, []);
  writeFileSync(join(artifactDir, 'ui-results.json'), JSON.stringify({
    appVersion, date: '2026-10-27', historicalRef: 'fa81444',
    checks: ['legacy stale primary and stale backup: no rollback', 'visible per-session repair notice and exact independent original',
      'node line selection and first source edit without reparse', 'saved draft reopens unchanged',
      'healthy graph/notes/layout/edges/progress retained', 'manual graph title does not write source; source edit still synchronizes'],
    limits: ['Isolated production Chromium UI and browser repository; native disk I/O is covered by Rust temporary-directory tests, not an installer upgrade.',
      'Large-file capacity uses memory repository/native storage tests; browser per-origin storage quotas remain platform dependent.']
  }, null, 2) + '\n');
  console.log('Upgrade UI verification passed: ' + artifactDir);

} finally {
  socket?.close(); browser.kill(); server.kill(); await pause(500);
  // Only the unique temporary profile created above is removed.
  assert.ok(resolve(profile).startsWith(resolve(tmpdir()) + sep) && basename(profile).startsWith('galnavi-upgrade-ui-'));
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may hold files briefly. */ }
}
