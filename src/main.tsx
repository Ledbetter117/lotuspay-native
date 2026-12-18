import React from 'react';
import ReactDOM from 'react-dom/client';
import { z } from 'zod';
import { ErrorBoundary } from './components/ErrorBoundary';
import { App } from './App';
import './styles/lotus.css';

// Defense-in-depth alongside src/engine/schema.ts: keep Zod JIT disabled under strict CSP (LP-44)
z.config({ jitless: true });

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

declare global {
  interface Window {
    __lotusSwRegState?: 'pending' | 'registered' | 'failed' | 'unsupported';
  }
}

if (import.meta.env.PROD && !isNativeShell && 'serviceWorker' in navigator) {
  window.__lotusSwRegState = 'pending';
  const registerSw = () => {
    const swUrl = new URL('sw.js', document.baseURI).href;
    navigator.serviceWorker
      .register(swUrl)
      .then(() => {
        window.__lotusSwRegState = 'registered';
        window.dispatchEvent(new Event('lotuspay:sw-status-change'));
      })
      .catch(() => {
        window.__lotusSwRegState = 'failed';
        window.dispatchEvent(new Event('lotuspay:sw-status-change'));
      });
  };
  if (document.readyState === 'complete') {
    registerSw();
  } else {
    window.addEventListener('load', registerSw, { once: true });
  }
} else if (typeof window !== 'undefined') {
  window.__lotusSwRegState = 'unsupported';
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
