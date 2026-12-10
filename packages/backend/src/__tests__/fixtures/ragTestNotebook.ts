import type { PoolClient } from 'pg';
import { embedSourceBatch } from '../../services/ai/aiClient.js';

export async function seedRagTestNotebook(client: PoolClient, notebookId: string, sourceId: string, content: string) {
  const { rows: [owner] } = await client.query<{ id: string }>(
    'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id',
    [`rag-test-${notebookId}@example.invalid`, 'integration-test-fixture'],
  );

  await client.query('INSERT INTO notebooks (id, name, owner_id) VALUES ($1, $2, $3)', [
    notebookId, 'RAG test notebook', owner.id,
  ]);
  await client.query(
    `INSERT INTO sources (id, notebook_id, file_name, file_type, file_size, content_preview, extraction_status)
     VALUES ($1, $2, 'sample-technical-doc.md', 'md', $3, $4, 'completed')`,
    [sourceId, notebookId, Buffer.byteLength(content), content],
  );

  const chunks: string[] = [];
  for (let offset = 0; offset < content.length; offset += 400) {
    chunks.push(content.slice(offset, offset + 500));
  }
  const embeddings = await embedSourceBatch(chunks);
  for (const [index, chunk] of chunks.entries()) {
    await client.query(
      `INSERT INTO source_chunks (source_id, chunk_index, content, embedding, location_metadata)
       VALUES ($1, $2, $3, $4, $5)`,
      [sourceId, index, chunk, JSON.stringify(embeddings[index]), JSON.stringify({ section: `chunk-${index}` })],
    );
  }
}
