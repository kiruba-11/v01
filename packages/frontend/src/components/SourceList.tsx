import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckSquare, ChevronDown, Copy, Ellipsis, ExternalLink, FileText, Globe, Image, Pencil, Search, Table2, Trash2, Video } from 'lucide-react';
import api from '../lib/api';
import { isAxiosError } from 'axios';
import type { SourceTransfer } from './SourceUpload';
import { useWebSocket } from '../hooks/useWebSocket';
import { useAuthStore } from '../store/auth';

export interface NotebookSource {
  id: string;
  file_name: string;
  file_type: string;
  file_size?: number;
  display_name?: string | null;
  created_at?: string;
  extraction_status: string;
  status_reason?: string;
  source_status?: string;
  metadata_json?: string | Record<string, unknown>;
}
type SourceDetails = NotebookSource & { chunks: { chunk_index: number; content: string }[] };
type SourceSummary = NotebookSource & { chunk_count: number };

function metadata(source: NotebookSource): Record<string, unknown> {
  try {
    const parsed: unknown = typeof source.metadata_json === 'string' ? JSON.parse(source.metadata_json) : source.metadata_json;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}
export function sourceTypeInfo(source: Pick<NotebookSource, 'file_type'>) {
  const type = source.file_type ?? '';
  if (type.includes('video')) return { label: 'Video', Icon: Video };
  if (type.includes('html')) return { label: 'Web page', Icon: Globe };
  if (type.includes('image')) return { label: 'Image', Icon: Image };
  if (type.includes('sheet') || type.includes('csv')) return { label: 'Spreadsheet', Icon: Table2 };
  return { label: type.includes('pdf') ? 'PDF' : 'Document', Icon: FileText };
}
export function formatSourceSize(bytes?: number) {
  if (bytes == null) return '';
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}
export function sourceName(source: NotebookSource, meta = metadata(source)) {
  if (source.display_name) return source.display_name;
  const isLink = source.file_type === 'text/html' || source.file_type === 'video/youtube';
  const title = typeof meta.title === 'string' ? meta.title.trim() : '';
  if (isLink && title) return title;
  // Older uploads could have had their filename overwritten by the temporary storage name.
  if (/^[0-9a-f-]{36}-\d{10,}$/i.test(source.file_name)) return title && title !== 'Untitled' ? title : 'Uploaded document';
  return source.file_name;
}
const STATUS: Record<string, string> = { pending: 'Queued', uploading: 'Uploading', processing: 'Processing', completed: 'Ready', failed: 'Failed' };
const FILTERS = {
  all: 'All statuses', completed: 'Ready', uploading: 'Uploading', processing: 'Processing', failed: 'Failed',
};

const PROCESSING_STAGE: Record<string, string> = {
  extracting: 'Extracting text',
  preparing: 'Preparing document',
  chunking: 'Generating passages',
  embedding: 'Generating embeddings',
  indexing: 'Indexing for AI Research',
  retrying: 'Retrying automatically',
};

export function sourceStatusLabel(source: NotebookSource) {
  return source.extraction_status === 'processing'
    ? PROCESSING_STAGE[source.source_status ?? ''] ?? 'Processing'
    : STATUS[source.extraction_status] ?? source.extraction_status;
}

export function useNotebookSources(notebookId: string) {
  const queryClient = useQueryClient();
  const token = useAuthStore(state => state.token);
  const key = ['sources', notebookId];
  const { isConnected } = useWebSocket(notebookId, message => {
    if (message.type !== 'source_update' || !message.payload?.sourceId) return;
    const { sourceId, stage, status } = message.payload;
    // Stages update the existing list immediately. Terminal events refetch titles
    // and messages which may have changed during processing.
    if (status === 'processing') {
      queryClient.setQueryData<NotebookSource[]>(key, list => list?.map(source =>
        source.id === sourceId ? { ...source, extraction_status: status, source_status: stage } : source
      ));
    } else if (status === 'completed' || status === 'failed' || status === 'renamed' || status === 'removed') {
      if (status === 'removed' && Array.isArray(message.payload.removedIds)) {
        const removedIds: string[] = message.payload.removedIds;
        queryClient.setQueryData<NotebookSource[]>(key, list => list?.filter(source => !removedIds.includes(source.id)));
        void queryClient.invalidateQueries({ queryKey: ['notebooks'] });
      }
      void queryClient.invalidateQueries({ queryKey: key });
    }
  }, token ?? undefined);

  useEffect(() => {
    if (isConnected) void queryClient.invalidateQueries({ queryKey: ['sources', notebookId] });
  }, [isConnected, notebookId, queryClient]);

  return useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => (await api.get<NotebookSource[]>(`/notebooks/${notebookId}/sources`, { signal })).data,
    refetchInterval: query => query.state.data?.some(source => ['pending', 'processing'].includes(source.extraction_status))
      ? (isConnected ? 25000 : 8000) : false,
  });
}

