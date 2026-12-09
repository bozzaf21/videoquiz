import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';

const pingServer = () => fetch('/api/ping', { method: 'POST' }).catch(() => {});
pingServer();
window.setInterval(pingServer, 5000);
window.addEventListener('pagehide', () => {
  navigator.sendBeacon?.('/api/bye');
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
