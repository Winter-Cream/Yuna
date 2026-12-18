export type YunaState = 'disconnected' | 'connecting' | 'idle' | 'listening' | 'thinking' | 'speaking';

export type AvatarMode = 'video' | 'vrm';

export type DrawerTab = 'topics' | 'recalls' | 'settings' | null;

export interface TranscriptEntry {
  id: string;
  role: 'user' | 'yuna';
  text: string;
  timestamp: number;
}

export interface ScreenSourceItem {
  id: string;
  name: string;
  thumbnailDataUrl: string;
  type: 'screen' | 'window';
}

export interface AgentToast {
  id: string;
  title: string;
  detail: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
}

export interface YunaSettings {
  avatarMode: AvatarMode;
  vrmUrl: string | null;
  customVideos: {
    idle?: string;
    thinking?: string;
    speaking?: string;
  };
  inputDeviceId: string;
  outputDeviceId: string;
  voiceMode: 'cute' | 'multilingual' | 'calm';
}

export interface YunaDesktopBridge {
  isDesktop?: boolean;
  platform?: string;
  version?: string;
  toggleCompact?: (compact: boolean) => Promise<{ compact: boolean }>;
  getScreenSources?: () => Promise<ScreenSourceItem[]>;
  selectScreenSource?: (sourceId: string) => Promise<{ ok: boolean }>;
}

declare global {
  interface Window {
    yuna?: YunaDesktopBridge;
    myraa?: YunaDesktopBridge;
  }
}
