export const chatCommands = [
  { id: 'summarize', title: 'Summarize', category: 'Research', description: 'Summarize the notebook or a particular topic.', instructions: 'Synthesize the main findings, disagreements, and gaps. Cite the sources behind each finding.' },
  { id: 'key-points', title: 'Key points', category: 'Research', description: 'Extract important findings and takeaways.', instructions: 'List the most important findings first. Include supporting evidence, caveats, and citations.' },
  { id: 'explain', title: 'Explain', category: 'Research', description: 'Explain a topic using notebook evidence.', instructions: 'Explain the topic clearly, with definitions, a logical progression, and source-backed examples.' },
  { id: 'deep-dive', title: 'Deep dive', category: 'Research', description: 'Analyze evidence, assumptions, and gaps.', instructions: 'Analyze mechanisms, assumptions, disagreements, and limitations. Distinguish direct evidence from inference.' },
  { id: 'compare', title: 'Compare', category: 'Research', description: 'Compare concepts or accounts across sources.', instructions: 'Compare the requested items by shared criteria. Cite both sides and identify any gaps in the comparison.' },
  { id: 'find-answer', title: 'Find an answer', category: 'Research', description: 'Find a direct answer in the selected sources.', instructions: 'Give the direct answer first, then the supporting passages and citations. Indicate when evidence is inconclusive.' },
  { id: 'timeline', title: 'Timeline', category: 'Writing & Organization', description: 'Put source-backed events in chronological order.', instructions: 'Build a chronological timeline. Cite each event and mark approximate or unknown dates.' },
  { id: 'glossary', title: 'Glossary', category: 'Writing & Organization', description: 'Extract and define important terms.', instructions: 'List important terms in alphabetical order, defining each in the context of the sources with citations.' },
  { id: 'study-guide', title: 'Study guide', category: 'Learning & Study', description: 'Create a structured guide with concepts and examples.', instructions: 'Create a study guide with learning objectives, main concepts, source-backed examples, and review questions.' },
  { id: 'notes', title: 'Revision notes', category: 'Writing & Organization', description: 'Organize evidence into concise revision notes.', instructions: 'Write organized revision notes with headings, concise bullets, definitions where relevant, and citations.' },
  { id: 'outline', title: 'Outline', category: 'Writing & Organization', description: 'Arrange the material in a topic hierarchy.', instructions: 'Build a nested topic outline, linking the major branches to supporting sources.' },
  { id: 'mind-map', title: 'Mind map', category: 'Writing & Organization', description: 'Map concepts and their relationships.', instructions: 'Render a text-based mind map as nested Markdown. Label meaningful relationships and cite their supporting sources.' },
  { id: 'report', title: 'Report', category: 'Writing & Organization', description: 'Write a detailed, cited research report.', instructions: 'Write a research report with a summary, key findings, evidence, limitations, and next questions.' },
  { id: 'flashcards', title: 'Flashcards', category: 'Learning & Study', description: 'Create cards with answers you can reveal.', study: 'flashcards', instructions: 'Generate up to eight flashcards on the most important concepts. Put definitions, explanations and citations on the answer side.' },
  { id: 'quiz', title: 'Quiz', category: 'Learning & Study', description: 'Test yourself with mixed question types.', study: 'questions', instructions: 'Generate up to eight questions. Include multiple choice, true/false, and short answer where the evidence supports each type.' },
  { id: 'practice-test', title: 'Practice test', category: 'Learning & Study', description: 'Take a scored test. Use --difficulty easy, medium, or hard.', study: 'questions', instructions: 'Create a practice test of up to ten questions at the requested difficulty, or medium by default. Include multiple choice, true/false, and short answer where supported.' },
  { id: 'revision-plan', title: 'Revision plan', category: 'Learning & Study', description: 'Make a study schedule and track completed sessions.', study: 'revision', instructions: 'Plan up to seven revision sessions. Prioritize source-backed topics and include an achievable task for each session.' },
  { id: 'teach-me', title: 'Teach me', category: 'Learning & Study', description: 'Learn a topic step by step with understanding checks.', instructions: 'Teach the topic from basics to advanced ideas in stages. Include cited examples and finish with questions that check understanding.' },
  { id: 'quick-revision', title: 'Quick revision', category: 'Learning & Study', description: 'Make a compact sheet of key facts, terms, and formulas.', instructions: 'Write a compact revision sheet covering key facts, definitions, and formulas only where found in the sources.' },
  { id: 'practice', title: 'Practice', category: 'Learning & Study', description: 'Try topic questions with optional hints.', study: 'questions', instructions: 'Create up to six practice questions on the topic, with a short hint for each and cited explanations in the answers.' },
  { id: 'search', title: 'Search', category: 'Search & Discovery', description: 'Search across notebook sources.', action: 'search' },
  { id: 'web-search', title: 'Web search', category: 'Search & Discovery', description: 'Find external results using your search provider.', action: 'search' },
  { id: 'source-search', title: 'Selected source search', category: 'Search & Discovery', description: 'Find relevant passages in selected notebook sources.', action: 'search' },
  { id: 'deep-research', title: 'Deep research', category: 'Search & Discovery', description: 'Plan related queries and combine their results.', action: 'search' },
  { id: 'fast-research', title: 'Fast research', category: 'Search & Discovery', description: 'Run one search per enabled source type.', action: 'search' },
  { id: 'search-settings', title: 'Search settings', category: 'Search & Discovery', description: 'Set providers, scope, limits and relevance order.', action: 'search' },
  { id: 'search-history', title: 'Search history', category: 'Search & Discovery', description: 'Review or repeat recent searches.', action: 'search' },
  { id: 'clear-search', title: 'Clear search', category: 'Search & Discovery', description: 'Clear the current query and results.', action: 'search' },
  { id: 'settings', title: 'Response settings', category: 'Response Settings', description: 'Set general Chat response preferences.', action: 'settings' },
  { id: 'model', title: 'Model information', category: 'Response Settings', description: 'About the Arivu display identity.', action: 'settings' },
  { id: 'language', title: 'Response language', category: 'Response Settings', description: 'Choose a language for generated replies.', action: 'settings' },
  { id: 'response-style', title: 'Response style', category: 'Response Settings', description: 'Choose the tone of generated replies.', action: 'settings' },
  { id: 'response-depth', title: 'Response depth', category: 'Response Settings', description: 'Choose how much detail to include.', action: 'settings' },
  { id: 'citations', title: 'Citations', category: 'Response Settings', description: 'Choose how Chat displays source references.', action: 'settings' },
  { id: 'source-scope', title: 'Source scope', category: 'Response Settings', description: 'Choose the notebook sources to use in Chat.', action: 'settings' },
];

