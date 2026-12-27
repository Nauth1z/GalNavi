import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { createPortal } from 'react-dom';

export function Modal({
  title,
  subtitle,
  icon,
  children,
  onClose,
  busy = false,
  className = '',
  backdropClassName = '',
  closeLabel,
  onKeyDown,
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
  className?: string;
  backdropClassName?: string;
  closeLabel?: string;
  onKeyDown?: (event: React.KeyboardEvent<HTMLElement>) => void;
}) {
  const ref = useRef<HTMLElement>(null); const id = useId(); const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = ref.current!;
    (element.querySelector<HTMLElement>('[data-initial-focus]') ?? element.querySelector<HTMLElement>('button'))?.focus();
    return () => previous?.focus();
  }, []);
  useEffect(() => { if (busy) ref.current?.focus(); }, [busy]);
  return createPortal(<div className={`dialog-backdrop ${backdropClassName}`.trim()} onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(); }}>
    <section ref={ref} tabIndex={-1} className={`dialog ${className}`.trim()} role="dialog" aria-modal="true" aria-labelledby={id} aria-busy={busy} onKeyDown={(event) => {
      event.stopPropagation();
      if (event.key === 'Escape' && !busy) { event.preventDefault(); close.current(); return; }
      if (event.key === 'Tab') {
        const items = [...ref.current!.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]')];
        const first = items[0]; const last = items.at(-1);
        if (!items.length) { event.preventDefault(); ref.current?.focus(); return; }
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); return; }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); return; }
      }
      onKeyDown?.(event);
    }}>
      <header className="dialog-header">
        <div className="dialog-heading">
          {icon && <span className="dialog-icon" aria-hidden>{icon}</span>}
          <div className="dialog-title-group">
            <h2 id={id}>{title}</h2>
            {subtitle && <p className="dialog-subtitle">{subtitle}</p>}
          </div>
        </div>
        <button className="icon-button" aria-label={closeLabel ?? `关闭${title}`} disabled={busy} onClick={onClose}><X size={18}/></button>
      </header>
      {children}
    </section>
  </div>, document.body);
}
