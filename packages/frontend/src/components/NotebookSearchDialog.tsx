import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUpRight, BookOpen, Plus, Search, X } from 'lucide-react';

interface Result {
  id: string;
  name: string;
  description?: string;
}

interface NotebookSearchDialogProps<T extends Result> {
  title: string;
  notebooks: T[];
  loading: boolean;
  failed: boolean;
  retry: () => void;
  close: () => void;
  onSelect: (notebook: T) => void;
  onCreate: () => void;
}

export default function NotebookSearchDialog<T extends Result>({
  title, notebooks, loading, failed, retry, close, onSelect, onCreate,
}: NotebookSearchDialogProps<T>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const resultList = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const results = notebooks.filter(notebook =>
    `${notebook.name} ${notebook.description ?? ''}`.toLowerCase().includes(term)
  );

  useLayoutEffect(() => {
    const modal = dialog.current;
    const opener = document.activeElement;
    modal?.showModal();
    input.current?.focus();
    return () => {
      modal?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  function navigateResults(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === 'Enter' && event.target === input.current && results[0]) {
      event.preventDefault();
      onSelect(results[0]);
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = Array.from(resultList.current?.querySelectorAll('button') ?? []);
    const position = buttons.indexOf(event.target as HTMLButtonElement);
    if (!buttons.length || (position === -1 && event.target !== input.current)) return;
    event.preventDefault();
    const next = position === -1 && event.key === 'ArrowUp'
      ? buttons.length - 1 : position + (event.key === 'ArrowDown' ? 1 : -1);
    if (next < 0) input.current?.focus();
    else buttons[Math.min(next, buttons.length - 1)]?.focus();
  }

  return (
    <dialog className="work-dialog dashboard-search-dialog" ref={dialog} aria-labelledby="notebook-search-title"
      onCancel={event => { event.preventDefault(); close(); }} onKeyDown={navigateResults}>
      <header>
        <h2 id="notebook-search-title">{title}</h2>
        <button className="work-button work-icon-button" type="button" onClick={close} aria-label="Close search"><X size={16} aria-hidden="true" /></button>
      </header>
      <label className="dashboard-search-prompt">
        <Search size={17} aria-hidden="true" />
        <input ref={input} autoFocus type="search" aria-label="Search notebooks" placeholder="Search notebooks" value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      {loading ? <p className="work-muted" role="status">Loading notebooks…</p> :
        failed ? <div className="work-error" role="alert"><p>Notebooks could not load.</p><button className="work-button" onClick={retry}>Retry</button></div> :
        results.length ? <ul className="dashboard-search-results" ref={resultList}>
          {results.map(notebook => <li key={notebook.id}>
            <button type="button" className="dashboard-search-result" onClick={() => onSelect(notebook)}>
              <BookOpen size={17} aria-hidden="true" />
              <span><strong>{notebook.name}</strong>{notebook.description && <small>{notebook.description}</small>}</span>
              <ArrowUpRight size={15} aria-hidden="true" />
            </button>
          </li>)}
        </ul> : <div className="work-empty">
          <BookOpen size={23} aria-hidden="true" />
          <p role="status">{term ? 'No notebooks match your search.' : 'No notebooks available.'}</p>
          {!term && <button className="work-button work-primary" onClick={onCreate}><Plus size={16} aria-hidden="true" /> Create notebook</button>}
        </div>}
    </dialog>
  );
}
