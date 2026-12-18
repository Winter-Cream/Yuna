import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Copy, Check } from 'lucide-react';
import { TranscriptEntry } from '../types';

interface TranscriptDrawerProps {
  visible: boolean;
  entries: TranscriptEntry[];
}

export const TranscriptDrawer: React.FC<TranscriptDrawerProps> = ({ visible, entries }) => {
  const [expanded, setExpanded] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  if (!visible || entries.length === 0) return null;

  const latest = entries[entries.length - 1];
  const shown = expanded ? entries.slice(-10) : [latest];

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <div className="pointer-events-auto w-full max-w-2xl px-4">
      <div className="victorian-glass rounded-2xl px-4 py-2.5 flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-[0.2em] text-[#D4AF37]/80">
            Live Transcript
          </span>
          <button
            onClick={() => setExpanded((v) => !v)}
            className="text-[#F5F2EB]/60 hover:text-[#F5F2EB] transition"
            title={expanded ? 'Collapse' : 'Expand history'}
          >
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
        </div>

        <div className="flex flex-col gap-1.5 max-h-36 overflow-y-auto pr-1">
          {shown.map((entry) => (
            <div key={entry.id} className="flex items-start justify-between gap-2 text-xs">
              <p className="leading-relaxed">
                <span
                  className={`font-semibold mr-1.5 ${
                    entry.role === 'yuna' ? 'text-[#D4AF37]' : 'text-emerald-300'
                  }`}
                >
                  {entry.role === 'yuna' ? 'Yuna:' : 'You:'}
                </span>
                <span className="text-[#F5F2EB]/90 whitespace-pre-wrap">{entry.text}</span>
              </p>
              <button
                onClick={() => handleCopy(entry.id, entry.text)}
                className="p-1 rounded hover:bg-white/10 text-[#F5F2EB]/50 shrink-0"
                title="Copy"
              >
                {copiedId === entry.id ? (
                  <Check className="w-3 h-3 text-emerald-400" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
