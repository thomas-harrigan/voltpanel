import {
  BLE_LAYOUTS,
  INIT,
  TRIP_HOLD_MS,
  adapterLine,
  connectFace,
  clearAccepted,
  clearedTrip,
  economy,
  attachRelease,
  holdCommands,
  forceOnCommands,
  releaseCommands,
  holdRefused,
  kilowatts,
  quietPlan,
  milesPerHour,
  onHoldRefused,
  packLine,
  parseDtcResponse,
  parseReply,
  replySilent,
  stepDrive,
  noteVoltFuel,
  promptAfterTimeout,
  takePrompt,
  tripRecord,
  tripStep,
  writePlan,
  holdGate,
  electricBlocked,
  emptyFloor,
  emptyStart,
  floorAssist,
  floorWhy,
  stepAccel,
  emptyAccel,
  startAssist,
  floorCommandsEngine,
  floorFace,
  linkCommand,
  reconnectPlan,
  unusedPack,
  pollTick,
  commitWrite,
  freshCharge,
  FLOOR_PCT,
} from "./protocol.js?v=70";
import { GAUGES, SHOTS, arcPath, dash, formatMiles, formatReading, outputGeometry, rpmColors, zoneColors } from "./gauges.js?v=8";

const $ = (id) => document.getElementById(id);
const adapterEl = $("adapter");
const connectBtn = $("connect");
const sheet = $("sheet");

const state = {
  voltage: null,
  current: null,
  kw: null,
  rpm: null,
  speedKmh: null,
  fuelLph: null,
  fuelKnown: false,
  mafGs: null,
  mafKnown: false,
  soc: null,
  live: false,
};

let drive = {
  mode: "off",
  boost: false,
  phase: "battery",
  soc: null,
  lockUntil: null,
  previousPlan: "none",
  sustain: false,
};
let shotMode = false;
let device = null;
let writeChar = null;
let notifyChar = null;
let buffer = "";
let discardNext = false;
let askFuel = true;
let askPedal = true;
let floor = emptyFloor();
let floorMark = null;
let accel = emptyAccel();
let startRun = emptyStart();
let lastTripEngine = false;
let waiters = [];
let queue = [];
let busy = false;
let header = "";
let lastHold = 0;
let asserted = false;
let busKind = "none";
let forceOnRejected = false;
let lastOn = 0;
let proofRpm = null;
let previousRpm = null;
let rpmMisses = 0;
let holdPoll = false;
let trip = clearedTrip();
let lastTripAt = 0;
let lastTripMph = null;
let lastTripRpm = null;
let codesGen = 0;
let codesChain = Promise.resolve();
let clearArmed = false;
let clearing = false;
let holding = false;
let holdTimer = 0;
let holdPointer = null;
const poll = [
  ["7DF", "01 0C", "rpm"],
  ["7DF", "01 0D", "speed"],
  ["7DF", "01 49", "pedal"],
  ["7DF", "01 5E", "fuel"],
  ["7E0", "01 10", "maf"],
  ["7DF", "01 5B", "soc"],
  ["7E1", "22 2429", "voltage"],
  ["7E1", "22 2414", "current"],
];
let pollIndex = 0;
let promptSeen = false;
let noReply = false;
let probing = false;
let linkGen = 0;
let writeMethods = ["writeValueWithResponse", "writeValueWithoutResponse"];
let writeMethodIndex = 0;
let gattWatch = null;
let gattDevice = null;
let userGone = false;
let reconnecting = false;
let retryCount = 0;
let retryTimer = 0;
let retryGen = 0;
let radioOn = null;
let statusError = "";
let wakeLock = null;
let socWindow = [];
let linkReadyAt = 0;
let packLatched = false;
let handedBack = false;
let lettingGo = false;
let stayReported = null;
let audioCtx = null;
let audioOsc = null;
let audioGain = null;
let audioArmed = false;

function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

function floorShowing() {
  return !shotMode && (packLatched || (floor.active && floorCommandsEngine(drive.boost, drive.soc)));
}

// Battery is the only mode that puts an engine-off hold on the bus, and the only
// selected mode here. Engine Mode holds the engine on through the wire gate, which
// is a different path, and Cycle is gone.
function modeSelected() {
  return drive.mode === "electric";
}

function chargeStable() {
  if (socWindow.length < 2) return false;
  return Math.abs(socWindow[socWindow.length - 2] - socWindow[socWindow.length - 1]) <= 2;
}

function noteCharge(soc) {
  if (typeof soc !== "number" || !Number.isFinite(soc)) return;
  socWindow.push(soc);
  if (socWindow.length > 2) socWindow.shift();
}

function resetLinkGate() {
  socWindow = [];
  linkReadyAt = 0;
  packLatched = false;
  handedBack = false;
  // A refusal is about one link. A new link gets a new chance at the engine-on frame.
  forceOnRejected = false;
}

// Battery needs a pack at 41% or above and Battery Reserve a charge above 16%. A button greys out
// while the pack is too low to start it, and a greyed button sends nothing.
function setModeBlocked(btn, blocked) {
  if (blocked) btn.setAttribute("aria-disabled", "true");
  else btn.removeAttribute("aria-disabled");
}

function paintModes() {
  const face = floorFace(drive.mode, drive.phase, floorShowing());
  const batteryOn = face.electric;
  const batteryBtn = $("electric");
  batteryBtn.classList.toggle("on", batteryOn);
  batteryBtn.setAttribute("aria-pressed", batteryOn ? "true" : "false");
  setModeBlocked(batteryBtn, electricBlocked({ soc: state.soc, boost: false }));
  const boostBtn = $("boost");
  boostBtn.classList.toggle("on", !!drive.boost);
  boostBtn.setAttribute("aria-pressed", drive.boost ? "true" : "false");
  setModeBlocked(boostBtn, electricBlocked({ soc: state.soc, boost: true }));
  // Engine Mode is never greyed: the engine holds at every charge level.
  const engineBtn = $("engine");
  const engineOn = drive.mode === "engine";
  engineBtn.classList.toggle("on", engineOn);
  engineBtn.setAttribute("aria-pressed", engineOn ? "true" : "false");
}

