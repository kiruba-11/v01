import SourcePilotLogo from '../components/SourcePilotLogo';
import { useStepTransition } from '../hooks/useStepTransition';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArchiveRestore, ArrowUpRight, BookOpen, FileText, FlaskConical, LayoutGrid, Library, MessageSquare, NotebookPen, Plus, Search, Star, Trash2, X } from 'lucide-react';
import api, { apiErrorMessage } from '../lib/api';
import { useAuthStore } from '../store/auth';
import DashboardAccountMenu from '../components/DashboardAccountMenu';
import ThemeButton from '../components/ThemeButton';
import TargetCursor from '../components/TargetCursor';
import TiltedCard from '../components/TiltedCard';
import NotebookSearchDialog from '../components/NotebookSearchDialog';
import type { WorkspaceEntry } from '../lib/workspaceEntry';
import '../styles/dashboard.css';
import '../styles/dashboard-notebook-card.css';
import { ToastProvider, useToast } from '../components/ToastContext';

const NAVIGATION = [
  { id: 'dashboard', label: 'Dashboard', Icon: LayoutGrid },
  { id: 'notebooks', label: 'All notebooks', Icon: Library },
  { id: 'favorites', label: 'Favorites', Icon: Star },
  { id: 'trash', label: 'Trash', Icon: Trash2 },
] as const;
const FEATURES = [
  { id: 'chat', title: 'AI Research', description: 'Ask questions and get answers grounded in your notebook sources.', Icon: MessageSquare },
  { id: 'sources', title: 'Source Management', description: 'Import documents, web pages, and videos for your research.', Icon: Library },
  { id: 'studio', title: 'AI Studio', description: 'Turn your sources into slides, reports, flashcards, and more.', Icon: FlaskConical },
  { id: 'notes', title: 'Notes', description: 'Capture ideas and keep your research notes together.', Icon: NotebookPen },
] as const;

const TEMPLATES = {
  blank: { name: '', description: '' },
  research: { name: 'Research synthesis', description: 'Literature review and paper analysis.' },
  documentation: { name: 'Technical documentation', description: 'Architecture notes, specifications, and guides.' },
  brainstorming: { name: 'Project brainstorming', description: 'Ideas, exploratory notes, and research.' },
};

type View = typeof NAVIGATION[number]['id'];
type Notebook = { id: string; name: string; description?: string; created_at: string; updated_at: string; last_activity?: string; deleted_at?: string; can_manage?: boolean; source_count?: number };
type Preferences = { favorites: string[] };

function readPreferences(key: string): Preferences {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as Preferences | null;
    if (value && Array.isArray(value.favorites)) return value;
  } catch { /* Recover from malformed storage. */ }
  return { favorites: [] };
}

function date(value?: string | number) {
  const timestamp = value === undefined ? NaN : new Date(value).getTime();
  return Number.isFinite(timestamp) ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(timestamp) : '—';
}

export default function DashboardPage() {
  const { token, user } = useAuthStore();
  return token
    ? <ToastProvider><Dashboard key={user?.id ?? user?.email} accountId={user?.id ?? user?.email ?? 'local'} name={user?.name ?? undefined} /></ToastProvider>
    : <Navigate to="/login" replace />;
}

