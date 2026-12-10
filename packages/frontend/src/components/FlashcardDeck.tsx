import { useStepTransition } from '../hooks/useStepTransition';
import { useRef, useState, type ReactNode, type MouseEvent, type KeyboardEvent } from 'react';
import { ArrowLeft, ArrowRight, RotateCw } from 'lucide-react';
import '../styles/flashcards.css';

export type Flashcard = { question: string; answer: string };
type Rating = 'know' | 'revisit' | 'unsure';

function readRatings(key: string, count: number): Record<number, Rating> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (saved && typeof saved === 'object') {
      return Object.fromEntries(Object.entries(saved).filter(([index, rating]) =>
        /^(0|[1-9]\d*)$/.test(index) && Number(index) < count && (rating === 'know' || rating === 'revisit' || rating === 'unsure')));
    }
  } catch { /* Review remains available when storage is unavailable. */ }
  return {};
}

export default function FlashcardDeck({ cards, storageKey, renderText }: {
  cards: Flashcard[];
  storageKey: string;
  renderText?: (text: string) => ReactNode;
}) {
  const flipButton = useRef<HTMLButtonElement>(null);
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [ratings, setRatings] = useState(() => readRatings(storageKey, cards.length));
  const cardPane = useStepTransition(String(index), index, true, 18);
  const card = cards[index];
  if (!card) return null;

  const reviewed = Object.keys(ratings).length;

  function move(step: number) {
    const next = index + step;
    if (next < 0 || next >= cards.length) return;
    setIndex(next);
    setFlipped(false);
  }

  function flip() { setFlipped(current => !current); }

  function onCardClick(event: MouseEvent<HTMLDivElement>) {
    if (event.target instanceof Element && event.target.closest('a, button, input, summary, select, textarea')) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return;
    flipButton.current?.focus({ preventScroll: true });
    flip();
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest('a, input, textarea, select, [contenteditable], .work-table-scroll')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      move(event.key === 'ArrowLeft' ? -1 : 1);
    }
  }

  function rate(rating: Rating) {
    const next = { ...ratings, [index]: rating };
    setRatings(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Retain this session's ratings. */ }
  }

  function face(side: 'question' | 'answer', hidden: boolean) {
    return <div className={`flashcard-face flashcard-face-${side}`} aria-hidden={hidden}
      ref={element => { element?.toggleAttribute('inert', hidden); }}>
      <span className="flashcard-label">{side}</span>
      <div className="flashcard-scroll"><div className="flashcard-text">{renderText ? renderText(card[side]) : card[side]}</div></div>
    </div>;
  }

  return <section className="flashcard-deck" aria-label="Flashcard review" onKeyDown={onKeyDown}>
    <div className="flashcard-position">
      <span role="status">Card {index + 1} of {cards.length}</span>
      <span role="status">{reviewed} of {cards.length} reviewed</span>
    </div>
    <progress className="flashcard-progress" aria-label="Review progress" value={reviewed} max={cards.length} />
    <div className="flashcard-stage" ref={cardPane} onClick={onCardClick}>
      <div className="flashcard-rotor" key={index} data-flipped={flipped}>
        {face('question', flipped)}
        {face('answer', !flipped)}
      </div>
      <button ref={flipButton} type="button" className="flashcard-flip" onClick={flip} aria-label={flipped ? 'Flip to question' : 'Flip to answer'}>
        <RotateCw size={14} aria-hidden="true" /> Tap to flip
      </button>
    </div>
    <div className="flashcard-controls">
      <div className="flashcard-ratings" role="group" aria-label="Rate this card">
        <button type="button" className="work-button" aria-pressed={ratings[index] === 'revisit'} onClick={() => rate('revisit')}>Don’t know</button>
        <button type="button" className="work-button" aria-pressed={ratings[index] === 'unsure'} onClick={() => rate('unsure')}>Not sure</button>
        <button type="button" className="work-button" aria-pressed={ratings[index] === 'know'} onClick={() => rate('know')}>Know</button>
      </div>
      <div className="flashcard-navigation" role="group" aria-label="Navigate cards">
        <button type="button" className="work-button" disabled={index === 0} onClick={() => move(-1)}><ArrowLeft size={15} aria-hidden="true" /> Previous</button>
        <button type="button" className="work-button" disabled={index === cards.length - 1} onClick={() => move(1)}>Next <ArrowRight size={15} aria-hidden="true" /></button>
      </div>
    </div>
  </section>;
}
