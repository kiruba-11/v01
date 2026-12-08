type Card = { question: string; answer: string };
type Session = { title: string; task: string };
export type StudyQuestion = {
  type: 'multiple-choice' | 'true-false' | 'short-answer';
  prompt: string;
  scenario?: string;
  choiceExplanations?: string[];
  choices?: string[];
  answer: string;
  alternatives?: string[];
  explanation: string;
  hint?: string;
};
export type StudyOutput =
  | { kind: 'flashcards'; title: string; cards: Card[] }
  | { kind: 'questions'; title: string; questions: StudyQuestion[] }
  | { kind: 'revision'; title: string; sessions: Session[] };

export function normalizeStudyAnswer(value: string): string;
export function readStudyOutput(content: string): StudyOutput | undefined;
