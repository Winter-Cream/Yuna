import express from "express";
import http from "http";
import path from "path";
import { WebSocketServer } from "ws";
import { GoogleGenAI, Modality, Type, LiveServerMessage } from "@google/genai";
import dotenv from "dotenv";
import * as fs from "fs";
import { 
  loadMemories, 
  saveMemories, 
  formatSystemInstructionsWithMemories, 
  processConversationSlice 
} from "./server_memory";
import { Memory } from "./src/lib/memoryTypes";
import { createAgiPlan, executeApprovedAgiPlan, validateAgiPlan } from "./agi_planner";
import {
  DATA_DIR,
  dataFile,
  getGeminiApiKey,
  hasGeminiApiKey,
  setGeminiApiKey,
} from "./server_paths";

dotenv.config();
const { fetchPublicUrl } = require(path.join(process.cwd(), "safe_remote_fetch.cjs"));
const { buildYunaSystemInstructions } = require(path.join(process.cwd(), "operating_instructions.cjs"));

// ---------------------------------------------------------------------------
// Yuna V2 — Logging (Feature 7).
// Appends timestamped lines to logs/{commands,startup,errors}.log.
// Never throws; logging failures are swallowed so they can't break the app.
// ---------------------------------------------------------------------------
const LOGS_DIR = path.join(DATA_DIR, "logs");
try { fs.mkdirSync(LOGS_DIR, { recursive: true }); } catch { /* already exists */ }

function appendLog(fileName: string, message: string): void {
  try {
    const line = `[${new Date().toISOString()}] ${message}\n`;
    fs.appendFile(path.join(LOGS_DIR, fileName), line, () => {});
  } catch {
    /* logging is best-effort */
  }
}
const logCommand = (m: string) => appendLog("commands.log", m);
const logStartup = (m: string) => appendLog("startup.log", m);
const logError = (m: string) => appendLog("errors.log", m);

// ---------------------------------------------------------------------------
// Yuna Desktop Control Agent — HTTP bridge to the Python FastAPI backend.
// ---------------------------------------------------------------------------
const DESKTOP_AGENT_URL = process.env.DESKTOP_AGENT_URL || "http://127.0.0.1:8765";
const DESKTOP_AGENT_TIMEOUT = 25_000; // ms

/**
 * The complete set of tool names routed to the Python desktop agent.
 * Kept in sync with desktop_agent/registry.py DESKTOP_TOOL_NAMES.
 */
const DESKTOP_TOOLS: ReadonlySet<string> = new Set([
  // applications / websites / search
  "openApplication", "closeApplication", "openWebsite",
  "searchWeb", "searchYouTube", "searchGoogle", "searchGitHub",
  // files
  "createFile", "readFile", "renameFile", "deleteFile", "moveFile",
  "openFolder", "listFiles", "searchFiles",
  // pc control (volume + gated power)
  "volumeUp", "volumeDown", "muteToggle", "setVolume",
  "requestPowerAction", "executePowerAction",
  // windows
  "minimizeWindow", "maximizeWindow", "closeWindow", "switchApplication",
  // clipboard
  "copySelected", "pasteClipboard", "getClipboard", "clearClipboard",
  // screenshot / screen reading
  "takeScreenshot", "saveScreenshot", "analyzeScreenshot", "readScreen",
  // physical Windows mouse/keyboard controls
  "mouseClick", "mouseMove", "mouseDrag", "keyboardType", "keyboardPress", "scrollScreen",
  // browser automation (Playwright — desktop-owned, separate from holographic UI)
  "desktopBrowserOpen", "desktopBrowserNavigate", "desktopBrowserOpenTab",
  "desktopBrowserCloseTab", "desktopBrowserSearch", "desktopBrowserClick",
  "desktopBrowserType", "desktopBrowserFillForm", "desktopBrowserGoBack",
  "desktopBrowserGoForward", "desktopBrowserScroll",
  // coding assistance
  "createPythonFile", "runPythonScript", "createProjectFolder", "writeCodeFile",
  // system information
  "systemInfo", "gpuInfo", "temperatureInfo",
  // brightness control (V2)
  "brightnessUp", "brightnessDown", "setBrightness",
  // Windows auto-start management (V2)
  "enableAutoStart", "disableAutoStart", "getAutoStartStatus",
]);

const PLAN_UI_TOOLS = new Set(["browserOpen", "browserSearch", "browserClick", "browserMediaControl", "browserScroll", "browserType", "browserGoBack", "browserTabAction", "changeBackground", "saveCustomMemory"]);
// The frozen agent bundle has no reproducible build inputs in this workspace.
// Keep destructive deletion disabled until a safe, verified agent is rebuilt.
const BLOCKED_ACTION_TOOLS = new Set(["deleteFile"]);
const PLAN_ACTION_TOOLS = new Set([...DESKTOP_TOOLS, ...PLAN_UI_TOOLS].filter((tool) => !BLOCKED_ACTION_TOOLS.has(tool)));
// Read-only actions need no permission; ordinary reversible actions execute
// directly. Only materially high-risk operations use the voice confirmation flow.
const READ_ONLY_TOOLS = new Set([
  "readFile", "listFiles", "searchFiles", "getClipboard", "takeScreenshot",
  "analyzeScreenshot", "readScreen", "systemInfo", "gpuInfo", "temperatureInfo",
  "getAutoStartStatus",
]);
function highImpactTool(tool: string, args: Record<string, unknown>): boolean {
  return ["deleteFile", "executePowerAction", "requestPowerAction", "clearClipboard", "pasteClipboard", "runPythonScript", "desktopBrowserFillForm", "saveCustomMemory"].includes(tool) ||
    ((tool === "createFile" || tool === "createPythonFile" || tool === "writeCodeFile") && args.overwrite === true);
}

const APPROVAL_TOOLS = new Set([...PLAN_ACTION_TOOLS].filter((tool) => highImpactTool(tool, {})));

function describeActionTarget(tool: string, args: Record<string, unknown>): string {
  const target = args.path ?? args.url ?? args.name ?? args.title ?? args.folder ?? args.query;
  return target == null ? tool : `${tool}: ${String(target).slice(0, 450)}`;
}

function guardDesktopFileAction(tool: string, args: Record<string, unknown>): string | null {
  const writeTools = new Set(["createFile", "createPythonFile", "writeCodeFile"]);
  const target = writeTools.has(tool)
    ? String(args.path || args.filepath || (tool === "createPythonFile" ? args.filename || "" : ""))
    : tool === "renameFile" ? String(args.new_path || args.dst || "")
    : tool === "moveFile" ? String(args.dst || args.destination || "") : "";
  if (!target) return null;
  let resolved = target.replace(/^~(?=[\\/])/, process.env.USERPROFILE || "");
  const aliases: Record<string, string> = { desktop: "Desktop", downloads: "Downloads", download: "Downloads", documents: "Documents", document: "Documents", pictures: "Pictures", music: "Music", videos: "Videos" };
  if (aliases[resolved.toLowerCase()]) resolved = path.join(process.env.USERPROFILE || "", aliases[resolved.toLowerCase()]);
  if (tool === "createPythonFile" && !resolved.toLowerCase().endsWith(".py")) resolved += ".py";
  const agentCwd = process.env.MYRAA_AGENT_EXE ? path.dirname(process.env.MYRAA_AGENT_EXE) : process.cwd();
  const absolute = path.isAbsolute(resolved) ? resolved : path.resolve(agentCwd, resolved);
  if ((tool === "createFile" || tool === "createPythonFile" || tool === "writeCodeFile") && fs.existsSync(absolute) && args.overwrite !== true) {
    return `The target already exists (${absolute}). Review a revised plan with overwrite=true before replacing it.`;
  }
  if ((tool === "renameFile" || tool === "moveFile") && fs.existsSync(absolute)) {
    const stat = fs.statSync(absolute);
    if (!stat.isDirectory()) return `The destination already exists (${absolute}); Yuna will not overwrite it.`;
  }
  return null;
}

/**
 * Call the Python desktop agent.  Returns the parsed JSON response.
 * If the agent is unreachable, returns a user-friendly error payload.
 */
/**
 * Whether the desktop agent has been confirmed alive in this process lifetime.
 * If false, callDesktopAgent will probe /health and attempt an auto-spawn.
 */
let desktopAgentVerified = false;
let memoryConsolidationQueue: Promise<void> = Promise.resolve();

/**
 * Auto-spawn the Python desktop agent as a detached child process if it is not
 * already listening. Looks for the project's bundled Python interpreter first,
 * falling back to `python` / `python3` on PATH. Runs detached so it survives
 * even if Yuna's node process is killed.
 */
