import { callChatCompletion } from './aiClient.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('title-generator');

/**
 * Generate a conversation title from the first user message
 * Uses AI to summarize in 3-5 words, with fallback to first message excerpt
 */
export async function generateConversationTitle(
  firstUserMessage: string,
  assistantResponse?: string
): Promise<string> {
  // Create a preview of the first user message for the title prompt
  const messagePreview = firstUserMessage.length > 200
    ? firstUserMessage.slice(0, 200) + '...'
    : firstUserMessage;

  // Try AI title generation
  try {
    const assistantInfo = assistantResponse
      ? ` Assistant started with: "${assistantResponse.slice(0, 100)}..."`
      : '';

    const messages = [
      {
        role: 'system' as const,
        content: 'You are a concise title generator for research conversations. Generate short, descriptive titles (3-5 words) that capture the main topic.',
      },
      {
        role: 'user' as const,
        content: `Generate a concise title (3-5 words) for this research conversation:

"${messagePreview}
${assistantInfo}

Title:`,
      },
    ];

    const title = await callChatCompletion(messages, {
      temperature: 0.3,
      maxTokens: 20,
    });

    // Clean up the title - remove quotes, trim whitespace
    const cleanTitle = title
      .replace(/^["']|["']$/g, '')
      .trim()
      .substring(0, 100); // Max 100 chars

    if (cleanTitle && cleanTitle.length >= 3) {
      logger.debug('Generated AI conversation title', { title: cleanTitle });
      return cleanTitle;
    }
  } catch (error: any) {
    logger.warn('AI title generation failed, using fallback', { error: error.message });
  }

  // Fallback: Use first meaningful part of the user message
  // Extract key terms or first sentence
  const firstSentence = firstUserMessage.split(/[.!?]+/)[0].trim();
  if (firstSentence && firstSentence.length > 50) {
    // If first sentence is long, use first 50 chars + ellipsis
    return firstSentence.slice(0, 47) + '...';
  }
  return firstSentence || 'Research Chat';
}

/**
 * Auto-generate title based on conversation context
 * Uses the last 2-3 assistant messages if conversation is in progress
 */
export async function generateContextualTitle(
  userMessage: string,
  previousAssistantMessage?: string
): Promise<string> {
  // Simple heuristic: use topic keywords from the user message
  const commonWords = new Set([
    'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
    'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could', 'should',
    'may', 'might', 'must', 'shall', 'can', 'need', 'dare', 'ought', 'used to',
    'to', 'of', 'in', 'for', 'on', 'with', 'at', 'by', 'from', 'as', 'into',
    'through', 'during', 'before', 'after', 'above', 'below', 'between', 'under',
    'again', 'further', 'then', 'once', 'here', 'there', 'when', 'where', 'why',
    'how', 'all', 'each', 'few', 'more', 'most', 'other', 'some', 'such', 'no',
    'nor', 'not', 'only', 'own', 'same', 'so', 'than', 'too', 'very', 'just',
  ]);

  // Extract meaningful words
  const words = userMessage
    .toLowerCase()
    .replace(/[^\w\s]/g, '')
    .split(/\s+/)
    .filter(w => w.length > 3 && !commonWords.has(w));

  // Get unique keywords (up to 4)
  const uniqueWords: string[] = [];
  for (const word of words) {
    if (!uniqueWords.includes(word) && uniqueWords.length < 4) {
      uniqueWords.push(word);
    }
  }

  // Capitalize first letter of each word
  const titleWords = uniqueWords.map(w => w.charAt(0).toUpperCase() + w.slice(1));

  return titleWords.length > 0
    ? titleWords.slice(0, 4).join(' ')
    : 'Research Chat';
}