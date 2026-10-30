// Installs only a separately identified, hidden verification product. Never reads production data.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { accessSync, constants, existsSync, statSync, mkdirSync, readFileSync, writeFileSync, readdirSync, copyFileSync, rmSync, rmdirSync } from 'node:fs';
import { resolve, join, sep } from 'node:path';
import assert from 'node:assert/strict';
const args = process.argv.slice(2); const preflightOnly = args.includes('--preflight');
const outputArgs = args.filter((arg) => arg !== '--preflight');
assert.ok(outputArgs.length <= 1 && outputArgs.every((arg) => !arg.startsWith('-')), 'Usage: node scripts/verify-storage-desktop.mjs [output-directory] [--preflight]');
assert.equal(process.platform, 'win32', 'Desktop verification requires Windows');
assert.ok(Number(process.versions.node.split('.')[0]) >= 22, 'Desktop verification requires Node.js 22 or newer');
for (const name of ['APPDATA', 'LOCALAPPDATA']) assert.ok(process.env[name]?.trim(), `Missing required environment variable: ${name}`);
function requireFiles(paths) {
  const missing = paths.filter((path) => { try { accessSync(path, constants.R_OK); return !statSync(path).isFile(); } catch { return true; } });
  assert.equal(missing.length, 0, `Missing or unreadable verification inputs:\n${missing.join('\n')}\nRun from the repository root, install dependencies with npm ci, and build the isolated installer before verification.`);
}
function readJson(path) {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object');
    return value;
  }
  catch (error) { throw new Error(`Invalid JSON input ${path}: ${error.message}`, { cause: error }); }
}
const fixturePaths = ['tests/fixtures/upgrade-020-healthy-schema1.json', 'tests/fixtures/upgrade-020-stale-progress-schema1.json'];
requireFiles(['package.json', 'tests/storage-isolation.conf.json', ...fixturePaths, 'src/storage/serialization.ts', 'src/domain/sourceContent.ts', 'node_modules/esbuild/package.json']);
const config = readJson('tests/storage-isolation.conf.json');
assert.equal(config.identifier, 'com.galnavi.storageverification.20261027', 'Unexpected isolated bundle identifier');
assert.equal(config.productName, 'GalNaviStorageVerification', 'Unexpected isolated product name');
assert.equal(config.app?.windows?.[0]?.visible, false, 'The isolated verification window must be hidden');
const version = readJson('package.json').version;
assert.equal(typeof version, 'string', 'package.json must contain an application version');
assert.match(version, /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/, 'package.json must contain a valid application version');
const root = resolve('.verification/storage-dedup-20261027'); const install = join(root, 'install'); const evidence = join(root, 'projects');
const artifacts = resolve(outputArgs[0] ?? 'docs/storage-dedup-2026-10-27');
const dataRoot = resolve(process.env.APPDATA, config.identifier); const cacheRoot = resolve(process.env.LOCALAPPDATA, config.identifier); const data = join(dataRoot, 'projects');
assert.ok(root.startsWith(resolve('.verification') + sep));
assert.ok(!existsSync(dataRoot) && !existsSync(cacheRoot), 'Refusing to reuse an existing application profile');
const installer = resolve(`src-tauri/target/release/bundle/nsis/${config.productName}_${version}_x64-setup.exe`); requireFiles([installer]);
const healthy = readJson(fixturePaths[0]); healthy.id = 'storage-legacy-healthy';
const stale = readJson(fixturePaths[1]); stale.id = 'storage-legacy-stale';
let bundle;
try {
  const { build } = await import('esbuild');
  bundle = await build({ stdin: { contents: "export { importProjectJson, exportProjectJson } from './src/storage/serialization'; export { synchronizeSourceContent } from './src/domain/sourceContent';", resolveDir: process.cwd() }, bundle: true, platform: 'node', format: 'esm', write: false });
} catch (error) { throw new Error(`Cannot build verification API; check repository source and npm ci dependencies: ${error.message}`, { cause: error }); }
const api = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));
for (const [index, fixture] of [healthy, stale].entries()) {
  try { api.importProjectJson(JSON.stringify(fixture)); }
  catch (error) { throw new Error(`Invalid project fixture ${fixturePaths[index]}: ${error.message}`, { cause: error }); }
}
// Deterministic schema 1 fixture: 4 MiB source + identical section label,
// with valid root progress. It depends only on the repository's small fixture.
function createLargeFixture(fixture) {
  const rootNode = fixture.guide.nodes.find((node) => node.kind === 'root');
  const section = fixture.guide.nodes.find((node) => node.kind === 'section');
  const edge = fixture.guide.edges.find((edge) => edge.source === rootNode?.id && edge.target === section?.id && edge.kind === 'progress');
  assert.ok(rootNode && section && edge, `${fixturePaths[0]} must contain a root, section and connecting progress edge`);
  const rawText = '# ' + 'x'.repeat(4 * 1024 * 1024);
  return { ...structuredClone(fixture), id: 'storage-legacy-large', title: '旧版合法大项目', source: { rawText, format: 'plain_text' },
    guide: { nodes: [structuredClone(rootNode), { ...structuredClone(section), label: rawText, source: { startLine: 1, endLine: 1 } }], edges: [structuredClone(edge)] },
    sessions: fixture.sessions.map((session, index) => ({ ...structuredClone(session), currentNodeId: rootNode.id, visitedNodeIds: [], chosenEdgeIds: [], completedEndingNodeIds: [],
      history: [{ id: `storage-large-start-${index}`, type: 'start', nodeId: rootNode.id, timestamp: fixture.createdAt }],
    })),
  };
}
const large = createLargeFixture(healthy);
const current = api.importProjectJson(JSON.stringify(healthy)); current.id = 'storage-v2-current'; current.title = 'schema 2 关联与备注快照';
current.source.parsedRawText = current.source.rawText;
const manual = current.guide.nodes.find((node) => node.label === '人工修正标题');
assert.ok(manual?.kind === 'step' && manual.detail === '必须保留的人工备注', `${fixturePaths[0]} must contain the manual-title/note fixture`);
manual.sourceContent = { rawText: '步骤甲', label: manual.label, detail: manual.detail, manualDetail: manual.detail, derivedDetail: '' };
const blocked = { ...current, id: 'storage-v2-failed', title: '迁移保存失败必须保留原件' };
const originals = new Map([healthy, stale, large, current, blocked].map((project) => [project.id, JSON.stringify(project, null, 2)]));
const future = JSON.stringify({ ...current, id: 'storage-future', title: '未来格式不得回滚', schemaVersion: 4 });
const migratedLarge = api.importProjectJson(originals.get(large.id));
const firstEditedLarge = api.synchronizeSourceContent(migratedLarge, { ...migratedLarge, source: { ...migratedLarge.source, rawText: large.source.rawText + ' edited' } });
const largeSample = { fixture: fixturePaths[0], sha256: createHash('sha256').update(originals.get(large.id)).digest('hex'),
  originalBytes: Buffer.byteLength(originals.get(large.id)), migratedLogicalBytes: Buffer.byteLength(JSON.stringify(migratedLarge, null, 2)), firstEditLogicalBytes: Buffer.byteLength(JSON.stringify(firstEditedLarge, null, 2)) };
