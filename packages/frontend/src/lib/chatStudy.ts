import { readStudyOutput } from '../../../shared/chatStudy.js';

export { normalizeStudyAnswer, readStudyOutput, type StudyOutput, type StudyQuestion } from '../../../shared/chatStudy.js';

export function studyMarkdown(content: string, study = readStudyOutput(content)) {
  if (!study) return content;
  const sections = study.kind === 'flashcards' ? study.cards.map(card => `### ${card.question}\n\n${card.answer}`)
    : study.kind === 'questions' ? study.questions.map(question => [
      `### ${question.prompt}`,
      question.scenario,
      question.choices?.map(choice => `- ${choice}`).join('\n'),
      `**Answer:** ${question.answer}\n\n${question.explanation}`,
    ].filter(Boolean).join('\n\n'))
    : study.sessions.map(session => `### ${session.title}\n\n${session.task}`);
  return [`## ${study.title}`, ...sections].join('\n\n');
}