function SourceText({ source, notebookId }: { source: NotebookSource; notebookId: string }) {
  const details = useQuery({
    queryKey: ['source-preview', notebookId, source.id, source.extraction_status],
    queryFn: async ({ signal }) => (await api.get<SourceDetails>(`/notebooks/${notebookId}/sources/${source.id}`, { signal })).data,
  });
  const technical = /\.(?:log|jsonl?|ya?ml|toml|ini|conf|cfg|sh|bash)$/i.test(source.file_name) ||
    /(?:json|yaml|shellscript)$/.test(source.file_type);
  if (details.isPending) return <p role="status">Loading preview…</p>;
  if (details.isError) return <button className="work-button" onClick={() => void details.refetch()}>Retry preview</button>;
  return details.data.chunks.length
    ? details.data.chunks.map(chunk => <p className={technical ? 'technical-reading' : 'document-reading'} key={chunk.chunk_index}>{chunk.content}</p>)
    : <p className="work-muted">No extracted text is available.</p>;
}

function Preview({ source, notebookId, showText, onToggleText }: {
  source: NotebookSource;
  notebookId: string;
  showText: boolean;
  onToggleText: () => void;
}) {
  const summary = useQuery({
    queryKey: ['source-summary', notebookId, source.id, source.extraction_status],
    queryFn: async ({ signal }) => (await api.get<SourceSummary>(
      `/notebooks/${notebookId}/sources/${source.id}`, { params: { summaryOnly: true }, signal }
    )).data,
  });
  const [copyStatus, setCopyStatus] = useState('Copy ID');
  const meta = metadata(source);
  const url = typeof meta.url === 'string' ? meta.url : source.file_name;
  const link = /^https?:\/\//i.test(url) ? url : undefined;
  const date = source.created_at ? new Date(source.created_at) : undefined;
  const uploadDate = date && Number.isFinite(date.getTime()) ? date.toLocaleDateString(undefined, { dateStyle: 'medium' }) : 'Unavailable';

  return <div className="source-preview">
    <dl className="source-detail-grid">
      <dt>Filename</dt><dd>{source.file_name}</dd>
      <dt>Type</dt><dd>{sourceTypeInfo(source).label}</dd>
      <dt>Size</dt><dd>{formatSourceSize(source.file_size) || 'Unavailable'}</dd>
      <dt>Added</dt><dd>{uploadDate}</dd>
      <dt>Status</dt><dd>{sourceStatusLabel(source)}</dd>
      {summary.data && <><dt>Indexed passages</dt><dd>{summary.data.chunk_count}</dd></>}
      {typeof meta.pages === 'number' && <><dt>Pages</dt><dd>{meta.pages}</dd></>}
      {typeof meta.channel === 'string' && <><dt>Channel</dt><dd>{meta.channel}</dd></>}
      {typeof meta.duration === 'number' && <><dt>Duration</dt><dd>{Math.floor(meta.duration / 60)}:{String(Math.floor(meta.duration % 60)).padStart(2, '0')}</dd></>}
      {typeof meta.tablesCount === 'number' && <><dt>Tables</dt><dd>{meta.tablesCount}</dd></>}
      {typeof meta.extractionMethod === 'string' && <><dt>Extraction</dt><dd>{meta.extractionMethod}</dd></>}
    </dl>
    {source.status_reason && source.extraction_status !== 'completed' && <p data-error={source.extraction_status === 'failed'}>{source.status_reason}</p>}
    {Array.isArray(meta.tags) && <p>Tags · {meta.tags.filter(tag => typeof tag === 'string').slice(0, 5).join(', ')}</p>}
    {Array.isArray(meta.warnings) && meta.warnings.length > 0 && <p>{meta.warnings.filter(item => typeof item === 'string').join('; ')}</p>}
    <div className="work-actions">
      {link && <a className="work-button" href={link} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Original</a>}
      <button className="work-button" type="button" onClick={async () => {
        try { await navigator.clipboard.writeText(source.id); setCopyStatus('Copied'); } catch { setCopyStatus('Copy failed'); }
      }}><Copy size={14} /> {copyStatus}</button>
    </div>
    <button className="source-preview-toggle" type="button" aria-expanded={showText} onClick={onToggleText}>Extracted text <ChevronDown size={14} /></button>
    {showText && <div className="source-extracted-text"><SourceText source={source} notebookId={notebookId} /></div>}
  </div>;
}

