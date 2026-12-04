import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { FileUp, Globe, Plus, SquarePlay, X } from 'lucide-react';
import api from '../lib/api';
import { formatSourceSize, sourceStatusLabel, sourceTypeInfo, type NotebookSource } from './SourceList';

const SUPPORTED_LANGUAGES = [
  { code: 'auto', name: 'Auto-detect language', nativeName: 'Auto-detect' },
  { code: 'en', name: 'English', nativeName: 'English' },
  { code: 'ta', name: 'Tamil', nativeName: 'தமிழ்' },
  { code: 'hi', name: 'Hindi', nativeName: 'हिन्दी' },
  { code: 'te', name: 'Telugu', nativeName: 'తెలుగు' },
  { code: 'kn', name: 'Kannada', nativeName: 'ಕನ್ನಡ' },
  { code: 'ml', name: 'Malayalam', nativeName: 'മലയാളം' },
  { code: 'bn', name: 'Bengali', nativeName: 'বাংলা' },
  { code: 'mr', name: 'Marathi', nativeName: 'मराठी' },
  { code: 'gu', name: 'Gujarati', nativeName: 'ગુજરાતી' },
  { code: 'pa', name: 'Punjabi', nativeName: 'ਪੰਜਾਬੀ' },
  { code: 'ur', name: 'Urdu', nativeName: 'اردو' },
  { code: 'es', name: 'Spanish', nativeName: 'Español' },
  { code: 'fr', name: 'French', nativeName: 'Français' },
  { code: 'de', name: 'German', nativeName: 'Deutsch' },
  { code: 'zh', name: 'Chinese', nativeName: '中文' },
  { code: 'ja', name: 'Japanese', nativeName: '日本語' },
];

interface SourceUploadProps {
  notebookId: string;
  collapsed?: boolean;
  sources?: NotebookSource[];
  onUploadComplete: () => void;
  onTransfersChange?: (transfers: SourceTransfer[]) => void;
}

interface UploadOptions {
  maxBytes: number;
  formats: { label: string; extensions: string[]; mimeType: string }[];
}

export interface SourceTransfer {
  key: string;
  name: string;
  type: string;
  size?: number;
  progress: number | null;
}

type UploadRow = {
  key: string;
  name: string;
  file?: File;
  size?: number;
  type: string;
} & (
  | { status: 'ready' }
  | { status: 'uploading'; progress: number | null }
  | { status: 'submitted'; sourceId: string }
  | { status: 'failed'; error: string; retryable: boolean }
);

function canUpload(row: UploadRow) {
  return row.status === 'ready' || (row.status === 'failed' && row.retryable);
}