export const chatCommandCategories = ['Research', 'Search & Discovery', 'Learning & Study', 'Writing & Organization', 'Response Settings'];

export function parseChatCommand(text) {
  const match = /^\/([a-z]+(?:-[a-z]+)*)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  const command = match && chatCommands.find(item => item.id === match[1].toLowerCase());
  if (!command) return undefined;
  const instructions = (match[2] ?? '').trim();
  if (command.id !== 'practice-test') return { command, topic: instructions };
  const difficultyOnly = /^(easy|medium|hard)$/i.exec(instructions);
  if (difficultyOnly) return { command, topic: '', difficulty: difficultyOnly[1].toLowerCase() };
  const difficultyOption = /(?:^|\s)--difficulty\s+(easy|medium|hard)(?=\s|$)/i.exec(instructions);
  return {
    command,
    topic: difficultyOption ? instructions.replace(difficultyOption[0], ' ').trim() : instructions,
    difficulty: difficultyOption?.[1].toLowerCase(),
  };
}

export function filterChatCommands(query) {
  const normalized = query.toLowerCase().trim();
  const prefixes = chatCommands.filter(command => command.id.startsWith(normalized));
  if (prefixes.length) return prefixes;
  const terms = normalized.split(/\s+/);
  return chatCommands.filter(command => terms.every(term => (
    `${command.id} ${command.title} ${command.description} ${command.category}`.toLowerCase().includes(term)
  )));
}

export function parseGenerationCommand(text) {
  const parsed = parseChatCommand(text);
  return parsed?.command.instructions && !parsed.command.action ? parsed : undefined;
}
