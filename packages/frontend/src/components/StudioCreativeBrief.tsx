import { useId, useState, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { ChevronDown, Pencil, RefreshCw, Sparkles } from 'lucide-react';
import api, { apiErrorMessage } from '../lib/api';

export type Brief = { description: string; advanced: string; preferences: Record<string, string> };
type Plan = {
  topic: string; style: string; audience: string; length: string; structure: string[]; content: string; direction: string;
  narration?: string; limitations: string[]; options: Record<string, string | number | boolean>;
};
type Clarification = { status: 'clarify'; question: string; suggestions: string[] };
type Ready = { plan: Plan; token: string; settings?: {
  style: string; duration?: number; count?: number; aspect?: string; speakers?: number; narrationEnabled?: boolean; speed?: number; music?: boolean;
} };
export type SavedCreative = { brief: Brief; plan: Plan };

type Preference = { label: string; options?: string[]; placeholder?: string; count?: boolean };
const preferences: Record<string, { styles?: Preference; fields: Preference[] }> = {
  'video-overview': { fields: [
    { label: 'Visual storytelling', placeholder: 'e.g. Dark cinematic set with glowing diagrams' },
    { label: 'Transition', options: ['Fade', 'Wipe', 'Slide', 'Zoom', 'Match cut'] },
    { label: 'Accent color', placeholder: 'e.g. #48b9df or ocean blue' },
    { label: 'Narration personality', placeholder: 'e.g. An experienced instructor' },
    { label: 'Explanation depth', options: ['Essential concepts', 'Balanced detail', 'Technical deep dive'] },
    { label: 'Subtitle style', options: ['Boxed', 'Minimal', 'High contrast'] },
  ] },
  'audio-overview': { fields: [
    { label: 'Intended audience', placeholder: 'e.g. First-year students' },
    { label: 'Voice personality', placeholder: 'e.g. Warm, curious and conversational' },
  ] },
  'slide-deck': { fields: [
    { label: 'Audience and purpose', placeholder: 'e.g. Architecture review for engineering leads' },
    { label: 'Font', options: ['Sans serif', 'Serif', 'Monospace'] },
    { label: 'Layout', options: ['Visuals on the right', 'Visuals on the left'] },
    { label: 'Illustrations', placeholder: 'e.g. Clean architecture diagrams, with a legend' },
    { label: 'Slide background', placeholder: 'e.g. Midnight navy or #151e33' },
    { label: 'Accent color', placeholder: 'e.g. #48b9df' },
  ] },
  reports: { styles: { label: 'Writing style', options: ['Professional', 'Academic', 'Technical'] }, fields: [
    { label: 'Intended audience' }, { label: 'Length and depth', placeholder: 'e.g. Two pages with implementation detail' },
    { label: 'Report structure', placeholder: 'e.g. Executive summary, comparison table, references' },
  ] },
  'mind-map': { styles: { label: 'Layout', options: ['Tree', 'Columns'] }, fields: [
    { label: 'Branches and relationships', placeholder: 'e.g. Organize by system layer, label dependencies' }, { label: 'Level of detail' },
    { label: 'Accent color' },
  ] },
  flashcards: { styles: { label: 'Difficulty', options: ['Foundational', 'Intermediate', 'Advanced'] }, fields: [
    { label: 'Card count', count: true }, { label: 'Question types and answer detail' },
    { label: 'Learning objectives and topic distribution' },
  ] },
  quiz: { styles: { label: 'Assessment style', options: ['Multiple choice', 'Scenario-based', 'Technical'] }, fields: [
    { label: 'Question count', count: true }, { label: 'Difficulty', options: ['Foundational', 'Intermediate', 'Advanced'] },
    { label: 'Explanations', placeholder: 'e.g. Explain why each distractor is incorrect' },
  ] },
  'data-table': { styles: { label: 'Export format', options: ['CSV', 'TSV', 'JSON'] }, fields: [
    { label: 'Columns' }, { label: 'Grouping and sorting' }, { label: 'Extraction rules' },
    { label: 'Summary and analysis', options: ['Include', 'Omit'] },
  ] },
};

export function useCreativeBrief(notebookId: string, media: boolean, initial?: Brief) {
  const [brief, setBrief] = useState<Brief>(() => initial ?? { description: '', advanced: '', preferences: {} });
  const [review, setReview] = useState(false);
  const [answer, setAnswer] = useState('');
  const preview = useMutation({
    mutationFn: async ({ input, revision }: { input: object; revision?: string }) =>
      (await api.post<Ready | Clarification>(`/notebooks/${notebookId}/studio/${media ? 'media/' : ''}plan`, { ...input, brief, revision })).data,
    onSuccess: () => { setReview(true); setAnswer(''); },
  });
  const plan = review && preview.data && 'plan' in preview.data ? preview.data : undefined;
  const clarification = review && preview.data && 'question' in preview.data ? preview.data : undefined;
  const hasBrief = Boolean(brief.description.trim() || brief.advanced.trim() || Object.values(brief.preferences).some(value => value.trim()));

  function change(next: Brief) {
    setBrief(next);
    setReview(false);
    preview.reset();
  }

  function answerQuestion(value: string) {
    if (!value.trim()) return;
    const addendum = [brief.advanced, value.trim()].filter(Boolean).join('\n');
    change(addendum.length <= 3000
      ? { ...brief, advanced: addendum }
      : { ...brief, preferences: { ...brief.preferences, Clarification: value.trim().slice(0, 400) } });
    setAnswer('');
  }

  return { brief, change, hasBrief, review, setReview, preview, plan, clarification, answer, setAnswer, answerQuestion };
}
type Draft = ReturnType<typeof useCreativeBrief>;

function promptFrom(error: unknown): Clarification | undefined {
  const data = isAxiosError<Partial<Record<keyof Clarification, unknown>>>(error) ? error.response?.data : undefined;
  if (data?.status !== 'clarify' || typeof data.question !== 'string') return;
  const suggestions = Array.isArray(data.suggestions)
    ? data.suggestions.filter((item: unknown): item is string => typeof item === 'string')
    : [];
  return { status: 'clarify', question: data.question, suggestions };
}

export function creativeError(error: unknown) {
  return promptFrom(error) ? '' : apiErrorMessage(error, 'Studio could not complete this request. Try again.');
}

export function CreativeBriefFields({ tool, draft, children }: { tool: string; draft: Draft; children?: ReactNode }) {
  const { brief, change } = draft;
  const config = preferences[tool];
  const styles = config?.styles;
  function setPreference(label: string, value: string) {
    change({ ...brief, preferences: { ...brief.preferences, [label]: value } });
  }
  return <>
    <label className="studio-brief-field">What would you like to create?
      <textarea rows={3} maxLength={4000} value={brief.description} onChange={event => change({ ...brief, description: event.target.value })}
        placeholder="Describe how you want your creation to look, sound, and feel..." />
    </label>
    {styles && <fieldset className="studio-brief-styles">
      <legend>{styles.label}</legend>
      <div className="work-actions">{styles.options?.map(option => <button type="button" className="work-button"
        key={option} aria-pressed={brief.preferences[styles.label] === option}
        onClick={() => setPreference(styles.label, brief.preferences[styles.label] === option ? '' : option)}>{option}</button>)}</div>
    </fieldset>}
    {children}
    <details className="studio-brief-advanced">
      <summary>Advanced customization <ChevronDown size={15} aria-hidden="true" /></summary>
      <div className="studio-config-grid">{config?.fields.map(field => <label key={field.label}>{field.label}
        {field.options
          ? <select value={brief.preferences[field.label] ?? ''} onChange={event => setPreference(field.label, event.target.value)}>
            <option value="">Automatic</option>{field.options.map(option => <option key={option}>{option}</option>)}
          </select>
          : <input type={field.count ? 'number' : 'text'} min={field.count ? 1 : undefined} max={field.count ? 30 : undefined}
            value={brief.preferences[field.label] ?? ''} placeholder={field.placeholder} maxLength={400}
            onChange={event => setPreference(field.label, event.target.value)} />}
      </label>)}</div>
      <label className="studio-brief-field">Additional instructions
        <textarea rows={2} maxLength={3000} value={brief.advanced} onChange={event => change({ ...brief, advanced: event.target.value })}
          placeholder="Add constraints, references to notebook sources, or details to keep or avoid." />
      </label>
    </details>
  </>;
}

export function CreativeClarification({ draft, error, onAnswer }: { draft: Draft; error: unknown; onAnswer: () => void }) {
  const clarification = draft.clarification ?? promptFrom(error);
  const heading = useId();
  if (!clarification) return null;
  function submitAnswer(value: string) {
    draft.answerQuestion(value);
    onAnswer();
  }
  return <section className="studio-brief-plan" aria-labelledby={heading}>
    <h3 id={heading}>Arivu needs one detail</h3>
    <p>{clarification.question}</p>
    {clarification.suggestions.length > 0 && <div className="work-actions">{clarification.suggestions.map((suggestion, index) =>
      <button type="button" key={index} className="work-button" onClick={() => submitAnswer(suggestion)}>{suggestion}</button>)}</div>}
    <label>Your answer<input value={draft.answer} maxLength={400} onChange={event => draft.setAnswer(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (draft.answer.trim()) submitAnswer(draft.answer); } }} /></label>
    <button type="button" className="work-button" disabled={!draft.answer.trim()} onClick={() => submitAnswer(draft.answer)}>Use answer</button>
  </section>;
}