function readUploadActivity(notebookId: string): string[] {
  try {
    const data: unknown = JSON.parse(sessionStorage.getItem(`sourcepilot.uploads.${notebookId}`) ?? '[]');
    return Array.isArray(data) ? data.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function uploadError(error: unknown) {
  if (isAxiosError(error)) {
    const message: unknown = error.response?.data?.error;
    if (typeof message === 'string') return message;
    if (!error.response) return 'Connection interrupted. Check the Sources list and try again if the file is missing.';
  }
  return 'Could not add this source. Try again.';
}

export default function SourceUpload({ notebookId, collapsed = false, sources = [], onUploadComplete, onTransfersChange }: SourceUploadProps) {
  const formId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const urlInput = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const dragDepth = useRef(0);
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<'file' | 'url'>('file');
  const [language, setLanguage] = useState('auto');
  const [rows, setRows] = useState<UploadRow[]>([]);
  const [restoredActivity] = useState(() => readUploadActivity(notebookId));
  const [url, setUrl] = useState('');
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [validation, setValidation] = useState<string[]>([]);
  const options = useQuery({
    queryKey: ['source-upload-options'],
    enabled: expanded,
    staleTime: 600000,
    queryFn: async ({ signal }) => (await api.get<UploadOptions>(
      `/notebooks/${notebookId}/sources/upload-options`, { signal }
    )).data,
  });

  useEffect(() => {
    onTransfersChange?.(rows.flatMap(row => row.status === 'uploading'
      ? [{ key: row.key, name: row.name, type: row.type, size: row.size, progress: row.progress }]
      : []));
  }, [rows, onTransfersChange]);

  function closeDialog() {
    dialog.current?.close();
  }

  function openDialog(initialMode?: 'file' | 'url') {
    if (initialMode && !submitting.current) {
      setMode(initialMode);
      setValidation([]);
    }
    dialog.current?.showModal();
    setExpanded(true);
    if (initialMode === 'url') requestAnimationFrame(() => urlInput.current?.focus());
  }

  function selectFiles(files: FileList | File[]) {
    if (!options.data || submitting.current) return;
    const { formats, maxBytes } = options.data;
    const added: UploadRow[] = [];
    const issues: string[] = [];
    const failed = new Set(sources.filter(source => source.extraction_status === 'failed').map(source => source.id));
    const seen = new Set(rows.filter(row => row.status !== 'failed' &&
      (row.status !== 'submitted' || !failed.has(row.sourceId))).map(row => row.key));
    for (const file of Array.from(files)) {
      const key = JSON.stringify([file.name, file.size, file.lastModified]);
      const extension = file.name.includes('.') ? file.name.split('.').at(-1)?.toLowerCase() ?? '' : '';
      const format = formats.find(item => item.extensions.includes(extension)) ??
        formats.find(item => item.mimeType === file.type);
      if (!format) issues.push(`${file.name}: unsupported format.`);
      else if (file.size > maxBytes) issues.push(`${file.name}: exceeds the ${formatSourceSize(maxBytes)} limit.`);
      else if (file.size === 0) issues.push(`${file.name}: this file is empty.`);
      else if (seen.has(key)) issues.push(`${file.name}: already selected.`);
      else {
        added.push({ key, name: file.name, type: format.mimeType, file, size: file.size, status: 'ready' });
        seen.add(key);
      }
    }
    setValidation(issues);
    setRows(current => [...current.filter(row => !added.some(file => file.key === row.key)), ...added]);
  }

  function replaceRow(row: UploadRow) {
    setRows(current => current.map(item => item.key === row.key ? row : item));
  }

  function recordUpload(id: string) {
    try {
      const recent = readUploadActivity(notebookId).filter(previous => previous !== id);
      sessionStorage.setItem(`sourcepilot.uploads.${notebookId}`, JSON.stringify([id, ...recent].slice(0, 30)));
    } catch {
      // The source itself is stored on the server, even when session storage is unavailable.
    }
    onUploadComplete();
  }

  async function uploadFile(row: UploadRow) {
    if (!row.file) return;
    replaceRow({ ...row, status: 'uploading', progress: null });
    const body = new FormData();
    body.append('file', row.file);
    body.append('language', language);
    try {
      const { data } = await api.post<NotebookSource>(`/notebooks/${notebookId}/sources`, body, {
        onUploadProgress: ({ loaded, total }) => {
          if (total) {
            const progress = Math.min(100, loaded / total * 100);
            setRows(current => current.map(item => item.key === row.key && item.status === 'uploading'
              ? { ...item, progress } : item));
          }
        },
      });
      replaceRow({ ...row, file: undefined, status: 'submitted', sourceId: data.id });
      recordUpload(data.id);
    } catch (error) {
      const status = isAxiosError(error) ? error.response?.status : undefined;
      const retryable = status === undefined || status === 429 || status >= 500;
      replaceRow({ ...row, status: 'failed', error: uploadError(error), retryable });
      onUploadComplete();
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const ready = rows.filter(canUpload);
    if (mode === 'file' && !ready.length) return;
    const value = url.trim();
    if (mode === 'url' && !/^https?:\/\//i.test(value)) {
      setValidation(['Enter a web address starting with https:// or http://.']);
      return;
    }

    submitting.current = true;
    setUploading(true);
    setValidation([]);
    try {
      if (mode === 'file') {
        // Keep two transfers in flight without waiting for an entire group to finish.
        const queue = [...ready];
        const drain = async () => {
          let row: UploadRow | undefined;
          while ((row = queue.shift())) await uploadFile(row);
        };
        await Promise.all([drain(), drain()]);
      } else {
        const { data } = await api.post<NotebookSource>(`/notebooks/${notebookId}/sources/url`, { url: value, language });
        setRows(current => [...current, { key: data.id, name: value, type: 'text/html', status: 'submitted', sourceId: data.id }]);
        setUrl('');
        recordUpload(data.id);
      }
    } catch (error) {
      setValidation([uploadError(error)]);
    } finally {
      submitting.current = false;
      setUploading(false);
    }
  }

  const selectedIds = new Set(rows.flatMap(row => row.status === 'submitted' ? [row.sourceId] : []));
  const remembered = sources.filter(source => !selectedIds.has(source.id) &&
    (restoredActivity.includes(source.id) || ['pending', 'processing', 'failed'].includes(source.extraction_status)));
  const visibleRows: UploadRow[] = [...rows, ...remembered.map(source => ({
    key: source.id,
    name: source.file_name,
    type: source.file_type,
    status: 'submitted' as const,
    sourceId: source.id,
  }))];
  const addable = rows.some(canUpload);
  const supported = options.data?.formats.map(format => format.label).join(', ');
  const accept = options.data?.formats.flatMap(format => [...format.extensions.map(extension => `.${extension}`), format.mimeType]).join(',');

  return <section className="source-upload" aria-label="Add sources">
    {collapsed ? <div className="notebook-rail-actions">
      <button className="notebook-rail-button" type="button" aria-label="Add sources" title="Add sources"
        aria-haspopup="dialog" aria-controls={formId} onClick={() => openDialog('file')}>
        <Plus size={20} aria-hidden="true" />
      </button>
      <button className="notebook-rail-button" type="button" aria-label="Add YouTube source" title="Add YouTube source"
        aria-haspopup="dialog" aria-controls={formId} disabled={uploading} onClick={() => openDialog('url')}>
        <SquarePlay size={20} aria-hidden="true" />
      </button>
    </div> : <button className="work-button work-primary" type="button" aria-haspopup="dialog" aria-expanded={expanded} aria-controls={formId}
      onClick={() => openDialog()}>
      <Plus size={16} aria-hidden="true" /> Add sources
    </button>}

    <dialog ref={dialog} className="source-upload-dialog" aria-labelledby={`${formId}-title`} onClose={() => {
      setExpanded(false);
      setDragging(false);
      dragDepth.current = 0;
    }}>
      <form id={formId} className="source-upload-form" onSubmit={submit}>
        <header className="source-upload-header">
          <h2 id={`${formId}-title`}>Add sources</h2>
          <button className="work-button work-icon-button" type="button" aria-label="Close upload dialog" onClick={closeDialog}><X size={18} /></button>
        </header>
        <div className="source-upload-methods" role="group" aria-label="Source type">
          <button className="work-button" type="button" aria-pressed={mode === 'file'} disabled={uploading} onClick={() => { setMode('file'); setValidation([]); }}>
            <FileUp size={15} aria-hidden="true" /> Files
          </button>
          <button className="work-button" type="button" aria-pressed={mode === 'url'} disabled={uploading} onClick={() => { setMode('url'); setValidation([]); }}>
            <Globe size={15} aria-hidden="true" /> Web link
          </button>
        </div>
        {mode === 'file' ? <>
          <input ref={picker} hidden type="file" aria-label="Choose files" multiple accept={accept}
            onChange={event => {
              if (event.currentTarget.files) selectFiles(event.currentTarget.files);
              event.currentTarget.value = '';
            }} />
          <button className="source-dropzone" type="button" data-dragging={dragging}
            aria-describedby={`${formId}-formats`} disabled={!options.data || uploading}
            onClick={() => picker.current?.click()}
            onDragEnter={event => { event.preventDefault(); if (event.dataTransfer.types.includes('Files')) { dragDepth.current++; setDragging(true); } }}
            onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = options.data && !uploading ? 'copy' : 'none'; }}
            onDragLeave={event => { event.preventDefault(); if (--dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false); } }}
            onDrop={event => { event.preventDefault(); dragDepth.current = 0; setDragging(false); selectFiles(event.dataTransfer.files); }}>
            <FileUp size={24} aria-hidden="true" />
            <strong>Drop files here or <span>browse</span></strong>
            <small id={`${formId}-formats`}>{options.data ? `${supported} · Up to ${formatSourceSize(options.data.maxBytes)} per file` : options.isError ? 'Upload formats unavailable' : 'Loading supported formats…'}</small>
          </button>
          {options.isError && <button className="work-button" type="button" onClick={() => void options.refetch()}>Retry loading formats</button>}
        </> : <label className="source-upload-field">
          Web or YouTube URL
          <input ref={urlInput} type="url" required disabled={uploading} value={url} placeholder="https://example.com" onChange={event => setUrl(event.target.value)} />
        </label>}

        {validation.length > 0 && <ul className="source-upload-errors" role="alert">
          {validation.map((message, index) => <li key={index}>{message}</li>)}
        </ul>}

        {visibleRows.length > 0 && <ul className="source-upload-list" aria-label="Upload activity">
          {visibleRows.map(row => {
            const source = row.status === 'submitted' ? sources.find(item => item.id === row.sourceId) : undefined;
            const { Icon } = sourceTypeInfo({ file_type: row.type });
            const status = source ? (source.extraction_status === 'completed' ? 'Completed' : sourceStatusLabel(source))
              : row.status === 'submitted' ? 'Queued' : row.status === 'uploading' ? (row.progress === 100 ? 'Confirming upload' : 'Uploading') : row.status === 'failed' ? 'Failed' : 'Ready';
            const error = row.status === 'failed' ? row.error : source?.extraction_status === 'failed' ? source.status_reason : undefined;
            const bytes = row.size ?? (row.type !== 'text/html' ? source?.file_size : undefined);
            return <li key={row.key} className="source-upload-row">
              <span className="source-type-icon"><Icon size={17} aria-hidden="true" /></span>
              <div className="source-upload-row-content">
                <strong title={row.name}>{row.name}</strong>
                <small role="status">{[bytes === undefined ? '' : formatSourceSize(bytes), status].filter(Boolean).join(' · ')}</small>
                {row.status === 'uploading' && <progress aria-label={`Upload progress for ${row.name}`} max={100} value={row.progress ?? undefined} />}
                {error && <small className="source-upload-error">{error}</small>}
              </div>
              {(row.status === 'ready' || row.status === 'failed') && <button className="work-button work-icon-button" type="button" disabled={uploading}
                aria-label={`Remove ${row.name}`} onClick={() => setRows(current => current.filter(item => item.key !== row.key))}>
                <X size={15} aria-hidden="true" />
              </button>}
            </li>;
          })}
        </ul>}

        <label className="source-upload-field">
          Source language
          <select value={language} disabled={uploading} onChange={event => setLanguage(event.target.value)}>
            {SUPPORTED_LANGUAGES.map(option => <option key={option.code} value={option.code}>{option.name}</option>)}
          </select>
        </label>

        <button className="work-button work-primary source-upload-submit" type="submit" disabled={uploading || (mode === 'file' ? !addable : !url.trim())}>
          {uploading ? 'Uploading…' : mode === 'url' ? 'Add link' : 'Upload'}
        </button>
      </form>
    </dialog>
  </section>;
}
