import React from 'react';
import { Monitor, AppWindow, X } from 'lucide-react';
import { ScreenSourceItem } from '../types';

interface ScreenShareModalProps {
  open: boolean;
  sources: ScreenSourceItem[];
  loading: boolean;
  onSelect: (source: ScreenSourceItem) => void;
  onClose: () => void;
}

export const ScreenShareModal: React.FC<ScreenShareModalProps> = ({
  open,
  sources,
  loading,
  onSelect,
  onClose,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="victorian-glass w-full max-w-3xl rounded-2xl p-5 flex flex-col gap-4 max-h-[82vh]">
        <div className="flex items-center justify-between border-b border-[#D4AF37]/20 pb-3">
          <div>
            <h2 className="text-sm font-semibold tracking-wider uppercase text-[#F5F2EB]">
              Choose What Yuna Can See
            </h2>
            <p className="text-xs text-[#F5F2EB]/60 mt-0.5">
              Select a screen or application window to stream at 1 FPS.
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-[#F5F2EB]/70"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {loading ? (
          <div className="py-16 text-center text-xs tracking-widest uppercase text-[#F5F2EB]/60">
            Scanning displays & windows...
          </div>
        ) : sources.length === 0 ? (
          <div className="py-12 text-center text-xs text-[#F5F2EB]/60">
            No screens or windows are available to share.
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 overflow-y-auto pr-1">
            {sources.map((src) => (
              <button
                key={src.id}
                onClick={() => onSelect(src)}
                className="group text-left rounded-xl overflow-hidden border border-white/10 hover:border-[#D4AF37]/60 bg-black/35 transition flex flex-col"
              >
                <div className="aspect-video w-full bg-black/60 overflow-hidden">
                  <img
                    src={src.thumbnailDataUrl}
                    alt={src.name}
                    className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform"
                  />
                </div>
                <div className="px-2.5 py-2 flex items-center gap-1.5">
                  {src.type === 'screen' ? (
                    <Monitor className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
                  ) : (
                    <AppWindow className="w-3.5 h-3.5 text-[#F5F2EB]/70 shrink-0" />
                  )}
                  <span className="text-xs text-[#F5F2EB]/90 truncate">{src.name}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
