export type SpeechVoice = { id: string; label: string; language?: string };
export type SpeechPreference = { provider?: string; voice?: string };
export type SpeechProfile = { provider: string; voices: SpeechVoice[]; defaultVoice: string; model: string; endpoint?: string };
export type SpeechSettings = { active: string | null; providers: SpeechProfile[] };

const key = (userId?: string) => 'sourcepilot-speech-' + (userId || 'local');

export function getSpeechPreference(userId?: string): SpeechPreference {
  try {
    const saved = JSON.parse(localStorage.getItem(key(userId)) || '{}');
    return { provider: typeof saved.provider === 'string' ? saved.provider : undefined, voice: typeof saved.voice === 'string' ? saved.voice : undefined };
  } catch { return {}; }
}

export function saveSpeechPreference(value: SpeechPreference, userId?: string) {
  localStorage.setItem(key(userId), JSON.stringify(value));
}

export const speechProviderLabels: Record<string, string> = {
  piper: 'Piper (local)', espeak: 'eSpeak NG (local)', kokoro: 'Kokoro',
  'openai-compatible': 'OpenAI-compatible speech', 'openai-tts': 'OpenAI speech', elevenlabs: 'ElevenLabs',
};
