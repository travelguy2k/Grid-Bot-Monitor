import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';
import { App } from './App';
import { isNative } from './platform/native';

if ('serviceWorker' in navigator) {
  if (isNative()) {
    // Earlier versions of the phone app registered a service worker, which kept showing the old
    // version after an update. Remove it and its caches, then load this version's own files.
    void navigator.serviceWorker.getRegistrations().then(async (regs) => {
      if (!regs.length) return;
      await Promise.all(regs.map((r) => r.unregister()));
      if ('caches' in window) for (const k of await caches.keys()) await caches.delete(k);
      if (navigator.serviceWorker.controller) location.reload();
    });
  } else if (import.meta.env.PROD && import.meta.env.MODE !== 'standalone') {
    void navigator.serviceWorker.register('./sw.js', { scope: './' });
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
