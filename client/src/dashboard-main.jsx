import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../public/locales.js';
import DashboardApp from './DashboardApp.jsx';
import './styles.css';
import './dashboard.css';

createRoot(document.getElementById('root')).render(<DashboardApp />);
