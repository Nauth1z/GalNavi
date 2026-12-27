import type { GalNaviProject, GuideNode } from './model';
import { resolveSourceText } from './sourceLocations';

export const sourceDetail = (text: string) => text.split('\n').slice(1).join('\n').trim();
export function manualDetailFromEditor(detail: string | undefined, derived: string): string {
  const value = detail ?? '';
  if (derived && value === derived) return '';
  return derived && value.endsWith(`\n${derived}`) ? value.slice(0, -derived.length - 1) : value;
}

function displayText(node: GuideNode, text: string): Pick<GuideNode, 'label' | 'detail'> {
  const original = node.sourceContent!;
  const originalRest = sourceDetail(original.rawText);
  const retainedDetail = original.detail !== original.rawText && original.detail !== originalRest ? original.detail : undefined;
  if (text === original.rawText) return { label: original.label, detail: original.manualDetail === undefined ? original.detail : [original.manualDetail, sourceDetail(text)].filter(Boolean).join('\n') || undefined };
  if (!text) return { label: '原文已删除', detail: original.manualDetail ?? retainedDetail };
  const [first, ...rest] = text.split('\n');
  // Formatting follows the existing kind; this does not classify the new text.
  const label = node.kind === 'choice' ? first.replace(/^\s*(?:\d+\s*[.、．)]|[（(]\d+[）)]|选择\s*[:：]|选项\s*\d*\s*[:：]|[・●◆◇■□▶▷►★☆])\s*/, '').trim()
    : node.kind === 'note' ? first.replace(/^\s*[-*+]\s+/, '').trim() : first.trim();
  return { label: label || '空白原文', detail: [original.manualDetail ?? retainedDetail, rest.join('\n').trim()].filter(Boolean).join('\n') || undefined };
}

/** A merge owns both notes and a new source range, never the first node's snapshot. */
export function mergeSourceContent(project: GalNaviProject, first: GuideNode, second: GuideNode, merged: GuideNode): GuideNode {
  const manualDetail = [first, second].map((node) => {
    if (node.sourceContent?.manualDetail !== undefined) return node.sourceContent.manualDetail;
    const text = node.source ? resolveSourceText(project, node.source) : undefined;
    return manualDetailFromEditor(node.detail, node.sourceContent?.derivedDetail ?? (text === undefined ? '' : sourceDetail(text)));
  }).filter(Boolean).join('\n');
  const text = merged.source ? resolveSourceText(project, merged.source) : undefined;
  const derivedDetail = text === undefined ? undefined : sourceDetail(text);
  const detail = text === undefined ? merged.detail : [manualDetail, derivedDetail].filter(Boolean).join('\n') || undefined;
  // If positions are currently ambiguous, keep visible content and use only a
  // valid baseline range for the snapshot; never invent a current association.
  const baseline = (project.source.parsedRawText ?? project.source.historicalRawText ?? project.source.rawText).replace(/\r\n?/g, '\n').split('\n');
  const baselineText = merged.source && merged.source.endLine <= baseline.length ? baseline.slice(merged.source.startLine - 1, merged.source.endLine).join('\n').trim() : undefined;
  const rawText = text ?? baselineText;
  return { ...merged, detail, sourceContent: merged.source && rawText !== undefined ? { rawText, label: merged.label, detail, manualDetail, derivedDetail } : undefined };
}

/** Update only text whose source changed. Preserve graph identity and parse metadata. */
export function synchronizeSourceContent(previous: GalNaviProject, updated: GalNaviProject): GalNaviProject {
  if (previous.source.rawText === updated.source.rawText) return updated;
  const oldLines = previous.source.rawText.replace(/\r\n?/g, '\n').split('\n');
  const newLines = updated.source.rawText.replace(/\r\n?/g, '\n').split('\n');
  const changed = new Map<string, GuideNode>();
  const nodes = updated.guide.nodes.map((node) => {
    if (!node.source || node.kind === 'root' || node.kind === 'choice_group') return node;
    const before = resolveSourceText(previous, node.source, oldLines);
    const after = resolveSourceText(updated, node.source, newLines);
    if (after === undefined || before === after || (before === undefined && !node.sourceContent)) return node;
    let original: NonNullable<GuideNode['sourceContent']> = node.sourceContent ?? { rawText: before!, label: node.label, detail: node.detail };
    // Older snapshots may predate a later manual edit. Recover that edit from
    // the currently rendered detail instead of restoring a stale snapshot.
    if (node.sourceContent && original.manualDetail === undefined && before !== undefined && node.detail !== displayText(node, before).detail) {
      original = { ...original, manualDetail: manualDetailFromEditor(node.detail, original.derivedDetail ?? sourceDetail(before)) };
    }
    const candidate = { ...node, sourceContent: original };
    const content = displayText(candidate, after);
    const edited = { ...candidate, ...content, sourceContent: { ...original, derivedDetail: sourceDetail(after) }, userEdited: true };
    changed.set(node.id, edited); return edited;
  });
  if (!changed.size) return updated;
  const oldLabels = new Map<string, string>();
  for (let i = 0; i < previous.guide.nodes.length; i++) {
    const node = previous.guide.nodes[i]!;
    if (changed.has(node.id)) oldLabels.set(node.id, node.label);
  }
  let edgesChanged = false;
  const edges = updated.guide.edges.map((edge) => {
    const target = changed.get(edge.target);
    if (!target || edge.kind !== 'choice' || edge.label !== oldLabels.get(edge.target)) return edge;
    edgesChanged = true; return { ...edge, label: target.label };
  });
  return { ...updated, guide: { ...updated.guide, nodes, edges: edgesChanged ? edges : updated.guide.edges } };
}
