import { useStepTransition } from '../hooks/useStepTransition';
import { CreativeBriefFields, CreativeClarification, CreativePlanActions, CreativePlanPreview, creativeError, useCreativeBrief, type SavedCreative } from './StudioCreativeBrief';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { ChevronLeft, ChevronRight, Download, RefreshCw, Settings2, Trash2, X } from 'lucide-react';
import api from '../lib/api';
import { speechProviderLabels, type SpeechVoice } from '../lib/speechSettings';
import { useWebSocket } from '../hooks/useWebSocket';
import StudioStyleGallery, { videoStyles } from './StudioStyleGallery';
import '../styles/studioMedia.css';

export type MediaTool = 'audio-overview' | 'slide-deck' | 'video-overview';
export type MediaCapabilities = { provider: string | null; voices: SpeechVoice[]; defaultVoice?: string; audio: boolean; video: boolean; silentVideo?: boolean; videoMusic?: boolean; kokoroVoices?: string[]; defaultKokoroVoice?: string; characterDialogue?: boolean; videoThemes?: { name: string; label: string }[]; defaultVideoTheme?: string; audioReason: string; videoReason: string };
type Slide = { title: string; bullets: string[]; notes: string; references: number[]; diagram: string[]; chart: { label: string; value: number; source: number }[] };
type CastBeat = { action: string; expression: string; reveal: number; mention?: string; bubble?: string };
type CastActor = { role: string; position: string; beats: CastBeat[] };
type VideoDirection = { renderStyle?: string; composition: string; environment: string; camera: string; headline: string; palette: string; subject: string; objects: { label: string; icon_description?: string; kind: string; reveal: number; mention?: string }[]; characters?: CastActor[] };
type Scene = { title: string; short_title?: string; visual: string; labels: string[]; animation: string; values: number[]; chartAlt?: string; chartType?: string; transition: string; duration: number; turns: { speaker: number; text: string }[]; references: number[]; asset?: string; direction?: VideoDirection; lesson?: { topic: string; objective: string; keywords: string[]; estimatedNarrationSeconds?: number } };
export type MediaArtifact = {
  id: string; title: string; type: MediaTool; status: 'pending' | 'processing' | 'draft' | 'completed' | 'failed' | 'cancelled';
  progress?: number; stage?: string; error?: string; createdAt: string; updatedAt?: string;
  request: { creative?: SavedCreative; style: string; aspect?: string; speakers?: number; speechProvider?: string; voices?: string[]; language?: string; seed?: number; narrationEnabled?: boolean; characterStyle?: string };
  styleChoice?: { style: string; reason: string } | null;
  slides?: Slide[]; scenes?: Scene[]; sources?: { id: string; name: string }[];
  output?: { run: string; formats: string[]; duration?: number };
};
type Edit = { slides?: Slide[]; scenes?: Scene[]; style?: string };
type Choice = { value: string | number; label: string };

export const mediaNames: Record<MediaTool, string> = { 'audio-overview': 'Audio overview', 'slide-deck': 'Slide deck', 'video-overview': 'Video overview' };
export function isMediaTool(value: string): value is MediaTool {
  return Object.prototype.hasOwnProperty.call(mediaNames, value);
}

const pathFor = (notebookId: string) => `/notebooks/${notebookId}/studio/media`;
const mediaKey = (notebookId: string) => ['studio-media', notebookId];
const isRunning = (item?: MediaArtifact) => item?.status === 'pending' || item?.status === 'processing';

export function useStudioMedia(notebookId: string) {
  const client = useQueryClient();
  useWebSocket(notebookId, message => {
    if (message.type === 'job_update' && message.payload?.type === 'studio_media') {
      void client.invalidateQueries({ queryKey: mediaKey(notebookId) });
    }
  });
  return useQuery({
    queryKey: mediaKey(notebookId),
    queryFn: async ({ signal }) => (await api.get<MediaArtifact[]>(pathFor(notebookId), { signal })).data,
    refetchInterval: query => query.state.data?.some(isRunning) ? 1800 : false,
  });
}

const animationChoices = [{ value: 'flow', label: 'Connected diagram' }, { value: 'orbit', label: 'Orbit diagram' },
  { value: 'build', label: 'Progressive construction' }, { value: 'chart', label: 'Source data chart' },
  { value: 'timeline', label: 'Timeline' }, { value: 'map', label: 'Schematic map' }];

function titleCase(value: string) { return value.charAt(0).toUpperCase() + value.slice(1); }
function options(values: string[]): Choice[] { return values.map(value => ({ value, label: titleCase(value) })); }
const audioStyles = ['educational', 'conversational', 'deep-research', 'debate', 'interview', 'storytelling', 'podcast', 'technical', 'lecture']
  .map(value => ({ value, label: titleCase(value.replace(/-/g, ' ')) }));
function errorMessage(error: unknown) {
  return isAxiosError(error) && typeof error.response?.data?.error === 'string'
    ? error.response.data.error : 'Studio could not finish the request. Try again.';
}

function Select({ label, value, choices, onChange }: { label: string; value: string | number; choices: Choice[]; onChange: (value: string) => void }) {
  return <label>{label}<select value={value} onChange={event => onChange(event.target.value)}>
    {choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
  </select></label>;
}
function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return <label className="studio-media-check"><input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} /> <span>{label}</span></label>;
}

