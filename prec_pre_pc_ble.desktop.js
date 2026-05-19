// pc_ble.js
// Polar H10 → RR intervals → HRV window → Supabase Edge Function

const noble = require('@abandonware/noble');
const fetch = require('node-fetch');

// ---- Supabase config ----
// Put your project URL and anon key here,
// or set SUPABASE_URL and SUPABASE_ANON_KEY in .env / environment.

const SUPABASE_URL =
  process.env.SUPABASE_URL ||
  "https://frdrarmmtgzezchxfnkh.supabase.co;" // <-- your real project URL

const DEFAULT_EDGE_URL = `${SUPABASE_URL}/functions/v1/vt-hrv-ingest`;

const EDGE_URL =
  process.env.SUPABASE_EDGE_FUNCTION ||
  DEFAULT_EDGE_URL;

const SUPABASE_ANON_KEY =
  process.env.SUPABASE_ANON_KEY ||
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZyZGFybW10Z3plemN6aHhmbmtoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTE1NDQzMzYsImV4cCI6MjA2NzEyMDMzNn0.1JfElO5CWhLhkRvQyVxxEYQQgUI9yrqqGLj46VSZqYQ"; // <-- replace this or use env var

// ---- Polar / BLE constants ----
const HR_SERVICE = '180d';
const HR_MEAS = '2a37';
const CCCD = '2902';
const POLAR_COMPANY_LE = '6b00'; // 0x006B in little-endian
const NAME_REGEX = /polar|h10/i;

const SESSION_ID  = process.env.SESSION_ID  || '1540a3b9-d1c9-43f2-af42-631c9536f884';
const SOURCE_DEV  = process.env.SOURCE_DEVICE || 'pc_edge';

const norm = (s) => (s || '').replace(/-/g, '').toLowerCase();
const hex  = (b) => [...b].map(x => x.toString(16).padStart(2,'0')).join('');
const uuidLike = () =>
  (global.crypto?.randomUUID?.() ||
   `${Date.now()}-${Math.random().toString(16).slice(2)}`);

let connected = false;
let rrBuf = [];

// ---- HRV math (identical to Swift, with ms output) ----
function parseRRSecondsFromHRM(buf) {
  const b = Buffer.from(buf);
  if (b.length < 2) return [];
  const flags = b.readUInt8(0);
  let i = 1;

  const hrIs16    = (flags & 0x01) !== 0;
  const eePresent = (flags & 0x08) !== 0;
  const rrPresent = (flags & 0x10) !== 0;

  i += hrIs16 ? 2 : 1;
  if (eePresent) i += 2;

  const out = [];
  if (rrPresent) {
    while (i + 1 < b.length) {
      const rr1024 = b.readUInt16LE(i);
      out.push(rr1024 / 1024.0); // seconds
      i += 2;
    }
  }
  return out;
}

function computeHrvFromSeconds(rrSec) {
  if (!rrSec || rrSec.length < 2) return null;
  const diffs = rrSec.slice(1).map((v,i)=> v - rrSec[i]);
  const meanSq = diffs.map(d=>d*d).reduce((a,b)=>a+b,0) / diffs.length;
  const rmssd_ms = Math.sqrt(meanSq) * 1000.0;
  const rrMeanMs = (rrSec.reduce((a,b)=>a+b,0) / rrSec.length) * 1000.0;
  const mean_hr = 60000.0 / rrMeanMs;
  return { rmssd_ms, mean_hr, num_rr: rrSec.length };
}

// ---- State → color thresholds (tune here) ----
const THRESH = {
  green: 10.0,  // ≥10 ms: balanced
  yellow: 5.0   // 5–10 ms: slight sympathetic
  // <5 ms: red
};
function colorFromRmssd(ms) {
  if (ms >= THRESH.green) return 'green';
  if (ms >= THRESH.yellow) return 'yellow';
  return 'red';
}

