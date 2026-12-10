import AuthCard from '../components/AuthCard';
import React, { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AlertTriangle, Eye, EyeOff, LoaderCircle, Lock, Mail } from 'lucide-react';
import api, { apiErrorMessage } from '../lib/api';
import { useAuthStore, withSessionLock, type Session } from '../store/auth';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const state: unknown = useLocation().state;
  const expired = useAuthStore(state => state.expired);
  const login = useAuthStore((state) => state.login);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      await withSessionLock(async () => {
        const response = await api.post<Session>('/auth/login', { email, password });
        login(response.data.user, response.data.token);
      });
      const notebookId = state && typeof state === 'object' && 'notebookId' in state ? state.notebookId : undefined;
      const destination = typeof notebookId === 'string' && /^[0-9a-f-]{36}$/i.test(notebookId)
        ? `/notebooks/${notebookId}`
        : '/dashboard';
      navigate(destination, { replace: true });
    } catch (error) {
      setError(apiErrorMessage(error, 'Login failed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthCard title="Welcome back" description="Sign in to your account">
      {expired && <p className="login-alert" role="alert"><AlertTriangle size={17} aria-hidden="true" />Your session has expired. Please sign in again.</p>}
      {error && <p className="login-alert" role="alert"><AlertTriangle size={17} aria-hidden="true" />{error}</p>}

      <form className="login-form" onSubmit={event => { void handleSubmit(event); }}>
        <div className="login-field">
          <label htmlFor="login-email">Email</label>
          <div className="login-input">
            <Mail size={18} aria-hidden="true" />
            <input id="login-email" autoComplete="username" type="email" placeholder="Email address"
              value={email} onChange={event => setEmail(event.target.value)} required />
          </div>
        </div>
        <div className="login-field">
          <label htmlFor="login-password">Password</label>
          <div className="login-input">
            <Lock size={18} aria-hidden="true" />
            <input id="login-password" autoComplete="current-password" type={showPassword ? 'text' : 'password'}
              placeholder="Password" value={password} onChange={event => setPassword(event.target.value)} required />
            <button className="login-visibility" type="button" aria-label={showPassword ? 'Hide password' : 'Show password'}
              onClick={() => setShowPassword(visible => !visible)}>
              {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>
          </div>
        </div>
        <button className="work-button work-primary login-submit" type="submit" disabled={loading}>
          {loading && <LoaderCircle size={18} aria-hidden="true" />}
          {loading ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </AuthCard>
  );
}
