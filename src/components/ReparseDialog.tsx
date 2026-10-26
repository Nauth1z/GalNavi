import { Modal } from './Modal';
import { useWorkspaceStore } from '../stores/workspaceStore';

export function ReparseDialog({ onClose }: { onClose: () => void }) {
  const rebuilding = useWorkspaceStore((state) => state.rebuilding);
  const confirm = async () => { await useWorkspaceStore.getState().reparse(); onClose(); };
  return <Modal title="重新解析攻略" onClose={onClose} busy={rebuilding}>
    <p>使用当前编辑后的原文重新生成路线图。人工修改的节点、连接、类型、手动绑定、忽略状态及布局将被清除，游玩进度将重置到起点。</p>
    <p>当前编辑后的原文、项目名称和项目 ID 会保留。成功后可通过图编辑撤销恢复重建前的图和进度。</p>
    {rebuilding && <p role="status">正在解析、布局并保存…</p>}
    <div className="dialog-actions"><button data-initial-focus disabled={rebuilding} onClick={onClose}>取消</button><button className="primary" disabled={rebuilding} onClick={() => void confirm()}>确认重新解析</button></div>
  </Modal>;
}
