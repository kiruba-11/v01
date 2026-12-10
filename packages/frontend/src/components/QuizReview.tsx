import { useStepTransition } from '../hooks/useStepTransition';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Bookmark, CheckCircle2, MessageSquare, TriangleAlert } from 'lucide-react';
import { normalizeStudyAnswer } from '../lib/chatStudy';
import '../styles/quizReview.css';

export type QuizQuestion = {
  prompt: string;
  scenario?: string;
  choices?: string[];
  correctIndex?: number;
  answer: string;
  alternatives?: string[];
  explanation: string;
  choiceExplanations?: string[];
  hint?: string;
};

type Attempt = { answer?: number | string; submitted?: boolean; guessing?: boolean; marked?: boolean };
type Progress = { index: number; attempts: Record<number, Attempt> };

function isCorrect(question: QuizQuestion, answer: Attempt['answer']) {
  const text = typeof answer === 'number' ? question.choices?.[answer] : answer;
  if (typeof answer === 'number') return answer === question.correctIndex ||
    Boolean(text && question.alternatives?.some(expected => normalizeStudyAnswer(expected) === normalizeStudyAnswer(text)));
  return Boolean(text?.trim()) && [question.answer, ...(question.alternatives ?? [])]
    .some(expected => normalizeStudyAnswer(expected) === normalizeStudyAnswer(text ?? ''));
}

function readProgress(key: string, questions: QuizQuestion[], signature: string): Progress {
  const initial = { index: 0, attempts: {} };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as (Progress & { signature: string }) | null;
    if (saved?.signature !== signature || !saved.attempts) return initial;
    const attempts: Progress['attempts'] = {};
    questions.forEach((question, index) => {
      const value = saved.attempts[index];
      if (!value || typeof value !== 'object') return;
      const answer = value.answer;
      const valid = question.choices
        ? typeof answer === 'number' && Number.isInteger(answer) && answer >= 0 && answer < question.choices.length
        : typeof answer === 'string' && Boolean(answer.trim());
      attempts[index] = { answer: valid ? answer : undefined, submitted: valid && value.submitted === true,
        guessing: value.guessing === true, marked: value.marked === true };
    });
    return { attempts, index: Number.isInteger(saved.index) && questions[saved.index] ? saved.index : 0 };
  } catch { return initial; }
}

function QuestionReport({ context, save }: { context: string; save: (text: string) => Promise<void> }) {
  const [comment, setComment] = useState('');
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  async function report() {
    setStatus('saving');
    try {
      await save(`${context}\n\nIssue: ${comment.trim()}`);
      setStatus('saved');
    } catch { setStatus('error'); }
  }
  return <details className="quiz-report">
    <summary>Report a problem</summary>
    {status === 'saved' ? <p role="status">Problem report saved.</p> : <>
      <label>What is wrong with this question?<textarea rows={2} maxLength={500} value={comment}
        onChange={event => setComment(event.target.value)} /></label>
      <button type="button" className="work-button" disabled={!comment.trim() || status === 'saving'}
        onClick={() => void report()}>{status === 'saving' ? 'Saving…' : 'Submit report'}</button>
      {status === 'error' && <p className="work-error" role="alert">Could not save the report. Try again.</p>}
    </>}
  </details>;
}

