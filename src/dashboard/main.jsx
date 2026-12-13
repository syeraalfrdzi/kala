import React from 'react';
import { createRoot } from 'react-dom/client';
import '../ui/tokens.css';
import './dashboard.css';
import App from './App.jsx';
import { DialogProvider } from '../ui/Dialog.jsx';

createRoot(document.getElementById('root')).render(<DialogProvider><App /></DialogProvider>);
