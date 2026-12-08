export async function* readEventStream(response: Response): AsyncGenerator<unknown> {
  const reader = response.body?.getReader();
  if (!reader || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    await reader?.cancel();
    throw new Error('The server did not return an event stream.');
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let fields: string[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (!line && fields.length) {
          const payload = fields.join('\n');
          fields = [];
          yield JSON.parse(payload) as unknown;
        } else if (line === 'data' || line.startsWith('data:')) {
          fields.push(line.slice(5).replace(/^ /, ''));
        }
        newline = buffer.indexOf('\n');
      }
      if (done) return;
    }
  } finally {
    try { await reader.cancel(); } finally { reader.releaseLock(); }
  }
}
