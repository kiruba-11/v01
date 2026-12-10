import { useStepTransition } from '../hooks/useStepTransition';
import { memo, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { BookOpen, Download, FileText, List, RotateCcw, Sparkles, ThumbsDown, ThumbsUp } from 'lucide-react';
import { reportTemplates, type ReportComponent, type ReportData, type ReportSettings, type ReportTemplate, type StudioReference } from '../../../shared/studioReports.js';
import { labelLines } from '../lib/studioMap';
import { downloadFile } from '../lib/download';
import MarkdownRenderer from './MarkdownRenderer';
import { StudioKnowledgeDialog } from './StudioKnowledgeDialog';

export const defaultReportSettings: ReportSettings = {
  format: 'interactive', template: 'briefing', topic: '', depth: 'balanced', ...templateFields('briefing'),
};

function templateFields(template: ReportTemplate) {
  const { structure, style, tone } = reportTemplates[template];
  return { structure, style, tone };
}

export function StudioKnowledgeSetup({ type, initial, topic: initialTopic, busy, status, error, onClose, onSubmit }: {
  type: 'mind-map' | 'reports'; initial?: ReportSettings; topic?: string; busy: boolean; status?: string; error?: string;
  onClose: () => void; onSubmit: (configuration: ReportSettings | string) => void;
}) {
  const [settings, setSettings] = useState(initial ?? defaultReportSettings);
  const [topic, setTopic] = useState(initialTopic ?? '');
  const setupPane = useStepTransition(busy ? 'generating' : 'configure', busy ? 1 : 0);
  function change<K extends keyof ReportSettings>(name: K, value: ReportSettings[K]) {
    setSettings(previous => ({ ...previous, [name]: value }));
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    onSubmit(type === 'reports' ? settings : topic);
  }
  return <StudioKnowledgeDialog title={type === 'reports' ? 'Create report' : 'Generate mind map'} onClose={onClose} busy={busy}
    className={type === 'reports' ? 'knowledge-setup-dialog' : ''}>
    <form onSubmit={submit}>
      <div className="knowledge-setup-body" ref={setupPane}>
        {type === 'reports' && <>
          <fieldset className="knowledge-choices" disabled={busy}><legend>Format</legend>
            {([
              ['interactive', BookOpen, 'Interactive', 'A guided report with diagrams, expandable explanations, and learning activities where relevant.'],
              ['document', FileText, 'Document', 'A structured, text-focused report with headings, references, and a table of contents.'],
            ] as const).map(([format, Icon, label, description]) => <label key={format} className="knowledge-choice">
              <input type="radio" name="report-format" value={format} checked={settings.format === format} onChange={() => change('format', format)} />
              <span><Icon size={19} /><strong>{label}</strong><small>{description}</small></span>
            </label>)}
          </fieldset>
          <fieldset className="knowledge-choices knowledge-templates" disabled={busy}><legend>Template</legend>
            {(Object.keys(reportTemplates) as ReportTemplate[]).map(template => <label key={template} className="knowledge-choice">
              <input type="radio" name="report-template" value={template} checked={settings.template === template}
                onChange={() => setSettings(previous => ({ ...previous, template, ...templateFields(template) }))} />
              <span><strong>{reportTemplates[template].name}</strong><small>{reportTemplates[template].description}</small></span>
            </label>)}
          </fieldset>
        </>}
        <fieldset className="knowledge-settings" disabled={busy}>
          {type === 'reports' && <legend>Configure report</legend>}
          <label>Focus <input value={type === 'reports' ? settings.topic : topic} maxLength={500} placeholder="Optional topic or question"
            onChange={event => type === 'reports' ? change('topic', event.target.value) : setTopic(event.target.value)} /></label>
          {type === 'reports' && <>
            <label>Structure<textarea rows={3} required maxLength={2000} value={settings.structure} onChange={event => change('structure', event.target.value)} /></label>
            <div className="knowledge-settings-grid">
              <label>Writing style<input required maxLength={150} value={settings.style} onChange={event => change('style', event.target.value)} /></label>
              <label>Tone<input required maxLength={150} value={settings.tone} onChange={event => change('tone', event.target.value)} /></label>
              <label>Depth<select value={settings.depth} onChange={event => change('depth', event.target.value as ReportSettings['depth'])}>
                <option value="concise">Concise</option><option value="balanced">Balanced</option><option value="detailed">Detailed</option>
              </select></label>
            </div>
          </>}
        </fieldset>
      </div>
      <footer className="knowledge-setup-footer work-actions">
        {status && <span role="status">{status}</span>}
        {error && <span className="work-error" role="alert">{error}</span>}
        <button className="work-button work-primary" disabled={busy}><Sparkles size={16} /> {busy ? 'Generating…' : error ? 'Retry generation' : type === 'reports' ? 'Create report' : 'Generate mind map'}</button>
      </footer>
    </form>
  </StudioKnowledgeDialog>;
}

function Diagram({ item }: { item: Extract<ReportComponent, { kind: 'diagram' }> }) {
  const [active, setActive] = useState<number>();
  const marker = useId();
  const levels = item.nodes.map(() => 0);
  for (let index = 0; index < item.nodes.length; index++) {
    for (const edge of item.edges) {
      if (edge.from < edge.to) levels[edge.to] = Math.min(3, Math.max(levels[edge.to], levels[edge.from] + 1));
    }
  }
  const columns = Math.max(...levels) + 1;
  const rows = Array<number>(columns).fill(0);
  const points = levels.map(level => ({ x: 12 + level * 176, y: 12 + rows[level]++ * 72 }));
  const edges = item.edges.filter(edge => active === undefined || edge.from === active || edge.to === active);
  const toggle = (index: number) => setActive(active === index ? undefined : index);
  return <div className="knowledge-diagram">
    <div className="knowledge-diagram-scroll"><svg className="knowledge-diagram-graph"
      viewBox={`0 0 ${columns * 176 - 12} ${Math.max(...rows) * 72}`} aria-label={item.title}>
      <defs><marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 0 L 10 5 L 0 10 Z" />
      </marker></defs>
      {edges.map((edge, index) => {
        const start = points[edge.from], end = points[edge.to];
        const same = start.x === end.x;
        const x = same || start.x < end.x ? start.x + 140 : start.x;
        const target = same || start.x > end.x ? end.x + 140 : end.x;
        const middle = same ? x + 15 : (x + target) / 2;
        return <path key={index} d={`M ${x} ${start.y + 25} C ${middle} ${start.y + 25}, ${middle} ${end.y + 25}, ${target} ${end.y + 25}`}
          markerEnd={`url(#${marker})`} />;
      })}
      {item.nodes.map((name, index) => {
        const { x, y } = points[index];
        const lines = labelLines(name);
        return <g key={index} role="button" tabIndex={0} aria-label={name} aria-pressed={active === index} transform={`translate(${x} ${y})`}
          onClick={() => toggle(index)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(index); } }}>
          <rect width="140" height="50" rx="8" /><text textAnchor="middle">{lines.map((line, i) =>
            <tspan key={i} x="70" y={29 + (i - (lines.length - 1) / 2) * 13}>{line}</tspan>)}</text>
        </g>;
      })}
    </svg></div>
    <ul aria-live="polite">{edges.map((edge, index) => <li key={index}><strong>{item.nodes[edge.from]}</strong> <span aria-label="leads to">→</span> <strong>{item.nodes[edge.to]}</strong>{edge.label && <span> · {edge.label}</span>}</li>)}</ul>
  </div>;
}

