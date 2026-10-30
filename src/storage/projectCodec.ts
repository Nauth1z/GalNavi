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
const encoder = new TextEncoder();
const sourceFields = ['rawText', 'parsedRawText', 'historicalRawText'];
const nodeFields = ['label', 'detail'];
const snapshotFields = ['rawText', 'label', 'detail', 'manualDetail', 'derivedDetail'];

// Exact pretty-JSON byte size, without allocating repeated string payloads.
// Cache escaped string sizes: a shared 4 MiB value is measured only once.
export function jsonByteSize(value: unknown, depth = 0, strings = new Map<string, number>()): number {
  if (typeof value === 'string') {
    let size = strings.get(value);
    if (size === undefined) { size = encoder.encode(JSON.stringify(value)).byteLength; strings.set(value, size); }
    return size;
  }
  if (value === null) return 4;
  if (typeof value !== 'object') return JSON.stringify(value)?.length ?? 4;
  const entries = Array.isArray(value) ? value.map((item) => [undefined, item] as const) : Object.entries(value).filter(([, item]) => item !== undefined);
  if (!entries.length) return 2;
  return 3 + depth * 2 + entries.reduce((size, [key, item], index) => size + (depth + 1) * 2
    + (key === undefined ? 0 : jsonByteSize(key, 0, strings) + 2) + jsonByteSize(item, depth + 1, strings) + (index + 1 === entries.length ? 1 : 2), 0);
}

function mapTextFields(project: GalNaviProject | ProjectDto, map: (text: StoredText, depth: number) => StoredText): unknown {
  const fields = (record: object, keys: string[], depth: number) => {
    const copy = { ...record };
    for (const key of keys) {
      const value: unknown = Reflect.get(record, key);
      if (value !== undefined && value !== null) Reflect.set(copy, key, map(value as StoredText, depth));
    }
    return copy;
  };
  return { ...project, source: fields(project.source, sourceFields, 2), guide: { ...project.guide, nodes: project.guide.nodes.map((node) => ({
    ...fields(node, nodeFields, 4), ...(node.sourceContent === undefined ? {} : { sourceContent: fields(node.sourceContent, snapshotFields, 5) }),
  })) } };
}

export function assertLogicalSize(project: GalNaviProject): void {
  if (jsonByteSize(project) > MAX_LOGICAL_PROJECT_SIZE) throw new Error('项目展开后超过 32 MiB 逻辑大小限制');
}

export function encodeProjectDto(project: GalNaviProject): ProjectDto {
  const sizes = new Map<string, number>();
  if (jsonByteSize(project, 0, sizes) > MAX_LOGICAL_PROJECT_SIZE) throw new Error('项目展开后超过 32 MiB 逻辑大小限制');
  const counts = new Map<string, number>();
  mapTextFields(project, (text) => { if (typeof text === 'string' && text.length >= 64) counts.set(text, (counts.get(text) ?? 0) + 1); return text; });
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
  const dto = { ...(mapTextFields(project, (text) => { const index = typeof text === 'string' ? references.get(text) : undefined; return index === undefined ? text : { $text: index }; }) as object), schemaVersion: 3 as const, texts } as ProjectDto;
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
  mapTextFields(result.data, (text, depth) => {
    if (typeof text !== 'string') {
      const value = texts[text.$text];
      if (value === undefined) throw new Error('项目文本引用超出文本表范围');
      expandedSize += jsonByteSize(value, 0, sizes) - jsonByteSize(text, depth, sizes);
    }
    return text;
  });
  if (expandedSize > MAX_LOGICAL_PROJECT_SIZE) throw new Error('项目展开后超过 32 MiB 逻辑大小限制');
  // Strings are immutable values; a snapshot always resolves to its exact
  // table entry, never to a slice of the current source or a mutable alias.
  const { texts: _texts, ...decoded } = mapTextFields(result.data, (text) => typeof text === 'string' ? text : texts[text.$text]!) as ProjectDto;
  return { ...decoded, schemaVersion: 2 } as GalNaviProject;
}
