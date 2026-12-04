import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { AudioLines, BookOpen, Brain, ChartNoAxesColumn, ChevronLeft, CircleHelp, Clapperboard, Download, Ellipsis, FileText, Layers, LayoutGrid, Loader2, PanelRightOpen, Presentation, RefreshCw, Send, Settings2, Share2, Sparkles, Table2, X } from 'lucide-react';
import api from '../lib/api';
import { useAuthStore } from '../store/auth';
import { downloadFile } from '../lib/download';
import { getSpeechPreference } from '../lib/speechSettings';
import MarkdownRenderer from './MarkdownRenderer';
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
  { id: 'infographic', category: 'create', title: 'Infographic', description: 'Visual brief with verified figures', Icon: ChartNoAxesColumn },
  { id: 'data-table', category: 'create', title: 'Data table', description: 'Extract records and export CSV', Icon: Table2 },
] as const;
const CATEGORIES = [
  { id: 'all', label: 'All', Icon: LayoutGrid },
  { id: 'create', label: 'Create', Icon: Sparkles },
  { id: 'study', label: 'Study', Icon: BookOpen },
] as const;

const LANGUAGES = ['English', 'Hindi', 'Bengali', 'Gujarati', 'Kannada', 'Malayalam', 'Marathi', 'Punjabi', 'Tamil', 'Telugu'];
const REPORT_FORMATS = {
  default: 'Research report',
  'key-findings': 'Key findings summary',
  checklist: 'Checklist',
};
const EXPLANATION_STYLES = {
  default: 'Tool default',
  'plain-language': 'Plain language',
  analytical: 'Analytical',
  technical: 'Technical',
};
const DETAIL_LEVELS = { default: 'Tool default', concise: 'Concise', detailed: 'Detailed' };

type Tool = typeof TOOLS[number];
type Card = { question: string; answer: string };
type Question = { question: string; choices: string[]; correctIndex: number; explanation: string };
type Table = { columns: string[]; rows: string[][] };
type Slide = { title: string; bullets: string[]; notes: string };
type Scene = { title: string; visual: string; narration: string; caption: string };
type MindMap = { root: string; branches: { label: string; children: string[] }[] };
type Infographic = { headline: string; panels: { label: string; highlight: string; context: string }[] };
type Artifact = { title: string; type: Tool['id']; language: string; content: string; createdAt?: string; data?: { cards: Card[] } | { questions: Question[] } | Table | { slides: Slide[] } | { scenes: Scene[] } | MindMap | Infographic };

type SavedArtifact = Artifact & { id: string; createdAt: string; selectedSourceCount: number };

