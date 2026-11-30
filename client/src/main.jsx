import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../public/locales.js';
import StorefrontApp from './StorefrontApp.jsx';
import './styles.css';

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <StorefrontApp />
  </React.StrictMode>
);
