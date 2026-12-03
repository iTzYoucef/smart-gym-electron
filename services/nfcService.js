// services/nfcService.js
// Optional PC/SC NFC Reader/Writer (e.g., ACR122U via nfc-pcsc) with graceful fallback

let _nfcInstance = null;
let _connectedReader = null;
let _connectedReaderName = '';
let _pendingWrite = null;
let _broadcaster = null;

function encodeNdefTextRecord(text) {
  const textBytes = Buffer.from(String(text || ''), 'utf8');
  const langBytes = Buffer.from('en', 'ascii');
  // NDEF Text Record: TNF=0x01 (Well-known), SR=1, MB=1, ME=1 -> 0xD1
  const payloadLen = 1 + langBytes.length + textBytes.length;
  const ndefMsg = Buffer.concat([
    Buffer.from([0xd1, 0x01, payloadLen, 0x54, langBytes.length]),
    langBytes,
    textBytes,
  ]);
  // TLV: 0x03 (NDEF Message), length, ...ndefMsg, 0xFE (Terminator)
  const tlv = Buffer.concat([
    Buffer.from([0x03, ndefMsg.length]),
    ndefMsg,
    Buffer.from([0xfe]),
  ]);
  // Pad to 4-byte page boundary for NTAG / Ultralight
  const padLen = (4 - (tlv.length % 4)) % 4;
  return padLen > 0 ? Buffer.concat([tlv, Buffer.alloc(padLen, 0)]) : tlv;
}

function initNfcService(broadcaster) {
  _broadcaster = broadcaster;
  try {
    const { NFC } = require('nfc-pcsc');
    _nfcInstance = new NFC();
    _nfcInstance.on('reader', (reader) => {
      _connectedReader = reader;
      _connectedReaderName = reader.reader?.name || 'PC/SC NFC Reader';

      reader.on('card', async (card) => {
        const uid = String(card?.uid || '').toUpperCase();
        if (typeof _broadcaster === 'function') {
          _broadcaster('nfc:card-detected', { uid, readerName: _connectedReaderName });
        }

        if (_pendingWrite) {
          const job = _pendingWrite;
          _pendingWrite = null;
          clearTimeout(job.timer);
          try {
            const payload = encodeNdefTextRecord(job.barcode);
            // Write NDEF starting at page 4 (4 bytes per page on NTAG/Ultralight)
            for (let offset = 0, page = 4; offset < payload.length; offset += 4, page++) {
              const chunk = payload.subarray(offset, offset + 4);
              await reader.write(page, chunk, 4);
            }
            if (job.lockCard) {
              // Set static lock bytes on page 2 (bytes 2-3 = 0xFF, 0xFF) if supported
              try {
                const p2 = await reader.read(2, 4, 4);
                const locked = Buffer.from([p2[0], p2[1], 0xff, 0xff]);
                await reader.write(2, locked, 4);
              } catch {}
            }
            job.resolve({ success: true, uid, message: 'NDEF_WRITTEN' });
          } catch (err) {
            job.resolve({ success: false, uid, message: err?.message || 'NFC_WRITE_FAILED' });
          }
        }
      });

      reader.on('error', () => {});
      reader.on('end', () => {
        if (_connectedReader === reader) {
          _connectedReader = null;
          _connectedReaderName = '';
        }
      });
    });
    _nfcInstance.on('error', () => {});
  } catch {
    // nfc-pcsc not installed or PC/SC service unavailable: gracefully use HID/UID fallback
    _nfcInstance = null;
  }
}

function getReaderStatus() {
  return {
    connected: Boolean(_connectedReader),
    readerName: _connectedReaderName || '',
  };
}

function cancelPendingWrite() {
  if (_pendingWrite) {
    clearTimeout(_pendingWrite.timer);
    _pendingWrite.resolve({ success: false, canceled: true, message: 'CANCELED' });
    _pendingWrite = null;
  }
}

function writeMemberCard({ memberId, barcode, memberName, lockCard = false }) {
  if (!_connectedReader) {
    return Promise.resolve({ success: false, uid: '', message: 'NO_PCSC_READER' });
  }
  cancelPendingWrite();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (_pendingWrite) {
        _pendingWrite = null;
        resolve({ success: false, uid: '', message: 'TIMEOUT' });
      }
    }, 30000);
    _pendingWrite = { memberId, barcode, memberName, lockCard: Boolean(lockCard), resolve, timer };
  });
}

module.exports = {
  initNfcService,
  getReaderStatus,
  writeMemberCard,
  cancelPendingWrite,
};
