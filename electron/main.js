/* global process */
import { app, BrowserWindow, globalShortcut, ipcMain, screen, Tray, Menu, nativeImage, Notification, shell, safeStorage, session, dialog } from 'electron';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { randomUUID } from 'node:crypto';
import { assertVaultArchive, MAX_ARCHIVE_BYTES } from '../src/lib/vaultArchive.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
import fs from 'fs';
import { createShortcutController, normalizeShortcut } from './shortcuts.js';
import * as tasks from './tasks-store.js';

// This standalone edition never opens the installed app's profile or Documents notes.
const APP_NAME = 'QuickNote';
// Preserve the public edition's original path, including its encrypted vault.
const LEGACY_PROFILE = 'IsaacNote Local';
const testing = process.env.ISAACNOTE_TEST === '1';
const profile = testing && process.env.ISAACNOTE_TEST_PROFILE
  ? path.resolve(process.env.ISAACNOTE_TEST_PROFILE)
  : path.join(app.getPath('appData'), LEGACY_PROFILE);
const existingProfile = fs.existsSync(path.join(profile, 'Chromium'));
fs.mkdirSync(profile, { recursive: true });
app.setName(APP_NAME);
app.setPath('userData', profile);
const chromiumProfile = path.join(profile, 'Chromium');
fs.mkdirSync(chromiumProfile, { recursive: true });
app.setPath('sessionData', chromiumProfile);
if (process.platform === 'win32') app.setAppUserModelId('com.isaacnote.local');
const distDir = path.resolve(__dirname, '../dist');
const noteFile = path.join(distDir, 'index.html');
const hudFile = path.join(__dirname, 'hud.html');
const noteUrl = pathToFileURL(noteFile).href;
const hudUrl = pathToFileURL(hudFile).href;
const backupDir = path.join(profile, 'encrypted-backups');

function isUnder(candidate, directory) {
  const relative = path.relative(directory, candidate);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function lockDownSession() {
  const local = session.defaultSession;
  // Clipboard tools belong to the foreground, bundled note editor only.
  function editorClipboardPermission(contents, permission, details) {
    return ['clipboard-read', 'clipboard-sanitized-write'].includes(permission)
      && !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()
      && contents === mainWindow.webContents && contents.getURL() === noteUrl
      && details?.isMainFrame === true
      && (!details.requestingUrl || details.requestingUrl === noteUrl);
  }
  local.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(editorClipboardPermission(contents, permission, details));
  });
  local.setPermissionCheckHandler((contents, permission, _origin, details) => {
    return editorClipboardPermission(contents, permission, details);
  });
  local.webRequest.onBeforeRequest((details, callback) => {
    let allowed = false;
    try {
      const parsed = new URL(details.url);
      if (parsed.protocol === 'file:') {
        const filename = fileURLToPath(parsed);
        allowed = isUnder(filename, distDir) || [hudFile, path.join(__dirname, 'hud.js')].includes(filename);
      } else if (parsed.protocol === 'data:' || parsed.protocol === 'blob:') {
        allowed = true; // embedded note images only; no external network.
      }
    } catch { /* deny malformed requests */ }
    callback({ cancel: !allowed });
  });
  local.on('will-download', (event) => event.preventDefault()); // exports use a validated save dialog
}

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-redirect', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());
});

function trusted(event, window, expected) {
  return !!window && !window.isDestroyed() && event.sender === window.webContents
    && event.senderFrame === window.webContents.mainFrame
    && event.senderFrame.url.split('#')[0] === expected;
}
function noteOn(channel, callback) {
  ipcMain.on(channel, (event, ...args) => { if (trusted(event, mainWindow, noteUrl)) callback(event, ...args); });
}
function noteHandle(channel, callback) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event, mainWindow, noteUrl)) throw new Error('Unauthorized window request');
    return callback(event, ...args);
  });
}
function hudOn(channel, callback) {
  ipcMain.on(channel, (event, ...args) => { if (trusted(event, hudWindow, hudUrl)) callback(event, ...args); });
}
function hudHandle(channel, callback) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event, hudWindow, hudUrl)) throw new Error('Unauthorized window request');
    return callback(event, ...args);
  });
}
function finiteBound(value, min, max) { return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max; }
function safeWrite(filename, bytes) {
  const temporary = path.join(path.dirname(filename), `.${randomUUID()}.tmp`);
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    fs.renameSync(temporary, filename);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temporary); } catch { /* renamed or never created */ }
  }
}

let taskCodec;
function setupTaskCodec() {
  if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) return false;
  taskCodec = {
    encode: state => safeStorage.encryptString(JSON.stringify(state)),
    decode: bytes => JSON.parse(safeStorage.decryptString(bytes)),
  };
  return true;
}

