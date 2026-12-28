import '@kiwi-wallet/ui/styles.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.tsx';
import { refresh } from './wallet.ts';

const container = document.getElementById('root');
if (!container) throw new Error('This page has no #root element');

void refresh();
createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
