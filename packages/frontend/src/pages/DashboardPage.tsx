import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArchiveRestore, ArrowUpRight, BookOpen, Clock3, FileText, FlaskConical, LayoutGrid, Library, LogOut, MessageSquare, NotebookPen, PanelLeft, Plus, Search, Settings, Star, Trash2, X } from 'lucide-react';
import { isAxiosError } from 'axios';
import api from '../lib/api';
import { useAuthStore } from '../store/auth';
import ThemeButton from '../components/ThemeButton';
import PanelResizeHandle from '../components/PanelResizeHandle';
import { clampPanelWidth, usePanelLayout, useSavedPanelWidth } from '../hooks/usePanelSizing';
import NotebookSearchDialog from '../components/NotebookSearchDialog';
import type { WorkspaceEntry } from '../lib/workspaceEntry';
import '../styles/dashboard.css';
import '../styles/dashboard-notebook-card.css';
import { ToastProvider, useToast } from '../components/ToastContext';

const NAVIGATION = [
  { id: 'dashboard', label: 'Dashboard', Icon: LayoutGrid },
  { id: 'notebooks', label: 'All notebooks', Icon: Library },
  { id: 'recent', label: 'Recent', Icon: Clock3 },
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
type Preferences = { favorites: string[]; opened: Record<string, number> };

function readPreferences(key: string): Preferences {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as Preferences | null;
    if (value && Array.isArray(value.favorites) && value.opened) return value;
  } catch { /* Recover from malformed storage. */ }
  return { favorites: [], opened: {} };
}

function date(value?: string | number) {
  return value ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(value)) : '—';
}

function errorText(cause: unknown, fallback: string) {
  const message: unknown = isAxiosError(cause) ? cause.response?.data?.error : undefined;
  return typeof message === 'string' ? message : fallback;
}

export default function DashboardPage() {
  const { token, user } = useAuthStore();
  return token
    ? <ToastProvider><Dashboard key={user?.id ?? user?.email} accountId={user?.id ?? user?.email ?? 'local'} name={user?.name ?? undefined} email={user?.email} /></ToastProvider>
    : <Navigate to="/login" replace />;
}

