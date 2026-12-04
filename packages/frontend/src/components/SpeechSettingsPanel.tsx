import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { RefreshCw } from 'lucide-react';
import api from '../lib/api';
import { getSpeechPreference, saveSpeechPreference, speechProviderLabels, type SpeechPreference, type SpeechSettings } from '../lib/speechSettings';

export default function SpeechSettingsPanel({ userId }: { userId?: string }) {
  const [preference, setPreference] = useState(() => getSpeechPreference(userId));
  const status = useQuery({
    queryKey: ['speech-settings'],
    queryFn: async ({ signal }) => (await api.get<SpeechSettings>('/settings/speech', { signal })).data,
    retry: false,
  });
  const check = useMutation({
    mutationFn: async (input: SpeechPreference) => api.post('/settings/speech/check', input),
  });
  const provider = preference.provider || status.data?.active || '';
  const connection = status.data?.providers.find(profile => profile.provider === provider);
  const voice = connection?.voices.some(item => item.id === preference.voice) ? preference.voice : connection?.defaultVoice;

  function choose(next: SpeechPreference) {
    saveSpeechPreference(next, userId);
    setPreference(next);
    check.reset();
  }

  return <>
    <h1>Text-to-speech</h1>
    <p className="work-muted">Choose the speech engine and default voice for Studio on this browser. Configure service URLs, models, and API keys in the server’s .env.local file.</p>
    {status.isPending && <p role="status">Loading speech providers…</p>}
    {status.isError && <p className="work-error" role="alert">Speech settings could not load.</p>}
    {status.data && <label className="settings-row"><span>Speech provider</span>
      <select value={preference.provider || ''} onChange={event => choose({ provider: event.target.value || undefined })} disabled={check.isPending}>
        <option value="">Server default{status.data.active && ' · ' + speechProviderLabels[status.data.active]}</option>
        {preference.provider && !connection && <option value={preference.provider}>{speechProviderLabels[preference.provider] || preference.provider} · Unavailable</option>}
        {status.data.providers.map(profile => <option key={profile.provider} value={profile.provider}>{speechProviderLabels[profile.provider]}</option>)}
      </select>
    </label>}
    {connection ? <>
      <div className="settings-row"><span>Model</span><strong>{connection.model}</strong></div>
      <div className="settings-row"><span>Connection</span><span>{connection.endpoint || 'Local executable'}</span></div>
      <label className="settings-row"><span>Default voice</span>
        <select value={voice} onChange={event => choose({ ...preference, voice: event.target.value })} disabled={check.isPending}>
          {connection.voices.map(item => <option key={item.id} value={item.id}>{item.label}{item.language && ' · ' + item.language}</option>)}
        </select>
      </label>
      <button className="work-button" type="button" disabled={check.isPending} onClick={() => check.mutate({ provider, voice })}>
        <RefreshCw size={16} /> {check.isPending ? 'Testing connection…' : 'Test connection'}
      </button>
      {check.isSuccess && <p role="status">Connected. The provider generated playable speech.</p>}
      {check.isError && <p role="alert" className="work-error">{isAxiosError(check.error) && typeof check.error.response?.data?.error === 'string'
        ? check.error.response.data.error : 'Could not verify the speech connection.'}</p>}
    </> : status.data && <p className="work-error" role="status">This speech provider is unavailable. Start a local Piper speech server, set STUDIO_PIPER_BASE_URL in .env.local, and restart SourcePilot.</p>}
  </>;
}
