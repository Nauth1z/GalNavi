import type { EndingType, GuideEdgeKind, GuideNodeKind } from './model';

export const NODE_KIND_LABELS: Record<GuideNodeKind, string> = {
  root: '起点',
  section: '章节',
  step: '步骤',
  choice_group: '选择组',
  choice: '选项',
  save: 'SAVE',
  load: 'LOAD',
  ending: '结局',
  condition: '条件',
  note: '注记',
};

export const EDGE_KIND_LABELS: Record<GuideEdgeKind, string> = {
  progress: '推进',
  choice: '选项分支',
  load_reference: '读档引用',
  unlock: '解锁条件',
};

export const ENDING_TYPE_LABELS: Record<EndingType, string> = {
  true: 'TRUE END',
  good: 'GOOD END',
  normal: 'NORMAL END',
  bad: 'BAD END',
  unknown: '未分类结局',
};

export function formatNodeKindLabel(kind: GuideNodeKind, endingType?: EndingType): string {
  if (kind === 'ending' && endingType && endingType !== 'unknown') {
    return `${NODE_KIND_LABELS.ending} · ${ENDING_TYPE_LABELS[endingType]}`;
  }
  return NODE_KIND_LABELS[kind];
}
