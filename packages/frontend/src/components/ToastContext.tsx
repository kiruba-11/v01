import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

type ToastKind = 'success' | 'error' | 'info' | 'warning';
type Toast = { id: number; message: string; type: ToastKind };
const ToastContext = createContext<{ showToast: (message: string, type?: ToastKind) => void } | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const sequence = useRef(0);
  const timers = useRef(new Map<number, number>());
  useEffect(() => {
    const active = timers.current;
    return () => { active.forEach(timer => window.clearTimeout(timer)); active.clear(); };
  }, []);
  function showToast(message: string, type: ToastKind = 'info') {
    const id = ++sequence.current;
    setToasts(current => [...current, { id, message, type }]);
    timers.current.set(id, window.setTimeout(() => {
      setToasts(current => current.filter(toast => toast.id !== id));
      timers.current.delete(id);
    }, 3500));
  }
  return <ToastContext.Provider value={{ showToast }}>
    {children}
    <div className="work-toasts" aria-live="polite">
      {toasts.map(toast => <div key={toast.id} data-kind={toast.type}>{toast.message}</div>)}
    </div>
  </ToastContext.Provider>;
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast requires a ToastProvider');
  return context;
}