function Config({ type, open, notebookId, sourceIds, language, preferredVoice, capabilities, initialCreative, onClose, onCreated }: {
  type: MediaTool; open: boolean; notebookId: string; sourceIds: string[]; language: string; capabilities?: MediaCapabilities;
  preferredVoice?: string;
  initialCreative?: SavedCreative;
  onClose: () => void; onCreated: (item: MediaArtifact) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const draft = useCreativeBrief(notebookId, true, initialCreative?.brief);
  const [topic, setTopic] = useState('');
  const [count, setCount] = useState('10');
  const [customCount, setCustomCount] = useState(12);
  const [density, setDensity] = useState('balanced');
  const [slidesStyle, setSlidesStyle] = useState('professional');
  const [notes, setNotes] = useState(true);
  const [diagrams, setDiagrams] = useState(true);
  const [charts, setCharts] = useState(true);
  const [definitions, setDefinitions] = useState(true);
  const [references, setReferences] = useState(true);
  const [introOutro, setIntroOutro] = useState(true);
  const [introduction, setIntroduction] = useState(true);
  const [conclusion, setConclusion] = useState(true);
  const [autoTitle, setAutoTitle] = useState(true);
  const [speakerPause, setSpeakerPause] = useState(0.35);
  const [aspect, setAspect] = useState('16:9');
  const [duration, setDuration] = useState(type === 'audio-overview' ? '150' : '60');
  const [customDuration, setCustomDuration] = useState(type === 'audio-overview' ? 180 : 60);
  const [audioStyle, setAudioStyle] = useState('educational');
  const [style, setStyle] = useState('reference');
  const [characterStyle, setCharacterStyle] = useState('classic');
  const [sceneCount, setSceneCount] = useState('');
  const [narrationEnabled, setNarrationEnabled] = useState(true);
  const [reviewStoryboard, setReviewStoryboard] = useState(true);
  const [complexity, setComplexity] = useState('balanced');
  const [audience, setAudience] = useState('general');
  const [seed, setSeed] = useState('');
  const [openingTitle, setOpeningTitle] = useState('');
  const [closingTitle, setClosingTitle] = useState('');
  const [format, setFormat] = useState('mp3');
  const [resolution, setResolution] = useState('1080p');
  const [fps, setFps] = useState(24);
  const [crf, setCrf] = useState(18);
  const [kokoroVoice, setKokoroVoice] = useState('');
  const [speakers, setSpeakers] = useState(1);
  const [voices, setVoices] = useState<string[]>([]);
  const [speed, setSpeed] = useState(1);
  const [music, setMusic] = useState(false);
  const [examples, setExamples] = useState(true);
  const [effects, setEffects] = useState(false);
  const [letterbox, setLetterbox] = useState<boolean>();
  const [subtitles, setSubtitles] = useState(true);
  const [animatedText, setAnimatedText] = useState(true);
  const [intensity, setIntensity] = useState('medium');
  const [theme, setTheme] = useState('');
  const [motion, setMotion] = useState('subtle');
  const [animateOnTwos, setAnimateOnTwos] = useState(false);
  const themeChoices = capabilities?.videoThemes ?? [];
  const [preview, setPreview] = useState('');
  const previewUrl = useRef('');
  const slide = type === 'slide-deck', audio = type === 'audio-overview';
  const video = !slide && !audio;
  const hasNarration = audio || (video && narrationEnabled);
  const showCharacterStyle = style === 'stickman' || style === 'character';
  const durationSeconds = duration === 'custom' ? customDuration : Number(duration);
  const canRenderSilent = capabilities?.silentVideo ?? capabilities?.video;
  const unavailable = slide ? '' : audio ? capabilities?.audioReason : hasNarration ? capabilities?.videoReason
    : capabilities && !canRenderSilent ? 'FFmpeg and ffprobe are required to render video.' : '';
  const profiles = capabilities?.voices.filter(voice => !voice.language || voice.language === language) ?? [];
  const allowed = slide || (audio ? capabilities?.audio && profiles.length >= speakers
    : hasNarration ? capabilities?.video : canRenderSilent);
  const voiceIds: string[] = [];
  for (let index = 0; index < Math.min(speakers, profiles.length); index++) {
    const eligible = profiles.filter(profile => !voiceIds.includes(profile.id));
    const preference = voices[index] || (index === 0 ? preferredVoice || capabilities?.defaultVoice : undefined);
    voiceIds.push(eligible.find(profile => profile.id === preference)?.id || eligible[0].id);
  }
  const length = audio
    ? [{ value: 150, label: 'Short · 2–3 minutes' }, { value: 390, label: 'Medium · 5–8 minutes' }, { value: 750, label: 'Long · 10–15 minutes' },
      { value: 1500, label: 'Extended · 20–30 minutes' }]
    : [{ value: 60, label: 'Short · 1 minute' }, { value: 180, label: 'Medium · 3 minutes' }, { value: 300, label: 'Long · 5 minutes' }, { value: 600, label: 'Extended · 10 minutes' }];
  const create = useMutation({
    mutationFn: async (input: object) => (await api.post<MediaArtifact>(pathFor(notebookId), input)).data,
    onSuccess: item => { dialog.current?.close(); onCreated(item); },
  });
  const voicePreview = useMutation({
    mutationFn: async (voice: string) => (await api.post<Blob>(pathFor(notebookId) + '/voice-preview', { voice, language, provider: capabilities?.provider }, { responseType: 'blob' })).data,
    onSuccess: media => {
      if (!dialog.current?.open) return;
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
      previewUrl.current = URL.createObjectURL(media);
      setPreview(previewUrl.current);
    },
  });
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    else if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);
  useEffect(() => () => { if (previewUrl.current) URL.revokeObjectURL(previewUrl.current); }, []);

  function mediaInput() {
    const common = { type, topic, sourceIds, language, references, introOutro };
    const narration = { speakers: audio ? speakers : style === 'character' && capabilities?.characterDialogue && narrationEnabled ? Math.min(2, speakers) : 1, voices: audio ? voiceIds : [], speechProvider: audio ? capabilities?.provider : undefined,
      duration: durationSeconds, speed, music: music && (audio || Boolean(capabilities?.videoMusic)) };
    return slide ? { ...common, aspect, count: count === 'custom' ? customCount : Number(count), density, style: slidesStyle, notes, diagrams, charts, definitions }
      : audio ? { ...common, ...narration, format, style: audioStyle, examples, introduction, conclusion, autoTitle, speakerPause }
        : { ...common, ...narration, style, theme: theme || capabilities?.defaultVideoTheme, letterbox: style === 'cinematic' || style === 'documentary' ? letterbox : undefined, motion, animateOnTwos, aspect, resolution, fps, crf, effects,
          kokoroVoice: narrationEnabled && capabilities?.kokoroVoices?.includes(kokoroVoice) && (style !== 'character' || speakers === 1) ? kokoroVoice : undefined,
          subtitles: narrationEnabled && subtitles, animatedText, intensity,
          narrationEnabled, reviewStoryboard, complexity, audience, characterStyle: showCharacterStyle ? characterStyle : undefined,
          sceneCount: sceneCount === '' ? undefined : Number(sceneCount), seed: seed === '' ? undefined : Number(seed),
          openingTitle: introOutro ? openingTitle.trim() || undefined : undefined, closingTitle: introOutro ? closingTitle.trim() || undefined : undefined };
  }

  const input = mediaInput();
  const submitting = create.isPending || draft.preview.isPending;
  const configPane = useStepTransition(draft.review ? 'review' : 'edit', draft.review ? 1 : 0, open);
  const canGenerate = allowed || Boolean(capabilities && draft.hasBrief);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || !canGenerate) return;
    create.mutate({ ...input, brief: draft.brief, planToken: draft.plan?.token });
  }

  return <dialog className="work-dialog studio-config-dialog studio-media-config" ref={dialog} aria-labelledby={heading}
    onCancel={event => { if (submitting) event.preventDefault(); }} onClose={() => {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = '';
    setPreview('');
    onClose();
  }}>
    <form className="studio-config-layout" onSubmit={submit}>
      <header><h2 id={heading}>Configure {mediaNames[type].toLowerCase()}</h2>
        <button type="button" className="work-button work-icon-button" aria-label="Close media configuration" autoFocus disabled={submitting} onClick={() => dialog.current?.close()}><X size={17} /></button></header>
      <div className="studio-config-body" ref={configPane}>
        <CreativePlanPreview draft={draft} title={mediaNames[type]} />
        <CreativeClarification draft={draft} error={create.error} onAnswer={create.reset} />
        {draft.preview.isError && <p className="work-error" role="alert">{creativeError(draft.preview.error)}</p>}
        <fieldset className="studio-creative-controls" hidden={draft.review} disabled={submitting}>
        <CreativeBriefFields tool={type} draft={draft}>
        <label>Topic or focus<input value={topic} maxLength={500} onChange={event => setTopic(event.target.value)} placeholder="Use the notebook’s main topics" /></label>
        {unavailable && <p className="work-error" role="status">{unavailable}</p>}
        {audio && capabilities?.provider && profiles.length < speakers &&
          <p className="work-error" role="status">This speech provider has too few voices for {language}. Change Output language in Studio settings or choose another provider in Text-to-speech settings.</p>}
        {video && <>
          <Select label="Visual style" value={style} choices={videoStyles} onChange={setStyle} />
          {open && <StudioStyleGallery selected={style} onSelect={setStyle} />}
        </>}
        <div className="studio-config-grid">
          {slide ? <>
            <Select label="Number of slides" value={count} choices={[...[5, 10, 15, 20].map(value => ({ value, label: value + ' slides' })), { value: 'custom', label: 'Custom' }]} onChange={setCount} />
            {count === 'custom' && <label>Custom slide count<input type="number" required min={1} max={30} value={customCount || ''} onChange={event => setCustomCount(Number(event.target.value))} /></label>}
            <Select label="Content per slide" value={density} choices={options(['concise', 'balanced', 'detailed'])} onChange={setDensity} />
            <Select label="Presentation style" value={slidesStyle} choices={options(['professional', 'educational', 'technical', 'minimal', 'modern', 'academic'])} onChange={setSlidesStyle} />
          </> : <>
            {audio && <Select label="Audio format" value={speakers} choices={[
              { value: 1, label: 'Single narrator' }, ...(profiles.length >= 2 ? [{ value: 2, label: 'Two-person conversation' }] : []),
              ...(audio && profiles.length >= 3 ? [{ value: 3, label: 'Three-speaker discussion' }] : []),
            ]} onChange={value => setSpeakers(Number(value))} />}
            {video && style === 'character' && capabilities?.characterDialogue && narrationEnabled &&
              <Select label="Video narration" value={Math.min(2, speakers)} choices={[
                { value: 1, label: 'Single narrator' }, { value: 2, label: 'Guide and learner' },
              ]} onChange={value => setSpeakers(Number(value))} />}
            {audio && <Select label="Audio style" value={audioStyle} choices={audioStyles} onChange={setAudioStyle} />}
            <Select label="Duration" value={duration} choices={[...length, { value: 'custom', label: 'Custom duration' }]} onChange={setDuration} />
            {duration === 'custom' && <label>Custom duration in seconds<input type="number" required min={audio ? 30 : 15} max={audio ? 1800 : 600}
              value={customDuration || ''} onChange={event => setCustomDuration(Number(event.target.value))} /></label>}
            {audio && voiceIds.map((voiceId, index) => <div className="studio-media-voice" key={index}>
              <Select label={speakers === 1 ? 'Voice' : 'Speaker ' + (index + 1) + ' voice'}
                value={voiceId} choices={profiles.map(profile => ({ value: profile.id, label: profile.label }))}
                onChange={value => setVoices(voiceIds.map((current, n) => n === index ? value : current === value ? voiceId : current))} />
              <button type="button" className="work-button" disabled={voicePreview.isPending}
                onClick={() => voicePreview.mutate(voiceId)}>Preview voice {speakers > 1 ? index + 1 : ''}</button>
            </div>)}
            {audio && <Select label="Speaking speed" value={speed} choices={[0.75, 0.9, 1, 1.1, 1.25, 1.5].map(value => ({ value, label: value + '×' }))}
              onChange={value => setSpeed(Number(value))} />}
            {video && narrationEnabled && (style !== 'character' || speakers === 1 || !capabilities?.characterDialogue)
              && (capabilities?.kokoroVoices?.length ?? 0) > 1 &&
              <Select label="Narrator voice" value={kokoroVoice || capabilities?.defaultKokoroVoice || ''}
                choices={options(capabilities?.kokoroVoices ?? [])} onChange={setKokoroVoice} />}
            {audio ? <Select label="File format" value={format} choices={[{ value: 'mp3', label: 'MP3' }, { value: 'wav', label: 'WAV' }]} onChange={setFormat} /> : <>
              <Select label="Resolution" value={resolution} choices={options(['540p', '720p', '1080p'])} onChange={setResolution} />
              <Select label="Frame rate" value={fps} choices={[24, 25, 30, 48, 50, 60].map(value => ({ value, label: value + ' fps' }))}
                onChange={value => setFps(Number(value))} />
              <label>H.264 quality (CRF)<input type="number" min={1} max={51} step={1} required value={crf}
                onChange={event => setCrf(Number(event.target.value))} /></label>
              {themeChoices.length > 0 && <Select label="Video theme" value={theme || capabilities?.defaultVideoTheme || 'notebook'}
                choices={themeChoices.map(choice => ({ value: choice.name, label: choice.label }))} onChange={setTheme} />}
              <Select label="Scene motion" value={motion} choices={options(['off', 'subtle', 'expressive'])} onChange={setMotion} />
              <Check label="Animate character poses on twos" checked={animateOnTwos} onChange={setAnimateOnTwos} />
              <Select label="Animation intensity" value={intensity} choices={options(['low', 'medium', 'high'])} onChange={setIntensity} />
              <Select label="Animation complexity" value={complexity} choices={options(['simple', 'balanced', 'detailed'])} onChange={setComplexity} />
              <Select label="Audience level" value={audience} choices={[
                { value: 'beginner', label: 'Beginner' }, { value: 'general', label: 'General audience' }, { value: 'advanced', label: 'Advanced' },
              ]} onChange={setAudience} />
              <label>Scene count<input type="number" min={1} max={Math.min(40, Math.floor(durationSeconds / 3))} step={1} value={sceneCount}
                placeholder="Automatic" onChange={event => setSceneCount(event.target.value)} /></label>
              {showCharacterStyle && <Select label="Character style" value={characterStyle} choices={[
                { value: 'classic', label: 'Classic' }, { value: 'color', label: 'Color accents' }, { value: 'ink', label: 'Ink outlines' },
              ]} onChange={setCharacterStyle} />}
              <label>Generation seed<input type="number" min={0} max={4294967295} step={1} value={seed}
                placeholder="Automatic variation" onChange={event => setSeed(event.target.value)} /></label>
            </>}
            {audio && speakers > 1 && <Select label="Pause between speakers" value={speakerPause}
              choices={[{ value: 0, label: 'None' }, { value: 0.2, label: '0.2 seconds' }, { value: 0.35, label: '0.35 seconds' }, { value: 0.65, label: '0.65 seconds' }, { value: 1, label: '1 second' }]}
              onChange={value => setSpeakerPause(Number(value))} />}
          </>}
          {!audio && <Select label="Aspect ratio" value={aspect} choices={slide ? options(['16:9', '4:3']) : [
            { value: '16:9', label: '16:9 Landscape' }, { value: '9:16', label: '9:16 Portrait' }, { value: '1:1', label: '1:1 Square' },
          ]} onChange={setAspect} />}
        </div>
        {preview && <audio controls src={preview} aria-label="Voice preview" />}
        {voicePreview.isError && <p className="work-error" role="alert">The voice preview could not be played.</p>}
        <div className="studio-config-grid">
          {audio ? <>
            <Check label="Include introduction" checked={introduction} onChange={setIntroduction} />
            <Check label="Include conclusion" checked={conclusion} onChange={setConclusion} />
            <Check label="Automatically generate a title" checked={autoTitle} onChange={setAutoTitle} />
          </> : <Check label={slide ? 'Introduction and conclusion' : 'Generate opening and ending'} checked={introOutro} onChange={setIntroOutro} />}
          <Check label="Include source references" checked={references} onChange={setReferences} />
          {slide ? <>
            <Check label="Speaker notes" checked={notes} onChange={setNotes} /><Check label="Diagrams" checked={diagrams} onChange={setDiagrams} />
            <Check label="Charts when evidence supports them" checked={charts} onChange={setCharts} /><Check label="Definitions" checked={definitions} onChange={setDefinitions} />
          </> : <>
            {(audio || capabilities?.videoMusic) && <Check label="Background music" checked={music} onChange={setMusic} />}
            {audio ? <Check label="Include examples" checked={examples} onChange={setExamples} /> : <>
              <Check label="Include narration" checked={narrationEnabled} onChange={setNarrationEnabled} />
              <Check label="Review storyboard before rendering" checked={reviewStoryboard} onChange={setReviewStoryboard} />
              {narrationEnabled && <Check label="Subtitles" checked={subtitles} onChange={setSubtitles} />}<Check label="Transition sound effects" checked={effects} onChange={setEffects} />
              {(style === 'cinematic' || style === 'documentary') && <Check label="Letterbox" checked={letterbox ?? style === 'documentary'}
                onChange={setLetterbox} />}
              <Check label="Animated text" checked={animatedText} onChange={setAnimatedText} />
            </>}
          </>}
        </div>
        {video && introOutro && <div className="studio-config-grid">
          <label>Opening title<input value={openingTitle} maxLength={90} placeholder="Generate from sources" onChange={event => setOpeningTitle(event.target.value)} /></label>
          <label>Closing title<input value={closingTitle} maxLength={90} placeholder="Generate from sources" onChange={event => setClosingTitle(event.target.value)} /></label>
        </div>}
        </CreativeBriefFields>
        </fieldset>
        {create.isError && creativeError(create.error) && <p className="work-error" role="alert">{creativeError(create.error)}</p>}
      </div>
      <footer className="work-actions">
        <button type="submit" className="work-button work-primary" disabled={!canGenerate || submitting || !!draft.clarification}>
          {create.isPending ? 'Starting…' : slide ? 'Generate slides' : audio ? 'Generate audio' : 'Generate video'}
        </button>
        <CreativePlanActions draft={draft} input={input} busy={create.isPending} />
      </footer>
    </form>
  </dialog>;
}

