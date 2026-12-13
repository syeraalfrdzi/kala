import React from 'react';
import { createRoot } from 'react-dom/client';
import '../ui/tokens.css';
import './popup.css';
import Popup from './Popup.tsx';

createRoot(document.getElementById('root')!).render(<Popup />);
