import { useId, useState } from 'react';
import { normalizeStudyAnswer, type StudyOutput, type StudyQuestion } from '../lib/chatStudy';
import MarkdownRenderer from './MarkdownRenderer';

type RenderMarkdown = (text: string) => JSX.Element;

function Flashcards({ cards, markdown }: { cards: Extract<StudyOutput, { kind: 'flashcards' }>['cards']; markdown: RenderMarkdown }) {
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const card = cards[index];

  function move(next: number) {
    setIndex(next);
    setRevealed(false);
  }

  return <div className="research-study-card">
    <small className="work-muted">Card {index + 1} of {cards.length}</small>
    {markdown(card.question)}
    {revealed && markdown(card.answer)}
    <div className="work-actions">
      <button type="button" className="work-button" disabled={index === 0} onClick={() => move(index - 1)}>Previous</button>
      <button type="button" className="work-button" aria-pressed={revealed} onClick={() => setRevealed(value => !value)}>{revealed ? 'Hide answer' : 'Reveal answer'}</button>
      <button type="button" className="work-button" disabled={index === cards.length - 1} onClick={() => move(index + 1)}>Next</button>
    </div>
  </div>;
}

function Questions({ questions, markdown }: { questions: StudyQuestion[]; markdown: RenderMarkdown }) {
  const id = useId();
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [submitted, setSubmitted] = useState(false);

  function correct(question: StudyQuestion, index: number) {
    const answer = normalizeStudyAnswer(answers[index] ?? '');
    return Boolean(answer) && [question.answer, ...(question.alternatives ?? [])].some(option => normalizeStudyAnswer(option) === answer);
  }

  return <>
    {questions.map((question, index) => {
      const choices = question.type === 'true-false' ? ['True', 'False'] : question.choices;
      const inputName = id + '-' + index;
      return <fieldset key={index} className="research-study-card">
        <legend>Question {index + 1}</legend>
        {markdown(question.prompt)}
        {question.hint && !submitted && <details><summary>Show hint</summary>{markdown(question.hint)}</details>}
        {choices ? choices.map((choice, choiceIndex) => <label key={choiceIndex} className="research-study-choice">
          <input type="radio" name={inputName} checked={answers[index] === choice} disabled={submitted}
            onChange={() => setAnswers(current => ({ ...current, [index]: choice }))} />
          {choice}
        </label>) : <input aria-label={'Answer to question ' + (index + 1)} value={answers[index] ?? ''} disabled={submitted}
          onChange={event => setAnswers(current => ({ ...current, [index]: event.target.value }))} />}
        {submitted && <>
          <strong>{correct(question, index) ? 'Correct' : 'Review this answer'}</strong>
          <div>{markdown('**Answer:** ' + question.answer)}{markdown(question.explanation)}</div>
        </>}
      </fieldset>;
    })}
    {submitted ? <div className="work-actions">
      <strong role="status">Score: {questions.filter(correct).length} / {questions.length}</strong>
      <button type="button" className="work-button" onClick={() => { setAnswers({}); setSubmitted(false); }}>Try again</button>
    </div> : <button type="button" className="work-button work-primary"
      disabled={!Object.values(answers).some(answer => answer.trim())} onClick={() => setSubmitted(true)}>Submit answers</button>}
  </>;
}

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

export default function ChatStudyOutput({ output, storageKey, citationCount, onCitation }: {
  output: StudyOutput; storageKey: string; citationCount: number; onCitation: (number: number) => void;
}) {
  function markdown(content: string) {
    return <MarkdownRenderer content={content} citationCount={citationCount} onCitation={onCitation} />;
  }

  return <section className="research-study" aria-label={output.title}>
    <h3>{output.title}</h3>
    {output.kind === 'flashcards' && <Flashcards cards={output.cards} markdown={markdown} />}
    {output.kind === 'questions' && <Questions questions={output.questions} markdown={markdown} />}
    {output.kind === 'revision' && <Revision sessions={output.sessions} storageKey={storageKey} markdown={markdown} />}
  </section>;
}
