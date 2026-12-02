import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Navigate, useLocation, useParams, Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, BookOpen, FlaskConical, MessageSquare, NotebookPen, PanelLeft, X } from 'lucide-react';
import api from '../lib/api';
import { useAuthStore } from '../store/auth';
import SourceUpload, { type SourceTransfer } from '../components/SourceUpload';
import SourceList, { useNotebookSources } from '../components/SourceList';
import ChatPanel from '../components/ChatPanel';
import StudioPanel from '../components/StudioPanel';
import NotesPanel from '../components/NotesPanel';
import ThemeButton from '../components/ThemeButton';
import PanelResizeHandle from '../components/PanelResizeHandle';
import { clampPanelWidth, usePanelLayout, useSavedPanelVisibility, useSavedPanelWidth } from '../hooks/usePanelSizing';
import { readWorkspaceEntry, type WorkspaceEntry } from '../lib/workspaceEntry';

type Notebook = { name: string; description?: string; can_manage?: boolean };
type Overlay = 'sources' | 'studio';

export default function NotebookPage() {
  const { id } = useParams<{ id: string }>();
  const { state } = useLocation();
  const entry = readWorkspaceEntry(state?.entry);
  const token = useAuthStore(state => state.token);
  if (!token) return <Navigate to="/login" replace state={{ notebookId: id }} />;
  return id ? <NotebookWorkspace key={id} id={id} entry={entry} /> : <Navigate to="/dashboard" replace />;
}