function SourceActions({ name, onView, onRename, onRemove }: {
  name: string;
  onView: () => void;
  onRename?: () => void;
  onRemove?: () => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const element = menu.current;
    const button = trigger.current;
    if (!element || !button) return;
    element.setAttribute('popover', 'auto');
    button.setAttribute('popovertarget', id);
    const sync = () => {
      const showing = element.matches(':popover-open');
      setOpen(showing);
      if (!showing) return;
      const anchor = button.getBoundingClientRect();
      const { width, height } = element.getBoundingClientRect();
      element.style.left = `${Math.max(8, Math.min(window.innerWidth - width - 8, anchor.right - width))}px`;
      element.style.top = `${anchor.bottom + height + 8 <= window.innerHeight ? anchor.bottom + 4 : Math.max(8, anchor.top - height - 4)}px`;
      element.querySelector('button')?.focus({ preventScroll: true });
    };
    element.addEventListener('toggle', sync);
    return () => element.removeEventListener('toggle', sync);
  }, [id]);

  function close(restoreFocus = false) {
    if (menu.current?.matches(':popover-open')) menu.current.hidePopover();
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!open) return;
    function dismiss() { close(); }
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', dismiss, true);
    return () => {
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('scroll', dismiss, true);
    };
  }, [open]);

  return <>
    <button ref={trigger} className="work-button work-icon-button source-row-actions" type="button" aria-label={`Actions for ${name}`}
      aria-expanded={open} aria-controls={id}><Ellipsis size={17} aria-hidden="true" /></button>
    <div ref={menu} id={id} className="source-action-popover" role="group" aria-label={`Actions for ${name}`}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close(true);
        }
      }}>
      <button type="button" onClick={() => { close(true); onView(); }}><FileText size={15} /> View resource</button>
      {onRename && <button type="button" onClick={() => { close(true); onRename(); }}><Pencil size={15} /> Rename resource</button>}
      {onRemove && <button type="button" className="source-remove-action" onClick={() => { close(true); onRemove(); }}><Trash2 size={15} /> Remove from notebook</button>}
    </div>
  </>;
}

type ManagementAction = { type: 'rename'; id: string; name: string } |
  { type: 'remove'; ids: string[]; name?: string };

function matchesSearch(name: string, query: string) {
  return name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
}

