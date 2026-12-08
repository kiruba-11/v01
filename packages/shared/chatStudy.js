function record(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' && Boolean(value.trim());
}

function texts(value) {
  return Array.isArray(value) && value.every(text);
}

export function normalizeStudyAnswer(value) {
  return value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ').replace(/[.!?]+$/, '');
}

function isQuestion(value) {
  if (!record(value) || !text(value.prompt) || !text(value.answer) || !text(value.explanation)) return false;
  if ((value.scenario !== undefined && !text(value.scenario)) ||
    (value.choiceExplanations !== undefined && (!texts(value.choiceExplanations) || value.choiceExplanations.length !== (value.type === 'true-false' ? 2 : value.choices?.length))) ||
    (value.hint !== undefined && typeof value.hint !== 'string') ||
    (value.alternatives !== undefined && !texts(value.alternatives))) return false;
  const answer = normalizeStudyAnswer(value.answer);
  if (value.type === 'multiple-choice') {
    return texts(value.choices) && value.choices.length >= 2 &&
      value.choices.some(choice => normalizeStudyAnswer(choice) === answer);
  }
  if (value.type === 'true-false') return answer === 'true' || answer === 'false';
  return value.type === 'short-answer';
}

export function readStudyOutput(content) {
  const candidate = content.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  if (!candidate.startsWith('{')) return;
  try {
    const data = JSON.parse(candidate);
    if (!record(data) || !text(data.title)) return;
    const { title } = data;
    if (data.kind === 'flashcards' && Array.isArray(data.cards)) {
      const cards = data.cards.filter(card => record(card) && text(card.question) && text(card.answer));
      if (cards.length) return { kind: 'flashcards', title, cards };
    }
    if (data.kind === 'questions' && Array.isArray(data.questions)) {
      const questions = data.questions.filter(isQuestion);
      if (questions.length) return { kind: 'questions', title, questions };
    }
    if (data.kind === 'revision' && Array.isArray(data.sessions)) {
      const sessions = data.sessions.filter(session => record(session) && text(session.title) && text(session.task));
      if (sessions.length) return { kind: 'revision', title, sessions };
    }
  } catch {
    // Ordinary replies and interrupted payloads remain available as text.
  }
}

