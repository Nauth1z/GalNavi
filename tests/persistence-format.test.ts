import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProject } from '../src/domain/project';
import { parseGuide } from '../src/parser';
import { exportProjectJson, importProjectJson } from '../src/storage/serialization';
import { utf8ByteLength } from '../src/storage/projectCodec';
import { BrowserProjectRepository, storageNotices } from '../src/storage/repository';
import healthy from './fixtures/upgrade-020-healthy-schema1.json';
import { invoke } from '@tauri-apps/api/core';
import { invokeStorage } from '../src/storage/native';
import sharedDto from './fixtures/schema3-dto.json';
import sharedBusiness from './fixtures/schema3-business.json';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const fresh = () => createProject('存储 DTO', '甲\n乙', parseGuide('甲\n乙').graph, 1);
const varied = Array.from({ length: 1024 }, (_, i) => `${i}:原样 \t"\\\r\n`).join('');
const repeated = () => {
  const p = fresh(); p.source.rawText = varied; p.source.parsedRawText = varied; p.source.historicalRawText = varied;
  p.guide.nodes[1] = { ...p.guide.nodes[1]!, label: varied, detail: varied, sourceContent: { rawText: varied, label: varied, detail: varied, manualDetail: '', derivedDetail: varied } };
  return p;
};
// Intentionally malformed wire values in negative tests are checked at the public JSON boundary.
const wire = (p = fresh()): any => ({ ...structuredClone(p), schemaVersion: 3, texts: [] });

