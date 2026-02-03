/**
 * PAX A35 USB Bridge
 *
 * Sits on localhost:3000, receives HTTP POST from Laravel,
 * sends POSLink commands over the virtual COM port (USB ECR),
 * and returns the terminal's response as JSON.
 *
 * Usage:
 *   1. npm install
 *   2. Copy .env.example → .env and set your COM port
 *   3. npm start
 */

const express = require('express');
const { SerialPort } = require('serialport');
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const path = require('path');

// ─── LOAD CONFIG ─────────────────────────────────────────────────────────────
// Simple .env loader (no dotenv dependency needed)
function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) {
    console.error('[PAX Bridge] .env file not found. Copy .env.example → .env');
    process.exit(1);
  }
  const lines = fs.readFileSync(envPath, 'utf8').split('\n');
  lines.forEach(rawLine => {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      return;
    }
    // Strip inline comments after '#'
    line = line.split('#')[0].trim();
    if (!line) {
      return;
    }
    const [key, ...valParts] = line.split('=');
    if (!key || !valParts.length) {
      return;
    }
    const value = valParts.join('=').trim().replace(/^"|"$/g, '');
    process.env[key.trim()] = value;
  });
}
loadEnv();

const COM_PORT = process.env.COM_PORT || 'COM3';
const BAUD_RATE = parseInt(process.env.BAUD_RATE || '9600', 10);
const HTTP_PORT = parseInt(process.env.HTTP_PORT || '3000', 10);
const TX_TIMEOUT = parseInt(process.env.TX_TIMEOUT || '90000', 10); // ms, default 90s
// Nexi/PAX ECR fixed-format (message code 'P'). Set PAYMENT_FORMAT=nexi to use.
const PAYMENT_FORMAT = (process.env.PAYMENT_FORMAT || 'poslink').toLowerCase();
const NEXI_TERMINAL_ID = (process.env.NEXI_TERMINAL_ID || '00000000').slice(0, 8).padStart(8, '0');
const NEXI_ECR_ID = (process.env.NEXI_ECR_ID || '00000000').slice(0, 8).padStart(8, '0');

// ─── SERIAL PORT CONSTANTS ──────────────────────────────────────────────────
const STX = 0x02; // Start of text
const ETX = 0x03; // End of text
const FS = 0x1c;  // Field separator (POSLink Demo)
const US = 0x1f;  // Unit Separator (between Clerk ID and Shift ID per PAX doc 5.8.6)
const ACK = 0x06; // Acknowledge
const NAK = 0x15; // Negative acknowledge
const LOG_RAW_SERIAL = process.env.LOG_RAW_SERIAL === '1' || process.env.LOG_RAW_SERIAL === 'true';

// POSLink Demo T00 field 4: Clerk ID. Demo app sends "1". Set PAX_CLERK_ID= to send empty; omit or set to "1" to match demo.
const _clerkRaw = process.env.PAX_CLERK_ID;
const CLERK_ID = (_clerkRaw !== undefined && _clerkRaw !== '') ? _clerkRaw.toString().trim().slice(0, 8) : '1';
const SHIFT_ID = process.env.PAX_SHIFT_ID !== undefined && process.env.PAX_SHIFT_ID !== '' ? process.env.PAX_SHIFT_ID.toString().slice(0, 8) : null;
const CASHIER_FIELD = (CLERK_ID === '' || SHIFT_ID == null) ? CLERK_ID : CLERK_ID + String.fromCharCode(US) + SHIFT_ID;

// ─── OPEN COM PORT ───────────────────────────────────────────────────────────
const port = new SerialPort({
  path: COM_PORT,
  baudRate: BAUD_RATE,
  autoOpen: false,
});

port.open((err) => {
  if (err) {
    console.error(`[PAX Bridge] Failed to open ${COM_PORT}:`, err.message);
    console.error('[PAX Bridge] Check your COM_PORT in .env and that the driver is installed.');
    process.exit(1);
  }
  console.log(`[PAX Bridge] ✓ COM port ${COM_PORT} opened at ${BAUD_RATE} baud`);
});

// ─── PROTOCOL HELPERS ────────────────────────────────────────────────────────

/**
 * Calculate LRC per Nexi/PAX ECR spec: XOR of every message byte using 0x7F as base.
 * Message = STX + application message + ETX (all bytes that precede the LRC byte).
 */
function calcLRC(messageBytes) {
  let lrc = 0x7f;
  for (let i = 0; i < messageBytes.length; i++) {
    lrc ^= messageBytes[i];
  }
  return lrc;
}

