import SourcePilotLogo from '../components/SourcePilotLogo';
import { useStepTransition } from '../hooks/useStepTransition';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Navigate, useLocation, useNavigate, useParams, Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, BookOpen, FlaskConical, MessageSquare, NotebookPen, PanelLeft, PanelLeftOpen, Search } from 'lucide-react';
import api from '../lib/api';
import { useAuthStore } from '../store/auth';
import SourceUpload, { type SourceTransfer } from '../components/SourceUpload';
import SourceList, { sourceName, useNotebookSources } from '../components/SourceList';
import ChatPanel from '../components/ChatPanel';
import StudioPanel from '../components/StudioPanel';
import NotesPanel, { type NoteDraft } from '../components/NotesPanel';
import NotebookHeaderActions from '../components/NotebookHeaderActions';
import NotebookPanelHeader from '../components/NotebookPanelHeader';
import type { SearchLaunch } from '../components/NotebookSearchWorkspace';
import '../styles/notebook.css';
import PanelResizeHandle from '../components/PanelResizeHandle';
import { clampPanelWidth, usePanelLayout, useSavedPanelVisibility, useSavedPanelWidth } from '../hooks/usePanelSizing';
import { readWorkspaceEntry, type WorkspaceEntry } from '../lib/workspaceEntry';

type Notebook = { name: string; description?: string; can_manage?: boolean };
type Overlay = 'sources' | 'studio';
const COLLAPSED_PANEL_WIDTH = 56;
const DEFAULT_PANEL_WIDTH = 320;
const MIN_PANEL_WIDTH = 260;
const MAX_PANEL_WIDTH = 480;
const MIN_CHAT_WIDTH = 480;

