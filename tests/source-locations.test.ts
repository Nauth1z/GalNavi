import { describe, expect, it } from 'vitest';
import { buildSourceLineMap, resolveSourceLine, resolveSourceRange } from '../src/domain/sourceLocations';
import { createProject } from '../src/domain/project';

describe('source locations after editing', () => {
  it.each([
    ['A\nB\nC', 'A\n改过的 B\nC', [1, 2, 3]],
    ['A\nB\nC', 'A\n新增\nB\nC', [1, 3, 4]],
    ['A\nB\nC', 'A\nC', [1, 0, 2]],
    ['A\nB\nC', 'A\n改过的 B\n续行\nC', [1, 2, 4]],
    ['A\nB\nC\nD\nE', 'A\n新 B\nC\n新增\nD\nE', [1, 2, 3, 5, 6]],
    ['A\n重复\n重复\nB\n重复\nC', 'A\n重复\n重复\n新 B\n重复\nC', [1, 2, 3, 4, 5, 6]],
    ['A\r\nB\r\nC', '前言\nA\nB\nC', [2, 3, 4]],
    ['A\nB\nC\nD', 'A\n整块\n替换\n新增\nD', [1, 0, 0, 5]],
  ])('maps %j to %j', (before, after, expected) => {
    expect(Array.from(buildSourceLineMap(before, after)).slice(1)).toEqual(expected);
  });
  it('keeps unaffected lines through several independent edits and repeated text', () => {
    const before = '第一章\n选择\n甲\n重复\n乙\n重复\n丙\n结束';
    const after = '前言\n第一章\n选择\n甲已修改\n重复\n乙\n重复\n新增\n丙\n结束';
    expect(Array.from(buildSourceLineMap(before, after)).slice(1)).toEqual([2, 3, 4, 5, 6, 7, 9, 10]);
  });
  it('locates surviving text inside a node whose first line was deleted', () => {
    const p = createProject('范围', 'A\nB\nC\nD', { nodes: [], edges: [] }); p.source.rawText = 'A\nC\nD';
    expect(resolveSourceLine(p, 2)).toBeUndefined();
    expect(resolveSourceRange(p, { startLine: 2, endLine: 3 })).toEqual({ startLine: 2, endLine: 2 });
    expect(resolveSourceRange(p, { startLine: 99, endLine: 100 })).toBeUndefined();
  });
  it('bounds large replacements while retaining unaffected prefix and suffix', () => {
    const p = createProject('大替换', ['头', ...Array.from({ length: 2000 }, (_, i) => `旧${i}`), '尾'].join('\n'), { nodes: [], edges: [] });
    p.source.rawText = ['头', ...Array.from({ length: 2200 }, (_, i) => `新${i}`), '尾'].join('\n');
    expect(resolveSourceLine(p, 1)).toBe(1); expect(resolveSourceLine(p, 2002)).toBe(2202);
    expect(resolveSourceLine(p, 1000)).toBeUndefined();
  });
  it('matches surviving unique text after deterministic combinations of insertions, deletions and replacements', () => {
    let seed = 12345; const random = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
    const original = Array.from({ length: 40 }, (_, index) => `原文${index}`);
    for (let example = 0; example < 80; example++) {
      const edited = [...original];
      for (let step = 0; step < 5; step++) edited.splice(random(edited.length), random(3), `新内容${example}-${step}`);
      const mapping = buildSourceLineMap(original.join('\n'), edited.join('\n'));
      original.forEach((text, index) => { const currentIndex = edited.indexOf(text); if (currentIndex >= 0) expect(mapping[index + 1]).toBe(currentIndex + 1); });
    }
  });
});