function MediaPlayer({ notebookId, item }: { notebookId: string; item: MediaArtifact }) {
  const player = useRef<HTMLAudioElement>(null);
  const [speed, setSpeed] = useState('1');
  const [failedPlayback, setFailedPlayback] = useState<string>();
  const [playbackAttempt, setPlaybackAttempt] = useState(0);
  const access = useQuery({
    queryKey: ['studio-media-ticket', notebookId, item.id, item.output?.run],
    enabled: Boolean(item.output),
    queryFn: async ({ signal }) => (await api.get<{ ticket: string }>(pathFor(notebookId) + '/' + item.id + '/ticket', { signal })).data,
    staleTime: 60 * 60 * 1000, refetchInterval: 90 * 60 * 1000,
  });
  if (!item.output) return null;
  if (access.isError) return <p className="work-error" role="alert">The media file could not be opened.</p>;
  if (!access.data) return <p className="work-muted">Opening media files…</p>;
  const media = (format: string) => '/api' + pathFor(notebookId) + '/' + item.id + '/file/' + format + '?ticket=' + encodeURIComponent(access.data.ticket);
  const playbackKey = item.output.run + ':' + playbackAttempt;
  const playbackFailed = failedPlayback === playbackKey;
  return <div className="studio-media-player">
    {playbackFailed && <p className="work-error" role="alert">
      The media player could not load this output. <button type="button" className="work-button" onClick={() => {
        void access.refetch().then(result => { if (result.isSuccess) setPlaybackAttempt(value => value + 1); });
      }}>Retry playback</button>
    </p>}
    {item.type === 'audio-overview' && <>
      <audio key={playbackKey} ref={player} onError={() => setFailedPlayback(playbackKey)} src={media(item.output.formats[0])} controls aria-label="Audio overview player"
        preload="metadata" onLoadedMetadata={event => { event.currentTarget.playbackRate = Number(speed); }} />
      <Select label="Playback speed" value={speed} choices={['0.75', '1', '1.25', '1.5', '2'].map(value => ({ value, label: value + '×' }))}
        onChange={value => { setSpeed(value); if (player.current) player.current.playbackRate = Number(value); }} />
      <p className="work-muted">{[item.request.speechProvider && speechProviderLabels[item.request.speechProvider],
        item.request.speakers && (item.request.speakers === 1 ? 'Single narrator' : item.request.speakers + ' speakers'),
        titleCase(item.request.style.replace(/-/g, ' ')), item.request.language].filter(Boolean).join(' · ')}</p>
    </>}
    {item.type === 'video-overview' && <video key={playbackKey} onError={() => setFailedPlayback(playbackKey)} controls src={media('mp4')} aria-label="Video overview player" preload="metadata" />}
    {item.output.duration !== undefined && <p className="work-muted">Duration {Math.floor(item.output.duration / 60)}:{String(Math.floor(item.output.duration % 60)).padStart(2, '0')}</p>}
    <div className="work-actions">{item.output.formats.map(format => <a key={format} className="work-button" href={media(format) + '&download=1'}>
      <Download size={15} /> Download {format.toUpperCase()}
    </a>)}</div>
  </div>;
}

