require('dotenv').config();

const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { app, BrowserWindow, Menu, dialog, protocol, net, shell } = require('electron');
const { initDatabase, closeDatabase } = require('./database/db');
const geminiService = require('./services/geminiService');
const doorService = require('./services/doorService');

const ctx = require('./ipc/context');
const { registerSettingsIpc, checkAndRunScheduledBackup } = require('./ipc/settings.ipc');
const { registerAuthIpc } = require('./ipc/auth.ipc');
const { registerDashboardIpc } = require('./ipc/dashboard.ipc');
const { registerMembersIpc } = require('./ipc/members.ipc');
const { registerSubscriptionsIpc } = require('./ipc/subscriptions.ipc');
const { registerAttendanceIpc } = require('./ipc/attendance.ipc');
const { registerAiIpc } = require('./ipc/ai.ipc');
const { registerPosIpc } = require('./ipc/pos.ipc');
const { registerAuditIpc } = require('./ipc/audit.ipc');
const { registerHardwareIpc } = require('./ipc/hardware.ipc');
const { registerInsightsIpc } = require('./ipc/insights.ipc');

// Register custom scheme for serving local member photos securely
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'gym-photo',
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

function createMainWindow() {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1280,
    minHeight: 720,
    resizable: true,
    maximizable: true,
    backgroundColor: '#07090f',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  ctx.setMainWindow(mainWindow);
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => {
    ctx.setMainWindow(null);
    const kioskWindow = ctx.getKioskWindow();
    if (kioskWindow && !kioskWindow.isDestroyed()) kioskWindow.close();
  });
}

function registerIpcHandlers() {
  registerSettingsIpc();
  registerAuthIpc();
  registerDashboardIpc();
  registerMembersIpc();
  registerSubscriptionsIpc();
  registerAttendanceIpc();
  registerAiIpc();
  registerPosIpc();
  registerAuditIpc();
  registerHardwareIpc();
  registerInsightsIpc();
}

// Pages never navigate away or open child windows; web links go to the default browser.
app.on('web-contents-created', (_, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event) => {
    if (event.url !== contents.getURL()) event.preventDefault();
  });
});

let backupTimers = [];

// Two instances would share one database, one serial port and one session.
const isPrimaryInstance = app.requestSingleInstanceLock();
if (!isPrimaryInstance) app.quit();

app.on('second-instance', () => {
  const win = ctx.getMainWindow();
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

// Lifecycle
app.whenReady().then(() => {
  if (!isPrimaryInstance) return;
  // The default menu exposes reload and developer tools to the reception desk.
  if (app.isPackaged && process.platform !== 'darwin') Menu.setApplicationMenu(null);

  protocol.handle('gym-photo', (request) => {
    const rawName = request.url.replace(/^gym-photo:\/\/+/i, '').split('?')[0];
    const filename = path.basename(decodeURIComponent(rawName));
    const filePath = path.join(ctx.getPhotosDir(), filename);
    if (!fs.existsSync(filePath)) {
      return new Response('Not Found', { status: 404 });
    }
    return net.fetch(pathToFileURL(filePath).toString());
  });

  if (app.isPackaged) {
    geminiService.setSettingsDir(app.getPath('userData'));
    doorService.setSettingsDir(app.getPath('userData'));
  }

  let db;
  try {
    db = initDatabase(ctx.getActiveDbPath());
  } catch (err) {
    console.error('[Database] init failed:', err);
    dialog.showErrorBox('Smart Gym', `تعذّر فتح قاعدة البيانات:\n${ctx.getActiveDbPath()}\n\n${err?.message || err}`);
    app.exit(1);
    return;
  }
  const relayDuration = db.prepare("SELECT value FROM settings WHERE key='relay_duration_sec'").get();
  doorService.setRelayDurationSec(relayDuration?.value || 4);

  doorService.connect();

  const runBackup = () => checkAndRunScheduledBackup().catch((err) => console.error('[Auto Backup]', err));
  backupTimers = [setTimeout(runBackup, 10000), setInterval(runBackup, 30 * 60 * 1000)];

  registerIpcHandlers();
  createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  backupTimers.forEach(clearTimeout);
  doorService.closeDoorPort();
  closeDatabase();
});
