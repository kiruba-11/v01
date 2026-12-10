import { useStepTransition } from '../hooks/useStepTransition';
import { CreativeBriefFields, CreativeClarification, CreativePlanActions, CreativePlanPreview, creativeError, useCreativeBrief, type Brief, type SavedCreative } from './StudioCreativeBrief';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AudioLines, BookOpen, Brain, ChevronLeft, CircleHelp, Clapperboard, Download, Ellipsis, FileText, Layers, LayoutGrid, Loader2, PanelRightOpen, Presentation, RefreshCw, Send, Settings2, Share2, Sparkles, Table2, X } from 'lucide-react';
import api from '../lib/api';
import { useAuthStore } from '../store/auth';
import { downloadFile } from '../lib/download';
import { getSpeechPreference } from '../lib/speechSettings';
import MarkdownRenderer from './MarkdownRenderer';
import QuizReview from './QuizReview';
import FlashcardDeck, { type Flashcard } from './FlashcardDeck';
import type { MapData, ReportSettings, StudioArtifact } from '../../../shared/studioReports.js';
import { generateKnowledge, type KnowledgeRequest } from '../lib/studioKnowledgeApi';
import { exportMap } from '../lib/studioMap';
import StudioMindMap from './StudioMindMap';
import { StudioKnowledgeSetup, StudioReportReader } from './StudioReport';
import '../styles/studioKnowledge.css';
import NotebookPanelHeader from './NotebookPanelHeader';
import StudioMediaTool, { isMediaTool, useStudioMedia, type MediaCapabilities } from './StudioMediaTool';

const TOOLS = [
  { id: 'audio-overview', category: 'create', title: 'Audio overview', description: 'Playable single-narrator or multi-speaker audio', Icon: AudioLines },
  { id: 'slide-deck', category: 'create', title: 'Slide deck', description: 'Editable slides with PowerPoint and PDF export', Icon: Presentation },
  { id: 'video-overview', category: 'create', title: 'Video overview', description: 'Animated, narrated MP4 with editable scenes', Icon: Clapperboard },
  { id: 'mind-map', category: 'study', title: 'Mind map', description: 'Key concepts and their relationships', Icon: Brain },
  { id: 'reports', category: 'create', title: 'Report', description: 'Findings, evidence, and limitations', Icon: FileText },
  { id: 'flashcards', category: 'study', title: 'Flashcards', description: 'Review questions and reveal answers', Icon: Layers },
  { id: 'quiz', category: 'study', title: 'Quiz', description: 'Practice questions with explanations', Icon: CircleHelp },
  { id: 'data-table', category: 'create', title: 'Data table', description: 'Extract records and export CSV', Icon: Table2 },
] as const;
const CATEGORIES = [
  { id: 'all', label: 'All', Icon: LayoutGrid },
  { id: 'create', label: 'Create', Icon: Sparkles },
  { id: 'study', label: 'Study', Icon: BookOpen },
] as const;

const LANGUAGES = ['English', 'Hindi', 'Bengali', 'Gujarati', 'Kannada', 'Malayalam', 'Marathi', 'Punjabi', 'Tamil', 'Telugu'];
const EXPLANATION_STYLES = {
  default: 'Tool default',
  'plain-language': 'Plain language',
  analytical: 'Analytical',
  technical: 'Technical',
};
const DETAIL_LEVELS = { default: 'Tool default', concise: 'Concise', detailed: 'Detailed' };

type Tool = typeof TOOLS[number];
type Question = { question: string; choices: string[]; correctIndex: number; explanation: string; scenario?: string; choiceExplanations?: string[] };
type Table = { columns: string[]; rows: string[][] };
type Slide = { title: string; bullets: string[]; notes: string };
type Scene = { title: string; visual: string; narration: string; caption: string };
type MindMap = { root: string; branches: { label: string; children: string[] }[] };
type Artifact = { creative?: SavedCreative; analysis?: string; title: string; type: Tool['id']; language: string; content: string; createdAt?: string; data?: { cards: Flashcard[] } | { questions: Question[] } | Table | { slides: Slide[] } | { scenes: Scene[] } | MindMap };

type SavedArtifact = Artifact & { id: string; createdAt: string; selectedSourceCount: number; feedback?: 'good' | 'bad'; knowledge?: StudioArtifact };
const noReferences: StudioArtifact['references'] = [];

function getMap(item: SavedArtifact): MapData | undefined {
  if (item.knowledge?.type === 'mind-map') return item.knowledge.data;
  if (!item.data || !('branches' in item.data)) return undefined;
  const nodes: MapData['nodes'] = [{ label: item.data.root, detail: '', refs: [], parent: -1 }];
  for (const branch of item.data.branches) {
    const parent = nodes.length;
    nodes.push({ label: branch.label, detail: '', refs: [], parent: 0 });
    nodes.push(...branch.children.map(label => ({ label, detail: '', refs: [], parent })));
  }
  return { nodes };
}

