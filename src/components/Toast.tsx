import { CheckCircle2, CircleAlert, Info, TriangleAlert, X } from 'lucide-react';
import { useEffect } from 'react';
import { useUiStore, type NoticeTone } from '../stores/uiStore';

const icons: Record<NoticeTone, typeof Info> = {
  info: Info,
  success: CheckCircle2,
  warning: TriangleAlert,
  error: CircleAlert,
};

export function Toast() {
  const notice = useUiStore((state) => state.notice);
  const setNotice = useUiStore((state) => state.setNotice);

  useEffect(() => {
    if (!notice || (notice.tone !== 'info' && notice.tone !== 'success')) return;
    const timer = window.setTimeout(() => {
      if (useUiStore.getState().notice?.id === notice.id) setNotice();
    }, 3600);
    return () => window.clearTimeout(timer);
  }, [notice, setNotice]);

  if (!notice) return null;
  const Icon = icons[notice.tone];
  const role = notice.tone === 'error' ? 'alert' : 'status';

  return (
    <div role={role} className={`toast tone-${notice.tone}`}>
      <Icon className="toast-icon" size={16} aria-hidden/>
      <span className="toast-message">{notice.message}</span>
      <button className="icon-button toast-close" aria-label="关闭提示" onClick={() => setNotice()}>
        <X size={15}/>
      </button>
    </div>
  );
}