export default function SourceList({ notebookId, selected = [], onSelect, onSelectMany, onRemoved, sources, transfers = [], requestedSource }: {
  notebookId: string;
  sources: ReturnType<typeof useNotebookSources>;
  selected?: string[];
  onSelect?: (id: string) => void;
  onSelectMany?: (ids: string[], checked: boolean) => void;
  onRemoved?: (ids: string[]) => void;
  transfers?: SourceTransfer[];
  requestedSource?: { id: string };
}) {
  const queryClient = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const dialogTitleId = useId();
  const manageButton = useRef<HTMLButtonElement>(null);
  const submitting = useRef(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<keyof typeof FILTERS>('all');
  const [preview, setPreview] = useState<{ id: string; text: boolean }>();
  const [managing, setManaging] = useState(false);
  const [removalSelection, setRemovalSelection] = useState<string[]>([]);
  const [action, setAction] = useState<ManagementAction>();
  const [nameInput, setNameInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const current = sources.data ?? [];
  const items = current.filter(source => {
    const status = source.extraction_status === 'pending' ? 'processing' : source.extraction_status;
    return (filter === 'all' || status === filter) &&
      [source.file_name, sourceName(source, metadata(source))].some(name => matchesSearch(name, search));
  });
  const selectableIds = items.filter(source => source.extraction_status === 'completed').map(source => source.id);
  const allSelected = selectableIds.length > 0 && selectableIds.every(id => selected.includes(id));
  const pickedIds = removalSelection.filter(id => current.some(source => source.id === id));
  const activeTransfers = transfers.filter(file => (filter === 'all' || filter === 'uploading') && matchesSearch(file.name, search));

  useEffect(() => {
    if (action && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [action]);

  useEffect(() => {
    if (!requestedSource) return;
    setSearch('');
    setFilter('all');
    setPreview({ id: requestedSource.id, text: true });
    const frame = requestAnimationFrame(() => {
      const row = document.getElementById('notebook-source-' + requestedSource.id);
      row?.scrollIntoView({ block: 'nearest' });
      row?.querySelector<HTMLButtonElement>('.source-row-open')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [requestedSource]);

  function promptAction(next: ManagementAction) {
    setError('');
    setNotice('');
    if (next.type === 'rename') setNameInput(next.name);
    setAction(next);
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || submitting.current) return;
    submitting.current = true;
    setError('');
    setBusy(true);
    try {
      const endpoint = `/notebooks/${notebookId}/sources`;
      const key = ['sources', notebookId];
      if (action.type === 'rename') {
        const { data } = await api.patch<{ display_name: string }>(`${endpoint}/${action.id}`, { name: nameInput.trim() });
        await queryClient.cancelQueries({ queryKey: key });
        queryClient.setQueryData<NotebookSource[]>(key, list => list?.map(source =>
          source.id === action.id ? { ...source, display_name: data.display_name } : source));
        setNotice('Resource renamed.');
      } else {
        const { data } = await api.delete<{ removedIds: string[]; deletedCount: number }>(
          endpoint, { data: { sourceIds: action.ids } }
        );
        await queryClient.cancelQueries({ queryKey: key });
        queryClient.setQueryData<NotebookSource[]>(key, list => list?.filter(source => !data.removedIds.includes(source.id)));
        setRemovalSelection(selection => selection.filter(id => !action.ids.includes(id)));
        setPreview(currentPreview => currentPreview && data.removedIds.includes(currentPreview.id) ? undefined : currentPreview);
        onRemoved?.(data.removedIds);
        void queryClient.invalidateQueries({ queryKey: ['notebooks'] });
        void queryClient.invalidateQueries({ queryKey: ['notebook', notebookId] });
        setNotice(data.deletedCount === 0 ? 'Those resources were already removed.' :
          `${data.deletedCount} ${data.deletedCount === 1 ? 'resource' : 'resources'} removed from this notebook.`);
      }
      void queryClient.invalidateQueries({ queryKey: key });
      dialog.current?.close();
      if (action.type === 'remove') manageButton.current?.focus({ preventScroll: true });
    } catch (err) {
      const message = isAxiosError(err) ? err.response?.data?.error : undefined;
      setError(typeof message === 'string' ? message : 'Could not save the change. Try again.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <section className="notebook-sources-list" aria-label="Notebook source list">
    <div className="source-filter">
      <label><Search size={15} aria-hidden="true" /><input type="search" aria-label="Search sources" placeholder="Search filenames" value={search} onChange={event => setSearch(event.target.value)} /></label>
      <select aria-label="Filter sources by status" value={filter} onChange={event => setFilter(event.target.value as keyof typeof FILTERS)}>
        {Object.entries(FILTERS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </div>
    {onSelect && <div className="source-selection">
      <span role="status">{selected.length} selected for Studio</span>
      {onSelectMany && !managing && <button className="work-button source-manage-button" type="button" disabled={!selectableIds.length}
        onClick={() => onSelectMany(selectableIds, !allSelected)}>{allSelected ? 'Clear visible' : 'Select all'}</button>}
      <button ref={manageButton} className="work-button source-manage-button" type="button" aria-pressed={managing}
        onClick={() => { setManaging(!managing); setRemovalSelection([]); }}>
        <CheckSquare size={14} aria-hidden="true" /> {managing ? 'Done' : 'Manage'}
      </button>
    </div>}
    {managing && <div className="source-bulk-controls">
      <span role="status">{pickedIds.length} selected for removal</span>
      <div>
        <button className="work-button work-danger" type="button" disabled={!pickedIds.length}
          onClick={() => promptAction({ type: 'remove', ids: pickedIds })}>Remove selected</button>
        <button className="work-button" type="button" disabled={!pickedIds.length} onClick={() => setRemovalSelection([])}>Clear selection</button>
      </div>
    </div>}
    {notice && <p className="source-list-notice" role="status">{notice}</p>}
    {sources.isPending ? <p className="work-muted" role="status">Loading sources…</p> : sources.isError && !sources.data ? <div className="work-error" role="alert">
      <p>Sources could not load.</p><button className="work-button" onClick={() => void sources.refetch()}>Retry</button>
    </div> : !items.length && !activeTransfers.length ? <div className="work-empty compact"><FileText size={22} /><p>{search || filter !== 'all' ? 'No matching sources.' : 'No sources in this notebook yet.'}</p></div> : null}
    {(items.length > 0 || activeTransfers.length > 0) && <ul className="source-rows">
      {activeTransfers.map(file => {
        const { Icon, label } = sourceTypeInfo({ file_type: file.type });
        return <li className="source-row source-row-transfer" key={file.key}>
          <div className="source-row-main">
            <span className="source-type-icon"><Icon size={16} aria-hidden="true" /></span>
            <div className="source-row-text"><strong title={file.name}>{file.name}</strong><small>{[label, formatSourceSize(file.size)].filter(Boolean).join(' · ')}</small></div>
            <span className="source-state" data-state="uploading">{file.progress === 100 ? 'Confirming' : 'Uploading'}</span>
          </div>
          <progress max={100} value={file.progress ?? undefined} aria-label={`Upload progress for ${file.name}`} />
        </li>;
      })}
      {items.map(source => {
        const { Icon, label } = sourceTypeInfo(source);
        const name = sourceName(source, metadata(source));
        const expanded = source.id === preview?.id;
        const ready = source.extraction_status === 'completed';
        const checked = (managing ? pickedIds : selected).includes(source.id);
        return <li className="source-row" key={source.id} id={'notebook-source-' + source.id} data-selected={checked} data-removal={managing}>
          <div className="source-row-main">
            {onSelect && <label className="source-row-check"><input type="checkbox" aria-label={managing ? `Select ${name} for removal` : `Use ${name} in Studio`}
              title={managing ? 'Select for removal' : ready ? 'Use in Studio' : 'Available when processing finishes'}
              checked={checked} disabled={!managing && !ready} onChange={() => {
                if (managing) setRemovalSelection(list => checked ? list.filter(id => id !== source.id) : [...list, source.id]);
                else onSelect(source.id);
              }} /></label>}
            <button className="source-row-open" type="button" title={name} aria-label={`Details for ${name}`} aria-expanded={expanded}
              onClick={() => setPreview(expanded ? undefined : { id: source.id, text: false })}>
              <span className="source-type-icon"><Icon size={16} aria-hidden="true" /></span>
              <span className="source-row-text"><strong>{name}</strong><small>{[label, formatSourceSize(source.file_size)].filter(Boolean).join(' · ')}</small></span>
              <ChevronDown size={14} aria-hidden="true" />
            </button>
            <SourceActions name={name} onView={() => setPreview({ id: source.id, text: true })}
              onRename={onSelect ? () => promptAction({ type: 'rename', id: source.id, name }) : undefined}
              onRemove={onSelect ? () => promptAction({ type: 'remove', ids: [source.id], name }) : undefined} />
          </div>
          <span className="source-state" data-state={source.extraction_status}>{sourceStatusLabel(source)}</span>
          {expanded && <Preview notebookId={notebookId} source={source} showText={preview.text}
            onToggleText={() => setPreview({ id: source.id, text: !preview.text })} />}
        </li>;
      })}
    </ul>}

    {onSelect && <dialog ref={dialog} className="source-manage-dialog" aria-labelledby={dialogTitleId}
      onCancel={event => { if (busy) event.preventDefault(); }} onClose={() => setAction(undefined)}>
      {action && <form onSubmit={confirm}>
        <h2 id={dialogTitleId}>{action.type === 'rename' ? 'Rename resource' : action.ids.length === 1 ? 'Remove resource?' : 'Remove selected resources?'}</h2>
        {action.type === 'rename' ? <label>Resource name<input required autoFocus maxLength={255} value={nameInput} disabled={busy}
          onChange={event => setNameInput(event.target.value)} /></label>
          : <p>{action.name ? <strong>{action.name}</strong> : `${action.ids.length} selected ${action.ids.length === 1 ? 'resource' : 'resources'}`} will be removed from this notebook and its future AI Research results. Copies in other notebooks will remain available.</p>}
        {action.type === 'remove' && action.ids.length > 1 && <ul className="source-removal-names">
          {current.filter(source => action.ids.includes(source.id)).map(source =>
            <li key={source.id}>{sourceName(source, metadata(source))}</li>)}
        </ul>}
        {error && <p className="source-management-error" role="alert">{error}</p>}
        <div className="work-actions">
          <button className="work-button" type="button" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
          <button className={`work-button work-primary${action.type === 'remove' ? ' work-danger' : ''}`} type="submit"
            disabled={busy || (action.type === 'rename' && !nameInput.trim())}>
            {action.type === 'rename' ? (busy ? 'Saving…' : 'Save name') : (busy ? 'Removing…' : 'Remove from notebook')}
          </button>
        </div>
      </form>}
    </dialog>}
  </section>;
}
