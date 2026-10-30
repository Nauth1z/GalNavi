import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProject } from '../src/domain/project';
import { parseGuide } from '../src/parser';
import { decodeProjectDto, encodeProjectDto, jsonByteSize } from '../src/storage/projectCodec';
import { exportProjectJson, importProjectJson } from '../src/storage/serialization';
import { projectRepository } from '../src/storage/repository';
import { saveQueue } from '../src/storage/saveQueue';
import { useWorkspaceStore as workspace } from '../src/stores/workspaceStore';
import * as layout from '../src/layout/elkLayout';

const a = '甲原文'.repeat(100); const b = '乙原文'.repeat(100); const firstNote = '第一份人工备注 '.repeat(70); const secondNote = '第二份人工备注 '.repeat(70);
const initial = `${a}\n${b}\n最后一步`;
const fresh = () => createProject('完整业务行为', initial, parseGuide(initial).graph, 1);
describe('storage DTO preserves source and graph behavior', () => {
  beforeEach(() => { workspace.getState().close(); localStorage.clear(); });
  afterEach(async () => { vi.restoreAllMocks(); await saveQueue.flushAll(); });
  it('roundtrips supported complete business data and leaves previous tables/snapshots immutable', () => {
    const project = fresh(); const dto = encodeProjectDto(project); const frozen = JSON.stringify(dto);
    expect(decodeProjectDto(JSON.parse(frozen))).toEqual(project);
    workspace.getState().open(project); workspace.getState().editSource(`${a}新\n${b}\n最后一步`);
    const changed = workspace.getState().project!;
    expect(changed.guide.nodes[1]?.sourceContent?.rawText).toBe(a);
    expect(importProjectJson(exportProjectJson(changed))).toEqual(changed);
    expect(JSON.stringify(dto)).toBe(frozen); expect(decodeProjectDto(JSON.parse(frozen))).toEqual(project);
  });
  it('keeps merged notes across repeated edits, source deletion/restoration, undo/redo and save/reopen', async () => {
    const original = fresh(); workspace.getState().open(original);
    const first = original.guide.nodes[1]!; const second = original.guide.nodes[2]!;
    const edited = `${a}一\n${b}一\n最后一步`; workspace.getState().editSource(edited);
    await workspace.getState().editNode(first.id, { detail: firstNote }); await workspace.getState().editNode(second.id, { detail: secondNote });
    await workspace.getState().mergeNext(first.id);
    const latest = `${a}二\n${b}二\n最后一步`; workspace.getState().editSource(latest);
    const getNode = () => workspace.getState().project!.guide.nodes.find((n) => n.id === first.id)!;
    expect(getNode().detail).toBe(`${firstNote}\n${secondNote}\n${b}二`);
    await workspace.getState().undoGuide(); expect(getNode().detail).toBe(firstNote);
    await workspace.getState().redoGuide(); expect(getNode().detail).toBe(`${firstNote}\n${secondNote}\n${b}二`);
    workspace.getState().editSource('最后一步'); expect(getNode().detail).toBe(`${firstNote}\n${secondNote}`);
    workspace.getState().editSource(edited); expect(getNode().detail).toBe(`${firstNote}\n${secondNote}\n${b}一`);
    await saveQueue.flush(original.id); const saved = (await projectRepository.get(original.id))!;
    const dto = JSON.parse(localStorage.getItem(`galnavi.project.${original.id}`)!); expect(dto.schemaVersion).toBe(3); expect(dto.texts.length).toBeGreaterThan(0);
    workspace.getState().close(); saveQueue.release(original.id); workspace.getState().open(importProjectJson(exportProjectJson(saved)));
    workspace.getState().editSource(latest); expect(getNode().detail).toBe(`${firstNote}\n${secondNote}\n${b}二`);
    await workspace.getState().editNode(first.id, { detail: '' }); workspace.getState().editSource(`${a}三\n${b}三\n最后一步`);
    expect(getNode().detail).toBe(`${b}三`); expect(getNode().sourceContent?.manualDetail).toBe('');
    expect(workspace.getState().project!.sessions).toEqual(original.sessions);
  });
  it('measures escaped UTF-8 JSON exactly and rejects oversized logical data even when references would fit', () => {
    for (const value of [fresh(), { a: [], b: { c: '换行\r\n\t"\\🌙', absent: undefined }, arr: [1, null, '', false] }]) {
      expect(jsonByteSize(value)).toBe(new TextEncoder().encode(JSON.stringify(value, null, 2)).byteLength);
    }
    const p = fresh(); p.source.rawText = 'x'.repeat(16 * 1024 * 1024); p.source.parsedRawText = p.source.rawText;
    expect(() => exportProjectJson(p)).toThrow(/展开.*32 MiB/);
  });
  it('preserves split snapshots and explicit reparse transactions through storage and undo/redo', async () => {
    const original = fresh(); workspace.getState().open(original);
    const first = original.guide.nodes[1]!; workspace.getState().editSource(`${a}新\n${b}\n最后一步`);
    await workspace.getState().editNode(first.id, { detail: firstNote });
    const beforeSplit = workspace.getState().project!; await workspace.getState().splitNode(first.id);
    const split = workspace.getState().project!; expect(split.guide.nodes).toHaveLength(beforeSplit.guide.nodes.length + 1);
    expect(importProjectJson(exportProjectJson(split))).toEqual(split);
    await workspace.getState().undoGuide(); expect(workspace.getState().project!.guide).toEqual(beforeSplit.guide);
    await workspace.getState().redoGuide(); expect(workspace.getState().project!.guide).toEqual(split.guide);
    vi.spyOn(layout, 'layoutGuide').mockResolvedValue(new Map());
    await workspace.getState().reparse(); const rebuilt = workspace.getState().project!;
    expect(rebuilt.guide.nodes).toHaveLength(original.guide.nodes.length);
    expect(rebuilt.guide.nodes.some((node) => node.sourceContent !== undefined)).toBe(false);
    expect(importProjectJson(exportProjectJson(rebuilt))).toEqual(rebuilt);
    await workspace.getState().undoGuide();
    const undone = workspace.getState().project!; expect(undone.guide).toEqual(split.guide);
    expect(undone.guide.nodes.find((n) => n.id === first.id)?.sourceContent?.rawText).toBe(a);
    expect(importProjectJson(exportProjectJson(undone))).toEqual(undone);
    await workspace.getState().redoGuide(); expect(workspace.getState().project!.guide).toEqual(rebuilt.guide);
  });
});
