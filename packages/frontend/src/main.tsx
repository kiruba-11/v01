import React, { lazy, Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { QueryClientProvider, QueryClient } from '@tanstack/react-query';
import { ThemeProvider } from './context/ThemeContext';
import './styles/fonts.css';
import './styles/globals.css';
import './styles/workspace.css';
import { useAuthStore } from './store/auth';
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import DashboardPage from './pages/DashboardPage';
const NotebookPage = lazy(() => import('./pages/NotebookPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const ShareView = lazy(() => import('./pages/ShareView'));

const queryClient = new QueryClient();
useAuthStore.subscribe((state, previous) => {
  if (state.token !== previous.token) queryClient.clear();
});

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <Suspense fallback={<div className="loading" role="status">Loading…</div>}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/notebooks/:id" element={<NotebookPage />} />
              <Route path="/share/:type/:token" element={<ShareView />} />
              <Route path="/" element={<DashboardPage />} />
            </Routes>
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
