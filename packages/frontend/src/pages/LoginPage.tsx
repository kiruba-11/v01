import React, { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import api from '../lib/api';
import { BookOpen } from 'lucide-react';
import ThemeButton from '../components/ThemeButton';
import { useAuthStore, withSessionLock } from '../store/auth';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const { state } = useLocation();
  const expired = useAuthStore(state => state.expired);
  const login = useAuthStore((state) => state.login);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      await withSessionLock(async () => {
        const response = await api.post('/auth/login', { email, password });
        login(response.data.user, response.data.token);
      });
      const notebookId: unknown = state?.notebookId;
      const destination = typeof notebookId === 'string' && /^[0-9a-f-]{36}$/i.test(notebookId)
        ? `/notebooks/${notebookId}`
        : '/dashboard';
      navigate(destination, { replace: true });
    } catch (err: any) {
      setError(err.response?.data?.error || 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="auth-shell">
      <div className="auth-theme"><ThemeButton /></div>
      <div className="auth-card">
        <div className="auth-brand"><span className="dashboard-book"><BookOpen size={19} /></span> SourcePilot</div>
        <h1>Login</h1>
        {expired && <div className="error" role="alert">Your session has expired. Please sign in again.</div>}
        {error && <div className="error" role="alert">{error}</div>}
        <form onSubmit={handleSubmit}>
          <div style={{ marginBottom: '16px' }}>
            <label htmlFor="login-email">Email</label>
            <input
              id="login-email"
              autoComplete="username"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              style={{ width: '100%', marginTop: '4px' }}
            />
          </div>
          <div style={{ marginBottom: '16px' }}>
            <label htmlFor="login-password">Password</label>
            <input
              id="login-password"
              autoComplete="current-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              style={{ width: '100%', marginTop: '4px' }}
            />
          </div>
          <button className="work-button work-primary" type="submit" disabled={loading} style={{ width: '100%' }}>
            {loading ? 'Logging in...' : 'Login'}
          </button>
        </form>
        <p style={{ marginTop: '16px', textAlign: 'center' }}>
          Don't have an account? <a href="/register">Register</a>
        </p>
      </div>
    </main>
  );
}
