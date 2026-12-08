// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import api, { authenticatedFetch } from './api';
import { restoreSession, useAuthStore } from '../store/auth';

const user = { id: 'user-1', email: 'user@example.test', name: null };
const expired = { code: 'AUTH_FAILURE', details: { authError: 'expired_token' } };
const json = (data: object, status = 200) => Response.json(data, { status });

beforeEach(() => {
  localStorage.clear();
  useAuthStore.getState().login(user, 'old');
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('API session recovery', () => {
  it('shares one refresh across simultaneous requests and retries each once', async () => {
    const fetcher = vi.fn(() => Promise.resolve(json({ user, token: 'renewed' })));
    vi.stubGlobal('fetch', fetcher);
    const adapter = vi.fn((config: InternalAxiosRequestConfig) => {
      const headers = config.headers;
      const response = { config, headers: {}, status: 200, statusText: 'OK', data: ['notebook'] };
      if (headers.get('Authorization') === 'Bearer renewed') return Promise.resolve(response);
      throw new AxiosError('Expired', undefined, config, undefined, { ...response, status: 401, data: expired });
    });
    const requests = await Promise.all(Array.from({ length: 4 }, () => api.get('/notebooks', { adapter })));
    expect(requests.map(item => item.data)).toEqual(Array.from({ length: 4 }, () => ['notebook']));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter).toHaveBeenCalledTimes(8);
    expect(localStorage.getItem('token')).toBeNull();
  });

  it('leaves ordinary 403 errors alone and never loops after a failed retry', async () => {
    const fetcher = vi.fn(() => Promise.resolve(json({ user, token: 'renewed' })));
    vi.stubGlobal('fetch', fetcher);
    function rejected(status: number, data: object) {
      return vi.fn((config: AxiosResponse['config']) => Promise.reject(new AxiosError('Rejected', undefined, config, undefined,
        { config, status, data, headers: {}, statusText: 'Rejected' })));
    }
    await expect(api.get('/notebooks', { adapter: rejected(403, { error: 'Forbidden' }) })).rejects.toMatchObject({ response: { status: 403 } });
    expect(fetcher).not.toHaveBeenCalled();
    const adapter = rejected(401, expired);
    await expect(api.get('/notebooks', { adapter })).rejects.toMatchObject({ response: { status: 401 } });
    expect(adapter).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState()).toMatchObject({ token: null, expired: true });
  });

  it('clears failed refresh state for streaming requests without replaying their body', async () => {
    const fetcher = vi.fn((url: string) => Promise.resolve(url.endsWith('/refresh') ? json({}, 401) : json(expired, 401)));
    vi.stubGlobal('fetch', fetcher);
    const response = await authenticatedFetch('/notebooks/id/chat/stream', { method: 'POST', body: '{}' });
    expect(response.status).toBe(401);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/notebooks/id/chat/stream', '/api/auth/refresh']);
    expect(useAuthStore.getState()).toMatchObject({ user: null, token: null, expired: true, ready: true });
  });

  it('restores from the cookie on reload without a web-storage access token', async () => {
    useAuthStore.setState({ token: null, user: null, ready: false });
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(json({ user, token: 'from-cookie' }))));
    await restoreSession();
    expect(useAuthStore.getState()).toMatchObject({ user, token: 'from-cookie', ready: true });
    expect(localStorage.getItem('token')).toBeNull();
  });

  it('keeps sign-out final when refresh was already in progress', async () => {
    let complete!: (response: Response) => void;
    const fetcher = vi.fn((url: string) => url.endsWith('/refresh')
      ? new Promise<Response>(resolve => { complete = resolve; })
      : Promise.resolve(url.endsWith('/logout') ? new Response(null, { status: 204 }) : json(expired, 401)));
    vi.stubGlobal('fetch', fetcher);
    const request = authenticatedFetch('/notebooks', {});
    await vi.waitFor(() => expect(fetcher.mock.calls.some(([url]) => url.endsWith('/refresh'))).toBe(true));
    useAuthStore.getState().logout();
    complete(json({ user, token: 'late-token' }));
    await request;
    await vi.waitFor(() => expect(fetcher.mock.calls.some(([url]) => url.endsWith('/logout'))).toBe(true));
    expect(useAuthStore.getState()).toMatchObject({ user: null, token: null, expired: false });
  });
});
