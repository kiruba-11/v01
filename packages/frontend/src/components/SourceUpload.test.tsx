import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import SourceUpload from './SourceUpload';

vi.mock('../store/auth', () => ({
  useAuthStore: (select: (state: { token: string }) => string) => select({ token: 'test-token' }),
}));

describe('SourceUpload', () => {
  it('starts collapsed and provides an accessible upload dialog', () => {
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <SourceUpload notebookId="notebook-id" onUploadComplete={vi.fn()} />
      </QueryClientProvider>
    );

    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toMatch(/<dialog[^>]+aria-labelledby/);
    expect(markup).toMatch(/<input[^>]+multiple/);
    expect(markup).toContain('Drop files here or');
    expect(markup).toContain('Source language');
    expect(markup).toContain('Web link');
    expect(markup).not.toContain('Real-time updates disconnected');
  });
});