/**
 * LRC for POSLink Demo: XOR of PAYLOAD + ETX only (no STX), starting from 0x00.
 * Matches PaxEcrProtocol::calculateLrc in Laravel (payload + ETX).
 */
function calcLrcPoslinkDemo(payloadAndEtxBytes) {
  let lrc = 0x00;
  for (let i = 0; i < payloadAndEtxBytes.length; i++) {
    lrc ^= payloadAndEtxBytes[i];
  }
  return lrc & 0xff;
}

/**
 * Build a complete STX/ETX frame:
 *   [STX] [payload...] [ETX] [LRC]
 * LRC = XOR(0x7F, STX, payload..., ETX).
 *
 * @param {string} payload  - application message (ASCII string)
 * @returns {Buffer}
 */
function buildFrame(payload) {
  const payloadBuf = Buffer.from(payload, 'ascii');
  const messageBuf = Buffer.concat([
    Buffer.from([STX]),
    payloadBuf,
    Buffer.from([ETX]),
  ]);
  const lrc = calcLRC(messageBuf);

  return Buffer.concat([
    messageBuf,
    Buffer.from([lrc]),
  ]);
}

/**
 * Build frame for POSLink Demo protocol: STX | PAYLOAD | ETX | LRC
 * LRC = XOR(0x00, payload..., ETX) — no STX in LRC.
 */
function buildFramePoslinkDemo(payload) {
  const payloadBuf = Buffer.from(payload, 'ascii');
  const dataForLrc = Buffer.concat([payloadBuf, Buffer.from([ETX])]);
  const lrc = calcLrcPoslinkDemo(dataForLrc);
  return Buffer.concat([
    Buffer.from([STX]),
    payloadBuf,
    Buffer.from([ETX]),
    Buffer.from([lrc]),
  ]);
}

/**
 * Parse a raw response buffer from the terminal.
 *
 * Expected format: [STX] [response payload...] [ETX] [LRC]
 * Payload fields are pipe-delimited.
 *
 * @param {Buffer} raw
 * @returns {{ valid: boolean, fields: string[], lrcOk: boolean }}
 */
function parseResponse(raw) {
  // Find STX and ETX positions
  const stxIdx = raw.indexOf(STX);
  const etxIdx = raw.indexOf(ETX, stxIdx + 1);

  if (stxIdx === -1 || etxIdx === -1 || raw.length < etxIdx + 2) {
    return { valid: false, fields: [], lrcOk: false, rawHex: raw.toString('hex') };
  }

  const payloadBuf = raw.slice(stxIdx + 1, etxIdx);
  const receivedLRC = raw[etxIdx + 1];

  // Verify LRC: try both Nexi (0x7F + STX..ETX) and POSLink Demo (0x00 + payload+ETX)
  const messageBuf = raw.slice(stxIdx, etxIdx + 1);
  let lrcNexi = 0x7f;
  for (let i = 0; i < messageBuf.length; i++) lrcNexi ^= messageBuf[i];
  const dataForLrc = raw.slice(stxIdx + 1, etxIdx + 1); // payload + ETX
  let lrcPoslink = 0x00;
  for (let i = 0; i < dataForLrc.length; i++) lrcPoslink ^= dataForLrc[i];
  lrcPoslink &= 0xff;
  const lrcOk = (receivedLRC === lrcNexi) || (receivedLRC === lrcPoslink);

  // Split payload: FS (0x1C) for POSLink Demo, else pipe
  const payloadStr = payloadBuf.toString('ascii');
  const fields = payloadBuf.indexOf(FS) !== -1
    ? payloadStr.split(String.fromCharCode(FS))
    : payloadStr.split('|');

  return { valid: true, fields, lrcOk, rawHex: raw.toString('hex') };
}

// ─── TRANSACTION LOCK ────────────────────────────────────────────────────────
// Only one transaction at a time on the COM port.
let busy = false;

// ─── EXPRESS APP ─────────────────────────────────────────────────────────────
const app = express();
app.use(express.json());

// ── Health check ──────────────────────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    comPort: COM_PORT,
    isOpen: port.isOpen,
    busy: busy,
  });
});

// ── List available COM ports (useful for debugging) ─────────────────────────
app.get('/ports', async (req, res) => {
  try {
    const { SerialPortList } = require('serialport');
    const ports = await SerialPortList();
    res.json({ ports });
  } catch (e) {
    // Fallback for older serialport versions
    SerialPort.list().then(ports => res.json({ ports }));
  }
});