function bindDepression(btn) {
  let pointerId = null;
  const clear = () => {
    pointerId = null;
    btn.classList.remove("pressed");
  };
  const inside = (event) => {
    const box = btn.getBoundingClientRect();
    return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
  };
  btn.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    pointerId = event.pointerId;
    btn.classList.add("pressed");
  });
  btn.addEventListener("pointermove", (event) => {
    if (pointerId !== event.pointerId) return;
    if (!inside(event)) clear();
  });
  const end = (event) => {
    if (pointerId !== event.pointerId) return;
    clear();
  };
  btn.addEventListener("pointerup", end);
  btn.addEventListener("pointercancel", end);
  btn.addEventListener("pointerleave", end);
}

function paintGauge(key, value) {
  const spec = GAUGES[key];
  const shown = spec.decimals === 1 && Number.isFinite(value) ? Math.round(value * 10) / 10 : value;
  const next = dash(shown, spec.min, spec.max);
  const fill = $("fill-" + key);
  fill.style.strokeLinecap = next.startsWith("0.00") ? "butt" : "round";
  if (fill.getAttribute("stroke-dasharray") !== next) fill.setAttribute("stroke-dasharray", next);
  const colorSpec = key === "economy" ? { ...spec, max: 40 } : spec;
  const [a, b] = spec.solid ? [spec.solid, spec.solid] : (key === "rpm" ? rpmColors(value) : zoneColors(value, colorSpec));
  const stop0 = $("stop0-" + key);
  const stop1 = $("stop1-" + key);
  if (stop0 && stop0.getAttribute("stop-color") !== a) stop0.setAttribute("stop-color", a);
  if (stop1 && stop1.getAttribute("stop-color") !== b) stop1.setAttribute("stop-color", b);
  setText($("num-" + key), spec.decimals === 1 ? formatMiles(value) : formatReading(value));
}

function paintOutput(kw) {
  const view = outputGeometry(kw);
  const fill = $("fill-output");
  fill.style.strokeLinecap = view.cap;
  if (fill.getAttribute("stroke-dasharray") !== view.dasharray) fill.setAttribute("stroke-dasharray", view.dasharray);
  if (fill.getAttribute("stroke-dashoffset") !== view.dashoffset) fill.setAttribute("stroke-dashoffset", view.dashoffset);
  const [a, b] = view.colors;
  const stop0 = $("stop0-output");
  const stop1 = $("stop1-output");
  if (stop0 && stop0.getAttribute("stop-color") !== a) stop0.setAttribute("stop-color", a);
  if (stop1 && stop1.getAttribute("stop-color") !== b) stop1.setAttribute("stop-color", b);
  setText($("num-output"), view.text);
}

function paintEconomy(result) {
  setText($("label-economy"), "MPG");
  setText($("unit-economy"), "mpg");
  paintGauge("economy", result.value);
}

function paintMiles() {
  paintGauge("electric", trip.electricMiles);
  paintGauge("trip", trip.miles);
}

function paintLive() {
  try {
    paintGauge("battery", state.soc);
    paintOutput(state.kw);
    paintMiles();
    paintGauge("rpm", state.rpm);
    paintEconomy(economy(state));
    paintModes();
    paintFloor();
  } catch {
    /* the poll keeps running; the next reply repaints */
  }
}

// The floor diagnostic reads the last speed sample the curve actually saw, so the
// numbers on the sheet are the numbers that decided whether the engine went on.
function floorPedalText(why) {
  if (!why || why.pedalPct == null) return "no reading";
  return `${Math.round(why.pedalPct)}% of ${FLOOR_PCT}%`;
}

function floorSpeedText(why) {
  if (!why || why.mph == null) return "—";
  if (why.expectedMph == null) return `${Math.round(why.mph)} mph`;
  return `${Math.round(why.mph)} of ${Math.round(why.expectedMph)} mph`;
}

function paintFloor() {
  const why = floorMark;
  setText($("floor-why"), why ? why.label : "Waiting for speed");
  setText($("floor-pedal"), floorPedalText(why));
  setText($("floor-speed"), floorSpeedText(why));
  setText($("floor-reserve"), drive.boost ? (drive.soc == null ? "On" : `On at ${Math.round(drive.soc)}%`) : "Off");
}

function applyShot(shot) {
  shotMode = true;
  drive = {
    mode: shot.mode,
    boost: !!shot.boost,
    phase: shot.phase === "engine" ? "engine" : "battery",
    soc: shot.soc,
    lockUntil: shot.lockUntil == null ? null : shot.lockUntil,
    previousPlan: shot.mode === "electric" ? "force-off" : "none",
    sustain: false,
  };
  state.soc = shot.soc;
  state.kw = shot.kw;
  state.rpm = shot.rpm;
  paintGauge("battery", shot.soc);
  paintOutput(shot.kw);
  paintGauge("rpm", shot.rpm);
  setText($("label-economy"), "MPG");
  setText($("unit-economy"), "mpg");
  paintGauge("economy", shot.mpg);
  paintMiles();
  paintModes();
}

function loadDrive() {
  try {
    localStorage.removeItem("voltpanel.mode");
    localStorage.removeItem("voltpanel.boost");
    localStorage.removeItem("voltpanel.phase");
    localStorage.removeItem("voltpanel.sustain");
    localStorage.removeItem("voltpanel.lockUntil");
    localStorage.removeItem("voltpanel.electric");
  } catch {
    /* private mode */
  }
  return {
    mode: "off",
    boost: false,
    phase: "battery",
    soc: null,
    lockUntil: null,
    previousPlan: "none",
    sustain: false,
  };
}

function loadTrip() {
  try {
    const raw = localStorage.getItem("voltpanel.trip");
    trip = tripRecord(raw ? JSON.parse(raw) : null);
  } catch {
    trip = clearedTrip();
  }
}

function saveTrip() {
  if (shotMode) return;
  try {
    localStorage.setItem("voltpanel.trip", JSON.stringify(tripRecord(trip)));
  } catch {
    /* private mode */
  }
}

function noteTripSample() {
  if (shotMode) return;
  const now = Date.now();
  const mph = milesPerHour(state.speedKmh);
  if (lastTripAt) {
    const next = tripStep(trip, {
      mph: lastTripMph,
      rpm: lastTripRpm,
      dt: (now - lastTripAt) / 1000,
      engine: floorShowing() || lastTripEngine,
    });
    const changed = next.miles !== trip.miles || next.electricMiles !== trip.electricMiles;
    trip = next;
    if (changed) saveTrip();
  }
  lastTripAt = now;
  lastTripMph = mph;
  lastTripRpm = Number.isFinite(state.rpm) ? state.rpm : null;
  lastTripEngine = floorShowing();
}

