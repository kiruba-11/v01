// Older assistant rows stored a complete SSE transcript instead of the answer.
export function readAssistantContent(content: string): string {
  if (!content.startsWith('data: {"type":"start",') || !content.endsWith('\n\n')) return content;
  const frames = content.slice(0, -2).split('\n\n');
  if (frames.length < 2 || !frames.every(frame => frame.startsWith('data: '))) return content;

  try {
    const [start, ...tokens] = frames.map(frame => JSON.parse(frame.slice(6)));
    if (start.type !== 'start' || !Array.isArray(start.citations) ||
        !tokens.every(token => token.type === 'token' && typeof token.content === 'string')) {
      return content;
    }
    return tokens.map(token => token.content).join('');
  } catch {
    return content;
  }
}