function readArtifacts(key: string): SavedArtifact[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(saved) ? saved.filter(item => typeof item?.id === 'string' &&
      typeof item.title === 'string' && typeof item.content === 'string' &&
      TOOLS.some(tool => tool.id === item.type)) : [];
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

function StructuredPreview({ artifact }: { artifact: Artifact }) {
  const { data } = artifact;
  if (!data) return <MarkdownRenderer content={artifact.content} />;
  if ('cards' in data) return <StudyCards cards={data.cards} />;
  if ('questions' in data) return <StudioQuiz questions={data.questions} />;
  if ('columns' in data) return <StudioTable table={data} />;
  if ('slides' in data) return <SlidePreview slides={data.slides} />;
  if ('branches' in data) return <div className="studio-map">
    <strong>{data.root}</strong>
    <ul>{data.branches.map((branch, index) => <li key={index}><strong>{branch.label}</strong>
      {branch.children.length > 0 && <ul>{branch.children.map((child, id) => <li key={id}>{child}</li>)}</ul>}
    </li>)}</ul>
  </div>;
  if ('panels' in data) return <div className="studio-infographic"><h3>{data.headline}</h3>
    {data.panels.map((panel, index) => <section key={index}><small>{panel.label}</small><strong>{panel.highlight}</strong><p>{panel.context}</p></section>)}
  </div>;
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

function StudyCards({ cards }: { cards: Card[] }) {
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const card = cards[index];
  return <div className="studio-study">
    <span className="work-muted">Card {index + 1} of {cards.length}</span>
    <h3>{card.question}</h3>
    {revealed && <p>{card.answer}</p>}
    <div className="work-actions">
      <button className="work-button" disabled={index === 0} onClick={() => { setIndex(index - 1); setRevealed(false); }}>Previous</button>
      <button className="work-button work-primary" onClick={() => setRevealed(!revealed)}>{revealed ? 'Hide answer' : 'Reveal answer'}</button>
      <button className="work-button" disabled={index === cards.length - 1} onClick={() => { setIndex(index + 1); setRevealed(false); }}>Next</button>
    </div>
  </div>;
}

function StudioQuiz({ questions }: { questions: Question[] }) {
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [submitted, setSubmitted] = useState(false);
  return <div className="studio-quiz">
    {questions.map((question, index) => <fieldset key={index} disabled={submitted}>
      <legend>{index + 1}. {question.question}</legend>
      {question.choices.map((choice, choiceIndex) => <label key={choiceIndex}><input type="radio" name={`quiz-${index}`} checked={answers[index] === choiceIndex} onChange={() => setAnswers(current => ({ ...current, [index]: choiceIndex }))} />{choice}</label>)}
      {submitted && <p><strong>{answers[index] === question.correctIndex ? 'Correct.' : `Answer: ${question.choices[question.correctIndex]}.`}</strong> {question.explanation}</p>}
    </fieldset>)}
    {submitted ? <div className="work-actions"><strong role="status">{questions.filter((question, index) => answers[index] === question.correctIndex).length} / {questions.length} correct</strong><button className="work-button" onClick={() => { setSubmitted(false); setAnswers({}); }}>Try again</button></div>
      : <button className="work-button work-primary" disabled={Object.keys(answers).length !== questions.length} onClick={() => setSubmitted(true)}>Check answers</button>}
  </div>;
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

export default function StudioPanel({ notebookId, sourceIds, visible, onUseInChat, onClose, onExpand }: {
  notebookId: string;
  sourceIds: string[];
  visible: boolean;
  onUseInChat: (text: string) => void;
  onClose: () => void;
  onExpand: () => void;
}) {
  const accountId = useAuthStore(state => state.user?.id ?? 'local');
  const speech = getSpeechPreference(accountId);
  const storageKey = `sourcepilot.studio.${accountId}.${notebookId}`;
  const [artifacts, setArtifacts] = useState(() => readArtifacts(storageKey));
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
  const menuArtifact = artifacts.find(item => item.id === menu?.id);
  const [selected, setSelected] = useState<Tool>();
  const [category, setCategory] = useState<typeof CATEGORIES[number]['id']>('all');
  const [language, setLanguage] = useState('English');
  const [responseFormat, setResponseFormat] = useState<keyof typeof REPORT_FORMATS>('default');
  const [explanationStyle, setExplanationStyle] = useState<keyof typeof EXPLANATION_STYLES>('default');
  const [detailLevel, setDetailLevel] = useState<keyof typeof DETAIL_LEVELS>('default');
  const settingsDialog = useRef<HTMLDialogElement>(null);
  const settingsId = useId();
  const showReportFormat = !selected || selected.id === 'reports';
  const capabilities = useQuery({
    queryKey: ['studio-capabilities', notebookId, speech.provider],
    queryFn: async ({ signal }) => (await api.get<{ generation: boolean; audioProvider: string | null; media?: MediaCapabilities }>(`/notebooks/${notebookId}/studio/capabilities`, { signal, params: { speechProvider: speech.provider } })).data,
    staleTime: 30_000,
  });
  const generate = useMutation({
    mutationFn: async ({ tool, inputs }: { tool: Tool; inputs: string[] }) => (await api.post<Artifact>(`/notebooks/${notebookId}/studio/generate`, {
      artifactType: tool.id,
      language,
      sourceIds: inputs,
      preferences: {
        responseFormat: tool.id === 'reports' ? responseFormat : 'default',
        explanationStyle,
        detailLevel,
      },
    })).data,
    onSuccess: (result, { inputs }) => {
      const item = { ...result, id: crypto.randomUUID(), createdAt: result.createdAt ?? new Date().toISOString(), selectedSourceCount: inputs.length };
      setArtifacts(previous => [item, ...previous]);
      setActiveId(item.id);
    },
  });
  const artifact = artifacts.find(item => item.id === activeId);
  const disabled = generate.isPending || capabilities.data?.generation === false;

  useEffect(() => {
    if (!visible) {
      settingsDialog.current?.close();
      actionsDialog.current?.close();
    }
  }, [visible]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(artifacts));
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }, [artifacts, storageKey]);

  useEffect(() => {
    if (menu && !actionsDialog.current?.open) actionsDialog.current?.showModal();
  }, [menu]);

  function start(tool: Tool) {
    setSelected(tool);
    setActiveId(undefined);
    setMediaId(undefined);
    if (isMediaTool(tool.id)) generate.reset();
    else generate.mutate({ tool, inputs: sourceIds });
  }

  function openTool(tool: Tool) {
    if (tool.id !== selected?.id) {
      generate.reset();
      setActiveId(undefined);
      setMediaId(undefined);
      setSelected(tool);
    }
    onExpand();
  }

  function exportArtifact(item: Artifact) {
    if (item.data && 'columns' in item.data) {
      const csv = [item.data.columns, ...item.data.rows].map(row => row.map(csvCell).join(',')).join('\r\n');
      downloadFile(csv, 'data-table.csv', 'text/csv;charset=utf-8');
      return;
    }
    downloadFile(item.content, `${item.type}.md`, 'text/markdown;charset=utf-8');
  }

  return <>
    {!visible && <div className="notebook-rail-actions" role="group" aria-label="Studio shortcuts">
      <button className="notebook-rail-button notebook-rail-expand" type="button" aria-label="Expand Studio" title="Expand Studio"
        aria-expanded={false} onClick={onExpand}><PanelRightOpen size={20} aria-hidden="true" /></button>
      {TOOLS.map(tool => <button className="notebook-rail-button" type="button" key={tool.id} aria-label={tool.title}
        title={tool.title} aria-pressed={selected?.id === tool.id} disabled={generate.isPending} onClick={() => openTool(tool)}>
        <tool.Icon size={19} aria-hidden="true" />
      </button>)}
    </div>}
    <NotebookPanelHeader title="Studio" hidden={!visible} onClose={onClose}>
      <button className="work-button studio-settings-trigger" type="button" aria-haspopup="dialog" aria-controls={settingsId}
        onClick={() => settingsDialog.current?.showModal()}><Settings2 size={15} aria-hidden="true" /> Settings</button>
    </NotebookPanelHeader>
    <div className="workspace-panel-content" hidden={!visible}>
      <div className="studio">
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
            {media.isError && <p className="work-error" role="alert">Saved media could not load.</p>}
            {artifacts.length === 0 && !media.data?.length ? <p className="work-muted">Your Studio outputs will appear here.</p> :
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
              })}{artifacts.map(item => {
                const tool = TOOLS.find(entry => entry.id === item.type);
                if (!tool) return null;
                const outputLabel = item.type === 'audio-overview' ? 'Audio script' :
                  item.type === 'video-overview' ? 'Video script' : tool.title;
                return <li key={item.id} data-tool={tool.id}>
                  <button className="studio-history-open" onClick={() => { generate.reset(); setMediaId(undefined); setSelected(tool); setActiveId(item.id); }}>
                    <span className="studio-icon"><tool.Icon size={16} aria-hidden="true" /></span>
                    <span><strong>{item.title}</strong><small>{outputLabel} · <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time></small>
                    <small>{item.selectedSourceCount ? `${item.selectedSourceCount} selected ${item.selectedSourceCount === 1 ? 'source' : 'sources'}` : 'Notebook sources'}</small></span>
                  </button>
                  <button className="work-button work-icon-button" aria-haspopup="dialog" aria-label={`Actions for ${item.title}`} title="Output actions"
                    onClick={() => { setShareError(false); setMenu({ id: item.id, view: 'actions' }); }}><Ellipsis size={16} /></button>
                </li>;
              })}</ul>}
          </section>
        </> : <div className="studio-result">
          <div className="work-actions"><button className="work-button" disabled={generate.isPending} onClick={() => { setSelected(undefined); setActiveId(undefined); setMediaId(undefined); generate.reset(); }}><ChevronLeft size={16} /> {category === 'all' ? 'All tools' : 'Back to tools'}</button><span className="work-muted">{selected.title}</span></div>
          {isMediaTool(selected.id) && !artifact && <StudioMediaTool key={selected.id} type={selected.id} notebookId={notebookId}
            sourceIds={sourceIds} language={language} preferredVoice={speech.voice} capabilities={capabilities.data?.media} item={selectedMedia} visible={visible} onActive={setMediaId} />}
          {generate.isIdle && !artifact && !isMediaTool(selected.id) && <>
            <p className="work-muted">{selected.description}. Adjust your preferences in Settings before generating.</p>
            <div className="work-actions"><button className="work-button work-primary" disabled={disabled} onClick={() => start(selected)}>
              <Sparkles size={15} aria-hidden="true" /> Generate {selected.title.toLowerCase()}
            </button></div>
          </>}
          {generate.isPending && <div className="work-empty" role="status"><Loader2 className="work-spinner" size={23} /><strong>Generating {selected.title.toLowerCase()}…</strong><p>Reviewing your notebook sources.</p></div>}
          {generate.isError && <div className="work-error" role="alert">
            <p>{isAxiosError(generate.error) ? generate.error.response?.data?.error || 'The artifact could not be generated.' : 'The artifact could not be generated.'}</p>
            <button className="work-button work-primary" disabled={disabled} onClick={() => start(selected)}><RefreshCw size={15} /> Retry</button>
          </div>}
          {artifact && !generate.isPending && <div key={artifact.id} className="studio-artifact">
            <h3>{artifact.title}</h3>
            {artifact.type === 'audio-overview' && <AudioPreview notebookId={notebookId} script={artifact.content} provider={capabilities.data?.audioProvider} />}
            <StructuredPreview artifact={artifact} />
          </div>}
        </div>}
      </div>
    </div>
    <dialog ref={actionsDialog} className="work-dialog" aria-labelledby={artifactMenuId} onClose={() => setMenu(undefined)}>
      {menu && menuArtifact && <>
        <header><h2 id={artifactMenuId}>{menu.view === 'rename' ? 'Rename output' : menu.view === 'delete' ? 'Delete output' : 'Output actions'}</h2>
          <button className="work-button work-icon-button" aria-label="Close output actions" onClick={() => actionsDialog.current?.close()}><X size={16} /></button>
        </header>
        {menu.view === 'actions' && <>
          <p className="work-muted">{menuArtifact.title}</p>
          {shareError && <p role="alert" className="work-error">Could not open sharing. You can download the output.</p>}
          <div className="work-actions">
            <button className="work-button" onClick={() => { setTitleDraft(menuArtifact.title); setMenu({ ...menu, view: 'rename' }); }}>Rename</button>
            <button className="work-button" onClick={() => exportArtifact(menuArtifact)}><Download size={15} /> Download</button>
            {typeof navigator.share === 'function' && <button className="work-button" onClick={async () => {
              setShareError(false);
              try {
                await navigator.share({ title: menuArtifact.title, text: menuArtifact.content });
              } catch (error) {
                if (!(error instanceof DOMException && error.name === 'AbortError')) setShareError(true);
              }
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
          setArtifacts(previous => previous.map(item => item.id === menu.id ? { ...item, title: titleDraft.trim() } : item));
          actionsDialog.current?.close();
        }}>
          <label>Title<input ref={element => element?.focus()} required maxLength={200} value={titleDraft} onChange={event => setTitleDraft(event.target.value)} /></label>
          <footer className="work-actions">
            <button className="work-button" type="button" onClick={() => setMenu({ ...menu, view: 'actions' })}>Cancel</button>
            <button className="work-button work-primary" disabled={!titleDraft.trim()}>Save title</button>
          </footer>
        </form>}
        {menu.view === 'delete' && <>
          <p>Delete “{menuArtifact.title}” from this browser’s Studio history?</p>
          <footer className="work-actions">
            <button className="work-button" onClick={() => setMenu({ ...menu, view: 'actions' })}>Cancel</button>
            <button className="work-button work-danger" onClick={() => {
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
          <fieldset disabled={generate.isPending}>
            <legend>Response format</legend>
            {showReportFormat
              ? <label>Report format<select value={responseFormat} onChange={event => setResponseFormat(event.target.value as keyof typeof REPORT_FORMATS)}>
                {Object.entries(REPORT_FORMATS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select></label>
              : <p className="work-muted">{selected?.title} uses its own output format.</p>}
          </fieldset>
          <fieldset disabled={generate.isPending}>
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
          <fieldset disabled={generate.isPending}>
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
              <button className="work-button" type="button" onClick={() => exportArtifact(artifact)}><Download size={15} /> {artifact.type === 'data-table' ? 'Download CSV' : 'Download Markdown'}</button>
              <button className="work-button" type="button" onClick={() => {
                settingsDialog.current?.close();
                onUseInChat(`[Studio · ${selected.title}: ${artifact.title}]\n\n${artifact.content}`);
              }}><Send size={15} /> Use in chat</button>
              <button className="work-button work-primary" type="button" disabled={disabled} onClick={() => {
                settingsDialog.current?.close();
                start(selected);
              }}><RefreshCw size={15} /> Regenerate artifact</button>
            </div>
          </fieldset>}
        </div>
        <footer className="work-actions"><button className="work-button" type="button" onClick={() => settingsDialog.current?.close()}>Done</button></footer>
      </div>
    </dialog>
  </>;
}
