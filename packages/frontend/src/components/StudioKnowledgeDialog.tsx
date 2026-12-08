import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

export function StudioKnowledgeDialog({ title, className = '', busy = false, onClose, actions, children }: {
  title: string; className?: string; busy?: boolean; onClose: () => void; actions?: ReactNode; children: ReactNode;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return createPortal(<dialog ref={dialog} className={`work-dialog knowledge-dialog ${className}`} aria-labelledby={id}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header className="knowledge-header">
      <h2 id={id}>{title}</h2>
      <div className="work-actions">{actions}<button type="button" className="work-button work-icon-button" disabled={busy}
        aria-label="Close" onClick={onClose}><X size={18} /></button></div>
    </header>
    {children}
  </dialog>, document.body);
}