function InteractiveComponent({ item, onCitation }: { item: ReportComponent; onCitation: (number: number) => void }) {
  if (item.kind === 'explanation' || item.kind === 'check') return <details className="knowledge-report-block">
    <summary>{item.title}</summary><MarkdownRenderer content={item.text} />
    {item.kind === 'check' && <details><summary>Reveal answer</summary><MarkdownRenderer content={item.answer} /></details>}
  </details>;
  return <section className="knowledge-report-block">
    <h3>{item.title}</h3>
    {item.kind === 'callout' && <MarkdownRenderer content={item.text} />}
    {item.kind === 'diagram' && <Diagram item={item} />}
    {item.kind === 'chart' && <ul className="knowledge-chart">{item.points.map((point, index) => {
      const extent = Math.max(1, ...item.points.map(value => Math.abs(value.value)));
      return <li key={index}><span>{point.label}</span><div className="knowledge-chart-track" aria-hidden="true">
        <div style={{ width: `${Math.abs(point.value) / extent * 50}%`, ...(point.value < 0 ? { right: '50%' } : { left: '50%' }) }} />
      </div><strong>{point.value.toLocaleString()}</strong><button type="button" className="work-citation"
        aria-label={`Open reference ${point.ref}`} onClick={() => onCitation(point.ref)}>[{point.ref}]</button></li>;
    })}</ul>}
  </section>;
}

const ReadingSection = memo(function ReadingSection({ section, index, id, references, onCitation }: {
  section: ReportData['sections'][number]; index: number; id: string; references: StudioReference[]; onCitation: (number: number) => void;
}) {
  return <section className="knowledge-reading-section" data-section={index} id={id} tabIndex={-1} aria-labelledby={`${id}-heading`}>
    <h2 id={`${id}-heading`}>{section.title}</h2>
    <MarkdownRenderer content={section.body} citationCount={references.length} onCitation={onCitation} />
    {section.components.map((item, componentIndex) => <InteractiveComponent key={componentIndex} item={item} onCitation={onCitation} />)}
    {!!section.refs.length && <div className="knowledge-reference-bar" aria-label="Section references">
      {[...new Set(section.refs)].map(ref => references[ref - 1] && <button className="work-citation" key={ref}
        onClick={() => onCitation(ref)}>[{ref}] {references[ref - 1].name}</button>)}
    </div>}
  </section>;
});

