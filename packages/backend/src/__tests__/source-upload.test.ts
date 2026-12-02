import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { embedSourceBatch, generateEmbedding } from '../services/ai/aiClient.js';
import { scanFileContent } from '../services/fileScanner.js';

const embedding = (first: number) => [first, ...Array<number>(1535).fill(0)];

beforeEach(() => {
  vi.stubEnv('AI_PROVIDER', 'openai-compatible');
  vi.stubEnv('AI_BASE_URL', 'http://127.0.0.1:19001');
  vi.stubEnv('AI_API_KEY', 'local-test');
  vi.stubEnv('AI_EMBEDDING_MODEL', 'example');
  vi.stubEnv('ENABLE_PSEUDO_EMBEDDINGS', 'false');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('source upload indexing', () => {
  it('requests the index dimensions and restores provider response ordering', async () => {
    const first = embedding(0.1);
    const second = embedding(0.2);
    const fetch = vi.fn().mockResolvedValue(Response.json({
      data: [{ index: 1, embedding: second }, { index: 0, embedding: first }],
    }));
    vi.stubGlobal('fetch', fetch);

    expect(await embedSourceBatch(['first', 'second'])).toEqual([first, second]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
      input: ['first', 'second'],
      dimensions: 1536,
      model: 'example',
    });
  });

  it('uses the same dimensions for retrieval queries', async () => {
    const vector = embedding(0.1);
    const fetch = vi.fn().mockResolvedValue(Response.json({ data: [{ embedding: vector }] }));
    vi.stubGlobal('fetch', fetch);

    expect(await generateEmbedding('search query')).toEqual(vector);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ input: 'search query', dimensions: 1536 });
  });

  it('falls back to individual inputs for compatible endpoints without batch support', async () => {
    const fetch = vi.fn(async (_url, init: RequestInit) => {
      const { input } = JSON.parse(String(init.body));
      return Array.isArray(input)
        ? new Response(null, { status: 400 })
        : Response.json({ data: [{ embedding: embedding(input === 'first' ? 0.1 : 0.2) }] });
    });
    vi.stubGlobal('fetch', fetch);

    expect(await embedSourceBatch(['first', 'second'])).toEqual([embedding(0.1), embedding(0.2)]);
  });

  it('returns a real provider error to the worker', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
    await expect(embedSourceBatch(['source text'])).rejects.toThrow('HTTP 503');
  });
});

describe('uploaded file validation', () => {
  it('checks binary signatures as bytes', async () => {
    const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
    expect((await scanFileContent(header, 'image/png', 'test.png')).safe).toBe(true);
    expect((await scanFileContent(Buffer.from('invalid PNG'), 'image/png', 'test.png')).safe).toBe(false);
  });

  it('rejects the same unsafe text on repeated scans', async () => {
    const buffer = Buffer.from('<script>example</script>');
    expect((await scanFileContent(buffer, 'text/plain', 'test.txt')).safe).toBe(false);
    expect((await scanFileContent(buffer, 'text/plain', 'test.txt')).safe).toBe(false);
  });
});
