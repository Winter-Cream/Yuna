import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Monitor, Sparkles, Brain, Settings as SettingsIcon, X } from 'lucide-react';
import { AvatarStage } from './components/AvatarStage';
import { VoiceDock } from './components/VoiceDock';
import { ScreenShareModal } from './components/ScreenShareModal';
import { TranscriptDrawer } from './components/TranscriptDrawer';
import { SlideOverDrawers } from './components/SlideOverDrawers';
import { ActionToast } from './components/ActionToast';
import {
  AgentToast,
  DrawerTab,
  ScreenSourceItem,
  TranscriptEntry,
  YunaSettings,
  YunaState,
} from './types';
import { MemoryItem } from './lib/memoryTypes';

type CompanionAction = 'dance' | 'approach' | null;

function actionFromUserText(text: string): CompanionAction | undefined {
  const value = text.toLowerCase();
  if (/\b(?:stop|cancel|quit|don't|do not)\b.*\b(?:danc(?:e|ing)|moving|walking)\b/.test(value)) return null;
  if (/\b(go back|back up|move back|return to (?:your|the) spot)\b/.test(value)) return null;
  if (/\b(dance|dancing|do a dance)\b/.test(value)) return 'dance';
  if (/\b(come|move|walk|step)\b.{0,24}\b(closer|near|here|towards? me|to me)\b/.test(value)) return 'approach';
  if (/\b(come here|come to me|come near to me|walk to me|move closer)\b/.test(value)) return 'approach';
  return undefined;
}

export function App() {
  const [yunaState, setYunaState] = useState<YunaState>('disconnected');
  const [audioLevel, setAudioLevel] = useState(0);
  const [micMuted, setMicMuted] = useState(false);
  const [yunaSpeechText, setYunaSpeechText] = useState('');
  const [companionAction, setCompanionAction] = useState<CompanionAction>(null);
  const [compact, setCompact] = useState(false);
  const [showSubtitles, setShowSubtitles] = useState(true);
  const [activeDrawer, setActiveDrawer] = useState<DrawerTab>(null);
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [toasts, setToasts] = useState<AgentToast[]>([]);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [shareSources, setShareSources] = useState<ScreenSourceItem[]>([]);
  const [loadingSources, setLoadingSources] = useState(false);
  const [isSharingScreen, setIsSharingScreen] = useState(false);

  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [settings, setSettings] = useState<YunaSettings>({
    avatarMode: 'vrm',
    vrmUrl: '/assets/yuna.vrm',
    customVideos: {},
    inputDeviceId: '',
    outputDeviceId: '',
    voiceMode: 'cute',
  });

  const wsRef = useRef<WebSocket | null>(null);
  const inputTranscriptRef = useRef('');
  const micStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const playbackCtxRef = useRef<AudioContext | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);

  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenIntervalRef = useRef<number | null>(null);

  const refreshDevices = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setAudioInputs(devices.filter((d) => d.kind === 'audioinput'));
      setAudioOutputs(devices.filter((d) => d.kind === 'audiooutput'));
    } catch {
      // Ignore device enumeration errors before permission
    }
  }, []);

  useEffect(() => {
    refreshDevices();
    fetch('/api/memories')
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => Array.isArray(data) && setMemories(data))
      .catch(() => {});
  }, [refreshDevices]);

  const stopAudioMonitor = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const startAudioMonitor = useCallback(() => {
    const analyser = analyserRef.current;
    if (!analyser) return;
    const data = new Uint8Array(analyser.frequencyBinCount);
    const tick = () => {
      analyser.getByteFrequencyData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i];
      setAudioLevel(sum / (data.length * 255));
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, []);

  const disconnect = useCallback(() => {
    stopAudioMonitor();
    wsRef.current?.close();
    wsRef.current = null;
    processorRef.current?.disconnect();
    processorRef.current = null;
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;
    audioCtxRef.current?.close().catch(() => {});
    audioCtxRef.current = null;
    playbackCtxRef.current?.close().catch(() => {});
    playbackCtxRef.current = null;
    nextPlayTimeRef.current = 0;
    setYunaState('disconnected');
  }, [stopAudioMonitor]);

  const playPcmChunk = useCallback((base64Pcm: string) => {
    try {
      if (!playbackCtxRef.current) {
        playbackCtxRef.current = new AudioContext({ sampleRate: 24000 });
        nextPlayTimeRef.current = playbackCtxRef.current.currentTime;
      }
      const ctx = playbackCtxRef.current;
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      const binary = atob(base64Pcm);
      const len = binary.length / 2;
      const float32 = new Float32Array(len);
      let sum = 0;
      for (let i = 0; i < len; i++) {
        const lo = binary.charCodeAt(i * 2);
        const hi = binary.charCodeAt(i * 2 + 1);
        let sample = (hi << 8) | lo;
        if (sample >= 0x8000) sample -= 0x10000;
        const val = sample / 32768;
        float32[i] = val;
        sum += Math.abs(val);
      }
      setAudioLevel(Math.min(1, (sum / Math.max(1, len)) * 4));
      const buffer = ctx.createBuffer(1, len, 24000);
      buffer.copyToChannel(float32, 0);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      const startAt = Math.max(ctx.currentTime, nextPlayTimeRef.current);
      src.start(startAt);
      nextPlayTimeRef.current = startAt + buffer.duration;
    } catch {
      // Ignore malformed audio chunk
    }
  }, []);

  const connect = useCallback(async () => {
    setErrorBanner(null);
    setYunaState('connecting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: settings.inputDeviceId
          ? { deviceId: { exact: settings.inputDeviceId } }
          : true,
        video: false,
      });
      micStreamRef.current = stream;
      refreshDevices();

      const ctx = new AudioContext({ sampleRate: 16000 });
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      analyserRef.current = analyser;

      const processor = ctx.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;
      source.connect(processor);
      processor.connect(ctx.destination);
      startAudioMonitor();

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/live`);
      wsRef.current = ws;

      processor.onaudioprocess = (e) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const input = e.inputBuffer.getChannelData(0);
        const pcm16 = new Int16Array(input.length);
        for (let i = 0; i < input.length; i++) {
          const s = Math.max(-1, Math.min(1, input[i]));
          pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }
        const bytes = new Uint8Array(pcm16.buffer);
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        ws.send(JSON.stringify({ audio: btoa(binary) }));
      };

      ws.onopen = () => {
        setYunaState('listening');
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          const isUserTranscription =
            (msg.type === 'input_transcription' || msg.type === 'transcription' && msg.role === 'user') &&
            typeof msg.text === 'string';
          const isYunaTranscription =
            (msg.type === 'output_transcription' || msg.type === 'transcription' && (msg.role === 'model' || msg.role === 'assistant')) &&
            typeof msg.text === 'string';
          if (msg.type === 'status' && msg.status === 'connected') {
            setYunaState('listening');
          } else if (msg.type === 'audio' && msg.audio) {
            setYunaState('speaking');
            playPcmChunk(msg.audio);
          } else if (isUserTranscription && msg.text) {
            inputTranscriptRef.current = `${inputTranscriptRef.current} ${String(msg.text)}`.trim();
            setYunaSpeechText('');
            const requestedAction = actionFromUserText(inputTranscriptRef.current);
            if (requestedAction !== undefined) setCompanionAction(requestedAction);
            setTranscripts((prev) => [
              ...prev.slice(-30),
              { id: `${Date.now()}-u`, role: 'user', text: msg.text, timestamp: Date.now() },
            ]);
          } else if (isYunaTranscription && msg.text) {
            setYunaState('speaking');
            setYunaSpeechText((prev) => `${prev} ${String(msg.text)}`.trim());
            setTranscripts((prev) => [
              ...prev.slice(-30),
              { id: `${Date.now()}-y`, role: 'yuna', text: msg.text, timestamp: Date.now() },
            ]);
          } else if (msg.type === 'turn_complete' || msg.type === 'turnComplete') {
            setYunaState('listening');
            inputTranscriptRef.current = '';
          } else if (msg.type === 'memory_sync' && Array.isArray(msg.memories)) {
            setMemories(msg.memories);
          } else if (msg.type === 'agi_status') {
            const id = String(msg.requestId || 'agi');
            setToasts((prev) => {
              const rest = prev.filter((t) => t.id !== id);
              if (msg.status === 'running') {
                return [
                  ...rest,
                  { id, title: 'Yuna Action', detail: 'Executing desktop task...', status: 'running' },
                ];
              }
              return [
                ...rest,
                {
                  id,
                  title: msg.status === 'completed' ? 'Task Completed' : 'Task Update',
                  detail: msg.message || msg.status,
                  status: msg.status === 'completed' ? 'completed' : 'failed',
                },
              ];
            });
          }
        } catch {
          // Ignore malformed WS frames
        }
      };

      ws.onerror = () => {
        setErrorBanner('Could not connect to Yuna Live server.');
        disconnect();
      };

      ws.onclose = () => {
        disconnect();
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      setErrorBanner(`Microphone unavailable: ${message}`);
      disconnect();
    }
  }, [disconnect, refreshDevices, settings.inputDeviceId, startAudioMonitor]);

  const handleToggleConnect = () => {
    if (yunaState === 'disconnected') connect();
    else disconnect();
  };

  const handleToggleMute = () => {
    const next = !micMuted;
    micStreamRef.current?.getAudioTracks().forEach((t) => {
      t.enabled = !next;
    });
    setMicMuted(next);
  };

  const handleToggleCompact = async () => {
    const next = !compact;
    setCompact(next);
    await window.yuna?.toggleCompact?.(next);
  };

  const stopScreenShare = useCallback(() => {
    if (screenIntervalRef.current) {
      clearInterval(screenIntervalRef.current);
      screenIntervalRef.current = null;
    }
    screenStreamRef.current?.getTracks().forEach((t) => t.stop());
    screenStreamRef.current = null;
    setIsSharingScreen(false);
  }, []);

  const openScreenPicker = async () => {
    if (isSharingScreen) {
      stopScreenShare();
      return;
    }
    setShareModalOpen(true);
    setLoadingSources(true);
    try {
      if (!window.yuna?.getScreenSources) {
        throw new Error('Screen sharing is only available in the Yuna desktop app.');
      }
      const list = await window.yuna.getScreenSources();
      setShareSources(list);
      if (!list.length) setErrorBanner('No screen or window sources were found.');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      setErrorBanner(`Could not list screens: ${message}`);
      setShareSources([]);
    } finally {
      setLoadingSources(false);
    }
  };

  const handleSelectScreenSource = async (src: ScreenSourceItem) => {
    setShareModalOpen(false);
    try {
      await window.yuna?.selectScreenSource?.(src.id);
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
      screenStreamRef.current = stream;
      setIsSharingScreen(true);

      const video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      await video.play();
      screenVideoRef.current = video;

      stream.getVideoTracks()[0].onended = () => stopScreenShare();

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      screenIntervalRef.current = window.setInterval(() => {
        if (!video.videoWidth || !ctx || wsRef.current?.readyState !== WebSocket.OPEN) return;
        const scale = Math.min(1, 1024 / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const jpeg = canvas.toDataURL('image/jpeg', 0.7).split(',')[1];
        if (jpeg) {
          wsRef.current.send(JSON.stringify({ type: 'video', video: jpeg }));
        }
      }, 1000);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      setErrorBanner(`Could not capture screen: ${message}`);
      stopScreenShare();
    }
  };

  const handleSendText = (text: string) => {
    const requestedAction = actionFromUserText(text);
    if (requestedAction !== undefined) setCompanionAction(requestedAction);
    setYunaSpeechText('');
    setTranscripts((prev) => [
      ...prev.slice(-30),
      { id: `${Date.now()}-u`, role: 'user', text, timestamp: Date.now() },
    ]);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'text', text }));
    }
  };

  const handleDeleteMemory = async (id: string) => {
    setMemories((prev) => prev.filter((m) => m.id !== id));
    await fetch(`/api/memories/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
  };

  return (
    <div className="relative h-full w-full overflow-hidden select-none">
      {/* Edge-to-edge Avatar Stage */}
      <AvatarStage
        state={yunaState}
        mode={settings.avatarMode}
        vrmUrl={settings.vrmUrl}
        audioLevel={audioLevel}
        speechText={yunaSpeechText}
        companionAction={companionAction}
        customVideos={settings.customVideos}
      />

      {/* Top Navigation Bar (hidden in compact mode except hover) */}
      {!compact && (
        <header className="relative z-20 flex items-center justify-between px-6 py-4 pointer-events-none">
          <div className="pointer-events-auto flex items-center gap-2.5">
            <span className="w-2 h-2 rounded-full bg-[#D4AF37] shadow-[0_0_10px_#D4AF37]" />
            <span className="text-xs font-semibold tracking-[0.35em] text-[#F5F2EB]">YUNA</span>
          </div>

          <nav className="pointer-events-auto flex items-center gap-2">
            <button
              onClick={() => setActiveDrawer('topics')}
              className="victorian-glass px-3 py-1.5 rounded-full text-[11px] tracking-[0.16em] uppercase flex items-center gap-1.5 hover:border-[#D4AF37]/50 transition"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#D4AF37]" />
              Topics
            </button>
            <button
              onClick={() => setActiveDrawer('recalls')}
              className="victorian-glass px-3 py-1.5 rounded-full text-[11px] tracking-[0.16em] uppercase flex items-center gap-1.5 hover:border-[#D4AF37]/50 transition"
            >
              <Brain className="w-3.5 h-3.5 text-[#D4AF37]" />
              Recalls
            </button>
            <button
              onClick={openScreenPicker}
              className={`victorian-glass px-3 py-1.5 rounded-full text-[11px] tracking-[0.16em] uppercase flex items-center gap-1.5 transition ${
                isSharingScreen ? 'border-emerald-400/60 text-emerald-300' : 'hover:border-[#D4AF37]/50'
              }`}
            >
              {isSharingScreen && <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />}
              <Monitor className="w-3.5 h-3.5 text-[#D4AF37]" />
              {isSharingScreen ? 'Stop Share' : 'Share Screen'}
            </button>
            <button
              onClick={() => setActiveDrawer('settings')}
              className="victorian-glass px-3 py-1.5 rounded-full text-[11px] tracking-[0.16em] uppercase flex items-center gap-1.5 hover:border-[#D4AF37]/50 transition"
            >
              <SettingsIcon className="w-3.5 h-3.5 text-[#D4AF37]" />
              Settings
            </button>
          </nav>
        </header>
      )}

      {/* Error Banner */}
      {errorBanner && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 victorian-glass rounded-xl px-4 py-2.5 flex items-center gap-3 border-rose-500/40">
          <span className="text-xs text-rose-200">{errorBanner}</span>
          <button onClick={() => setErrorBanner(null)} className="text-rose-200/70 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Bottom Dock + Transcripts */}
      <div className="fixed bottom-4 inset-x-0 z-30 flex flex-col items-center gap-3 pointer-events-none">
        <TranscriptDrawer visible={showSubtitles} entries={transcripts} />
        <VoiceDock
          state={yunaState}
          audioLevel={audioLevel}
          micMuted={micMuted}
          compact={compact}
          showSubtitles={showSubtitles}
          onToggleConnect={handleToggleConnect}
          onToggleMute={handleToggleMute}
          onToggleCompact={handleToggleCompact}
          onToggleSubtitles={() => setShowSubtitles((v) => !v)}
          onSendText={handleSendText}
        />
      </div>

      {/* Drawers, Modals & Toasts */}
      <SlideOverDrawers
        activeTab={activeDrawer}
        memories={memories}
        settings={settings}
        audioInputs={audioInputs}
        audioOutputs={audioOutputs}
        onClose={() => setActiveDrawer(null)}
        onDeleteMemory={handleDeleteMemory}
        onSelectTopic={handleSendText}
        onUpdateSettings={(patch) => setSettings((s) => ({ ...s, ...patch }))}
      />

      <ScreenShareModal
        open={shareModalOpen}
        sources={shareSources}
        loading={loadingSources}
        onSelect={handleSelectScreenSource}
        onClose={() => setShareModalOpen(false)}
      />

      <ActionToast
        toasts={toasts}
        onCancel={(id) => {
          wsRef.current?.send(JSON.stringify({ type: 'agi_stop', requestId: id }));
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }}
      />
    </div>
  );
}

export default App;