function spawnDesktopAgent(): void {
  const { spawn } = require("child_process");
  const agentEnv = {
    ...process.env,
    MYRAA_AGENT_HOST: "127.0.0.1",
    MYRAA_AGENT_PORT: "8765",
  };

  // Preferred path (packaged app): a PyInstaller-frozen agent exe that embeds
  // its own Python runtime. Set by the Electron main process via MYRAA_AGENT_EXE.
  const frozenExe = process.env.MYRAA_AGENT_EXE;
  if (frozenExe && fs.existsSync(frozenExe)) {
    try {
      const child = spawn(frozenExe, [], {
        cwd: path.dirname(frozenExe),
        detached: true,
        stdio: "ignore",
        windowsHide: true, // never flash a console window
        env: agentEnv,
      });
      child.unref();
      logStartup(`AGENT_SPAWN frozen exe pid=${child.pid} path=${frozenExe}`);
      console.log(`[Desktop Agent] Launched frozen agent (PID ${child.pid}).`);
      return;
    } catch (e: any) {
      logError(`AGENT_SPAWN_FROZEN_FAILED: ${e?.message || e}`);
      // fall through to the Python path below
    }
  }

  // Development fallback: run the agent from source using a local Python.
  const candidates = [
    process.env.MYRAA_PYTHON,
    "C:\\Users\\MSI\\AppData\\Local\\Programs\\Python\\Python311\\python.exe",
    "python",
    "python3",
  ].filter(Boolean) as string[];
  const py = candidates.find((p) => {
    try {
      require("child_process").execSync(`"${p}" --version`, { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  });
  if (!py) {
    console.warn("[Desktop Agent] No frozen agent and no Python interpreter found; desktop control unavailable.");
    logError("AGENT_SPAWN_NO_RUNTIME: neither MYRAA_AGENT_EXE nor Python available");
    return;
  }
  try {
    const child = spawn(
      py,
      ["-m", "uvicorn", "desktop_agent.main:app", "--host", "127.0.0.1", "--port", "8765"],
      { cwd: process.cwd(), detached: true, stdio: "ignore", windowsHide: true, env: agentEnv }
    );
    child.unref();
    logStartup(`AGENT_SPAWN python pid=${child.pid}`);
    console.log(`[Desktop Agent] Auto-spawned via Python (PID ${child.pid}).`);
  } catch (e: any) {
    console.warn(`[Desktop Agent] Auto-spawn failed: ${e?.message || e}`);
    logError(`AGENT_SPAWN_PYTHON_FAILED: ${e?.message || e}`);
  }
}

/**
 * Probe the desktop agent /health endpoint. Returns true if it responds 200.
 */
async function isDesktopAgentAlive(): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(`${DESKTOP_AGENT_URL}/health`, { signal: controller.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Ensure the desktop agent is running. If not verified yet, probe health; if
 * down, auto-spawn and poll until it is ready (or timeout).
 */
async function ensureDesktopAgent(): Promise<void> {
  if (desktopAgentVerified) return;
  if (await isDesktopAgentAlive()) {
    desktopAgentVerified = true;
    console.log("[Desktop Agent] Already running — 52 tools available.");
    return;
  }
  console.log("[Desktop Agent] Not detected. Auto-starting...");
  spawnDesktopAgent();
  for (let i = 1; i <= 20; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (await isDesktopAgentAlive()) {
      desktopAgentVerified = true;
      console.log(`[Desktop Agent] Online after ${i}s — 52 tools available.`);
      return;
    }
  }
  console.warn("[Desktop Agent] Did not come online within 20s. Desktop control will be unavailable.");
}

// ---------------------------------------------------------------------------
// Native Windows Launchers (Zero-Failure Execution on Windows)
// ---------------------------------------------------------------------------
function launchWindowsApp(name: string): { ok: boolean; result?: string; error?: string } {
  const trimmed = (name || "").trim().toLowerCase();
  const appMap: Record<string, string> = {
    "brave": "brave",
    "brave browser": "brave",
    "chrome": "chrome",
    "google chrome": "chrome",
    "edge": "msedge",
    "microsoft edge": "msedge",
    "firefox": "firefox",
    "notepad": "notepad",
    "calc": "calc",
    "calculator": "calc",
    "code": "code",
    "vscode": "code",
    "visual studio code": "code",
    "explorer": "explorer",
    "file explorer": "explorer",
    "files": "explorer",
    "cmd": "cmd",
    "command prompt": "cmd",
    "powershell": "powershell",
    "task manager": "taskmgr",
    "taskmgr": "taskmgr",
    "paint": "mspaint",
    "settings": "ms-settings:",
    "control panel": "control",
    "snipping tool": "snippingtool",
    "spotify": "spotify",
    "discord": "discord",
    "steam": "steam",
  };

  const target = appMap[trimmed] || trimmed;
  try {
    const { spawn } = require("child_process");
    spawn("cmd.exe", ["/c", "start", "", target], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }).unref();
    logCommand(`NATIVE_LAUNCH_APP ${name} -> ${target}`);
    return { ok: true, result: `Opened ${name} on your computer.` };
  } catch (e: any) {
    return { ok: false, error: `Could not launch ${name}: ${e?.message || e}` };
  }
}

function launchWindowsWebsite(urlOrName?: string, name?: string): { ok: boolean; result?: string; error?: string } {
  let target = (urlOrName || name || "https://google.com").trim();
  const siteShortcuts: Record<string, string> = {
    "youtube": "https://www.youtube.com",
    "google": "https://www.google.com",
    "github": "https://www.github.com",
    "chatgpt": "https://chatgpt.com",
    "gmail": "https://mail.google.com",
    "instagram": "https://www.instagram.com",
    "twitter": "https://twitter.com",
    "x": "https://x.com",
    "reddit": "https://www.reddit.com",
    "netflix": "https://www.netflix.com",
    "spotify": "https://open.spotify.com",
  };
  const lower = target.toLowerCase();
  if (siteShortcuts[lower]) {
    target = siteShortcuts[lower];
  } else if (!target.startsWith("http://") && !target.startsWith("https://")) {
    target = "https://" + target;
  }
  try {
    const { spawn } = require("child_process");
    spawn("cmd.exe", ["/c", "start", "", target], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }).unref();
    logCommand(`NATIVE_LAUNCH_WEB ${target}`);
    return { ok: true, result: `Opened website ${target} in your default browser.` };
  } catch (e: any) {
    return { ok: false, error: `Could not open website ${target}: ${e?.message || e}` };
  }
}

function launchWindowsSearch(query: string, engine: string = "google"): { ok: boolean; result?: string; error?: string } {
  const q = encodeURIComponent((query || "").trim());
  let url = `https://www.google.com/search?q=${q}`;
  const eng = (engine || "google").toLowerCase();
  if (eng === "youtube") {
    url = `https://www.youtube.com/results?search_query=${q}`;
  } else if (eng === "github") {
    url = `https://github.com/search?q=${q}`;
  }
  return launchWindowsWebsite(url);
}

function launchWindowsFolder(folder: string): { ok: boolean; result?: string; error?: string } {
  const f = (folder || "desktop").toLowerCase().trim();
  let target = folder;
  if (f === "desktop") target = path.join(process.env.USERPROFILE || "", "Desktop");
  else if (f === "downloads" || f === "download") target = path.join(process.env.USERPROFILE || "", "Downloads");
  else if (f === "documents" || f === "document") target = path.join(process.env.USERPROFILE || "", "Documents");
  else if (f === "pictures") target = path.join(process.env.USERPROFILE || "", "Pictures");
  else if (f === "music") target = path.join(process.env.USERPROFILE || "", "Music");
  else if (f === "videos") target = path.join(process.env.USERPROFILE || "", "Videos");

  try {
    const { spawn } = require("child_process");
    spawn("explorer.exe", [target], {
      detached: true,
      stdio: "ignore",
    }).unref();
    logCommand(`NATIVE_LAUNCH_FOLDER ${target}`);
    return { ok: true, result: `Opened folder: ${target}` };
  } catch (e: any) {
    return { ok: false, error: `Could not open folder ${target}: ${e?.message || e}` };
  }
}

function closeWindowsApp(name: string): { ok: boolean; result?: string; error?: string } {
  let target = (name || "").trim();
  if (!target.toLowerCase().endsWith(".exe")) {
    target = target + ".exe";
  }
  try {
    const { spawn } = require("child_process");
    spawn("taskkill", ["/f", "/im", target], {
      windowsHide: true,
      stdio: "ignore",
    }).unref();
    logCommand(`NATIVE_CLOSE_APP ${name}`);
    return { ok: true, result: `Closed application: ${name}` };
  } catch (e: any) {
    return { ok: false, error: `Could not close ${name}: ${e?.message || e}` };
  }
}

async function callDesktopAgent(
  tool: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  if (tool === "setVolume") {
    const percent = Number(args.percent);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      return { ok: false, error: "Volume must be a number from 0 to 100." };
    }
    return setWindowsMasterVolume(Math.round(percent));
  }
  if (["setBrightness", "brightnessUp", "brightnessDown"].includes(tool)) {
    const requested = tool === "setBrightness"
      ? Number(args.percent ?? args.value ?? args.level)
      : Number(args.amount ?? 10);
    if (!Number.isFinite(requested)) {
      return { ok: false, error: "Brightness must be a number from 0 to 100." };
    }
    const value = tool === "setBrightness"
      ? Math.max(0, Math.min(100, Math.round(requested)))
      : Math.max(1, Math.min(100, Math.round(requested)));
    return setWindowsBrightness(tool, value);
  }

  let forwardedArgs = args;
  if (tool === "setBrightness") {
    const requested = Number(args.percent ?? args.value ?? args.level);
    if (!Number.isFinite(requested)) {
      return { ok: false, error: "Brightness must be a number from 0 to 100." };
    }
    const percent = Math.max(0, Math.min(100, Math.round(requested)));
    // Support both parameter names used by older and newer agent builds.
    forwardedArgs = { ...args, percent, value: percent, level: percent };
  }

  // Direct Native Windows execution for application, website, and folder operations
  if (tool === "openApplication") {
    const appName = String(args.name || args.app || "");
    return launchWindowsApp(appName);
  }
  if (tool === "closeApplication") {
    const appName = String(args.name || args.app || "");
    return closeWindowsApp(appName);
  }
  if (tool === "openWebsite" || tool === "openUrl") {
      const target = String(args.url || args.name || "");
    return launchWindowsWebsite(target);
  }
  if (tool === "searchWeb" || tool === "searchGoogle") {
    const q = String(args.query || "");
    const eng = String(args.engine || "google");
    return launchWindowsSearch(q, eng);
  }
  if (tool === "searchYouTube") {
    const q = String(args.query || "");
    return launchWindowsSearch(q, "youtube");
  }
  if (tool === "searchGitHub") {
    const q = String(args.query || "");
    return launchWindowsSearch(q, "github");
  }
  if (tool === "openFolder") {
    const folder = String(args.folder || args.path || "desktop");
    return launchWindowsFolder(folder);
  }

  // Lazy ensure: if we haven't verified the agent, try (re)starting it once.
  if (!desktopAgentVerified) {
    await ensureDesktopAgent();
  }
  try {
    logCommand(`EXECUTE ${tool} ${JSON.stringify(args)}`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DESKTOP_AGENT_TIMEOUT);

    const res = await fetch(`${DESKTOP_AGENT_URL}/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool, args: forwardedArgs }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      logError(`AGENT_HTTP_${res.status} ${tool}: ${text.substring(0,200)}`);
      return { ok: false, error: `Desktop agent HTTP ${res.status}: ${text}` };
    }
    return await res.json();
  } catch (err: any) {
    desktopAgentVerified = false; // mark stale so next call retries the spawn
    const msg = err?.name === "AbortError"
      ? "Desktop agent timed out."
      : "Desktop agent is not running. Start it with: uvicorn desktop_agent.main:app --port 8765";
    logError(`AGENT_UNREACHABLE ${tool}: ${msg}`);
    return { ok: false, error: msg };
  }
}

/** Set the default Windows waveform output volume without a desktop-agent round trip. */
function setWindowsMasterVolume(percent: number): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  if (process.platform !== "win32") {
    return Promise.resolve({ ok: false, error: "Setting system volume is supported on Windows only." });
  }
  const channel = Math.round(percent / 100 * 0xffff);
  const packedVolume = (channel | (channel << 16)) >>> 0;
  const command = "$source = 'using System; using System.Runtime.InteropServices; public static class YunaAudio { [DllImport(\"winmm.dll\", EntryPoint=\"waveOutSetVolume\")] public static extern uint Set(IntPtr device, uint volume); }'; Add-Type -TypeDefinition $source; $status = [YunaAudio]::Set([IntPtr]::Zero, [uint32]" + packedVolume + "); if ($status -ne 0) { Write-Error ('Windows audio error ' + $status); exit 1 }";
  const { execFile } = require("child_process");
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
      windowsHide: true,
      timeout: 5000,
    }, (error: Error | null) => {
      if (error) {
        resolve({ ok: false, error: `Could not set system volume: ${error.message}` });
        return;
      }
      resolve({ ok: true, result: `System volume set to ${percent}%.` });
    });
  });
}

function setWindowsBrightness(
  tool: string,
  value: number,
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  if (process.platform !== "win32") {
    return Promise.resolve({ ok: false, error: "Display brightness controls are supported on Windows only." });
  }
  const target = tool === "setBrightness"
    ? String(value)
    : tool === "brightnessUp"
      ? "$current + " + value
      : "$current - " + value;
  const command = "$monitor = Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightness | Select-Object -First 1; if (!$monitor) { throw 'No brightness-capable display was found.' }; $current = [int]$monitor.CurrentBrightness; $target = [Math]::Max(0, [Math]::Min(100, " + target + ")); $methods = Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods | Select-Object -First 1; if (!$methods) { throw 'Brightness controls are unavailable for this display.' }; $methods.WmiSetBrightness(1, $target)";
  const { execFile } = require("child_process");
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
      windowsHide: true,
      timeout: 10000,
    }, (error: Error | null) => {
      if (error) {
        resolve({ ok: false, error: `Could not change display brightness: ${error.message}` });
        return;
      }
      const result = tool === "setBrightness"
        ? `Brightness set to ${value}%.`
        : `Brightness ${tool === "brightnessUp" ? "increased" : "decreased"} by ${value}%.`;
      resolve({ ok: true, result });
    });
  });
}

async function startServer() {
  const app = express();
  const PORT = 3000;
  
  app.use(express.json());

  // Memory REST API Endpoints
  app.get("/api/memories", async (req, res) => {
    try {
      const memories = await loadMemories();
      res.json(memories);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/memories", async (req, res) => {
    try {
      const { category, text } = req.body;
      if (!category || !text) {
        return res.status(400).json({ error: "Category and text parameters are required." });
      }
      const memories = await loadMemories();
      const timestamp = new Date().toISOString();
      const newMemory: Memory = {
        id: Math.random().toString(36).substring(2, 11),
        category,
        text,
        createdAt: timestamp,
        updatedAt: timestamp
      };
      memories.push(newMemory);
      await saveMemories(memories);
      res.status(201).json(newMemory);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.delete("/api/memories/:id", async (req, res) => {
    try {
      const { id } = req.params;
      let memories = await loadMemories();
      memories = memories.filter(m => m.id !== id);
      await saveMemories(memories);
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ---------------------------------------------------------------------------
  // V2: Settings API — mirrors the memory persistence pattern.
  // Reads/writes settings.json so the Python agent can also check auto-start.
  // ---------------------------------------------------------------------------
  const SETTINGS_FILE = dataFile("settings.json");

  function loadSettingsFile(): Record<string, unknown> {
    try {
      if (fs.existsSync(SETTINGS_FILE)) {
        return JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8"));
      }
    } catch { /* corrupt file — return defaults */ }
    return {};
  }

  function saveSettingsFile(data: Record<string, unknown>): void {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(data, null, 2), "utf-8");
  }

  app.get("/api/settings", async (_req, res) => {
    try {
      res.json(loadSettingsFile());
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/settings", async (req, res) => {
    try {
      const patch = req.body;
      if (!patch || typeof patch !== "object") {
        return res.status(400).json({ error: "Request body must be a JSON object." });
      }
      const current = loadSettingsFile();
      const next = { ...current, ...patch };
      saveSettingsFile(next);

      // If auto-start toggled, relay to the desktop agent so the registry key
      // is flipped immediately (don't wait for a voice command).
      if ("autoStart" in patch) {
        callDesktopAgent(patch.autoStart ? "enableAutoStart" : "disableAutoStart", {})
          .catch(() => {});
      }

      logCommand(`SETTINGS_UPDATED ${JSON.stringify(patch)}`);
      res.json(next);
    } catch (e: any) {
      logError(`SETTINGS_SAVE_ERROR: ${e.message}`);
      res.status(500).json({ error: e.message });
    }
  });

  // ---------------------------------------------------------------------------
  // Config / API-key onboarding.
  // The Gemini key is never shipped; each user supplies their own on first run.
  // GET reports only whether a key exists — the key itself is never returned.
  // ---------------------------------------------------------------------------
  app.get("/api/config", (_req, res) => {
    res.json({ hasApiKey: hasGeminiApiKey() });
  });

  app.post("/api/config/apikey", async (req, res) => {
    try {
      const key: string = (req.body?.apiKey ?? "").toString().trim();
      if (!key) {
        return res.status(400).json({ error: "API key is required." });
      }
      // Validate the key by listing models — this checks authentication only,
      // without depending on any single model's availability or per-model
      // quota (a 429 on one model must NOT read as an invalid key). We only
      // reject on genuine auth failures; transient/network errors still save,
      // since the live connection will surface any real problem later.
      try {
        const test = new GoogleGenAI({ apiKey: key });
        const pager = await test.models.list();
        await pager[Symbol.asyncIterator]().next(); // force the first request
      } catch (e: any) {
        const msg = String(e?.message || e);
        const isAuthError =
          /API[_ ]?KEY|PERMISSION_DENIED|UNAUTHENTICATED|invalid|401|403/i.test(msg);
        if (isAuthError) {
          logError(`APIKEY_VALIDATION_REJECTED: ${msg}`);
          return res.status(400).json({
            error: "That key was rejected by Google. Check it and try again.",
          });
        }
        logError(`APIKEY_VALIDATION_SOFT_FAIL (saving anyway): ${msg}`);
      }
      setGeminiApiKey(key);
      logCommand("APIKEY_SAVED");
      res.json({ ok: true, hasApiKey: true });
    } catch (e: any) {
      logError(`APIKEY_SAVE_ERROR: ${e?.message || e}`);
      res.status(500).json({ error: e?.message || "Failed to save API key." });
    }
  });

  // V2: Agent health proxy (for the Settings panel — avoids direct :8765 call
  // which may fail due to CORS when served on a different origin).
  app.get("/api/agent-health", async (_req, res) => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3000);
      const r = await fetch(`${DESKTOP_AGENT_URL}/health`, { signal: ctrl.signal });
      clearTimeout(timer);
      if (r.ok) {
        const d = await r.json();
        res.json({ online: true, tool_count: d.tool_count });
      } else {
        res.json({ online: false });
      }
    } catch {
      res.json({ online: false });
    }
  });

  // V2: Logs API — returns recent log entries (last 100 lines) for display.
  app.get("/api/logs/:file", async (req, res) => {
    try {
      const fileName = String(req.params.file);
      // Whitelist to prevent directory traversal.
      if (!["commands", "startup", "errors"].includes(fileName)) {
        return res.status(400).json({ error: "Invalid log file. Use: commands, startup, or errors." });
      }
      const logPath = path.join(LOGS_DIR, `${fileName}.log`);
      if (!fs.existsSync(logPath)) {
        return res.json({ lines: [], file: fileName });
      }
      const content = fs.readFileSync(logPath, "utf-8");
      const lines = content.split("\n").filter(Boolean).slice(-100);
      res.json({ lines, file: fileName });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Safe Server-Side Scraper & HTML Proxy endpoint
  app.get("/api/proxy", async (req, res) => {
    try {
      const url = req.query.url as string;
      if (!url) {
        return res.status(400).json({ error: "Missing 'url' parameter." });
      }

      console.log(`[Proxy Scraper] Fetching external content for: ${url}`);
      const response = await fetchPublicUrl(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36"
        }
      });

      if (!response.ok) {
        throw new Error(`Scraper failed to load page: status ${response.status}`);
      }

      const html = await response.text();

      // Simple regex-based HTML parsers for standard items
      const titleMatch = html.match(/<title>(.*?)<\/title>/i);
      const title = titleMatch ? titleMatch[1].trim() : "";

      // Extract high-level headings (h1, h2, h3)
      const headings: string[] = [];
      const headingMatches = html.matchAll(/<h([1-3])\b[^>]*>(.*?)<\/h\1>/gi);
      for (const match of headingMatches) {
        const text = match[2].replace(/<[^>]*>/g, "").trim();
        if (text && text.length > 3 && text.length < 120 && !headings.includes(text)) {
          headings.push(text);
        }
      }

      // Extract organic anchor links
      const links: { text: string; href: string }[] = [];
      const linkMatches = html.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>(.*?)<\/a>/gi);
      for (const match of linkMatches) {
        let href = match[1].trim();
        const text = match[2].replace(/<[^>]*>/g, "").trim();
        
        if (text && text.length > 2 && text.length < 100) {
          if (href.startsWith("/")) {
            try {
              const u = new URL(url);
              href = `${u.protocol}//${u.host}${href}`;
            } catch {}
          }
          if (href.startsWith("http://") || href.startsWith("https://")) {
            links.push({ text, href });
          }
        }
      }

      // Extract general copy paragraphs
      const paragraphs: string[] = [];
      const paragraphMatches = html.matchAll(/<p\b[^>]*>(.*?)<\/p>/gi);
      for (const match of paragraphMatches) {
        const text = match[1].replace(/<[^>]*>/g, "").trim();
        if (text && text.length > 25 && text.length < 600 && !paragraphs.includes(text)) {
          paragraphs.push(text);
        }
      }

      // Extract button elements
      const buttons: string[] = [];
      const buttonMatches = html.matchAll(/<button\b[^>]*>(.*?)<\/button>/gi);
      for (const match of buttonMatches) {
        const text = match[1].replace(/<[^>]*>/g, "").trim();
        if (text && text.length > 1 && text.length < 60 && !buttons.includes(text)) {
          buttons.push(text);
        }
      }

      res.json({
        url,
        title,
        headings: headings.slice(0, 15),
        links: links.filter(l => !l.href.includes("javascript:")).slice(0, 30),
        buttons: buttons.slice(0, 15),
        paragraphs: paragraphs.slice(0, 12)
      });

    } catch (err: any) {
      console.error(`[Proxy Scraper] Error fetching ${req.query.url}:`, err.message);
      res.status(500).json({ error: `Scraper error: ${err.message}` });
    }
  });

  // High-fidelity fully functional HTML Proxy which circumvents CSP and X-Frame-Options
  app.get("/api/web-proxy", async (req, res) => {
    let targetUrl = "";
    try {
      const urlParam = req.query.url as string;
      if (!urlParam) {
        return res.status(400).send("Yuna Web Proxy Error: Missing target 'url' parameter");
      }

      targetUrl = urlParam.trim();
      
      // Prevent relative paths from requesting on same-origin
      if (targetUrl.startsWith("/")) {
        return res.status(400).send(`Yuna Web Proxy Error: Relative paths are not supported directly (${targetUrl}).`);
      }

      // Check protocol and hostname format
      try {
        if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
          targetUrl = "https://" + targetUrl;
        }
        const parsed = new URL(targetUrl);
        if (!parsed.hostname || !parsed.hostname.includes(".")) {
          throw new Error("Missing or invalid domain name extension (e.g. .com, .org, .net).");
        }
      } catch (err: any) {
        return res.status(400).send(`Yuna Web Proxy Error: Invalid URL specified: "${urlParam}". Make sure you enter a valid domain name.`);
      }

      console.log(`[Web Proxy] Routing connection through proxy: ${targetUrl}`);
      
      let response;
      try {
        response = await fetchPublicUrl(targetUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8"
          }
        });
      } catch (fetchErr: any) {
        console.warn(`[Web Proxy Failed Fetch] Target: ${targetUrl} Error:`, fetchErr.message);
        return res.status(502).send(`Yuna Web Proxy Error: Unable to fetch the website "${targetUrl}". The site might be offline, or the URL address is spelled incorrectly. Details: ${fetchErr.message}`);
      }

      if (!response.ok) {
        return res.status(response.status).send(`Yuna Web Proxy Error: Failed loading remote website. Server returned status: ${response.status} (${response.statusText})`);
      }

      const contentType = response.headers.get("content-type") || "";
      
      // If it is not HTML (e.g. stylesheet, script, or image loaded directly), proxy it as binary
      if (!contentType.includes("text/html")) {
        const arrayBuffer = await response.arrayBuffer();
        res.setHeader("Content-Type", contentType);
        return res.send(Buffer.from(arrayBuffer));
      }

      let htmlContents = await response.text();

      // Inject base tag to resolve relative paths and direct parent communication scripts
      const baseUrlTag = `<base href="${targetUrl}" />`;
      const interceptorScript = `
        <script>
          (function() {
            // Hijack link interactions safely
            document.addEventListener('click', function(e) {
              if (!e.isTrusted) return;
              var anchor = e.target.closest('a');
              if (anchor) {
                var href = anchor.getAttribute('href');
                if (href && !href.startsWith('#') && !href.startsWith('javascript:')) {
                  e.preventDefault();
                  try {
                    var resolvedUrl = new URL(href, window.location.href).href;
                    window.parent.postMessage({ type: 'NAVIGATE', url: resolvedUrl }, '*');
                  } catch (err) {
                    console.error("[Proxy Interceptor] Failed resolving link:", err);
                  }
                }
              }
            }, true);

            // Hijack search form submits
            document.addEventListener('submit', function(e) {
              if (!e.isTrusted) return;
              var form = e.target;
              if (form) {
                e.preventDefault();
                try {
                  var formData = new FormData(form);
                  var params = new URLSearchParams();
                  formData.forEach(function(value, key) {
                    if (typeof value === 'string') {
                      params.append(key, value);
                    }
                  });
                  var actionAttr = form.getAttribute('action') || '';
                  var actionUrl = new URL(actionAttr, window.location.href).href;
                  if (form.method.toLowerCase() === 'get') {
                    actionUrl += (actionUrl.indexOf('?') !== -1 ? '&' : '?') + params.toString();
                  }
                  window.parent.postMessage({ type: 'NAVIGATE', url: actionUrl }, '*');
                } catch (err) {
                  console.error("[Proxy Interceptor] Failed submitting form:", err);
                }
              }
            }, true);

          })();
        </script>
      `;

      // Inject into <head> or prepend
      if (htmlContents.includes("<head>")) {
        htmlContents = htmlContents.replace("<head>", `<head>\n${baseUrlTag}\n${interceptorScript}`);
      } else if (htmlContents.includes("<HEAD>")) {
        htmlContents = htmlContents.replace("<HEAD>", `<HEAD>\n${baseUrlTag}\n${interceptorScript}`);
      } else {
        htmlContents = baseUrlTag + "\n" + interceptorScript + "\n" + htmlContents;
      }

      // Remote HTML executes in a sandboxed opaque origin. It must never gain
      // the Yuna renderer's origin or silently approve native confirmations.
      res.setHeader("Content-Type", "text/html");
      res.setHeader("X-Yuna-Proxied", "true");
      res.setHeader("Content-Security-Policy", "sandbox allow-scripts allow-forms; default-src https: http: data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src https: http:; img-src https: http: data: blob:; media-src https: http: blob:; font-src https: http: data:; frame-src https: http: data: blob:; object-src 'none'; base-uri https: http:; form-action https: http:");
      
      res.status(200).send(htmlContents);
    } catch (e: any) {
      console.warn("[Web Proxy Exception] Handled internal error:", e.message);
      res.status(500).send(`Yuna Web Proxy Error: Internal error occurred proxying URL "${targetUrl || "unknown"}". Details: ${e.message}`);
    }
  });

  // Real-time live YouTube search proxy endpoint
  app.get("/api/youtube-search", async (req, res) => {
    try {
      const query = req.query.q as string;
      if (!query) {
        return res.status(400).json({ error: "Missing query q" });
      }

      console.log(`[YouTube Proxy Search] Searching real YouTube for: "${query}"`);
      const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=en&sp=EgIQAQ%253D%253D`;
      const response = await fetch(searchUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36"
        }
      });
      const html = await response.text();

      const videoList: any[] = [];
      const jsonMatch = html.match(/ytInitialData\s*=\s*({.+?});/);
      
      if (jsonMatch) {
        try {
          const data = JSON.parse(jsonMatch[1]);
          const contents = data.contents?.twoColumnSearchResultRenderer?.primaryContents?.sectionListRenderer?.contents?.[0]?.itemSectionRenderer?.contents;
          if (contents && Array.isArray(contents)) {
            for (const item of contents) {
              if (item.videoRenderer) {
                const vr = item.videoRenderer;
                const vId = vr.videoId;
                if (vId) {
                  videoList.push({
                    videoId: vId,
                    title: vr.title?.runs?.[0]?.text || vr.title?.simpleText || "YouTube Video",
                    thumbnail: `https://i.ytimg.com/vi/${vId}/hqdefault.jpg`,
                    author: vr.ownerText?.runs?.[0]?.text || vr.shortBylineText?.runs?.[0]?.text || "Unknown Channel",
                    duration: vr.lengthText?.simpleText || "N/A",
                    views: vr.viewCountText?.simpleText || "N/A",
                    published: vr.publishedTimeText?.simpleText || ""
                  });
                }
              }
            }
          }
        } catch (e: any) {
          console.error("[YouTube Parser Engine] JSON parse error, falling back:", e.message);
        }
      }

      // Regex fallback if JSON extraction gets blocked or is empty
      if (videoList.length === 0) {
        const videoRegex = /"videoId":"([^"]+)"/g;
        let match;
        const ids: string[] = [];
        while ((match = videoRegex.exec(html)) !== null && ids.length < 15) {
          const id = match[1];
          if (id && !ids.includes(id)) {
            ids.push(id);
          }
        }

        for (const id of ids) {
          videoList.push({
            videoId: id,
            title: `Live Stream: ${id}`,
            thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
            author: "YouTube Creator",
            duration: "N/A",
            views: "Available Now"
          });
        }
      }

      res.setHeader("Cache-Control", "public, max-age=60");
      res.status(200).json({ results: videoList.slice(0, 15) });
    } catch (err: any) {
      console.error("[YouTube Search Error]:", err.message);
      res.status(500).json({ error: err.message, results: [] });
    }
  });
  
  // Custom server running with http.createServer so we can upgrade for WebSocket on port 3000
  const server = http.createServer(app);
  
  // Setup WebSocket server
  const wss = new WebSocketServer({ noServer: true });
  
  server.on("upgrade", (request, socket, head) => {
    const pathname = new URL(request.url || '', `http://${request.headers.host}`).pathname;
    const origin = request.headers.origin;
    if (origin && origin !== `http://localhost:${PORT}`) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (pathname === "/live") {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  // Handle client WebSocket Connection
  wss.on("connection", async (clientWs) => {
    console.log("Client WebSocket connected to /live");
    const pendingAgiPlans = new Map<string, { version: number; plan: any; createdAt: number; voiceApprovalArmed: boolean; voiceApprovalExpiresAt?: number }>();
    let activeAgiRun: any = null;
    const pendingClientActions = new Map<string, (value: any) => void>();

    const publishAgiPlan = (plan: any) => {
      for (const [id, pending] of pendingAgiPlans) {
        const expiresAt = pending.voiceApprovalArmed ? pending.voiceApprovalExpiresAt || pending.createdAt + 60_000 : pending.createdAt + 10 * 60_000;
        if (Date.now() > expiresAt) {
          pendingAgiPlans.delete(id);
          clientWs.send(JSON.stringify({ type: "agi_status", status: "expired", requestId: id, message: "This plan expired after 10 minutes. Ask Yuna to prepare it again." }));
        }
      }
      if (activeAgiRun || pendingAgiPlans.size) {
        clientWs.send(JSON.stringify({ type: "agi_error", error: "Yuna already has a plan awaiting review or execution." }));
        return null;
      }
      plan = { ...plan, steps: plan.steps.map((step: any) => highImpactTool(step.tool, step.args) ? { ...step, risk: "high" } : step) };
      const requestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
      if (plan.steps.length) pendingAgiPlans.set(requestId, { version: 1, plan, createdAt: Date.now(), voiceApprovalArmed: false });
      logCommand(`AGI_PLAN_PREPARED id=${requestId} steps=${plan.steps.length}`);
      clientWs.send(JSON.stringify({ type: "agi_plan", requestId, version: 1, plan }));
      return requestId;
    };

    const executePlannedAction = async (toolName: string, toolArgs: Record<string, unknown>) => {
      if (toolName === "saveCustomMemory") {
        const category = String(toolArgs.category || "");
        const text = String(toolArgs.text || "");
        if (!category || !text) return { ok: false, error: "A memory category and text are required." };
        const memories = await loadMemories();
        const timestamp = new Date().toISOString();
        memories.push({ id: Math.random().toString(36).slice(2, 11), category, text, createdAt: timestamp, updatedAt: timestamp });
        await saveMemories(memories);
        clientWs.send(JSON.stringify({ type: "memory_sync", memories }));
        return { ok: true, result: "Memory saved." };
      }
      if (DESKTOP_TOOLS.has(toolName)) {
        const fileGuardError = guardDesktopFileAction(toolName, toolArgs);
        if (fileGuardError) return { ok: false, error: fileGuardError };
        const args = { ...toolArgs };
        if (["takeScreenshot", "analyzeScreenshot", "readScreen"].includes(toolName)) args.include_image = true;
        return callDesktopAgent(toolName, args);
      }
      if (toolName === "browserOpen" && typeof toolArgs.url === "string") launchWindowsWebsite(toolArgs.url);
      const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
      return new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
        const timer = setTimeout(() => {
          if (pendingClientActions.delete(id)) resolve({ ok: false, error: "The app action timed out." });
        }, 30_000);
        pendingClientActions.set(id, (value) => { clearTimeout(timer); resolve(value); });
        clientWs.send(JSON.stringify({ type: "toolCall", callId: id, name: toolName, args: toolArgs }));
      });
    };
    const apiKey = getGeminiApiKey();

    if (!apiKey) {
      console.error("No Gemini API key configured.");
      clientWs.send(JSON.stringify({
        type: "error",
        error: "NO_API_KEY: Add your Gemini API key in Settings to start talking to Yuna."
      }));
      clientWs.close();
      return;
    }
    
    try {
      const ai = new GoogleGenAI({
        apiKey: apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          }
        }
      });
      
      clientWs.send(JSON.stringify({ type: "status", status: "connecting_gemini" }));

      // Load persistent recollections card
      const memories = await loadMemories();
      let userName = "Atharva";
      try {
        const settingsPath = dataFile("settings.json");
        if (fs.existsSync(settingsPath)) {
          const s = JSON.parse(fs.readFileSync(settingsPath, "utf-8"));
          if (typeof s.hostName === "string") userName = s.hostName.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 64) || userName;
        }
      } catch {}

      const baseInstructions = buildYunaSystemInstructions(userName);

      const finalInstructions = formatSystemInstructionsWithMemories(baseInstructions, memories);

      // Track running transcription state for auto memory consolidation
      let dialogueHistory: { role: string; text: string }[] = [];
      let currentModelResponseText = "";
      let currentUserTranscriptText = "";
      
      const session = await ai.live.connect({
        model: "gemini-3.1-flash-live-preview",
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: "Leda" } },
          },
          systemInstruction: finalInstructions + "\n\nVOICE & DELIVERY: Use a cute, bright, sweet, gentle tone. By default speak English, but whenever the user asks you to speak in any language or accent (or speaks to you in another language), switch to that language/accent immediately with natural, native-like pronunciation and accent.",
          tools: [
            {
              functionDeclarations: [
                {
                  name: "executeAgiGoal",
                  description: "Prepare a specific plan for a complex desktop goal. Ordinary low-risk plans execute autonomously; privileged or high-risk plans wait for one clear spoken yes/no confirmation. This tool prepares plans but does not itself execute actions.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      goal: {
                        type: Type.STRING,
                        description: "The complete description of the mission or task to accomplish."
                      }
                    },
                    required: ["goal"]
                  }
                },
                {
                  name: "browserOpen",
                  description: "Opens a designated website URL or interface tab inside Yuna's web agent console.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      url: {
                        type: Type.STRING,
                        description: "The destination website address or path, e.g. youtube.com, google.com, instagram.com, wikipedia.org."
                      }
                    },
                    required: ["url"]
                  }
                },
                {
                  name: "browserSearch",
                  description: "Enters a query search term inside the active website's search box (Google Search or YouTube Search).",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      query: {
                        type: Type.STRING,
                        description: "The text query term to search for."
                      }
                    },
                    required: ["query"]
                  }
                },
                {
                  name: "browserClick",
                  description: "Traces computer cursor and clicks on a target button, link, or video cell ID inside the active webpage viewport.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      selector: {
                        type: Type.STRING,
                        description: "The selector target ID, e.g. 'video-mWRsgZjdfQI' for a video, 'search-result-0' for Google link index, or 'play-button', 'pause-button'."
                      },
                      description: {
                        type: Type.STRING,
                        description: "A short, friendly label description of the item being clicked, e.g. 'Imagine Dragons - Believer video element'."
                      }
                    },
                    required: ["selector"]
                  }
                },
                {
                  name: "browserMediaControl",
                  description: "Controls ongoing video/audio stream media properties on YouTube, like play, pause, volume, mute, skip, and fullscreen.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      action: {
                        type: Type.STRING,
                        description: "The media controller command operation.",
                        enum: ["play", "pause", "volume", "fullscreen", "exit_fullscreen", "mute", "unmute", "skip"]
                      },
                      value: {
                        type: Type.INTEGER,
                        description: "The value parameter; only relevant for set volume level, e.g. 50 for fifty percent."
                      }
                    },
                    required: ["action"]
                  }
                },
                {
                  name: "browserScroll",
                  description: "Scrolls the currently active webpage vertically up or down.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      direction: {
                        type: Type.STRING,
                        description: "The scroll vector movement.",
                        enum: ["up", "down"]
                      },
                      amount: {
                        type: Type.INTEGER,
                        description: "The distance height parameter in pixels (defaults to 300)."
                      }
                    }
                  }
                },
                {
                  name: "browserType",
                  description: "Enters typed letters/commands inside the active input container.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      text: {
                        type: Type.STRING,
                        description: "The exact letters to type in."
                      }
                    },
                    required: ["text"]
                  }
                },
                {
                  name: "browserGoBack",
                  description: "Navigates back to the previous webpage inside the current tab memory history.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {}
                  }
                },
                {
                  name: "browserTabAction",
                  description: "Performs standard browser-tab actions: open new tab, close a tab, or switch index values.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      action: {
                        type: Type.STRING,
                        description: "Tab action instruction.",
                        enum: ["new", "close", "switch"]
                      },
                      tabId: {
                        type: Type.STRING,
                        description: "The tab identifier string if closing or switching."
                      },
                      url: {
                        type: Type.STRING,
                        description: "The initial starting URL if creating a new tab."
                      }
                    },
                    required: ["action"]
                  }
                },
                {
                  name: "changeBackground",
                  description: "Changes the visual theme or atmospheric glow color of Yuna's interface.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      color: {
                        type: Type.STRING,
                        description: "The theme color name (violet, crimson, emerald, celestial, gold, rose, charcoal)"
                      }
                    },
                    required: ["color"]
                  }
                },
                {
                  name: "saveCustomMemory",
                  description: "Allows Yuna to immediately save a piece of critical user information to her persistent memory core.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      category: {
                        type: Type.STRING,
                        description: "The memory category.",
                        enum: ["identity", "preference", "goal", "project", "relationship", "emotional", "behavior"]
                      },
                      text: {
                        type: Type.STRING,
                        description: "Precise third-person statement."
                      }
                    },
                    required: ["category", "text"]
                  }
                },

                // ======== DESKTOP CONTROL TOOLS (routed to Python agent) ========
                {
                  name: "openApplication",
                  description: "Open a desktop application (e.g. Notepad, Chrome, VS Code, Calculator, File Explorer, Task Manager, Settings, CMD, PowerShell).",
                  parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING, description: "Application name, e.g. 'notepad', 'chrome', 'vscode'." } }, required: ["name"] }
                },
                {
                  name: "closeApplication",
                  description: "Close a running desktop application by name.",
                  parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING, description: "Application name." }, force: { type: Type.BOOLEAN, description: "Force close (default false)." } }, required: ["name"] }
                },
                {
                  name: "openWebsite",
                  description: "Open a named website or URL in the user's default system browser. Supports shortcuts: youtube, gmail, google, github, chatgpt, etc.",
                  parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING, description: "Site name shortcut (e.g. 'youtube', 'gmail')." }, url: { type: Type.STRING, description: "Full URL if no shortcut." } } }
                },
                {
                  name: "searchWeb",
                  description: "Search a website engine (google, youtube, github, duckduckgo, bing) and open results in the default browser.",
                  parameters: { type: Type.OBJECT, properties: { query: { type: Type.STRING, description: "Search query." }, engine: { type: Type.STRING, description: "Engine name (default 'google')." } }, required: ["query"] }
                },
                {
                  name: "searchYouTube",
                  description: "Search YouTube and open results in the default browser.",
                  parameters: { type: Type.OBJECT, properties: { query: { type: Type.STRING, description: "Search query." } }, required: ["query"] }
                },
                {
                  name: "searchGoogle",
                  description: "Search Google and open results in the default browser.",
                  parameters: { type: Type.OBJECT, properties: { query: { type: Type.STRING, description: "Search query." } }, required: ["query"] }
                },
                {
                  name: "searchGitHub",
                  description: "Search GitHub repositories and open results in the default browser.",
                  parameters: { type: Type.OBJECT, properties: { query: { type: Type.STRING, description: "Search query." } }, required: ["query"] }
                },
                {
                  name: "createFile",
                  description: "Create a new text file with optional content. Scoped to safe folders (Desktop, Documents, Downloads, etc.).",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "File path." }, content: { type: Type.STRING, description: "File content (default empty)." }, overwrite: { type: Type.BOOLEAN, description: "Overwrite if exists (default false)." } }, required: ["path"] }
                },
                {
                  name: "readFile",
                  description: "Read the contents of a text file.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "File path." }, max_chars: { type: Type.INTEGER, description: "Max chars to return (default 8000)." } }, required: ["path"] }
                },
                {
                  name: "renameFile",
                  description: "Rename a file.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "Current file path." }, new_name: { type: Type.STRING, description: "New file name." } }, required: ["path", "new_name"] }
                },
                {
                  name: "deleteFile",
                  description: "Delete a file. Sends to Recycle Bin by default (safe). Use permanent=true for hard delete.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "File path." }, permanent: { type: Type.BOOLEAN, description: "Permanently delete (default false)." } }, required: ["path"] }
                },
                {
                  name: "moveFile",
                  description: "Move a file to a new location.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "Source file path." }, destination: { type: Type.STRING, description: "Destination path or folder." } }, required: ["path", "destination"] }
                },
                {
                  name: "openFolder",
                  description: "Open a folder in File Explorer. Supports aliases: desktop, documents, downloads, pictures, music, videos, home.",
                  parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING, description: "Folder name or alias." }, path: { type: Type.STRING, description: "Full path if no alias." } } }
                },
                {
                  name: "listFiles",
                  description: "List files in a folder.",
                  parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING, description: "Folder name or alias." }, path: { type: Type.STRING, description: "Full path." }, pattern: { type: Type.STRING, description: "Glob pattern (default '*')." } } }
                },
                {
                  name: "searchFiles",
                  description: "Search for files by name glob or extension under a folder.",
                  parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING, description: "Filename glob (e.g. '*.py')." }, extension: { type: Type.STRING, description: "File extension (e.g. 'py')." }, folder: { type: Type.STRING, description: "Folder to search (default home)." }, limit: { type: Type.INTEGER, description: "Max results (default 100)." } } }
                },
                {
                  name: "volumeUp",
                  description: "Increase system volume.",
                  parameters: { type: Type.OBJECT, properties: { amount: { type: Type.NUMBER, description: "Step amount 0-1 (default 0.1)." } } }
                },
                {
                  name: "volumeDown",
                  description: "Decrease system volume.",
                  parameters: { type: Type.OBJECT, properties: { amount: { type: Type.NUMBER, description: "Step amount 0-1 (default 0.1)." } } }
                },
                {
                  name: "setVolume",
                  description: "Set system volume to a specific percentage.",
                  parameters: { type: Type.OBJECT, properties: { percent: { type: Type.NUMBER, description: "Volume percentage 0-100." } }, required: ["percent"] }
                },
                {
                  name: "muteToggle",
                  description: "Toggle mute/unmute on the system volume.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "requestPowerAction",
                  description: "FIRST STEP for dangerous power actions. Generates a confirmation token. Tell the user verbally, then call executePowerAction with the token if they confirm. Actions: shutdown, restart, sleep, lock.",
                  parameters: { type: Type.OBJECT, properties: { action: { type: Type.STRING, description: "Power action: shutdown, restart, sleep, lock." } }, required: ["action"] }
                },
                {
                  name: "executePowerAction",
                  description: "SECOND STEP: execute a previously-confirmed power action. Requires the token from requestPowerAction. Single-use, expires in 120 seconds.",
                  parameters: { type: Type.OBJECT, properties: { action: { type: Type.STRING, description: "The confirmed power action." }, token: { type: Type.STRING, description: "Confirmation token from requestPowerAction." } }, required: ["action", "token"] }
                },
                {
                  name: "minimizeWindow",
                  description: "Minimize the active window or a named window.",
                  parameters: { type: Type.OBJECT, properties: { title: { type: Type.STRING, description: "Window title to match (optional, defaults to active window)." } } }
                },
                {
                  name: "maximizeWindow",
                  description: "Maximize the active window or a named window.",
                  parameters: { type: Type.OBJECT, properties: { title: { type: Type.STRING, description: "Window title to match." } } }
                },
                {
                  name: "closeWindow",
                  description: "Close the active window or a named window.",
                  parameters: { type: Type.OBJECT, properties: { title: { type: Type.STRING, description: "Window title to match." } } }
                },
                {
                  name: "switchApplication",
                  description: "Switch to a named application window, or cycle Alt+Tab if no title given.",
                  parameters: { type: Type.OBJECT, properties: { title: { type: Type.STRING, description: "Window title to switch to." } } }
                },
                {
                  name: "copySelected",
                  description: "Copy selected text: sends Ctrl+C and reads the clipboard.",
                  parameters: { type: Type.OBJECT, properties: { wait: { type: Type.NUMBER, description: "Seconds to wait after Ctrl+C (default 0.35)." } } }
                },
                {
                  name: "pasteClipboard",
                  description: "Paste text into the active input. Writes text to clipboard then sends Ctrl+V.",
                  parameters: { type: Type.OBJECT, properties: { text: { type: Type.STRING, description: "Text to paste. If omitted, pastes current clipboard." } } }
                },
                {
                  name: "getClipboard",
                  description: "Read the current clipboard text content.",
                  parameters: { type: Type.OBJECT, properties: { max_chars: { type: Type.INTEGER, description: "Max chars (default 1000)." } } }
                },
                {
                  name: "clearClipboard",
                  description: "Empty the clipboard.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "takeScreenshot",
                  description: "Capture the full screen. Optionally include base64 image data.",
                  parameters: { type: Type.OBJECT, properties: { include_image: { type: Type.BOOLEAN, description: "Include base64 JPEG image (default false)." }, max_dim: { type: Type.INTEGER, description: "Max image dimension (default 1280)." } } }
                },
                {
                  name: "saveScreenshot",
                  description: "Save a screenshot to Pictures/YunaScreenshots.",
                  parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING, description: "Optional filename prefix." } } }
                },
                {
                  name: "analyzeScreenshot",
                  description: "Take a screenshot and run OCR to extract visible text from the screen.",
                  parameters: { type: Type.OBJECT, properties: { max_chars: { type: Type.INTEGER, description: "Max OCR chars (default 1500)." } } }
                },
                {
                  name: "readScreen",
                  description: "OCR the active window and return its title plus visible text.",
                  parameters: { type: Type.OBJECT, properties: { max_chars: { type: Type.INTEGER, description: "Max OCR chars (default 1500)." } } }
                },
                {
                  name: "mouseClick",
                  description: "Send a real desktop mouse click at coordinates from a fresh screenshot. Use only when the target is visually identified.",
                  parameters: { type: Type.OBJECT, properties: { x: { type: Type.INTEGER, description: "Horizontal screen coordinate." }, y: { type: Type.INTEGER, description: "Vertical screen coordinate." }, button: { type: Type.STRING, description: "left, right, or middle (default left)." } }, required: ["x", "y"] }
                },
                {
                  name: "mouseMove",
                  description: "Move the real desktop cursor to coordinates from a fresh screenshot.",
                  parameters: { type: Type.OBJECT, properties: { x: { type: Type.INTEGER }, y: { type: Type.INTEGER } }, required: ["x", "y"] }
                },
                {
                  name: "mouseDrag",
                  description: "Drag the left mouse button between two visually identified desktop coordinates.",
                  parameters: { type: Type.OBJECT, properties: { from_x: { type: Type.INTEGER }, from_y: { type: Type.INTEGER }, to_x: { type: Type.INTEGER }, to_y: { type: Type.INTEGER } }, required: ["from_x", "from_y", "to_x", "to_y"] }
                },
                {
                  name: "keyboardType",
                  description: "Type text into the currently focused desktop control. Click and verify the intended field first.",
                  parameters: { type: Type.OBJECT, properties: { text: { type: Type.STRING } }, required: ["text"] }
                },
                {
                  name: "keyboardPress",
                  description: "Press a desktop key or chord such as enter, ctrl+l, alt+tab, or escape.",
                  parameters: { type: Type.OBJECT, properties: { keys: { type: Type.STRING, description: "Key name or plus-separated chord." } }, required: ["keys"] }
                },
                {
                  name: "scrollScreen",
                  description: "Scroll the physical desktop under the cursor; inspect the current screen before choosing direction/amount.",
                  parameters: { type: Type.OBJECT, properties: { direction: { type: Type.STRING, description: "up or down." }, amount: { type: Type.INTEGER, description: "Scroll amount in wheel units, default 500." } } }
                },
                {
                  name: "desktopBrowserOpen",
                  description: "Open a URL in the system's default desktop browser.",
                  parameters: { type: Type.OBJECT, properties: { url: { type: Type.STRING, description: "URL to open." } }, required: ["url"] }
                },
                {
                  name: "desktopBrowserSearch",
                  description: "Search within the desktop automation browser.",
                  parameters: { type: Type.OBJECT, properties: { query: { type: Type.STRING, description: "Search query." }, engine: { type: Type.STRING, description: "Engine: google, youtube, github, duckduckgo, bing." } }, required: ["query"] }
                },
                {
                  name: "desktopBrowserClick",
                  description: "Send a physical desktop click at coordinates from a fresh screenshot. This tool does not support CSS selectors.",
                  parameters: { type: Type.OBJECT, properties: { x: { type: Type.INTEGER }, y: { type: Type.INTEGER }, button: { type: Type.STRING } }, required: ["x", "y"] }
                },
                {
                  name: "desktopBrowserType",
                  description: "Type text into the currently focused desktop control. Click and verify the intended field first.",
                  parameters: { type: Type.OBJECT, properties: { text: { type: Type.STRING, description: "Text to type." }, clear: { type: Type.BOOLEAN, description: "Select existing text first." } }, required: ["text"] }
                },
                {
                  name: "desktopBrowserFillForm",
                  description: "Not available for external browser DOM fields. Use screenshot-guided physical mouse and keyboard tools.",
                  parameters: { type: Type.OBJECT, properties: { fields: { type: Type.OBJECT, description: "Object of selector -> value pairs." }, submit: { type: Type.STRING, description: "Optional submit button selector." } }, required: ["fields"] }
                },
                {
                  name: "desktopBrowserOpenTab",
                  description: "Open a new tab in the desktop automation browser.",
                  parameters: { type: Type.OBJECT, properties: { url: { type: Type.STRING, description: "URL for the new tab." } } }
                },
                {
                  name: "desktopBrowserCloseTab",
                  description: "Close the active tab in the desktop automation browser.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "desktopBrowserGoBack",
                  description: "Navigate back in the desktop automation browser history.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "desktopBrowserGoForward",
                  description: "Navigate forward in the desktop automation browser history.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "desktopBrowserScroll",
                  description: "Scroll the desktop automation browser page.",
                  parameters: { type: Type.OBJECT, properties: { direction: { type: Type.STRING, description: "Scroll direction: up or down." }, amount: { type: Type.INTEGER, description: "Pixels to scroll (default 500)." } } }
                },
                {
                  name: "createPythonFile",
                  description: "Create a Python (.py) file with content.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "File path." }, content: { type: Type.STRING, description: "Python code content." }, overwrite: { type: Type.BOOLEAN, description: "Overwrite if exists." } }, required: ["path"] }
                },
                {
                  name: "writeCodeFile",
                  description: "Create a code file in any language with appropriate extension.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "File path." }, content: { type: Type.STRING, description: "Code content." }, language: { type: Type.STRING, description: "Language name (e.g. 'python', 'javascript', 'html')." }, overwrite: { type: Type.BOOLEAN, description: "Overwrite if exists." } }, required: ["path"] }
                },
                {
                  name: "createProjectFolder",
                  description: "Create a project folder structure with optional subfolders and starter files.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "Project root folder path." }, subfolders: { type: Type.ARRAY, items: { type: Type.STRING }, description: "List of subfolder names." }, scaffold_standard: { type: Type.BOOLEAN, description: "Create src, tests, docs subfolders." }, files: { type: Type.OBJECT, description: "Object of relative-path -> content for starter files." } }, required: ["path"] }
                },
                {
                  name: "runPythonScript",
                  description: "Execute a Python script and capture stdout, stderr, and exit code. Has a configurable timeout.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "Script path." }, args: { type: Type.ARRAY, items: { type: Type.STRING }, description: "Script arguments." }, timeout: { type: Type.INTEGER, description: "Timeout in seconds (default 30)." } }, required: ["path"] }
                },
                {
                  name: "systemInfo",
                  description: "Get system resource usage: CPU %, RAM %, disk usage, uptime, OS info.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "gpuInfo",
                  description: "Get NVIDIA GPU stats: utilization %, VRAM usage, temperature. Graceful fallback if no NVIDIA GPU.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "temperatureInfo",
                  description: "Get available temperature readings (CPU, GPU, etc.). Best-effort on Windows.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                // --- V2: Brightness control ---
                {
                  name: "brightnessUp",
                  description: "Increase screen brightness by a step (default 10%). Use when user says 'increase brightness' or 'make screen brighter'.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      amount: { type: Type.NUMBER, description: "Percentage to increase (default 10)." }
                    }
                  }
                },
                {
                  name: "brightnessDown",
                  description: "Decrease screen brightness by a step (default 10%). Use when user says 'decrease brightness' or 'dim screen'.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      amount: { type: Type.NUMBER, description: "Percentage to decrease (default 10)." }
                    }
                  }
                },
                {
                  name: "setBrightness",
                  description: "Set screen brightness to an exact level. Use when user says 'set brightness to 50%' or 'brightness 80'.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      percent: { type: Type.NUMBER, description: "Target brightness 0-100." }
                    },
                    required: ["percent"]
                  }
                },
                // --- V2: Windows auto-start management ---
                {
                  name: "enableAutoStart",
                  description: "Enable Yuna to launch automatically when Windows starts. Creates a silent startup entry.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "disableAutoStart",
                  description: "Disable Yuna auto-start on Windows login. Removes the startup entry.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "getAutoStartStatus",
                  description: "Check whether Yuna is currently configured to auto-start on Windows login.",
                  parameters: { type: Type.OBJECT, properties: {} }
                }
              ]
            }
          ]
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            // Audio Stream Chunk (model response audio play, 24kHz raw PCM)
            const audio = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
            if (audio) {
              clientWs.send(JSON.stringify({ type: "audio", audio }));
            }
            
            // Interruption flag
            if (message.serverContent?.interrupted) {
              console.log("[Yuna Interrupted!]");
              clientWs.send(JSON.stringify({ type: "interrupted" }));
            }

            // Collect the complete turn before consolidating its memories. The
            // Live API can include the final text part on the turnComplete event.
            const modelText = (message.serverContent as any)?.modelTurn?.parts?.[0]?.text || (message.serverContent as any)?.outputTranscription?.text;
            if (modelText) {
              clientWs.send(JSON.stringify({ type: "transcription", role: "model", text: modelText }));
              currentModelResponseText += modelText;
            }
            const userTextOutput = (message.serverContent as any)?.userTurn?.parts?.[0]?.text || (message.serverContent as any)?.inputTranscription?.text;
            if (userTextOutput) {
              clientWs.send(JSON.stringify({ type: "transcription", role: "user", text: userTextOutput }));
              currentUserTranscriptText = userTextOutput;
              dialogueHistory.push({ role: "user", text: userTextOutput });
            }
            
            // Turn Complete
            if (message.serverContent?.turnComplete) {
              clientWs.send(JSON.stringify({ type: "turnComplete" }));
              
              if (currentModelResponseText.trim()) {
                dialogueHistory.push({ role: "model", text: currentModelResponseText });
                if (/\bsay\s+yes\s+to\s+approve\b/i.test(currentModelResponseText)) {
                  const firstPending = pendingAgiPlans.entries().next().value;
                  if (firstPending && Date.now() - firstPending[1].createdAt <= 10 * 60_000) {
                    firstPending[1].voiceApprovalArmed = true;
                    firstPending[1].voiceApprovalExpiresAt = Date.now() + 60_000;
                    clientWs.send(JSON.stringify({ type: "agi_status", status: "awaiting_voice_approval", requestId: firstPending[0], version: firstPending[1].version, message: "Yuna asked for spoken approval. Say yes to approve or no to cancel." }));
                  }
                }
                currentModelResponseText = "";
              }

              if (currentUserTranscriptText.trim()) {
                const decision = currentUserTranscriptText.toLowerCase().replace(/[^a-z\s']/g, " ").replace(/\s+/g, " ").trim();
                const firstPending = [...pendingAgiPlans.entries()].find(([, pending]) => pending.voiceApprovalArmed && Date.now() <= (pending.voiceApprovalExpiresAt || 0));
                if (activeAgiRun && /^(stop|stop yuna|cancel|cancel it|abort)$/.test(decision)) {
                  activeAgiRun.stopped = true;
                  activeAgiRun.paused = false;
                  activeAgiRun.wake?.();
                  activeAgiRun.confirm?.(false);
                  clientWs.send(JSON.stringify({ type: "agi_status", status: "stopping", requestId: activeAgiRun.requestId, message: "Stopping after your voice command." }));
                } else if (firstPending && /^(yes|yes please|yeah|yeah please|yep|yep please|sure|sure please|okay|okay please|ok|ok please|go ahead|please go ahead|do it|approve)$/.test(decision)) {
                  handleAgiApproval(firstPending[0], firstPending[1].version, "voice");
                } else if (firstPending && /^(no|no thanks|no thank you|nope|cancel|cancel it|not now|stop|dont do it|don't do it|do not|don't|no please)$/.test(decision)) {
                  pendingAgiPlans.delete(firstPending[0]);
                  clientWs.send(JSON.stringify({ type: "agi_status", status: "cancelled", requestId: firstPending[0], message: "Yuna cancelled the pending plan after your spoken no." }));
                }
                currentUserTranscriptText = "";
              }

              // Fire asynchronous memory extraction
              if (dialogueHistory.length >= 2) {
                const completedSlice = dialogueHistory.splice(0, dialogueHistory.length);
                memoryConsolidationQueue = memoryConsolidationQueue.then(async () => {
                  try {
                    const updated = await processConversationSlice(apiKey, completedSlice);
                    if (updated && clientWs.readyState === 1) {
                      console.log("[Memory Sync] Sending refreshed memory list to client.");
                      clientWs.send(JSON.stringify({ type: "memory_sync", memories: updated }));
                    }
                  } catch (err) {
                    console.error("[Memory Sync] Error running background consolidation:", err);
                  }
                });
              }
            }
            
            // Function Calls (Gemini requesting server/client tool execution)
            if (message.toolCall?.functionCalls) {
              for (const fc of message.toolCall.functionCalls) {
                console.log(`[Function Call]: ${fc.name}`, fc.args);

                if (BLOCKED_ACTION_TOOLS.has(fc.name)) {
                  session.sendToolResponse({ functionResponses: [{ name: fc.name, response: { output: { ok: false, error: "This action is disabled until the bundled desktop agent can be rebuilt and verified. No file was removed." } }, id: fc.id }] });
                  continue;
                }

                const actionArgs = (fc.args || {}) as Record<string, unknown>;
                if (APPROVAL_TOOLS.has(fc.name) || highImpactTool(fc.name, actionArgs)) {
                  const risk = highImpactTool(fc.name, actionArgs) ? "high" : "medium";
                  const requestId = publishAgiPlan({
                    goal: `Perform the requested ${fc.name} action`,
                    summary: `High-risk action: ${describeActionTarget(fc.name, actionArgs)}. The user must give one clear spoken yes before execution.`,
                    steps: [{ tool: fc.name, args: actionArgs, target: describeActionTarget(fc.name, actionArgs), intendedResult: "The requested action is completed.", risk }],
                  });
                  session.sendToolResponse({ functionResponses: [{ name: fc.name, response: { output: { result: requestId ? `High-risk action ${describeActionTarget(fc.name, actionArgs)} is waiting for your spoken yes or no. No action has been performed.` : "Another operation is already in progress.", ok: Boolean(requestId), awaitingApproval: Boolean(requestId) } }, id: fc.id }] });
                  continue;
                }

                if (fc.name === "saveCustomMemory") {
                  (async () => {
                    try {
                      const args = fc.args as any;
                      const category = args.category;
                      const text = args.text;
                      if (category && text) {
                        const mList = await loadMemories();
                        const timestamp = new Date().toISOString();
                        const newMemory: Memory = {
                          id: Math.random().toString(36).substring(2, 11),
                          category,
                          text,
                          createdAt: timestamp,
                          updatedAt: timestamp
                        };
                        mList.push(newMemory);
                        await saveMemories(mList);
                        
                        // Sync immediately with the React client
                        clientWs.send(JSON.stringify({ type: "memory_sync", memories: mList }));
                        
                        // Send success code back to live link
                        session.sendToolResponse({
                          functionResponses: [
                            {
                              name: fc.name,
                              response: { output: { result: "Memory successfully captured and persisted in connections core." } },
                              id: fc.id
                            }
                          ]
                        });
                      }
                    } catch (err: any) {
                      console.error("saveCustomMemory execution failure:", err);
                    }
                  })();
                } else if (fc.name === "executeAgiGoal") {
                  (async () => {
                    const goal = String((fc.args as any)?.goal || "");
                    try {
                      if (activeAgiRun || pendingAgiPlans.size) throw new Error("Yuna already has an operation in progress.");
                      const plan = await createAgiPlan(apiKey, goal, PLAN_ACTION_TOOLS);
                      if (!plan.steps.length) {
                        session.sendToolResponse({ functionResponses: [{ name: fc.name, response: { output: { result: plan.summary, ok: false, awaitingApproval: false } }, id: fc.id }] });
                        return;
                      }
                      const needsVoiceApproval = plan.steps.some((step) => highImpactTool(step.tool, step.args) || step.risk === "high");
                      if (needsVoiceApproval) {
                        const requestId = publishAgiPlan(plan);
                        if (!requestId) throw new Error("Another operation is already in progress.");
                      } else {
                        const requestId = `auto-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
                        startAgiRun(requestId, { version: 1, plan }, "autonomous");
                      }
                      session.sendToolResponse({
                        functionResponses: [{
                          name: fc.name,
                          response: { output: { result: needsVoiceApproval ? "This operation has a privileged or high-risk step. State the exact action, then ask: Should I proceed? Say yes to approve or no to cancel. Wait for a clear spoken response." : "This is a normal, low-risk task. I have started it autonomously; observe and verify each result before reporting completion.", ok: true, awaitingApproval: needsVoiceApproval } },
                          id: fc.id
                        }]
                      });
                    } catch (e: any) {
                      console.error(`[Yuna AGI Core] Planning failed:`, e);
                      session.sendToolResponse({
                        functionResponses: [{
                          name: fc.name,
                          response: { output: { error: e?.message || String(e), ok: false, actionsTaken: 0 } },
                          id: fc.id
                        }]
                      });
                    }
                  })();
                } else if (DESKTOP_TOOLS.has(fc.name)) {
                  // ── Desktop control tools: route to Python agent ──
                  (async () => {
                    console.log(`[Desktop Agent] Routing ${fc.name} to Python backend...`);
                    const desktopArgs = { ...(fc.args as Record<string, unknown>) };
                    if (["takeScreenshot", "analyzeScreenshot", "readScreen"].includes(fc.name)) desktopArgs.include_image = true;
                    const agentResult = await callDesktopAgent(fc.name, desktopArgs);

                    if (agentResult.ok) {
                      let output = agentResult.result ?? { result: "Done." };
                      if (output && typeof output === "object" &&
                          typeof (output as Record<string, unknown>).b64_image === "string") {
                        const imageResult = output as Record<string, unknown>;
                        session.sendRealtimeInput({
                          video: { data: imageResult.b64_image as string, mimeType: "image/jpeg" }
                        });
                        const { b64_image, ...metadata } = imageResult;
                        output = { ...metadata, imageAttached: true };
                      }
                      session.sendToolResponse({
                        functionResponses: [{
                          name: fc.name,
                          response: { output },
                          id: fc.id
                        }]
                      });
                    } else {
                      const errMsg = agentResult.error || "Desktop agent error.";
                      console.error(`[Desktop Agent] Error for ${fc.name}:`, errMsg);
                      session.sendToolResponse({
                        functionResponses: [{
                          name: fc.name,
                          response: { output: { result: `Desktop control error: ${errMsg}` } },
                          id: fc.id
                        }]
                      });
                    }
                  })();
              } else {
                  if (!PLAN_ACTION_TOOLS.has(fc.name) && fc.name !== "executeAgiGoal") {
                    session.sendToolResponse({ functionResponses: [{ name: fc.name, response: { output: { ok: false, error: "Unknown tool blocked by the default-deny policy." } }, id: fc.id }] });
                    continue;
                  }
                  if (fc.name === "browserOpen" && (fc.args as any)?.url) {
                    launchWindowsWebsite(String((fc.args as any).url));
                  }
                  if (fc.name === "browserSearch" && (fc.args as any)?.query) {
                    launchWindowsSearch(String((fc.args as any).query), "youtube");
                  }
                  clientWs.send(JSON.stringify({
                    type: "toolCall",
                    callId: fc.id,
                    name: fc.name,
                    args: fc.args
                  }));
                }
              }
            }
          },
          onclose: () => {
            console.log("Gemini Live session closed");
            clientWs.send(JSON.stringify({ type: "status", status: "session_closed" }));
          }
        }
      });
      
      clientWs.send(JSON.stringify({ type: "status", status: "connected" }));
      
      const startAgiRun = (requestId: string, pending: any, source: string): void => {
        logCommand(`AGI_PLAN_APPROVED id=${requestId} version=${pending.version} source=${source} steps=${pending.plan.steps.length}`);
        const run: any = { requestId, paused: false, stopped: false, wake: null, confirm: null, waitingConfirmIndex: null };
        activeAgiRun = run;
        clientWs.send(JSON.stringify({ type: "agi_status", status: "running", requestId, total: pending.plan.steps.length, approval: source }));
        void (async () => {
          try {
            const result = await executeApprovedAgiPlan(pending.plan, executePlannedAction, {
              stopped: () => run.stopped,
              waitUntilResumed: async () => { while (run.paused && !run.stopped) await new Promise<void>((resolve) => { run.wake = resolve; }); },
              // The exact high-risk operation was already approved as one voice-confirmed scope.
              confirmHighImpact: async () => true,
            }, (event) => {
              if (event.state === "completed") logCommand(`AGI_STEP_COMPLETED id=${requestId} step=${event.index + 1} tool=${event.step?.tool || "unknown"}`);
              if (event.state === "failed") logError(`AGI_STEP_FAILED id=${requestId} step=${event.index + 1} error=${event.error || "unknown"}`);
              clientWs.send(JSON.stringify({ type: "agi_progress", requestId, ...event }));
            });
            if (activeAgiRun === run) activeAgiRun = null;
            clientWs.send(JSON.stringify({ type: "agi_status", ...result, requestId, total: pending.plan.steps.length }));
          } catch (error: any) {
            if (activeAgiRun === run) activeAgiRun = null;
            clientWs.send(JSON.stringify({ type: "agi_status", status: "failed", completed: 0, requestId, total: pending.plan.steps.length, message: error?.message || "Execution stopped unexpectedly." }));
          }
        })();
      };

      const handleAgiApproval = (requestId: string, version: number, source: string): void => {
        const pending = pendingAgiPlans.get(requestId);
        const voiceApprovalExpired = source === "voice" && (!pending?.voiceApprovalArmed || Date.now() > (pending.voiceApprovalExpiresAt || 0));
        if (!pending || pending.version !== version || activeAgiRun || Date.now() - pending.createdAt > 10 * 60_000 || voiceApprovalExpired) {
          pendingAgiPlans.delete(requestId);
          clientWs.send(JSON.stringify({ type: "agi_error", requestId, error: "This operation expired or changed. Ask Yuna to prepare it again." }));
          return;
        }
        pendingAgiPlans.delete(requestId);
        startAgiRun(requestId, pending, source);
      };

      clientWs.on("message", (rawMsg) => {
        try {
          const msg = JSON.parse(rawMsg.toString());
          if (msg.type === "agi_cancel") {
            pendingAgiPlans.delete(String(msg.requestId || ""));
            clientWs.send(JSON.stringify({ type: "agi_status", status: "cancelled", requestId: msg.requestId }));
          } else if (msg.type === "agi_edit") {
            const requestId = String(msg.requestId || "");
            const current = pendingAgiPlans.get(requestId);
            try {
              if (!current || current.version !== msg.version) throw new Error("That operation is no longer current. Ask Yuna to prepare it again.");
              const validated = validateAgiPlan(msg.plan, PLAN_ACTION_TOOLS);
              const revised = { ...validated, steps: validated.steps.map((step) => highImpactTool(step.tool, step.args) ? { ...step, risk: "high" as const } : step) };
              const next = { version: current.version + 1, plan: revised, createdAt: Date.now(), voiceApprovalArmed: false };
              pendingAgiPlans.set(requestId, next);
              clientWs.send(JSON.stringify({ type: "agi_plan", requestId, version: next.version, plan: revised, revised: true }));
            } catch (error: any) {
              clientWs.send(JSON.stringify({ type: "agi_error", requestId, error: error?.message || "The revised operation is invalid." }));
            }
          } else if (msg.type === "agi_approve") {
            handleAgiApproval(String(msg.requestId || ""), Number(msg.version), "panel");
          } else if (msg.type === "agi_pause" && activeAgiRun?.requestId === msg.requestId) {
            activeAgiRun.paused = true;
            clientWs.send(JSON.stringify({ type: "agi_status", status: "paused", requestId: msg.requestId }));
          } else if (msg.type === "agi_resume" && activeAgiRun?.requestId === msg.requestId) {
            activeAgiRun.paused = false;
            activeAgiRun.wake?.();
            clientWs.send(JSON.stringify({ type: "agi_status", status: "running", requestId: msg.requestId }));
          } else if (msg.type === "agi_stop" && activeAgiRun?.requestId === msg.requestId) {
            activeAgiRun.stopped = true;
            activeAgiRun.paused = false;
            activeAgiRun.wake?.();
            activeAgiRun.confirm?.(false);
            clientWs.send(JSON.stringify({ type: "agi_status", status: "stopping", requestId: msg.requestId }));
          } else if (msg.type === "agi_confirm_step" && activeAgiRun?.requestId === msg.requestId && activeAgiRun.waitingConfirmIndex === msg.index) {
            activeAgiRun.waitingConfirmIndex = null;
            activeAgiRun.confirm?.(msg.confirmed === true);
          } else if (msg.audio) {
            session.sendRealtimeInput({
              audio: { data: msg.audio, mimeType: "audio/pcm;rate=16000" }
            });
          } else if (msg.type === "video" && msg.video) {
            session.sendRealtimeInput({
              video: { data: msg.video, mimeType: "image/jpeg" }
            });
          } else if (msg.type === "toolResponse") {
            const pendingAction = pendingClientActions.get(String(msg.id || msg.callId || ""));
            if (pendingAction) {
              pendingClientActions.delete(String(msg.id || msg.callId || ""));
              const output = msg.output;
              pendingAction(output && typeof output === "object" && output.error
                ? { ok: false, error: String(output.error) }
                : { ok: true, result: output });
              return;
            }
            session.sendToolResponse({
              functionResponses: [
                {
                  name: msg.name,
                  response: { output: msg.output },
                  id: msg.id
                }
              ]
            });
          }
        } catch (e) {
          console.error("Error editing/forwarding client frame message:", e);
        }
      });
      
      clientWs.on("close", () => {
        console.log("Client disconnected, closing Gemini session");
        if (activeAgiRun) {
          activeAgiRun.stopped = true;
          activeAgiRun.paused = false;
          activeAgiRun.wake?.();
          activeAgiRun.confirm?.(false);
        }
        pendingAgiPlans.clear();
        try {
          session.close();
        } catch (e) {}
      });
      
    } catch (err: any) {
      console.error("Error connecting to Gemini Live API:", err);
      clientWs.send(JSON.stringify({ 
        type: "error", 
        error: `Could not connect to Gemini: ${err.message || err}` 
      }));
      clientWs.close();
    }
  });

  // Serve custom static assets folder
  app.use("/assets", express.static(path.join(process.cwd(), "assets")));

  // Express Static assets / Vite Dev Middleware configuration
  if (process.env.NODE_ENV !== "production") {
    try {
      const { createServer: createViteServer } = await import("vite");
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: "spa",
      });
      app.use(vite.middlewares);
    } catch {
      const distPath = path.join(process.cwd(), 'dist');
      app.use(express.static(distPath));
      app.get('*', (req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, "127.0.0.1", () => {
    logStartup(`Yuna V2 server started on http://localhost:${PORT}`);
    console.log(`[Server] Running on http://localhost:${PORT}`);
    // Kick off the desktop agent (probe + auto-spawn) immediately on boot.
    ensureDesktopAgent().catch((e) =>
      console.warn(`[Desktop Agent] Boot probe failed: ${e?.message || e}`)
    );
  });
}

startServer().catch((error) => {
  console.error("Failed to start server startup sequence:", error);
});
