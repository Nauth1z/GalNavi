// Review-specific artifacts: never writes the historical verification reports.
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
const temp = mkdtempSync(join(tmpdir(), 'galnavi-review-20261026-'));
const appVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const artifacts = resolve(process.argv[2] ?? `docs/release-${appVersion}/review`); mkdirSync(artifacts, { recursive: true });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (check, label) => { for (let i = 0; i < 300; i++) { if (await check()) return; await pause(100); } throw Error(`Timeout: ${label}`); };
let browser; let socket; let server;
try {
  await build({ entryPoints: ['tests/review-ui/harness.tsx'], bundle: true, outfile: join(temp, 'app.js'), jsx: 'automatic', format: 'esm', alias: { '@tauri-apps/api/window': resolve('tests/review-ui/window.ts'), tailwindcss: resolve('node_modules/tailwindcss/index.css') }, loader: { '.svg': 'dataurl' }, define: { __APP_VERSION__: JSON.stringify(appVersion), 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent' });
  server = createServer((req, res) => {
    if (req.url === '/app.js' || req.url === '/app.css') { res.setHeader('Content-Type', req.url.endsWith('.js') ? 'text/javascript' : 'text/css'); res.end(readFileSync(join(temp, req.url.slice(1)))); }
    else res.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${server.address().port}`;
  browser = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--no-first-run', '--disable-gpu', '--remote-debugging-port=0', `--user-data-dir=${join(temp, 'profile')}`, '--window-size=1366,900', 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  await until(() => existsSync(join(temp, 'profile/DevToolsActivePort')), 'Chrome');
  const port = readFileSync(join(temp, 'profile/DevToolsActivePort'), 'utf8').split('\n')[0];
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); socket = new WebSocket(pages.find((p) => p.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => socket.addEventListener('open', r, { once: true })); let seq = 0; const pending = new Map();
  socket.addEventListener('message', ({ data }) => { const m = JSON.parse(data); if (!m.id) return; const cb = pending.get(m.id); pending.delete(m.id); if (m.error) cb.reject(Error(JSON.stringify(m.error))); else cb.resolve(m.result); });
  const cdp = (method, params = {}) => new Promise((resolveCall, reject) => { const id = ++seq; pending.set(id, { resolve: resolveCall, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => { const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text); return result.result.value; };
  const click = (label) => evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)} || b.getAttribute('aria-label') === ${JSON.stringify(label)}); if (!b) throw Error('Missing button'); b.click(); })()`);
  const enter = async (selector, value) => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', windowsVirtualKeyCode: 65, modifiers: 2 }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', windowsVirtualKeyCode: 65, modifiers: 2 });
    await cdp('Input.insertText', { text: value });
  };
  const screenshot = async (name) => { const result = await cdp('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(artifacts, `${name}.png`), Buffer.from(result.data, 'base64')); };
  await cdp('Page.enable'); await cdp('Page.navigate', { url }); await until(() => evaluate('!!window.review && !!document.querySelector(".source-editor")'), 'harness');
  console.log('Checking source synchronization and later manual notes');
  await enter('[aria-label="编辑攻略原文"]', '第一章修改\n步骤甲\n步骤乙');
  await enter('.inspector textarea', '新增人工备注');
  await enter('[aria-label="编辑攻略原文"]', '第一章再次修改\n补充原文详情\n步骤甲\n步骤乙');
  await until(() => evaluate('window.review.snapshot().detail === "新增人工备注\\n补充原文详情"'), 'merged details');
  await until(() => evaluate('document.querySelector(".source-gutter").dataset.lineCount === "4"'), 'source line numbers');
  await screenshot('manual-note-sync');
  console.log('Checking cross-project target reset');
  await evaluate(`(() => { const select = document.querySelector('[aria-label="新连接的目标节点"]'); select.value = select.options[1].value; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  assert.equal(await evaluate(`document.querySelector('[aria-label="添加连接"]').disabled`), false);
  await click('打开项目 B'); await until(() => evaluate(`document.querySelector('[aria-label="添加连接"]').disabled`), 'stale target disabled');
  assert.equal(await evaluate(`document.querySelector('[aria-label="新连接的目标节点"]').value`), ''); await screenshot('project-target-reset');
  console.log('Checking delayed close boundary');
  await enter('[aria-label="编辑攻略原文"]', '关闭前最后原文'); await evaluate('window.review.delayWindow(); window.review.close(); window.review.close()');
  await until(() => evaluate('window.review.snapshot().windowWaiting'), 'window-state capture');
  const before = await evaluate('window.review.snapshot()'); await evaluate('window.review.tryEdit()');
  assert.equal((await evaluate('window.review.snapshot()')).rawText, before.rawText); await screenshot('close-barrier');
  await evaluate('window.review.releaseWindow()'); await until(() => evaluate('window.review.snapshot().destroyed === 1'), 'single destroy');
  const closed = await evaluate('window.review.snapshot()'); assert.equal(JSON.parse(closed.stored).source.rawText, before.rawText); assert.equal(closed.pending, false);
  console.log('Checking close failure and continue/discard controls');
  await evaluate('window.review.resumeFixture()'); await click('复位验证界面');
  await enter('[aria-label="编辑攻略原文"]', '保存失败时保留的内容'); await evaluate('window.review.failSave(true); window.review.close()');
  await until(() => evaluate('document.querySelector("[role=alert]")?.textContent.includes("模拟保存失败")'), 'save failure');
  await screenshot('close-failure'); await click('继续编辑'); assert.equal((await evaluate('window.review.snapshot()')).closing, false);
  await enter('[aria-label="编辑攻略原文"]', '继续编辑的新内容'); await evaluate('window.review.close()');
  await until(() => evaluate('!![...document.querySelectorAll("button")].find(b => b.textContent === "放弃未保存内容并退出")'), 'discard');
  await click('放弃未保存内容并退出'); await until(() => evaluate('window.review.snapshot().destroyed === 2'), 'explicit discard');
  assert.equal((await evaluate('window.review.snapshot()')).saveStatus, 'failed');
  writeFileSync(join(artifacts, 'ui-results.json'), JSON.stringify({ date: '2026-10-26', passed: true, checks: ['actual React source editor and inspector preserve later manual notes', 'mounted inspector clears cross-project connection target', 'native-event adapter delays window-state capture after save', 'late edits blocked; one destroy and latest stored revision', 'failure retains latest memory; continue restores interaction; explicit discard'], limits: ['Chromium renders real components with an isolated browser repository and a native-window test adapter; no OS window or real user data is used.'] }, null, 2) + '\n');
  console.log(`Review UI verification passed. Artifacts: ${artifacts}`);
} finally {
  socket?.close(); browser?.kill(); server?.close(); await pause(500);
  assert.ok(resolve(temp).startsWith(resolve(tmpdir()) + sep) && temp.includes('galnavi-review-20261026-'));
  try { rmSync(temp, { recursive: true, force: true }); } catch { /* Chrome can briefly hold only this isolated profile. */ }
}
