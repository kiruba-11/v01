import { describe, expect, it } from 'vitest';
import { readEventStream } from './eventStream';

function stream(fragments: Uint8Array[]) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const fragment of fragments) controller.enqueue(fragment);
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

describe('readEventStream', () => {
  it('decodes split UTF-8 tokens and CRLF frames, preserving content verbatim', async () => {
    const content = 'café 🌱\ndata: a literal answer';
    const bytes = new TextEncoder().encode(
      ': heartbeat\r\n\r\ndata: {"type":"start","citations":[]}\r\n\r\n' +
      `data: ${JSON.stringify({ type: 'token', content })}\r\n\r\n` +
      'data: {"type":"end",\n' + 'data: "messageId":"final"}\n\n',
    );
    const events = [];
    for await (const event of readEventStream(stream(Array.from(bytes, byte => Uint8Array.of(byte))))) events.push(event);
    expect(events).toEqual([{ type: 'start', citations: [] }, { type: 'token', content }, { type: 'end', messageId: 'final' }]);
  });

  it('does not hide framed errors or accept a non-stream response', async () => {
    const response = stream([new TextEncoder().encode('data: {"type":"error","error":"Interrupted"}\n\n')]);
    expect((await readEventStream(response).next()).value).toEqual({ type: 'error', error: 'Interrupted' });
    await expect(readEventStream(new Response('No stream')).next()).rejects.toThrow('did not return');
  });
});
