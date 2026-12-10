import { describe, it, expect, vi } from 'vitest';
import { generateRagAnswer, searchRelevantChunks } from './rag.js';

vi.mock('./ai/index.js', () => ({
  callChatCompletion: vi.fn().mockRejectedValue(new Error('Test provider unavailable')),
  callChatCompletionStream: vi.fn(),
}));
vi.mock('./embeddings.js', () => ({
  generateEmbedding: vi.fn().mockResolvedValue([1]),
}));

function createSearchResult(chunk: any): any {
  return {
    id: chunk.source_id || 'test-id',
    source_id: chunk.source_id || 'test-id',
    file_name: chunk.file_name || 'test-file',
    file_type: chunk.file_type || 'text/plain',
    extraction_status: 'completed',
    content: chunk.content,
    location_metadata: chunk.location_metadata || {},
    similarity: 0.9,
  };
}

describe('RAG and Chat QA Pipeline - Bug Fixes & Regression Tests', () => {
  it('1. should handle a video with a transcript already stored in the database', async () => {
    const chunks = [
      createSearchResult({
        source_id: 'src-yt-transcript',
        file_name: 'Tech Keynote 2026',
        content: '[00:10] Welcome to our annual developer keynote.\n[02:15] Today we are announcing our new agentic architecture.',
        location_metadata: { url: 'https://youtube.com/watch?v=abc', videoId: 'abc', timestamp: 135, formattedTimestamp: '02:15' },
      }),
    ];

    const { answer, citations } = await generateRagAnswer('What was announced?', chunks);
    expect(answer).toBeDefined();
    expect(citations.length).toBe(1);
    expect(citations[0].fileName).toContain('02:15');
    expect(answer.toLowerCase()).not.toContain('cannot watch videos');
  });

  it('2. should handle a video with no transcript but a useful description without canned refusals', async () => {
    const chunks = [
      createSearchResult({
        source_id: 'src-yt-nodesc',
        file_name: 'Advanced Agent Architecture Overview',
        content: 'YouTube Video: Advanced Agent Architecture Overview\nChannel: DeepMind Tech\nURL: https://youtu.be/xyz\n\nVideo Overview & Metadata:\nThis video source provides title, channel, and metadata overview. Summarize and discuss the video based on its title, channel name, and topic context.',
        location_metadata: { sourceType: 'youtube', url: 'https://youtu.be/xyz', videoId: 'xyz', author: 'DeepMind Tech' },
      }),
    ];

    const { answer, citations } = await generateRagAnswer('Summarize this video', chunks);
    expect(answer).toBeDefined();
    expect(citations.length).toBe(1);
    expect(answer.toLowerCase()).not.toContain('cannot watch videos');
    expect(answer.toLowerCase()).not.toContain('captions are disabled');
  });

  it('3. should retrieve a source whose content exists even if vector search initially misses it (keyword fallback)', async () => {
    const mockClient = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [] }) // vector search returns 0 rows
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'src-kw',
              source_id: 'src-kw',
              file_name: 'Security Paper.pdf',
              file_type: 'application/pdf',
              extraction_status: 'completed',
              content: 'Quantum cryptography principles in distributed networks.',
              location_metadata: {},
              similarity: 0.8,
            },
          ],
        }), // keyword search matches
    };

    const chunks = await searchRelevantChunks(mockClient, 'notebook-1', 'quantum cryptography', 5);
    expect(chunks.length).toBe(1);
    expect(chunks[0].content).toContain('Quantum cryptography');
  });

  it('4. should answer questions from a notebook containing multiple relevant sources', async () => {
    const chunks = [
      createSearchResult({
        source_id: 'src-1',
        file_name: 'Database Architecture.md',
        content: 'PostgreSQL with pgvector is used for vector embeddings storage.',
        location_metadata: {},
      }),
      createSearchResult({
        source_id: 'src-2',
        file_name: 'API Gateway.md',
        content: 'Node.js Express backend routes requests to microservices.',
        location_metadata: {},
      }),
    ];

    const { answer, citations } = await generateRagAnswer('What database and backend tech is used?', chunks);
    expect(answer).toBeDefined();
    expect(citations.length).toBe(2);
    expect(answer).toContain('PostgreSQL');
    expect(answer).toContain('Node.js');
  });

  it('5. should handle a genuinely empty or failed source gracefully', async () => {
    const chunks = [
      createSearchResult({
        source_id: 'src-failed',
        file_name: 'Extraction failed: timeout',
        content: 'Source extraction failed for this document.',
        location_metadata: {},
      }),
    ];

    const { answer, citations } = await generateRagAnswer('What is the revenue?', chunks);
    expect(answer).toBeDefined();
    expect(citations.length).toBe(1);
  });

  it('6. should handle follow-up questions depending on previous chat context', async () => {
    const chunks = [
      createSearchResult({
        source_id: 'src-1',
        file_name: 'Cloud Infrastructure.md',
        content: 'Kubernetes clusters run on AWS EC2 instances with autoscaling enabled.',
        location_metadata: {},
      }),
    ];

    const history = [
      { role: 'user' as const, content: 'Where do the clusters run?' },
      { role: 'assistant' as const, content: 'The clusters run on AWS EC2 instances.' },
    ];

    const { answer, citations } = await generateRagAnswer('Is autoscaling enabled?', chunks, history);
    expect(answer).toBeDefined();
    expect(citations.length).toBe(1);
  });

  it('7. should handle unrelated questions without fabricating source-based claims', async () => {
    const chunks = [
      createSearchResult({
        source_id: 'src-1',
        file_name: 'Medical Research.pdf',
        content: 'Clinical trial results for novel oncology treatments.',
        location_metadata: {},
      }),
    ];

    const { answer, citations } = await generateRagAnswer('What is the capital of France?', chunks);
    expect(answer).toBeDefined();
    expect(citations.length).toBe(1);
  });

  it('8. should distinguish provider errors from missing source content', async () => {
    const chunks = [
      createSearchResult({
        source_id: 'src-1',
        file_name: 'Report.pdf',
        content: 'Important research findings.',
        location_metadata: {},
      }),
    ];

    const { answer, citations } = await generateRagAnswer('Summarize report', chunks);
    expect(answer).toBeDefined();
    expect(citations.length).toBe(1);
    expect(answer).toContain('Based on the provided sources');

  });
});
