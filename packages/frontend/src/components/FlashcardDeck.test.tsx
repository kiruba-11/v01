// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import FlashcardDeck from './FlashcardDeck';
import ChatStudyOutput from './ChatStudyOutput';

const cards = [
  { question: 'How does the inverter work?', answer: 'It converts DC into AC. [1]' },
  { question: 'What generates DC?', answer: 'Solar panels.' },
];

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function click(target: Element | undefined | null) {
  expect(target).toBeTruthy();
  act(() => { target!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
}

function key(target: Element | undefined | null, value: string) {
  expect(target).toBeTruthy();
  act(() => { target!.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })); });
}

function button(name: string) {
  return [...host.querySelectorAll('button')].find(item =>
    item.getAttribute('aria-label') === name || item.textContent?.trim() === name);
}

it('flips from the card surface and resets the face when navigating', () => {
  act(() => root.render(<FlashcardDeck cards={cards} storageKey="test" />));
  expect(button('Previous')?.disabled).toBe(true);
  click(host.querySelector('.flashcard-face-question .flashcard-text'));
  expect(host.querySelector('.flashcard-face-question')?.hasAttribute('inert')).toBe(true);
  expect(host.querySelector('.flashcard-face-answer')?.getAttribute('aria-hidden')).toBe('false');
  key(button('Flip to question'), 'ArrowRight');
  expect(host.textContent).toContain('Card 2 of 2');
  expect(button('Flip to answer')).toBeDefined();
  expect(button('Next')?.disabled).toBe(true);
  key(button('Flip to answer'), 'ArrowLeft');
  expect(host.textContent).toContain('Card 1 of 2');
});

it('preserves the Chat citation callback without flipping the card', () => {
  const onCitation = vi.fn();
  act(() => root.render(<ChatStudyOutput output={{ kind: 'flashcards', title: 'Study deck', cards }}
    storageKey="chat-deck" citationCount={1} onCitation={onCitation} />));
  click(button('Flip to answer'));
  click(button('Open reference 1'));
  expect(onCitation).toHaveBeenCalledWith(1);
  expect(button('Flip to question')).toBeDefined();
});

it('records ratings once per card and restores the selected rating on reopening', () => {
  const deck = <FlashcardDeck cards={cards} storageKey="progress" />;
  act(() => root.render(deck));
  click(button('Don’t know'));
  click(button('Know'));
  expect(host.textContent).toContain('1 of 2 reviewed');
  click(button('Next'));
  click(button('Not sure'));
  expect(host.textContent).toContain('2 of 2 reviewed');
  expect(button('Not sure')?.getAttribute('aria-pressed')).toBe('true');
  expect(JSON.parse(localStorage.getItem('progress') ?? '{}')).toEqual({ 0: 'know', 1: 'unsure' });
  act(() => root.render(null));
  act(() => root.render(deck));
  click(button('Next'));
  expect(button('Not sure')?.getAttribute('aria-pressed')).toBe('true');
  expect(renderToStaticMarkup(deck)).toContain('aria-pressed="true">Know');
});
