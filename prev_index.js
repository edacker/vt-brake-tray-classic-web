// index.js — Polar H10 on Windows (@abandonware/noble)
// RR in seconds (from 1024 ticks), RMSSD computed then *converted to ms* to match Swift.
// Streams raw HRM, prints RMSSD(ms) + meanHR, optional post to an Edge Function.

import noble from '@abandonware/noble';
import dotenv from 'dotenv';
import fetch from 'node-fetch';
dotenv.config();

const HR_SERVICE = '180d';
const HR_MEAS = '2a37';
const CCCD = '2902';
const POLAR_COMPANY_LE = '6b00'; // 0x006B little-endian in adv mfg data
const NAME_REGEX = /polar|h10/i;

const SESSION_ID  = process.env.SESSION_ID  || '1540a3b9-d1c9-43f2-af42-631c9536f884';
const SOURCE_DEV  = process.env.SOURCE_DEVICE || 'pc_edge';
const EDGE_URL    = process.env.SUPABASE_EDGE_FUNCTION || ''; // optional http endpoint

const norm = s => (s || '').replace(/-/g, '').toLowerCase();
const hex  = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const uuidLike = () => (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`);

// ---- HRM parsing (identical logic to Swift) ----
function parseRRSecondsFromHRM(buf) {
  const b = Buffer.from(buf);
  if (b.length < 2) return [];
  const flags = b.readUInt8(0);
  let i = 1;
  const hrIs16   = (flags & 0x01) !== 0;
  const eePresent= (flags & 0x08) !== 0;
  const rrPresent= (flags & 0x10) !== 0;
  i += hrIs16 ? 2 : 1;          // skip HR value
  if (eePresent) i += 2;        // skip energy expended if present
  const out = [];
  if (rrPresent){
    while (i + 1 < b.length){
      const rr1024 = b.readUInt16LE(i);
      out.push(rr1024 / 1024.0); // seconds (Swift uses same conversion)
      i += 2;
    }
  }
  return out;
}

function computeHrvFromSeconds(rrSec) {
  if (!rrSec || rrSec.length < 2) return null;
  const diffs = rrSec.slice(1).map((v,i)=> v - rrSec[i]);
  const meanSq = diffs.map(d=>d*d).reduce((a,b)=>a+b,0) / diffs.length;
  const rmssd_sec = Math.sqrt(meanSq);          // RMSSD in seconds
  const rmssd_ms  = rmssd_sec * 1000.0;         // 🔴 convert to milliseconds (match Swift)
  const rrMeanMs  = (rrSec.reduce((a,b)=>a+b,0) / rrSec.length) * 1000.0;
  const mean_hr   = 60000.0 / rrMeanMs;
  return { rmssd_ms, mean_hr, num_rr: rrSec.length };
}

async function postWindow(payload){
  if (!EDGE_URL) return;
  try {
    await fetch(EDGE_URL, {
      method: 'POST',
      headers: { 'Content-Type':'application/json' },
      body: JSON.stringify(payload)
    });
  } catch { /* ignore network errors in prototype */ }
}

let connected = false;
let rrBuf = [];
let recentRMSSDms = [];

function toneIfNeeded(vMs){
  recentRMSSDms.push(vMs);
  if (recentRMSSDms.length > 3) recentRMSSDms.shift();
  const lastTwo = recentRMSSDms.slice(-2);
  if (lastTwo.length === 2 && lastTwo.every(v => v > 5.0)) process.stdout.write('\x07'); // same threshold semantics
}

async function startScan() {
  await noble.startScanningAsync([], false);
  console.log('Scan started (unfiltered).');
}

noble.on('stateChange', async (state)=>{
  console.log('BLE state:', state);
  if (state === 'poweredOn') startScan();
  else noble.stopScanning();
});

noble.on('discover', (p)=>{
  if (connected) return;

  const adv  = p.advertisement || {};
  const name = adv.localName || 'unknown';
  const rssi = p.rssi;
  const svcs = (adv.serviceUuids || []).map(norm);
  const mfg  = adv.manufacturerData ? hex(adv.manufacturerData) : '';
  console.log(`seen: ${name}  id=${p.id}  rssi=${rssi}  svcs=[${svcs.join(',')}]  mfg=${mfg}`);

  const hasHR  = svcs.includes(HR_SERVICE) || svcs.some(u => u.endsWith(HR_SERVICE));
  const isPolarMfg = mfg.startsWith(POLAR_COMPANY_LE);
  const nameLooks  = NAME_REGEX.test(name);

  if (!(hasHR || isPolarMfg || nameLooks)) return;

  connected = true;
  console.log(`Candidate selected → ${p.id}`);
  noble.stopScanning();

  p.connect(err=>{
    if (err){ console.error('connect error:', err); connected = false; startScan(); return; }
    console.log('Connected. Discovering ALL services/chars…');

    p.discoverAllServicesAndCharacteristics((err, svcs, chs)=>{
      if (err){ console.error('discoverAll error:', err); p.disconnect(); return; }

      const hrm = chs.find(c => norm(c.uuid).endsWith(HR_MEAS));
      if (!hrm){ console.error('Heart Rate Measurement (2a37) not found.'); p.disconnect(); return; }

      hrm.on('data', (data)=>{
        // raw dump
        const raw = [...data].map(b=>b.toString(16).padStart(2,'0')).join(' ');
        console.log('HRM:', raw);

        const rrSec = parseRRSecondsFromHRM(data);
        if (rrSec.length) rrBuf.push(...rrSec);

        if (rrBuf.length >= 2){
          const res = computeHrvFromSeconds(rrBuf);
          rrBuf = []; // single-window push like Swift
          if (res){
            const { rmssd_ms, mean_hr, num_rr } = res;
            console.log(`RMSSD=${rmssd_ms.toFixed(3)}ms  meanHR=${mean_hr.toFixed(1)}  n=${num_rr}`);
            toneIfNeeded(rmssd_ms);

            const now = new Date().toISOString();
            postWindow({
              session_id:    SESSION_ID,
              start_time:    now,
              end_time:      now,
              rmssd:         rmssd_ms,           // store ms like iOS
              mean_hr:       mean_hr,
              num_rr:        num_rr,
              id:            uuidLike(),
              created_at:    now,
              uuid:          uuidLike(),
              state:         'baseline',
              source_device: SOURCE_DEV
            });
          }
        }
      });

      // subscribe; if Windows balks, write CCCD
      hrm.subscribe(subErr=>{
        if (!subErr){ console.log('Subscribed (standard). Waiting for data…'); return; }
        console.warn('subscribe failed, trying CCCD write:', subErr?.message || subErr);
        hrm.discoverDescriptors((derr, descs)=>{
          if (derr){ console.error('descriptor discover error:', derr); return; }
          const cccd = descs.find(d => norm(d.uuid).endsWith(CCCD));
          if (!cccd){ console.error('no CCCD descriptor'); return; }
          cccd.write(Buffer.from([0x01,0x00]), false, (werr)=>{
            if (werr) console.error('CCCD write error:', werr);
            else console.log('CCCD written → notifications requested.');
          });
        });
      });
    });
  });

  p.on('disconnect', ()=>{
    console.log('Disconnected. Rescanning in 3s…');
    connected = false;
    setTimeout(()=> startScan(), 3000);
  });
});


