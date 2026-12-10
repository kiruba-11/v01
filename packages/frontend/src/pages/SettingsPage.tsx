import { useStepTransition } from '../hooks/useStepTransition';
import { useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, AudioLines, Cpu, Database, Download, LogOut, Palette, RefreshCw, User } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useAuthStore } from '../store/auth';
import { downloadFile } from '../lib/download';
import api from '../lib/api';
import ArivuIdentity from '../components/ArivuIdentity';
import SpeechSettingsPanel from '../components/SpeechSettingsPanel';
import '../styles/researchControls.css';

const SECTIONS = [
  { id: 'account', label: 'Account', Icon: User },
  { id: 'ai', label: 'AI providers', Icon: Cpu },
  { id: 'speech', label: 'Text-to-speech', Icon: AudioLines },
  { id: 'appearance', label: 'Appearance', Icon: Palette },
  { id: 'data', label: 'Data and storage', Icon: Database },
] as const;
type Section = typeof SECTIONS[number]['id'];
type ProviderStatus = { providerName?: string; provider?: string; model?: string; status?: string; supported?: boolean };

function ProviderStatusPanel() {
  const endpoints = ['ai', 'embedding', 'vision'] as const;
  const status = useQuery({
    queryKey: ['provider-health'],
    queryFn: async ({ signal }) => Promise.all(endpoints.map(async endpoint => {
      const { data, status } = await api.get<ProviderStatus>(`/health/${endpoint}`, { signal, validateStatus: code => code === 200 || code === 503 });
      return { data, available: status === 200 && data.supported !== false };
    })),
    retry: false,
  });
  return <>
    <h1>AI providers</h1>
    <ArivuIdentity />
    <p className="work-muted">These settings come from the server configuration.</p>
    {status.isPending && <p role="status">Reading provider configuration…</p>}
    {status.isError && <p className="work-error" role="alert">Provider configuration could not load.</p>}
    {status.data?.map(({ data, available }, index) => <div className="settings-row" key={endpoints[index]}>
      <div><strong>{['Chat', 'Embeddings', 'Vision'][index]}</strong><p>{[data.providerName ?? data.provider, data.model].filter(Boolean).join(' · ') || 'No model reported'}</p></div>
      <span className="source-state" data-state={available ? 'completed' : 'failed'}>{available ? 'Configured' : 'Unavailable'}</span>
    </div>)}
    <button className="work-button" onClick={() => void status.refetch()} disabled={status.isFetching}><RefreshCw size={16} /> Refresh status</button>
  </>;
}

export default function SettingsPage() {
  const { token, user, logout } = useAuthStore();
  const { theme, setTheme } = useTheme();
  const [params, setParams] = useSearchParams();
  const section = SECTIONS.find(item => item.id === params.get('section'))?.id ?? 'account';
  const setSection = (next: Section) => setParams(previous => {
    const updated = new URLSearchParams(previous);
    updated.set('section', next);
    return updated;
  }, { replace: true });
  const settingsPane = useStepTransition<HTMLElement>(section, SECTIONS.findIndex(item => item.id === section));
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  if (!token) return <Navigate to="/login" replace />;

  async function exportIndex() {
    setExporting(true);
    setExportError(false);
    try {
      const [{ data: notebooks }, { data: trashed }] = await Promise.all([api.get('/notebooks'), api.get('/notebooks/trash')]);
      downloadFile(JSON.stringify({ notebooks, trashed }, null, 2), 'sourcepilot-notebook-index.json', 'application/json');
    } catch {
      setExportError(true);
    } finally {
      setExporting(false);
    }
  }

  return <main className="settings-shell">
    <header><Link className="work-button" to="/dashboard"><ArrowLeft size={16} /> Notebooks</Link><h1>Settings</h1></header>
    <div className="settings-layout">
      <nav className="glass-pill-nav glass-pill-nav--stacked" aria-label="Settings sections">
        {SECTIONS.map(({ id, label, Icon }) => <button className="glass-pill-tab" key={id} aria-pressed={section === id} onClick={() => setSection(id)}><Icon size={17} /> {label}</button>)}
      </nav>
      <section className="settings-content" ref={settingsPane}>
        {section === 'account' && <>
          <h1>Account</h1><div className="settings-row"><span>Display name</span><strong>{user?.name || '—'}</strong></div>
          <div className="settings-row"><span>Email</span><strong>{user?.email || '—'}</strong></div>
          <button className="work-button" onClick={logout}><LogOut size={16} /> Sign out</button>
        </>}
        {section === 'ai' && <ProviderStatusPanel />}
        {section === 'speech' && <SpeechSettingsPanel userId={user?.id} />}
        {section === 'appearance' && <><h1>Appearance</h1><p className="work-muted">Choose a color theme for this browser.</p>
          <div className="work-actions">{(['light', 'dark'] as const).map(value => <button className="work-button" aria-pressed={theme === value} key={value} onClick={() => setTheme(value)}>{value === 'light' ? 'Light' : 'Dark'}</button>)}</div>
        </>}
        {section === 'data' && <><h1>Data and storage</h1><p className="work-muted">Download notebook names, descriptions, and dates, including notebooks in Trash.</p>
          <button className="work-button" onClick={() => void exportIndex()} disabled={exporting}><Download size={16} /> {exporting ? 'Preparing export…' : 'Export notebook index'}</button>
          {exportError && <p className="work-error" role="alert">The notebook index could not be exported.</p>}
        </>}
      </section>
    </div>
  </main>;
}
