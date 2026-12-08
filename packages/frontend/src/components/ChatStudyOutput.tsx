import { useState } from 'react';
import { normalizeStudyAnswer, type StudyOutput } from '../lib/chatStudy';
import MarkdownRenderer from './MarkdownRenderer';
import FlashcardDeck from './FlashcardDeck';
import QuizReview from './QuizReview';

type RenderMarkdown = (text: string) => JSX.Element;

function Revision({ sessions, storageKey, markdown }: {
  sessions: Extract<StudyOutput, { kind: 'revision' }>['sessions']; storageKey: string; markdown: RenderMarkdown;
}) {
  const [completed, setCompleted] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
      return Array.isArray(saved) ? saved.filter(item => typeof item === 'string') : [];
    } catch {
      return [];
    }
  });
  const items = sessions.map((session, index) => ({ ...session, id: index + ':' + session.title + '\n' + session.task }));
  const count = items.filter(session => completed.includes(session.id)).length;
  return <>
    <p className="work-muted" role="status">{count} of {items.length} sessions complete</p>
    {items.map((session, index) => <div key={session.id} className="research-study-card">
      <label className="research-study-choice">
        <input type="checkbox" checked={completed.includes(session.id)} onChange={event => {
          const visible = completed.filter(id => items.some(item => item.id === id));
          const next = event.target.checked ? [...visible, session.id] : visible.filter(id => id !== session.id);
          setCompleted(next);
          try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Progress still applies for this session. */ }
        }} />
        <strong>Session {index + 1} · {session.title}</strong>
      </label>
      {markdown(session.task)}
    </div>)}
  </>;
}

export default function ChatStudyOutput({ output, storageKey, citationCount, onCitation, onTutor, onReport }: {
  output: StudyOutput; storageKey: string; citationCount: number; onCitation: (number: number) => void;
  onTutor?: (prompt: string) => void; onReport?: (text: string) => Promise<void>;
}) {
  function markdown(content: string) {
    return <MarkdownRenderer content={content} citationCount={citationCount} onCitation={onCitation} />;
  }

  return <section className="research-study" aria-label={output.title}>
    <h3>{output.title}</h3>
    {output.kind === 'flashcards' && <FlashcardDeck cards={output.cards} storageKey={`${storageKey}.flashcards`} renderText={markdown} />}
    {output.kind === 'questions' && <QuizReview storageKey={`${storageKey}.quiz`} renderText={markdown}
      onTutor={onTutor} onReport={onReport} questions={output.questions.map(question => {
        const choices = question.type === 'true-false' ? ['True', 'False'] : question.choices;
        return { ...question, choices, correctIndex: choices?.findIndex(choice => normalizeStudyAnswer(choice) === normalizeStudyAnswer(question.answer)) };
      })} />}
    {output.kind === 'revision' && <Revision sessions={output.sessions} storageKey={storageKey} markdown={markdown} />}
  </section>;
}