function Navigator({ label, index, count, onChange }: { label: string; index: number; count: number; onChange: (index: number) => void }) {
  return <div className="work-actions studio-media-navigator">
    <button className="work-button work-icon-button" type="button" aria-label={'Previous ' + label.toLowerCase()} disabled={index === 0} onClick={() => onChange(index - 1)}><ChevronLeft size={15} /></button>
    <strong>{label} {index + 1} of {count}</strong>
    <button className="work-button work-icon-button" type="button" aria-label={'Next ' + label.toLowerCase()} disabled={index === count - 1} onClick={() => onChange(index + 1)}><ChevronRight size={15} /></button>
  </div>;
}

function ScenePreview({ endpoint, index, version, alt }: { endpoint: string; index: number; version?: string; alt?: string }) {
  const [url, setUrl] = useState('');
  const preview = useQuery({
    queryKey: ['studio-scene-preview', endpoint, index, version],
    queryFn: async ({ signal }) => (await api.get<Blob>(endpoint + '/scene-preview/' + index, { signal, responseType: 'blob' })).data,
    retry: false,
    staleTime: Infinity,
  });
  useEffect(() => {
    if (!preview.data) return;
    const image = URL.createObjectURL(preview.data);
    setUrl(image);
    return () => URL.revokeObjectURL(image);
  }, [preview.data]);
  if (preview.isError) return <p className="work-muted">Scene frame preview is unavailable.</p>;
  return preview.isSuccess && url ? <img className="studio-scene-preview" src={url} alt={alt || "Rendered storyboard composition"} />
    : <p className="work-muted">Preparing frame preview…</p>;
}