function isSavedArtifact(item: unknown): item is SavedArtifact {
  return Boolean(item && typeof item === 'object' && 'id' in item && typeof item.id === 'string' &&
    'title' in item && typeof item.title === 'string' && 'content' in item && typeof item.content === 'string' &&
    'type' in item && TOOLS.some(tool => tool.id === item.type));
}

function readArtifacts(key: string): unknown[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

function SlidePreview({ slides }: { slides: Slide[] }) {
  const [index, setIndex] = useState(0);
  const slide = slides[index];
  return <div className="studio-study">
    <p className="work-muted">Slide {index + 1} of {slides.length}</p>
    <h3>{slide.title}</h3>
    <ul>{slide.bullets.map((bullet, id) => <li key={id}>{bullet}</li>)}</ul>
    <details key={index}><summary>Speaker notes</summary><p>{slide.notes}</p></details>
    <div className="work-actions">
      <button className="work-button" disabled={index === 0} onClick={() => setIndex(index - 1)}>Previous</button>
      <button className="work-button" disabled={index === slides.length - 1} onClick={() => setIndex(index + 1)}>Next</button>
    </div>
  </div>;
}

function StructuredPreview({ artifact, storageKey, onTutor, onReport }: {
  artifact: SavedArtifact; storageKey: string; onTutor: (text: string) => void; onReport: (text: string) => Promise<void>;
}) {
  const { data } = artifact;
  if (!data) return <MarkdownRenderer content={artifact.content} />;
  if ('cards' in data) return <FlashcardDeck cards={data.cards} storageKey={`${storageKey}.flashcards.${artifact.id}`} />;
  if ('questions' in data) return <QuizReview storageKey={`${storageKey}.quiz.${artifact.id}`} onTutor={onTutor} onReport={onReport}
    renderText={content => <MarkdownRenderer content={content} />}
    questions={data.questions.map(item => ({ ...item, prompt: item.question, answer: item.choices[item.correctIndex] }))} />;
  if ('columns' in data) return <><StudioTable table={data} />
    {artifact.analysis && <MarkdownRenderer content={artifact.analysis} />}</>;
  if ('slides' in data) return <SlidePreview slides={data.slides} />;
  if ('branches' in data) return <MarkdownRenderer content={artifact.content} />;
  return <div className="studio-storyboard">{data.scenes.map((scene, index) => <details key={index} open={index === 0}>
    <summary><strong className="studio-scene-title">{index + 1}. {scene.title}</strong></summary><dl><dt>Visual direction</dt><dd>{scene.visual}</dd><dt>Narration</dt><dd>{scene.narration}</dd><dt>Caption</dt><dd>{scene.caption}</dd></dl>
  </details>)}</div>;
}

function StudioTable({ table }: { table: Table }) {
  const [filter, setFilter] = useState('');
  const rows = table.rows.filter(row => row.some(cell => cell.toLowerCase().includes(filter.trim().toLowerCase())));
  return <>
    <input type="search" placeholder="Filter table rows" aria-label="Filter table rows" value={filter} onChange={event => setFilter(event.target.value)} />
    <div className="work-table-scroll studio-table">
      <table><thead><tr>{table.columns.map((column, index) => <th scope="col" key={index}>{column}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column}>{cell}</td>)}</tr>)}</tbody></table>
    </div>
    {!rows.length && <p className="work-muted">No matching rows.</p>}
  </>;
}

function AudioPreview({ notebookId, script, provider }: { notebookId: string; script: string; provider?: string | null }) {
  const [jobId, setJobId] = useState('');
  const [audioUrl, setAudioUrl] = useState('');
  const maxLength = provider === 'openai-tts' ? 4096 : 5000;
  const base = `/notebooks/${notebookId}/media/audio`;
  const queue = useMutation({
    mutationFn: async () => (await api.post<{ jobId: string }>(base, { text: script, provider, model: provider === 'openai-tts' ? 'tts-1' : 'eleven_multilingual_v2' })).data,
    onSuccess: data => setJobId(data.jobId),
  });
  const job = useQuery({
    queryKey: ['studio-audio', notebookId, jobId],
    enabled: Boolean(jobId),
    queryFn: async ({ signal }) => (await api.get<{ status: string; error?: string }>(`${base}/${jobId}`, { signal })).data,
    refetchInterval: query => ['completed', 'failed'].includes(query.state.data?.status ?? '') ? false : 3000,
  });
  const file = useQuery({
    queryKey: ['studio-audio-file', notebookId, jobId],
    enabled: job.data?.status === 'completed',
    queryFn: async ({ signal }) => (await api.get<Blob>(`${base}/${jobId}/file`, { responseType: 'blob', signal })).data,
  });
  useEffect(() => {
    if (!file.data) return;
    const url = URL.createObjectURL(file.data);
    setAudioUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file.data]);

  if (!provider) return <p className="work-muted">Audio playback requires an ElevenLabs or OpenAI speech provider. The script is available below.</p>;
  if (script.length > maxLength) return <p className="work-muted">This script exceeds the speech provider’s request limit. You can export the script below.</p>;
  if (audioUrl) return <div className="studio-audio"><audio controls src={audioUrl} /><button className="work-button" onClick={() => file.data && downloadFile(file.data, 'audio-overview.mp3', 'audio/mpeg')}><Download size={15} /> MP3</button></div>;
  if (file.isError || job.isError) return <p className="work-error" role="alert">Audio status or file could not load. <button className="work-button" onClick={() => void (file.isError ? file.refetch() : job.refetch())}>Retry</button></p>;
  const failed = job.data?.status === 'failed';
  const pending = queue.isPending || (Boolean(jobId) && !failed);
  return <div className="studio-audio">
    {(failed || queue.isError) && <p className="work-error" role="alert">Narration could not be generated. Check the speech provider and retry.</p>}
    <button className="work-button work-primary" disabled={pending} onClick={() => queue.mutate()}><AudioLines size={16} /> {pending ? 'Preparing audio…' : failed || queue.isError ? 'Retry narration' : 'Generate narration'}</button>
  </div>;
}

