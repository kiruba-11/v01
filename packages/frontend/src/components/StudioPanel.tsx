import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { AudioLines, BookOpen, Brain, ChartNoAxesColumn, ChevronLeft, CircleHelp, Clapperboard, Download, FileText, Layers, LayoutGrid, Loader2, Presentation, RefreshCw, Send, Sparkles, Table2 } from 'lucide-react';
import api from '../lib/api';
import { downloadFile } from '../lib/download';
import MarkdownRenderer from './MarkdownRenderer';

const TOOLS = [
  { id: 'audio-overview', category: 'create', title: 'Audio overview', description: 'Discussion script and optional narration', Icon: AudioLines },
  { id: 'slide-deck', category: 'create', title: 'Slide deck', description: 'Slide outlines and presenter notes', Icon: Presentation },
  { id: 'video-overview', category: 'create', title: 'Video overview', description: 'Storyboard, narration, and captions', Icon: Clapperboard },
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
type Tool = typeof TOOLS[number];
type Card = { question: string; answer: string };
type Question = { question: string; choices: string[]; correctIndex: number; explanation: string };
type Table = { columns: string[]; rows: string[][] };
type Slide = { title: string; bullets: string[]; notes: string };
type Scene = { title: string; visual: string; narration: string; caption: string };
type MindMap = { root: string; branches: { label: string; children: string[] }[] };
type Infographic = { headline: string; panels: { label: string; highlight: string; context: string }[] };
type Artifact = { title: string; type: Tool['id']; language: string; content: string; data?: { cards: Card[] } | { questions: Question[] } | Table | { slides: Slide[] } | { scenes: Scene[] } | MindMap | Infographic };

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
    <button className="work-button" disabled={pending} onClick={() => queue.mutate()}><AudioLines size={16} /> {pending ? 'Preparing audio…' : failed || queue.isError ? 'Retry narration' : 'Generate narration'}</button>
  </div>;
}

function csvCell(value: string) {
  const safe = /^[\s\uFEFF]*[=+@-]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export default function StudioPanel({ notebookId, sourceIds, onUseInChat }: { notebookId: string; sourceIds: string[]; onUseInChat: (text: string) => void }) {
  const [selected, setSelected] = useState<Tool>();
  const [category, setCategory] = useState<typeof CATEGORIES[number]['id']>('all');
  const [language, setLanguage] = useState('English');
  const [artifactVersion, setArtifactVersion] = useState(0);
  const capabilities = useQuery({
    queryKey: ['studio-capabilities', notebookId],
    queryFn: async ({ signal }) => (await api.get<{ generation: boolean; audioProvider: string | null }>(`/notebooks/${notebookId}/studio/capabilities`, { signal })).data,
    staleTime: 30_000,
  });
  const generate = useMutation({
    mutationFn: async (tool: Tool) => (await api.post<Artifact>(`/notebooks/${notebookId}/studio/generate`, { artifactType: tool.id, language, sourceIds })).data,
    onSuccess: () => setArtifactVersion(current => current + 1),
  });
  const artifact = generate.data;
  const disabled = generate.isPending || capabilities.data?.generation === false;

  function start(tool: Tool) {
    setSelected(tool);
    generate.mutate(tool);
  }

  function exportArtifact(item: Artifact) {
    if (item.data && 'columns' in item.data) {
      const csv = [item.data.columns, ...item.data.rows].map(row => row.map(csvCell).join(',')).join('\r\n');
      downloadFile(csv, 'data-table.csv', 'text/csv;charset=utf-8');
      return;
    }
    downloadFile(item.content, `${item.type}.md`, 'text/markdown;charset=utf-8');
  }

  return <div className="studio">
    {sourceIds.length > 0 && <p className="work-muted">Using {sourceIds.length} selected {sourceIds.length === 1 ? 'source' : 'sources'}.</p>}
    <label className="studio-language">Output language<select value={language} disabled={generate.isPending} onChange={event => setLanguage(event.target.value)}>{LANGUAGES.map(item => <option key={item}>{item}</option>)}</select></label>
    {capabilities.data?.generation === false && <p className="work-error" role="status">Studio needs a configured chat provider. Check the reported configuration in Settings.</p>}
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
          <button type="button" className="studio-tool" key={tool.id} disabled={disabled} onClick={() => start(tool)}>
            <span className="studio-icon"><tool.Icon size={18} aria-hidden="true" /></span><span><strong>{tool.title}</strong><small>{tool.description}</small></span>
          </button>
        ))}
      </div>
    </> : <div className="studio-result">
      <div className="work-actions"><button className="work-button" disabled={generate.isPending} onClick={() => { setSelected(undefined); generate.reset(); }}><ChevronLeft size={16} /> {category === 'all' ? 'All tools' : 'Back to tools'}</button><span className="work-muted">{selected.title}</span></div>
      {generate.isPending && <div className="work-empty" role="status"><Loader2 className="work-spinner" size={23} /><strong>Generating {selected.title.toLowerCase()}…</strong><p>Reviewing your notebook sources.</p></div>}
      {generate.isError && <div className="work-error" role="alert">
        <p>{isAxiosError(generate.error) ? generate.error.response?.data?.error || 'The artifact could not be generated.' : 'The artifact could not be generated.'}</p>
        <button className="work-button" disabled={disabled} onClick={() => start(selected)}><RefreshCw size={15} /> Retry</button>
      </div>}
      {artifact && !generate.isPending && <div key={artifactVersion} className="studio-artifact">
        <h3>{artifact.title}</h3>
        <div className="work-actions">
          <button className="work-button" onClick={() => exportArtifact(artifact)}><Download size={15} /> {artifact.type === 'data-table' ? 'CSV' : 'Markdown'}</button>
          <button className="work-button" onClick={() => onUseInChat(`[Studio · ${selected.title}: ${artifact.title}]\n\n${artifact.content}`)}><Send size={15} /> Use in chat</button>
          <button className="work-button work-icon-button" title="Regenerate artifact" aria-label="Regenerate artifact" disabled={disabled} onClick={() => start(selected)}><RefreshCw size={15} /></button>
        </div>
        {artifact.type === 'audio-overview' && <AudioPreview notebookId={notebookId} script={artifact.content} provider={capabilities.data?.audioProvider} />}
        <StructuredPreview artifact={artifact} />
      </div>}
    </div>}
  </div>;
}
