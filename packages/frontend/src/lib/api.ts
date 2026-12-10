import axios, { type InternalAxiosRequestConfig } from 'axios';
import { expireSession, refreshAccessToken, useAuthStore } from '../store/auth';

type SessionRequest = InternalAxiosRequestConfig & { authRevision?: number; authToken?: string; authRetried?: boolean };
const api = axios.create({ baseURL: '/api' });
const isAuthRoute = (url?: string) => /^(?:\/api)?(?:\/v1)?\/auth(?:\/|$)/.test(url ?? '');

export function apiErrorMessage(error: unknown, fallback: string): string {
  const message = axios.isAxiosError<{ error?: unknown }>(error) ? error.response?.data?.error : undefined;
  return typeof message === 'string' && message.trim() ? message : fallback;
}

function failure(status: number | undefined, body: unknown) {
  if (status !== 401 || !body || typeof body !== 'object' || !('code' in body) || body.code !== 'AUTH_FAILURE' ||
    !('details' in body) || !body.details || typeof body.details !== 'object' || !('authError' in body.details)) return;
  return body.details.authError;
}

api.interceptors.request.use((config: SessionRequest) => {
  if (isAuthRoute(config.url)) return config;
  const { token, revision } = useAuthStore.getState();
  if (config.authRetried && config.authRevision !== revision) throw new axios.CanceledError('Session changed');
  config.authRevision = revision;
  config.authToken = token ?? undefined;
  if (token) config.headers.set('Authorization', `Bearer ${token}`);
  return config;
});

api.interceptors.response.use(undefined, async (error: unknown) => {
  if (!axios.isAxiosError(error)) throw error;
  const config: SessionRequest | undefined = error.config;
  if (!config || isAuthRoute(config.url) || config.authRevision === undefined || !config.authToken || config.signal?.aborted) throw error;
  const reason = failure(error.response?.status, error.response?.data);
  if (reason === 'expired_token' && !config.authRetried) {
    const token = await refreshAccessToken(config.authToken, config.authRevision);
    if (token && !config.signal?.aborted) {
      config.authRetried = true;
      return api.request(config);
    }
  } else if ((reason === 'invalid_token' || reason === 'expired_token') && useAuthStore.getState().token === config.authToken) {
    expireSession(config.authRevision);
  }
  throw error;
});

export async function authenticatedFetch(path: string, init: RequestInit) {
  const { token, revision } = useAuthStore.getState();
  function send(accessToken: string | null) {
    const headers = new Headers(init.headers);
    if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
    return fetch(`/api${path}`, { ...init, headers });
  }

  if (!path.startsWith('/') || path.startsWith('//')) throw new Error('Expected a relative API path');
  const response = await send(token);
  if (response.status !== 401 || !token) return response;
  const reason = failure(401, await response.clone().json().catch(() => undefined));
  if (reason === 'invalid_token' && useAuthStore.getState().token === token) expireSession(revision);
  if (reason !== 'expired_token' || init.signal?.aborted) return response;
  const renewed = await refreshAccessToken(token, revision);
  if (!renewed || init.signal?.aborted || useAuthStore.getState().revision !== revision) return response;
  const retry = await send(renewed);
  if (retry.status === 401 && useAuthStore.getState().token === renewed) {
    const cause = failure(401, await retry.clone().json().catch(() => undefined));
    if (cause === 'invalid_token' || cause === 'expired_token') expireSession(revision);
  }
  return retry;
}

export default api;
