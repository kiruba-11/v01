// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import QuizReview, { type QuizQuestion } from './QuizReview';

const questions: QuizQuestion[] = [
  { prompt: 'What does an inverter output?', scenario: 'A solar installation uses an inverter.',
    choices: ['Direct current', 'Alternating current'], correctIndex: 1, answer: 'Alternating current',
    explanation: 'An inverter converts DC from the panels into AC.',
    choiceExplanations: ['DC is the input to the inverter.', 'AC is the output.'] },
  { prompt: 'Which system converts DC into AC?', choices: ['An inverter', 'A battery'], correctIndex: 0,
    answer: 'An inverter', explanation: 'The inverter converts current. A battery stores energy.' },
];
let node: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  node = document.createElement('div');
  document.body.append(node);
  root = createRoot(node);
});
afterEach(() => {
  act(() => root.unmount());
  node.remove();
  vi.unstubAllGlobals();
});

function button(label: string) {
  const element = Array.from(node.querySelectorAll('button')).find(item => item.textContent?.trim() === label);
  expect(element).toBeDefined();
  click(element);
}
function click(element?: Element | null) {
  expect(element).toBeTruthy();
  act(() => { element!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
}
function choose(index: number) {
  click(node.querySelectorAll('input[type="radio"]')[index]);
}

it('reveals contextual feedback only after submitting and routes the exact answer to the tutor', () => {
  const tutor = vi.fn();
  act(() => root.render(<QuizReview questions={questions} storageKey="quiz" onTutor={tutor} />));
  expect(node.textContent).toContain('A solar installation uses an inverter.');
  choose(0);
  expect(node.querySelector('[data-state="selected"]')).toBeTruthy();
  expect(node.querySelector('[data-state="correct"]')).toBeNull();
  expect(node.textContent).not.toContain('DC is the input');
  button('Check answer');
  expect(node.textContent).toContain('Confident miss');
  expect(node.textContent).toContain('DC is the input to the inverter.');
  expect(node.querySelector('[data-state="wrong"]')).toBeTruthy();
  expect(node.querySelector('[data-state="correct"]')).toBeTruthy();
  button('Why is my answer wrong?');
  expect(tutor).toHaveBeenCalledWith(expect.stringContaining('My answer: Direct current'));
  expect(tutor).toHaveBeenCalledWith(expect.stringContaining('Correct answer: Alternating current'));
});

it('grades a correct answer, resumes the current question, and reviews missed or marked questions', () => {
  const quiz = <QuizReview questions={questions} storageKey="quiz" />;
  act(() => root.render(quiz));
  click(node.querySelector('input[type="checkbox"]'));
  choose(0);
  button('Review later');
  button('Check answer');
  expect(node.querySelector('[data-result="guess"]')).toBeTruthy();
  button('Next question');
  choose(0);
  button('Check answer');
  expect(node.querySelector('[data-result="correct"]')).toBeTruthy();
  act(() => root.render(null));
  act(() => root.render(quiz));
  expect(node.textContent).toContain('Question 2 of 2');
  expect(node.textContent).toContain('2 of 2 answered · 1 correct');
  button('Review missed (1)');
  expect(node.textContent).toContain('What does an inverter output?');
  expect(node.textContent).toContain('Review 1 of 1');
  button('Back to quiz');
  expect(node.textContent).toContain('Question 2 of 2');
  button('Review marked (1)');
  expect(node.textContent).toContain('What does an inverter output?');
});
