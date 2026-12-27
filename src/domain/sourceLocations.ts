import type { GalNaviProject, SourceRange } from './model';

const lines = (text: string) => text.replace(/\r\n?/g, '\n').split('\n');
interface LineLocations { starts: Int32Array; ends: Int32Array; deleted: Uint8Array; replacements: { original: SourceRange; current: SourceRange }[] }
const cache = new WeakMap<GalNaviProject['source'], LineLocations>();

/** Map baseline line numbers to the edited text without changing graph source ranges.
 * Myers' shortest edit path preserves repeated lines. A work budget bounds large
 * replacements; even on exhaustion the unchanged prefix/suffix remain usable.
 */
export function buildSourceLineMap(before: string, after: string): Int32Array {
  return buildSourceLocations(before, after).starts;
}

function countNormalizedLines(text: string): number {
  let count = 1;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 10) count++;
    else if (code === 13) {
      count++;
      if (i + 1 < text.length && text.charCodeAt(i + 1) === 10) i++;
    }
  }
  return count;
}

function buildSourceLocations(before: string, after: string): LineLocations {
  // Fast path: identical source text needs no line splitting or diffing.
  if (before === after) {
    const count = countNormalizedLines(before);
    const starts = new Int32Array(count + 1);
    const ends = new Int32Array(count + 1);
    const deleted = new Uint8Array(count + 1);
    for (let i = 1; i <= count; i++) starts[i] = ends[i] = i;
    return { starts, ends, deleted, replacements: [] };
  }

  const oldLines = lines(before); const newLines = lines(after);
  const starts = new Int32Array(oldLines.length + 1); const ends = new Int32Array(starts.length); const deleted = new Uint8Array(starts.length);
  const result: LineLocations = { starts, ends, deleted, replacements: [] };
  let prefix = 0; let suffix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    starts[prefix + 1] = ends[prefix + 1] = prefix + 1; prefix++;
  }
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) {
    starts[oldLines.length - suffix] = ends[oldLines.length - suffix] = newLines.length - suffix; suffix++;
  }
  const n = oldLines.length - prefix - suffix; const m = newLines.length - prefix - suffix;
  if (!n || !m) {
    if (!n && m && prefix) ends[prefix] = prefix + m;
    if (!m) for (let i = 1; i <= n; i++) deleted[prefix + i] = 1;
    return result;
  }

  const maxD = Math.min(n + m, 700);
  const offset = maxD + 1;
  const frontier = new Int32Array(2 * maxD + 3);
  frontier.fill(-1);
  frontier[1 + offset] = 0;
  // Compact typed-array trace slices reduce GC and peak memory vs. cloning Map objects.
  const trace: Int32Array[] = [];
  let work = 0;
  for (let distance = 0; distance <= maxD; distance++) {
    trace.push(frontier.slice(offset - distance - 1, offset + distance + 2));
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      if (++work > 500000) return result;
      const down = frontier[diagonal + 1 + offset]!;
      const right = frontier[diagonal - 1 + offset]!;
      const takeDown = diagonal === -distance || (diagonal !== distance && right < down);
      let x = takeDown ? (down < 0 ? 0 : down) : (right < 0 ? 1 : right + 1);
      let y = x - diagonal;
      while (x < n && y < m && oldLines[prefix + x] === newLines[prefix + y]) {
        x++; y++; if (++work > 500000) return result;
      }
      frontier[diagonal + offset] = x;
      if (x < n || y < m) continue;
      const matches: [number, number][] = [];
      for (let depth = distance; depth >= 0; depth--) {
        const previous = trace[depth]!;
        const base = depth + 1;
        const k = x - y;
        const prevLeft = previous[k - 1 + base]!;
        const prevRight = previous[k + 1 + base]!;
        const previousK = k === -depth || (k !== depth && prevLeft < prevRight) ? k + 1 : k - 1;
        const rawPreviousX = previous[previousK + base]!;
        const previousX = rawPreviousX < 0 ? 0 : rawPreviousX;
        const previousY = previousX - previousK;
        while (x > previousX && y > previousY) { matches.push([--x, --y]); }
        if (depth) { x = previousX; y = previousY; }
      }
      matches.reverse();
      let oldStart = 0; let newStart = 0;
      for (let idx = 0; idx <= matches.length; idx++) {
        const [oldEnd, newEnd] = idx < matches.length ? matches[idx]! : [n, m];
        const removed = oldEnd - oldStart; const added = newEnd - newStart;
        // A changed line can still be revisited, including splitting it into
        // several lines. Unequal replacements only map as a complete block.
        if (added && (removed === added || removed === 1)) {
          for (let i = 0; i < removed; i++) starts[prefix + oldStart + i + 1] = ends[prefix + oldStart + i + 1] = prefix + newStart + i + 1;
          if (removed === 1) ends[prefix + oldStart + 1] = prefix + newEnd;
        }
        if (removed > 1 && added && removed !== added) result.replacements.push({
          original: { startLine: prefix + oldStart + 1, endLine: prefix + oldEnd },
          current: { startLine: prefix + newStart + 1, endLine: prefix + newEnd },
        });
        if (!added) for (let i = oldStart; i < oldEnd; i++) deleted[prefix + i + 1] = 1;
        if (!removed && added && prefix + oldStart > 0) ends[prefix + oldStart] = prefix + newEnd;
        if (oldEnd < n) starts[prefix + oldEnd + 1] = ends[prefix + oldEnd + 1] = prefix + newEnd + 1;
        oldStart = oldEnd + 1; newStart = newEnd + 1;
      }
      return result;
    }
  }
  return result;
}