export function CreativePlanPreview({ draft, title }: { draft: Draft; title: string }) {
  const heading = useId();
  if (draft.preview.isPending) return <p className="work-muted" role="status">Planning with your notebook sources…</p>;
  if (!draft.plan) return null;
  const { plan, settings } = draft.plan;
  const resolvedLength = settings?.duration ? `${Math.floor(settings.duration / 60)}m ${settings.duration % 60}s`
    : settings?.count ? `${settings.count} ${title === 'Slide deck' ? 'slides' : 'scenes'}`
      : typeof plan.options.count === 'number' ? `${plan.options.count} ${title === 'Quiz' ? 'questions' : 'cards'}` : '';
  return <section className="studio-brief-plan" aria-labelledby={heading} aria-live="polite">
    <h3 id={heading}>{title} plan</h3>
    <dl>
      <dt>Topic</dt><dd>{plan.topic}</dd>
      <dt>Style</dt><dd>{plan.style}{settings ? <small className="work-muted">Configured style · {settings.style === 'auto' ? 'Auto select' : settings.style.replace(/-/g, ' ')}{settings.aspect ? ` · ${settings.aspect}` : ''}</small> : null}</dd>
      <dt>Audience</dt><dd>{plan.audience}</dd>
      <dt>Length</dt><dd>{resolvedLength || plan.length}</dd>
      {settings?.narrationEnabled === false ? <><dt>Narration</dt><dd>Silent video</dd></> :
        settings?.speakers && <><dt>Narration</dt><dd>{plan.narration}{settings?.speakers ?
          <small className="work-muted">{settings.speakers} {settings.speakers === 1 ? 'speaker' : 'speakers'} · {settings.speed}×{settings.music ? ' · Music' : ''}</small> : null}</dd></>}
    </dl>
    <ol>{plan.structure.map((part, index) => <li key={index}>{part}</li>)}</ol>
    <details><summary>Creative direction</summary>
      <p>{plan.content}</p><p>{plan.direction}</p>
    </details>
    {Object.keys(plan.options).length > 0 && <details><summary>Resolved settings</summary>
      <dl>{Object.entries(plan.options).map(([key, value]) => <div className="studio-plan-option" key={key}>
        <dt>{key.replace(/([A-Z])/g, ' $1')}</dt><dd>{value === true ? 'On' : value === false ? 'Off' : String(value)}</dd>
      </div>)}</dl>
    </details>}
    {plan.limitations.length > 0 && <ul className="work-muted">{plan.limitations.map((limit, index) => <li key={index}>{limit}</li>)}</ul>}
    {draft.hasBrief && <details><summary>Original instructions</summary>
      {draft.brief.description && <p>{draft.brief.description}</p>}
      {Object.entries(draft.brief.preferences).filter(([, value]) => value).map(([key, value]) => <p key={key}>{key} · {value}</p>)}
      {draft.brief.advanced && <p>{draft.brief.advanced}</p>}
    </details>}
  </section>;
}

export function CreativePlanActions({ draft, input, busy }: { draft: Draft; input: object; busy: boolean }) {
  return <>
    {draft.review && <button type="button" className="work-button" disabled={busy} onClick={() => {
      draft.setReview(false);
      draft.preview.reset();
    }}><Pencil size={15} /> Edit instructions</button>}
    <button type="button" className="work-button"
      disabled={busy || draft.preview.isPending} onClick={event => {
        if (!event.currentTarget.form?.reportValidity()) return;
        draft.preview.mutate({ input, revision: draft.plan ? JSON.stringify([draft.plan.plan.style, draft.plan.plan.structure]).slice(0, 1600) : undefined });
      }}>
      {draft.plan ? <RefreshCw size={15} /> : <Sparkles size={15} />}
      {draft.preview.isPending ? 'Planning…' : draft.plan ? 'Regenerate plan' : 'Preview plan'}
    </button>
  </>;
}
