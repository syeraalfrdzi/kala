import React from 'react';
import { createRoot } from 'react-dom/client';
import '../ui/tokens.css';
import './dashboard.css';
import App from './App.tsx';
import { DialogProvider } from '../ui/Dialog.tsx';

createRoot(document.getElementById('root')!).render(
  <DialogProvider>
    <App />
  </DialogProvider>
);
