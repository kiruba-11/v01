import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AudioLines, LogOut, Palette, Settings, User } from 'lucide-react';
import { useAuthStore } from '../store/auth';

const links = [
  { id: 'account', label: 'Profile & Account', Icon: User },
  { id: 'appearance', label: 'Appearance & Theme', Icon: Palette },
  { id: 'speech', label: 'Text-to-speech preferences', Icon: AudioLines },
] as const;

export default function DashboardAccountMenu() {
  const user = useAuthStore(state => state.user);
  const logout = useAuthStore(state => state.logout);
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const name = user?.name?.trim();
  return <div className="dashboard-account-menu" ref={container} onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <button ref={trigger} type="button" className="work-button work-icon-button" aria-label="Settings"
      aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}><Settings size={17} aria-hidden="true" /></button>
    {open && <div className="dashboard-account-popover" id={id} role="group" aria-label="Account and settings">
      <div className="dashboard-menu-identity">
        <div className="dashboard-avatar" aria-hidden="true">{(name || user?.email || 'S').slice(0, 1).toUpperCase()}</div>
        <div><strong>{name || 'My account'}</strong>{user?.email && <small>{user.email}</small>}</div>
      </div>
      {links.map(({ id: section, label, Icon }) => <Link key={section} className="dashboard-menu-item"
        to={`/settings?section=${section}`} onClick={() => setOpen(false)}><Icon size={16} aria-hidden="true" />{label}</Link>)}
      <button className="dashboard-menu-item dashboard-menu-signout" type="button" onClick={logout}><LogOut size={16} aria-hidden="true" />Sign out</button>
    </div>}
  </div>;
}
