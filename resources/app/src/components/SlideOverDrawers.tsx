import React, { useState } from 'react';
import { X, Search, Trash2, Sparkles, Upload } from 'lucide-react';
import { DrawerTab, YunaSettings } from '../types';
import { MemoryItem } from '../lib/memoryTypes';

interface SlideOverDrawersProps {
  activeTab: DrawerTab;
  memories: MemoryItem[];
  settings: YunaSettings;
  audioInputs: MediaDeviceInfo[];
  audioOutputs: MediaDeviceInfo[];
  onClose: () => void;
  onDeleteMemory: (id: string) => void;
  onSelectTopic: (prompt: string) => void;
  onUpdateSettings: (patch: Partial<YunaSettings>) => void;
}

const TOPICS = [
  'Summarize what is currently on my screen',
  'Open YouTube and search for lo-fi study beats',
  'Help me organize my tasks for today',
  'Speak to me in Japanese with a cute tone',
];

export const SlideOverDrawers: React.FC<SlideOverDrawersProps> = ({
  activeTab,
  memories,
  settings,
  audioInputs,
  audioOutputs,
  onClose,
  onDeleteMemory,
  onSelectTopic,
  onUpdateSettings,
}) => {
  const [query, setQuery] = useState('');

  if (!activeTab) return null;

  const filteredMemories = memories.filter(
    (m) =>
      m.text.toLowerCase().includes(query.toLowerCase()) ||
      m.category.toLowerCase().includes(query.toLowerCase())
  );

  const handleFileUpload = (
    e: React.ChangeEvent<HTMLInputElement>,
    kind: 'vrm' | 'idle' | 'thinking' | 'speaking'
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    if (kind === 'vrm') {
      onUpdateSettings({ vrmUrl: url, avatarMode: 'vrm' });
    } else {
      onUpdateSettings({
        customVideos: { ...settings.customVideos, [kind]: url },
        avatarMode: 'video',
      });
    }
  };

  return (
    <div className="fixed inset-y-0 right-0 z-40 w-full max-w-sm p-4 pointer-events-auto">
      <div className="victorian-glass h-full rounded-2xl p-5 flex flex-col gap-4">
        <div className="flex items-center justify-between border-b border-[#D4AF37]/20 pb-3">
          <h2 className="text-xs font-semibold uppercase tracking-[0.22em] text-[#D4AF37]">
            {activeTab}
          </h2>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-[#F5F2EB]/70"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {activeTab === 'topics' && (
          <div className="flex flex-col gap-2.5 overflow-y-auto">
            {TOPICS.map((t) => (
              <button
                key={t}
                onClick={() => {
                  onSelectTopic(t);
                  onClose();
                }}
                className="text-left p-3 rounded-xl bg-white/5 hover:bg-[#D4AF37]/15 border border-white/10 hover:border-[#D4AF37]/40 transition flex items-start gap-2.5"
              >
                <Sparkles className="w-4 h-4 text-[#D4AF37] shrink-0 mt-0.5" />
                <span className="text-xs text-[#F5F2EB]/90 leading-relaxed">{t}</span>
              </button>
            ))}
          </div>
        )}

        {activeTab === 'recalls' && (
          <div className="flex flex-col gap-3 flex-1 min-h-0">
            <div className="flex items-center gap-2 bg-black/30 border border-white/10 rounded-xl px-3 py-2">
              <Search className="w-3.5 h-3.5 text-[#F5F2EB]/40" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search memories..."
                className="bg-transparent text-xs text-[#F5F2EB] placeholder:text-[#F5F2EB]/40 focus:outline-none w-full"
              />
            </div>

            <div className="flex-1 overflow-y-auto flex flex-col gap-2 pr-1">
              {filteredMemories.length === 0 ? (
                <p className="text-xs text-[#F5F2EB]/50 text-center py-8">No memories found.</p>
              ) : (
                filteredMemories.map((m) => (
                  <div
                    key={m.id}
                    className="p-3 rounded-xl bg-white/5 border border-white/10 flex items-start justify-between gap-2"
                  >
                    <div>
                      <span className="text-[10px] uppercase tracking-wider text-[#D4AF37]">
                        {m.category}
                      </span>
                      <p className="text-xs text-[#F5F2EB]/90 mt-1">{m.text}</p>
                    </div>
                    <button
                      onClick={() => onDeleteMemory(m.id)}
                      className="p-1 rounded hover:bg-rose-500/20 text-[#F5F2EB]/40 hover:text-rose-300"
                      title="Delete memory"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {activeTab === 'settings' && (
          <div className="flex flex-col gap-4 overflow-y-auto pr-1 text-xs">
            <div>
              <label className="text-[10px] uppercase tracking-wider text-[#D4AF37]">
                Avatar Mode
              </label>
              <div className="grid grid-cols-2 gap-2 mt-1.5">
                {(['video', 'vrm'] as const).map((m) => (
                  <button
                    key={m}
                    onClick={() => onUpdateSettings({ avatarMode: m })}
                    className={`py-2 rounded-xl border transition uppercase tracking-wider text-[11px] ${
                      settings.avatarMode === m
                        ? 'bg-[#D4AF37]/20 border-[#D4AF37] text-[#F5F2EB]'
                        : 'bg-white/5 border-white/10 text-[#F5F2EB]/60'
                    }`}
                  >
                    {m === 'video' ? 'Video Loops' : '3D VRM'}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="text-[10px] uppercase tracking-wider text-[#D4AF37]">
                Custom Avatar Files
              </label>
              <div className="grid grid-cols-2 gap-2 mt-1.5">
                {(['idle', 'thinking', 'speaking', 'vrm'] as const).map((kind) => (
                  <label
                    key={kind}
                    className="cursor-pointer flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-[11px]"
                  >
                    <Upload className="w-3 h-3 text-[#D4AF37]" />
                    <span className="capitalize">{kind}</span>
                    <input
                      type="file"
                      accept={kind === 'vrm' ? '.vrm' : 'video/mp4,video/webm'}
                      className="hidden"
                      onChange={(e) => handleFileUpload(e, kind)}
                    />
                  </label>
                ))}
              </div>
            </div>

            <div>
              <label className="text-[10px] uppercase tracking-wider text-[#D4AF37]">
                Microphone Input
              </label>
              <select
                value={settings.inputDeviceId}
                onChange={(e) => onUpdateSettings({ inputDeviceId: e.target.value })}
                className="mt-1.5 w-full bg-black/40 border border-white/15 rounded-xl px-2.5 py-2 text-xs text-[#F5F2EB]"
              >
                <option value="">Default Microphone</option>
                {audioInputs.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || `Mic ${d.deviceId.slice(0, 6)}`}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[10px] uppercase tracking-wider text-[#D4AF37]">
                Speaker Output
              </label>
              <select
                value={settings.outputDeviceId}
                onChange={(e) => onUpdateSettings({ outputDeviceId: e.target.value })}
                className="mt-1.5 w-full bg-black/40 border border-white/15 rounded-xl px-2.5 py-2 text-xs text-[#F5F2EB]"
              >
                <option value="">Default Speaker</option>
                {audioOutputs.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || `Speaker ${d.deviceId.slice(0, 6)}`}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
