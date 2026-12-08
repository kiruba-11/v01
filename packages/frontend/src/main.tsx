import React, { lazy, Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { QueryClientProvider, QueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { ThemeProvider } from './context/ThemeContext';
import './styles/fonts.css';
import './styles/globals.css';
import './styles/workspace.css';
import { restoreSession, useAuthStore } from './store/auth';
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import DashboardPage from './pages/DashboardPage';
const NotebookPage = lazy(() => import('./pages/NotebookPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const ShareView = lazy(() => import('./pages/ShareView'));

const queryClient = new QueryClient({ defaultOptions: { queries: {
  retry: (count, error) => {
    const status = isAxiosError(error) ? error.response?.status : undefined;
    return status !== 401 && status !== 403 && count < 3;
  },
} } });
useAuthStore.subscribe((state, previous) => {
  if (state.revision !== previous.revision) queryClient.clear();
});

void restoreSession();

function App() {
  const ready = useAuthStore(state => state.ready);
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <Suspense fallback={<div className="loading" role="status">Loading…</div>}>
            {ready ? <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/notebooks/:id" element={<NotebookPage />} />
              <Route path="/share/:type/:token" element={<ShareView />} />
              <Route path="/" element={<DashboardPage />} />
            </Routes> : <div className="loading" role="status">Restoring session…</div>}
          </Suspense>
        </BrowserRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
