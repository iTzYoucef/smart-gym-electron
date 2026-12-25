const { clipboard } = require('electron');
const { getDb } = require('../database/db');
const doorService = require('../services/doorService');
const nfcService = require('../services/nfcService');
const ctx = require('./context');

function registerHardwareIpc() {
  const { safeHandle, requireAuth, requireAdmin, recordAudit, createKioskWindow, getMonthlyLeaderboard } = ctx;

  safeHandle('clipboard:write', (_, text) => {
    clipboard.writeText(String(text ?? ''));
    return { copied: true };
  });

  safeHandle('kiosk:open', () => {
    createKioskWindow();
    return { open: true };
  });

  safeHandle('kiosk:getInitData', () => {
    const db = getDb();
    const rows = db.prepare("SELECT key, value FROM settings WHERE key IN ('gym_name', 'gym_logo', 'enable_session_tracking')").all();
    const branding = { gym_name: 'Smart Gym', gym_logo: '' };
    let sessOn = false;
    for (const r of rows) {
      if (r.key === 'enable_session_tracking') sessOn = r.value === '1';
      else if (r.value) branding[r.key] = r.value;
    }
    return {
      branding,
      enable_session_tracking: sessOn,
      leaderboard: getMonthlyLeaderboard(db),
    };
  });

  nfcService.initNfcService((channel, payload) => {
    const mainWindow = ctx.getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel, payload);
    }
  });

  safeHandle('nfc:getReaderStatus', () => nfcService.getReaderStatus());

  safeHandle('nfc:writeMemberCard', async (_, params = {}) => {
    requireAuth();
    const memberId = Number(params?.memberId);
    const barcode = String(params?.barcode || '').trim();
    const memberName = String(params?.memberName || '').trim();
    const lockCard = Boolean(params?.lockCard);
    if (!memberId || !barcode) {
      return { success: false, uid: '', message: 'INVALID_PARAMS' };
    }
    const res = await nfcService.writeMemberCard({ memberId, barcode, memberName, lockCard });
    if (res?.success && res?.uid) {
      const db = getDb();
      db.transaction(() => {
        // A physical card belongs to one member only.
        db.prepare('UPDATE members SET nfc_uid = NULL WHERE nfc_uid = ? AND id <> ?').run(res.uid, memberId);
        db.prepare('UPDATE members SET nfc_uid = ? WHERE id = ?').run(res.uid, memberId);
      })();
      recordAudit('NFC_CARD_WRITTEN', `NDEF NFC card written for ${memberName || memberId} (UID: ${res.uid}${lockCard ? ', Locked' : ''})`);
    }
    return res;
  });

  safeHandle('nfc:bindUid', (_, params = {}) => {
    requireAuth();
    const memberId = Number(params?.memberId);
    const uid = String(params?.uid || '').trim();
    if (!memberId || !uid) return { success: false, error: 'INVALID_PARAMS' };

    const db = getDb();
    const dup = db.prepare('SELECT id FROM members WHERE (barcode = ? OR nfc_uid = ?) AND id != ?').get(uid, uid, memberId);
    if (dup) return { success: false, error: 'uid_exists' };

    const member = db.prepare('SELECT full_name, barcode FROM members WHERE id = ?').get(memberId);
    if (!member) return { success: false, error: 'NOT_FOUND' };

    // Keep the barcode: check-in accepts both, and printed QR passes must stay valid.
    db.prepare('UPDATE members SET nfc_uid = ? WHERE id = ?').run(uid, memberId);
    recordAudit('NFC_CARD_WRITTEN', `Bound NFC UID ${uid} to ${member.full_name}`);
    return { success: true, uid, barcode: member.barcode };
  });

  safeHandle('nfc:cancelWrite', () => {
    nfcService.cancelPendingWrite();
    return { canceled: true };
  });

  safeHandle('hardware:list-ports', () => {
    requireAuth();
    return doorService.listPorts();
  }, []);

  safeHandle('hardware:get-status', () => {
    const status = doorService.getStatus();
    return {
      connected: Boolean(status.connected),
      simulation: Boolean(status.simulation),
      driverAvailable: Boolean(status.driverAvailable),
      port: String(status.port || ''),
      message: String(status.message || ''),
    };
  });

  safeHandle('hardware:set-port', (_, port) => {
    requireAdmin();
    const cleaned = String(port || '').trim();
    getDb().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('arduino_port', cleaned);
    recordAudit('SETTINGS', `Door controller port: ${cleaned || 'simulation'}`);
    return doorService.setSavedPort(cleaned);
  });

  safeHandle('hardware:test-unlock', async () => {
    requireAdmin();
    const result = await doorService.unlockDoor();
    recordAudit('DOOR_TEST_UNLOCK', `Manual door relay test requested (result: ${result?.unlocked === true ? 'unlocked' : 'not confirmed'})`);
    return result;
  });
}

module.exports = { registerHardwareIpc };
