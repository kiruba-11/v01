export type ChatCommandCategory = 'Research' | 'Search & Discovery' | 'Learning & Study' | 'Writing & Organization' | 'Response Settings';
export type ChatStudyKind = 'flashcards' | 'questions' | 'revision';
export interface ChatCommand {
  id: string;
  title: string;
  category: ChatCommandCategory;
  description: string;
  instructions?: string;
  action?: 'search' | 'settings';
  study?: ChatStudyKind;
}
export const chatCommands: readonly ChatCommand[];
export const chatCommandCategories: readonly ChatCommandCategory[];
export function parseChatCommand(text: string): { command: ChatCommand; topic: string; difficulty?: string } | undefined;
export function filterChatCommands(query: string): ChatCommand[];
export function parseGenerationCommand(text: string): { command: ChatCommand & { instructions: string }; topic: string; difficulty?: string } | undefined;