function MediaEditor({ item, notebookId, onUpdate, onRun }: {
  item: MediaArtifact; notebookId: string;
  onUpdate: (updated: MediaArtifact) => void;
  onRun: (task: string, index?: number) => Promise<void>;
}) {
  const [edits, setEdits] = useState<Edit>();
  const [index, setIndex] = useState(0);
  const [editing, setEditing] = useState(false);
  const endpoint = pathFor(notebookId) + '/' + item.id;
  const action = useMutation({
    mutationFn: async ({ task, index: target }: { task?: string; index?: number }) => {
      if (edits) {
        const { data } = await api.patch<MediaArtifact>(endpoint, {
          ...edits,
          slides: edits.slides?.map(slide => ({ ...slide, bullets: slide.bullets.map(line => line.trim()).filter(Boolean) })),
          scenes: edits.scenes?.map(scene => ({ ...scene, labels: scene.labels.map(line => line.trim()).filter(Boolean) })),
        });
        onUpdate(data);
        setEdits(undefined);
      }
      if (task) await onRun(task, target);
    },
  });
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const data = new FormData();
      data.append('image', file);
      return (await api.post<{ id: string }>(endpoint + '/assets', data)).data.id;
    },
  });
  const slides = edits?.slides ?? item.slides, scenes = edits?.scenes ?? item.scenes;
  const count = slides?.length ?? scenes?.length ?? 0;
  if (!count) return null;
  const current = Math.min(index, count - 1);
  const slide = slides?.[current], scene = scenes?.[current];
  const busy = action.isPending || upload.isPending || isRunning(item);
  const referenceLabels = (slide?.references ?? scene?.references ?? []).map(reference => item.sources?.[reference - 1]?.name)
    .filter(Boolean).filter((name, position, names) => names.indexOf(name) === position).join(' · ');

  function updateSlide(next: Slide) {
    setEdits(previous => ({ ...previous, slides: slides?.map((entry, n) => n === current ? next : entry) }));
  }

  function updateScene(next: Scene) {
    setEdits(previous => ({ ...previous, scenes: scenes?.map((entry, n) => n === current ? next : entry) }));
  }

  function moveSlide(to: number) {
    if (!slides || to < 0 || to >= slides.length) return;
    const order = [...slides];
    const [entry] = order.splice(current, 1);
    order.splice(to, 0, entry);
    setEdits(previous => ({ ...previous, slides: order }));
    setIndex(to);
  }

  function moveScene(to: number) {
    if (!scenes || to < 0 || to >= scenes.length) return;
    const order = [...scenes];
    const [entry] = order.splice(current, 1);
    order.splice(to, 0, entry);
    setEdits(previous => ({ ...previous, scenes: order }));
    setIndex(to);
  }

  return <section className="studio-media-editor" aria-label={slide ? 'Slide editor' : 'Storyboard editor'}>
    <Navigator label={slide ? 'Slide' : 'Scene'} index={current} count={count}
      onChange={next => { setIndex(next); setEditing(false); }} />
    <div className="studio-media-preview">
      <h4>{slide?.title ?? scene?.title}</h4>
      {slide && <>
        <ul>{slide.bullets.map((bullet, n) => <li key={n}>{bullet}</li>)}</ul>
        {!!slide.diagram.length && <p className="work-muted">{slide.diagram.join(' → ')}</p>}
        {!!slide.chart.length && <ul aria-label="Chart data">{slide.chart.map(point => <li key={point.label}>{point.label} · {point.value}</li>)}</ul>}
        {slide.notes && <details><summary>Speaker notes</summary><p>{slide.notes}</p></details>}
      </>}
      {scene && <>
        {edits ? <p className="work-muted">Save edits to update the frame preview.</p>
          : <ScenePreview key={current + ':' + item.updatedAt} endpoint={endpoint} index={current} version={item.updatedAt}
            alt={scene.animation === 'chart' ? scene.chartAlt || scene.labels.map((label, index) => label + ': ' + scene.values[index]).join('; ') : undefined} />}
        <p className="work-muted">{scene.duration}s · {titleCase(scene.animation)} · {titleCase(scene.transition)} transition</p>
        <p>{scene.visual}</p>
        {scene.direction && <p className="work-muted">{[scene.direction.composition, scene.direction.environment, scene.direction.camera].map(titleCase).join(' · ')}</p>}
        <p className="work-muted">{scene.labels.join(' · ')}</p>
        {scene.direction?.characters?.length ? <details><summary>Character actions</summary>
          {scene.direction.characters.map(actor => <div key={actor.role}>
            <strong>{titleCase(actor.role)} · {titleCase(actor.position)}</strong>
            <ul>{actor.beats.map((beat, n) => <li key={n}>{titleCase(beat.action)} · {titleCase(beat.expression)}
              {beat.mention ? ' · Cue “' + beat.mention + '”' : ' · ' + Math.round(beat.reveal * 100) + '% into scene'}
              {beat.bubble && ' · “' + beat.bubble + '”'}
            </li>)}</ul>
          </div>)}
        </details> : null}
        {scene.lesson && <>
          <p><strong>{scene.lesson.topic}</strong></p>
          {scene.lesson.objective !== scene.lesson.topic && <p>{scene.lesson.objective}</p>}
          {scene.lesson.keywords.length > 0 && <p className="work-muted">{scene.lesson.keywords.join(' · ')}</p>}
        </>}
        {scene.lesson?.estimatedNarrationSeconds !== undefined && <p className="work-muted">
          Estimated voiceover {Math.round(scene.lesson.estimatedNarrationSeconds)}s
        </p>}
        {(item.request.narrationEnabled !== false || !scene.lesson) && <details>
          <summary>{item.request.narrationEnabled === false ? 'Scene summary' : 'Narration'}</summary>
          {scene.turns.map((turn, n) => <p key={n}>
            {item.request.narrationEnabled !== false && <strong>Speaker {turn.speaker + 1} </strong>}{turn.text}
          </p>)}
        </details>}
      </>}
      {referenceLabels && <p className="work-muted">Sources · {referenceLabels}</p>}
    </div>
    <div className="work-actions">
      <button type="button" className="work-button" disabled={busy} aria-expanded={editing} onClick={() => setEditing(value => !value)}>
        {editing ? 'Close editor' : slide ? 'Edit slide' : 'Edit scene'}
      </button>
      <button type="button" className="work-button" disabled={busy}
        onClick={() => action.mutate({ task: slide ? 'slide' : 'scene', index: current })}><RefreshCw size={14} /> Regenerate {slide ? 'slide' : 'scene'}</button>
      {scene && <>
        <button type="button" className="work-button" disabled={busy || current === 0} onClick={() => moveScene(current - 1)}>Move scene earlier</button>
        <button type="button" className="work-button" disabled={busy || current === count - 1} onClick={() => moveScene(current + 1)}>Move scene later</button>
      </>}
    </div>
    {editing && slide && <fieldset disabled={busy} className="studio-media-fields">
      <label>Slide title<input value={slide.title} maxLength={100} onChange={event => updateSlide({ ...slide, title: event.target.value })} /></label>
      <label>Bullets, one per line<textarea rows={5} value={slide.bullets.join('\n')}
        onChange={event => updateSlide({ ...slide, bullets: event.target.value.split('\n') })} /></label>
      <label>Speaker notes<textarea rows={3} value={slide.notes} maxLength={2500} onChange={event => updateSlide({ ...slide, notes: event.target.value })} /></label>
      <div className="work-actions">
        <button type="button" className="work-button" disabled={current === 0} onClick={() => moveSlide(current - 1)}>Move earlier</button>
        <button type="button" className="work-button" disabled={current === count - 1} onClick={() => moveSlide(current + 1)}>Move later</button>
        <button type="button" className="work-button work-danger" disabled={count === 1} onClick={() => {
          setEdits(previous => ({ ...previous, slides: slides?.filter((_, n) => n !== current) })); setEditing(false);
        }}>Delete slide</button>
      </div>
    </fieldset>}
    {editing && scene && <fieldset disabled={busy} className="studio-media-fields">
      <label>Scene title<input value={scene.title} maxLength={90} onChange={event => updateScene({ ...scene, title: event.target.value })} /></label>
      <label>On-screen title<input value={scene.short_title ?? ''} maxLength={90} placeholder="First six words of the scene title"
        onChange={event => updateScene({ ...scene, short_title: event.target.value || undefined })} /></label>
      <label>Visual direction<textarea value={scene.visual} rows={2} maxLength={260} onChange={event => updateScene({ ...scene, visual: event.target.value })} /></label>
      <label>Visual labels, one per line<textarea value={scene.labels.join('\n')} rows={3}
        onChange={event => updateScene({ ...scene, labels: event.target.value.split('\n') })} /></label>
      <label>Scene duration in seconds<input type="number" min={3} max={180} value={scene.duration || ''}
        onChange={event => updateScene({ ...scene, duration: Number(event.target.value) })} /></label>
      <Select label="Scene animation" value={scene.animation} choices={animationChoices} onChange={animation => updateScene({ ...scene, animation })} />
      <Select label="Transition" value={scene.transition} choices={options(['wipe', 'zoom', 'fade', 'slide', 'match'])} onChange={transition => updateScene({ ...scene, transition })} />
      {scene.direction && <div className="studio-config-grid">
        <Select label="Composition" value={scene.direction.composition} choices={options(['hero', 'split', 'journey', 'network', 'stack', 'sequence'])}
          onChange={composition => scene.direction && updateScene({ ...scene, direction: { ...scene.direction, composition } })} />
        <Select label="Camera movement" value={scene.direction.camera} choices={options(['push', 'pull', 'pan', 'track', 'orbit', 'hold'])}
          onChange={camera => scene.direction && updateScene({ ...scene, direction: { ...scene.direction, camera } })} />
        <Select label="Environment" value={scene.direction.environment} choices={options(['paper', 'grid', 'studio', 'landscape', 'archive', 'space'])}
          onChange={environment => scene.direction && updateScene({ ...scene, direction: { ...scene.direction, environment } })} />
      </div>}
      {scene.turns.map((turn, turnIndex) => <label key={turnIndex}>{item.request.narrationEnabled === false ? 'Scene summary' : 'Speaker ' + (turn.speaker + 1) + ' narration'}<textarea rows={3} maxLength={3800} value={turn.text}
        onChange={event => updateScene({ ...scene, turns: scene.turns.map((entry, n) => n === turnIndex ? { ...entry, text: event.target.value } : entry) })} /></label>)}
      <label>Replace visual with an image<input type="file" accept="image/png,image/jpeg,image/webp" onChange={event => {
        const file = event.target.files?.[0];
        if (file) upload.mutate(file, { onSuccess: asset => updateScene({ ...scene, asset }) });
      }} /></label>
      {scene.asset && <button className="work-button" type="button" onClick={() => updateScene({ ...scene, asset: undefined })}>Use generated diagram only</button>}
    </fieldset>}
    {scene && <Select label="Video style" value={edits?.style ?? item.request.style} choices={videoStyles.filter(style => style.value !== 'auto' || item.request.style === 'auto')}
      onChange={style => setEdits(previous => ({ ...previous, style: style === 'auto' ? undefined : style }))} />}
    {(action.isError || upload.isError) && <p className="work-error" role="alert">{errorMessage(action.error ?? upload.error)}</p>}
    <div className="work-actions">
      {edits && <button className="work-button" type="button" disabled={busy} onClick={() => action.mutate({})}>Save edits</button>}
      {(scene || !!edits || item.status === 'draft') && <button className="work-button work-primary" type="button" disabled={busy}
        onClick={() => action.mutate({ task: 'render' })}>{scene ? item.output ? 'Render updated MP4' : 'Approve and render MP4' : 'Export updated deck'}</button>}
    </div>
  </section>;
}

