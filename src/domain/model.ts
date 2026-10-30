import { z } from 'zod';

export const GUIDE_NODE_KINDS = [
  'root', 'section', 'step', 'choice_group', 'choice', 'save', 'load',
  'ending', 'condition', 'note',
] as const;
export const GUIDE_EDGE_KINDS = ['progress', 'choice', 'load_reference', 'unlock'] as const;
export const ENDING_TYPES = ['good', 'bad', 'normal', 'true', 'unknown'] as const;

export type GuideNodeKind = (typeof GUIDE_NODE_KINDS)[number];
export type GuideEdgeKind = (typeof GUIDE_EDGE_KINDS)[number];
export type EndingType = (typeof ENDING_TYPES)[number];

export interface SourceRange { startLine: number; endLine: number }
export interface GuideNode {
  id: string;
  kind: GuideNodeKind;
  label: string;
  detail?: string;
  saveSlot?: string;
  endingType?: EndingType;
  source?: SourceRange;
  parseConfidence: number;
  parseWarnings: string[];
  userEdited: boolean;
  sourceContent?: { rawText: string; label: string; detail?: string; manualDetail?: string; derivedDetail?: string };
  ignored?: boolean;
  position?: { x: number; y: number };
}
export interface GuideEdge {
  id: string;
  source: string;
  target: string;
  kind: GuideEdgeKind;
  label?: string;
  condition?: string;
}
export interface GuideDocument { nodes: GuideNode[]; edges: GuideEdge[] }

export interface ProgressCheckpoint { visitedNodeIds: string[]; chosenEdgeIds: string[]; completedEndingNodeIds: string[] }
export type ProgressEvent =
  | { id: string; type: 'start'; nodeId: string; timestamp: number; checkpoint?: ProgressCheckpoint }
  | { id: string; type: 'advance'; fromNodeId: string; toNodeId: string; edgeId: string; timestamp: number }
  | { id: string; type: 'load'; fromNodeId: string; saveNodeId: string; timestamp: number }
  | { id: string; type: 'rollback'; toNodeId: string; timestamp: number };

export interface PlaySession {
  id: string;
  name: string;
  currentNodeId?: string;
  visitedNodeIds: string[];
  chosenEdgeIds: string[];
  completedEndingNodeIds: string[];
  history: ProgressEvent[];
  createdAt: number;
  updatedAt: number;
}

export interface GalNaviProject {
  schemaVersion: number;
  id: string;
  title: string;
  source: { rawText: string; format: 'plain_text'; parsedRawText: string | null; historicalRawText?: string };
  guide: GuideDocument;
  sessions: PlaySession[];
  activeSessionId?: string;
  createdAt: number;
  updatedAt: number;
  diagnostics?: ParserDiagnostic[];
  ignoredDiagnosticIds?: string[];
}

export interface ParserDiagnostic {
  id: string;
  severity: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  sourceRange?: SourceRange;
  relatedNodeIds?: string[];
  suggestedFix?: string;
}

const sourceRangeSchema = z.object({ startLine: z.number().int().positive(), endLine: z.number().int().positive() })
  .refine((range) => range.endLine >= range.startLine, '结束行不能早于起始行');
export const guideNodeSchema = z.object({
  id: z.string().min(1), kind: z.enum(GUIDE_NODE_KINDS), label: z.string().min(1),
  detail: z.string().optional(), saveSlot: z.string().optional(), endingType: z.enum(ENDING_TYPES).optional(),
  source: sourceRangeSchema.optional(), parseConfidence: z.number().min(0).max(1),
  parseWarnings: z.array(z.string()), userEdited: z.boolean(),
  sourceContent: z.object({ rawText: z.string(), label: z.string().min(1), detail: z.string().optional(), manualDetail: z.string().optional(), derivedDetail: z.string().optional() }).optional(),
  ignored: z.boolean().optional(),
  position: z.object({ x: z.number(), y: z.number() }).optional(),
});
export const guideEdgeSchema = z.object({
  id: z.string().min(1), source: z.string().min(1), target: z.string().min(1),
  kind: z.enum(GUIDE_EDGE_KINDS), label: z.string().optional(), condition: z.string().optional(),
});
export const guideDocumentSchema = z.object({ nodes: z.array(guideNodeSchema), edges: z.array(guideEdgeSchema) });
const progressEventSchema = z.discriminatedUnion('type', [
  z.object({ id: z.string().min(1), type: z.literal('start'), nodeId: z.string(), timestamp: z.number(), checkpoint: z.object({ visitedNodeIds: z.array(z.string()), chosenEdgeIds: z.array(z.string()), completedEndingNodeIds: z.array(z.string()) }).optional() }),
  z.object({ id: z.string().min(1), type: z.literal('advance'), fromNodeId: z.string(), toNodeId: z.string(), edgeId: z.string(), timestamp: z.number() }),
  z.object({ id: z.string().min(1), type: z.literal('load'), fromNodeId: z.string(), saveNodeId: z.string(), timestamp: z.number() }),
  z.object({ id: z.string().min(1), type: z.literal('rollback'), toNodeId: z.string(), timestamp: z.number() }),
]);
export const playSessionSchema = z.object({
  id: z.string().min(1), name: z.string().min(1), currentNodeId: z.string().optional(),
  visitedNodeIds: z.array(z.string()), chosenEdgeIds: z.array(z.string()),
  completedEndingNodeIds: z.array(z.string()), history: z.array(progressEventSchema),
  createdAt: z.number(), updatedAt: z.number(),
});
export const galNaviProjectSchema = z.object({
  schemaVersion: z.literal(2), id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/), title: z.string().min(1),
  source: z.object({ rawText: z.string(), format: z.literal('plain_text'), parsedRawText: z.string().nullable(), historicalRawText: z.string().optional() }),
  guide: guideDocumentSchema, sessions: z.array(playSessionSchema), activeSessionId: z.string().optional(),
  createdAt: z.number(), updatedAt: z.number(),
  diagnostics: z.array(z.object({ id: z.string(), severity: z.enum(['info', 'warning', 'error']), code: z.string(), message: z.string(), sourceRange: sourceRangeSchema.optional(), relatedNodeIds: z.array(z.string()).optional(), suggestedFix: z.string().optional() })).optional(),
  ignoredDiagnosticIds: z.array(z.string()).optional(),
});

export const CURRENT_SCHEMA_VERSION = 2;

export function sourceIsCurrent(project: GalNaviProject): boolean {
  return project.source.parsedRawText !== null && project.source.parsedRawText === project.source.rawText;
}

export function sourceLocationMode(project: GalNaviProject): 'current' | 'historical' | 'stale' {
  const { rawText, parsedRawText, historicalRawText } = project.source;
  if (parsedRawText !== null) return rawText === parsedRawText ? 'current' : 'stale';
  return historicalRawText === undefined || rawText === historicalRawText ? 'historical' : 'stale';
}

// This baseline detects subsequent edits; it never confirms the legacy graph's association.
export function ensureHistoricalSourceBaseline(project: GalNaviProject): GalNaviProject {
  if (project.source.parsedRawText !== null || project.source.historicalRawText !== undefined) return project;
  return { ...project, source: { ...project.source, historicalRawText: project.source.rawText } };
}

export function stableId(prefix: string, input: string): string {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${prefix}-${(hash >>> 0).toString(36)}`;
}

export function unique<T>(items: T[]): T[] { return [...new Set(items)]; }