// ── SALE transaction ─────────────────────────────────────────────────────────
/**
 * POST /sale
 * Body: { "amount": 12.34, "reference": "optional-uuid" }
 *
 * POSLink SALE payload (pipe-delimited):
 *   Field 0 — TransType  : 02 = Sale
 *   Field 1 — TenderType : 01 = Credit  (use 02 for Debit if needed)
 *   Field 2 — Amount     : cents, zero-padded to 12 digits  e.g. "000000001234"
 *   Field 3 — ECRRefNum  : unique reference from ECR (max 64 chars)
 *   Field 4 — InvNum     : invoice / order number
 *
 * Response fields (order from terminal, typically):
 *   [0] ResultCode   — "00" = approved
 *   [1] ResultTxt    — human readable e.g. "APPROVED"
 *   [2] ApprovalCode — auth code from processor
 *   [3] Amount       — echoed amount in cents
 *   [4] ECRRefNum    — echoed reference
 *   [5] ...          — other fields vary by processor/BroadPOS version
 */
app.post('/sale', (req, res) => {
  if (!port.isOpen) {
    return res.status(503).json({ success: false, message: 'COM port not open.' });
  }
  if (busy) {
    return res.status(409).json({ success: false, message: 'Terminal is busy with another transaction. Try again in a few seconds.' });
  }

  const { amount, reference } = req.body;

  if (amount === undefined || amount === null || isNaN(parseFloat(amount))) {
    return res.status(400).json({ success: false, message: 'amount is required and must be a number.' });
  }

  const amountCentsNum = Math.round(parseFloat(amount) * 100);
  const amountCents = String(amountCentsNum);
  const ref = (reference || uuidv4()).slice(0, 64);
  const invoice = String(Date.now()).slice(0, 10);
  const refShort = ref.slice(0, 10).replace(/-/g, '');

  let payload;
  let frame;
  if (PAYMENT_FORMAT === 'poslink_demo' || PAYMENT_FORMAT === 't00') {
    // POSLink Demo: T00 + 16 FS-delimited fields. Match exact sequence from working demo app:
    // T00[1c]1.65[1c]01[1c]amount[1c][1c]clerk[1c]12345[1c][1c][1c][1c][1c][1c]0[1c][1c][1c][1c][03]LRC
    const zipCode = '12345';
    const fields = [
      '1.65',         // 0: App version
      '01',           // 1: Transaction type (credit sale)
      amountCents,    // 2: Amount in cents
      '',             // 3: Tip (empty)
      CASHIER_FIELD,  // 4: Clerk ID ("1" in demo; or ClerkID<US>ShiftID)
      zipCode,        // 5: ZIP
      '',             // 6: Invoice (demo sends empty)
      '',             // 7: Reference (demo sends empty)
      '', '', '',     // 8,9,10 (empty)
      '0',            // 11: Token request
      '', '', '', '', // 12-15 (empty)
    ];
    if (fields.length !== 16) throw new Error('T00 must have 16 fields');
    payload = 'T00' + String.fromCharCode(FS) + fields.join(String.fromCharCode(FS));
    frame = buildFramePoslinkDemo(payload);
  } else if (PAYMENT_FORMAT === 'nexi') {
    // Nexi/PAX ECR fixed-format Payment request (message code 'P')
    const amount8 = String(amountCentsNum).padStart(8, '0');
    const receiptText = ref.slice(0, 128).padStart(128, ' ');
    payload =
      NEXI_TERMINAL_ID +
      '0P' + NEXI_ECR_ID +
      '000' + '0' + amount8 +
      receiptText +
      '00000000';
    frame = buildFrame(payload);
  } else {
    // POSLink pipe-delimited: TransType=02 | TenderType=01 | Amount (12 digits) | ECRRefNum | InvNum
    const amount12 = String(amountCentsNum).padStart(12, '0');
    payload = `02|01|${amount12}|${ref}|${ref}`;
    frame = buildFrame(payload);
  }

  console.log(`[PAX Bridge] → SALE  amount=${amount}  ref=${ref}`);
  console.log(`[PAX Bridge]   frame hex: ${frame.toString('hex')}`);

  busy = true;

  // ── Send frame ──
  port.write(frame, (writeErr) => {
    if (writeErr) {
      busy = false;
      console.error('[PAX Bridge] Write error:', writeErr.message);
      return res.status(500).json({ success: false, message: 'COM write error: ' + writeErr.message });
    }

    // ── Wait for response ──
    let buffer = Buffer.alloc(0);
    let settled = false;

    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      busy = false;
      port.removeAllListeners('data');
      const receivedHex = buffer.length > 0 ? buffer.toString('hex') : null;
      console.warn('[PAX Bridge] ✗ Timeout — no complete response from terminal', buffer.length > 0 ? { bytesReceived: buffer.length, deviceResponseHex: receivedHex } : '');
      res.status(408).json({
        success: false,
        message: 'Terminal did not respond in time. Check the terminal screen — it may be waiting for a card.',
        amount: parseFloat(amount),
        reference: ref,
        ...(receivedHex && { deviceResponseHex: receivedHex, bytesReceived: buffer.length }),
      });
    }, TX_TIMEOUT);

    port.on('data', (chunk) => {
      if (settled) return;
      if (LOG_RAW_SERIAL) {
        console.log(`[PAX Bridge] ← raw serial (${chunk.length} bytes): ${chunk.toString('hex')}`);
      }
      buffer = Buffer.concat([buffer, chunk]);

      // NAK (0x15 0x03 LRC): terminal rejected message (format/LRC error)
      if (buffer.length >= 3 && buffer[0] === NAK && buffer[1] === ETX) {
        settled = true;
        clearTimeout(timeout);
        busy = false;
        port.removeAllListeners('data');
        const nakHex = buffer.slice(0, 3).toString('hex');
        console.warn('[PAX Bridge] ← NAK (terminal rejected message)', { deviceResponseHex: nakHex });
        return res.status(400).json({
          success: false,
          message: 'Terminal returned NAK (message format or LRC error). Try PAYMENT_FORMAT=poslink_demo for T00+FS protocol.',
          amount: parseFloat(amount),
          reference: ref,
          deviceResponseHex: nakHex,
        });
      }

      // Check if we have a complete frame: need at least STX ... ETX + LRC
      const stxIdx = buffer.indexOf(STX);
      const etxIdx = buffer.indexOf(ETX, stxIdx + 1);

      if (stxIdx !== -1 && etxIdx !== -1 && buffer.length >= etxIdx + 2) {
        settled = true;
        clearTimeout(timeout);
        busy = false;
        port.removeAllListeners('data');

        const parsed = parseResponse(buffer);
        console.log(`[PAX Bridge] ← Response hex: ${buffer.toString('hex')}`);
        console.log(`[PAX Bridge]   fields: ${JSON.stringify(parsed.fields)}`);
        console.log(`[PAX Bridge]   LRC valid: ${parsed.lrcOk}`);

        if (!parsed.valid) {
          return res.status(500).json({
            success: false,
            message: 'Invalid response frame from terminal.',
            rawHex: parsed.rawHex,
            amount: parseFloat(amount),
            reference: ref,
          });
        }

        // ── Map response fields ──
        let resultCode, resultTxt, approvalCode;
        const rawPayload = parsed.fields[0] || '';
        if (parsed.fields.length === 1 && rawPayload.length >= 12 && (rawPayload[9] === 'E' || rawPayload[9] === 'V')) {
          // Nexi fixed-format: pos 10-11 result, 34-39 auth code (6 chars)
          resultCode = rawPayload.substring(10, 12);
          resultTxt = resultCode === '00' ? 'APPROVED' : (rawPayload.substring(12, 36).trim() || 'Declined');
          approvalCode = rawPayload.length >= 40 ? rawPayload.substring(34, 40).trim() : '';
        } else if (parsed.fields[1] === 'T01') {
          // POSLink Demo T01 response
          // ["0","T01","1.54","000000","OK","00<US>APPROVAL<US>AUTH<US>..."]
          // CLERK ID INVALID case: ["0","T01","1.54","100003","CLERK ID INVALID"]
          resultCode = parsed.fields[0] || '';
          resultTxt = (parsed.fields[4] || parsed.fields[1] || '').toString();
          approvalCode = '';

          if (parsed.fields.length >= 6 && parsed.fields[5]) {
            const t01Meta = parsed.fields[5].toString();
            const usChar = String.fromCharCode(US);
            const parts = t01Meta.split(usChar);
            if (parts[0]) {
              // Primary result code inside field 5 (e.g. "00")
              resultCode = parts[0];
            }
            if (parts[2]) {
              // Auth/approval code (e.g. "70082A")
              approvalCode = parts[2];
            }
          }
        } else {
          // Generic positional mapping (pipe- or FS-delimited)
          resultCode = parsed.fields[0] || '';
          resultTxt = parsed.fields[1] || '';
          approvalCode = parsed.fields[2] || '';
        }
        const approved = (resultCode === '00');

        res.json({
          success: approved,
          responseCode: resultCode,
          responseText: resultTxt,
          approvalCode: approvalCode,
          amount: parseFloat(amount),
          reference: ref,
          lrcValid: parsed.lrcOk,
          raw: parsed.fields,
        });
      }
    });
  });
});