function Dashboard({ accountId, name, email }: { accountId: string; name?: string; email?: string }) {
  const navigate = useNavigate();
  const { state: locationState } = useLocation();
  const logout = useAuthStore(state => state.logout);
  const client = useQueryClient();
  const { showToast } = useToast();
  const [view, setView] = useState<View>('dashboard');
  const [collapsed, setCollapsed] = useState(() => matchMedia('(max-width: 760px)').matches);
  const navigationLayout = usePanelLayout();
  const [savedNavigationWidth, saveNavigationWidth] = useSavedPanelWidth('navigation');
  const navigationMin = 180;
  const navigationMax = Math.min(380, Math.max(navigationMin, navigationLayout.width - 520));
  const navigationWidth = clampPanelWidth(savedNavigationWidth ?? 220, navigationMin, navigationMax);
  const [searchMode, setSearchMode] = useState<'search' | WorkspaceEntry>();
  const [creationEntry, setCreationEntry] = useState<WorkspaceEntry>();
  const [sort, setSort] = useState('updated');
  const [filter, setFilter] = useState('all');
  const [showCreate, setShowCreate] = useState(() => locationState?.createNotebook === true);
  useEffect(() => {
    if (locationState?.createNotebook === true) navigate('/dashboard', { replace: true });
  }, [locationState, navigate]);
  const [title, setTitle] = useState('');
  const [template, setTemplate] = useState<keyof typeof TEMPLATES>('blank');
  const [description, setDescription] = useState('');
  const [confirmation, setConfirmation] = useState<Notebook>();
  const createDialog = useRef<HTMLDialogElement>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const sidebarClose = useRef<HTMLButtonElement>(null);
  const storageKey = `sourcepilot.workspace.${accountId}`;
  const [preferences, setPreferences] = useState(() => readPreferences(storageKey));
  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(preferences));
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
    const media = matchMedia('(max-width: 760px)');
    const resize = (event: MediaQueryListEvent) => setCollapsed(event.matches);
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);
  useEffect(() => {
    if (!collapsed && matchMedia('(max-width: 760px)').matches) sidebarClose.current?.focus();
  }, [collapsed]);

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

  function closeNavigation() {
    setCollapsed(true);
    sidebarToggle.current?.focus();
  }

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
    onError: cause => showToast(errorText(cause, 'Could not update the notebook.'), 'error'),
  });

  function markOpened(notebook: Notebook) {
    const updated = { ...preferences, opened: { ...preferences.opened, [notebook.id]: Date.now() } };
    localStorage.setItem(storageKey, JSON.stringify(updated));
    setPreferences(updated);
  }

  function openNotebook(notebook: Notebook, entry?: WorkspaceEntry) {
    markOpened(notebook);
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
    setFilter('all');
    if (matchMedia('(max-width: 760px)').matches) setCollapsed(true);
  }

  const recent = [...(notebooks.data ?? [])]
    .filter(notebook => preferences.opened[notebook.id])
    .sort((a, b) => preferences.opened[b.id] - preferences.opened[a.id]);
  const items = (view === 'recent' ? recent : list.data ?? []).filter(notebook =>
    (view !== 'favorites' || preferences.favorites.includes(notebook.id)) &&
    (filter === 'all' || (filter === 'mine' ? notebook.can_manage !== false : notebook.can_manage === false))
  ).sort((a, b) => {
    if (sort === 'name') return a.name.localeCompare(b.name);
    if (sort === 'created') return Date.parse(b.created_at) - Date.parse(a.created_at);
    if (view === 'recent') return preferences.opened[b.id] - preferences.opened[a.id];
    if (view === 'trash') return Date.parse(b.deleted_at ?? '') - Date.parse(a.deleted_at ?? '');
    return Date.parse(b.last_activity ?? b.updated_at) - Date.parse(a.last_activity ?? a.updated_at);
  });

  function card(notebook: Notebook) {
    const favorite = preferences.favorites.includes(notebook.id);
    return <article className="dashboard-card" key={notebook.id}>
      <div className="dashboard-card-top"><span className="dashboard-book"><BookOpen size={19} aria-hidden="true" /></span>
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
        <Link to={`/notebooks/${notebook.id}`} onClick={() => markOpened(notebook)}>{notebook.name}</Link>}</h3>
      {notebook.description && <p className="dashboard-card-description" title={notebook.description}>{notebook.description}</p>}
      <footer><div className="dashboard-card-meta">
        {typeof notebook.source_count === 'number' && <span><FileText size={14} /> {notebook.source_count} {notebook.source_count === 1 ? 'source' : 'sources'}</span>}
        {notebook.can_manage === false && <span>Shared</span>}
        <span>{view === 'trash' ? 'Trashed' : 'Updated'} {date(notebook.deleted_at ?? notebook.last_activity ?? notebook.updated_at)}</span>
      </div>
      {view !== 'trash' && <button className="work-button work-icon-button" title="Open notebook" aria-label={`Open ${notebook.name}`} onClick={() => openNotebook(notebook)}><ArrowUpRight size={17} /></button>}</footer>
    </article>;
  }

  return <div className="dashboard-frame-canvas">
    <div className="dashboard-shell" data-collapsed={collapsed} ref={navigationLayout.observe} style={{ '--dashboard-navigation-width': `${navigationWidth}px` } as CSSProperties}>
      <aside id="dashboard-navigation" className="dashboard-rail" aria-label="Workspace navigation" onKeyDown={event => {
        if (event.key === 'Escape' && matchMedia('(max-width: 760px)').matches) closeNavigation();
      }}>
        <div className="dashboard-side-heading">
          <Link to="/dashboard" className="dashboard-brand" aria-label="SourcePilot" onClick={() => switchView('dashboard')}>
            <span><BookOpen size={19} aria-hidden="true" /></span><strong>SourcePilot</strong>
          </Link>
          <button className="work-button work-icon-button dashboard-rail-close" ref={sidebarClose} aria-label="Close navigation" onClick={closeNavigation}><X size={16} /></button>
        </div>
        <nav className="dashboard-rail-links" aria-label="Dashboard views">
          {NAVIGATION.map(({ id, Icon, label }) => <button className="dashboard-rail-link" key={id} title={label} aria-label={label} aria-current={id === view ? 'page' : undefined} onClick={() => switchView(id)}><Icon size={17} aria-hidden="true" /><span>{label}</span></button>)}
          <Link className="dashboard-rail-link" to="/settings" title="Settings" aria-label="Settings"><Settings size={17} aria-hidden="true" /><span>Settings</span></Link>
        </nav>
        <div className="dashboard-account">
          <div className="dashboard-avatar" aria-hidden="true">{(name || email || 'S').slice(0, 1).toUpperCase()}</div>
          <div className="dashboard-account-text"><strong>{name || 'My account'}</strong><small>{email}</small></div>
          <button className="work-button work-icon-button" title="Sign out" aria-label="Sign out" onClick={logout}><LogOut size={17} /></button>
        </div>
        {!collapsed && <PanelResizeHandle label="Resize navigation" controls="dashboard-navigation"
          layout={navigationLayout.element} property="--dashboard-navigation-width" direction={1}
          size={navigationWidth} min={navigationMin} max={navigationMax} onCommit={saveNavigationWidth} />}
      </aside>
      {!collapsed && <button className="dashboard-scrim" aria-label="Dismiss navigation" tabIndex={-1} onClick={closeNavigation} />}
      <main className="dashboard-content">
        <div className="dashboard-workspace-actions" role="group" aria-label="Dashboard actions">
          <div className="dashboard-top-start">
            <button className="work-button work-icon-button" title="Toggle navigation" aria-label="Toggle navigation" aria-controls="dashboard-navigation" ref={sidebarToggle} aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}><PanelLeft size={17} aria-hidden="true" /></button>
            <button className="work-button dashboard-search-trigger" type="button" aria-label="Search" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K" onClick={() => setSearchMode('search')}>
              <Search size={16} aria-hidden="true" /><span>Search</span><kbd>{/Mac/i.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
            </button>
          </div>
          <div className="dashboard-top-actions">
            <ThemeButton />
            <button className="work-button work-primary dashboard-create" aria-label="New notebook" title="New notebook" onClick={() => startCreate()}><Plus size={17} aria-hidden="true" /><span>New Notebook</span></button>
          </div>
        </div>
        {view === 'dashboard' && <>
          <section className="dashboard-welcome">
            <h1>{name?.trim() ? `Welcome, ${name.trim().split(/\s+/)[0]}` : 'Welcome to SourcePilot'}</h1>
            <p>Your AI-powered research and knowledge workspace.</p>
            <div className="dashboard-welcome-actions">
              <h2>What would you like to research today?</h2>
              <div className="work-actions">
                <button className="work-button work-primary" onClick={() => startCreate()}><Plus size={17} aria-hidden="true" /> Create Notebook</button>
                <button className="work-button" onClick={() => switchView('recent')}><Clock3 size={16} aria-hidden="true" /> Explore Recent Notebooks</button>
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
          <section className="dashboard-section">
            <div className="dashboard-section-header"><h2>Recent notebooks</h2><button className="work-button" onClick={() => switchView('notebooks')}>View All</button></div>
            {recent.length > 0 ? <div className="dashboard-grid">{recent.slice(0, 3).map(card)}</div> :
              notebooks.isSuccess && <p className="dashboard-recent-empty">Notebooks you open will appear here.</p>}
          </section>
        </>}
        <section className="dashboard-section">
          <div className="dashboard-section-header">
            {view === 'dashboard' ? <h2>All notebooks</h2> : <h1>{NAVIGATION.find(item => item.id === view)?.label}</h1>}
            <div className="work-actions">
              {view !== 'trash' && <select aria-label="Filter notebooks" value={filter} onChange={event => setFilter(event.target.value)}><option value="all">Any owner</option><option value="mine">Owned by me</option><option value="shared">Shared with me</option></select>}
              <select aria-label="Sort notebooks" value={sort} onChange={event => setSort(event.target.value)}><option value="updated">{view === 'recent' || view === 'trash' ? 'Most recent' : 'Last updated'}</option><option value="created">Newest created</option><option value="name">Name A–Z</option></select>
            </div>
          </div>
          {list.isPending ? <div className="dashboard-grid" role="status" aria-label="Loading notebooks">{[1, 2, 3].map(index => <div className="dashboard-skeleton" key={index} />)}</div> :
            list.isError ? <div className="work-empty" role="alert"><p>Notebooks could not load.</p><button className="work-button" onClick={() => void list.refetch()}>Retry</button></div> :
            items.length ? <div className="dashboard-grid">{items.map(card)}</div> :
            <div className="work-empty"><BookOpen size={26} /><h3>{filter !== 'all' ? 'No matching notebooks' : view === 'trash' ? 'Trash is empty' : view === 'favorites' ? 'No favorites yet' : view === 'recent' ? 'No recently opened notebooks' : 'Create your first notebook'}</h3>
              {filter !== 'all' ? <button className="work-button" onClick={() => setFilter('all')}>Clear filters</button> :
                view === 'dashboard' || view === 'notebooks' ? <button className="work-button work-primary" onClick={() => startCreate()}><Plus size={16} /> New notebook</button> : null}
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
          {create.isError && <p className="work-error" role="alert">{errorText(create.error, 'Could not create the notebook.')}</p>}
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