function linked() {
  return !shotMode && !!(writeChar && promptSeen);
}

function dropBus(tag) {
  if (!queue.some((job) => job.tag === tag)) return;
  queue = queue.filter((job) => job.tag !== tag);
}

// Whatever the app put on the bus, it takes back. With no mode selected the car runs on
// its own computer, so a hold or a force-on left asserted is an override the driver never
// asked for: one release, then silence. A selected mode keeps its own hold and is never
// released here, which is what keeps the release off the Battery Mode hold.
function finalPlan(fallback) {
  const quiet = quietPlan({
    mode: drive.mode,
    phase: drive.phase,
    boost: drive.boost,
    soc: drive.soc,
    lockUntil: drive.lockUntil,
    forceOnOk: !forceOnRejected,
  });
  if (quiet !== "none") return quiet;
  if (fallback === "release") return "release";
  if (modeSelected()) return fallback;
  if (fallback !== "force-off" && fallback !== "force-on" && releaseNeeded(drive)) return "release";
  return fallback;
}

function keptPlan() {
  if (drive.previousPlan === "force-off") return "force-off";
  if (drive.previousPlan === "force-on") return "force-on";
  return "none";
}

function syncFloor(event) {
  if (event && event.type === "speed") {
    floorMark = floorWhy(floor, Object.assign({}, event, { boost: drive.boost, soc: drive.soc }));
  }
  const stepped = floorAssist(floor, event);
  floor = stepped.state;
  return stepped.plan;
}

// The floored curve never puts the engine-on frame on the bus. While the pedal is at or
// above 70% behind the 0-65 curve, Battery Mode lets go: one release, then no mode, and
// the car accelerates on its own. Ten seconds after the pedal comes off the floor, and
// only above the 40% floor, Battery Mode comes back and holds the engine off again.
// The curve belongs to Battery Mode: it never arms under Engine Mode, whose hold keeps
// the engine on whatever the pedal does.
function stepAccelRun(now) {
  const canRun = floorCommandsEngine(drive.boost, state.soc);
  const stepped = stepAccel(accel, {
    now,
    pedalPct: floor.pedalKnown === true ? floor.pedalPct : null,
    mph: milesPerHour(state.speedKmh),
    soc: state.soc,
    spent: drive.spent === true,
    armed: floor.active === true && canRun && drive.spent !== true && drive.mode !== "engine",
    canRun,
  });
  accel = stepped.state;
  if (stepped.plan === "release") {
    drive.mode = "off";
    drive.phase = "battery";
    if (releaseNeeded(drive)) enact("release", false, false);
    drive.previousPlan = "none";
    paintModes();
    return true;
  }
  if (stepped.plan === "battery") {
    // Flooring is done and ten seconds have passed above the floor. Battery Mode comes
    // back and holds the engine off again.
    drive.mode = "electric";
    drive.phase = "battery";
    drive.previousPlan = "none";
    paintModes();
    return true;
  }
  return false;
}

function quietOn() {
  dropBus("on");
  dropBus("hold");
  if (!queue.some((job) => job.tag === "release")) dropBus("release");
  busKind = "none";
}

function driveEnact(plan, stopHold) {
  // The release flush owns the bus. A late reply must not re-assert over it.
  if (lettingGo) return;
  packLatched = unusedPack(packLatched, {
    soc: state.soc,
    rpm: state.rpm,
    current: state.current,
  });
  const now = Date.now();
  const started = startAssist(startRun, { rpm: proofRpm, previousRpm, now });
  startRun = started.state;
  const command = linkCommand({
    mode: drive.mode,
    phase: drive.phase,
    plan,
    boost: drive.boost === true,
    latched: packLatched,
    starting: started.plan === "force-on",
    ran: startRun.ran === true,
    rpm: proofRpm,
    previousRpm,
    samples: socWindow,
    ageMs: linkReadyAt ? now - linkReadyAt : 0,
  });
  if (command === "none") {
    // No frame goes out here. Battery Mode re-evaluates on every poll, and a release
    // on this path interleaves with the engine-off hold.
    quietOn();
    return;
  }
  if (command === "force-on" && plan !== "force-on") {
    enact("force-on", true, stopHold);
    return;
  }
  if (command === "force-on" || command === "force-off" || command === "release") {
    enact(command, false, stopHold);
    return;
  }
  enact(plan, false, stopHold);
}

function considerOn(forceNow) {
  if (!linked()) return;
  // The car turned the engine-on frame down on this link. The app never retries a
  // command the car has refused, so the Engine Mode hold stays quiet until a new link.
  if (forceOnRejected) return;
  const now = Date.now();
  if (!forceNow && now - lastOn < 2000) return;
  dropBus("hold");
  dropBus("release");
  busKind = "on";
  handedBack = false;
  if (queue.some((item) => item.tag === "on")) return;
  lastOn = now;
  drive.previousPlan = "force-on";
  asserted = false;
  for (const cmd of forceOnCommands().commands) enqueue(cmd, cmd.startsWith("ATSH") ? "hdr" : "on");
}

function considerHold(forceNow, stopHold) {
  if (!linked()) return;
  const floored = floor.pedalKnown === true && typeof floor.pedalPct === "number" && floor.pedalPct >= FLOOR_PCT;
  if (floored) {
    if (busKind === "off") {
      dropBus("hold");
      busKind = "none";
    }
    return;
  }
  const gate = holdGate(previousRpm, proofRpm);
  if (gate === "release") return;
  if (gate !== "hold") return;
  if (proofRpm === 0 && stopHold !== true) return;
  const now = Date.now();
  if (!forceNow && now - lastHold < 2000) return;
  dropBus("on");
  dropBus("release");
  busKind = "off";
  handedBack = false;
  if (queue.some((job) => job.tag === "hold")) return;
  lastHold = now;
  drive.previousPlan = "force-off";
  asserted = true;
  for (const cmd of holdCommands().commands) enqueue(cmd, cmd.startsWith("ATSH") ? "hdr" : "hold");
}

// One release frame, then silence. The app never leaves a forced state sitting on the
// bus: the HPCM gets control back now, instead of waiting out the diagnostic session
// timeout or a restart of the car. A second handBack is a no-op until a new hold or
// force-on is asserted again: the release must go out once per asserted override,
// not once per poll.
function handBack() {
  dropBus("on");
  dropBus("hold");
  asserted = false;
  busKind = "none";
  if (handedBack) return;
  handedBack = true;
  drive.previousPlan = "none";
  if (!linked()) return;
  if (queue.some((job) => job.tag === "release")) return;
  for (const cmd of releaseCommands()) enqueue(cmd, cmd.startsWith("ATSH") ? "hdr" : "release");
}

