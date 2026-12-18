import React, { useState } from 'react';
import {
  Mic,
  MicOff,
  Power,
  Minimize2,
  Maximize2,
  Captions,
  MessageSquare,
  Send,
} from 'lucide-react';
import { YunaState } from '../types';

interface VoiceDockProps {
  state: YunaState;
  audioLevel: number;
  micMuted: boolean;
  compact: boolean;
  showSubtitles: boolean;
  onToggleConnect: () => void;
  onToggleMute: () => void;
  onToggleCompact: () => void;
  onToggleSubtitles: () => void;
  onSendText: (text: string) => void;
}

export const VoiceDock: React.FC<VoiceDockProps> = ({
  state,
  audioLevel,
  micMuted,
  compact,
  showSubtitles,
  onToggleConnect,
  onToggleMute,
  onToggleCompact,
  onToggleSubtitles,
  onSendText,
}) => {
  const [textOpen, setTextOpen] = useState(false);
  const [draft, setDraft] = useState('');

  const isConnected = state !== 'disconnected';
  const statusLabel =
    state === 'disconnected'
      ? 'CONNECT MEMORY CORE TO AWAKEN MY VOICE'
      : state === 'connecting'
      ? 'AWAKENING VOICE CORE...'
      : state === 'speaking'
      ? 'YUNA IS SPEAKING'
      : state === 'thinking'
      ? 'THINKING...'
      : micMuted
      ? 'MIC MUTED'
      : 'LISTENING';

  const ringScale = 1 + Math.min(0.45, audioLevel * 0.65);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) return;
    onSendText(trimmed);
    setDraft('');
  };

  return (
    <div className="pointer-events-auto flex flex-col items-center gap-2.5 w-full max-w-xl px-4">
      {/* Status Pill */}
      <div className="victorian-glass rounded-full px-4 py-1 text-[10px] tracking-[0.2em] uppercase text-[#F5F2EB]/85">
        {statusLabel}
      </div>

      {/* Collapsible Text Input Bar */}
      {textOpen && (
        <form
          onSubmit={handleSubmit}
          className="victorian-glass w-full rounded-2xl px-3 py-2 flex items-center gap-2"
        >
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Type a prompt, code, or URL for Yuna..."
            className="flex-1 bg-transparent text-xs text-[#F5F2EB] placeholder:text-[#F5F2EB]/40 focus:outline-none"
          />
          <button
            type="submit"
            className="p-1.5 rounded-xl bg-[#D4AF37]/20 text-[#D4AF37] hover:bg-[#D4AF37]/30 transition"
            title="Send message"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </form>
      )}

      {/* Main Dock */}
      <div className="victorian-glass rounded-full px-3 py-2 flex items-center gap-2.5">
        <button
          onClick={onToggleMute}
          disabled={!isConnected}
          title={micMuted ? 'Unmute Mic' : 'Mute Mic'}
          className={`p-2.5 rounded-full transition ${
            micMuted
              ? 'bg-rose-500/20 text-rose-300'
              : 'bg-white/5 text-[#F5F2EB]/80 hover:bg-white/10'
          } disabled:opacity-35`}
        >
          {micMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
        </button>

        <button
          onClick={onToggleSubtitles}
          title="Toggle Subtitles"
          className={`p-2.5 rounded-full transition ${
            showSubtitles
              ? 'bg-[#D4AF37]/20 text-[#D4AF37]'
              : 'bg-white/5 text-[#F5F2EB]/80 hover:bg-white/10'
          }`}
        >
          <Captions className="w-4 h-4" />
        </button>

        {/* Voice Core Orb */}
        <div className="relative flex items-center justify-center mx-1">
          {isConnected && (
            <span
              className="absolute inset-0 rounded-full border border-[#D4AF37]/50 transition-transform duration-75 pointer-events-none"
              style={{ transform: `scale(${ringScale})` }}
            />
          )}
          <button
            onClick={onToggleConnect}
            title={isConnected ? 'Disconnect Yuna' : 'Connect Yuna'}
            className={`relative z-10 w-12 h-12 rounded-full flex items-center justify-center transition-all border ${
              isConnected
                ? 'bg-[#D4AF37]/25 border-[#D4AF37] text-[#F5F2EB] shadow-[0_0_24px_rgba(212,175,55,0.45)]'
                : 'bg-white/10 border-white/20 text-[#F5F2EB]/80 hover:border-[#D4AF37]/60'
            }`}
          >
            <Power className="w-5 h-5" />
          </button>
        </div>

        <button
          onClick={() => setTextOpen((v) => !v)}
          title="Type Prompt"
          className={`p-2.5 rounded-full transition ${
            textOpen
              ? 'bg-[#D4AF37]/20 text-[#D4AF37]'
              : 'bg-white/5 text-[#F5F2EB]/80 hover:bg-white/10'
          }`}
        >
          <MessageSquare className="w-4 h-4" />
        </button>

        <button
          onClick={onToggleCompact}
          title={compact ? 'Expand to Studio Mode' : 'Compact Companion Mode'}
          className="p-2.5 rounded-full bg-white/5 text-[#F5F2EB]/80 hover:bg-white/10 transition"
        >
          {compact ? <Maximize2 className="w-4 h-4" /> : <Minimize2 className="w-4 h-4" />}
        </button>
      </div>
    </div>
  );
};
