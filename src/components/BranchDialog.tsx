import { GitBranch } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { Modal } from './Modal';

export function BranchDialog() {
  const { guide, pendingBranchEdgeIds } = useWorkspaceStore(useShallow((state) => ({
    guide: state.project?.guide,
    pendingBranchEdgeIds: state.pendingBranchEdgeIds,
  })));
  if (!guide || pendingBranchEdgeIds.length === 0) return null;
  const { advance, dismissBranch } = useWorkspaceStore.getState();
  const edges = pendingBranchEdgeIds
    .map((id) => guide.edges.find((edge) => edge.id === id))
    .filter((edge): edge is NonNullable<typeof edge> => Boolean(edge));

  return (
    <Modal
      title="选择下一条路线"
      icon={<GitBranch size={18}/>}
      closeLabel="暂不选择"
      onClose={dismissBranch}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const digit = Number(event.key);
        if (digit >= 1 && digit <= 9 && digit <= edges.length) {
          event.preventDefault();
          void advance(edges[digit - 1]!.id);
        }
      }}
    >
      <p>这里有多个可走分支，GalNavi 不会替你自动选择。可直接点击或按数字键 1–{Math.min(edges.length, 9)} 选择。</p>
      <div className="branch-options">
        {edges.map((edge, index) => {
          const target = guide.nodes.find((node) => node.id === edge.target);
          return (
            <button
              key={edge.id}
              data-initial-focus={index === 0 || undefined}
              onClick={() => void advance(edge.id)}
            >
              <span className="branch-option-head">
                {index < 9 && <kbd className="branch-key">{index + 1}</kbd>}
                <strong>{edge.label || target?.label || '未命名分支'}</strong>
              </span>
              {target?.detail && <small>{target.detail}</small>}
            </button>
          );
        })}
      </div>
    </Modal>
  );
}
