import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import SourcePilotLogo from './SourcePilotLogo';
import ThemeButton from './ThemeButton';
import '../styles/login.css';

export default function AuthCard({ title, description, children }: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return <main className="auth-shell login-shell">
    <div className="auth-theme"><ThemeButton /></div>
    <section className="auth-card login-card" aria-labelledby="auth-title">
      <div className="auth-brand"><SourcePilotLogo /> SourcePilot</div>
      <header className="login-heading">
        <h1 id="auth-title">{title}</h1>
        <p>{description}</p>
      </header>
      <nav className="login-modes" aria-label="Account access">
        <NavLink to="/login" end>Login</NavLink>
        <NavLink to="/register" end>Sign up</NavLink>
      </nav>
      {children}
    </section>
  </main>;
}
