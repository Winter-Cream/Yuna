'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const desktopInfo = {
  isDesktop: true,
  platform: process.platform,
  version: process.versions.electron,
  toggleCompact: (compact) => ipcRenderer.invoke('window:toggle-compact', Boolean(compact)),
  getScreenSources: () => ipcRenderer.invoke('screen:get-sources'),
  selectScreenSource: (sourceId) => ipcRenderer.invoke('screen:select-source', sourceId),
};

contextBridge.exposeInMainWorld('yuna', desktopInfo);
// Retain the old bridge name for compatibility with previously built UI code.
contextBridge.exposeInMainWorld('myraa', desktopInfo);