export default function NotebookPage() {
  const { id } = useParams<{ id: string }>();
  const { state, pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  const entry = readWorkspaceEntry(state?.entry);
  const token = useAuthStore(state => state.token);
  useEffect(() => {
    if (token && id && entry) {
      navigate({ pathname, search, hash }, { replace: true, state: { ...state, entry: undefined } });
    }
  }, [entry, hash, id, navigate, pathname, search, state, token]);
  if (!token) return <Navigate to="/login" replace state={{ notebookId: id }} />;
  return id ? <NotebookWorkspace key={id} id={id} entry={entry} /> : <Navigate to="/dashboard" replace />;
}

function NotebookWorkspace({ id, entry: requestedEntry }: { id: string; entry?: WorkspaceEntry }) {
  const queryClient = useQueryClient();
  const [entry] = useState(requestedEntry);
  const [compact, setCompact] = useState(() => matchMedia('(max-width: 1120px)').matches);
  const [sourcesOpen, saveSourcesOpen] = useSavedPanelVisibility('sources', true);
  const [mobileSourcesOpen, saveMobileSourcesOpen] = useSavedPanelVisibility('sources-compact', false);
  const [mobileStudioOpen, saveMobileStudioOpen] = useSavedPanelVisibility('studio-compact', false);
  const sourcesToggle = useRef<HTMLButtonElement>(null);
  const studioToggle = useRef<HTMLButtonElement>(null);
  const [transfers, setTransfers] = useState<SourceTransfer[]>([]);
  const [studioOpen, saveStudioOpen] = useSavedPanelVisibility('studio', true);
  const [overlay, setOverlay] = useState<Overlay | undefined>(() => entry === 'sources' || entry === 'studio' ? entry : (compact ? (mobileSourcesOpen ? 'sources' : mobileStudioOpen ? 'studio' : undefined) : undefined));
  const [view, setView] = useState<'chat' | 'notes'>(() => entry === 'notes' ? 'notes' : 'chat');
  const chatPane = useStepTransition(view, 0, view === 'chat', -24);
  const notesPane = useStepTransition(view, 1, view === 'notes', 24);
  const [noteDraft, setNoteDraft] = useState<NoteDraft>();
  const [selected, setSelected] = useState<string[]>([]);
  const [searchLaunch, setSearchLaunch] = useState<SearchLaunch>();
  const [requestedSource, setRequestedSource] = useState<{ id: string }>();
  const [studioDraft, setStudioDraft] = useState<{ text: string }>();
  const notebook = useQuery({
    queryKey: ['notebook', id],
    queryFn: async ({ signal }) => (await api.get<Notebook>(`/notebooks/${id}`, { signal })).data,
  });
  const sources = useNotebookSources(id);

  const canOpenPanel = notebook.isSuccess && notebook.data.can_manage !== false;
  useEffect(() => {
    if (!canOpenPanel) return;
    if (entry === 'sources') saveSourcesOpen(true);
    if (entry === 'studio') saveStudioOpen(true);
  }, [canOpenPanel, entry, saveSourcesOpen, saveStudioOpen]);

  useEffect(() => {
    const query = matchMedia('(max-width: 1120px)');
    const resize = (event: MediaQueryListEvent) => {
      setCompact(event.matches);
      setOverlay(event.matches ? (mobileSourcesOpen ? 'sources' : mobileStudioOpen ? 'studio' : undefined) : undefined);
    };
    query.addEventListener('change', resize);
    return () => query.removeEventListener('change', resize);
  }, [mobileSourcesOpen, mobileStudioOpen]);
  useEffect(() => {
    if (!compact || !canOpenPanel) return;
    saveMobileSourcesOpen(overlay === 'sources');
    saveMobileStudioOpen(overlay === 'studio');
    if (overlay) document.getElementById(`workspace-${overlay}`)?.focus({ preventScroll: true });
  }, [compact, overlay, canOpenPanel, saveMobileSourcesOpen, saveMobileStudioOpen]);
  useEffect(() => {
    if (!overlay || !compact) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
      setOverlay(undefined);
      (overlay === 'sources' ? sourcesToggle : studioToggle).current?.focus({ preventScroll: true });
    } };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [compact, overlay]);

  function toggle(panel: Overlay) {
    if (compact) setOverlay(current => current === panel ? undefined : panel);
    else if (panel === 'sources') saveSourcesOpen(!sourcesOpen);
    else saveStudioOpen(!studioOpen);
  }

  function closePanel(panel: Overlay) {
    if (compact) setOverlay(undefined);
    else if (panel === 'sources') saveSourcesOpen(false);
    else saveStudioOpen(false);
    (panel === 'sources' ? sourcesToggle : studioToggle).current?.focus({ preventScroll: true });
  }

  function expandPanel(panel: Overlay) {
    if (compact) setOverlay(panel);
    else {
      if (panel === 'sources') saveSourcesOpen(true);
      else saveStudioOpen(true);
      requestAnimationFrame(() => document.getElementById(`workspace-${panel}`)?.focus({ preventScroll: true }));
    }
  }

  function openSource(sourceId: string) {
    expandPanel('sources');
    setRequestedSource({ id: sourceId });
  }

  function openNote(draft: NoteDraft) {
    setNoteDraft(draft);
    setOverlay(undefined);
    setView('notes');
  }

  const showSources = compact ? overlay === 'sources' : sourcesOpen;
  const showStudio = compact ? overlay === 'studio' : studioOpen;
  const sourcesPane = useStepTransition('sources', 0, showSources, -18);
  const panelLayout = usePanelLayout();
  const [savedSourcesWidth, saveSourcesWidth] = useSavedPanelWidth('sources');
  const [savedStudioWidth, saveStudioWidth] = useSavedPanelWidth('studio');
  const railWidth = (Number(!showSources) + Number(!showStudio)) * COLLAPSED_PANEL_WIDTH;
  const panelBudget = panelLayout.width - MIN_CHAT_WIDTH - railWidth;
  // Give both expanded panels the same independent resize limit while reserving space for Chat.
  const panelMax = clampPanelWidth(showSources && showStudio ? Math.floor(panelBudget / 2) : panelBudget,
    MIN_PANEL_WIDTH, MAX_PANEL_WIDTH);
  const sourcesWidth = clampPanelWidth(savedSourcesWidth ?? DEFAULT_PANEL_WIDTH, MIN_PANEL_WIDTH, panelMax);
  const studioWidth = clampPanelWidth(savedStudioWidth ?? DEFAULT_PANEL_WIDTH, MIN_PANEL_WIDTH, panelMax);
  const readySources = sources.data?.filter(source => source.extraction_status === 'completed') ?? [];
  const usableSelection = selected.filter(sourceId => readySources.some(source => source.id === sourceId));
  const back = <Link className="work-button" to="/dashboard" aria-label="Back to dashboard" title="Back to dashboard"><ArrowLeft size={16} /><span className="notebook-back-label">Notebooks</span></Link>;

  if (notebook.isPending || notebook.isError) return <main className="notebook-loading">{back}
    <div className="work-empty" role={notebook.isError ? 'alert' : 'status'}><BookOpen size={24} /><h1>{notebook.isError ? 'Could not open notebook' : 'Loading notebook…'}</h1>
      {notebook.isError && <button className="work-button" onClick={() => void notebook.refetch()}>Retry</button>}</div>
  </main>;

  if (notebook.data.can_manage === false) return <main className="shared-notebook redesign-shared-notebook">{back}
    <h1>{notebook.data.name}</h1>{notebook.data.description && <p>{notebook.data.description}</p>}
    <h2>Sources</h2><SourceList notebookId={id} sources={sources} />
  </main>;

  return <div className="notebook-shell">
    <header className="workspace-bar">
      <div className="workspace-identity">{back}<span className="notebook-brand" title="SourcePilot"><SourcePilotLogo alt="SourcePilot" /></span><h1 title={notebook.data.name}>{notebook.data.name}</h1></div>
      <NotebookHeaderActions />
      <div className="workspace-switcher">
        <nav className="glass-pill-nav notebook-view-pills" aria-label="Notebook views">
          <button className="glass-pill-tab" aria-pressed={view === 'chat'} onClick={() => { setView('chat'); setOverlay(undefined); }}><MessageSquare size={15} aria-hidden="true" /> Chat</button>
          <button className="glass-pill-tab" aria-pressed={view === 'notes'} onClick={() => { setView('notes'); setOverlay(undefined); }}><NotebookPen size={15} aria-hidden="true" /> Notes</button>
        </nav>
        <div className="glass-pill-nav" role="group" aria-label="Notebook panels">
          <button ref={sourcesToggle} className="glass-pill-tab" title={showSources ? 'Collapse Sources' : 'Expand Sources'} aria-controls="workspace-sources" aria-expanded={showSources} onClick={() => toggle('sources')}><PanelLeft size={15} aria-hidden="true" /> Sources</button>
          <button ref={studioToggle} className="glass-pill-tab" title={showStudio ? 'Collapse Studio' : 'Expand Studio'} aria-controls="workspace-studio" aria-expanded={showStudio} onClick={() => toggle('studio')}><FlaskConical size={15} aria-hidden="true" /> Studio</button>
        </div>
      </div>
    </header>
    <div className="workspace-body" ref={panelLayout.observe} style={{
      '--workspace-sources-width': `${sourcesWidth}px`,
      '--workspace-studio-width': `${studioWidth}px`,
      '--notebook-rail-width': `${COLLAPSED_PANEL_WIDTH}px`,
    } as CSSProperties}>
      {compact && overlay && <button className="workspace-scrim" onClick={() => closePanel(overlay)} aria-label="Close panel" />}
      <aside id="workspace-sources" className="workspace-panel workspace-sources" data-collapsed={!showSources} aria-label="Sources" tabIndex={-1}>
        {showSources ? <NotebookPanelHeader title="Sources" onClose={() => closePanel('sources')}
          subtitle={sources.data ? `${sources.data.length} ${sources.data.length === 1 ? 'resource' : 'resources'}` : 'Notebook library'} /> :
          <div className="notebook-rail-actions">
            <button className="notebook-rail-button notebook-rail-expand" type="button" aria-label="Expand Sources" title="Expand Sources"
              aria-expanded={false} onClick={() => expandPanel('sources')}><PanelLeftOpen size={20} aria-hidden="true" /></button>
          </div>}
        <div className="workspace-panel-content" ref={sourcesPane}>
          <div className="notebook-source-actions"><SourceUpload notebookId={id} collapsed={!showSources} sources={sources.data} onTransfersChange={setTransfers} onUploadComplete={() => {
            void queryClient.invalidateQueries({ queryKey: ['sources', id] });
            void queryClient.invalidateQueries({ queryKey: ['notebooks'] });
          }} />
            {showSources && <button className="work-button" type="button" onClick={() => openNote({})}><NotebookPen size={15} /> Create note</button>}
          </div>
          <div hidden={!showSources}>
            <button className="work-button notebook-search-launch" type="button" onClick={() => {
              setView('chat'); setOverlay(undefined); setSearchLaunch({ id: 'workspace' });
            }}><Search size={16} aria-hidden="true" /> Search sources and web</button>
            <SourceList notebookId={id} sources={sources} selected={usableSelection} transfers={transfers} requestedSource={requestedSource}
              onSelectMany={(ids, checked) => setSelected(current => checked ? [...new Set([...current, ...ids])] : current.filter(id => !ids.includes(id)))}
              onRemoved={ids => setSelected(current => current.filter(sourceId => !ids.includes(sourceId)))} onSelect={sourceId => setSelected(current => current.includes(sourceId) ? current.filter(item => item !== sourceId) : [...current, sourceId])} />
          </div>
        </div>
        {!compact && showSources && <PanelResizeHandle label="Resize Sources" controls="workspace-sources"
          layout={panelLayout.element} property="--workspace-sources-width" direction={1}
          size={sourcesWidth} min={MIN_PANEL_WIDTH} max={panelMax} onCommit={saveSourcesWidth}
          collapse={{ threshold: 64, onCollapse: () => closePanel('sources') }} />}
      </aside>
      <main className="workspace-main" ref={element => element?.toggleAttribute('inert', Boolean(compact && overlay))}>
        <div className="workspace-chat" ref={chatPane} hidden={view !== 'chat'}><ChatPanel notebookId={id} sourceIds={usableSelection}
          sources={readySources.map(source => ({ id: source.id, name: sourceName(source) }))} onSelectionChange={setSelected}
          searchLaunch={searchLaunch} onOpenSource={openSource}
          studioDraft={studioDraft} onSaveNote={content => openNote({ title: 'Research response', content })} /></div>
        <div className="workspace-notes" ref={notesPane} hidden={view !== 'notes'}><NotesPanel notebookId={id} requestedNote={noteDraft} /></div>
      </main>
      <aside id="workspace-studio" className="workspace-panel workspace-studio" data-collapsed={!showStudio} aria-label="Studio" tabIndex={-1}>
        <StudioPanel notebookId={id} sourceIds={usableSelection} visible={showStudio} onClose={() => closePanel('studio')} onExpand={() => expandPanel('studio')}
          onOpenSource={openSource} onUseInChat={text => { setView('chat'); setOverlay(undefined); setStudioDraft({ text }); }} />
        {!compact && showStudio && <PanelResizeHandle label="Resize Studio" controls="workspace-studio"
          layout={panelLayout.element} property="--workspace-studio-width" direction={-1}
          size={studioWidth} min={MIN_PANEL_WIDTH} max={panelMax} onCommit={saveStudioWidth} collapse={{ threshold: 64, onCollapse: () => closePanel('studio') }} />}
      </aside>
    </div>
  </div>;
}