function NotebookWorkspace({ id, entry }: { id: string; entry?: WorkspaceEntry }) {
  const queryClient = useQueryClient();
  const [compact, setCompact] = useState(() => matchMedia('(max-width: 1120px)').matches);
  const [sourcesOpen, saveSourcesOpen] = useSavedPanelVisibility('sources', true);
  const [mobileSourcesOpen, saveMobileSourcesOpen] = useSavedPanelVisibility('sources-compact', false);
  const sourcesToggle = useRef<HTMLButtonElement>(null);
  const [transfers, setTransfers] = useState<SourceTransfer[]>([]);
  const [studioOpen, setStudioOpen] = useState(true);
  const [overlay, setOverlay] = useState<Overlay | undefined>(() => entry === 'sources' || entry === 'studio' ? entry : (compact && mobileSourcesOpen ? 'sources' : undefined));
  const [view, setView] = useState<'chat' | 'notes'>(() => entry === 'notes' ? 'notes' : 'chat');
  const [selected, setSelected] = useState<string[]>([]);
  const [studioDraft, setStudioDraft] = useState<{ text: string }>();
  const notebook = useQuery({
    queryKey: ['notebook', id],
    queryFn: async ({ signal }) => (await api.get<Notebook>(`/notebooks/${id}`, { signal })).data,
  });
  const sources = useNotebookSources(id);

  const canOpenPanel = notebook.isSuccess && notebook.data.can_manage !== false;
  useEffect(() => {
    if (canOpenPanel && (entry === 'sources' || entry === 'studio')) {
      document.getElementById(`workspace-${entry}`)?.focus({ preventScroll: true });
    }
  }, [canOpenPanel, entry]);

  useEffect(() => {
    const query = matchMedia('(max-width: 1120px)');
    const resize = (event: MediaQueryListEvent) => {
      setCompact(event.matches);
      setOverlay(event.matches && mobileSourcesOpen ? 'sources' : undefined);
    };
    query.addEventListener('change', resize);
    return () => query.removeEventListener('change', resize);
  }, [mobileSourcesOpen]);
  useEffect(() => {
    if (compact && canOpenPanel) saveMobileSourcesOpen(overlay === 'sources');
  }, [compact, overlay, canOpenPanel, saveMobileSourcesOpen]);
  useEffect(() => {
    if (!overlay || !compact) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) setOverlay(undefined); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [compact, overlay]);

  function toggle(panel: Overlay) {
    if (compact) setOverlay(current => current === panel ? undefined : panel);
    else if (panel === 'sources') saveSourcesOpen(!sourcesOpen);
    else setStudioOpen(current => !current);
  }

  function closeSources() {
    if (compact) setOverlay(undefined);
    else saveSourcesOpen(false);
    sourcesToggle.current?.focus({ preventScroll: true });
  }

  const showSources = compact ? overlay === 'sources' : sourcesOpen;
  const showStudio = compact ? overlay === 'studio' : studioOpen;
  const panelLayout = usePanelLayout();
  const [savedSourcesWidth, saveSourcesWidth] = useSavedPanelWidth('sources');
  const [savedStudioWidth, saveStudioWidth] = useSavedPanelWidth('studio');
  const sourcesMin = 240;
  const studioMin = 260;
  const panelBudget = panelLayout.width - 480;
  // Split the flexible width when both panes are open so either can be resized independently.
  const sharedExtra = Math.max(0, Math.floor((panelBudget - sourcesMin - studioMin) / 2));
  const sourcesMax = Math.max(sourcesMin, Math.min(500, showStudio ? sourcesMin + sharedExtra : panelBudget));
  const studioMax = Math.max(studioMin, Math.min(520, showSources ? studioMin + sharedExtra : panelBudget));
  const defaultWidth = clampPanelWidth(panelLayout.width * 0.225, 260, 335);
  const sourcesWidth = clampPanelWidth(savedSourcesWidth ?? defaultWidth, sourcesMin, sourcesMax);
  const studioWidth = clampPanelWidth(savedStudioWidth ?? defaultWidth, studioMin, studioMax);
  const usableSelection = selected.filter(sourceId => sources.data?.some(source => source.id === sourceId && source.extraction_status === 'completed'));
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
      <div className="workspace-identity">{back}<span className="workspace-divider" /><h1 title={notebook.data.name}>{notebook.data.name}</h1></div>
      <div className="workspace-global"><ThemeButton /></div>
      <div className="workspace-switcher">
        <nav className="glass-pill-nav notebook-view-pills" data-view={view} aria-label="Notebook views">
          <button className="glass-pill-tab" aria-pressed={view === 'chat'} onClick={() => { setView('chat'); setOverlay(undefined); }}><MessageSquare size={15} aria-hidden="true" /> Chat</button>
          <button className="glass-pill-tab" aria-pressed={view === 'notes'} onClick={() => { setView('notes'); setOverlay(undefined); }}><NotebookPen size={15} aria-hidden="true" /> Notes</button>
        </nav>
        <div className="glass-pill-nav" role="group" aria-label="Notebook panels">
          <button ref={sourcesToggle} className="glass-pill-tab" title={showSources ? 'Hide Sources panel' : 'Restore Sources panel'} aria-controls="workspace-sources" aria-expanded={showSources} onClick={() => toggle('sources')}><PanelLeft size={15} aria-hidden="true" /> Sources</button>
          <button className="glass-pill-tab" aria-controls="workspace-studio" aria-expanded={showStudio} onClick={() => toggle('studio')}><FlaskConical size={15} aria-hidden="true" /> Studio</button>
        </div>
      </div>
    </header>
    <div className="workspace-body" ref={panelLayout.observe} style={{
      '--workspace-sources-width': `${sourcesWidth}px`,
      '--workspace-studio-width': `${studioWidth}px`,
    } as CSSProperties}>
      {compact && overlay && <button className="workspace-scrim" onClick={() => setOverlay(undefined)} aria-label="Close panel" />}
      <aside id="workspace-sources" className="workspace-panel workspace-sources" hidden={!showSources} aria-label="Sources" tabIndex={-1}>
        <header className="workspace-panel-header sources-panel-header"><div><h2>Sources</h2><p>{sources.data ? `${sources.data.length} ${sources.data.length === 1 ? 'resource' : 'resources'}` : 'Notebook library'}</p></div>
          <button className="work-button work-icon-button" title="Hide Sources panel" aria-label="Close sources" onClick={closeSources}><X size={16} /></button></header>
        <div className="workspace-panel-content">
          <SourceUpload notebookId={id} sources={sources.data} onTransfersChange={setTransfers} onUploadComplete={() => {
            void queryClient.invalidateQueries({ queryKey: ['sources', id] });
            void queryClient.invalidateQueries({ queryKey: ['notebooks'] });
          }} />
          <SourceList notebookId={id} sources={sources} selected={usableSelection} transfers={transfers}
            onRemoved={ids => setSelected(current => current.filter(sourceId => !ids.includes(sourceId)))} onSelect={sourceId => setSelected(current => current.includes(sourceId) ? current.filter(item => item !== sourceId) : [...current, sourceId])} />
        </div>
        {!compact && showSources && <PanelResizeHandle label="Resize Sources" controls="workspace-sources"
          layout={panelLayout.element} property="--workspace-sources-width" direction={1}
          size={sourcesWidth} min={sourcesMin} max={sourcesMax} onCommit={saveSourcesWidth}
          collapse={{ threshold: 64, onCollapse: closeSources }} />}
      </aside>
      <main className="workspace-main">
        <div className="workspace-chat" hidden={view !== 'chat'}><ChatPanel notebookId={id} studioDraft={studioDraft} /></div>
        {view === 'notes' && <div className="workspace-notes"><NotesPanel notebookId={id} /></div>}
      </main>
      <aside id="workspace-studio" className="workspace-panel workspace-studio" hidden={!showStudio} aria-label="Studio" tabIndex={-1}>
        <header className="workspace-panel-header"><div><h2>Studio</h2><p>Generate from your notebook sources</p></div><button className="work-button work-icon-button" aria-label="Close Studio" onClick={() => toggle('studio')}><X size={16} /></button></header>
        <div className="workspace-panel-content"><StudioPanel notebookId={id} sourceIds={usableSelection} onUseInChat={text => { setView('chat'); setOverlay(undefined); setStudioDraft({ text }); }} /></div>
        {!compact && showStudio && <PanelResizeHandle label="Resize Studio" controls="workspace-studio"
          layout={panelLayout.element} property="--workspace-studio-width" direction={-1}
          size={studioWidth} min={studioMin} max={studioMax} onCommit={saveStudioWidth} />}
      </aside>
    </div>
  </div>;
}