function locationMap(project: GalNaviProject): LineLocations {
  let mapping = cache.get(project.source);
  if (!mapping) {
    const { rawText, parsedRawText, historicalRawText } = project.source;
    mapping = buildSourceLocations(parsedRawText ?? historicalRawText ?? rawText, rawText);
    cache.set(project.source, mapping);
  }
  return mapping;
}

export function resolveSourceLine(project: GalNaviProject, originalLine: number): number | undefined {
  return locationMap(project).starts[originalLine] || undefined;
}

export function resolveSourceRange(project: GalNaviProject, range?: SourceRange): SourceRange | undefined {
  if (!range) return undefined;
  const mapping = locationMap(project); let startLine: number | undefined; let endLine: number | undefined;
  for (let line = range.startLine; line <= Math.min(range.endLine, mapping.starts.length - 1); line++) {
    const mapped = mapping.starts[line]; if (mapped) { startLine ??= mapped; endLine = mapping.ends[line]; }
  }
  for (const replacement of mapping.replacements) {
    if (range.startLine <= replacement.original.startLine && range.endLine >= replacement.original.endLine) {
      startLine = Math.min(startLine ?? Infinity, replacement.current.startLine);
      endLine = Math.max(endLine ?? 0, replacement.current.endLine);
    }
  }
  return startLine && endLine ? { startLine, endLine } : undefined;
}

/** Undefined means ambiguous or out of range; an empty string means confirmed deletion. */
export function resolveSourceText(project: GalNaviProject, range: SourceRange, sourceLines = lines(project.source.rawText)): string | undefined {
  const mapping = locationMap(project);
  if (range.endLine >= mapping.starts.length) return undefined;
  for (let line = range.startLine; line <= range.endLine; line++) {
    if (!mapping.starts[line] && !mapping.deleted[line] && !mapping.replacements.some((block) => range.startLine <= block.original.startLine && range.endLine >= block.original.endLine && line >= block.original.startLine && line <= block.original.endLine)) return undefined;
  }
  const mapped = resolveSourceRange(project, range);
  return mapped ? sourceLines.slice(mapped.startLine - 1, mapped.endLine).join('\n').trim() : '';
}
