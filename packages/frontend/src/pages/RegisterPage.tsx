import AuthCard from '../components/AuthCard';
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api, { apiErrorMessage } from '../lib/api';
import { AlertTriangle, Eye, EyeOff, LoaderCircle, Lock, Mail, User } from 'lucide-react';
import { useAuthStore, withSessionLock, type Session } from '../store/auth';

export default function RegisterPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const login = useAuthStore((state) => state.login);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      await withSessionLock(async () => {
        const response = await api.post<Session>('/auth/register', { email, password, name });
        login(response.data.user, response.data.token);
      });
      navigate('/dashboard');
    } catch (error) {
      setError(apiErrorMessage(error, 'Registration failed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthCard title="Create account" description="Sign up for SourcePilot">
      {error && <p className="login-alert" role="alert"><AlertTriangle size={17} aria-hidden="true" />{error}</p>}
      <form className="login-form" onSubmit={event => { void handleSubmit(event); }}>
        <div className="login-field">
          <label htmlFor="register-name">Name</label>
          <div className="login-input">
            <User size={18} aria-hidden="true" />
            <input id="register-name" autoComplete="name" placeholder="Name"
              value={name} onChange={event => setName(event.target.value)} />
          </div>
        </div>
        <div className="login-field">
          <label htmlFor="register-email">Email</label>
          <div className="login-input">
            <Mail size={18} aria-hidden="true" />
            <input id="register-email" autoComplete="username" type="email" placeholder="Email address"
              value={email} onChange={event => setEmail(event.target.value)} required />
          </div>
        </div>
        <div className="login-field">
          <label htmlFor="register-password">Password</label>
          <div className="login-input">
            <Lock size={18} aria-hidden="true" />
            <input id="register-password" autoComplete="new-password" type={showPassword ? 'text' : 'password'}
              placeholder="At least 8 characters" minLength={8} value={password}
              onChange={event => setPassword(event.target.value)} required />
            <button className="login-visibility" type="button" aria-label={showPassword ? 'Hide password' : 'Show password'}
              onClick={() => setShowPassword(visible => !visible)}>
              {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>
          </div>
        </div>
        <button className="work-button work-primary login-submit" type="submit" disabled={loading}>
          {loading && <LoaderCircle size={18} aria-hidden="true" />}
          {loading ? 'Creating account…' : 'Create account'}
        </button>
      </form>
    </AuthCard>
  );
}