function validateTaskAction(action, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const ids = new Set(['toggle', 'removeRoutine', 'rename', 'removeBacklog', 'pull', 'unpull', 'removeAdhoc', 'removeRule']);
  const titles = new Set(['addRoutine', 'addBacklog', 'addAdhoc', 'trackerName', 'addRule', 'rename']);
  const arrays = new Set(['reorderRoutines', 'reorderRules', 'reorderBacklog']);
  const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_]{1,80}$/.test(id);
  if (ids.has(action) && !validId(payload.id)) return false;
  if (titles.has(action) && (typeof payload.title !== 'string' && action !== 'trackerName')) return false;
  if (titles.has(action) && action !== 'trackerName' && payload.title.length > 1000) return false;
  if (action === 'trackerName' && (typeof payload.name !== 'string' || payload.name.length > 40)) return false;
  if (arrays.has(action) && (!Array.isArray(payload.ids) || payload.ids.length > 5000 || !payload.ids.every(validId))) return false;
  if (action === 'trackerToggle') return typeof payload.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.date);
  if (action === 'settings') {
    const ranges = { intervalMinutes: [1,1440], rolloverHour: [0,23], snoozeMinutes: [1,1440], autoCollapseSeconds: [0,3600], opacity: [.5,1], dndHours: [1,24] };
    return Object.entries(payload).every(([key, value]) => key === 'rulesOpen' || key === 'mainOpen'
      ? typeof value === 'boolean' : Object.hasOwn(ranges,key) && finiteBound(value,...ranges[key]));
  }
  return ids.has(action) || titles.has(action) || arrays.has(action) || action === 'dnd';
}


let mainWindow;
let tray;
let quitRequested = false;
const pendingFlushes = new Map();
let hiding = false;

// The renderer flushes all pending autosaves before a tray hide or clean quit.
// A failed/timeout flush leaves the window open, allowing the user to retry.
function requestFlush(kind) {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoadingMainFrame()) return Promise.resolve(true);
  const id = randomUUID();
  return new Promise(resolve => {
    const timer = setTimeout(() => { pendingFlushes.delete(id); resolve(false); }, 8000);
    pendingFlushes.set(id, { resolve, timer });
    mainWindow.webContents.send('before-' + kind, id);
  });
}
async function hideNoteWindow() {
  if (hiding || !mainWindow || mainWindow.isDestroyed()) return;
  hiding = true;
  try { if (await requestFlush('hide')) mainWindow?.hide(); }
  finally { hiding = false; }
}
function acknowledgeFlush(_event, id, success) {
  if (typeof id !== 'string' || typeof success !== 'boolean') return;
  const pending = pendingFlushes.get(id);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingFlushes.delete(id);
  pending.resolve(success);
}
let preLightbox = null; // window bounds to restore after the image viewer closes

// ── Task HUD state ───────────────────────────────────────────────────────────
let hudWindow;
let hudExpanded = false;
let hourlyTimer = null;
let snoozeTimer = null;
let autoCollapseTimer = null;
let animTimer = null;

const LATCH_LONG = 132, LATCH_SHORT = 34; // the latch flips orientation with the docked edge
const PANEL_W = 380, PANEL_H = 520;       // roomier than v1 — the first pass felt cramped
const PANEL_W_WIDE = 706;                 // both columns
const PANEL_W_RULES = 350;                // rules column only
const TOP_OFFSET = 130; // clears the X / minimise buttons + tab strip of maximised apps

let config = { width: 600, height: 400, noteShortcut: existingProfile ? 'Alt+Q' : '' };
try {
  const configPath = path.join(app.getPath('userData'), 'isaacnote_config.json');
  if (fs.existsSync(configPath)) {
    const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (finiteBound(saved.width, 300, 4000) && finiteBound(saved.height, 250, 3000)) config = { ...config, width: saved.width, height: saved.height };
    if (saved.noteShortcut === null || saved.noteShortcut === '' || normalizeShortcut(saved.noteShortcut)) config.noteShortcut = saved.noteShortcut === null || saved.noteShortcut === '' ? saved.noteShortcut : normalizeShortcut(saved.noteShortcut);
  }
} catch (e) {
  console.error('Could not load window settings.');
}

const saveConfig = (newConfig) => {
  try {
    const next = { ...config, ...newConfig };
    safeWrite(path.join(app.getPath('userData'), 'isaacnote_config.json'), JSON.stringify(next));
    config = next;
    return true;
  } catch (e) {
    console.error('Could not save window settings.');
    return false;
  }
};

