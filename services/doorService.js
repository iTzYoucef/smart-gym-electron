const fs = require('fs');
const path = require('path');

let SerialPort = null;
try {
  ({ SerialPort } = require('serialport'));
} catch {
  SerialPort = null;
}

const BAUD_RATE = 9600;
let settingsPath = path.join(__dirname, '..', 'settings.json');
// Opening the port resets most Arduino boards; commands sent while they boot are lost.
const BOOT_WAIT_MS = 2500;
const READY_MARKER = 'SMART_GYM_DOOR_READY';
let activePort = null;
let opening = null; // { path, promise }
let relayDurationSec = 4;
let lastStatus = {
  connected: false,
  simulation: true,
  port: '',
  message: 'وضع المحاكاة (الأجهزة غير متصلة)',
};

function setSettingsDir(dirPath) {
  if (dirPath) {
    settingsPath = path.join(dirPath, 'settings.json');
  }
}

function readSettings() {
  try {
    if (!fs.existsSync(settingsPath)) return {};
    return JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  } catch {
    return {};
  }
}

function writeSettings(patch) {
  const current = readSettings();
  const next = { ...current, ...patch };
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

/**
 * Lists available USB/COM serial ports on the host.
 */
async function listPorts() {
  if (!SerialPort) return [];
  try {
    const ports = await SerialPort.list();
    return ports.map((p) => ({
      path: p.path,
      manufacturer: p.manufacturer || '',
      friendlyName: p.friendlyName || p.path,
    }));
  } catch {
    return [];
  }
}

function getSavedPort() {
  return (readSettings().DOOR_SERIAL_PORT || '').trim();
}

function safeClosePort(port) {
  if (!port) return;
  try {
    if (port.isOpen) {
      port.close(() => {});
    }
  } catch {}
}

function setSavedPort(portPath) {
  const cleaned = String(portPath || '').trim();
  if (cleaned && cleaned === getSavedPort() && activePort?.isOpen) return getStatus();
  writeSettings({ DOOR_SERIAL_PORT: cleaned });
  closeDoorPort();
  setDisconnected(cleaned, cleaned ? 'جارٍ الاتصال بالمنفذ' : 'وضع المحاكاة (لم يتم تحديد منفذ)');
  if (cleaned) connect();
  return getStatus();
}

function setRelayDurationSec(value) {
  const parsed = Number.parseInt(value, 10);
  relayDurationSec = Number.isFinite(parsed) ? Math.min(30, Math.max(1, parsed)) : 4;
  return relayDurationSec;
}

function getStatus() {
  return {
    ...lastStatus,
    port: getSavedPort(),
    driverAvailable: Boolean(SerialPort),
  };
}

/** Simulation means "no port configured"; a configured port that fails is a fault. */
function setDisconnected(portPath, message) {
  lastStatus = { connected: false, simulation: !portPath, port: portPath, message };
}

function waitUntilReady(port) {
  return new Promise((resolve) => {
    let received = '';
    const finish = () => {
      clearTimeout(timer);
      port.off('data', onData);
      port.off('close', finish);
      port.resume(); // keep draining controller messages
      resolve();
    };
    const onData = (chunk) => {
      received = (received + chunk.toString('utf8')).slice(-200);
      if (received.includes(READY_MARKER)) finish();
    };
    const timer = setTimeout(finish, BOOT_WAIT_MS);
    port.on('data', onData);
    port.on('close', finish);
  });
}

function openPort(portPath) {
  return new Promise((resolve) => {
    const port = new SerialPort({ path: portPath, baudRate: BAUD_RATE, autoOpen: false });

    // Late events of a replaced port must not touch the state of the current one.
    const drop = (message) => {
      if (activePort !== port) return;
      activePort = null;
      setDisconnected(portPath, message);
    };
    port.on('error', () => drop('تعذر الاتصال بالمنفذ'));
    port.on('close', () => drop('تم فصل المنفذ'));

    port.open(async (err) => {
      if (err) {
        if (getSavedPort() === portPath) setDisconnected(portPath, 'تعذر الاتصال بالمنفذ');
        resolve(null);
        return;
      }
      await waitUntilReady(port);
      if (!port.isOpen || getSavedPort() !== portPath) {
        safeClosePort(port);
        resolve(null);
        return;
      }
      activePort = port;
      lastStatus = { connected: true, simulation: false, port: portPath, message: `متصل (${portPath})` };
      resolve(port);
    });
  });
}

/**
 * Opens or reuses the configured SerialPort connection. Concurrent callers share one attempt.
 */
async function ensurePortOpen() {
  const portPath = getSavedPort();
  if (!portPath || !SerialPort) {
    setDisconnected(portPath, portPath ? 'مكتبة المنفذ التسلسلي غير متوفرة' : 'وضع المحاكاة (الأجهزة غير متصلة)');
    return null;
  }
  if (activePort && activePort.isOpen && activePort.path === portPath) return activePort;
  if (opening?.path === portPath) return opening.promise;

  closeDoorPort();
  const attempt = { path: portPath, promise: openPort(portPath) };
  opening = attempt;
  try {
    return await attempt.promise;
  } finally {
    if (opening === attempt) opening = null;
  }
}

/** Opens the port ahead of time so the first member does not wait for the controller to boot. */
function connect() {
  ensurePortOpen().catch(() => {});
}

/**
 * Sends an unlock command with the configured pulse duration over Serial.
 * Simulates success only when no port is configured; a faulty device reports unlocked: false.
 */
async function unlockDoor() {
  const port = await ensurePortOpen();
  const configured = getSavedPort();
  if (!port && configured) {
    return {
      unlocked: false,
      hardware: false,
      simulation: false,
      port: configured,
      message: 'تعذر الاتصال بجهاز فتح الباب',
    };
  }
  if (!port) {
    return {
      unlocked: true,
      hardware: false,
      simulation: true,
      port: getSavedPort(),
      message: 'تم فتح الباب (وضع المحاكاة)',
    };
  }

  return new Promise((resolve) => {
    port.write(`OPEN:${relayDurationSec}\n`, (err) => {
      if (err) {
        setDisconnected(getSavedPort(), 'خطأ في الإرسال');
        resolve({
          unlocked: false,
          hardware: false,
          simulation: false,
          port: getSavedPort(),
          message: 'فشل إرسال أمر فتح الباب',
        });
        return;
      }

      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      const drainTimer = setTimeout(() => {
        done({
          unlocked: true,
          hardware: true,
          simulation: false,
          port: getSavedPort(),
          message: 'تم إرسال أمر فتح الباب بنجاح',
        });
      }, 1500);

      port.drain((drainErr) => {
        clearTimeout(drainTimer);
        if (drainErr) {
          setDisconnected(getSavedPort(), 'انقطع الاتصال أثناء الإرسال');
          done({
            unlocked: false,
            hardware: false,
            simulation: false,
            port: getSavedPort(),
            message: 'انقطع الاتصال أثناء إرسال أمر فتح الباب',
          });
          return;
        }
        done({
          unlocked: true,
          hardware: true,
          simulation: false,
          port: getSavedPort(),
          message: 'تم إرسال أمر فتح الباب بنجاح',
        });
      });
    });
  });
}

function closeDoorPort() {
  if (activePort) {
    safeClosePort(activePort);
    activePort = null;
  }
}

module.exports = {
  setSettingsDir,
  connect,
  listPorts,
  getSavedPort,
  setSavedPort,
  setRelayDurationSec,
  getStatus,
  unlockDoor,
  closeDoorPort,
};