function enact(plan, fromFloor, stopHold) {
  if (plan === "force-on") {
    if (fromFloor) considerOn(true);
    else considerOn(busKind !== "on");
    return;
  }
  if (plan === "force-off") {
    considerHold(busKind !== "off", stopHold);
    return;
  }
  if (plan === "release") {
    handBack();
  }
}

function applyDrive(event) {
  drive.soc = state.soc;
  const result = stepDrive(drive, event);
  drive = result.state;
  driveEnact(finalPlan(result.plan), event.type !== "soc");
  paintModes();
}

function pressMode(type) {
  const btn = $(type);
  if (btn && btn.getAttribute("aria-disabled") === "true") return;
  press(type);
}

function press(type) {
  syncFloor({ type: "cancel", now: Date.now() });
  // A button press ends any accel run the curve had going, so the curve cannot
  // rewrite the mode that was just pressed.
  accel = emptyAccel();
  drive.soc = state.soc;
  applyDrive({ type });
  paintLive();
}

function bluetoothMissing() {
  return typeof navigator === "undefined" || !navigator.bluetooth;
}

function paintConnect(row) {
  const face = connectFace(row);
  const node = connectBtn.querySelector(".face");
  if (node && node.textContent !== face.label) node.textContent = face.label;
  connectBtn.classList.toggle("on", face.lit);
  connectBtn.setAttribute("aria-pressed", face.lit ? "true" : "false");
  connectBtn.setAttribute("aria-label", face.lit ? "Connected" : "Connect");
}

function paintAdapter() {
  if (bluetoothMissing()) {
    setText(adapterEl, "No Bluetooth");
    paintConnect({ connected: false });
    syncAudio();
    reportSession();
    return;
  }
  const connected = !!(device && device.gatt && device.gatt.connected);
  const text = adapterLine({
    hasBluetooth: true,
    availability: radioOn,
    errorName: statusError,
    reconnecting,
    connected,
    noReply: connected && noReply,
    name: device ? (device.name || "Adapter") : "",
  });
  setText(adapterEl, text);
  paintConnect({
    connected,
    reconnecting,
    noReply: connected && noReply,
    name: device ? (device.name || "Adapter") : "",
  });
  syncAudio();
  reportSession();
}

function sessionUp() {
  return !userGone && (reconnecting || !!(device && device.gatt && device.gatt.connected));
}

function clearRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = 0;
}

async function readRadio() {
  if (bluetoothMissing() || typeof navigator.bluetooth.getAvailability !== "function") return null;
  try {
    return await navigator.bluetooth.getAvailability();
  } catch {
    return null;
  }
}

async function holdWake() {
  const locks = typeof navigator !== "undefined" ? navigator.wakeLock : null;
  if (!locks || typeof locks.request !== "function") return;
  try {
    if (wakeLock) return;
    const sentinel = await locks.request("screen");
    wakeLock = sentinel;
    sentinel.addEventListener("release", () => {
      if (wakeLock === sentinel) wakeLock = null;
    });
  } catch {
    /* the gauges still run */
  }
}

async function releaseWake() {
  const sentinel = wakeLock;
  wakeLock = null;
  if (!sentinel) return;
  try { await sentinel.release(); } catch { /* already released */ }
}

async function noteConnectError(err) {
  if (noReply && device && device.gatt && device.gatt.connected) {
    reconnecting = false;
    paintAdapter();
    return;
  }
  radioOn = await readRadio();
  statusError = (err && err.name) || "";
  reconnecting = false;
  paintAdapter();
  if (!sessionUp()) releaseWake();
}

function clearProof() {
  proofRpm = null;
  previousRpm = null;
  rpmMisses = 0;
  startRun = emptyStart();
}

function onLinkDrop(next) {
  if (device !== next) return;
  // A user disconnect (letGo/disconnect) already set userGone before the GATT
  // event fires, so only an unexpected drop reaches here with userGone false.
  const user = userGone;
  clearProof();
  resetLinkGate();
  linkGen += 1;
  clearQueue();
  probing = false;
  if (notifyChar) notifyChar.removeEventListener("characteristicvaluechanged", onNotify);
  writeChar = null;
  notifyChar = null;
  asserted = false;
  busKind = "none";
  floor = emptyFloor();
  floorMark = null;
  accel = emptyAccel();
  askPedal = true;
  lastTripEngine = false;
  promptSeen = false;
  noReply = false;
  buffer = "";
  discardNext = false;
  dropWaiters();
  if (user) {
    userGone = true;
    retryGen += 1;
    clearRetry();
    reconnecting = false;
    retryCount = 0;
    statusError = "";
    releaseWake();
    stopSilentAudio();
    paintAdapter();
    return;
  }
  scheduleRetry(next);
}

// An unexpected drop keeps the link alive: re-attach to the same adapter on the
// reconnectPlan waits (500, 1000, 2000 ms), capped, instead of leaving the page
// Not Connected until a fresh picker tap. userGone stays false so a tap or a
// radio-off still cancels the retry, and attach() re-opens the session from
// scratch, so no hold or release is re-asserted over the new link.
function scheduleRetry(next) {
  const plan = reconnectPlan({ attempts: retryCount });
  if (!plan.retry) {
    userGone = true;
    retryGen += 1;
    clearRetry();
    reconnecting = false;
    retryCount = 0;
    statusError = "";
    releaseWake();
    stopSilentAudio();
    paintAdapter();
    return;
  }
  userGone = false;
  reconnecting = true;
  retryCount += 1;
  const mine = ++retryGen;
  paintAdapter();
  retryTimer = setTimeout(() => {
    if (mine !== retryGen || userGone || reconnecting === false) return;
    retryTimer = 0;
    attach(next).catch((err) => {
      if (mine !== retryGen || userGone) return;
      noteConnectError(err).then(() => {
        if (mine !== retryGen || userGone) return;
        if (device && device.gatt && device.gatt.connected) {
          reconnecting = false;
          retryCount = 0;
          paintAdapter();
          return;
        }
        scheduleRetry(next);
      });
    });
  }, plan.wait);
}

