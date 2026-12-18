import React from 'react';
import { Loader2, CheckCircle2, AlertCircle, X } from 'lucide-react';
import { AgentToast } from '../types';

interface ActionToastProps {
  toasts: AgentToast[];
  onCancel: (id: string) => void;
}

export const ActionToast: React.FC<ActionToastProps> = ({ toasts, onCancel }) => {
  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-5 left-5 z-40 flex flex-col gap-2 max-w-xs pointer-events-auto">
      {toasts.map((t) => (
        <div key={t.id} className="victorian-glass rounded-xl px-3.5 py-2.5 flex items-start gap-2.5">
          {t.status === 'running' ? (
            <Loader2 className="w-4 h-4 text-[#D4AF37] animate-spin shrink-0 mt-0.5" />
          ) : t.status === 'completed' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          )}
          <div className="flex-1 min-w-0">
            <p className="text-xs font-medium text-[#F5F2EB] truncate">{t.title}</p>
            <p className="text-[11px] text-[#F5F2EB]/65 truncate">{t.detail}</p>
          </div>
          {t.status === 'running' && (
            <button
              onClick={() => onCancel(t.id)}
              className="p-1 rounded hover:bg-white/10 text-[#F5F2EB]/60"
              title="Cancel action"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      ))}
    </div>
  );
};
