import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { adoptSessionFromLocation } from './session.ts';
import './styles.css';

// The email link can land here with the session in the URL hash. Before the
// first render, so the app never paints a sign-in screen to someone who has
// just signed in.
adoptSessionFromLocation();

const root = document.getElementById('root');
if (root === null) throw new Error('Missing #root element.');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
