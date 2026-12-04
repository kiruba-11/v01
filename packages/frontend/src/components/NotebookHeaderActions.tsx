import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Ellipsis, Plus, Settings, Share2, X } from 'lucide-react';
import api from '../lib/api';
import { useAuthStore } from '../store/auth';
import ThemeButton from './ThemeButton';

export default function NotebookHeaderActions({ notebookId }: { notebookId: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const user = useAuthStore(state => state.user);
  const logout = useAuthStore(state => state.logout);
  const [copied, setCopied] = useState('');
  const share = useMutation({
    mutationFn: async () => (await api.post<{ token: string }>(`/notebooks/${notebookId}/sharing/shared-links`, {
      expiresInDays: 7, role: 'viewer',
    })).data,
  });
  const url = share.data && new URL(`/share/shared/${encodeURIComponent(share.data.token)}`, window.location.origin).href;

  return <div className="workspace-global">
    <Link className="work-button notebook-create" to="/dashboard" state={{ createNotebook: true }} aria-label="Create notebook" title="Create notebook">
      <Plus size={16} /><span>New notebook</span>
    </Link>
    <button className="work-button notebook-share" aria-label="Share notebook" title="Share notebook" aria-haspopup="dialog"
      onClick={() => dialog.current?.showModal()}><Share2 size={15} /><span>Share</span></button>
    <details className="work-menu notebook-account"
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return;
        event.preventDefault();
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus();
      }}>
      <summary aria-label="Notebook and account options" title="Notebook and account options"><Ellipsis size={18} /></summary>
      <div className="work-menu-popover">
        {(user?.name || user?.email) && <p className="work-muted">{user.name || user.email}</p>}
        <Link className="work-button" to="/settings"><Settings size={15} /> App settings</Link>
        <ThemeButton />
        <button className="work-button" onClick={logout}>Sign out</button>
      </div>
    </details>
    <dialog ref={dialog} className="work-dialog" aria-labelledby="notebook-share-heading">
      <header><h2 id="notebook-share-heading">Share notebook</h2>
        <button className="work-button work-icon-button" aria-label="Close share dialog" onClick={() => dialog.current?.close()}><X size={16} /></button>
      </header>
      <p>Anyone with the link can view the notebook’s title and description for 7 days.</p>
      {share.isError && <p role="alert" className="work-error">Could not create a sharing link. Try again.</p>}
      {url ? <>
        <label>Sharing link<input readOnly value={url} onFocus={event => event.currentTarget.select()} /></label>
        <button className="work-button work-primary" onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied('Link copied.');
          } catch {
            setCopied('Select and copy the link above.');
          }
        }}>Copy link</button>
        {copied && <p role="status">{copied}</p>}
      </> : <button className="work-button work-primary" disabled={share.isPending} onClick={() => share.mutate()}>
        {share.isPending ? 'Creating link…' : 'Create link'}
      </button>}
    </dialog>
  </div>;
}
