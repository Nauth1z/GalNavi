import { z } from 'zod';
import { galNaviProjectSchema, guideNodeSchema, type GalNaviProject } from '../domain/model';
import { MAX_LOGICAL_PROJECT_SIZE, MAX_PROJECT_SIZE } from './projectLimits';

export const CURRENT_DISK_SCHEMA_VERSION = 3;
export const MAX_TEXT_ENTRIES = 100000;
const textReferenceSchema = z.object({ $text: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict();
const storedTextSchema = z.union([z.string(), textReferenceSchema]);
const sourceContentSchema = z.object({ rawText: storedTextSchema, label: storedTextSchema, detail: storedTextSchema.optional(), manualDetail: storedTextSchema.optional(), derivedDetail: storedTextSchema.optional() });
// The DTO is deliberately independent of the string-only business model.
export const projectDtoSchema = galNaviProjectSchema.extend({
  schemaVersion: z.literal(3), texts: z.array(z.string()).max(MAX_TEXT_ENTRIES),
  source: z.object({ rawText: storedTextSchema, format: z.literal('plain_text'), parsedRawText: storedTextSchema.nullable(), historicalRawText: storedTextSchema.optional() }),
  guide: z.object({ nodes: z.array(guideNodeSchema.extend({ label: storedTextSchema, detail: storedTextSchema.optional(), sourceContent: sourceContentSchema.optional() })), edges: galNaviProjectSchema.shape.guide.shape.edges }),
});
export type ProjectDto = z.infer<typeof projectDtoSchema>;
type StoredText = z.infer<typeof storedTextSchema>;
const sourceFields = ['rawText', 'parsedRawText', 'historicalRawText'] as const;
const nodeFields = ['label', 'detail'] as const;
const snapshotFields = ['rawText', 'label', 'detail', 'manualDetail', 'derivedDetail'] as const;

/** Exact UTF-8 byte length without allocating an intermediate Uint8Array buffer. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; i++; continue; }
      }
      bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

// Exact pretty-JSON byte size, without allocating repeated string payloads or tuple arrays.
// Cache escaped string sizes: a shared 4 MiB value is measured only once.
export function jsonByteSize(value: unknown, depth = 0, strings = new Map<string, number>()): number {
  if (typeof value === 'string') {
    let size = strings.get(value);
    if (size === undefined) { size = utf8ByteLength(JSON.stringify(value)); strings.set(value, size); }
    return size;
  }
  if (value === null) return 4;
  if (typeof value !== 'object') return JSON.stringify(value)?.length ?? 4;
  if (Array.isArray(value)) {
    const len = value.length;
    if (!len) return 2;
    const childIndent = (depth + 1) * 2;
    let total = 3 + depth * 2;
    for (let i = 0; i < len; i++) {
      total += childIndent + jsonByteSize(value[i], depth + 1, strings) + (i + 1 === len ? 1 : 2);
    }
    return total;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  let definedCount = 0;
  for (let i = 0; i < keys.length; i++) if (obj[keys[i]!] !== undefined) definedCount++;
  if (!definedCount) return 2;
  const childIndent = (depth + 1) * 2;
  let total = 3 + depth * 2;
  let seen = 0;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const item = obj[key];
    if (item === undefined) continue;
    seen++;
    total += childIndent + jsonByteSize(key, 0, strings) + 2 + jsonByteSize(item, depth + 1, strings) + (seen === definedCount ? 1 : 2);
  }
  return total;
}

/** Read-only traversal of poolable text fields without cloning project or node objects. */
function visitTextFields(project: GalNaviProject | ProjectDto, visit: (text: StoredText, depth: number) => void): void {
  const visitRecord = (record: object, keys: readonly string[], depth: number) => {
    for (let i = 0; i < keys.length; i++) {
      const value: unknown = Reflect.get(record, keys[i]!);
      if (value !== undefined && value !== null) visit(value as StoredText, depth);
    }
  };
  visitRecord(project.source, sourceFields, 2);
  const nodes = project.guide.nodes;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    visitRecord(node, nodeFields, 4);
    if (node.sourceContent !== undefined) visitRecord(node.sourceContent, snapshotFields, 5);
  }
}

function mapTextFields(project: GalNaviProject | ProjectDto, map: (text: StoredText, depth: number) => StoredText): unknown {
  const fields = (record: object, keys: readonly string[], depth: number) => {
    let copy: Record<string, unknown> | undefined;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      const value: unknown = Reflect.get(record, key);
      if (value !== undefined && value !== null) {
        const next = map(value as StoredText, depth);
        if (next !== value) {
          copy ??= { ...record };
          copy[key] = next;
        }
      }
    }
    return copy ?? record;
  };
  const nextSource = fields(project.source, sourceFields, 2);
  const nodes = project.guide.nodes;
  let nextNodes: unknown[] | undefined;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    const mappedNode = fields(node, nodeFields, 4);
    const mappedSnapshot = node.sourceContent === undefined ? undefined : fields(node.sourceContent, snapshotFields, 5);
    if (mappedNode !== node || mappedSnapshot !== node.sourceContent) {
      if (!nextNodes) nextNodes = nodes.slice();
      nextNodes[i] = mappedSnapshot === node.sourceContent ? mappedNode : { ...mappedNode, sourceContent: mappedSnapshot };
    }
  }
  if (nextSource === project.source && !nextNodes) return project;
  return { ...project, source: nextSource, guide: nextNodes ? { ...project.guide, nodes: nextNodes } : project.guide };
}

