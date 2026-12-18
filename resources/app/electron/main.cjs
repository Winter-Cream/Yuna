/* ===========================================================================
 * Yuna — Electron main process (Phase 1)
 * ---------------------------------------------------------------------------
 * Responsibilities in this phase:
 *   1. Enforce a single running instance.
 *   2. Launch the existing Node backend (server.ts, bundled to dist/server.cjs)
 *      silently as a child process — no console window, no browser tab.
 *   3. Show a splash window while the backend boots, then load the real UI
 *      (http://localhost:3000) into the main application window.
 *   4. Clean up the backend (and its child Python agent) on quit.
 *
 * Tray, window-state persistence, close-to-tray and notifications arrive in
 * Phase 2; installer/auto-update/PyInstaller in later phases. The backend and
 * AI logic are reused verbatim — nothing here reimplements chat/memory/voice.
 * ========================================================================= */

'use strict';

const { app, BrowserWindow, Menu, shell, dialog, globalShortcut, desktopCapturer, session, ipcMain, screen } = require('electron');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const fs = require('fs');
const { migrateLegacyUserData } = require('./migration.cjs');

// Move existing user data to Yuna's directory while preserving memories/keys.
const yunaUserData = path.join(app.getPath('appData'), 'YUNA');
const legacyUserData = path.join(app.getPath('appData'), 'MYRAA');
try {
  const migration = migrateLegacyUserData(legacyUserData, yunaUserData);
  if (migration.migrated.length) {
    console.info('Migrated legacy Yuna data files:', migration.migrated.join(', '));
  }
  if (migration.retained.length) {
    console.warn('Kept existing Yuna files; legacy copies remain in MYRAA:', migration.retained.join(', '));
  }
} catch (err) {
  console.warn('Could not fully migrate legacy user data; the legacy profile was retained:', err);
}
app.setPath('userData', yunaUserData);

// --- Constants -------------------------------------------------------------
const SERVER_PORT = 3000;
const SERVER_ORIGIN = `http://localhost:${SERVER_PORT}`;
const SERVER_READY_TIMEOUT_MS = 40_000;

// In development we run from the repo root; when packaged the app files live in
// resources/app (asar-unpacked handling is added in the packaging phase).
const APP_ROOT = app.isPackaged
  ? path.join(process.resourcesPath, 'app')
  : path.join(__dirname, '..');

const SERVER_ENTRY = path.join(APP_ROOT, 'dist', 'server.cjs');

/** @type {import('child_process').ChildProcess | null} */
let serverProcess = null;
/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {BrowserWindow | null} */
let splashWindow = null;
let isQuitting = false;

// ---------------------------------------------------------------------------
// Single-instance guard — second launches focus the existing window instead of
// starting a second backend on the same port.
// ---------------------------------------------------------------------------
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
  app.whenReady().then(bootstrap);
}

// ---------------------------------------------------------------------------
// Backend lifecycle
// ---------------------------------------------------------------------------
function startBackend() {
  if (!fs.existsSync(SERVER_ENTRY)) {
    throw new Error(
      `Backend bundle not found at ${SERVER_ENTRY}. Run "npm run build" first.`,
    );
  }

  // Use the Node runtime bundled with Electron (ELECTRON_RUN_AS_NODE) so the
  // machine does not need a separate Node install once packaged.
  // Data (memories, settings, secrets, logs) must live in a writable per-user
  // folder — the install dir under Program Files is read-only.
  const dataDir = app.getPath('userData');

  // Frozen Python desktop agent (bundled as an extraResource when packaged).
  // In development this file won't exist, so the backend falls back to running
  // the agent from source with a local Python interpreter.
  const agentExe = app.isPackaged
    ? path.join(process.resourcesPath, 'agent', 'rebuilt_dist', 'yuna-agent', 'yuna-agent.exe')
    : path.join(APP_ROOT, 'agent_dist', 'yuna-agent', 'yuna-agent.exe');

  const env = {
    ...process.env,
    NODE_ENV: 'production',
    ELECTRON_RUN_AS_NODE: '1',
    MYRAA_LAUNCHED_BY: 'electron',
    MYRAA_DATA_DIR: dataDir,
    MYRAA_APP_ROOT: APP_ROOT,
  };
  if (fs.existsSync(agentExe)) {
    env.MYRAA_AGENT_EXE = agentExe;
  }

  serverProcess = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: APP_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  serverProcess.stdout?.on('data', (d) => process.stdout.write(`[server] ${d}`));
  serverProcess.stderr?.on('data', (d) => process.stderr.write(`[server] ${d}`));
  serverProcess.on('exit', (code, signal) => {
    if (!isQuitting) {
      dialog.showErrorBox(
        'Yuna backend stopped',
        `The Yuna backend process exited unexpectedly (code ${code}, signal ${signal}).`,
      );
      app.quit();
    }
  });
}

