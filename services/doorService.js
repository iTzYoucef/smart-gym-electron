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
let activePort = null;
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
  writeSettings({ DOOR_SERIAL_PORT: cleaned });
  if (activePort) {
    safeClosePort(activePort);
    activePort = null;
  }
  if (!cleaned) {
    lastStatus = {
      connected: false,
      simulation: true,
      port: '',
      message: 'وضع المحاكاة (لم يتم تحديد منفذ)',
    };
  }
  return getStatus();
}

function getStatus() {
  return {
    ...lastStatus,
    port: getSavedPort(),
    driverAvailable: Boolean(SerialPort),
  };
}

/**
 * Opens or reuses the configured SerialPort connection.
 */
async function ensurePortOpen() {
  const portPath = getSavedPort();
  if (!SerialPort || !portPath) {
    lastStatus = {
      connected: false,
      simulation: true,
      port: portPath,
      message: 'وضع المحاكاة (الأجهزة غير متصلة)',
    };
    return null;
  }

  if (activePort && activePort.isOpen && activePort.path === portPath) {
    return activePort;
  }

  if (activePort) {
    safeClosePort(activePort);
    activePort = null;
  }

  return new Promise((resolve) => {
    const port = new SerialPort({
      path: portPath,
      baudRate: BAUD_RATE,
      autoOpen: false,
    });

    port.on('error', () => {
      lastStatus = {
        connected: false,
        simulation: true,
        port: portPath,
        message: 'تعذر الاتصال بالمنفذ — وضع المحاكاة',
      };
      activePort = null;
    });

    port.on('close', () => {
      activePort = null;
      lastStatus = {
        connected: false,
        simulation: true,
        port: portPath,
        message: 'تم فصل المنفذ — وضع المحاكاة',
      };
    });

    port.open((err) => {
      if (err) {
        lastStatus = {
          connected: false,
          simulation: true,
          port: portPath,
          message: 'الأجهزة غير متصلة — وضع المحاكاة',
        };
        resolve(null);
        return;
      }
      activePort = port;
      lastStatus = {
        connected: true,
        simulation: false,
        port: portPath,
        message: `متصل (${portPath})`,
      };
      resolve(port);
    });
  });
}

/**
 * Sends "OPEN\n" over Serial (9600 baud) to trigger the door relay.
 * Gracefully falls back to simulation mode if no hardware is connected.
 */
async function unlockDoor() {
  const port = await ensurePortOpen();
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
    port.write('OPEN\n', (err) => {
      if (err) {
        lastStatus = {
          connected: false,
          simulation: true,
          port: getSavedPort(),
          message: 'خطأ في الإرسال — وضع المحاكاة',
        };
        resolve({
          unlocked: true,
          hardware: false,
          simulation: true,
          port: getSavedPort(),
          message: 'تم فتح الباب (وضع المحاكاة)',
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
          lastStatus = {
            connected: false,
            simulation: true,
            port: getSavedPort(),
            message: 'انقطع الاتصال أثناء الإرسال — وضع المحاكاة',
          };
          done({
            unlocked: true,
            hardware: false,
            simulation: true,
            port: getSavedPort(),
            message: 'تم فتح الباب (وضع المحاكاة)',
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
  listPorts,
  getSavedPort,
  setSavedPort,
  getStatus,
  unlockDoor,
  closeDoorPort,
};
