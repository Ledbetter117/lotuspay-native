import React from 'react';
import ReactDOM from 'react-dom/client';
import { ErrorBoundary } from './components/ErrorBoundary';
import { App } from './App';
import './styles/lotus.css';

// Synchronously apply persisted botanical theme BEFORE first paint (zero 3 a.m. night-shift white flash!)
const THEME_META: Record<string, string> = {
  'lotus-dawn': '#B32266',
  'lavender-lotus': '#6D28D9',
  'jade-pond': '#0D6E64',
  'moonlit-lotus': '#140D1B',
};
try {
  const savedTheme = localStorage.getItem('lotuspay_theme_v1');
  if (savedTheme && Object.prototype.hasOwnProperty.call(THEME_META, savedTheme)) {
    document.documentElement.setAttribute('data-theme', savedTheme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', THEME_META[savedTheme]!);
  }
} catch {
  // Restricted storage fallback
}

// Register SW relative to document base URI so the PWA works at '/' AND GitHub Pages sub-paths ('/lotuspay/')
const isNativeShell =
  typeof window !== 'undefined' &&
  ('Capacitor' in window || '__TAURI_INTERNALS__' in window);

if (import.meta.env.PROD && !isNativeShell && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    const swUrl = new URL('sw.js', document.baseURI).href;
    navigator.serviceWorker.register(swUrl).catch(() => undefined);
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