function stopBackend() {
  if (serverProcess && !serverProcess.killed) {
    try {
      if (process.platform === 'win32') {
        // Kill the whole tree so the auto-spawned Python agent goes too.
        spawn('taskkill', ['/pid', String(serverProcess.pid), '/T', '/F']);
      } else {
        serverProcess.kill('SIGTERM');
      }
    } catch {
      /* best-effort */
    }
  }
  serverProcess = null;
}

/** Poll the backend until it answers, or reject on timeout. */
function waitForBackend(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const req = http.get(SERVER_ORIGIN, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() > deadline) {
          reject(new Error('Backend did not become ready in time.'));
        } else {
          setTimeout(tryOnce, 400);
        }
      });
      req.setTimeout(2000, () => req.destroy());
    };
    tryOnce();
  });
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------
function createSplashWindow() {
  splashWindow = new BrowserWindow({
    width: 420,
    height: 300,
    frame: false,
    transparent: true,
    resizable: false,
    center: true,
    show: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#00000000',
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  splashWindow.loadFile(path.join(__dirname, 'splash.html'));
  splashWindow.on('closed', () => (splashWindow = null));
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 940,
    minHeight: 600,
    show: false, // revealed on ready-to-show to avoid a white flash
    backgroundColor: '#0a0a0f',
    autoHideMenuBar: true,
    title: 'Yuna',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });

  Menu.setApplicationMenu(null);

  // Open external links (http/https to non-local hosts) in the real browser
  // instead of navigating the app window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const target = new URL(url);
      if (target.origin === SERVER_ORIGIN) return { action: 'allow' };
      if (target.protocol === 'http:' || target.protocol === 'https:') {
        shell.openExternal(url).catch(() => {});
      }
    } catch {
      // Reject malformed and non-web window targets.
    }
    return { action: 'deny' };
  });

  // Keep the trusted app loaded in this privileged renderer. External links
  // belong in the user's regular browser, where Yuna's preload is not present.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      if (new URL(url).origin === SERVER_ORIGIN) return;
    } catch {
      // Reject malformed targets.
    }
    event.preventDefault();
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url).catch(() => {});
    }
  });

  mainWindow.once('ready-to-show', () => {
    if (splashWindow) splashWindow.close();
    mainWindow?.show();
    mainWindow?.focus();
  });

  mainWindow.on('closed', () => (mainWindow = null));

  mainWindow.loadURL(SERVER_ORIGIN);
}

