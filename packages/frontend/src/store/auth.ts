import { create } from 'zustand';

type User = { id: string; email: string; name: string | null };
export type Session = { user: User; token: string };

const sessionHint = 'sourcepilot.has-session';
const pendingLogout = 'sourcepilot.pending-logout';

function stored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function remember(key: string, value?: string) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch { /* The refresh cookie can restore the session without browser storage. */ }
}

interface AuthState {
  user: User | null;
  token: string | null;
  ready: boolean;
  expired: boolean;
  revision: number;
  login: (user: User, token: string) => void;
  logout: () => void;
  isAuthenticated: () => boolean;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null, token: null, ready: false, expired: false, revision: 0,
  login: (user, token) => {
    remember(pendingLogout);
    remember(sessionHint, '1');
    set(state => ({ user, token, ready: true, expired: false, revision: state.revision + 1 }));
  },
  logout: () => {
    remember(pendingLogout, '1');
    clearSession(false);
    void endSession();
  },
  isAuthenticated: () => get().token !== null,
}));

function clearSession(expired: boolean) {
  remember(sessionHint);
  useAuthStore.setState(state => ({ user: null, token: null, expired, ready: true, revision: state.revision + 1 }));
}

let authQueue = Promise.resolve();
export function withSessionLock<T>(work: () => Promise<T>): Promise<T> {
  const next = authQueue.then(async () => typeof navigator !== 'undefined' && navigator.locks
    ? await navigator.locks.request('sourcepilot-auth-session', work) : await work());
  authQueue = next.then(() => undefined, () => undefined);
  return next;
}

function cookieRequest(action: 'refresh' | 'logout') {
  return fetch(`/api/auth/${action}`, {
    method: 'POST', credentials: 'same-origin', headers: { 'X-SourcePilot-Session': '1' }, signal: AbortSignal.timeout(10_000),
  });
}

async function endSession() {
  try {
    await withSessionLock(async () => {
      if (stored(pendingLogout) !== '1' && useAuthStore.getState().token) return;
      if ((await cookieRequest('logout')).ok) remember(pendingLogout);
    });
  } catch { /* Keep the logout marker so reload can retry revocation without restoring the session. */ }
}

function isSession(value: unknown): value is Session {
  if (!value || typeof value !== 'object' || !('token' in value) || typeof value.token !== 'string' || !value.token ||
    !('user' in value) || !value.user || typeof value.user !== 'object') return false;
  const user = value.user;
  return 'id' in user && typeof user.id === 'string' && 'email' in user && typeof user.email === 'string' &&
    'name' in user && (user.name === null || typeof user.name === 'string');
}

let refreshing: { revision: number; promise: Promise<string | null> } | undefined;

export function refreshAccessToken(rejected: string | null, revision: number, expired = true): Promise<string | null> {
  const current = useAuthStore.getState();
  if (current.revision !== revision) return Promise.resolve(null);
  if (current.token && current.token !== rejected) return Promise.resolve(current.token);
  if (refreshing?.revision === revision) return refreshing.promise;

  const promise = withSessionLock(async () => {
    if (useAuthStore.getState().revision !== revision) return null;
    const response = await cookieRequest('refresh');
    if (!response.ok) throw new Error('Session refresh failed');
    const session: unknown = await response.json();
    if (!isSession(session) || (current.user && session.user.id !== current.user.id)) throw new Error('Invalid session');
    if (useAuthStore.getState().revision !== revision) return null;
    remember(sessionHint, '1');
    useAuthStore.setState({ user: session.user, token: session.token, ready: true, expired: false });
    return session.token;
  }).catch(() => {
    expireSession(revision, expired);
    return null;
  }).finally(() => {
    if (refreshing?.promise === promise) refreshing = undefined;
  });
  refreshing = { revision, promise };
  return promise;
}

export function expireSession(revision: number, expired = true) {
  if (useAuthStore.getState().revision === revision) clearSession(expired);
}

let bootstrap: Promise<void> | undefined;
export function restoreSession(): Promise<void> {
  if (bootstrap) return bootstrap;
  const hadSession = Boolean(stored(sessionHint) || stored('token'));
  remember('token');
  remember('user');
  if (stored(pendingLogout)) {
    useAuthStore.setState({ ready: true });
    bootstrap = endSession();
  } else {
    bootstrap = refreshAccessToken(null, useAuthStore.getState().revision, hadSession).then(() => undefined);
  }
  return bootstrap;
}
