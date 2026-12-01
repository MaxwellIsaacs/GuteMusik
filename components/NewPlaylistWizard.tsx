import React, { useState } from 'react';
import { X, ArrowRight, HardDrives } from '@phosphor-icons/react';

export type NewPlaylistKind = 'local' | 'navidrome';

interface Props {
  /** Navidrome connected: the server option is offered. */
  canNavidrome: boolean;
  onClose: () => void;
  onCreate: (name: string, desc: string, kind: NewPlaylistKind) => void | Promise<void>;
}

const crumb = 'text-[10px] font-mono uppercase tracking-[0.25em] text-white/35';

/** Name, kind, description. GuteMusik (mixed) is the default kind. No backdrop blur: plain scrim. */
export const NewPlaylistWizard: React.FC<Props> = ({ canNavidrome, onClose, onCreate }) => {
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [kind, setKind] = useState<NewPlaylistKind>('local');
  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState(false);

  const finish = async () => {
    if (busy || !name.trim()) return;
    setBusy(true);
    try { await onCreate(name.trim(), desc.trim(), kind); } finally { setBusy(false); }
  };

  const option = (k: NewPlaylistKind, title: string, sub: string, mark: React.ReactNode, disabled = false) => (
    <button
      type="button"
      disabled={disabled}
      onClick={() => setKind(k)}
      className={`flex-1 text-left rounded-2xl border px-5 py-4 transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
        kind === k ? 'border-purple-400/60 bg-purple-500/10' : 'border-white/10 hover:border-white/25'
      }`}
    >
      <span className="flex items-center gap-2 text-sm text-white">{mark}{title}</span>
      <span className="block mt-1 text-xs text-white/40">{sub}</span>
    </button>
  );

  return (
    <div className="absolute inset-0 z-[100] flex items-center justify-center bg-black/85 p-8" onClick={(e) => e.stopPropagation()}>
      <div className="w-full max-w-2xl bg-[#0a0a0a] border border-white/10 rounded-3xl p-12 relative shadow-2xl overflow-hidden">
        <button onClick={onClose} className="absolute top-8 right-8 text-white/40 hover:text-white transition-colors"><X size={24} weight="light" /></button>
        {step === 1 ? (
          <div className="animate-in slide-in-from-right-8 fade-in duration-500">
            <p className={`${crumb} mb-4`}>New playlist · 01</p>
            <h1 className="text-5xl text-white mb-8 tracking-tight" style={{ fontFamily: 'var(--font-serif)' }}>Name your creation.</h1>
            <input
              autoFocus
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) setStep(2); }}
              placeholder="My Playlist..."
              className="w-full bg-transparent border-b border-white/20 text-4xl text-white placeholder:text-white/20 pb-4 focus:outline-none focus:border-white transition-colors"
            />
            <div className="mt-8 flex gap-3">
              {option('local', 'GuteMusik', 'Mixed: Navidrome and Spotify tracks. Kept on this device.',
                <span className="inline-flex gap-[3px]"><span className="w-[5px] h-[5px] rounded-full bg-white/60" /><span className="w-[5px] h-[5px] rounded-full bg-purple-400" /></span>)}
              {option('navidrome', 'Navidrome', canNavidrome ? 'On your server. Navidrome tracks only.' : 'Connect Navidrome to create server playlists.',
                <HardDrives size={13} weight="light" className="text-white/60" />, !canNavidrome)}
            </div>
            <div className="mt-10 flex justify-end">
              <button
                onClick={() => { if (name.trim()) setStep(2); }}
                disabled={!name.trim()}
                className="px-8 py-4 bg-white text-black rounded-full font-bold flex items-center gap-2 hover:scale-105 transition-transform disabled:opacity-40 disabled:hover:scale-100"
              >
                Next <ArrowRight size={18} weight="bold" />
              </button>
            </div>
          </div>
        ) : (
          <div className="animate-in slide-in-from-right-8 fade-in duration-500">
            <p className={`${crumb} mb-4`}>New playlist · 02 · {kind === 'local' ? 'GuteMusik' : 'Navidrome'}</p>
            <h1 className="text-5xl text-white mb-8 tracking-tight" style={{ fontFamily: 'var(--font-serif)' }}>Describe it.</h1>
            <textarea
              autoFocus
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              placeholder="Optional description..."
              rows={3}
              className="w-full bg-transparent border-b border-white/20 text-2xl text-white placeholder:text-white/20 pb-4 focus:outline-none focus:border-white transition-colors resize-none"
            />
            <div className="mt-12 flex justify-between">
              <button onClick={() => setStep(1)} className="px-6 py-4 text-white/40 hover:text-white font-bold transition-colors">Back</button>
              <button
                onClick={finish}
                disabled={busy}
                className="px-8 py-4 bg-white text-black rounded-full font-bold flex items-center gap-2 hover:scale-105 transition-transform disabled:opacity-50"
              >
                Finish <ArrowRight size={18} weight="bold" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
