// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import StudioMediaTool, { type MediaArtifact } from './StudioMediaTool';

it('shows live generation progress and replaces it with the worker error on failure', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const onActive = vi.fn();
  const artifact: MediaArtifact = {
    id: 'audio-1', title: 'Notebook audio', type: 'audio-overview', status: 'processing',
    progress: 42, createdAt: '2026-01-01', request: { style: 'overview' },
  };
  const render = (item: MediaArtifact) => act(() => root.render(
    <QueryClientProvider client={client}>
      <StudioMediaTool type={item.type} notebookId="notebook-1" sourceIds={[]} language="English"
        item={item} visible onActive={onActive} />
    </QueryClientProvider>,
  ));

  try {
    render(artifact);
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Preparing your audio overview…');
    expect(host.querySelector('progress')?.value).toBe(42);

    render({ ...artifact, status: 'failed', stage: 'Failed during: Generating speech', error: 'Speech generation timed out.' });
    expect(host.querySelector('progress')).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Failed during: Generating speech');
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Speech generation timed out.');
    expect([...host.querySelectorAll('button')].some(button => button.textContent === 'Retry')).toBe(true);
  } finally {
    act(() => root.unmount());
    client.clear();
    host.remove();
    vi.unstubAllGlobals();
  }
});
