import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { filterChatCommands, parseChatCommand, parseGenerationCommand } from '../../../shared/chatCommands.js';
import { streamChatRequest } from './chatCommands.js';

const provider = vi.hoisted(() => ({ prompts: [] as { role: string; content: string }[][], answers: [] as string[] }));
vi.mock('./ai/index.js', () => ({
  callChatCompletion: vi.fn(),
  async *callChatCompletionStream(messages: { role: string; content: string }[]) {
    provider.prompts.push(messages);
    yield provider.answers.shift() ?? (messages[0].content.startsWith('Condense') ? 'Evidence from this batch [1].' : 'Grounded answer [1].');
  },
}));
vi.mock('./embeddings.js', () => ({ generateEmbedding: async () => [0.5] }));

const selected = '11111111-1111-1111-1111-111111111111';

describe('chat commands', () => {
  it('discovers search controls without interpreting them as generation tasks', () => {
    expect(filterChatCommands('sum').map(command => command.id)).toEqual(['summarize']);
    expect(parseChatCommand('/web-search Kubernetes')).toMatchObject({ command: { action: 'search' }, topic: 'Kubernetes' });
    expect(parseGenerationCommand('/web-search Kubernetes')).toBeUndefined();
    expect(parseGenerationCommand('/summarize')?.command.id).toBe('summarize');
  });

  it('separates practice test difficulty from the topic', () => {
    expect(parseChatCommand('/practice-test hard')).toMatchObject({ topic: '', difficulty: 'hard' });
    expect(parseChatCommand('/practice-test Kubernetes --difficulty easy')).toMatchObject({ topic: 'Kubernetes', difficulty: 'easy' });
    expect(parseChatCommand('/study-guide Kubernetes')).toMatchObject({ topic: 'Kubernetes' });
    expect(parseChatCommand('Explain /summarize in Git')).toBeUndefined();
  });

  it('processes multiple pages of scoped chunks before generating a whole notebook summary', async () => {
    provider.prompts.length = 0;
    const rows = Array.from({ length: 28 }, (_, index) => ({
      id: String(index + 1), source_id: index < 20 ? selected : 'source-2',
      file_name: 'Study notes', content: 'record-' + index + ' ' + 'evidence '.repeat(170),
      location_metadata: {}, similarity: 0.8,
    }));
    const query = vi.fn(async (_sql: string, values: unknown[]) => ({
      rows: values[2] === null ? rows.slice(0, 24) : rows.slice(24),
    }));
    const client = { query } as unknown as PoolClient;
    const events = [];
    for await (const event of streamChatRequest({ client, notebookId: 'notebook', sourceIds: [selected, 'source-2'], history: [], content: '/summarize' })) {
      events.push(event);
    }
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1][1]).toEqual(['notebook', [selected, 'source-2'], '24']);
    expect(query.mock.calls[0][0]).toContain('s.id = ANY($2::uuid[])');
    expect(provider.prompts.some(messages => messages[1].content.includes('record-27'))).toBe(true);
    expect(provider.prompts.at(-1)?.[0].content).not.toContain('record-27');
    expect(events[0]).toMatchObject({ type: 'start', citations: [{ sourceId: selected }, { sourceId: 'source-2' }] });
    expect(events[1]).toEqual({ type: 'token', content: 'Grounded answer [1].' });
  });

  it('returns a no-evidence response without using unrelated chunks when a topic has no match', async () => {
    provider.prompts.length = 0;
    const query = vi.fn(async () => ({ rows: [] }));
    const client = { query } as unknown as PoolClient;
    const events = [];
    for await (const event of streamChatRequest({ client, notebookId: 'notebook', sourceIds: [selected], history: [], content: '/study-guide Kubernetes' })) {
      events.push(event);
    }
    expect(query).toHaveBeenCalledTimes(2);
    expect(provider.prompts).toHaveLength(0);
    expect(events[1]).toMatchObject({ type: 'token', content: expect.stringContaining('couldn’t find relevant passages') });
  });

  it('retries invalid study output, preserves difficulty, and only emits validated questions', async () => {
    provider.prompts.length = 0;
    const exercise = {
      kind: 'questions', title: 'Advanced practice', questions: [{
        type: 'true-false', prompt: 'The evidence supports the claim.', answer: 'true', explanation: 'Supported [1].',
      }],
    };
    provider.answers.push('An improperly formatted response.', JSON.stringify(exercise));
    const query = vi.fn(async () => ({ rows: [{
      id: 'chunk-1', source_id: selected, file_name: 'Research notes',
      content: 'The cited notes support the claim.', location_metadata: {}, similarity: 0.8,
    }] }));
    const tokens = [];
    for await (const event of streamChatRequest({
      client: { query } as unknown as PoolClient, notebookId: 'notebook', history: [],
      content: '/practice-test hard', sourceIds: [selected], settings: { outputFormat: 'table' },
    })) {
      if (event.type === 'token') tokens.push(event.content);
    }
    expect(provider.prompts).toHaveLength(2);
    expect(provider.prompts[0][0].content).toContain('Practice test difficulty: hard');
    expect(provider.prompts[0][0].content).not.toContain('Format key information as a Markdown table.');
    expect(tokens).toEqual([JSON.stringify(exercise)]);
  });
});