// ---------------------------------------------------------------------------
// Bootstrap sequence
// ---------------------------------------------------------------------------
async function bootstrap() {
  app.setAppUserModelId('com.yuna.desktop');
  createSplashWindow();

  // Register Global Hotkey HUD (Alt + Space or Ctrl + Space)
  try {
    globalShortcut.register('Alt+Space', () => {
      if (mainWindow) {
        if (mainWindow.isVisible() && mainWindow.isFocused()) {
          mainWindow.hide();
        } else {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    });
    globalShortcut.register('Ctrl+Space', () => {
      if (mainWindow) {
        if (mainWindow.isVisible() && mainWindow.isFocused()) {
          mainWindow.hide();
        } else {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    });
  } catch (err) {
    console.warn('Failed registering HUD global shortcut:', err);
  }

  let pendingScreenSourceId = null;
  let savedStudioBounds = null;

  ipcMain.handle('window:toggle-compact', (_event, compact) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { compact: false };
    if (compact) {
      if (!savedStudioBounds) savedStudioBounds = mainWindow.getBounds();
      const workArea = screen.getPrimaryDisplay().workArea;
      const width = 340;
      const height = 520;
      const x = Math.round(workArea.x + workArea.width - width - 20);
      const y = Math.round(workArea.y + workArea.height - height - 20);
      mainWindow.setAlwaysOnTop(true, 'floating');
      mainWindow.setResizable(false);
      mainWindow.setBounds({ x, y, width, height }, true);
      return { compact: true };
    }
    mainWindow.setAlwaysOnTop(false);
    mainWindow.setResizable(true);
    if (savedStudioBounds) {
      mainWindow.setBounds(savedStudioBounds, true);
      savedStudioBounds = null;
    } else {
      mainWindow.setSize(1280, 820, true);
      mainWindow.center();
    }
    return { compact: false };
  });

  ipcMain.handle('screen:get-sources', async () => {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 180 },
    });
    return sources.map((source) => ({
      id: source.id,
      name: source.name || 'Screen',
      thumbnailDataUrl: source.thumbnail.toDataURL(),
      type: source.id.startsWith('screen:') ? 'screen' : 'window',
    }));
  });

  ipcMain.handle('screen:select-source', (_event, sourceId) => {
    pendingScreenSourceId = typeof sourceId === 'string' ? sourceId : null;
    return { ok: true };
  });

  // Restrict renderer permissions to the app's own microphone request.
  try {
    session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
      const trustedFrame = !request.frame || request.frame === request.frame.top;
      if (request.securityOrigin !== SERVER_ORIGIN ||
          !request.videoRequested || !trustedFrame) {
        callback({});
        return;
      }
      try {
        const screens = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
        const windows = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
        const allSources = [...screens, ...windows];
        if (!allSources.length) {
          callback({});
          return;
        }
        if (pendingScreenSourceId) {
          const chosen = allSources.find((s) => s.id === pendingScreenSourceId);
          pendingScreenSourceId = null;
          if (chosen) {
            callback({ video: chosen });
            return;
          }
        }
        const displaySources = allSources.slice(0, 6);
        const choice = await dialog.showMessageBox(mainWindow, {
          type: 'question',
          title: 'Choose what Yuna can see',
          message: 'Select one screen or window to share with Yuna.',
          detail: 'Only the selected source is shared. You can stop sharing at any time.',
          buttons: [...displaySources.map((source) => (source.name || 'Screen').slice(0, 40)), 'Cancel'],
          cancelId: displaySources.length,
          defaultId: 0,
          noLink: true,
        });
        const selected = displaySources[choice.response];
        callback(selected ? { video: selected } : {});
      } catch (err) {
        console.warn('Display media request failed:', err);
        callback({});
      }
    });

    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const mediaTypes = details?.mediaTypes || [];
      let trustedOrigin = false;
      try {
        trustedOrigin = new URL(details?.requestingUrl || '').origin === SERVER_ORIGIN;
      } catch {
        // Deny requests without a valid requesting URL.
      }
      const isTrustedMainFrame = Boolean(webContents && trustedOrigin && details?.isMainFrame);
      // Electron routes getDisplayMedia through the distinct display-capture
      // permission. The source-specific handler above still decides which
      // screen/window this trusted app is allowed to capture.
      if (permission === 'display-capture') {
        callback(isTrustedMainFrame);
        return;
      }
      callback(Boolean(
        isTrustedMainFrame && permission === 'media' &&
        (mediaTypes.length === 0 || mediaTypes.includes('audio')) && !mediaTypes.includes('video')
      ));
    });

    session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
      const isTrustedMainFrame = Boolean(
        webContents && requestingOrigin === SERVER_ORIGIN && details?.isMainFrame
      );
      if (permission === 'display-capture') return isTrustedMainFrame;
      return Boolean(
        isTrustedMainFrame && permission === 'media' &&
        (details?.mediaType === 'audio' || details?.mediaType === 'unknown' || !details?.mediaType)
      );
    });
  } catch (err) {
    console.warn('Failed configuring Electron display media request handler:', err);
  }

  try {
    startBackend();
    await waitForBackend(SERVER_READY_TIMEOUT_MS);
    createMainWindow();
  } catch (err) {
    if (splashWindow) splashWindow.close();
    dialog.showErrorBox(
      'Yuna failed to start',
      `${err instanceof Error ? err.message : String(err)}`,
    );
    app.quit();
  }
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
});

app.on('window-all-closed', () => {
  // Phase 2 introduces close-to-tray; for now quitting when all windows close
  // is the expected behaviour on Windows.
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  isQuitting = true;
  stopBackend();
});

process.on('exit', stopBackend);
