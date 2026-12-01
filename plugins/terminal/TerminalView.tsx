import React, { useEffect, useRef, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';

// ── Module-level singleton: keeps PTY alive across navigations ──
// Only the PTY process and a small output buffer live here.
// The xterm UI is created/destroyed with the component.

interface Session {
  id: string;
  dir: string;
  alive: boolean;
  buffer: string[];
  /** Unsubscribe for the buffer-capture listener (active while xterm is detached). */
  bufferUnsub: (() => void) | null;
}

let session: Session | null = null;

// ── Component ──

export const TerminalView: React.FC = () => {
  const containerRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const [status, setStatus] = useState<'loading' | 'no-dir' | 'starting' | 'connected' | 'ended'>('loading');
  const [musicDir, setMusicDir] = useState('');

  useEffect(() => {
    let disposed = false;
    let outputUnsub: (() => void) | null = null;
    let exitUnsub: (() => void) | null = null;
    let resizeObs: ResizeObserver | null = null;
    let resizeRaf = 0;

    (async () => {
      // 1. Get music dir
      let dir = '';
      try {
        dir = await Promise.race([
          invoke<string>('downloader_get_music_dir'),
          new Promise<string>((_, reject) => setTimeout(() => reject('timeout'), 2000)),
        ]);
      } catch { /* noop */ }

      if (disposed) return;
      if (!dir) { setStatus('no-dir'); return; }
      setMusicDir(dir);

      if (!containerRef.current) return;

      // 2. Reuse existing session or create new one
      const needsSpawn = !session?.alive;
      if (!session || !session.alive) {
        session = { id: `terminal-${Date.now()}`, dir, alive: false, buffer: [], bufferUnsub: null };
      }
      const s = session;
      sessionRef.current = s;

      // Stop the buffer-capture listener — we're taking over output rendering
      s.bufferUnsub?.();
      s.bufferUnsub = null;

      if (disposed) return;
      setStatus(needsSpawn ? 'starting' : 'connected');

      // 3. Create xterm
      const term = new Terminal({
        cursorBlink: true,
        cursorStyle: 'bar',
        cursorWidth: 2,
        fontFamily: '"JetBrains Mono", "Fira Code", "SF Mono", Menlo, monospace',
        fontSize: 13,
        lineHeight: 1.4,
        letterSpacing: 0.3,
        scrollback: 5000,
        smoothScrollDuration: 80,
        theme: {
          background: '#08080a',
          foreground: '#d4d4d8',
          cursor: '#c4b5fd',
          cursorAccent: '#08080a',
          selectionBackground: '#7c3aed40',
          selectionForeground: '#fafafa',
          black: '#18181b',
          red: '#fb7185',
          green: '#6ee7b7',
          yellow: '#fcd34d',
          blue: '#93c5fd',
          magenta: '#c4b5fd',
          cyan: '#67e8f9',
          white: '#d4d4d8',
          brightBlack: '#71717a',
          brightRed: '#fda4af',
          brightGreen: '#a7f3d0',
          brightYellow: '#fde68a',
          brightBlue: '#bfdbfe',
          brightMagenta: '#ddd6fe',
          brightCyan: '#a5f3fc',
          brightWhite: '#fafafa',
        },
        allowProposedApi: true,
      });

      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(containerRef.current);
      try { term.loadAddon(new WebglAddon()); } catch { /* canvas fallback */ }
      fit.fit();

      xtermRef.current = term;
      fitRef.current = fit;

      // 4. Replay buffered output from while we were away
      for (const chunk of s.buffer) {
        term.write(chunk);
      }
      s.buffer.length = 0;

      if (disposed) { term.dispose(); return; }

      // 5. Wire live output → xterm
      outputUnsub = await listen<string>(`terminal-output-${s.id}`, (e) => {
        term.write(e.payload);
      });

      if (disposed) { outputUnsub(); term.dispose(); return; }

      // 6. Wire exit
      exitUnsub = await listen(`terminal-exit-${s.id}`, () => {
        s.alive = false;
        setStatus('ended');
      });

      if (disposed) { outputUnsub(); exitUnsub(); term.dispose(); return; }

      // 7. Wire input
      term.onData((data) => {
        if (s.alive) {
          invoke('terminal_write', { id: s.id, data });
        }
      });

      // 8. Resize (RAF-batched)
      resizeObs = new ResizeObserver(() => {
        cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(() => {
          fit.fit();
          if (s.alive) {
            invoke('terminal_resize', { id: s.id, cols: term.cols, rows: term.rows });
          }
        });
      });
      resizeObs.observe(containerRef.current);

      // 9. Spawn if needed
      if (needsSpawn) {
        try {
          await invoke('terminal_spawn', { id: s.id, cwd: dir, cols: term.cols, rows: term.rows });
          s.alive = true;
          if (!disposed) setStatus('connected');

          // Auto-launch claude
          setTimeout(() => {
            if (s.alive) invoke('terminal_write', { id: s.id, data: 'claude --continue\n' });
          }, 400);
        } catch (e) {
          console.error('terminal_spawn failed:', e);
          if (!disposed) setStatus('ended');
        }
      }
    })();

    return () => {
      disposed = true;
      cancelAnimationFrame(resizeRaf);
      resizeObs?.disconnect();

      // Tear down xterm UI
      outputUnsub?.();
      exitUnsub?.();
      xtermRef.current?.dispose();
      xtermRef.current = null;
      fitRef.current = null;

      // If process is still alive, start buffering output so nothing is lost
      const s = session;
      if (s?.alive) {
        listen<string>(`terminal-output-${s.id}`, (e) => {
          s.buffer.push(e.payload);
          if (s.buffer.length > 5000) s.buffer.splice(0, 2500);
        }).then((unsub) => {
          // Only store if this is still the active session
          if (session === s) {
            s.bufferUnsub = unsub;
          } else {
            unsub();
          }
        });
      }
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleRestart = useCallback(async () => {
    // Kill old session completely
    const old = session;
    if (old) {
      old.bufferUnsub?.();
      old.bufferUnsub = null;
      if (old.alive) {
        old.alive = false;
        await invoke('terminal_kill', { id: old.id });
      }
      session = null;
    }

    const dir = musicDir;
    if (!dir) return;

    // Create fresh session
    const s: Session = { id: `terminal-${Date.now()}`, dir, alive: false, buffer: [], bufferUnsub: null };
    session = s;
    sessionRef.current = s;

    setStatus('starting');

    const term = xtermRef.current;
    if (!term) return;
    term.clear();

    // Re-wire output to existing xterm
    const outputUnsub = await listen<string>(`terminal-output-${s.id}`, (e) => {
      term.write(e.payload);
    });
    // Store so cleanup can find it
    s.bufferUnsub = outputUnsub; // temporarily reuse field; cleanup will swap

    const exitUnsub = await listen(`terminal-exit-${s.id}`, () => {
      s.alive = false;
      setStatus('ended');
    });

    const fit = fitRef.current;
    if (fit) fit.fit();

    try {
      await invoke('terminal_spawn', { id: s.id, cwd: dir, cols: term.cols, rows: term.rows });
      s.alive = true;
      setStatus('connected');

      setTimeout(() => {
        if (s.alive) invoke('terminal_write', { id: s.id, data: 'claude --continue\n' });
      }, 400);
    } catch (e) {
      console.error('restart spawn failed:', e);
      setStatus('ended');
      outputUnsub();
      exitUnsub();
    }
  }, [musicDir]);

  const showTerminal = status === 'starting' || status === 'connected' || status === 'ended';
  const statusColor = status === 'connected' ? 'bg-emerald-400' : status === 'starting' ? 'bg-amber-400 animate-pulse' : 'bg-white/20';
  const statusLabel = status === 'connected' ? 'Live' : status === 'starting' ? 'Starting' : 'Ended';

  return (
    <div className="flex flex-col gap-3" style={{ height: 'calc(100vh - 200px)' }}>
      {status === 'loading' && (
        <div className="flex-1 flex items-center justify-center">
          <div className="flex items-center gap-3">
            <div className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-pulse" />
            <span className="text-white/30 text-sm tracking-wide">Loading</span>
          </div>
        </div>
      )}

      {status === 'no-dir' && (
        <div className="flex-1 flex items-center justify-center">
          <div className="max-w-sm text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-violet-500/10 flex items-center justify-center">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-violet-400">
                <path d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
              </svg>
            </div>
            <div>
              <p className="text-white/70 text-sm font-medium mb-1">No music directory</p>
              <p className="text-white/30 text-xs leading-relaxed">
                Set your library path in Settings &rarr; Downloads first.
              </p>
            </div>
          </div>
        </div>
      )}

      {showTerminal && (
        <div className="flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-violet-500/15 flex items-center justify-center">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-violet-400">
                <polyline points="4 17 10 11 4 5" />
                <line x1="12" y1="19" x2="20" y2="19" />
              </svg>
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-tight text-white/90">Claude</h1>
              <p className="text-[11px] text-white/30 font-mono truncate max-w-[300px]">{musicDir}</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5 text-[11px] text-white/40">
              <span className={`w-1.5 h-1.5 rounded-full ${statusColor}`} />
              {statusLabel}
            </span>
            <button
              onClick={handleRestart}
              className="px-2.5 py-1 text-[11px] text-white/40 hover:text-white/80 bg-white/[0.04] hover:bg-white/[0.08] rounded-lg transition-colors"
            >
              Restart
            </button>
          </div>
        </div>
      )}

      <div
        ref={containerRef}
        className={`terminal-container flex-1 min-h-0 rounded-xl overflow-hidden ${showTerminal ? '' : 'hidden'}`}
        style={{ padding: '14px 16px' }}
      />
    </div>
  );
};