export function assertLogicalSize(project: GalNaviProject): void {
  if (jsonByteSize(project) > MAX_LOGICAL_PROJECT_SIZE) throw new Error('项目展开后超过 32 MiB 逻辑大小限制');
}

export function encodeProjectDto(project: GalNaviProject): ProjectDto {
  const sizes = new Map<string, number>();
  if (jsonByteSize(project, 0, sizes) > MAX_LOGICAL_PROJECT_SIZE) throw new Error('项目展开后超过 32 MiB 逻辑大小限制');
  const counts = new Map<string, number>();
  visitTextFields(project, (text) => { if (typeof text === 'string' && text.length >= 64) counts.set(text, (counts.get(text) ?? 0) + 1); });
  const texts: string[] = []; const references = new Map<string, number>();
  for (const [text, count] of counts) {
    if (count < 2) continue;
    const bytes = jsonByteSize(text, 0, sizes);
    // 64 bytes per reference covers every permitted indentation depth; the
    // extra 32 pays for the table entry and table overhead. Never pool a loss.
    if (bytes >= 256 && (count - 1) * bytes > count * (JSON.stringify({ $text: texts.length }).length + 64) + 32) {
      if (texts.length >= MAX_TEXT_ENTRIES) throw new Error('项目文本表条目过多');
      references.set(text, texts.length); texts.push(text);
    }
  }
  const body = references.size
    ? (mapTextFields(project, (text) => { const index = typeof text === 'string' ? references.get(text) : undefined; return index === undefined ? text : { $text: index }; }) as object)
    : project;
  const dto = { ...body, schemaVersion: 3 as const, texts } as ProjectDto;
  if (jsonByteSize(dto, 0, sizes) > MAX_PROJECT_SIZE) throw new Error('项目文件超过 32 MiB 限制');
  return dto;
}

export function decodeProjectDto(candidate: unknown): GalNaviProject {
  const table: unknown = candidate && typeof candidate === 'object' ? Reflect.get(candidate, 'texts') : undefined;
  if (!Array.isArray(table) || table.length > MAX_TEXT_ENTRIES || table.some((text) => typeof text !== 'string')) throw new Error('项目文本表无效或条目过多');
  const result = projectDtoSchema.safeParse(candidate);
  if (!result.success) throw new Error(`项目数据校验失败：文本表、文本引用或字段无效（${result.error.issues[0]?.path.join('.')}）`);
  const { texts, ...body } = result.data;
  const sizes = new Map<string, number>();
  if (jsonByteSize(result.data, 0, sizes) > MAX_PROJECT_SIZE) throw new Error('项目文件超过 32 MiB 限制');
  const logical = { ...body, schemaVersion: 2 };
  let expandedSize = jsonByteSize(logical, 0, sizes);
  // Preflight every reference and total logical size before any expansion.
  visitTextFields(result.data, (text, depth) => {
    if (typeof text !== 'string') {
      const value = texts[text.$text];
      if (value === undefined) throw new Error('项目文本引用超出文本表范围');
      expandedSize += jsonByteSize(value, 0, sizes) - jsonByteSize(text, depth, sizes);
    }
  });
  if (expandedSize > MAX_LOGICAL_PROJECT_SIZE) throw new Error('项目展开后超过 32 MiB 逻辑大小限制');
  // Strings are immutable values; a snapshot always resolves to its exact
  // table entry, never to a slice of the current source or a mutable alias.
  const expanded = texts.length ? (mapTextFields(result.data, (text) => typeof text === 'string' ? text : texts[text.$text]!) as ProjectDto) : result.data;
  const { texts: _texts, ...decoded } = expanded;
  return { ...decoded, schemaVersion: 2 } as GalNaviProject;
}
