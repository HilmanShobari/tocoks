import "./afihub/bootstrap.js"; // afihub:auto
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { loadCatalog } from './catalog.js';
import './styles.css';

loadCatalog().then(() => createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
));
