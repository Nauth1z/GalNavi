import { Download, History, RotateCcw } from 'lucide-react';
import { Modal } from './Modal';

interface ExportDialogProps {
  exporting: boolean;
  onClose: () => void;
  onExport: (includeProgress: boolean) => void;
}

export function ExportDialog({ exporting, onClose, onExport }: ExportDialogProps) {
  return (
    <Modal
      title="导出项目"
      icon={<Download size={18}/>}
      className="export-dialog"
      closeLabel="关闭导出选项"
      busy={exporting}
      onClose={onClose}
    >
      <p>选择导出的项目文件是否携带当前游玩进度。此操作不会改变当前项目。</p>
      <div className="export-options">
        <button data-initial-focus aria-label="携带游玩进度导出" disabled={exporting} onClick={() => onExport(true)}>
          <History size={18}/><span><strong>携带游玩进度</strong><small>保留当前位置、最近路径、已访问节点和分支选择</small></span>
        </button>
        <button aria-label="不携带游玩进度导出" disabled={exporting} onClick={() => onExport(false)}>
          <RotateCcw size={18}/><span><strong>不携带游玩进度</strong><small>导入后从起点开始，所有游玩记录归零</small></span>
        </button>
      </div>
      {exporting && <span className="export-pending" role="status">正在准备导出文件…</span>}
    </Modal>
  );
}