for (const [name, mib] of [['originalBytes', 8], ['migratedLogicalBytes', 12], ['firstEditLogicalBytes', 20]]) assert.ok(largeSample[name] >= mib * 1024 * 1024 && largeSample[name] < (mib + 1) * 1024 * 1024, `Generated large fixture must retain the ${mib} MiB ${name} scenario`);
assert.equal(firstEditedLarge.guide.nodes[1].sourceContent.rawText, large.source.rawText, 'Generated large fixture must retain its original snapshot');
// JSON omits undefined properties; explicit empty strings must still survive.
assert.ok(isDeepStrictEqual(api.importProjectJson(api.exportProjectJson(firstEditedLarge)), JSON.parse(JSON.stringify(firstEditedLarge))), 'Generated fixture must survive persistence before installation');
if (preflightOnly) { console.log(JSON.stringify({ preflight: 'passed', installer, artifacts, largeSample }, null, 2)); process.exit(0); }
mkdirSync(artifacts, { recursive: true }); mkdirSync(evidence, { recursive: true });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (check, label, timeout = 60000) => { const end = Date.now() + timeout; let last; while (Date.now() < end) { try { const value = await check(); if (value) return value; } catch (e) { last = e; } await pause(100); } throw Error(`Timeout: ${label}: ${last ?? ''}`); };
const run = (exe, args) => new Promise((ok, fail) => { const p = spawn(exe, args, { windowsHide: true, stdio: 'ignore' }); p.once('error', fail); p.once('exit', (code) => code === 0 ? ok() : fail(Error(`Exit ${code}: ${exe}`))); });
const freePort = () => new Promise((done) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const port = s.address().port; s.close(() => done(port)); }); });
let app; let socket; let installed = false; let ownsData = false;
const checks = []; const nativeTimings = [];
const report = () => writeFileSync(join(artifacts, 'desktop-results.json'), JSON.stringify({ appVersion: version, identifier: config.identifier, productName: config.productName, largeSample, checks, nativeTimings, limits: ['Hidden real Windows/WebView2 app and isolated silent NSIS install/cover install. Interactive installer and OS file-dialog interactions are not automated.', 'Native timing samples compare schema 2 and schema 3 with the same new binary; they are not a pre-change binary benchmark.'], evidence }, null, 2) + '\n');
const mark = (label) => { checks.push(label); console.log(label); report(); };
const launch = async () => {
  const port = await freePort(); app = spawn(join(install, 'galnavi.exe'), [], { windowsHide: true, stdio: 'ignore', env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` } });
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json()).find((t) => t.type === 'page'), 'WebView2');
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((ok, fail) => { socket.addEventListener('open', ok, { once: true }); socket.addEventListener('error', fail, { once: true }); });
  let sequence = 0; const pending = new Map();
  socket.addEventListener('message', ({ data: message }) => { const result = JSON.parse(message); const p = pending.get(result.id); if (!p) return; pending.delete(result.id); clearTimeout(p.timer); if (result.error) p.reject(Error(JSON.stringify(result.error))); else p.resolve(result.result); });
  const cdp = (method, params = {}) => new Promise((resolveCall, reject) => { const id = ++sequence; const timer = setTimeout(() => { pending.delete(id); reject(Error(`CDP ${method}`)); }, 60000); pending.set(id, { resolve: resolveCall, reject, timer }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.exception?.value ?? r.exceptionDetails.text); return r.result.value; };
  await until(() => evaluate("!!window.__TAURI_INTERNALS__?.invoke && !!document.querySelector('.project-sidebar')"), 'native app');
  return { cdp, evaluate, invoke: (command, args = {}) => evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`) };
};
const close = async (driver) => { await driver.evaluate("document.querySelector('[aria-label=\"关闭窗口\"]').click(); true"); await until(() => app.exitCode !== null, 'native close'); socket?.close(); socket = undefined; };
const path = (id) => join(data, `${id}.json`);
const read = (id) => api.importProjectJson(readFileSync(path(id), 'utf8'));
const open = async (driver, project) => {
  await driver.evaluate(`(() => { const b=[...document.querySelectorAll('.project-open')].find(b=>b.querySelector('strong')?.textContent===${JSON.stringify(project.title)}); if(!b) throw Error('Missing project'); b.click(); })()`);
  await until(() => JSON.parse(readFileSync(path(project.id), 'utf8')).schemaVersion === 3, 'persist schema 3');
  await until(() => driver.evaluate(`document.querySelector('.project-item.active strong')?.textContent===${JSON.stringify(project.title)}`), 'publish migrated project');
};
const screenshot = async (driver, name) => { const r = await driver.cdp('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(artifacts, name + '.png'), Buffer.from(r.data, 'base64')); };
try {
  await run(installer, ['/S', '/NS', `/D=${install}`]); installed = true;
  mkdirSync(data, { recursive: true }); ownsData = true;
  for (const [id, contents] of originals) { writeFileSync(path(id), contents); writeFileSync(path(id) + '.bak', contents); }
  writeFileSync(path('storage-future'), future); writeFileSync(path('storage-future') + '.bak', JSON.stringify({ ...current, id: 'storage-future' }));
  mkdirSync(path(blocked.id) + '.tmp');
  await run(installer, ['/S', '/NS', `/D=${install}`]);
  for (const [id, text] of originals) assert.equal(readFileSync(path(id), 'utf8'), text);
  mark('Real isolated NSIS install and cover install preserve schema 1/2 original bytes');
  let driver = await launch(); assert.equal(await driver.invoke('plugin:app|version'), version);
  await until(() => driver.evaluate("document.querySelectorAll('.project-open').length === 6"), 'native project list');
  await driver.evaluate(`([...document.querySelectorAll('.project-open')].find(b=>b.querySelector('strong')?.textContent===${JSON.stringify(blocked.title)})).click()`);
  await until(() => driver.evaluate("document.querySelector('[role=alert]')?.textContent.includes('临时文件')"), 'migration write failure');
  assert.equal(readFileSync(path(blocked.id), 'utf8'), originals.get(blocked.id));
  assert.ok(readdirSync(data).some((name) => name.startsWith(blocked.id + '.json.migration-') && readFileSync(join(data, name), 'utf8') === originals.get(blocked.id)));
  assert.equal(await driver.evaluate("!!document.querySelector('.view-tabs')"), false);
  await screenshot(driver, 'native-migration-failure');
  assert.ok(resolve(path(blocked.id) + '.tmp').startsWith(data + sep)); rmdirSync(path(blocked.id) + '.tmp');
  await open(driver, blocked); assert.deepEqual(read(blocked.id), blocked);
  mark('Native schema 2 migration failure preserves independent original and publishes only after successful retry');

  for (const project of [healthy, stale, current, large]) {
    await open(driver, project); const migrated = read(project.id); assert.deepEqual(migrated.guide, project.guide);
    assert.equal(migrated.source.rawText, project.source.rawText);
    if (project !== stale) assert.deepEqual(migrated.sessions, project.sessions);
    else { assert.equal(migrated.sessions[0].currentNodeId, project.sessions[0].currentNodeId); assert.ok(migrated.sessions[0].history[0].checkpoint); }
    assert.ok(readdirSync(data).some((name) => name.startsWith(project.id + '.json.migration-') && readFileSync(join(data, name), 'utf8') === originals.get(project.id)));
  }
  assert.equal(readFileSync(path('storage-future'), 'utf8'), future);
  await assert.rejects(driver.invoke('read_project', { projectId: 'storage-future' }), /较新版本/);
  mark('Real desktop schema 1/2 migration preserves graph, notes, layout, associations, progress and exact backups; future schema 4 refused');

  await driver.evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='原文').click()");
  await until(() => driver.evaluate("!!document.querySelector('[aria-label=\"编辑攻略原文\"]')"), 'large source editor');
  const initialSize = readFileSync(path(large.id)).length;
  for (const text of [' edited', ' again']) {
    await driver.evaluate("(() => {const e=document.querySelector('[aria-label=\"编辑攻略原文\"]'); e.focus(); e.setSelectionRange(e.value.length,e.value.length)})()");
    await driver.cdp('Input.insertText', { text });
    await until(() => read(large.id).source.rawText.endsWith(text), 'large source saved');
  }
  const edited = read(large.id); const changed = edited.guide.nodes.find((n) => n.kind !== 'root');
  assert.equal(changed.sourceContent.rawText, large.source.rawText); assert.equal(changed.sourceContent.label, large.source.rawText);
  assert.equal(edited.source.historicalRawText, large.source.rawText); assert.equal(changed.label, edited.source.rawText);
  assert.equal(changed.kind, large.guide.nodes.find((n) => n.kind !== 'root').kind);
  const editedSize = readFileSync(path(large.id)).length;
  await screenshot(driver, 'native-large-deduplicated-source'); await close(driver);
  driver = await launch(); assert.deepEqual(read(large.id), edited);
  mark(`Desktop first/continuous source edits and close/restart retain immutable historical snapshots (${initialSize} -> ${editedSize} bytes)`);
  const exported = join(root, 'exported.galnavi.json'); await driver.invoke('write_external_json', { path: exported, contents: api.exportProjectJson(edited) });
  assert.deepEqual(api.importProjectJson(await driver.invoke('read_external_json', { path: exported })), edited);
  mark('Native export/import commands roundtrip a standalone schema 3 project');

  // Same release binary, same native IPC/durability path, three samples per format.
  const median = (samples) => [...samples].sort((a,b) => a-b)[1];
  for (const [name, project] of [['ordinary', api.importProjectJson(JSON.stringify(current))], ['large-first-edit', edited]]) {
    const benchmark = { ...project, id: `storage-benchmark-${name}` };
    for (const [format, contents] of [['schema2', JSON.stringify(benchmark, null, 2)], ['schema3', api.exportProjectJson(benchmark)]]) {
      await driver.invoke('save_project', { projectId: benchmark.id, contents }); const writes = [], reads = [];
      for (let i = 0; i < 3; i++) {
        let start = performance.now(); await driver.invoke('save_project', { projectId: benchmark.id, contents }); writes.push(performance.now()-start);
        start = performance.now(); const r = await driver.invoke('read_project', { projectId: benchmark.id }); api.importProjectJson(r.contents); reads.push(performance.now()-start);
      }
      nativeTimings.push({ dataset:name, format, bytes:Buffer.byteLength(contents), saveIpcMs:median(writes), readIpcAndDecodeMs:median(reads) });
    }
  }
  mark('Native schema 2/3 save and read/decode timings collected with the same isolated release binary');
  await close(driver); report();
} finally {
  socket?.close(); if (app && app.exitCode === null) { app.kill(); await until(() => app.exitCode !== null, 'verification app exit').catch(() => undefined); }
  if (ownsData && existsSync(data)) for (const name of readdirSync(data)) { const source = join(data, name); if (!name.endsWith('.tmp')) { try { copyFileSync(source, join(evidence, name)); } catch { /* directories are not committed project data */ } } }
  if (installed && existsSync(join(install, 'uninstall.exe'))) await run(join(install, 'uninstall.exe'), ['/S']).catch(() => undefined);
  if (ownsData) {
    assert.equal(dataRoot, resolve(process.env.APPDATA, 'com.galnavi.storageverification.20261027'));
    assert.equal(cacheRoot, resolve(process.env.LOCALAPPDATA, 'com.galnavi.storageverification.20261027'));
    for (const owned of [dataRoot, cacheRoot]) { try { rmSync(owned, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* only this uniquely owned verification profile may remain locked */ } }
  }
}