export default function QuizReview({ questions, storageKey, renderText, onTutor, onReport }: {
  questions: QuizQuestion[]; storageKey: string; renderText?: (text: string) => ReactNode;
  onTutor?: (prompt: string) => void; onReport?: (text: string) => Promise<void>;
}) {
  // Detect regenerated decks without writing a second copy of the question text to storage.
  let hash = 2166136261;
  for (const char of JSON.stringify(questions)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  const signature = `${questions.length}:${hash}`;
  const [progress, setProgress] = useState(() => readProgress(storageKey, questions, signature));
  const [review, setReview] = useState<{ indices: number[]; position: number }>();
  const [tutorReady, setTutorReady] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify({ ...progress, signature })); } catch { /* Keep the in-memory attempt. */ }
  }, [progress, signature, storageKey]);

  const index = review?.indices[review.position] ?? progress.index;
  const questionPane = useStepTransition(String(index), index, true, 18);
  const question = questions[index];
  if (!question) return null;
  const attempt = progress.attempts[index] ?? {};
  const submitted = Boolean(attempt.submitted);
  const correct = submitted && isCorrect(question, attempt.answer);
  const completed = questions.filter((_, i) => progress.attempts[i]?.submitted).length;
  const score = questions.filter((item, i) => progress.attempts[i]?.submitted && isCorrect(item, progress.attempts[i].answer)).length;
  const missed = questions.flatMap((item, i) => progress.attempts[i]?.submitted && !isCorrect(item, progress.attempts[i].answer) ? [i] : []);
  const marked = questions.flatMap((_, i) => progress.attempts[i]?.marked ? [i] : []);
  const position = review?.position ?? index;
  const total = review?.indices.length ?? questions.length;
  const render = renderText ?? ((value: string) => <p>{value}</p>);
  const chosen = typeof attempt.answer === 'number' ? question.choices?.[attempt.answer] : attempt.answer;
  const context = [question.scenario && `Scenario: ${question.scenario}`, `Question: ${question.prompt}`].filter(Boolean).join('\n');
  const feedbackContext = [context, chosen && `My answer: ${chosen}`,
    submitted && `Correct answer: ${question.answer}\nQuiz explanation: ${question.explanation}`].filter(Boolean).join('\n');
  const choiceReason = !correct && typeof attempt.answer === 'number' ? question.choiceExplanations?.[attempt.answer] : undefined;
  const canSubmit = typeof attempt.answer === 'number' || Boolean(attempt.answer?.trim());

  function update(change: Attempt) {
    setProgress(current => ({ ...current, attempts: { ...current.attempts, [index]: { ...current.attempts[index], ...change } } }));
  }
  function move(next: number) {
    if (next < 0 || next >= total) return;
    if (review) setReview({ ...review, position: next });
    else setProgress(current => ({ ...current, index: next }));
    setTutorReady(false);
    heading.current?.focus();
  }
  function tutor(request: string) {
    onTutor?.(`${request}\n\n${feedbackContext}\n\nUse the notebook sources where relevant and point out any evidence gaps.`);
    setTutorReady(true);
  }

  return <section className="quiz-review" aria-label="Quiz review">
    <header className="quiz-progress">
      <h3 ref={heading} tabIndex={-1}>{review ? `Review ${position + 1} of ${total}` : `Question ${index + 1} of ${total}`}</h3>
      <span role="status">{completed} of {questions.length} answered{completed > 0 && ` · ${score} correct`}</span>
    </header>
    <progress aria-label="Quiz progress" max={questions.length} value={completed} />
    <div className="quiz-question" ref={questionPane} key={index}>
      {question.scenario && <aside className="quiz-scenario"><strong>Apply it</strong>{render(question.scenario)}</aside>}
      <div className="quiz-prompt" id={`${id}-prompt`}>{render(question.prompt)}</div>
      {question.hint && !submitted && <details><summary>Show hint</summary>{render(question.hint)}</details>}
      <fieldset className="quiz-answers" disabled={submitted} aria-labelledby={`${id}-prompt`}>
        {question.choices ? question.choices.map((choice, choiceIndex) => {
          const selected = attempt.answer === choiceIndex;
          const state = submitted ? isCorrect(question, choiceIndex) ? 'correct' : selected ? 'wrong' : undefined : selected ? 'selected' : undefined;
          return <label key={choiceIndex} className="quiz-option" data-state={state}>
            <input type="radio" name={`${id}-answer`} checked={selected} onChange={() => update({ answer: choiceIndex })} />
            <span className="quiz-letter" aria-hidden="true">{String.fromCharCode(65 + choiceIndex)}</span>
            <span>{choice}</span>
            {state === 'correct' && <span className="quiz-option-result">Correct answer</span>}
            {state === 'wrong' && <span className="quiz-option-result">Your answer</span>}
          </label>;
        }) : <label className="quiz-short-answer">Your answer<input value={typeof attempt.answer === 'string' ? attempt.answer : ''}
          onChange={event => update({ answer: event.target.value })} /></label>}
      </fieldset>
      <div className="quiz-actions">
        {!submitted && <label className="quiz-guess"><input type="checkbox" checked={Boolean(attempt.guessing)}
          onChange={event => update({ guessing: event.target.checked })} /> I’m guessing</label>}
        <button type="button" className="work-button" aria-pressed={Boolean(attempt.marked)}
          onClick={() => update({ marked: !attempt.marked })}><Bookmark size={15} /> Review later</button>
        {!submitted && <button type="button" className="work-button work-primary" disabled={!canSubmit}
          onClick={() => update({ submitted: true })}>Check answer</button>}
      </div>
      {submitted && <div className="quiz-feedback" data-result={correct ? 'correct' : attempt.guessing ? 'guess' : 'wrong'}>
        <strong role="status">{correct ? <CheckCircle2 size={17} /> : <TriangleAlert size={17} />}
          {correct ? 'Correct' : attempt.guessing ? 'Incorrect' : 'Confident miss'}</strong>
        <div className="quiz-correct"><strong>Correct answer</strong>{render(question.answer)}</div>
        {choiceReason && <div><strong>Why your choice was incorrect</strong>{render(choiceReason)}</div>}
        <div><strong>Explanation</strong>{render(question.explanation)}</div>
      </div>}
      {onTutor && <div className="quiz-actions quiz-tutor" role="group" aria-label="Tutor actions">
        <button type="button" className="work-button" onClick={() => tutor(submitted
          ? 'Help me understand the reasoning behind this quiz question.' : 'Give me a hint for this quiz question without revealing the answer.')}>
          <MessageSquare size={15} /> Ask the tutor</button>
        {submitted && <>
          {!correct && <button type="button" className="work-button" onClick={() => tutor('Why is my answer wrong? Contrast it with the correct answer.')}>Why is my answer wrong?</button>}
          <button type="button" className="work-button" onClick={() => tutor('Explain the answer in a different way.')}>Explain it differently</button>
          <button type="button" className="work-button" onClick={() => tutor('Give me a practical example of the concept tested here.')}>Give me an example</button>
        </>}
        {tutorReady && <small role="status">Tutor prompt added to Chat.</small>}
      </div>}
      {onReport && <QuestionReport context={context} save={onReport} />}
    </div>
    <footer className="quiz-footer">
      <div className="quiz-actions">
        <button type="button" className="work-button" disabled={position === 0} onClick={() => move(position - 1)}><ArrowLeft size={15} /> Previous</button>
        <button type="button" className="work-button quiz-next" disabled={position + 1 === total} onClick={() => move(position + 1)}>Next question <ArrowRight size={16} /></button>
      </div>
      <div className="quiz-actions">
        {review ? <button type="button" className="work-button" onClick={() => { setReview(undefined); setTutorReady(false); }}>Back to quiz</button> : <>
          {missed.length > 0 && <button type="button" className="work-button" onClick={() => { setReview({ indices: missed, position: 0 }); setTutorReady(false); }}>Review missed ({missed.length})</button>}
          {marked.length > 0 && <button type="button" className="work-button" onClick={() => { setReview({ indices: marked, position: 0 }); setTutorReady(false); }}>Review marked ({marked.length})</button>}
          {completed === questions.length && <button type="button" className="work-button" onClick={() => { setProgress({ index: 0, attempts: {} }); setTutorReady(false); }}>Try again</button>}
        </>}
      </div>
    </footer>
  </section>;
}