function legacySections(content: string): ReportData['sections'] {
  const sections: ReportData['sections'] = [];
  let fence: string | undefined;
  for (const line of content.split('\n')) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (marker && !fence) fence = marker;
    else if (marker && fence && marker.startsWith(fence)) fence = undefined;
    const heading = !fence && line.match(/^#{1,2} (.+)$/);
    if (heading) sections.push({ title: heading[1], body: '', refs: [], components: [] });
    else {
      if (!sections.length && !line.trim()) continue;
      if (!sections.length) sections.push({ title: 'Overview', body: '', refs: [], components: [] });
      sections[sections.length - 1].body += line + '\n';
    }
  }
  return sections;
}

export function StudioReportReader({ title, content, data, references, feedback, busy, error, onFeedback, onClose, onRegenerate, onOpenSource }: {
  title: string; content: string; data?: ReportData; references: StudioReference[]; feedback?: 'good' | 'bad'; busy?: boolean; error?: string;
  onFeedback?: (feedback: 'good' | 'bad') => void; onOpenSource?: (id: string) => void; onClose: () => void; onRegenerate: () => void;
}) {
  const id = useId();
  const report = useRef<HTMLDivElement>(null);
  const [navigation, setNavigation] = useState(() => !window.matchMedia('(max-width: 680px)').matches);
  const [active, setActive] = useState(0);
  const [citation, setCitation] = useState<number>();
  const [legacy] = useState(() => data ? [] : legacySections(content));
  const sections = data?.sections ?? legacy;
  useEffect(() => {
    const query = window.matchMedia('(max-width: 680px)');
    const resize = (event: MediaQueryListEvent) => setNavigation(!event.matches);
    query.addEventListener('change', resize);
    return () => query.removeEventListener('change', resize);
  }, []);
  useEffect(() => {
    const element = report.current;
    if (!element) return;
    const scroller = element;
    const targets = Array.from(scroller.querySelectorAll<HTMLElement>('[data-section]'));
    let frame = 0;
    function update() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const top = scroller.getBoundingClientRect().top + 95;
        let current = 0;
        for (const [index, target] of targets.entries()) {
          if (target.getBoundingClientRect().top > top) break;
          current = index;
        }
        if (scroller.scrollTop > 0 && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 2) current = targets.length - 1;
        setActive(current);
      });
    }
    scroller.addEventListener('scroll', update, { passive: true });
    update();
    return () => { cancelAnimationFrame(frame); scroller.removeEventListener('scroll', update); };
  }, [sections]);

  function jump(index: number) {
    const section = document.getElementById(`${id}-${index}`);
    section?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    section?.focus({ preventScroll: true });
    setActive(index);
    if (window.matchMedia('(max-width: 680px)').matches) setNavigation(false);
  }

  return <StudioKnowledgeDialog title={title} onClose={onClose} className="knowledge-reader-dialog" actions={<>
    <button className="work-button" aria-expanded={navigation} aria-controls={`${id}-toc`} onClick={() => setNavigation(value => !value)}><List size={16} /> Contents</button>
    <button className="work-button" onClick={() => downloadFile(content, 'report.md', 'text/markdown;charset=utf-8')}><Download size={16} /> Markdown</button>
    <button className="work-button" onClick={onRegenerate}><RotateCcw size={16} /> Regenerate</button>
  </>}>
    <div className="knowledge-reader-layout">
      <nav className="knowledge-toc" id={`${id}-toc`} aria-label="Table of contents" hidden={!navigation}>
        <ol>{sections.map((section, index) => <li key={index}><button type="button" onClick={() => jump(index)}
          aria-current={active === index ? 'location' : undefined}>{section.title}</button></li>)}</ol>
      </nav>
      <div className="knowledge-reader-scroll" ref={report}>
        <article>{sections.map((section, index) => <ReadingSection key={index} id={`${id}-${index}`} index={index}
          section={section} references={references} onCitation={setCitation} />)}</article>
        {onFeedback && <footer className="knowledge-report-feedback work-actions" role="group" aria-label="Report feedback">
          <button className="work-button" disabled={busy} aria-pressed={feedback === 'good'} onClick={() => onFeedback('good')}><ThumbsUp size={16} /> Good report</button>
          <button className="work-button" disabled={busy} aria-pressed={feedback === 'bad'} onClick={() => onFeedback('bad')}><ThumbsDown size={16} /> Bad report</button>
          {error && <p role="alert" className="work-error">{error}</p>}
        </footer>}
      </div>
      {citation !== undefined && references[citation - 1] && <aside className="knowledge-reader-reference" aria-label="Reference" aria-live="polite">
        <div className="work-actions"><strong>[{citation}] {references[citation - 1].name}</strong>
          <button className="work-button" onClick={() => setCitation(undefined)}>Close source</button></div>
        <p>{references[citation - 1].excerpt}</p>
        {onOpenSource && <button className="work-button" onClick={() => onOpenSource(references[citation - 1].sourceId)}>Open notebook source</button>}
      </aside>}
    </div>
  </StudioKnowledgeDialog>;
}