// ── VOID transaction ─────────────────────────────────────────────────────────
app.post('/void', (req, res) => {
  if (!port.isOpen) return res.status(503).json({ success: false, message: 'COM port not open.' });
  if (busy) return res.status(409).json({ success: false, message: 'Terminal is busy.' });

  const { reference } = req.body;
  if (!reference) return res.status(400).json({ success: false, message: 'reference is required for void.' });

  // TransType=04 (Void) | TenderType=01 | Amount=000000000000 | ECRRefNum
  const payload = `04|01|000000000000|${reference}|${reference}`;
  sendAndReceive(payload, res, { amount: 0, reference });
});

// ── RETURN (refund) transaction ──────────────────────────────────────────────
app.post('/return', (req, res) => {
  if (!port.isOpen) return res.status(503).json({ success: false, message: 'COM port not open.' });
  if (busy) return res.status(409).json({ success: false, message: 'Terminal is busy.' });

  const { amount, reference } = req.body;
  if (!amount) return res.status(400).json({ success: false, message: 'amount is required.' });
  if (!reference) return res.status(400).json({ success: false, message: 'reference is required for return.' });

  const amountCents = String(Math.round(parseFloat(amount) * 100)).padStart(12, '0');
  // TransType=03 (Return)
  const payload = `03|01|${amountCents}|${reference}|${reference}`;
  sendAndReceive(payload, res, { amount: parseFloat(amount), reference });
});

