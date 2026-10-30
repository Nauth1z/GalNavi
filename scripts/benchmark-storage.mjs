// Same datasets and durable temporary-file procedure before and after DTO changes.
import { build } from 'esbuild';
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, openSync, writeSync, fsyncSync, closeSync, copyFileSync, renameSync, rmSync } from 'node:fs';
import { resolve, join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
const phase = process.argv[2]; assert.ok(['before', 'after'].includes(phase));
const out = resolve('docs/storage-dedup-2026-10-27'); mkdirSync(out, { recursive: true });
const built = await build({ stdin: { contents: "export { importProjectJson, exportProjectJson } from './src/storage/serialization'; export { synchronizeSourceContent } from './src/domain/sourceContent';", resolveDir: process.cwd() }, bundle: true, platform: 'node', format: 'esm', write: false });
const api = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64'));
if (phase === 'before' && JSON.parse(api.exportProjectJson(api.importProjectJson(readFileSync('tests/fixtures/upgrade-020-healthy-schema1.json', 'utf8')))).schemaVersion !== 2) throw Error('The before baseline must be collected from the pre-codec source; refusing to overwrite it with schema 3 timings');
const ordinary = readFileSync('tests/fixtures/upgrade-020-healthy-schema1.json', 'utf8');
const fixture = JSON.parse(ordinary);
const text = '# ' + 'x'.repeat(4 * 1024 * 1024);
const large = { ...fixture, source: { rawText: text, format: 'plain_text' }, guide: { nodes: [fixture.guide.nodes[0], { ...fixture.guide.nodes[1], label: text }], edges: [fixture.guide.edges[0]] }, sessions: [], activeSessionId: undefined };
// Not run-length/compression friendly; only identical values across fields are shared.
const varied = (seed, length) => { let x = seed; const chars = []; for (let i = 0; i < length; i++) { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; chars.push(String.fromCharCode(33 + (x >>> 16) % 90)); } return chars.join(''); };
const shared = varied(17, 512 * 1024);
const diverse = { ...large, title: '非重复字符的大文本', source: { rawText: shared, format: 'plain_text' }, guide: { ...large.guide, nodes: [large.guide.nodes[0], { ...large.guide.nodes[1], label: shared }] } };
const unique = api.importProjectJson(JSON.stringify(large));
unique.title = '各字段内容不同'; unique.source = { rawText: varied(1, 256 * 1024), parsedRawText: varied(2, 256 * 1024), historicalRawText: varied(3, 256 * 1024), format: 'plain_text' };
unique.guide.nodes[1] = { ...unique.guide.nodes[1], label: varied(4, 128 * 1024), detail: varied(5, 128 * 1024), sourceContent: { rawText: varied(6, 128 * 1024), label: varied(7, 128 * 1024), detail: '', manualDetail: '', derivedDetail: varied(8, 128 * 1024) } };
const directory = mkdtempSync(join(tmpdir(), 'galnavi-storage-bench-'));
const primary = join(directory, 'test.json'); const backup = join(directory, 'test.json.bak'); const temporary = join(directory, 'test.json.tmp');
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const time = (fn) => { const start = performance.now(); const result = fn(); return { result, ms: performance.now() - start }; };
function durableWrite(contents) {
  const file = openSync(temporary, 'w'); try { writeSync(file, contents); fsyncSync(file); } finally { closeSync(file); }
  copyFileSync(primary, backup); const copied = openSync(backup, 'r+'); try { fsyncSync(copied); } finally { closeSync(copied); }
  rmSync(primary); renameSync(temporary, primary);
}
const rows = [];
try {
  const historical = '.verification/final-audit-20261026/fixtures/large-schema1.json';
  const datasets = [['ordinary', ordinary], ['historical-large', existsSync(historical) ? readFileSync(historical, 'utf8') : JSON.stringify(large, null, 2)], ['varied-long-strings', JSON.stringify(diverse, null, 2)]];
  for (const [name, original] of datasets) {
    const migrated = api.importProjectJson(original);
    const edited = api.synchronizeSourceContent(migrated, { ...migrated, source: { ...migrated.source, rawText: migrated.source.rawText + ' edited' } });
    for (const [stage, project, legacy] of [['legacy', null, JSON.parse(original)], ['migrated', migrated], ['first-edit', edited]]) {
      const encode = () => legacy ? JSON.stringify(legacy, null, 2) : api.exportProjectJson(project);
      const contents = encode(); writeFileSync(primary, contents); const enc = [], dec = [], save = [], read = [];
      api.importProjectJson(contents); // Warm validation/JIT outside recorded samples.
      for (let i = 0; i < 5; i++) {
        globalThis.gc?.(); enc.push(time(encode).ms); dec.push(time(() => api.importProjectJson(contents)).ms);
        save.push(time(() => durableWrite(encode())).ms);
        read.push(time(() => api.importProjectJson(readFileSync(primary, 'utf8'))).ms);
      }
      rows.push({ dataset: name, stage, bytes: Buffer.byteLength(contents), encodeMs: median(enc), decodeMs: median(dec), saveMs: median(save), readMs: median(read) });
    }
  }
  const encode = () => api.exportProjectJson(unique); const contents = encode(); writeFileSync(primary, contents);
  const enc = [], dec = [], save = [], read = [];
  for (let i = 0; i < 5; i++) { globalThis.gc?.(); enc.push(time(encode).ms); dec.push(time(() => api.importProjectJson(contents)).ms); save.push(time(() => durableWrite(encode())).ms); read.push(time(() => api.importProjectJson(readFileSync(primary, 'utf8'))).ms); }
  rows.push({ dataset: 'all-unique', stage: 'draft-with-snapshot', bytes: Buffer.byteLength(contents), encodeMs: median(enc), decodeMs: median(dec), saveMs: median(save), readMs: median(read) });
  writeFileSync(join(out, `benchmark-${phase}.json`), JSON.stringify({ phase, appVersion: '0.3.0', samples: 5, method: 'Median; encoding/validation, decoding/migration, synchronous temp write+fsync+backup copy+fsync+replace (including encoding), and file read+decode. JS filesystem procedure, not Tauri IPC; isolated native timings are recorded separately.', rows }, null, 2) + '\n');
  console.log(JSON.stringify(rows));
} finally { assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep) && directory.includes('galnavi-storage-bench-')); rmSync(directory, { recursive: true, force: true }); }
