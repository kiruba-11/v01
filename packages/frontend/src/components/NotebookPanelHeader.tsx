import type { ReactNode } from 'react';
import { X } from 'lucide-react';

export default function NotebookPanelHeader({ title, subtitle, children, hidden, onClose }: {
  title: string;
  subtitle?: string;
  children?: ReactNode;
  hidden?: boolean;
  onClose: () => void;
}) {
  return <header className="workspace-panel-header" hidden={hidden}>
    <div className="workspace-panel-heading">
      <h2>{title}</h2>
      {subtitle && <p>{subtitle}</p>}
    </div>
    <div className="workspace-panel-header-actions">
      {children}
      <button className="work-button work-icon-button" type="button" title={`Collapse ${title}`}
        aria-label={`Close ${title}`} onClick={onClose}><X size={16} aria-hidden="true" /></button>
    </div>
  </header>;
}