// The GATT is up but no prompt answered: re-probe the live link instead of
// throwing and leaving the page connected-but-silent. The probe walks both
// write methods, so a late notify or a slow adapter still opens the session.
function scheduleProbe(next) {
  const plan = reconnectPlan({ attempts: retryCount });
  if (!plan.retry) {
    userGone = true;
    retryGen += 1;
    clearRetry();
    reconnecting = false;
    retryCount = 0;
    statusError = "";
    releaseWake();
    stopSilentAudio();
    paintAdapter();
    return;
  }
  userGone = false;
  reconnecting = true;
  retryCount += 1;
  const mine = ++retryGen;
  paintAdapter();
  retryTimer = setTimeout(async () => {
    if (mine !== retryGen || userGone || device !== next) return;
    retryTimer = 0;
    const ready = await openSession();
    if (mine !== retryGen || userGone || device !== next) return;
    if (ready) {
      reconnecting = false;
      retryCount = 0;
      statusError = "";
      paintAdapter();
      for (const cmd of INIT) enqueue(cmd, "init");
      startPoll();
      return;
    }
    scheduleProbe(next);
  }, plan.wait);
}

function openSettings() {
  paintAdapter();
  sheet.hidden = false;
}

function closeSettings() {
  sheet.hidden = true;
}

function enqueue(cmd, tag, timeout) {
  queue.push({ cmd, tag, timeout: timeout || (cmd === "ATZ" ? 2500 : 1200) });
  pump();
}

function enqueuePid(head, cmd, tag) {
  queue.push({ cmd, tag, head, timeout: 1200 });
  pump();
}

function queueNextRead() {
  if (holdPoll || !writeChar || queue.length) return;
  const floored = floor.pedalKnown === true && typeof floor.pedalPct === "number" && floor.pedalPct >= FLOOR_PCT;
  const step = pollTick(poll, pollIndex, { floored, askFuel, askPedal });
  pollIndex = step.index;
  for (const job of step.jobs) queue.push({ cmd: job[1], tag: job[2], head: job[0], timeout: 1200 });
}

async function pump() {
  if (busy || probing || !queue.length || !writeChar) return;
  busy = true;
  const job = queue.shift();
  let text = "";
  let timedOut = false;
  try {
    const turn = commitWrite(header, job);
    for (let i = 0; i < turn.commands.length; i += 1) {
      const cmd = turn.commands[i];
      const last = i === turn.commands.length - 1;
      const reply = await transact(cmd, last ? job.timeout : 800);
      if (cmd.startsWith("ATSH ") && String(reply).includes(">")) header = cmd.slice(5).trim();
      if (!last && !String(reply).includes(">")) throw new Error("header");
      if (last) text = reply;
    }
  } catch {
    text = "";
    timedOut = true;
  }
  try {
    onReply(job, text, timedOut);
  } finally {
    busy = false;
  }
  if (probing || !writeChar) return;
  if (!queue.length) queueNextRead();
  if (queue.length) setTimeout(pump, 0);
  else setTimeout(startPoll, 200);
}

function clearQueue() {
  const pending = queue.splice(0);
  for (const job of pending) {
    if (typeof job.resolve === "function") job.resolve("");
  }
}

function dropWaiters() {
  const pending = waiters.splice(0);
  for (const waiter of pending) waiter("");
}

function drainBuffer() {
  let step = takePrompt(discardNext, buffer);
  while (step.ready) {
    buffer = step.rest;
    discardNext = step.discardNext;
    if (step.text) {
      const waiter = waiters.shift();
      if (waiter) waiter(step.text);
      return;
    }
    step = takePrompt(discardNext, buffer);
  }
}

async function settlePrompt() {
  if (!discardNext) return;
  const started = Date.now();
  while (discardNext && Date.now() - started < 150) {
    drainBuffer();
    if (!discardNext) return;
    await wait(20);
  }
  drainBuffer();
}

async function transact(cmd, timeout) {
  await settlePrompt();
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (text, err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      waiters = waiters.filter((w) => w !== finish);
      if (err) reject(err);
      else resolve(text);
    };
    const timer = setTimeout(() => {
      discardNext = promptAfterTimeout(true);
      finish("", new Error("timeout"));
    }, timeout);
    waiters.push(finish);
    writeChunks(cmd).catch(() => finish(""));
  });
}

