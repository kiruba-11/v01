import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Eraser, ExternalLink, Globe, History, Plus, Search, Settings2, X } from 'lucide-react';
import api from '../lib/api';
import {
  readResearchStorage, readSearchPreferences, RELEVANCE_MODES, RESEARCH_DEPTHS, runNotebookResearch, SEARCH_PROVIDERS,
  SEARCH_SCOPES, writeResearchStorage, type ResearchHit, type SearchPreferences,
} from '../lib/notebookResearch';
import { useAuthStore } from '../store/auth';

export type SearchLaunch = { id: string; query?: string };
type Entry = { query: string; date: string; preferences: SearchPreferences };
type View = 'search' | 'settings' | 'history';

const suggestions = [
  'Find key concepts in my sources', 'Find important definitions', 'Find information about a particular topic',
  'Compare information across sources', 'Find missing information', 'Find related external resources',
];

function historyFor(key: string) {
  const saved = readResearchStorage<unknown>(key, []);
  return Array.isArray(saved) ? saved.filter((row): row is Entry =>
    typeof row?.query === 'string' && typeof row.date === 'string' && Number.isFinite(Date.parse(row.date)) && row.preferences
  ).slice(0, 12) : [];
}

function SearchSettings({ value, onChange, selectedCount }: {
  value: SearchPreferences; onChange: (value: SearchPreferences) => void; selectedCount: number;
}) {
  return <div className="research-settings-grid">
    <label>Search provider<select value={value.provider} onChange={event => onChange({ ...value, provider: event.target.value as SearchPreferences['provider'] })}>
      {Object.entries(SEARCH_PROVIDERS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    <label>Search mode<select value={value.scope} onChange={event => onChange({ ...value, scope: event.target.value as SearchPreferences['scope'] })}>
      {Object.entries(SEARCH_SCOPES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    <label>Research depth<select value={value.depth} onChange={event => onChange({ ...value, depth: event.target.value as SearchPreferences['depth'] })}>
      {Object.entries(RESEARCH_DEPTHS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    <label>Notebook source scope<select value={value.selection} onChange={event => onChange({ ...value, selection: event.target.value as SearchPreferences['selection'] })}>
      <option value="all">All ready sources</option><option value="selected">Selected sources ({selectedCount})</option>
    </select></label>
    <label>Result limit<select value={value.limit} onChange={event => onChange({ ...value, limit: Number(event.target.value) })}>
      {[5, 10, 15, 20].map(limit => <option key={limit}>{limit}</option>)}
    </select></label>
    <label>Notebook relevance<select value={value.relevance} onChange={event => onChange({ ...value, relevance: event.target.value as SearchPreferences['relevance'] })}>
      {Object.entries(RELEVANCE_MODES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    <label className="research-check"><input type="checkbox" checked={value.notebook} onChange={event => onChange({ ...value, notebook: event.target.checked })} /> Enable notebook search</label>
    <label className="research-check"><input type="checkbox" checked={value.web} onChange={event => onChange({ ...value, web: event.target.checked })} /> Enable web search</label>
  </div>;
}

export default function NotebookSearchWorkspace({ notebookId, selectedIds, launch, onOpenSource }: {
  notebookId: string; selectedIds: string[]; launch?: SearchLaunch;
  onOpenSource?: (id: string) => void;
}) {
  const accountId = useAuthStore(state => state.user?.id ?? 'local');
  const preferencesKey = 'sourcepilot.search.preferences.' + accountId;
  const historyKey = 'sourcepilot.search.history.' + accountId + '.' + notebookId;
  const [preferences, setPreferences] = useState(() => readSearchPreferences(readResearchStorage(preferencesKey, null)));
  const [history, setHistory] = useState(() => historyFor(historyKey));
  const [view, setView] = useState<View>('search');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ResearchHit[]>();
  const [stage, setStage] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [imported, setImported] = useState<string[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController>();
  const handled = useRef<SearchLaunch>();
  const titleId = useId();
  const client = useQueryClient();
  const add = useMutation({
    mutationFn: async (url: string) => api.post('/notebooks/' + notebookId + '/sources/url', { url }),
    onSuccess: (_, url) => {
      setImported(current => [...current, url]);
      void client.invalidateQueries({ queryKey: ['sources', notebookId] });
      void client.invalidateQueries({ queryKey: ['notebooks'] });
    },
  });

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => { writeResearchStorage(preferencesKey, preferences); }, [preferencesKey, preferences]);
  useEffect(() => { writeResearchStorage(historyKey, history); }, [historyKey, history]);

  function stop() {
    pending.current?.abort();
    pending.current = undefined;
    setStage('');
  }

  function close() {
    stop();
    dialog.current?.close();
  }

  function clear() {
    stop();
    setQuery('');
    setNotice('');
    setError('');
    setResults(undefined);
  }

  function changePreferences(next: SearchPreferences) {
    stop();
    setPreferences(next);
    setNotice('');
    setError('');
    setResults(undefined);
  }

  async function search(text: string, options: SearchPreferences) {
    const term = text.trim().slice(0, 500);
    if (!term) return;
    stop();
    const request = new AbortController();
    pending.current = request;
    setView('search');
    setQuery(term);
    setResults(undefined);
    setNotice('');
    setError('');
    try {
      const outcome = await runNotebookResearch({
        notebookId, query: term, preferences: options, selectedIds,
        signal: request.signal, onStage: setStage,
      });
      if (pending.current !== request) return;
      setResults(outcome.results);
      setNotice(outcome.warning);
      setHistory(current => [{
        query: term, preferences: options, date: new Date().toISOString(),
      }, ...current.filter(entry => entry.query !== term || entry.preferences.scope !== options.scope || entry.preferences.depth !== options.depth)].slice(0, 12));
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : 'Search failed. Try again.');
    } finally {
      if (pending.current === request) {
        pending.current = undefined;
        setStage('');
      }
    }
  }

  useLayoutEffect(() => {
    if (!launch || handled.current === launch) return;
    handled.current = launch;
    if (!dialog.current?.open) dialog.current?.showModal();
    if (launch.id === 'search-settings') { setView('settings'); return; }
    if (launch.id === 'search-history') { setView('history'); return; }
    setView('search');
    if (launch.id === 'clear-search') { clear(); return; }

    const next = { ...preferences };
    if (launch.id === 'search') next.scope = 'notebook';
    if (launch.id === 'web-search') next.scope = 'web';
    if (launch.id === 'source-search') { next.scope = 'notebook'; next.selection = 'selected'; }
    if (launch.id === 'deep-research') next.depth = 'deep';
    if (launch.id === 'fast-research') next.depth = 'fast';
    if (next.scope !== preferences.scope || next.depth !== preferences.depth || next.selection !== preferences.selection) {
      changePreferences(next);
    }
    if (launch.query?.trim()) void search(launch.query, next);
    else requestAnimationFrame(() => input.current?.focus());
  });

  const scopeLabel = SEARCH_SCOPES[preferences.scope] + ' · ' + RESEARCH_DEPTHS[preferences.depth];

  return <dialog className="work-dialog research-workspace" ref={dialog} aria-labelledby={titleId}
    onClose={() => { if (!dialog.current?.open) stop(); }}>
    <header>
      <div><h2 id={titleId}>{view === 'settings' ? 'Search settings' : view === 'history' ? 'Search history' : 'Search'}</h2>
        <p className="work-muted">{scopeLabel}</p></div>
      <div className="work-actions">
        <button className="work-button work-icon-button" type="button" aria-label="Open search settings" title="Search settings" onClick={() => setView('settings')}><Settings2 size={16} /></button>
        <button className="work-button work-icon-button" type="button" aria-label="Open search history" title="Search history" onClick={() => setView('history')}><History size={16} /></button>
        {view === 'search' && <button className="work-button work-icon-button" type="button" aria-label="Clear search" title="Clear search"
          disabled={!query && !results} onClick={() => { clear(); input.current?.focus(); }}><Eraser size={16} /></button>}
        <button className="work-button work-icon-button" type="button" aria-label="Close search" onClick={close}><X size={17} /></button>
      </div>
    </header>
    {view !== 'search' && <button className="work-button" type="button" onClick={() => setView('search')}>Back to search</button>}
    {view === 'settings' && <SearchSettings value={preferences} onChange={changePreferences} selectedCount={selectedIds.length} />}
    {view === 'search' && <>
      <form className="research-search-form" onSubmit={event => { event.preventDefault(); void search(query, preferences); }}>
        <div className="research-search-input">
          <Search size={18} aria-hidden="true" />
          <input ref={input} aria-label="Search query" type="search" placeholder="Search for a topic or question" value={query} maxLength={500}
            onChange={event => setQuery(event.target.value)} />
          {query && <button className="work-button work-icon-button" type="button" aria-label="Clear search query" title="Clear search" onClick={() => { clear(); input.current?.focus(); }}><X size={15} /></button>}
          <kbd aria-hidden="true">Enter</kbd>
        </div>
        <button className="work-button work-primary" type="submit" disabled={!query.trim() || !!stage}>Search</button>
      </form>
      <div className="work-actions research-search-modes" aria-label="Search modes" role="group">
        {Object.entries(SEARCH_SCOPES).map(([id, label]) => <button key={id} className="work-button" type="button" aria-pressed={preferences.scope === id}
          onClick={() => changePreferences({ ...preferences, scope: id as SearchPreferences['scope'] })}>{label}</button>)}
        {Object.entries(RESEARCH_DEPTHS).map(([id, label]) => <button key={id} className="work-button" type="button" aria-pressed={preferences.depth === id}
          onClick={() => changePreferences({ ...preferences, depth: id as SearchPreferences['depth'] })}>{label}</button>)}
      </div>
      {stage && <div className="work-actions"><p role="status" className="work-muted">{stage}</p><button type="button" className="work-button" onClick={stop}>Cancel search</button></div>}
      {error && <p role="alert" className="work-error">{error}</p>}
      {notice && <p role="status" className="work-muted">{notice}</p>}
      {!query.trim() && !stage && <section aria-label="Search suggestions">
        <h3>Search suggestions</h3>
        <div className="research-search-suggestions">{suggestions.map(suggestion => <button type="button" key={suggestion} className="work-button"
          onClick={() => { setQuery(suggestion); input.current?.focus(); }}>{suggestion}</button>)}</div>
      </section>}
      {results && <section aria-label="Search results">
        <h3>Search results</h3>
        {results.length === 0 && <p className="work-muted">No results found. Try a different query or search scope.</p>}
        <ul className="research-search-results">{results.map((result, index) => {
          const origin = result.kind === 'web' ? new URL(result.url).hostname : result.title;
          const location = result.kind === 'notebook' ? result.location?.formattedTimestamp ?? (result.location?.page ? 'Page ' + result.location.page : '') : '';
          return <li key={result.kind + ':' + result.id}>
            {result.kind === 'notebook' ? <BookOpen size={17} aria-hidden="true" /> : <Globe size={17} aria-hidden="true" />}
            <div><strong>{result.title}</strong><p className="work-muted">[{index + 1}] {origin}{location ? ' · ' + location : ''}{
              typeof result.relevance === 'number' && Number.isFinite(result.relevance) ? ' · Relevance ' + result.relevance.toFixed(2) : ''}</p>
              {result.snippet && <p>{result.snippet}</p>}
              <div className="work-actions">
                {result.kind === 'notebook' ? <button className="work-button" type="button" onClick={() => { close(); onOpenSource?.(result.sourceId); }}>Open source</button> :
                  <><a className="work-button" href={result.url} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Open source</a>
                    <button className="work-button" type="button" disabled={add.isPending || imported.includes(result.url)}
                      onClick={() => add.mutate(result.url)}><Plus size={14} /> {imported.includes(result.url) ? 'Added' : 'Add to notebook'}</button></>}
              </div>
            </div>
          </li>;
        })}</ul>
        {add.isError && <p role="alert" className="work-error">Could not import the web source.</p>}
      </section>}
    </>}
    {(view === 'history' || (view === 'search' && !query.trim())) && <section aria-label="Recent searches">
      <div className="research-history-heading"><h3>Recent searches</h3>
        {history.length > 0 && <button className="work-button" type="button" onClick={() => setHistory([])}>Clear history</button>}
      </div>
      {history.length === 0 && <p className="work-muted">Recent searches will appear here.</p>}
      <ul className="research-search-history">{history.map(entry => <li key={entry.date + entry.query}>
        <div><strong>{entry.query}</strong><small className="work-muted">{new Date(entry.date).toLocaleString()} · {SEARCH_SCOPES[entry.preferences.scope]} · {RESEARCH_DEPTHS[entry.preferences.depth]}</small></div>
        <button className="work-button" type="button" aria-label={'Repeat search for ' + entry.query}
          onClick={() => { const next = readSearchPreferences(entry.preferences); setPreferences(next); void search(entry.query, next); }}>Repeat</button>
      </li>)}</ul>
    </section>}
  </dialog>;
}