// ── Generic send/receive helper (used by void & return) ──────────────────────
function sendAndReceive(payload, res, meta) {
  const frame = buildFrame(payload);
  console.log(`[PAX Bridge] → TX  payload=${payload}`);
  busy = true;

  port.write(frame, (writeErr) => {
    if (writeErr) {
      busy = false;
      return res.status(500).json({ success: false, message: 'COM write error: ' + writeErr.message });
    }

    let buffer = Buffer.alloc(0);
    let settled = false;

    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      busy = false;
      port.removeAllListeners('data');
      res.status(408).json({ success: false, message: 'Terminal timeout.', ...meta });
    }, TX_TIMEOUT);

    port.on('data', (chunk) => {
      if (settled) return;
      buffer = Buffer.concat([buffer, chunk]);
      const stxIdx = buffer.indexOf(STX);
      const etxIdx = buffer.indexOf(ETX, stxIdx + 1);

      if (stxIdx !== -1 && etxIdx !== -1 && buffer.length >= etxIdx + 2) {
        settled = true;
        clearTimeout(timeout);
        busy = false;
        port.removeAllListeners('data');

        const parsed = parseResponse(buffer);
        console.log(`[PAX Bridge] ← fields: ${JSON.stringify(parsed.fields)}`);

        const resultCode = parsed.fields[0] || '';
        const approved = (resultCode === '00');

        res.json({
          success: approved,
          responseCode: resultCode,
          responseText: parsed.fields[1] || '',
          approvalCode: parsed.fields[2] || '',
          lrcValid: parsed.lrcOk,
          raw: parsed.fields,
          ...meta,
        });
      }
    });
  });
}

// ─── START SERVER ────────────────────────────────────────────────────────────
app.listen(HTTP_PORT, () => {
  console.log(`[PAX Bridge] ✓ HTTP server listening on http://localhost:${HTTP_PORT}`);
  console.log(`[PAX Bridge]   Payment format: ${PAYMENT_FORMAT} (poslink_demo | nexi | poslink)`);
  console.log(`[PAX Bridge]   POST /sale    — run a sale`);
  console.log(`[PAX Bridge]   POST /void    — void a transaction`);
  console.log(`[PAX Bridge]   POST /return  — refund a transaction`);
  console.log(`[PAX Bridge]   GET  /health  — check status`);
  console.log(`[PAX Bridge]   GET  /ports   — list available COM ports`);
});

