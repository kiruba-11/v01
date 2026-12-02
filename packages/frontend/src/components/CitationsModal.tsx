import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, Copy, Download, X } from 'lucide-react';
import api from '../lib/api';
import { downloadFile } from '../lib/download';

interface Citation {
  sourceId: string;
  fileName: string;
  snippet: string;
  location?: Record<string, unknown>;
}

function sourceLocation(location?: Record<string, unknown>) {
  if (typeof location?.formattedTimestamp === 'string') return location.formattedTimestamp;
  if (typeof location?.page === 'number') return `Page ${location.page}`;
  if (typeof location?.timestamp === 'number') return `${Math.floor(location.timestamp / 60)}:${String(Math.floor(location.timestamp % 60)).padStart(2, '0')}`;
  return '';
}

export default function CitationsModal({ isOpen, onClose, citations, messageId, notebookId }: {
  isOpen: boolean;
  onClose: () => void;
  citations: Citation[];
  messageId: string;
  notebookId: string;
  conversationId: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<Citation>();
  const [copyLabel, setCopyLabel] = useState('Copy');
  const details = useQuery({
    queryKey: ['source-preview', notebookId, selected?.sourceId, 'reference'],
    enabled: Boolean(isOpen && selected),
    queryFn: async ({ signal }) => (await api.get<{ chunks: { chunk_index: number; content: string }[] }>(
      `/notebooks/${notebookId}/sources/${selected?.sourceId}`, { signal }
    )).data,
  });
  useEffect(() => {
    const element = dialog.current;
    if (isOpen && element && !element.open) element.showModal();
    if (!isOpen && element?.open) element.close();
  }, [isOpen]);

  const markdown = citations.map(citation => `## ${citation.fileName}\n\n${citation.snippet}`).join('\n\n');

  return <dialog className="work-dialog citations-dialog" ref={dialog} aria-labelledby="reference-dialog-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><h2 id="reference-dialog-title"><BookOpen size={18} /> References</h2><button className="work-button work-icon-button" autoFocus aria-label="Close references" onClick={onClose}><X size={16} /></button></header>
    <div className="work-actions">
      <button className="work-button" onClick={async () => {
        try { await navigator.clipboard.writeText(markdown); setCopyLabel('Copied'); } catch { setCopyLabel('Copy failed'); }
      }}><Copy size={15} /> {copyLabel}</button>
      <button className="work-button" onClick={() => downloadFile(markdown, `references-${messageId}.md`, 'text/markdown')}><Download size={15} /> Markdown</button>
      <button className="work-button" onClick={() => downloadFile(JSON.stringify(citations, null, 2), `references-${messageId}.json`, 'application/json')}><Download size={15} /> JSON</button>
    </div>
    <ol>{citations.map((citation, index) => <li key={`${citation.sourceId}-${index}`}>
      <h3>{citation.fileName}</h3>
      {sourceLocation(citation.location) && <small>{sourceLocation(citation.location)}</small>}
      <blockquote className="document-reading">{citation.snippet}</blockquote>
      <button className="work-button" aria-expanded={selected === citation} onClick={() => setSelected(selected === citation ? undefined : citation)}>{selected === citation ? 'Hide source text' : 'View source text'}</button>
      {selected === citation && (details.isPending ? <p role="status">Loading source…</p> : details.isError ?
        <p className="work-error">Source text could not load. <button className="work-button" onClick={() => void details.refetch()}>Retry</button></p> :
        details.data?.chunks.length ? <div className="citation-text document-reading">{details.data.chunks.map(chunk => <p key={chunk.chunk_index}>{chunk.content}</p>)}</div> : <p>No extracted text is available.</p>)}
    </li>)}</ol>
  </dialog>;
}