// ---- Supabase upload --------------------------------------------------------
async function postWindow(payload) {
  console.log(
    "POST →", EDGE_URL,
    "RMSSD:", payload.rmssd.toFixed(2),
    "HR:", payload.mean_hr.toFixed(1)
  );

  if (!EDGE_URL) {
    console.log("NO EDGE_URL SET, skipping upload");
    return;
  }
  if (!SUPABASE_ANON_KEY || SUPABASE_ANON_KEY.startsWith("<PASTE_")) {
    console.log("NO SUPABASE_ANON_KEY SET, skipping upload");
    return;
  }

  try {
    const res = await fetch(EDGE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify({
        session_id: payload.session_id,
        start_time: payload.start_time,
        end_time:   payload.end_time,
        rmssd:      payload.rmssd,
        mean_hr:    payload.mean_hr,
        num_rr:     payload.num_rr,
      }),
    });
    console.log("RESPONSE STATUS:", res.status);
  } catch (e) {
    console.log("POST ERROR:", e);
  }
}

// ---- BLE scan helper --------------------------------------------------------
async function startScan() {
  try { await noble.startScanningAsync([], false); }
  catch { /* ignore */ }
}

// ---- Public API -------------------------------------------------------------
module.exports = function startBle(onStatus) {
  const update = (rmssdMs, meanHR) => {
    const color = colorFromRmssd(rmssdMs);
    onStatus?.({ color, rmssdMs, meanHR });
  };

  noble.on('stateChange', (state) => {
    if (state === 'poweredOn') startScan();
    else noble.stopScanning();
  });

  noble.on('discover', (p) => {
    if (connected) return;

    const adv  = p.advertisement || {};
    const name = adv.localName || 'unknown';
    const svcs = (adv.serviceUuids || []).map(norm);
    const mfg  = adv.manufacturerData ? hex(adv.manufacturerData) : '';

    const hasHR      = svcs.includes(HR_SERVICE) || svcs.some(u => u.endsWith(HR_SERVICE));
    const isPolarMfg = mfg.startsWith(POLAR_COMPANY_LE);
    const nameLooks  = NAME_REGEX.test(name);
    if (!(hasHR || isPolarMfg || nameLooks)) return;

    connected = true;
    noble.stopScanning();

    p.connect((err) => {
      if (err) { connected = false; startScan(); return; }

      p.discoverAllServicesAndCharacteristics((err, _sv, chs) => {
        if (err) { p.disconnect(); return; }

        const hrm = chs.find(c => norm(c.uuid).endsWith(HR_MEAS));
        if (!hrm) { p.disconnect(); return; }

        hrm.on('data', (data) => {
          const rrSec = parseRRSecondsFromHRM(data);
          if (rrSec.length) rrBuf.push(...rrSec);

          if (rrBuf.length >= 2) {
            const res = computeHrvFromSeconds(rrBuf);
            rrBuf = [];
            if (res) {
              update(res.rmssd_ms, res.mean_hr);
              const now = new Date().toISOString();
              postWindow({
                session_id:    SESSION_ID,
                start_time:    now,
                end_time:      now,
                rmssd:         res.rmssd_ms,
                mean_hr:       res.mean_hr,
                num_rr:        res.num_rr,
                id:            uuidLike(),
                created_at:    now,
                uuid:          uuidLike(),
                state:         'baseline',
                source_device: SOURCE_DEV
              });
            }
          }
        });

        hrm.subscribe((subErr) => {
          if (!subErr) return;
          hrm.discoverDescriptors((derr, descs) => {
            if (derr) return;
            const cccd = descs.find(d => norm(d.uuid).endsWith(CCCD));
            if (!cccd) return;
            cccd.write(Buffer.from([0x01,0x00]), false, () => {});
          });
        });
      });
    });

    p.on('disconnect', () => {
      connected = false;
      setTimeout(() => startScan(), 2000);
      // show red while searching
      update(0, 0);
    });
  });
};