async function writeChunks(cmd) {
  const method = writeMethods[writeMethodIndex] || "writeValueWithResponse";
  const encoder = new TextEncoder();
  for (const chunk of packLine(cmd)) {
    await writeChar[method](encoder.encode(chunk));
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function probePrompt() {
  if (!discardNext) buffer = "";
  try {
    const text = await transact("ATZ", 2500);
    return typeof text === "string" && text.includes(">");
  } catch {
    return false;
  }
}

async function openSession() {
  const mine = linkGen;
  promptSeen = false;
  noReply = false;
  writeMethods = writePlan(writeChar.properties || {});
  writeMethodIndex = 0;
  buffer = "";
  discardNext = false;
  askFuel = true;
  askPedal = true;
  floor = emptyFloor();
  floorMark = null;
  accel = emptyAccel();
  startRun = emptyStart();
  lastTripEngine = false;
  header = "";
  clearQueue();
  probing = true;
  // The listener goes on before startNotifications, and stays on across
  // both probe attempts, so a notify that lands mid-probe still drains.
  notifyChar.removeEventListener("characteristicvaluechanged", onNotify);
  notifyChar.addEventListener("characteristicvaluechanged", onNotify);
  // A bad startNotifications must not kill the session: the listener is
  // already on, and a notify that lands later still drains the buffer.
  try {
    await notifyChar.startNotifications();
  } catch {
    /* listener is on */
  } finally {
    probing = false;
  }
  await wait(400);
  if (mine !== linkGen || !writeChar) return false;
  // Probe with the current write method, then the other one. The first
  // method that answers a prompt proves out for the rest of the link.
  for (let attempt = 0; attempt < writeMethods.length; attempt += 1) {
    buffer = "";
    if (await probePrompt()) {
      promptSeen = true;
      noReply = false;
      paintAdapter();
      return true;
    }
    if (mine !== linkGen || !writeChar) return false;
    writeMethodIndex += 1;
    if (writeMethodIndex >= writeMethods.length) break;
  }
  buffer = "";
  noReply = true;
  promptSeen = false;
  clearQueue();
  paintAdapter();
  return false;
}

function onNotify(event) {
  const value = new TextDecoder().decode(event.target.value || new DataView(new ArrayBuffer(0)));
  buffer += value;
  drainBuffer();
}

function onReply(job, text, timedOut) {
  if (job.cmd === "ATZ") header = "";
  if (job.tag === "hold" && !timedOut && holdRefused(text)) {
    queue = onHoldRefused(queue, false).queue;
    if (modeSelected()) applyDrive({ type: "refuse" });
    else handBack();
    paintLive();
    paintAdapter();
    return;
  }
  if (job.tag === "on" && !timedOut && holdRefused(text)) {
    // The car turned the engine-on frame down. Stop asking and hand control back.
    // The app never retries a command the car has refused.
    forceOnRejected = true;
    queue = queue.filter((item) => item.tag !== "on");
    syncFloor({ type: "refused", now: Date.now() });
    handBack();
    paintLive();
    paintAdapter();
    return;
  }
  if (job.tag === "rpm" && timedOut && linked()) {
    rpmMisses += 1;
    if (rpmMisses >= 3 && modeSelected()) driveEnact(finalPlan(keptPlan()));
  }
  const parsed = timedOut ? {} : parseReply(text);
  if (parsed.rpm != null) state.rpm = parsed.rpm;
  if (job.tag === "rpm" && !timedOut && typeof parsed.rpm === "number" && Number.isFinite(parsed.rpm)) {
    rpmMisses = 0;
    previousRpm = proofRpm;
    proofRpm = parsed.rpm;
  }
  if (parsed.speedKmh != null) state.speedKmh = parsed.speedKmh;
  const nowMs = Date.now();
  if (job.tag === "pedal" && !timedOut && parsed.pedalPct != null) {
    syncFloor({ type: "pedal", pedalPct: parsed.pedalPct, now: nowMs });
  }
  if (job.tag === "speed" && !timedOut && parsed.speedKmh != null) {
    syncFloor({ type: "speed", speedKmh: parsed.speedKmh, now: nowMs });
  }
  syncFloor({ type: "tick", now: nowMs });
  stepAccelRun(nowMs);
  if (job.tag === "speed" && !timedOut && parsed.speedKmh != null) noteTripSample();
  if (job.tag === "fuel") {
    const next = noteVoltFuel({
      fuelLph: state.fuelLph,
      fuelKnown: state.fuelKnown,
      mafGs: state.mafGs,
      mafKnown: state.mafKnown,
      askFuel,
    }, text, !!timedOut);
    state.fuelLph = next.fuelLph == null ? null : next.fuelLph;
    state.fuelKnown = !!next.fuelKnown;
    state.mafGs = next.mafGs;
    state.mafKnown = !!next.mafKnown;
    askFuel = next.askFuel !== false;
  } else if (parsed.fuelLph != null) {
    state.fuelLph = parsed.fuelLph;
    state.fuelKnown = true;
  }
  if (parsed.mafGs != null) {
    state.mafGs = parsed.mafGs;
    state.mafKnown = true;
  } else if (job.tag === "maf" && !timedOut && replySilent(text)) {
    state.mafGs = null;
    state.mafKnown = false;
  }
  if (parsed.voltage != null) state.voltage = parsed.voltage;
  if (parsed.current != null) state.current = parsed.current;
  if (state.voltage != null && state.current != null) state.kw = kilowatts(state.voltage, state.current);
  if (parsed.rpm != null || parsed.voltage != null || parsed.speedKmh != null) state.live = true;
  if (freshCharge(parsed.soc)) {
    state.soc = parsed.soc;
    noteCharge(parsed.soc);
    applyDrive({ type: "soc", soc: state.soc });
  } else {
    driveEnact(finalPlan(keptPlan()), job.tag === "rpm" && !timedOut);
  }
  paintLive();
}

function startPoll() {
  if (holdPoll || probing || !writeChar) return;
  if (!queue.length) queueNextRead();
  if (!busy && queue.length) setTimeout(pump, 0);
  else if (busy) setTimeout(startPoll, 200);
}

async function attach(next) {
  const generation = linkGen;
  clearQueue();
  // Bluefy (iOS) fires gattserverdisconnected when gatt.connect() is called on
  // an already-connected device, which re-enters onLinkDrop and loops the retry.
  // A retry on a live GATT must re-open the session, not re-connect it.
  const server = next.gatt.connected ? next.gatt : await next.gatt.connect();
  if (generation !== linkGen) return;
  let write = null;
  let notify = null;
  for (const layout of BLE_LAYOUTS) {
    let service;
    try {
      service = await server.getPrimaryService(layout.service);
    } catch {
      continue;
    }
    const chars = await service.getCharacteristics();
    notify = chars.find((c) => c.uuid === layout.notify) || chars.find((c) => c.properties.notify || c.properties.indicate);
    write = chars.find((c) => c.uuid === layout.write) || chars.find((c) => c.properties.write || c.properties.writeWithoutResponse);
    if (write && notify) break;
    write = null;
    notify = null;
  }
  if (!write || !notify) throw new Error("layout");
  if (notifyChar && notifyChar !== notify) notifyChar.removeEventListener("characteristicvaluechanged", onNotify);
  device = next;
  writeChar = write;
  notifyChar = notify;
  bindGatt(next);
  try {
    localStorage.setItem("voltpanel.device", next.id);
  } catch {
    /* the session still runs */
  }
  paintAdapter();
  const ready = await openSession();
  if (generation !== linkGen || device !== next || userGone) return;
  if (!ready) {
    // The GATT is up but no prompt answered: keep the link and re-probe it
    // instead of throwing and leaving the page connected-but-silent.
    scheduleProbe(next);
    return;
  }
  reconnecting = false;
  retryCount = 0;
  statusError = "";
  paintAdapter();
  for (const cmd of INIT) enqueue(cmd, "init");
  startPoll();
  socWindow = [];
  linkReadyAt = Date.now();
  packLatched = false;
  handedBack = false;
  driveEnact(finalPlan(keptPlan()));
  if (!modeSelected() && !queue.some((job) => job.tag === "release")) {
    for (const cmd of attachRelease(drive)) enqueue(cmd, cmd.startsWith("ATSH") ? "hdr" : "release");
  }
  reportSession();
}

function bindGatt(next) {
  if (gattWatch && gattDevice) gattDevice.removeEventListener("gattserverdisconnected", gattWatch);
  gattDevice = next;
  gattWatch = () => onLinkDrop(next);
  next.addEventListener("gattserverdisconnected", gattWatch);
}

async function connectPicker() {
  const next = await navigator.bluetooth.requestDevice({
    filters: [{ namePrefix: "VEEPEAK" }, { namePrefix: "OBD" }],
    optionalServices: BLE_LAYOUTS.map((layout) => layout.service),
  });
  await attach(next);
}

// A page reload keeps the adapter linked. Re-attach to the live GATT instead of
// connecting again, so a refresh never drops the VEEPACK. No mode goes out: the
// drive starts empty and waits for a button.
async function resumeLive() {
  if (bluetoothMissing() || typeof navigator.bluetooth.getLiveDevice !== "function") return;
  let next = null;
  try {
    next = await navigator.bluetooth.getLiveDevice();
  } catch {
    return;
  }
  if (!next || userGone || device) return;
  try {
    await attach(next);
  } catch {
    /* the Connect button is the way back */
  }
}

// Disconnect always releases. A hold or a force-on left on the bus stays in the computer
// until the car is restarted, so the app hands control back before it drops the link: the
// queued reads make way, the release goes out, and the link comes down once those frames
// are written or two and a half seconds have passed.
async function letGo() {
  if (lettingGo) return;
  lettingGo = true;
  userGone = true;
  try {
    if (linked()) {
      clearQueue();
      handBack();
      const deadline = Date.now() + 2500;
      while ((busy || queue.some((job) => job.tag === "release")) && Date.now() < deadline) await wait(40);
    }
  } finally {
    lettingGo = false;
    disconnect();
  }
}

function disconnect() {
  userGone = true;
  retryGen += 1;
  clearRetry();
  reconnecting = false;
  retryCount = 0;
  statusError = "";
  linkGen += 1;
  clearQueue();
  probing = false;
  if (notifyChar) notifyChar.removeEventListener("characteristicvaluechanged", onNotify);
  if (device && device.gatt && device.gatt.connected) device.gatt.disconnect();
  writeChar = null;
  notifyChar = null;
  device = null;
  asserted = false;
  busKind = "none";
  forceOnRejected = false;
  floor = emptyFloor();
  floorMark = null;
  accel = emptyAccel();
  askPedal = true;
  lastTripEngine = false;
  clearProof();
  resetLinkGate();
  stayReported = null;
  stopSilentAudio();
  promptSeen = false;
  noReply = false;
  buffer = "";
  discardNext = false;
  dropWaiters();
  releaseWake();
  paintAdapter();
}

function scheduleCodes(mine, job) {
  holdPoll = true;
  codesChain = codesChain.then(async () => {
    if (mine !== codesGen) return;
    holdPoll = true;
    try {
      await job();
    } finally {
      if (mine === codesGen) {
        holdPoll = false;
        startPoll();
      }
    }
  }).catch(() => {
    if (mine === codesGen) {
      holdPoll = false;
      startPoll();
    }
  });
}

async function ask(cmd, timeout) {
  try {
    return await transact(cmd, timeout);
  } catch {
    return "";
  }
}

async function useHeader(head) {
  if (header === head) return true;
  const text = await ask("ATSH " + head, 800);
  if (!String(text).includes(">")) return false;
  header = head;
  return true;
}

async function whenIdle() {
  const start = Date.now();
  while ((busy || queue.length || probing) && Date.now() - start < 8000) {
    await wait(40);
  }
}

async function askCodes(mine) {
  const storedText = await ask("03", 2200);
  if (mine !== codesGen) return null;
  const pendingText = await ask("07", 2200);
  if (mine !== codesGen) return null;
  const permanentText = await ask("0A", 2200);
  if (mine !== codesGen) return null;
  return {
    stored: parseDtcResponse(storedText),
    pending: parseDtcResponse(pendingText),
    permanent: parseDtcResponse(permanentText),
  };
}

function paintCodes(result, refused) {
  const list = $("codes-list");
  list.replaceChildren();
  const stored = result && result.stored;
  const pending = result && result.pending;
  const permanent = result && result.permanent;
  const answered = !!result && (stored != null || pending != null || permanent != null);
  if (!answered) {
    setText($("codes-status"), refused ? "Not Cleared" : "No Answer");
    return;
  }
  const groups = [
    ["Stored", stored],
    ["Pending", pending],
    ["Permanent", permanent],
  ];
  let count = 0;
  for (const [title, codes] of groups) {
    if (!codes || !codes.length) continue;
    count += codes.length;
    const heading = document.createElement("h3");
    heading.textContent = title;
    list.append(heading);
    for (const code of codes) {
      const row = document.createElement("p");
      row.textContent = code;
      list.append(row);
    }
  }
  if (refused) setText($("codes-status"), "Not Cleared");
  else setText($("codes-status"), count ? "" : "No Codes");
}

async function readInto(mine, refused) {
  await whenIdle();
  if (mine !== codesGen) return;
  if (!linked()) {
    paintCodes(null, refused);
    return;
  }
  const ready = await useHeader("7DF");
  if (mine !== codesGen) return;
  if (!ready) {
    paintCodes(null, refused);
    return;
  }
  const result = await askCodes(mine);
  if (mine !== codesGen || !result) return;
  paintCodes(result, refused);
}

async function clearInto(mine) {
  await whenIdle();
  if (mine !== codesGen) return;
  if (!linked()) {
    paintCodes(null, true);
    return;
  }
  const ready = await useHeader("7DF");
  if (mine !== codesGen) return;
  if (!ready) {
    paintCodes(null, true);
    return;
  }
  const text = await ask("04", 2200);
  if (mine !== codesGen) return;
  await readInto(mine, !clearAccepted(text));
}

function openCodes() {
  clearArmed = false;
  clearing = false;
  $("clear-codes").classList.remove("armed");
  $("codes-list").replaceChildren();
  $("codes").hidden = false;
  const mine = ++codesGen;
  if (!linked()) {
    setText($("codes-status"), "No Answer");
    return;
  }
  setText($("codes-status"), "Reading");
  scheduleCodes(mine, () => readInto(mine, false));
}

function closeCodes() {
  codesGen += 1;
  clearArmed = false;
  clearing = false;
  $("clear-codes").classList.remove("armed");
  holdPoll = false;
  $("codes").hidden = true;
  paintLive();
  startPoll();
}

function onClearCodes() {
  if (!clearArmed) {
    clearArmed = true;
    $("clear-codes").classList.add("armed");
    return;
  }
  if (clearing) return;
  clearArmed = false;
  $("clear-codes").classList.remove("armed");
  clearing = true;
  const mine = ++codesGen;
  scheduleCodes(mine, async () => {
    try {
      await clearInto(mine);
    } finally {
      if (mine === codesGen) clearing = false;
    }
  });
}

function resetTrip() {
  trip = clearedTrip();
  lastTripAt = Date.now();
  saveTrip();
  paintMiles();
}

function bindReset() {
  const btn = $("trip-reset");
  const cancel = (event) => {
    if (!holding) return;
    if (event && event.pointerId != null && holdPointer != null && event.pointerId !== holdPointer) return;
    holding = false;
    clearTimeout(holdTimer);
    btn.classList.remove("holding");
  };
  btn.addEventListener("pointerdown", (event) => {
    if (holding) return;
    if (event.button != null && event.button !== 0) return;
    holding = true;
    holdPointer = event.pointerId;
    try { btn.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
    btn.classList.add("holding");
    holdTimer = setTimeout(() => {
      if (!holding) return;
      holding = false;
      btn.classList.remove("holding");
      resetTrip();
    }, TRIP_HOLD_MS);
    event.preventDefault();
  });
  btn.addEventListener("pointerup", cancel);
  btn.addEventListener("pointercancel", cancel);
  window.addEventListener("pointerup", cancel);
  window.addEventListener("pointercancel", cancel);
  btn.addEventListener("contextmenu", (event) => event.preventDefault());
}

function lockScale() {
  const stop = (event) => event.preventDefault();
  document.addEventListener("gesturestart", stop, { passive: false });
  document.addEventListener("gesturechange", stop, { passive: false });
  document.addEventListener("gestureend", stop, { passive: false });
  document.addEventListener("touchmove", (event) => {
    if (event.touches.length > 1) event.preventDefault();
  }, { passive: false });
}

function armAudio() {
  audioArmed = true;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  if (!audioCtx) audioCtx = new Ctx();
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
}

function startSilentAudio() {
  if (!audioArmed || !sessionUp() || document.visibilityState === "visible") return;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  if (!audioCtx) audioCtx = new Ctx();
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
  if (!audioOsc) {
    audioGain = audioCtx.createGain();
    audioGain.gain.value = 0;
    audioOsc = audioCtx.createOscillator();
    audioOsc.frequency.value = 1;
    audioOsc.connect(audioGain);
    audioGain.connect(audioCtx.destination);
    try { audioOsc.start(); } catch { /* already started */ }
  }
  if ("mediaSession" in navigator && typeof MediaMetadata === "function") {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: "Volt" });
      navigator.mediaSession.playbackState = "playing";
    } catch { /* no session */ }
  }
}

