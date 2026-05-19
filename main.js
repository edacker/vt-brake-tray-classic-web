document.querySelector("#app").innerHTML = `
  <main id="mainPanel" style="font-family: Arial; padding: 40px; min-height: 100vh; color: white;">
    <h1>Stuck Flow Meter</h1>

    <p>Status: <strong id="status">Ready</strong></p>
    <p>Workflow: <strong id="workflow">Tap Connect</strong></p>
    <p>Device: <strong id="deviceName">--</strong></p>
    <p>Heart Rate: <strong id="heartRate">--</strong> bpm</p>
    <p>RMSSD: <strong id="rmssd">--</strong> ms</p>
    <p>State: <strong id="state">Disconnected</strong></p>

    <button id="connectBtn">Connect Polar H10</button>
    <button id="disconnectBtn" disabled>Disconnect</button>
  </main>
`;

const statusEl = document.querySelector("#status");
const workflowEl = document.querySelector("#workflow");
const deviceNameEl = document.querySelector("#deviceName");
const heartRateEl = document.querySelector("#heartRate");
const rmssdEl = document.querySelector("#rmssd");
const stateEl = document.querySelector("#state");
const connectBtn = document.querySelector("#connectBtn");
const disconnectBtn = document.querySelector("#disconnectBtn");

const STATE_INTERVAL_SECONDS = 5;
const RMSSD_FLOW_THRESHOLD = 30.0;

let device = null;
let characteristic = null;
let rrBuffer = [];
let stateTimer = null;

setScreenColor("disconnected");

connectBtn.addEventListener("click", connectPolar);
disconnectBtn.addEventListener("click", disconnectPolar);

async function connectPolar() {
  try {
    statusEl.textContent = "Scanning...";
    workflowEl.textContent = "Searching for Polar H10";

    device = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: "Polar" }],
      optionalServices: ["heart_rate"]
    });

    deviceNameEl.textContent = device.name || "Unknown Polar Device";
    statusEl.textContent = "Connecting...";
    workflowEl.textContent = `Found ${device.name || "Polar"}`;

    device.addEventListener("gattserverdisconnected", handleDisconnect);

    const server = await device.gatt.connect();

    statusEl.textContent = "Discovering Services";
    workflowEl.textContent = "Connected";

    const service = await server.getPrimaryService("heart_rate");
    characteristic = await service.getCharacteristic("heart_rate_measurement");

    characteristic.addEventListener(
      "characteristicvaluechanged",
      handleHeartRateMeasurement
    );

    await characteristic.startNotifications();

    statusEl.textContent = "Receiving Data";
    workflowEl.textContent = "Collecting RR intervals";
    stateEl.textContent = "Connected";

    connectBtn.disabled = true;
    disconnectBtn.disabled = false;

    rrBuffer = [];
    startStateTimer();

  } catch (error) {
    statusEl.textContent = "Error";
    workflowEl.textContent = error.message;
  }
}

function disconnectPolar() {
  if (stateTimer) {
    clearInterval(stateTimer);
    stateTimer = null;
  }

  if (device && device.gatt.connected) {
    device.gatt.disconnect();
  }

  handleDisconnect();
}

function handleDisconnect() {
  rrBuffer = [];

  statusEl.textContent = "Disconnected";
  workflowEl.textContent = "Tap Connect";
  stateEl.textContent = "Disconnected";
  heartRateEl.textContent = "--";
  rmssdEl.textContent = "--";
  deviceNameEl.textContent = "--";

  connectBtn.disabled = false;
  disconnectBtn.disabled = true;

  setScreenColor("disconnected");
}

function startStateTimer() {
  if (stateTimer) clearInterval(stateTimer);

  stateTimer = setInterval(() => {
    computeScreenStateFromRR();
  }, STATE_INTERVAL_SECONDS * 1000);
}

function computeScreenStateFromRR() {
  if (rrBuffer.length < 3) {
    workflowEl.textContent = "Waiting for RR intervals";
    return;
  }

  const rmssd = calculateRMSSD(rrBuffer);
  const newState = rmssd >= RMSSD_FLOW_THRESHOLD ? "Flow" : "Stuck";

  rmssdEl.textContent = rmssd.toFixed(1);
  stateEl.textContent = newState;
  workflowEl.textContent = "";

  setScreenColor(newState.toLowerCase());

  rrBuffer = [];
}

function calculateRMSSD(rr) {
  if (rr.length < 2) return 0;

  let sumSquares = 0;

  for (let i = 1; i < rr.length; i++) {
    const diff = rr[i] - rr[i - 1];
    sumSquares += diff * diff;
  }

  return Math.sqrt(sumSquares / (rr.length - 1));
}

function handleHeartRateMeasurement(event) {
  const data = event.target.value;
  const parsed = parseHeartRateMeasurement(data);

  if (parsed.heartRate !== null) {
    heartRateEl.textContent = parsed.heartRate;
  }

  if (parsed.rrIntervals.length > 0) {
    rrBuffer.push(...parsed.rrIntervals);
    statusEl.textContent = "Receiving Data";
    workflowEl.textContent = `RR intervals received: ${rrBuffer.length}`;
  } else {
    workflowEl.textContent = "Heart rate received, waiting for RR intervals";
  }
}

function parseHeartRateMeasurement(data) {
  const flags = data.getUint8(0);

  const heartRateIsUInt16 = (flags & 0x01) !== 0;
  const energyPresent = (flags & 0x08) !== 0;
  const rrPresent = (flags & 0x10) !== 0;

  let index = 1;
  let heartRate = null;

  if (heartRateIsUInt16) {
    heartRate = data.getUint16(index, true);
    index += 2;
  } else {
    heartRate = data.getUint8(index);
    index += 1;
  }

  if (energyPresent) {
    index += 2;
  }

  const rrIntervals = [];

  if (rrPresent) {
    while (index + 1 < data.byteLength) {
      const rrRaw = data.getUint16(index, true);
      index += 2;

      const rrMs = (rrRaw / 1024.0) * 1000.0;
      rrIntervals.push(rrMs);
    }
  }

  return { heartRate, rrIntervals };
}

function setScreenColor(state) {
  if (state === "flow") {
    document.body.style.backgroundColor = "#0b8f2a";
  } else if (state === "stuck") {
    document.body.style.backgroundColor = "#b00020";
  } else {
    document.body.style.backgroundColor = "#555555";
  }

  document.body.style.color = "white";
}