describe('schema 3 storage text references', () => {
  beforeEach(() => { localStorage.clear(); storageNotices.clear(); });
  afterEach(() => vi.restoreAllMocks());
  it('reads the same exact-text/checkpoint fixture used by Rust', () => {
    expect(importProjectJson(JSON.stringify(sharedDto))).toEqual(sharedBusiness);
    expect(importProjectJson(exportProjectJson(importProjectJson(JSON.stringify(sharedDto))))).toEqual(sharedBusiness);
  });
  it('preserves native string errors as actionable Errors for migration/import UI', async () => {
    vi.mocked(invoke).mockRejectedValueOnce('无法创建临时文件：权限被拒绝');
    await expect(invokeStorage('save_project')).rejects.toThrow('无法创建临时文件：权限被拒绝');
  });
  it('stores repeated long strings once and restores exact business data without changing whitespace', () => {
    const p = repeated(); const contents = exportProjectJson(p); const dto = JSON.parse(contents);
    expect(dto.schemaVersion).toBe(3); expect(dto.texts).toEqual([varied]);
    expect(dto.source.rawText).toEqual({ $text: 0 }); expect(dto.guide.nodes[1].sourceContent.rawText).toEqual({ $text: 0 });
    expect(importProjectJson(contents)).toEqual(p);
    expect(new TextEncoder().encode(contents).byteLength).toBeLessThan(new TextEncoder().encode(JSON.stringify(p, null, 2)).byteLength / 3);
  });
  it('keeps short and unique strings inline and distinguishes missing values from explicit empty details', () => {
    const p = fresh(); p.guide.nodes[1]!.detail = ''; p.guide.nodes[2]!.detail = varied;
    const dto = JSON.parse(exportProjectJson(p)); expect(dto.texts).toEqual([]);
    expect(dto.guide.nodes[1].detail).toBe(''); expect(dto.guide.nodes[0].detail).toBeUndefined();
    expect(dto.guide.nodes[2].detail).toBe(varied); expect(importProjectJson(JSON.stringify(dto))).toEqual(p);
  });
  it('decodes a flat reference without reparsing and rejects references outside designated text fields', () => {
    const p = fresh(); const dto = wire(p); dto.texts = [varied]; dto.source = { ...p.source, rawText: { $text: 0 }, parsedRawText: { $text: 0 } };
    const decoded = importProjectJson(JSON.stringify(dto)); expect(decoded.source.rawText).toBe(varied); expect(decoded.guide).toEqual(p.guide);
    dto.guide.nodes[0].id = { $text: 0 }; expect(() => importProjectJson(JSON.stringify(dto))).toThrow('校验');
  });
  it.each([-1, 1, 0.5, '0', null, { $text: 0 }])('rejects invalid text index %j', (index) => {
    const dto = wire(); dto.texts = ['original']; dto.source.rawText = { $text: index };
    expect(() => importProjectJson(JSON.stringify(dto))).toThrow(/文本|引用/);
  });
  it('rejects nested/extra reference keys and non-flat tables', () => {
    for (const table of [[{ $text: 0 }], [null], { 0: 'text' }]) {
      const dto = wire(); dto.texts = table; expect(() => importProjectJson(JSON.stringify(dto))).toThrow(/文本|引用/);
    }
    const dto = wire(); dto.texts = ['text']; dto.source.rawText = { $text: 0, extra: 'not allowed' };
    expect(() => importProjectJson(JSON.stringify(dto))).toThrow(/文本|引用/);
  });
  it('rejects logical expansion over 32 MiB before materializing referenced copies', () => {
    const dto = wire(); dto.texts = ['x'.repeat(2 * 1024 * 1024)];
    dto.guide.nodes = Array.from({ length: 20 }, (_, i) => ({ ...dto.guide.nodes[0], id: i ? `node-${i}` : dto.guide.nodes[0].id, label: { $text: 0 } })); dto.guide.edges = [];
    const contents = JSON.stringify(dto); expect(contents.length).toBeLessThan(3 * 1024 * 1024);
    expect(() => importProjectJson(contents)).toThrow(/展开.*32 MiB/);
  });
  it('migrates schema 2 only after an exact independent original backup', async () => {
    const p = repeated(); const original = JSON.stringify(p); const key = `galnavi.project.${p.id}`; localStorage.setItem(key, original);
    const repo = new BrowserProjectRepository(); const fail = vi.spyOn(repo, 'save').mockRejectedValueOnce(Error('测试保存失败'));
    await expect(repo.get(p.id)).rejects.toThrow('测试保存失败'); expect(localStorage.getItem(key)).toBe(original);
    expect(Object.keys(localStorage).some((k) => k.includes('.migration.') && localStorage.getItem(k) === original)).toBe(true);
    fail.mockRestore(); expect(await repo.get(p.id)).toEqual(p); expect(JSON.parse(localStorage.getItem(key)!).schemaVersion).toBe(3);
    expect(await repo.get(p.id)).toEqual(p);
  });
  it('preserves healthy schema 1 data and protects future primary data against old backups', async () => {
    const original = JSON.stringify(healthy); const key = `galnavi.project.${healthy.id}`; localStorage.setItem(key, original);
    const repo = new BrowserProjectRepository(); const p = (await repo.get(healthy.id))!;
    expect(p.guide).toEqual(healthy.guide); expect(p.sessions).toEqual(healthy.sessions);
    expect(JSON.parse(localStorage.getItem(key)!).schemaVersion).toBe(3);
    const future = JSON.stringify({ ...wire(p), schemaVersion: 4 }); localStorage.setItem(key, future); localStorage.setItem(`${key}.bak`, original);
    await expect(repo.get(p.id)).rejects.toThrow('较新版本'); await expect(repo.save(p)).rejects.toThrow('禁止覆盖'); expect(localStorage.getItem(key)).toBe(future);
  });
  it('computes exact UTF-8 byte lengths matching TextEncoder across BMP, emoji and lone surrogates', () => {
    const encoder = new TextEncoder();
    const samples = ['', 'ascii 123', 'éñΩ', '中文攻略内容\r\nSAVE01', '🎮🌟', '\uD800', '\uDC00', '\uD800x', 'a\uD83D\uDE00\uD83Db'];
    for (const sample of samples) {
      expect(utf8ByteLength(sample)).toBe(encoder.encode(sample).byteLength);
    }
  });
});
