import { useState } from 'react';
import { X } from 'lucide-react';
import { sourceLocationMode, type GalNaviProject } from '../domain/model';
import type { GraphMode } from '../stores/uiStore';

export function SourceSyncNotice({ project, mode }: { project: GalNaviProject; mode: GraphMode }) {
  const [dismissed, setDismissed] = useState<GalNaviProject['source']>();
  const source = project.source;
  const locationMode = sourceLocationMode(project);
  if (mode === 'play' || locationMode === 'current' || (dismissed?.rawText === source.rawText && dismissed?.parsedRawText === source.parsedRawText && dismissed?.historicalRawText === source.historicalRawText)) return null;
  return <div className="source-sync-notice dismissible-notice" role="status"><span>
    {locationMode === 'historical' ? '旧项目的原文与路线图关联未知。可直接查看上次解析位置，历史行号仅供参考。' : '原文已修改，节点文字已同步；类型与结构尚未重新解析。仍可定位其他节点，仅已删除或无法确认位置的内容不自动跳转。'}
    {!source.rawText.trim() && '原文为空或只有空白，可保存但不能重新解析。'}
  </span><button className="icon-button" title="关闭此提示" aria-label="关闭原文同步提示" onClick={() => setDismissed(source)}><X size={14}/></button></div>;
}