function stopSilentAudio() {
  if (audioOsc) {
    try { audioOsc.stop(); } catch { /* already stopped */ }
    try { audioOsc.disconnect(); } catch { /* already gone */ }
  }
  audioOsc = null;
  if (audioGain) {
    try { audioGain.disconnect(); } catch { /* already gone */ }
  }
  audioGain = null;
  if ("mediaSession" in navigator) {
    try {
      navigator.mediaSession.playbackState = "none";
      navigator.mediaSession.metadata = null;
    } catch { /* no session */ }
  }
}

function syncAudio() {
  if (document.visibilityState === "visible" || !sessionUp()) stopSilentAudio();
  else startSilentAudio();
}

function reportSession() {
  const up = sessionUp();
  if (stayReported === up) return;
  const bridge = typeof AndroidBLE === "undefined" ? null : AndroidBLE;
  if (!bridge || typeof bridge.session !== "function") return;
  try {
    bridge.session(up);
    stayReported = up;
  } catch {
    /* browser page */
  }
}

function boot() {
  drive = loadDrive();
  loadTrip();
  paintLive();
  paintAdapter();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").then((reg) => reg && reg.update()).catch(() => {});
  }
  $("open-settings").addEventListener("click", openSettings);
  $("close-settings").addEventListener("click", closeSettings);
  $("scrim").addEventListener("click", closeSettings);
  $("electric").addEventListener("click", () => pressMode("electric"));
  $("boost").addEventListener("click", () => pressMode("boost"));
  $("engine").addEventListener("click", () => pressMode("engine"));
  for (const key of ["electric", "boost", "engine"]) bindDepression($(key));
  $("diag").addEventListener("click", openCodes);
  $("diag").addEventListener("contextmenu", (event) => event.preventDefault());
  bindDepression($("diag"));
  $("codes-back").addEventListener("click", closeCodes);
  $("clear-codes").addEventListener("click", onClearCodes);
  bindReset();
  connectBtn.addEventListener("click", () => {
    if (lettingGo) return;
    if ((device && device.gatt && device.gatt.connected) || reconnecting) letGo();
    else if (!bluetoothMissing()) {
      userGone = false;
      statusError = "";
      retryCount = 0;
      armAudio();
      holdWake();
      connectPicker().then(() => {
        if (userGone || reconnecting) return;
        closeSettings();
        paintAdapter();
      }).catch((err) => noteConnectError(err));
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      stopSilentAudio();
      if (sessionUp()) holdWake();
      return;
    }
    if (sessionUp()) startSilentAudio();
  });
  window.addEventListener("pageshow", () => {
    stopSilentAudio();
    if (sessionUp()) holdWake();
  });
  window.addEventListener("pagehide", saveTrip);
  document.addEventListener("freeze", saveTrip);
  if (navigator.bluetooth && typeof navigator.bluetooth.addEventListener === "function") {
    navigator.bluetooth.addEventListener("availabilitychanged", () => {
      readRadio().then((value) => {
        radioOn = value;
        if (radioOn === false) {
          retryGen += 1;
          clearRetry();
          reconnecting = false;
        }
        paintAdapter();
      });
    });
  }
  readRadio().then((value) => {
    radioOn = value;
    paintAdapter();
  });
  resumeLive();
}

for (const key of Object.keys(GAUGES)) {
  const d = arcPath();
  $("track-" + key).setAttribute("d", d);
  const fill = $("fill-" + key);
  fill.setAttribute("d", d);
  fill.setAttribute("stroke-dasharray", "0 100");
}

lockScale();

const shotName = new URLSearchParams(location.search).get("shot");
if (shotName && SHOTS[shotName]) applyShot(SHOTS[shotName]);
else boot();