export default function StudioMediaTool({ type, notebookId, sourceIds, language, preferredVoice, capabilities, item, visible, onActive }: {
  type: MediaTool; notebookId: string; sourceIds: string[]; language: string; capabilities?: MediaCapabilities;
  preferredVoice?: string;
  item?: MediaArtifact; visible: boolean; onActive: (id?: string) => void;
}) {
  const [configure, setConfigure] = useState(!item);
  const client = useQueryClient();
  const endpoint = pathFor(notebookId) + '/' + item?.id;
  const busy = isRunning(item);
  const mediaPhase = busy ? 'working' : item?.status ?? 'configure';
  const mediaPane = useStepTransition(`${item?.id ?? ''}:${mediaPhase}`, !item ? 0 : busy ? 1 : 2, visible && !configure);
  function update(next: MediaArtifact) {
    client.setQueryData<MediaArtifact[]>(mediaKey(notebookId), current => {
      if (!current?.some(existing => existing.id === next.id)) return [next, ...(current ?? [])];
      return current.map(existing => existing.id === next.id ? next : existing);
    });
    void client.invalidateQueries({ queryKey: mediaKey(notebookId) });
  }
  async function run(task: string, index?: number) {
    const { data } = await api.post<MediaArtifact>(endpoint + '/run', { task, index });
    update(data);
  }
  const control = useMutation({
    mutationFn: async (operation: string) => {
      if (operation === 'delete') {
        await api.delete(endpoint);
        client.setQueryData<MediaArtifact[]>(mediaKey(notebookId), current => current?.filter(entry => entry.id !== item?.id));
        void client.invalidateQueries({ queryKey: mediaKey(notebookId) });
        onActive();
        setConfigure(false);
      } else if (operation === 'cancel') {
        const { data } = await api.post<MediaArtifact>(endpoint + '/cancel');
        update(data);
      } else await run(operation);
    },
  });

  return <div className="studio-media" ref={mediaPane}>
    <Config key={type} type={type} open={visible && configure} notebookId={notebookId} sourceIds={sourceIds} language={language} preferredVoice={preferredVoice}
      capabilities={capabilities} initialCreative={item?.request.creative} onClose={() => setConfigure(false)} onCreated={next => { update(next); onActive(next.id); }} />
    {!item ? <>
      <p className="work-muted">Choose output settings for {mediaNames[type].toLowerCase()}.</p>
      <button className="work-button" type="button" onClick={() => setConfigure(true)}><Settings2 size={15} /> Configure generation</button>
    </> : <>
      <h3>{item.title}</h3>
      {item.request.style === 'auto' && item.styleChoice && <p className="work-muted">
        {videoStyles.find(style => style.value === item.styleChoice?.style)?.label} · {item.styleChoice.reason}
      </p>}
      {item.request.seed !== undefined && <p className="work-muted">Generation seed {item.request.seed}</p>}
      <p className="work-muted" role="status">{item.stage || (busy
        ? type === 'audio-overview' ? 'Preparing your audio overview…' : type === 'video-overview' ? 'Preparing your video overview…' : 'Preparing your slides…'
        : titleCase(item.status))}</p>
      {busy && <><progress max={100} value={item.progress ?? 0} aria-label="Studio job progress" />
        <button type="button" className="work-button" disabled={control.isPending} onClick={() => control.mutate('cancel')}>Cancel generation</button></>}
      {item.error && <p className="work-error" role="alert">{item.error}</p>}
      <MediaPlayer notebookId={notebookId} item={item} />
      {!busy && item.type !== 'audio-overview' && <MediaEditor key={item.id} item={item} notebookId={notebookId} onUpdate={update} onRun={run} />}
      {!busy && <div className="work-actions">
        {(item.status === 'failed' || item.status === 'cancelled') && <button className="work-button work-primary" type="button" disabled={control.isPending} onClick={() => control.mutate('retry')}>Retry</button>}
        <button className="work-button" type="button" disabled={control.isPending} onClick={() => control.mutate('generate')}>
          <RefreshCw size={15} /> {item.type === 'video-overview' ? 'Generate new variation' : 'Regenerate'}
        </button>
        <button className="work-button" type="button" onClick={() => setConfigure(true)}><Settings2 size={15} /> New version</button>
        <button className="work-button work-danger" type="button" disabled={control.isPending} onClick={() => {
          if (window.confirm('Delete this Studio output and its files?')) control.mutate('delete');
        }}><Trash2 size={15} /> Delete</button>
      </div>}
      {control.isError && <p className="work-error" role="alert">{errorMessage(control.error)}</p>}
    </>}
  </div>;
}