function csvCell(value: string) {
  const safe = /^[\s\uFEFF]*[=+@-]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export default function StudioPanel({ notebookId, sourceIds, visible, onUseInChat, onClose, onExpand, onOpenSource }: {
  notebookId: string;
  sourceIds: string[];
  visible: boolean;
  onUseInChat: (text: string) => void;
  onOpenSource?: (id: string) => void;
  onClose: () => void;
  onExpand: () => void;
}) {
  const accountId = useAuthStore(state => {
    const user: unknown = state.user;
    return user && typeof user === 'object' && 'id' in user && typeof user.id === 'string' ? user.id : 'local';
  });
  const speech = getSpeechPreference(accountId);
  const storageKey = `sourcepilot.studio.${accountId}.${notebookId}`;
  const [artifacts, setArtifacts] = useState(() => readArtifacts(storageKey).filter(isSavedArtifact));
  const queryClient = useQueryClient();
  const knowledgePath = `/notebooks/${notebookId}/studio/knowledge`;
  const knowledgeKey = ['studio-knowledge', accountId, notebookId];
  const knowledge = useQuery({
    queryKey: knowledgeKey,
    queryFn: async ({ signal }) => (await api.get<StudioArtifact[]>(knowledgePath, { signal })).data,
  });
  const displayArtifacts: SavedArtifact[] = useMemo(() => [
    ...(knowledge.data ?? []).map(item => ({ ...item, data: undefined, knowledge: item, selectedSourceCount: item.sourceIds.length })),
    ...artifacts,
  ], [artifacts, knowledge.data]);
  const [viewer, setViewer] = useState(false);
  const [setup, setSetup] = useState<{ type: 'reports' | 'mind-map'; existing?: SavedArtifact; requestId: string }>();
  const [stage, setStage] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const generationController = useRef<AbortController>();
  useEffect(() => () => generationController.current?.abort(), [notebookId]);
  const [activeId, setActiveId] = useState<string>();
  const [mediaId, setMediaId] = useState<string>();
  const media = useStudioMedia(notebookId);
  const selectedMedia = media.data?.find(item => item.id === mediaId);
  const [menu, setMenu] = useState<{ id: string; view: 'actions' | 'rename' | 'delete' }>();
  const [titleDraft, setTitleDraft] = useState('');
  const [shareError, setShareError] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const actionsDialog = useRef<HTMLDialogElement>(null);
  const artifactMenuId = useId();
  const menuArtifact = displayArtifacts.find(item => item.id === menu?.id);
  const [selected, setSelected] = useState<Tool>();
  const [configureText, setConfigureText] = useState<{ initial?: Brief }>();
  const [category, setCategory] = useState<typeof CATEGORIES[number]['id']>('all');
  const [language, setLanguage] = useState('English');
  const [explanationStyle, setExplanationStyle] = useState<keyof typeof EXPLANATION_STYLES>('default');
  const [detailLevel, setDetailLevel] = useState<keyof typeof DETAIL_LEVELS>('default');
  const settingsDialog = useRef<HTMLDialogElement>(null);
  const settingsId = useId();
  const capabilities = useQuery({
    queryKey: ['studio-capabilities', notebookId, speech.provider],
    queryFn: async ({ signal }) => (await api.get<{ generation: boolean; audioProvider: string | null; media?: MediaCapabilities }>(`/notebooks/${notebookId}/studio/capabilities`, { signal, params: { speechProvider: speech.provider } })).data,
    staleTime: 30_000,
  });
  const generate = useMutation({
    mutationFn: async ({ tool, inputs, brief, planToken }: { tool: Tool; inputs: string[]; brief: Brief; planToken?: string }) => (await api.post<Artifact>(`/notebooks/${notebookId}/studio/generate`, {
      artifactType: tool.id,
      language,
      sourceIds: inputs,
      brief, planToken,
      preferences: {
        explanationStyle,
        detailLevel,
      },
    })).data,
    onSuccess: (result, { inputs }) => {
      const item = { ...result, id: crypto.randomUUID(), createdAt: result.createdAt ?? new Date().toISOString(), selectedSourceCount: inputs.length };
      setArtifacts(previous => [item, ...previous]);
      setActiveId(item.id);
      setConfigureText(undefined);
    },
  });
  const artifact = displayArtifacts.find(item => item.id === activeId);
  const map = useMemo(() => artifact && getMap(artifact), [artifact]);
  const saveKnowledge = (item: StudioArtifact) => {
    void queryClient.cancelQueries({ queryKey: knowledgeKey });
    queryClient.setQueryData<StudioArtifact[]>(knowledgeKey, previous => previous?.some(current => current.id === item.id)
      ? previous.map(current => current.id === item.id ? item : current) : [item, ...(previous ?? [])]);
  };
  const createKnowledge = useMutation({
    mutationFn: async (request: KnowledgeRequest) => {
      const controller = new AbortController();
      generationController.current = controller;
      setStage('Starting generation…');
      setNotice(undefined);
      return generateKnowledge(knowledgePath, request, controller.signal, setStage);
    },
    onSuccess: ({ artifact: item, notice: message }, request) => {
      saveKnowledge(item);
      setActiveId(item.id);
      setSetup(undefined);
      if (request.type !== 'expand') setViewer(true);
      setNotice(message);
    },
    onError: () => { void queryClient.invalidateQueries({ queryKey: knowledgeKey }); },
    onSettled: () => { generationController.current = undefined; setStage(undefined); },
  });
  const changeKnowledge = useMutation({
    mutationFn: async ({ id, title, feedback, remove }: { id: string; title?: string; feedback?: 'good' | 'bad'; remove?: boolean }) => {
      if (remove) { await api.delete(`${knowledgePath}/${id}`); return; }
      return (await api.patch<StudioArtifact>(`${knowledgePath}/${id}`, title ? { title } : { feedback })).data;
    },
    onSuccess: (item, { id, feedback }) => {
      if (item) saveKnowledge(item);
      else queryClient.setQueryData<StudioArtifact[]>(knowledgeKey, previous => previous?.filter(entry => entry.id !== id));
      if (!feedback) actionsDialog.current?.close();
    },
  });
  const resultPhase = generate.isPending || createKnowledge.isPending ? 'generating' : artifact ? 'result' : 'configure';
  const studioPane = useStepTransition(
    selected ? `${selected.id}:${resultPhase}:${artifact?.id ?? ''}` : category,
    !selected ? 0 : resultPhase === 'configure' ? 1 : resultPhase === 'generating' ? 2 : 3,
    visible && !setup && !viewer,
  );
  const generationBusy = generate.isPending || createKnowledge.isPending;
  const disabled = generationBusy || capabilities.data?.generation === false;

  useEffect(() => {
    if (!visible) {
      settingsDialog.current?.close();
      actionsDialog.current?.close();
      setConfigureText(undefined);
    }
  }, [visible]);

  useEffect(() => {
    try {
      // Keep unrecognized entries in browser storage without exposing them in Studio.
      const unrecognized = readArtifacts(storageKey).filter(item => !isSavedArtifact(item));
      localStorage.setItem(storageKey, JSON.stringify([...artifacts, ...unrecognized]));
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }, [artifacts, storageKey]);

  useEffect(() => {
    if (menu && !actionsDialog.current?.open) actionsDialog.current?.showModal();
  }, [menu]);

  function openSetup(type: 'mind-map' | 'reports', existing?: SavedArtifact) {
    createKnowledge.reset();
    setNotice(undefined);
    setViewer(false);
    setSetup({ type, existing, requestId: crypto.randomUUID() });
  }

  function start(tool: Tool, existing?: SavedArtifact) {
    setSelected(tool);
    setMediaId(undefined);
    if (tool.id === 'reports' || tool.id === 'mind-map') {
      if (!existing) setActiveId(undefined);
      openSetup(tool.id, existing);
      return;
    }
    setActiveId(undefined);
    generate.reset();
    setConfigureText(isMediaTool(tool.id) ? undefined : { initial: existing?.creative?.brief });
  }

  function openTool(tool: Tool) {
    if (tool.id !== selected?.id) start(tool);
    onExpand();
  }

  function closeViewer() {
    setViewer(false);
    setNotice(undefined);
    createKnowledge.reset();
    changeKnowledge.reset();
  }

  function openReference(id: string) {
    closeViewer();
    onOpenSource?.(id);
  }

  function regenerate() {
    if (artifact && (artifact.type === 'reports' || artifact.type === 'mind-map')) openSetup(artifact.type, artifact);
  }

  function submitKnowledge(configuration: string | ReportSettings) {
    if (!setup || createKnowledge.isPending) return;
    const existing = setup.existing?.knowledge;
    const base = { language, sourceIds,
      requestId: setup.requestId, replace: existing && { id: existing.id, version: existing.version } };
    createKnowledge.mutate(typeof configuration === 'string'
      ? { ...base, type: 'mind-map', topic: configuration }
      : { ...base, type: 'reports', settings: configuration }, {
      onSuccess: () => {
        const legacyId = setup.existing && !existing ? setup.existing.id : undefined;
        if (legacyId) setArtifacts(previous => previous.filter(item => item.id !== legacyId));
      },
    });
  }

  function exportArtifact(item: SavedArtifact) {
    const graph = getMap(item);
    if (graph) { void exportMap(graph, item.title, 'svg'); return; }
    if (item.data && 'columns' in item.data) {
      const format = item.creative?.plan.options.exportFormat;
      if (format === 'json') {
        downloadFile(JSON.stringify({ ...item.data, analysis: item.analysis }, null, 2), 'data-table.json', 'application/json');
        return;
      }
      const separator = format === 'tsv' ? '\t' : ',';
      const delimited = [item.data.columns, ...item.data.rows].map(row => row.map(csvCell).join(separator)).join('\r\n');
      downloadFile(delimited, format === 'tsv' ? 'data-table.tsv' : 'data-table.csv',
        format === 'tsv' ? 'text/tab-separated-values;charset=utf-8' : 'text/csv;charset=utf-8');
      return;
    }
    downloadFile(item.content, `${item.type}.md`, 'text/markdown;charset=utf-8');
  }

  return <>
    {!visible && <div className="notebook-rail-actions" role="group" aria-label="Studio shortcuts">
      <button className="notebook-rail-button notebook-rail-expand" type="button" aria-label="Expand Studio" title="Expand Studio"
        aria-expanded={false} onClick={onExpand}><PanelRightOpen size={20} aria-hidden="true" /></button>
      {TOOLS.map(tool => <button className="notebook-rail-button" type="button" key={tool.id} aria-label={tool.title}
        title={tool.title} aria-pressed={selected?.id === tool.id} disabled={generationBusy} onClick={() => openTool(tool)}>
        <tool.Icon size={19} aria-hidden="true" />
      </button>)}
    </div>}
    <NotebookPanelHeader title="Studio" hidden={!visible} onClose={onClose}>
      <button className="work-button studio-settings-trigger" type="button" aria-haspopup="dialog" aria-controls={settingsId}
        onClick={() => settingsDialog.current?.showModal()}><Settings2 size={15} aria-hidden="true" /> Settings</button>
    </NotebookPanelHeader>
    <div className="workspace-panel-content" hidden={!visible}>
      <div className="studio" ref={studioPane}>
        {storageError && <p className="work-error" role="alert">Browser storage is full or unavailable. Download any new outputs you want to keep.</p>}
        {sourceIds.length > 0 && <p className="work-muted">Using {sourceIds.length} selected {sourceIds.length === 1 ? 'source' : 'sources'}.</p>}
        {capabilities.data?.generation === false && <p className="work-error" role="status">Studio needs a configured chat provider. Check AI providers in app Settings.</p>}
        {!selected ? <>
          <div className="glass-pill-nav studio-categories" role="group" aria-label="Studio tool categories">
            {CATEGORIES.map(({ id, label, Icon }) => (
              <button key={id} type="button" className="glass-pill-tab" aria-pressed={category === id} onClick={() => setCategory(id)}>
                <Icon size={14} aria-hidden="true" /> {label}
              </button>
            ))}
          </div>
          <div className="studio-tools">
            {TOOLS.filter(tool => category === 'all' || tool.category === category).map(tool => (
              <button type="button" className="studio-tool" data-tool={tool.id} key={tool.id} title={tool.description} disabled={disabled} onClick={() => start(tool)}>
                <span className="studio-icon"><tool.Icon size={18} aria-hidden="true" /></span><span><strong>{tool.title}</strong></span>
              </button>
            ))}
          </div>
          <section className="studio-history" aria-label="Generated content">
            <h3>Generated content</h3>
            {knowledge.isError && <p className="work-error" role="alert">Saved reports and maps could not load. <button className="work-button" onClick={() => void knowledge.refetch()}>Retry</button></p>}
            {media.isError && <p className="work-error" role="alert">Saved media could not load.</p>}
            {displayArtifacts.length === 0 && !media.data?.length ? <p className="work-muted">Your Studio outputs will appear here.</p> :
              <ul>{media.data?.map(item => {
                const tool = TOOLS.find(entry => entry.id === item.type);
                if (!tool) return null;
                return <li key={item.id} data-tool={tool.id}>
                  <button className="studio-history-open" onClick={() => {
                    generate.reset(); setActiveId(undefined); setSelected(tool); setMediaId(item.id);
                  }}>
                    <span className="studio-icon"><tool.Icon size={16} aria-hidden="true" /></span>
                    <span><strong>{item.title}</strong><small>{tool.title} · {item.stage || item.status}</small></span>
                  </button>
                </li>;
              })}{displayArtifacts.map(item => {
                const tool = TOOLS.find(entry => entry.id === item.type);
                if (!tool) return null;
                const outputLabel = item.type === 'audio-overview' ? 'Audio script' :
                  item.type === 'video-overview' ? 'Video script' : tool.title;
                return <li key={item.id} data-tool={tool.id}>
                  <button className="studio-history-open" onClick={() => { generate.reset(); setMediaId(undefined); setSelected(tool); setActiveId(item.id); setViewer(item.type === 'reports' || item.type === 'mind-map'); }}>
                    <span className="studio-icon"><tool.Icon size={16} aria-hidden="true" /></span>
                    <span><strong>{item.title}</strong><small>{outputLabel} · <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time></small>
                    <small>{item.selectedSourceCount ? `${item.selectedSourceCount} selected ${item.selectedSourceCount === 1 ? 'source' : 'sources'}` : 'Notebook sources'}</small></span>
                  </button>
                  <button className="work-button work-icon-button" aria-haspopup="dialog" aria-label={`Actions for ${item.title}`} title="Output actions"
                    onClick={() => { changeKnowledge.reset(); setShareError(false); setMenu({ id: item.id, view: 'actions' }); }}><Ellipsis size={16} /></button>
                </li>;
              })}</ul>}
          </section>
        </> : <div className="studio-result">
          <div className="work-actions"><button className="work-button" disabled={generationBusy} onClick={() => { setSelected(undefined); setActiveId(undefined); setMediaId(undefined); generate.reset(); }}><ChevronLeft size={16} /> {category === 'all' ? 'All tools' : 'Back to tools'}</button><span className="work-muted">{selected.title}</span></div>
          {isMediaTool(selected.id) && !artifact && <StudioMediaTool key={selected.id} type={selected.id} notebookId={notebookId}
            sourceIds={sourceIds} language={language} preferredVoice={speech.voice} capabilities={capabilities.data?.media} item={selectedMedia} visible={visible} onActive={setMediaId} />}
          {configureText && !isMediaTool(selected.id) && <TextToolConfiguration
            key={selected.id} tool={selected} notebookId={notebookId} initial={configureText.initial} busy={generate.isPending} error={generate.error}
            input={{ artifactType: selected.id, language, sourceIds, preferences: { explanationStyle, detailLevel } }}
            onClose={() => { setConfigureText(undefined); generate.reset(); }} onEdit={generate.reset}
            onGenerate={(brief, planToken) => generate.mutate({ tool: selected, inputs: sourceIds, brief, planToken })} />}
          {!generate.isPending && !artifact && !isMediaTool(selected.id) && <>
            <p className="work-muted">{selected.description}. Adjust your preferences in Settings before generating.</p>
            <div className="work-actions"><button className="work-button work-primary" disabled={disabled} onClick={() => start(selected)}>
              <Sparkles size={15} aria-hidden="true" /> {selected.id === 'reports' ? 'Create report' : `Generate ${selected.title.toLowerCase()}`}
            </button></div>
          </>}
          {generate.isPending && <div className="work-empty" role="status"><Loader2 className="work-spinner" size={23} /><strong>Generating {selected.title.toLowerCase()}…</strong><p>Reviewing your notebook sources.</p></div>}
          {artifact && !generate.isPending && <div key={artifact.id} className="studio-artifact">
            <h3>{artifact.title}</h3>
            {artifact.type === 'audio-overview' && <AudioPreview notebookId={notebookId} script={artifact.content} provider={capabilities.data?.audioProvider} />}
            {artifact.type === 'reports' || artifact.type === 'mind-map' ? <div className="work-actions">
              <button className="work-button work-primary" onClick={() => setViewer(true)}>Open {selected.title.toLowerCase()}</button>
              <button className="work-button" disabled={disabled} onClick={regenerate}><RefreshCw size={15} /> Regenerate</button>
            </div> : <StructuredPreview artifact={artifact} storageKey={storageKey} onTutor={onUseInChat}
              onReport={async content => {
                await api.post(`/notebooks/${notebookId}/notes`, { title: 'Quiz problem report', content, tags: ['quiz-feedback'] });
              }} />}
          </div>}
        </div>}
      </div>
    </div>
    {setup && <StudioKnowledgeSetup key={setup.requestId} type={setup.type}
      initial={setup.existing?.knowledge?.type === 'reports' ? setup.existing.knowledge.settings : undefined}
      topic={setup.existing?.knowledge?.topic} busy={createKnowledge.isPending} status={stage}
      error={createKnowledge.error?.message} onClose={() => { setViewer(Boolean(setup.existing)); setSetup(undefined); createKnowledge.reset(); }}
      onSubmit={submitKnowledge} />}
    {viewer && artifact && !setup && map && <StudioMindMap key={artifact.id} title={artifact.title} data={map}
      references={artifact.knowledge?.references ?? noReferences} busy={createKnowledge.isPending}
      status={stage ?? notice} error={createKnowledge.error?.message} onClose={closeViewer} onRegenerate={regenerate}
      onOpenSource={onOpenSource && openReference}
      onExpand={artifact.knowledge ? target => {
        const item = artifact.knowledge!;
        createKnowledge.mutate({ type: 'expand', id: item.id, version: item.version, target });
      } : undefined} />}
    {viewer && artifact?.type === 'reports' && !setup && <StudioReportReader key={artifact.id} title={artifact.title} content={artifact.content}
      data={artifact.knowledge?.type === 'reports' ? artifact.knowledge.data : undefined}
      references={artifact.knowledge?.references ?? noReferences} busy={changeKnowledge.isPending}
      feedback={artifact.knowledge?.type === 'reports' ? artifact.knowledge.feedback : artifact.feedback}
      error={changeKnowledge.isError ? 'Could not save your feedback. Try again.' : undefined}
      onFeedback={feedback => {
        if (artifact.knowledge) changeKnowledge.mutate({ id: artifact.id, feedback });
        else setArtifacts(previous => previous.map(item => item.id === artifact.id ? { ...item, feedback } : item));
      }}
      onClose={closeViewer} onRegenerate={regenerate} onOpenSource={onOpenSource && openReference} />}
    <dialog ref={actionsDialog} className="work-dialog" aria-labelledby={artifactMenuId} onClose={() => setMenu(undefined)}>
      {menu && menuArtifact && <>
        <header><h2 id={artifactMenuId}>{menu.view === 'rename' ? 'Rename output' : menu.view === 'delete' ? 'Delete output' : 'Output actions'}</h2>
          <button className="work-button work-icon-button" aria-label="Close output actions" onClick={() => actionsDialog.current?.close()}><X size={16} /></button>
        </header>
        {changeKnowledge.isError && <p role="alert" className="work-error">Could not update this output. Try again.</p>}
        {menu.view === 'actions' && <>
          <p className="work-muted">{menuArtifact.title}</p>
          {shareError && <p role="alert" className="work-error">Could not open sharing. You can download the output.</p>}
          <div className="work-actions">
            <button className="work-button" onClick={() => { setTitleDraft(menuArtifact.title); setMenu({ ...menu, view: 'rename' }); }}>Rename</button>
            <button className="work-button" onClick={() => exportArtifact(menuArtifact)}><Download size={15} /> Download</button>
            {typeof navigator.share === 'function' && <button className="work-button" onClick={() => {
              setShareError(false);
              void navigator.share({ title: menuArtifact.title, text: menuArtifact.content }).catch((error: unknown) => {
                if (!(error instanceof DOMException && error.name === 'AbortError')) setShareError(true);
              });
            }}><Share2 size={15} /> Share</button>}
            <button className="work-button" onClick={() => {
              actionsDialog.current?.close();
              onUseInChat(`[Studio · ${menuArtifact.title}]

${menuArtifact.content}`);
            }}><Send size={15} /> Use in chat</button>
            <button className="work-button work-danger" onClick={() => setMenu({ ...menu, view: 'delete' })}>Delete</button>
          </div>
        </>}
        {menu.view === 'rename' && <form onSubmit={event => {
          event.preventDefault();
          if (!titleDraft.trim()) return;
          if (menuArtifact.knowledge) { changeKnowledge.mutate({ id: menu.id, title: titleDraft.trim() }); return; }
          setArtifacts(previous => previous.map(item => item.id === menu.id ? { ...item, title: titleDraft.trim() } : item));
          actionsDialog.current?.close();
        }}>
          <label>Title<input ref={element => element?.focus()} required maxLength={200} value={titleDraft} onChange={event => setTitleDraft(event.target.value)} /></label>
          <footer className="work-actions">
            <button className="work-button" type="button" onClick={() => setMenu({ ...menu, view: 'actions' })}>Cancel</button>
            <button className="work-button work-primary" disabled={!titleDraft.trim() || changeKnowledge.isPending}>Save title</button>
          </footer>
        </form>}
        {menu.view === 'delete' && <>
          <p>Delete “{menuArtifact.title}” from Studio history?</p>
          <footer className="work-actions">
            <button className="work-button" onClick={() => setMenu({ ...menu, view: 'actions' })}>Cancel</button>
            <button className="work-button work-danger" disabled={changeKnowledge.isPending} onClick={() => {
              if (menuArtifact.knowledge) { changeKnowledge.mutate({ id: menu.id, remove: true }); return; }
              setArtifacts(previous => previous.filter(item => item.id !== menu.id));
              actionsDialog.current?.close();
            }}>Delete output</button>
          </footer>
        </>}
      </>}
    </dialog>
    <dialog ref={settingsDialog} id={settingsId} className="work-dialog studio-config-dialog studio-settings-dialog" aria-labelledby={`${settingsId}-title`}>
      <div className="studio-config-layout">
        <header><h2 id={`${settingsId}-title`}>Studio settings</h2>
          <button className="work-button work-icon-button" type="button" aria-label="Close Studio settings" autoFocus
            onClick={() => settingsDialog.current?.close()}><X size={16} /></button>
        </header>
        <div className="studio-config-body">
          <fieldset disabled={generationBusy}>
            <legend>Output preferences</legend>
            <div className="studio-config-grid">
              <label>Output language<select value={language} onChange={event => setLanguage(event.target.value)}>
                {LANGUAGES.map(item => <option key={item}>{item}</option>)}
              </select></label>
              <label>Explanation style<select value={explanationStyle} onChange={event => setExplanationStyle(event.target.value as keyof typeof EXPLANATION_STYLES)}>
                {Object.entries(EXPLANATION_STYLES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select></label>
            </div>
          </fieldset>
          <fieldset disabled={generationBusy}>
            <legend>Generation options</legend>
            <label>Detail level<select value={detailLevel} onChange={event => setDetailLevel(event.target.value as keyof typeof DETAIL_LEVELS)}>
              {Object.entries(DETAIL_LEVELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></label>
            <p className="work-muted">{sourceIds.length
              ? `Using ${sourceIds.length} selected ${sourceIds.length === 1 ? 'source' : 'sources'}.`
              : 'Using sources from this notebook.'}</p>
          </fieldset>
          {artifact && selected && !generate.isPending && <fieldset>
            <legend>Artifact actions</legend>
            <div className="work-actions">
              <button className="work-button" type="button" onClick={() => exportArtifact(artifact)}><Download size={15} /> {artifact.type === 'data-table' ? `Download ${String(artifact.creative?.plan.options.exportFormat || 'CSV').toUpperCase()}` : artifact.type === 'mind-map' ? 'Download SVG' : 'Download Markdown'}</button>
              <button className="work-button" type="button" onClick={() => {
                settingsDialog.current?.close();
                onUseInChat(`[Studio · ${selected.title}: ${artifact.title}]\n\n${artifact.content}`);
              }}><Send size={15} /> Use in chat</button>
              <button className="work-button work-primary" type="button" disabled={disabled} onClick={() => {
                settingsDialog.current?.close();
                start(selected, artifact);
              }}><RefreshCw size={15} /> Regenerate artifact</button>
            </div>
          </fieldset>}
        </div>
        <footer className="work-actions"><button className="work-button" type="button" onClick={() => settingsDialog.current?.close()}>Done</button></footer>
      </div>
    </dialog>
  </>;
}

function TextToolConfiguration({ tool, notebookId, initial, input, busy, error, onClose, onEdit, onGenerate }: {
  tool: Tool; notebookId: string; initial?: Brief; input: object; busy: boolean; error: unknown;
  onClose: () => void; onEdit: () => void; onGenerate: (brief: Brief, planToken?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const draft = useCreativeBrief(notebookId, false, initial);
  const submitting = busy || draft.preview.isPending;
  const configPane = useStepTransition(draft.review ? 'review' : 'edit', draft.review ? 1 : 0);

  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);

  return <dialog ref={dialog} className="work-dialog studio-config-dialog" aria-labelledby={heading} onClose={onClose}
    onCancel={event => { if (submitting) event.preventDefault(); }}>
    <form className="studio-config-layout" onSubmit={event => {
      event.preventDefault();
      if (!submitting && !draft.clarification) onGenerate(draft.brief, draft.plan?.token);
    }}>
      <header><h2 id={heading}>Configure {tool.title.toLowerCase()}</h2>
        <button type="button" className="work-button work-icon-button" aria-label="Close configuration" disabled={submitting}
          onClick={() => dialog.current?.close()}><X size={17} /></button></header>
      <div className="studio-config-body" ref={configPane}>
        <CreativePlanPreview draft={draft} title={tool.title} />
        <CreativeClarification draft={draft} error={error} onAnswer={onEdit} />
        <fieldset className="studio-creative-controls" hidden={draft.review} disabled={submitting}>
          <CreativeBriefFields tool={tool.id} draft={draft} />
        </fieldset>
        {draft.preview.isError && <p className="work-error" role="alert">{creativeError(draft.preview.error)}</p>}
        {!!error && creativeError(error) && <p className="work-error" role="alert">{creativeError(error)}</p>}
      </div>
      <footer className="work-actions">
        <button className="work-button work-primary" disabled={submitting || !!draft.clarification}>
          {busy ? 'Generating…' : 'Generate'}
        </button>
        <CreativePlanActions draft={draft} input={input} busy={busy} />
      </footer>
    </form>
  </dialog>;
}
