import React from 'react';
import ReactDOM from 'react-dom/client';
import './src/index.css';
import App from './App';
import { ServerProvider } from './context/ServerContext';
import { LibraryProvider } from './context/LibraryContext';
import { AudioProvider } from './context/AudioContext';
import { LocalPlaylistsProvider } from './context/LocalPlaylistsContext';
import { installWindowHiddenTracking } from './hooks/windowHidden';

installWindowHiddenTracking();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <ServerProvider>
      <LibraryProvider>
        <LocalPlaylistsProvider>
          <AudioProvider>
            <App />
          </AudioProvider>
        </LocalPlaylistsProvider>
      </LibraryProvider>
    </ServerProvider>
  </React.StrictMode>
);