// main.js (fixed)
// Electron tray app that colors the tray icon based on live HRV from Polar H10.
// Uses pc_ble.js to read Heart Rate Measurement (0x2A37) RR intervals over BLE.

const { app, Tray, Menu, nativeImage, clipboard } = require("electron");
const path = require("path");
const fs = require("fs");
const http = require("http");
const startBle = require("./pc_ble.js");

// ---- config ----------------------------------------------------------------
const PORT = Number(process.env.VT_TRAY_PORT || 3333);

// ---- icon helpers -----------------------------------------------------------
function pickFirstExisting(...candidates) {
  for (const p of candidates) if (fs.existsSync(p)) return p;
  return candidates[candidates.length - 1];
}
function loadIcon(p) {
  try {
    const img = nativeImage.createFromPath(p);
    return img && !img.isEmpty() ? img : null;
  } catch { return null; }
}

const iconOKPath   = pickFirstExisting(path.join(__dirname,"assets","green_16.png"),
                                       path.join(__dirname,"assets","green.png"));
const iconWarnPath = pickFirstExisting(path.join(__dirname,"assets","yellow_16.png"),
                                       path.join(__dirname,"assets","yellow.png"));
const iconErrPath  = pickFirstExisting(path.join(__dirname,"assets","red_16.png"),
                                       path.join(__dirname,"assets","red.png"));

const ICONS = {
  ok:   loadIcon(iconOKPath),
  warn: loadIcon(iconWarnPath),
  err:  loadIcon(iconErrPath),
};

// ---- runtime state ----------------------------------------------------------
let tray;
let latest = { bpm: 0, rmssd: 0, sdnn: 0, status: "err", src: "idle" };

// Build menu from current `latest`
function buildMenuFromState() {
  return Menu.buildFromTemplate([
    { label: "VT Brake", enabled: false },
    { type: "separator" },
    {
      label: `BPM ${latest.bpm} | RMSSD ${latest.rmssd.toFixed(1)} ms | SDNN ${latest.sdnn.toFixed(1)} ms — ${latest.status.toUpperCase()} (${latest.src})`,
      enabled: false
    },
    { type: "separator" },
    {
      label: "Copy status",
      click: () => {
        const s = `BPM=${latest.bpm}, RMSSD=${latest.rmssd.toFixed(1)}ms, SDNN=${latest.sdnn.toFixed(1)}ms, status=${latest.status} (${latest.src})`;
        clipboard.writeText(s);
      }
    },
    { label: "Quit", click: () => app.quit() },
  ]);
}
function applyMenu() {
  tray.setContextMenu(buildMenuFromState());
}

function setIcon(status, tooltip) {
  const img = ICONS[status] || ICONS.err || nativeImage.createEmpty();
  tray.setImage(img);
  tray.setToolTip(tooltip);
  applyMenu(); // rebuild menu to reflect latest status line
}

// Optional tiny /status endpoint for debugging
function startStatusServer() {
  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/status") {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify(latest));
    }
    res.writeHead(404); res.end("not found");
  });
  server.listen(PORT, () => {
    console.log(`VT Brake status on http://127.0.0.1:${PORT}/status`);
  });
}

// ---- app bootstrap ----------------------------------------------------------
app.whenReady().then(() => {
  tray = new Tray(ICONS.err || nativeImage.createEmpty());
  setIcon("err", "VT Brake — starting…");

  // Start BLE reader (Polar H10 → RR → RMSSD)
  startBle(
    // onSample
    ({ color, rmssdMs, meanHR }) => {
      const status = color === "green" ? "ok" : color === "yellow" ? "warn" : "err";
      latest = {
        bpm: Math.round(meanHR || 0),
        rmssd: Number(rmssdMs || 0),
        sdnn: latest.sdnn || 0,   // SDNN not calculated in pc_ble
        status,
        src: "ble",
      };
      const tip = `VT Brake — BPM ${latest.bpm} | RMSSD ${latest.rmssd.toFixed(1)} ms`;
      setIcon(status, tip);
    },
    // onPhase
    (phase) => {
      latest.src = phase;
      setIcon("warn", `VT Brake — ${phase}…`);
    }
  );

  // Optional status HTTP
  startStatusServer();

  app.dock && app.dock.hide && app.dock.hide();
});

app.on("window-all-closed", (e) => e.preventDefault());
