import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {FirebaseErrorBoundary} from './components/FirebaseErrorBoundary.tsx';
import './index.css';

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    if (import.meta.env.DEV) {
      // Ensure stale SW caches never mix Vite pre-bundled React dependency hashes in dev
      navigator.serviceWorker.getRegistrations().then((regs) => {
        regs.forEach((reg) => void reg.unregister());
      }).catch(() => undefined);
      if ('caches' in window) {
        caches.keys().then((keys) => {
          keys.forEach((k) => void caches.delete(k));
        }).catch(() => undefined);
      }
    } else {
      navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    }
  });
}

createRoot(document.getElementById('root')!).render(
  <FirebaseErrorBoundary>
    <App />
  </FirebaseErrorBoundary>
);