function Dashboard({ accountId, name }: { accountId: string; name?: string }) {
  const navigate = useNavigate();
  const locationState: unknown = useLocation().state;
  const createRequested = Boolean(locationState && typeof locationState === 'object'
    && 'createNotebook' in locationState && locationState.createNotebook === true);
  const client = useQueryClient();
  const { showToast } = useToast();
  const [view, setView] = useState<View>('dashboard');
  const dashboardPane = useStepTransition<HTMLElement>(view, NAVIGATION.findIndex(item => item.id === view));
  const dashboardSurface = useRef<HTMLDivElement>(null);
  const [searchMode, setSearchMode] = useState<'search' | WorkspaceEntry>();
  const [creationEntry, setCreationEntry] = useState<WorkspaceEntry>();
  const [showCreate, setShowCreate] = useState(createRequested);
  useEffect(() => {
    if (createRequested) navigate('/dashboard', { replace: true });
  }, [createRequested, navigate]);
  const [title, setTitle] = useState('');
  const [template, setTemplate] = useState<keyof typeof TEMPLATES>('blank');
  const [description, setDescription] = useState('');
  const [confirmation, setConfirmation] = useState<Notebook>();
  const createDialog = useRef<HTMLDialogElement>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const storageKey = `sourcepilot.workspace.${accountId}`;
  const [preferences, setPreferences] = useState(() => readPreferences(storageKey));
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(preferences)); } catch { /* Keep preferences for this visit. */ }
  }, [storageKey, preferences]);
  useEffect(() => {
    if (showCreate && !createDialog.current?.open) createDialog.current?.showModal();
    else if (!showCreate) createDialog.current?.close();
  }, [showCreate]);
  useEffect(() => {
    if (confirmation) deleteDialog.current?.showModal();
    else deleteDialog.current?.close();
  }, [confirmation]);
  useEffect(() => {
    function openSearch(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k' && !event.defaultPrevented) {
        if (showCreate || confirmation || searchMode) return;
        event.preventDefault();
        setSearchMode('search');
      }
    }
    window.addEventListener('keydown', openSearch);
    return () => window.removeEventListener('keydown', openSearch);
  }, [showCreate, confirmation, searchMode]);

  const notebooks = useQuery({
    queryKey: ['notebooks'],
    queryFn: async ({ signal }) => (await api.get<Notebook[]>('/notebooks', { signal })).data,
  });
  const trash = useQuery({
    queryKey: ['notebooks', 'trash'],
    enabled: view === 'trash',
    queryFn: async ({ signal }) => (await api.get<Notebook[]>('/notebooks/trash', { signal })).data,
  });
  const list = view === 'trash' ? trash : notebooks;
  const create = useMutation({
    mutationFn: async () => (await api.post<Notebook>('/notebooks', { name: title.trim(), description: description.trim() })).data,
    onSuccess: notebook => {
      void client.invalidateQueries({ queryKey: ['notebooks'] });
      setShowCreate(false);
      openNotebook(notebook, creationEntry);
    },
  });
  const changeTrash = useMutation({
    mutationFn: async ({ notebook, trashed }: { notebook: Notebook; trashed: boolean }) => {
      await api.patch(`/notebooks/${notebook.id}/trash`, { trashed });
      return { notebook, trashed };
    },
    onSuccess: ({ notebook, trashed }) => {
      void client.invalidateQueries({ queryKey: ['notebooks'] });
      client.removeQueries({ queryKey: ['notebook', notebook.id] });
      setConfirmation(undefined);
      showToast(trashed ? 'Notebook moved to Trash' : 'Notebook restored', 'success');
    },
    onError: cause => showToast(apiErrorMessage(cause, 'Could not update the notebook.'), 'error'),
  });

  function openNotebook(notebook: Notebook, entry?: WorkspaceEntry) {
    navigate(`/notebooks/${notebook.id}`, { state: { entry } });
  }
  function startCreate(entry?: WorkspaceEntry) {
    setCreationEntry(entry);
    create.reset();
    setTitle('');
    setTemplate('blank');
    setDescription('');
    setShowCreate(true);
  }
  function submitNotebook(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (title.trim() && !create.isPending) create.mutate();
  }
  function switchView(next: View) {
    setView(next);
  }

  const items = (list.data ?? []).filter(notebook =>
    view !== 'favorites' || preferences.favorites.includes(notebook.id)
  ).sort((a, b) => {
    if (view === 'trash') return Date.parse(b.deleted_at ?? '') - Date.parse(a.deleted_at ?? '');
    return Date.parse(b.last_activity ?? b.updated_at) - Date.parse(a.last_activity ?? a.updated_at);
  });

  function card(notebook: Notebook) {
    const favorite = preferences.favorites.includes(notebook.id);
    return <TiltedCard key={notebook.id} className="dashboard-card-tilt" containerHeight="auto" imageHeight="auto"
      imageWidth="100%" radius={24} perspective={800} rotateAmplitude={12} scaleOnHover={1.05} glare={0.24} shadow={0}>
      <article className="dashboard-card">
        <div className="dashboard-card-top"><SourcePilotLogo />
          <div className="work-actions">
            {view === 'trash'
              ? <button className="work-button" disabled={changeTrash.isPending} onClick={() => changeTrash.mutate({ notebook, trashed: false })}><ArchiveRestore size={16} /> Restore</button>
              : <>
                <button className="work-button work-icon-button" title={favorite ? 'Remove favorite' : 'Add favorite'} aria-label={favorite ? 'Remove favorite' : 'Add favorite'} aria-pressed={favorite}
                  onClick={() => setPreferences(current => ({ ...current, favorites: favorite ? current.favorites.filter(id => id !== notebook.id) : [...current.favorites, notebook.id] }))}><Star size={17} fill={favorite ? 'currentColor' : 'none'} /></button>
                {notebook.can_manage !== false && <button className="work-button work-icon-button" title="Move to Trash" aria-label={`Move ${notebook.name} to Trash`} onClick={() => { changeTrash.reset(); setConfirmation(notebook); }}><Trash2 size={16} /></button>}
              </>}
          </div>
        </div>
        <h3 title={notebook.name}>{view === 'trash' ? notebook.name :
          <Link to={`/notebooks/${notebook.id}`}>{notebook.name}</Link>}</h3>
        {notebook.description && <p className="dashboard-card-description" title={notebook.description}>{notebook.description}</p>}
        <footer><div className="dashboard-card-meta">
          {typeof notebook.source_count === 'number' && <span><FileText size={14} /> {notebook.source_count} {notebook.source_count === 1 ? 'source' : 'sources'}</span>}
          {notebook.can_manage === false && <span>Shared</span>}
          <span>{view === 'trash' ? 'Trashed' : 'Updated'} {date(notebook.deleted_at ?? notebook.last_activity ?? notebook.updated_at)}</span>
        </div>
        {view !== 'trash' && <button className="work-button work-icon-button" title="Open notebook" data-cursor-label="Open notebook" aria-label={`Open ${notebook.name}`} onClick={() => openNotebook(notebook)}><ArrowUpRight size={17} /></button>}</footer>
      </article>
    </TiltedCard>;
  }

  return <div className="dashboard-frame-canvas">
    <TargetCursor container={dashboardSurface} targetSelector="button:not([disabled]), a[href]" size={30} cornerSize={9} thickness={2} padding={4} />
    <div className="dashboard-shell" ref={dashboardSurface}>
      <header className="dashboard-navbar">
        <div className="dashboard-side-heading">
          <Link to="/dashboard" className="dashboard-brand" aria-label="SourcePilot" onClick={() => switchView('dashboard')}>
            <SourcePilotLogo /><strong>SourcePilot</strong>
          </Link>
        </div>
        <nav className="dashboard-rail-links" aria-label="Dashboard views">
          {NAVIGATION.map(({ id, Icon, label }) => <button className="dashboard-rail-link" key={id} title={label} aria-label={label} aria-current={id === view ? 'page' : undefined} onClick={() => switchView(id)}><Icon size={17} aria-hidden="true" /><span>{label}</span></button>)}
        </nav>
        <div className="dashboard-navbar-actions" role="group" aria-label="Dashboard actions">
          <button className="work-button dashboard-search-trigger" type="button" aria-label="Search" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K" onClick={() => setSearchMode('search')}>
            <Search size={16} aria-hidden="true" /><span>Search</span><kbd>{/Mac/i.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
          </button>
          <ThemeButton />
          <DashboardAccountMenu />
        </div>
      </header>
      <main className="dashboard-content" ref={dashboardPane}>
        {view === 'dashboard' && <>
          <section className="dashboard-welcome">
            <h1>{name?.trim() ? `Welcome, ${name.trim().split(/\s+/)[0]}` : 'Welcome to SourcePilot'}</h1>
            <p>Your AI-powered research and knowledge workspace.</p>
            <div className="dashboard-welcome-actions">
              <h2>What would you like to research today?</h2>
              <div className="work-actions">
                <button className="work-button work-primary" onClick={() => startCreate()}><Plus size={17} aria-hidden="true" /> Create Notebook</button>
              </div>
            </div>
          </section>
          <section className="dashboard-feature-grid" aria-label="Notebook tools">
            {FEATURES.map(({ id, title, description, Icon }) => (
              <button className="dashboard-feature-card" key={id} type="button" aria-haspopup="dialog" onClick={() => setSearchMode(id)}>
                <span className="dashboard-feature-icon"><Icon size={19} aria-hidden="true" /></span>
                <ArrowUpRight className="dashboard-feature-arrow" size={15} aria-hidden="true" />
                <strong>{title}</strong>
                <span className="dashboard-feature-description">{description}</span>
              </button>
            ))}
          </section>
        </>}
        <section className="dashboard-section">
          <div className="dashboard-section-header">
            {view === 'dashboard' ? <h2>All notebooks</h2> : <h1>{NAVIGATION.find(item => item.id === view)?.label}</h1>}
          </div>
          {list.isPending ? <div className="dashboard-grid" role="status" aria-label="Loading notebooks">{[1, 2, 3].map(index => <div className="dashboard-skeleton" key={index} />)}</div> :
            list.isError ? <div className="work-empty" role="alert"><p>Notebooks could not load.</p><button className="work-button" onClick={() => void list.refetch()}>Retry</button></div> :
            items.length ? <div className="dashboard-grid">{items.map(card)}</div> :
            <div className="work-empty"><BookOpen size={26} /><h3>{view === 'trash' ? 'Trash is empty' : view === 'favorites' ? 'No favorites yet' : 'Create your first notebook'}</h3>
              {view === 'dashboard' || view === 'notebooks' ? <button className="work-button work-primary" onClick={() => startCreate()}><Plus size={16} /> New notebook</button> : null}
            </div>}
        </section>
      </main>
      {searchMode && <NotebookSearchDialog
        key={searchMode}
        title={searchMode === 'search' ? 'Search notebooks' : `Choose a notebook for ${FEATURES.find(feature => feature.id === searchMode)?.title}`}
        notebooks={(notebooks.data ?? []).filter(notebook => searchMode === 'search' || notebook.can_manage !== false)}
        loading={notebooks.isPending}
        failed={notebooks.isError}
        retry={() => void notebooks.refetch()}
        close={() => setSearchMode(undefined)}
        onSelect={notebook => openNotebook(notebook, searchMode === 'search' ? undefined : searchMode)}
        onCreate={() => {
          setSearchMode(undefined);
          startCreate(searchMode === 'search' ? undefined : searchMode);
        }}
      />}
      <dialog className="work-dialog" ref={createDialog} onCancel={event => { if (create.isPending) event.preventDefault(); else setShowCreate(false); }}>
        <form onSubmit={submitNotebook}>
          <header><h2>New notebook</h2><button className="work-button work-icon-button" type="button" aria-label="Close" disabled={create.isPending} onClick={() => setShowCreate(false)}><X size={18} /></button></header>
          <label>Template<select value={template} onChange={event => {
            const option = event.target.value as keyof typeof TEMPLATES;
            setTemplate(option);
            setTitle(TEMPLATES[option].name); setDescription(TEMPLATES[option].description);
          }}><option value="blank">Blank notebook</option><option value="research">Research synthesis</option><option value="documentation">Technical documentation</option><option value="brainstorming">Project brainstorming</option></select></label>
          <label>Name<input required autoFocus maxLength={255} value={title} onChange={event => setTitle(event.target.value)} placeholder="e.g. Product research" /></label>
          <label>Description <span className="work-muted">(optional)</span><textarea rows={3} maxLength={4000} value={description} onChange={event => setDescription(event.target.value)} /></label>
          {create.isError && <p className="work-error" role="alert">{apiErrorMessage(create.error, 'Could not create the notebook.')}</p>}
          <footer className="work-actions"><button className="work-button" type="button" disabled={create.isPending} onClick={() => setShowCreate(false)}>Cancel</button><button className="work-button work-primary" type="submit" disabled={create.isPending || !title.trim()}>{create.isPending ? 'Creating…' : 'Create notebook'}</button></footer>
        </form>
      </dialog>
      <dialog className="work-dialog" ref={deleteDialog} onCancel={event => { if (changeTrash.isPending) event.preventDefault(); else setConfirmation(undefined); }}>
        <h2>Move notebook to Trash?</h2>
        <p>You can restore <strong>{confirmation?.name}</strong> and its sources from Trash.</p>
        <footer className="work-actions"><button className="work-button" disabled={changeTrash.isPending} onClick={() => setConfirmation(undefined)}>Cancel</button><button className="work-button work-primary work-danger" disabled={changeTrash.isPending || !confirmation} onClick={() => confirmation && changeTrash.mutate({ notebook: confirmation, trashed: true })}>Move to Trash</button></footer>
      </dialog>
    </div>
  </div>;
}