// Performance flags (no disableHardwareAcceleration — that was causing lag)
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (event, argv) => {
    // A second launch carrying --hidden is the OS firing a duplicate startup entry
    // (e.g. a Run key AND a Startup-folder shortcut), NOT the user re-opening the app.
    // Never pop the window for that — background startup must stay in the background.
    if (Array.isArray(argv) && argv.includes('--hidden')) return;
    if (mainWindow) forceShowWindow();
  });

  function createWindow() {
    mainWindow = new BrowserWindow({
      width: config.width || 600,
      height: config.height || 400,
      show: false,
      frame: false,
      alwaysOnTop: true,
      resizable: true,
      skipTaskbar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false,
      },
      // ROOT CAUSE FIX: Solid background, no native transparency.
      // The glass look comes from CSS backdrop-filter, not Electron transparency.
      // transparent: true was causing invisible windows on this Windows machine.
      backgroundColor: '#0a0a0a',
      transparent: false,
      opacity: 0.95, // ADDED: Global window opacity for the 95% feel without the GPU crash
    });

    mainWindow.loadFile(noteFile);
    mainWindow.once('ready-to-show', () => forceShowWindow());

    mainWindow.setAlwaysOnTop(true, 'pop-up-menu');

    // This is a tray app: closing must HIDE, never destroy. Without this, Ctrl+W or
    // Alt+F4 destroys the window and every later Alt+Q throws "Object has been
    // destroyed" — the app is dead until it's restarted.
    mainWindow.on('close', (e) => {
      if (!app.isQuitting) { e.preventDefault(); void hideNoteWindow(); }
    });
    mainWindow.on('closed', () => { mainWindow = null; });

    // Instant state feedback to React
    mainWindow.on('maximize', () => mainWindow.webContents.send('window-state', true));
    mainWindow.on('unmaximize', () => mainWindow.webContents.send('window-state', false));
    mainWindow.on('restore', () => mainWindow.webContents.send('window-state', false));

    // Save size when user resizes
    mainWindow.on('resized', () => {
      if (mainWindow && !mainWindow.isMaximized() && !mainWindow.isFullScreen()) {
        const [w, h] = mainWindow.getSize();
        saveConfig({ width: w, height: h });
      }
    });

    // Prevent Electron webContents zoom (Ctrl+/-, Ctrl+scroll)
    // The React app handles font sizing instead
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.control && (input.key === '-' || input.key === '=' || input.key === '+' || input.key === '0')) {
        mainWindow.webContents.setZoomLevel(0);
      }
    });
  }

  function forceShowWindow() {
    if (!mainWindow) return;

    const w = config.width || 600;
    const h = config.height || 400;

    // Amnesia Reset: always return to sticky-note size
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
    mainWindow.setSize(w, h);

    const mousePoint = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(mousePoint);
    const { x: dx, y: dy, width: dw, height: dh } = display.workArea;

    let x = mousePoint.x - Math.floor(w / 2);
    let y = mousePoint.y - Math.floor(h / 2);
    if (x + w > dx + dw) x = dx + dw - w;
    if (y + h > dy + dh) y = dy + dh - h;
    if (x < dx) x = dx;
    if (y < dy) y = dy;

    mainWindow.setPosition(Math.floor(x), Math.floor(y));
    mainWindow.show();
    mainWindow.focus();
    mainWindow.setAlwaysOnTop(true, 'pop-up-menu');
    mainWindow.webContents.send('window-state', false);
  }

  function toggleWindow() {
    if (!mainWindow) return;
    if (mainWindow.isVisible() && mainWindow.isFocused()) {
      void hideNoteWindow();
    } else {
      forceShowWindow();
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  TASK HUD — screen-edge latch that expands into today's checklist.
  //  Local JSON only: it must work at boot, before the notes are unlocked.
  // ═══════════════════════════════════════════════════════════════════════════
  let tasksFilePath = null;
  const tasksFile = () => {
    if (!tasksFilePath) tasksFilePath = path.join(profile, 'tasks.encrypted');
    return tasksFilePath;
  };
  const loadTasks = () => tasks.load(tasksFile(), new Date(), taskCodec);

  let hudEdge = 'right'; // which screen edge the latch is docked to
  let hudAlong = null;   // offset along that edge (y for left/right, x for top/bottom)
  let dragOrigin = null;
  let rulesOpen = true;  // cached so bounds maths doesn't hit disk on every call
  let mainOpen = true;

  const clamp = (v, lo, hi) => Math.round(Math.max(lo, Math.min(v, hi)));
  const isVertical = (edge) => edge === 'left' || edge === 'right';

  function hudBounds(expanded) {
    // Use whichever display the HUD currently sits on, not always the primary —
    // otherwise dragging it to a second monitor teleports it back on every re-layout.
    let wa;
    if (hudWindow && !hudWindow.isDestroyed()) {
      const b = hudWindow.getBounds();
      wa = screen.getDisplayNearestPoint({ x: b.x + Math.floor(b.width / 2), y: b.y + Math.floor(b.height / 2) }).workArea;
    } else {
      wa = screen.getPrimaryDisplay().workArea;
    }
    const vert = isVertical(hudEdge);
    const wanted = (rulesOpen && mainOpen) ? PANEL_W_WIDE : (rulesOpen ? PANEL_W_RULES : PANEL_W);
    const panelW = Math.min(wanted, wa.width - 16); // never wider than the screen
    const w = expanded ? panelW : (vert ? LATCH_SHORT : LATCH_LONG);
    const h = expanded ? Math.min(PANEL_H, wa.height - 16) : (vert ? LATCH_LONG : LATCH_SHORT);
    // hudAlong is the CENTRE along the docked edge, so the panel grows evenly to
    // BOTH sides of the latch instead of only rightward/downward.
    const centre = Number.isFinite(hudAlong)
      ? hudAlong
      : (vert ? wa.y + TOP_OFFSET + LATCH_LONG / 2 : wa.x + Math.round(wa.width * 0.55));
    const gap = expanded ? 8 : 0; // the latch sits flush; the panel floats just off the edge

    let x, y;
    if (hudEdge === 'right') {
      x = wa.x + wa.width - w - gap; y = centre - h / 2;
    } else if (hudEdge === 'left') {
      x = wa.x + gap;                y = centre - h / 2;
    } else if (hudEdge === 'top') {
      y = wa.y + gap;                x = centre - w / 2;
    } else {
      y = wa.y + wa.height - h - gap; x = centre - w / 2;
    }
    return {
      x: clamp(x, wa.x, wa.x + wa.width - w),
      y: clamp(y, wa.y, wa.y + wa.height - h),
      width: w, height: h,
    };
  }

  // Tween the window bounds so expanding/collapsing/snapping glides instead of jumping.
  //
  // The thing that makes this feel cheap vs janky is NOT the frame rate — it's that
  // a resizing window normally forces the page to re-layout at every intermediate
  // width. So before tweening we pin the panel's layout to the LARGER of the two
  // sizes: the DOM is laid out exactly once, and the window then simply reveals or
  // covers it. Costs no extra memory; removes the per-frame reflow entirely.
  function animateBounds(target, ms = 240) {
    if (!hudWindow || hudWindow.isDestroyed()) return;
    clearInterval(animTimer);
    const from = hudWindow.getBounds();

    const same = from.x === target.x && from.y === target.y
      && from.width === target.width && from.height === target.height;
    if (same) return;

    const lock = { w: Math.max(from.width, target.width), h: Math.max(from.height, target.height) };
    try { hudWindow.webContents.send('hud:anim', lock); } catch { /* not ready yet */ }

    const t0 = Date.now();
    const lerp = (a, b, t) => Math.round(a + (b - a) * t);
    const done = () => {
      clearInterval(animTimer);
      animTimer = null;
      try { hudWindow.webContents.send('hud:anim', null); } catch { /* gone */ }
    };

    animTimer = setInterval(() => {
      if (!hudWindow || hudWindow.isDestroyed()) { clearInterval(animTimer); animTimer = null; return; }
      const p = Math.min(1, (Date.now() - t0) / ms);
      const e = 1 - Math.pow(1 - p, 4); // easeOutQuart — quick off the mark, long soft landing
      hudWindow.setBounds({
        x: lerp(from.x, target.x, e),
        y: lerp(from.y, target.y, e),
        width: lerp(from.width, target.width, e),
        height: lerp(from.height, target.height, e),
      });
      if (p >= 1) done();
    }, 8);
  }

  function applyHudBounds(expanded, animate) {
    if (!hudWindow || hudWindow.isDestroyed()) return;
    const target = hudBounds(expanded);
    if (animate && hudWindow.isVisible()) animateBounds(target);
    else { clearInterval(animTimer); animTimer = null; hudWindow.setBounds(target); }
  }

  // After a drag: dock to whichever edge the window's centre is closest to.
  // Left/right => vertical latch, top/bottom => horizontal latch.
  function snapToEdge() {
    if (!hudWindow || hudWindow.isDestroyed()) return;
    const b = hudWindow.getBounds();
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    // snap to an edge of the display the HUD was dropped on
    const wa = screen.getDisplayNearestPoint({ x: Math.floor(cx), y: Math.floor(cy) }).workArea;
    const d = {
      left: cx - wa.x,
      right: (wa.x + wa.width) - cx,
      top: cy - wa.y,
      bottom: (wa.y + wa.height) - cy,
    };
    hudEdge = Object.keys(d).reduce((a, k) => (d[k] < d[a] ? k : a), 'right');
    hudAlong = isVertical(hudEdge) ? cy : cx; // store the CENTRE, so growth stays symmetric

    try {
      const s = loadTasks();
      tasks.setLatchEdge(s, hudEdge);
      tasks.setWindowPos(s, { along: hudAlong });
      tasks.save(tasksFile(), s, taskCodec);
    } catch (e) { console.error('Task widget operation failed.'); }

    applyHudBounds(hudExpanded, true);
    sendHudState();
  }

  function sendHudState() {
    if (hudWindow && !hudWindow.isDestroyed()) {
      hudWindow.webContents.send('hud:state', { expanded: hudExpanded, edge: hudEdge });
    }
  }

  function armAutoCollapse() {
    clearTimeout(autoCollapseTimer);
    let secs = 60;
    try { secs = loadTasks().settings.autoCollapseSeconds; } catch { /* default */ }
    if (!secs || secs <= 0) return;
    autoCollapseTimer = setTimeout(() => {
      if (!hudExpanded) return;
      // Never yank it away mid-typing — re-arm instead.
      if (hudWindow && !hudWindow.isDestroyed() && hudWindow.isFocused()) { armAutoCollapse(); return; }
      collapseHud();
    }, secs * 1000);
  }

  function expandHud(focus) {
    if (!hudWindow || hudWindow.isDestroyed()) return;
    hudExpanded = true;
    applyHudBounds(true, true);
    if (focus) { hudWindow.show(); hudWindow.focus(); }
    else if (!hudWindow.isVisible()) hudWindow.showInactive();
    hudWindow.setAlwaysOnTop(true, 'pop-up-menu');
    sendHudState();
    armAutoCollapse();
  }

  function collapseHud() {
    if (!hudWindow || hudWindow.isDestroyed()) return;
    hudExpanded = false;
    clearTimeout(autoCollapseTimer);
    applyHudBounds(false, true);
    if (!hudWindow.isVisible()) hudWindow.showInactive();
    sendHudState();
  }

  function hideHud() {
    if (!hudWindow || hudWindow.isDestroyed()) return;
    clearTimeout(autoCollapseTimer);
    hudWindow.hide(); // gone from the screen entirely — no latch left behind
  }

  function toggleHud() {
    if (!hudWindow || hudWindow.isDestroyed()) return;
    // Alt+W removes it completely; press again (or wait for the hourly pop) to bring it back.
    if (hudWindow.isVisible()) hideHud();
    else expandHud(true); // summoned by hand → focus it so he can type straight away
  }

  // The hourly nudge. showInactive() => it can NEVER steal focus or eat keystrokes.
  function popHud() {
    if (!hudWindow || hudWindow.isDestroyed()) return;
    try { if (tasks.isDndActive(loadTasks())) return; } catch { /* fall through and pop */ }
    expandHud(false);
  }

  function scheduleHourly() {
    clearTimeout(hourlyTimer);
    let mins = 60;
    try { mins = loadTasks().settings.intervalMinutes || 60; } catch { /* default */ }
    const now = new Date();
    // At 60 min, land on the top of the hour; otherwise just wait the interval.
    const ms = mins === 60
      ? (60 - now.getMinutes()) * 60000 - now.getSeconds() * 1000 - now.getMilliseconds()
      : mins * 60000;
    hourlyTimer = setTimeout(() => { popHud(); checkTrackerNudge(); scheduleHourly(); }, Math.max(1000, ms));
  }

  // Once a day, after NUDGE_HOUR, remind to mark yesterday's streak if it's still blank.
  const NUDGE_HOUR = 10;
  function checkTrackerNudge() {
    try {
      const s = loadTasks();
      const now = new Date();
      if (!tasks.nudgeDue(s, now, NUDGE_HOUR)) return;
      if (tasks.isDndActive(s)) return; // respect Do-Not-Disturb
      tasks.markNudged(s, now);
      tasks.save(tasksFile(), s, taskCodec);
      if (Notification.isSupported()) {
        const n = new Notification({
          title: 'Daily check-in',
          body: 'Did you keep it up yesterday? Tap to mark it.',
          silent: false,
        });
        n.on('click', () => { if (hudWindow && !hudWindow.isDestroyed()) expandHud(true); });
        n.show();
      }
    } catch (e) { console.error('Task widget operation failed.'); }
  }

  function snoozeHud() {
    hideHud();
    clearTimeout(snoozeTimer);
    let mins = 15;
    try { mins = loadTasks().settings.snoozeMinutes || 15; } catch { /* default */ }
    snoozeTimer = setTimeout(popHud, mins * 60000);
  }

  function createHud() {
    try {
      const s = loadTasks();
      hudEdge = s.latchEdge || 'right';
      hudAlong = s.windowPos && Number.isFinite(s.windowPos.along) ? s.windowPos.along : null;
      rulesOpen = s.settings.rulesOpen !== false;
      mainOpen = s.settings.mainOpen !== false;
    } catch { /* first run — defaults are fine */ }

    hudWindow = new BrowserWindow({
      width: LATCH_SHORT,
      height: LATCH_LONG,
      show: false,
      frame: false,
      alwaysOnTop: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      // Solid background on purpose — native transparency produced invisible
      // windows on this machine (same reason as the main window above).
      transparent: false,
      backgroundColor: '#0a0a0a',
      webPreferences: {
        preload: path.join(__dirname, 'preload-hud.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false,
      },
    });

    hudWindow.loadFile(hudFile);
    hudWindow.setAlwaysOnTop(true, 'pop-up-menu');

    // Window-level opacity (the same safe trick the notes window uses) — real
    // native transparency is off-limits on this machine.
    try { hudWindow.setOpacity(loadTasks().settings.opacity); } catch { /* default */ }

    hudWindow.on('close', (e) => {
      if (!app.isQuitting) { e.preventDefault(); hideHud(); }
    });
    hudWindow.on('closed', () => { hudWindow = null; });

    hudWindow.once('ready-to-show', () => {
      applyHudBounds(false);
      hudWindow.showInactive(); // latch sits on the edge from boot, unfocused
      sendHudState();
    });
  }

  app.on('before-quit', event => {
    if (app.isQuitting) return;
    event.preventDefault();
    if (quitRequested) return;
    quitRequested = true;
    void requestFlush('quit').then(success => {
      quitRequested = false;
      if (success) { app.isQuitting = true; app.quit(); }
      else if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); }
    });
  });

  let shortcuts;
  let hasHud = false;
  let okTasks = false;
  function updateTray() {
    if (!tray) return;
    const active = shortcuts?.status().active;
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: active ? 'Toggle notes (' + active + ')' : 'Toggle notes', click: toggleWindow },
      ...(hasHud ? [{ label: okTasks ? 'Toggle tasks (Alt+W)' : 'Toggle tasks', click: toggleHud }] : []),
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]));
  }
  app.whenReady().then(() => {
    // Kill the default app menu — it silently binds Ctrl+W (close), Ctrl+R (reload,
    // which would wipe unsaved editor state) and F11. None are wanted in a tray app.
    Menu.setApplicationMenu(null);
    lockDownSession();
    createWindow();
    hasHud = setupTaskCodec();
    if (hasHud) createHud();

    // Tray
    const icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
    tray = new Tray(icon);
    tray.setToolTip(APP_NAME);
    tray.on('double-click', toggleWindow);
    const enableShortcuts = !testing || process.env.ISAACNOTE_TEST_SHORTCUTS === '1';
    okTasks = hasHud && !testing && globalShortcut.register('Alt+W', toggleHud);
    saveConfig({ noteShortcut: config.noteShortcut });
    shortcuts = createShortcutController({
      initial: config.noteShortcut,
      register: key => enableShortcuts && globalShortcut.register(key, toggleWindow),
      unregister: key => globalShortcut.unregister(key),
      persist: key => saveConfig({ noteShortcut: key }),
    });
    updateTray();

    // Hourly task nudge, configurable in the widget.
    if (hasHud && !testing) { scheduleHourly(); setTimeout(checkTrackerNudge, 8000); }

    if (!testing && Notification.isSupported()) {
      new Notification({
        title: 'QuickNote Ready',
        body: 'Open notes using your configured shortcut or the system tray.',
        silent: true,
      }).show();
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    clearTimeout(hourlyTimer);
    clearTimeout(snoozeTimer);
    clearTimeout(autoCollapseTimer);
    clearInterval(animTimer);
  });

  noteHandle('shortcut:get', () => shortcuts.status());
  noteHandle('shortcut:set', (_event, key) => {
    const result = shortcuts.change(key);
    updateTray();
    return result;
  });

  noteOn('close-window', () => { void hideNoteWindow(); });
  noteOn('flush-ack', acknowledgeFlush);
  noteOn('reload-vault', () => { mainWindow.webContents.reload(); });

  noteOn('set-opacity', (event, value) => {
    if (mainWindow && finiteBound(value, .5, 1)) mainWindow.setOpacity(value);
  });

  noteOn('toggle-maximize', () => {
    if (!mainWindow) return;
    mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
  });

  noteHandle('is-maximized', () => mainWindow ? mainWindow.isMaximized() : false);

  // Image viewer: take the whole SCREEN, not just the little sticky-note window,
  // then put the window back exactly where it was when the viewer closes.
  noteOn('lightbox-fullscreen', (event, on) => {
    if (!mainWindow || mainWindow.isDestroyed() || typeof on !== 'boolean') return;
    if (on) {
      if (!preLightbox) {
        preLightbox = {
          bounds: mainWindow.getBounds(),
          wasFull: mainWindow.isFullScreen(),
          wasMax: mainWindow.isMaximized(),
        };
      }
      if (!mainWindow.isFullScreen()) mainWindow.setFullScreen(true);
    } else {
      const prev = preLightbox;
      preLightbox = null;
      if (!prev || prev.wasFull) return; // it was already fullscreen — leave it alone
      if (mainWindow.isFullScreen()) {
        // restore AFTER the transition finishes, or the bounds get overwritten
        mainWindow.once('leave-full-screen', () => {
          if (!mainWindow || mainWindow.isDestroyed()) return;
          if (prev.wasMax) mainWindow.maximize();
          else if (prev.bounds) mainWindow.setBounds(prev.bounds);
        });
        mainWindow.setFullScreen(false);
      }
    }
  });

  // Encrypted whole-vault backups only. The renderer owns the AES key; main
  // validates the envelope and never receives note plaintext or a passphrase.
  function archiveBytes(archive) {
    assertVaultArchive(archive);
    const bytes = Buffer.from(JSON.stringify(archive), 'utf8');
    if (bytes.length > MAX_ARCHIVE_BYTES) throw new Error('Encrypted backup exceeds the size limit');
    return bytes;
  }
  const latestBackup = path.join(backupDir, 'vault-backup.json');
  const previousBackup = path.join(backupDir, 'vault-backup.previous.json');
  function readArchive(filename) {
    if (fs.statSync(filename).size > MAX_ARCHIVE_BYTES) throw new Error('Encrypted backup exceeds the size limit');
    const bytes = fs.readFileSync(filename);
    const archive = JSON.parse(bytes.toString('utf8'));
    assertVaultArchive(archive);
    return { archive, bytes };
  }
  ipcMain.handle('save-encrypted-vault', (event, archive) => {
    if (!trusted(event, mainWindow, noteUrl)) throw new Error('Unauthorized window request');
    try {
      const bytes = archiveBytes(archive);
      fs.mkdirSync(backupDir, { recursive: true });
      if (fs.existsSync(latestBackup)) {
        let old;
        try { old = readArchive(latestBackup); }
        catch { /* keep the last structurally readable previous generation */ }
        if (old && !old.bytes.equals(bytes)) safeWrite(previousBackup, old.bytes);
      }
      safeWrite(latestBackup, bytes);
      return { success: true };
    } catch { return { success: false, error: 'Could not create an encrypted backup.' }; }
  });
  ipcMain.handle('load-encrypted-vault', event => {
    if (!trusted(event, mainWindow, noteUrl)) throw new Error('Unauthorized window request');
    for (const filename of [latestBackup, previousBackup]) {
      try { if (fs.existsSync(filename)) return readArchive(filename).archive; }
      catch { /* try the preceding generation */ }
    }
    if (fs.existsSync(latestBackup) || fs.existsSync(previousBackup)) throw new Error('No readable encrypted backup.');
    return null;
  });
  ipcMain.handle('export-encrypted-vault', async (event, archive) => {
    if (!trusted(event, mainWindow, noteUrl)) throw new Error('Unauthorized window request');
    try {
      const bytes = archiveBytes(archive);
      const chosen = await dialog.showSaveDialog(mainWindow, {
        title: 'Export encrypted vault', defaultPath: 'quicknote-vault.json',
        filters: [{ name: 'Encrypted vault', extensions: ['json'] }],
      });
      if (chosen.canceled || !chosen.filePath) return { success: false, canceled: true };
      safeWrite(chosen.filePath, bytes);
      return { success: true };
    } catch { return { success: false, error: 'Could not export the encrypted vault.' }; }
  });
  ipcMain.handle('open-backup-folder', async event => {
    if (!trusted(event, mainWindow, noteUrl)) throw new Error('Unauthorized window request');
    fs.mkdirSync(backupDir, { recursive: true });
    const error = await shell.openPath(backupDir);
    return { success: !error };
  });

  // ============================================
  // TASK HUD IPC
  // ============================================
  hudHandle('tasks:get', () => {
    try { return tasks.view(loadTasks()); }
    catch (e) { console.error('Task widget operation failed.'); return null; }
  });

  hudHandle('tasks:action', (event, action, payload = {}) => {
    if (!validateTaskAction(action, payload)) return null;
    try {
      const s = loadTasks();
      switch (action) {
        case 'toggle':          tasks.toggle(s, payload.id); break;
        case 'addRoutine':      tasks.addRoutine(s, payload.title); break;
        case 'removeRoutine':   tasks.removeRoutine(s, payload.id); break;
        case 'rename':          tasks.renameItem(s, payload.id, payload.title); break;
        case 'reorderRoutines': tasks.reorderRoutines(s, payload.ids); break;
        case 'addBacklog':      tasks.addBacklog(s, payload.title); break;
        case 'removeBacklog':   tasks.removeBacklog(s, payload.id); break;
        case 'pull':            tasks.pullToToday(s, payload.id); break;
        case 'unpull':          tasks.unpull(s, payload.id); break;
        case 'addAdhoc':        tasks.addAdhoc(s, payload.title); break;
        case 'removeAdhoc':     tasks.removeAdhoc(s, payload.id); break;
        case 'trackerToggle':   tasks.toggleTrackerDay(s, payload.date); break;
        case 'trackerName':     tasks.setTrackerName(s, payload.name); break;
        case 'addRule':         tasks.addRule(s, payload.title); break;
        case 'removeRule':      tasks.removeRule(s, payload.id); break;
        case 'reorderRules':    tasks.reorderRules(s, payload.ids); break;
        case 'reorderBacklog':  tasks.reorderBacklog(s, payload.ids); break;
        case 'settings':        tasks.updateSettings(s, payload); break;
        case 'dnd':             tasks.toggleDnd(s); break;
        default:                return tasks.view(s);
      }
      // One retry, then surface it — a swallowed failure would show the change but never
      // persist it (atomic write means the old file stays intact, so this is safe to report).
      let saved = tasks.save(tasksFile(), s, taskCodec);
      if (!saved) saved = tasks.save(tasksFile(), s, taskCodec);
      if (action === 'settings') {
        scheduleHourly(); // interval may have changed
        if (typeof payload.opacity === 'number' && hudWindow && !hudWindow.isDestroyed()) {
          hudWindow.setOpacity(payload.opacity);
        }
        if (typeof payload.rulesOpen === 'boolean' || typeof payload.mainOpen === 'boolean') {
          if (typeof payload.rulesOpen === 'boolean') rulesOpen = payload.rulesOpen;
          if (typeof payload.mainOpen === 'boolean') mainOpen = payload.mainOpen;
          applyHudBounds(hudExpanded, true); // grow/shrink as columns dock and undock
        }
      }
      armAutoCollapse();                            // any interaction resets the idle timer
      const v = tasks.view(s);
      if (!saved) v.saveError = true;               // let the HUD flag it instead of silently lying
      return v;
    } catch (e) {
      console.error('Task widget operation failed.');
      return null;
    }
  });

  hudOn('hud:collapse', () => collapseHud());
  hudOn('hud:expand', () => expandHud(true));
  hudOn('hud:snooze', () => snoozeHud());
  hudOn('hud:hide', () => hideHud());

  // Manual drag: the renderer streams screen coords so the latch stays clickable
  // (a -webkit-app-region drag area would swallow the click that opens it).
  hudOn('hud:dragStart', (event, p) => {
    if (!hudWindow || hudWindow.isDestroyed() || !p || !finiteBound(p.x,-100000,100000) || !finiteBound(p.y,-100000,100000)) return;
    clearInterval(animTimer); animTimer = null; // don't fight a running tween
    const [wx, wy] = hudWindow.getPosition();
    dragOrigin = { sx: p.x, sy: p.y, wx, wy };
  });

  hudOn('hud:dragMove', (event, p) => {
    if (!hudWindow || hudWindow.isDestroyed() || !dragOrigin || !p || !finiteBound(p.x,-100000,100000) || !finiteBound(p.y,-100000,100000)) return;
    hudWindow.setPosition(
      Math.round(dragOrigin.wx + (p.x - dragOrigin.sx)),
      Math.round(dragOrigin.wy + (p.y - dragOrigin.sy)),
    );
  });

  hudOn('hud:dragEnd', () => {
    if (!dragOrigin) return;
    dragOrigin = null;
    snapToEdge();          // dock to the nearest edge + flip orientation
  });
}
