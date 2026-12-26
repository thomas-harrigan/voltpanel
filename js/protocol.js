// 2012 Volt, Veepeak OBDCheck BLE. The ELM327 adds the ISO-TP length byte.
// Engine-off is the only module write. RPM on the gauge is PID 01 0C.

export const TESTER = "3E";
export const FORCE_OFF = "AE 31 05 00 00 00 00";
export const FORCE_ON = "AE 31 06 00 00 00 00";
export const RELEASE = "AE 00 00 00 00 00 00";

export const INIT = ["ATZ", "ATE0", "ATL0", "ATS0", "ATH0", "ATAT1", "ATSP6"];

export const BLE_SERVICES = [
  "0000fff0-0000-1000-8000-00805f9b34fb",
  "49535343-fe7d-4ae5-8fa9-9fafd205e455",
];

export const BLE_LAYOUTS = [
  {
    service: "0000fff0-0000-1000-8000-00805f9b34fb",
    notify: "0000fff1-0000-1000-8000-00805f9b34fb",
    write: "0000fff2-0000-1000-8000-00805f9b34fb",
  },
  {
    service: "49535343-fe7d-4ae5-8fa9-9fafd205e455",
    write: "49535343-6daa-4d02-abf6-19569aca69fe",
    notify: "49535343-aca3-481c-91ec-d85e28a60318",
  },
];

export function dataByteCount(cmd) {
  return cmd.trim().split(/\s+/).filter(Boolean).length;
}

export function signed16(hi, lo) {
  let v = ((hi & 0xff) << 8) | (lo & 0xff);
  if (v & 0x8000) v -= 0x10000;
  return v;
}

export function decodeVoltage(hi, lo) {
  return signed16(hi, lo) / 64;
}

export function decodeCurrent(hi, lo) {
  return signed16(hi, lo) / 20;
}

export function kilowatts(volts, amps) {
  return (volts * amps) / 1000;
}

export function decodeRpm(hi, lo) {
  return (hi * 256 + lo) / 4;
}

export function decodeSpeedKmh(a) {
  return a;
}

export function decodeFuelLph(hi, lo) {
  return (hi * 256 + lo) * 0.05;
}

export function decodeMaf(hi, lo) {
  return ((hi & 0xff) * 256 + (lo & 0xff)) / 100;
}

export function decodeSoc(a) {
  return (a * 100) / 255;
}

export function decodePedal(a) {
  return (a * 100) / 255;
}

export function holdFloor(boost) {
  return boost ? 16 : 22;
}

// Rpm 1–399 is a crank. The engine-off hold does not continue through it.
export function holdThroughCrank(row) {
  void row;
  return false;
}

function numeric(value) {
  return typeof value === "number" && Number.isFinite(value);
}

export function freshCharge(parsedSoc) {
  return numeric(parsedSoc);
}

// A new press needs a charge above the button's floor: above 22% for Battery,
// above 16% with Boost. No charge reading stays pressable. lockUntil is not a gate.
export function electricBlocked(state) {
  const row = state || {};
  const soc = row.soc;
  if (!numeric(soc)) return false;
  return soc <= holdFloor(!!row.boost);
}

function cloneDrive(state) {
  const row = state || {};
  const mode = row.mode === "electric" || row.mode === "engine" || row.mode === "cycle" ? row.mode : "off";
  const previous = row.previousPlan;
  return {
    mode,
    boost: !!row.boost,
    phase: row.phase === "engine" ? "engine" : "battery",
    soc: numeric(row.soc) ? row.soc : null,
    lockUntil: numeric(row.lockUntil) ? row.lockUntil : null,
    previousPlan: previous === "force-off" || previous === "force-on" || previous === "release" ? previous : "none",
    highRun: numeric(row.highRun) && row.highRun > 0 ? row.highRun : 0,
    spent: row.spent === true,
  };
}

function finish(next, plan) {
  if (plan === "force-off" || plan === "force-on") next.previousPlan = plan;
  else if (plan === "release") next.previousPlan = "none";
  return { state: next, plan };
}

function leaveHold(next) {
  if (next.previousPlan === "force-off" || next.previousPlan === "force-on") return finish(next, "release");
  return { state: next, plan: "none" };
}

// Engine mode and a charge phase send engine-on at every charge level, including an empty reading.
function engineOn(next) {
  return finish(next, "force-on");
}

export function restorePhase(mode, saved) {
  if (mode === "engine" || (mode === "cycle" && saved === "engine")) return "engine";
  return "battery";
}

function stepSoc(next) {
  const soc = next.soc;
  if (next.boost) {
    // Battery Reserve at or below 16% lets go the same way Battery Mode lets go at 22:
    // no mode on the bus, and the car runs its own way. It never forces the engine on.
    if (numeric(soc) && soc <= holdFloor(next.boost)) {
      next.mode = "off";
      next.phase = "battery";
      next.spent = true;
      return leaveHold(next);
    }
    next.mode = "electric";
    next.phase = "battery";
    return finish(next, "force-off");
  }
  if (!numeric(soc)) {
    const holding = next.mode === "electric" || (next.mode === "cycle" && next.phase !== "engine");
    if (holding && next.previousPlan === "force-off") return finish(next, "force-off");
    if (next.mode === "engine" || (next.mode === "cycle" && next.phase === "engine")) return engineOn(next);
    return leaveHold(next);
  }
  const floor = holdFloor(next.boost);
  if (next.mode === "electric") {
    // At the floor the pack is spent. Battery Mode lets go, the bus goes quiet, and
    // nothing goes out until Battery or Battery Reserve is pressed again.
    if (soc <= floor) {
      next.mode = "off";
      next.phase = "battery";
      next.spent = true;
      return leaveHold(next);
    }
    next.phase = "battery";
    return finish(next, "force-off");
  }
  if (next.mode === "engine") {
    next.phase = "engine";
    return engineOn(next);
  }
  if (next.mode === "cycle") {
    // Two samples above the floor (23 for Battery) turn the battery back on. One keeps engine-on. At or below the floor clears the run.
    const backOn = floor + 1;
    if (next.phase !== "engine") {
      next.highRun = 0;
      if (soc <= floor) {
        next.phase = "engine";
        return engineOn(next);
      }
      next.phase = "battery";
      return finish(next, "force-off");
    }
    if (!next.boost && soc >= backOn) {
      next.highRun += 1;
      if (next.highRun < 2) return engineOn(next);
      next.highRun = 0;
      next.phase = "battery";
      return finish(next, "force-off");
    }
    next.highRun = 0;
    if (soc >= backOn) {
      next.phase = "battery";
      return finish(next, "force-off");
    }
    return engineOn(next);
  }
  return leaveHold(next);
}

export function stepDrive(state, event) {
  const next = cloneDrive(state);
  const kind = event && event.type;
  if (kind === "boost") {
    next.boost = !next.boost;
    if (!next.boost) {
      // Turning Reserve off releases the hold the same way turning Battery off
      // does: the HPCM keeps the last hold until a release, so silence would leave
      // the engine off (or on) until a key restart.
      if (next.mode === "electric") {
        next.mode = "off";
        next.phase = "battery";
        return leaveHold(next);
      }
      return { state: next, plan: "none" };
    }
    next.mode = "electric";
    next.phase = "battery";
    next.spent = false;
    return finish(next, "force-off");
  }
  if (kind === "engine") {
    if (next.mode === "engine") {
      next.mode = "off";
      next.phase = "battery";
      return leaveHold(next);
    }
    next.mode = "engine";
    next.phase = "engine";
    // The engine hold replaces the reserve hold. stepSoc would otherwise flip the
    // mode back to electric on the next charge reading.
    next.boost = false;
    return engineOn(next);
  }
  if (kind === "electric") {
    if (next.mode === "electric") {
      next.mode = "off";
      next.phase = "battery";
      return leaveHold(next);
    }
    next.mode = "electric";
    next.phase = "battery";
    next.spent = false;
    return finish(next, "force-off");
  }
  if (kind === "cycle") {
    if (next.mode === "cycle") {
      if (next.phase === "engine") {
        next.mode = "engine";
        next.phase = "engine";
        return engineOn(next);
      }
      next.mode = "electric";
      next.phase = "battery";
      return finish(next, "force-off");
    }
    next.mode = "cycle";
    next.highRun = 0;
    if (numeric(next.soc) && next.soc <= holdFloor(next.boost)) {
      next.phase = "engine";
      return engineOn(next);
    }
    next.phase = "battery";
    return finish(next, "force-off");
  }
  if (kind === "refuse") {
    if (next.mode === "engine" || (next.mode === "cycle" && next.phase === "engine")) {
      return finish(next, "force-on");
    }
    if (next.mode === "electric" || next.mode === "cycle") return finish(next, "force-off");
    return leaveHold(next);
  }
  if (kind === "soc") {
    next.soc = numeric(event.soc) ? event.soc : null;
    return stepSoc(next);
  }
  return { state: next, plan: "none" };
}

function compactHex(text) {
  return String(text || "").toUpperCase().replace(/[^0-9A-F]/g, "");
}

function bytesAfter(compact, marker, n) {
  const rows = allBytes(compact, marker, n);
  return rows.length ? rows[0] : null;
}

function allBytes(compact, marker, n) {
  const out = [];
  let from = 0;
  while (from <= compact.length - marker.length - n * 2) {
    const i = compact.indexOf(marker, from);
    if (i < 0) break;
    const start = i + marker.length;
    if (compact.length < start + n * 2) break;
    const row = [];
    for (let k = 0; k < n; k++) {
      row.push(parseInt(compact.slice(start + k * 2, start + k * 2 + 2), 16));
    }
    out.push(row);
    from = start;
  }
  return out;
}

export function parseReply(text) {
  const compact = compactHex(text);
  const out = {};
  const rpm = bytesAfter(compact, "410C", 2);
  if (rpm) out.rpm = decodeRpm(rpm[0], rpm[1]);
  const speed = bytesAfter(compact, "410D", 1);
  if (speed) out.speedKmh = speed[0];
  const fuel = bytesAfter(compact, "415E", 2);
  if (fuel) out.fuelLph = decodeFuelLph(fuel[0], fuel[1]);
  const maf = bytesAfter(compact, "4110", 2);
  if (maf) out.mafGs = decodeMaf(maf[0], maf[1]);
  const soc = bytesAfter(compact, "415B", 1);
  if (soc) out.soc = decodeSoc(soc[0]);
  const pedals = allBytes(compact, "4149", 1);
  if (pedals.length) {
    let best = pedals[0][0];
    for (const row of pedals) if (row[0] > best) best = row[0];
    out.pedalPct = decodePedal(best);
  }
  const volts = bytesAfter(compact, "622429", 2);
  if (volts) out.voltage = decodeVoltage(volts[0], volts[1]);
  const amps = bytesAfter(compact, "622414", 2);
  if (amps) out.current = decodeCurrent(amps[0], amps[1]);
  return out;
}

export function replySilent(text) {
  const raw = String(text || "").toUpperCase();
  if (raw.includes("NO DATA") || raw.includes("UNABLE") || raw.includes("ERROR")) return true;
  const compact = compactHex(raw);
  return compact.includes("7F") && !compact.includes("410C") && !compact.includes("410D")
    && !compact.includes("4149") && !compact.includes("415E") && !compact.includes("4110")
    && !compact.includes("415B") && !compact.includes("622429") && !compact.includes("622414");
}

export function holdRefused(text) {
  const compact = compactHex(text);
  if (!compact.includes("7F")) return false;
  if (compact.includes("6E")) return false;
  return true;
}

const MPG_TOP = 250;

function cappedMpg(mph, perHour) {
  if (!numeric(perHour) || perHour <= 0) return MPG_TOP;
  const mpg = mph / perHour;
  if (!Number.isFinite(mpg) || mpg > MPG_TOP) return MPG_TOP;
  return mpg;
}

export function economy(state) {
  const row = state || {};
  if (!numeric(row.speedKmh)) return { label: "MPG", value: null };
  const mph = row.speedKmh * 0.621371;
  if (mph < 1) return { label: "MPG", value: 0 };
  const fuelUsable = row.fuelKnown !== false && numeric(row.fuelLph);
  if (fuelUsable && row.fuelLph >= 0.05) {
    return { label: "MPG", value: cappedMpg(mph, row.fuelLph * 0.264172) };
  }
  const rpmKnown = numeric(row.rpm);
  if (!rpmKnown || row.rpm < 400) return { label: "MPG", value: null };
  if (fuelUsable) return { label: "MPG", value: cappedMpg(mph, row.fuelLph * 0.264172) };
  const mafKnown = row.mafKnown !== false && numeric(row.mafGs);
  if (mafKnown) {
    const gph = (row.mafGs / 14.7) * 3600 / 453.592 / 6.17;
    return { label: "MPG", value: cappedMpg(mph, gph) };
  }
  return { label: "MPG", value: null };
}

export function noteVoltFuel(state, text, timedOut) {
  const prior = state || {};
  const next = { ...prior };
  next.mafKnown = prior.mafKnown;
  next.mafGs = prior.mafGs;
  if (!timedOut) {
    const parsed = parseReply(text);
    if (parsed.fuelLph != null) {
      next.fuelLph = parsed.fuelLph;
      next.fuelKnown = true;
      next.askFuel = true;
      return next;
    }
  }
  if (timedOut || replySilent(text)) {
    next.fuelLph = null;
    next.fuelKnown = false;
    next.askFuel = false;
    return next;
  }
  next.askFuel = prior.askFuel !== false;
  return next;
}

export function promptAfterTimeout(timedOut) {
  return !!timedOut;
}

export function takePrompt(discardNext, buffer) {
  const text = String(buffer == null ? "" : buffer);
  const at = text.indexOf(">");
  if (at < 0) return { ready: false, discardNext: !!discardNext, text: "", rest: text };
  const head = text.slice(0, at + 1);
  const rest = text.slice(at + 1);
  if (discardNext) return { ready: true, discardNext: false, text: "", rest };
  return { ready: true, discardNext: false, text: head, rest };
}

export function holdCommands() {
  return {
    ok: true,
    commands: ["ATSH 7E1", TESTER, FORCE_OFF],
  };
}

export function forceOnCommands() {
  return {
    ok: true,
    commands: ["ATSH 7E1", TESTER, FORCE_ON],
  };
}

// The release needs the session alive to be accepted, so it carries the same
// TesterPresent the two holds carry.
export function releaseCommands() {
  return ["ATSH 7E1", TESTER, RELEASE];
}

// Engine mode above 16% is the engine-off hold in stepDrive. This plan stays empty.
// The charge hold is not a plan. A refused hold does not start one.
export function quietPlan(row) {
  void row;
  return "none";
}

// A new link sends no module frame. Engine mode is the same silence as no mode.
// A force-off hold releases only when stepDrive leaves that hold.
export function attachRelease(state) {
  void state;
  return [];
}

// A link that was never asserted (no hold, no force-on) has nothing to release.
// Only an asserted hold or force-on needs a release frame on the way out.
export function releaseNeeded(state) {
  const row = state || {};
  return row.previousPlan === "force-off" || row.previousPlan === "force-on";
}

export function onHoldRefused(queue, asserted) {
  return {
    queue: queue.filter((item) => item.tag !== "hold"),
    asserted: false,
    electric: false,
    commands: asserted ? releaseCommands() : [],
  };
}

// iOS Web Bluetooth advertises write-without-response, then the write never reaches the car.
export function writePlan(properties) {
  const props = properties || {};
  const withResponse = !!props.write;
  const withoutResponse = !!props.writeWithoutResponse;
  if (withoutResponse && !withResponse) {
    return ["writeValueWithoutResponse", "writeValueWithResponse"];
  }
  return ["writeValueWithResponse", "writeValueWithoutResponse"];
}

// One ELM line is at most 20 bytes per write. A spaced line that does not fit is compacted, then split.
export function packLine(cmd) {
  const trimmed = String(cmd == null ? "" : cmd).trim();
  const spaced = trimmed + "\r";
  const line = spaced.length <= 20 ? spaced : trimmed.replace(/ /g, "") + "\r";
  const chunks = [];
  for (let i = 0; i < line.length; i += 20) chunks.push(line.slice(i, i + 20));
  return chunks;
}

export const RECONNECT_CAP = 5;

export function reconnectPlan(input) {
  const row = input || {};
  const attempts = Number(row.attempts) || 0;
  if (row.userDisconnect || attempts >= RECONNECT_CAP) {
    return { retry: false, text: "Not Connected", wait: 0 };
  }
  const waits = [500, 1000, 2000, 2000, 2000];
  return { retry: true, text: "Reconnecting", wait: waits[Math.min(attempts, waits.length - 1)] };
}

export const TRIP_HOLD_MS = 700;

export function milesPerHour(speedKmh) {
  if (typeof speedKmh !== "number" || !Number.isFinite(speedKmh)) return null;
  return speedKmh * 0.621371;
}

// The pedal byte peaks at 84% on this car, so 95 was unreachable and the curve never
// armed. 70 is what wide open actually reads.
export const FLOOR_PCT = 70;
export const FLOOR_HOLD_MS = 10000;
export const START_HOLD_MS = 10000;
export const ACCEL_RUN_MS = 10000;
export const FLOOR_GAP_MS = 4000;
export const FLOOR_TOP_MPH = 65;

// Constant power, not a straight line: 60 mph lands at 11.0 s, so expected speed is sqrt(prev² + 2kt) with k = 60² / (2×11).
export function curveMph(prevMph, dtSeconds) {
  const k = (60 * 60) / (2 * 11);
  return Math.sqrt((prevMph * prevMph) + (2 * k * dtSeconds));
}

export function emptyStart() {
  return { until: 0, stopped: false, seen: false, caught: false, ran: false, fired: false };
}

// The engine is forced on exactly once per link, for ten seconds, when the app first
// connects. The first stopped sample, rpm leaving 0, or the first sample still in the
// crank band starts that clock. Nothing re-arms it: a later stop, a later crank, or
// Battery Mode coming back does not start the ten seconds over. ran stays set after two
// samples at or above 400, including after rpm returns to 0. Rpm 0 or a missed reading
// does not end the clock early. A crank still turning at ten seconds stays on it until
// the engine catches or rpm returns to 0.
export function startAssist(state, event) {
  const row = Object.assign(emptyStart(), state || {});
  const now = event && typeof event.now === "number" && Number.isFinite(event.now) ? event.now : 0;
  const rpm = event && typeof event.rpm === "number" && Number.isFinite(event.rpm) ? event.rpm : null;
  const previousRpm = event && typeof event.previousRpm === "number" && Number.isFinite(event.previousRpm) ? event.previousRpm : null;
  if (rpm != null && rpm < 400) row.caught = false;
  else if (rpm != null && rpm >= 400 && previousRpm != null && previousRpm >= 400) {
    row.caught = true;
    row.ran = true;
  }
  const armed = row.until > 0;
  const timeOpen = armed && now < row.until;
  const extend = armed && now >= row.until && !row.caught && rpm !== 0;
  if (timeOpen || extend) {
    if (rpm === 0) row.stopped = true;
    else if (rpm != null && rpm > 0) row.stopped = false;
    return { state: row, plan: "force-on" };
  }
  if (armed && now >= row.until) row.until = 0;
  if (rpm == null) return { state: row, plan: "none" };
  if (row.fired === true) return { state: row, plan: "none" };
  const firstLook = !row.seen;
  const firstCrank = firstLook && rpm > 0 && rpm < 400;
  const firstStop = firstLook && rpm === 0;
  row.seen = true;
  if (firstStop || firstCrank || (row.stopped && rpm > 0)) {
    row.stopped = rpm === 0;
    row.caught = false;
    row.fired = true;
    row.until = now + START_HOLD_MS;
    return { state: row, plan: "force-on" };
  }
  if (rpm === 0) row.stopped = true;
  return { state: row, plan: "none" };
}

export function emptyFloor() {
  return {
    pedalPct: null,
    pedalKnown: false,
    prevKmh: null,
    prevAt: null,
    samples: 0,
    active: false,
    t0: 0,
    held: false,
    blocked: false,
  };
}

function floorDown(row) {
  return row.pedalKnown === true && typeof row.pedalPct === "number" && row.pedalPct >= FLOOR_PCT;
}

// Constant power, not a straight line: 60 mph lands at 11.0 s, so expected speed is sqrt(prev² + 2kt) with k = 60² / (2×11), and that shape runs through 65 mph.
// A floored pedal turns the engine on only when the next speed, in hundredths of a mile per hour, is under that curve.
export function floorAssist(state, event) {
  const row = Object.assign(emptyFloor(), state || {});
  const now = event && typeof event.now === "number" && Number.isFinite(event.now) ? event.now : 0;
  const type = event && event.type;
  if (type === "cancel") {
    row.active = false;
    row.held = false;
    row.samples = 0;
    row.prevKmh = null;
    row.prevAt = null;
    return { state: row, plan: "none" };
  }
  if (type === "refused") {
    row.active = false;
    row.held = false;
    row.blocked = true;
    row.samples = 0;
    row.prevKmh = null;
    row.prevAt = null;
    return { state: row, plan: "none" };
  }
  if (type === "pedal") {
    if (typeof event.pedalPct !== "number" || !Number.isFinite(event.pedalPct)) {
      row.pedalPct = null;
      row.pedalKnown = false;
    } else {
      row.pedalPct = event.pedalPct;
      row.pedalKnown = true;
    }
  }
  const down = floorDown(row);
  if (!down) {
    row.blocked = false;
    row.samples = 0;
    row.prevKmh = null;
    row.prevAt = null;
    if (row.active) row.held = false;
  } else if (type === "speed" && typeof event.speedKmh === "number" && Number.isFinite(event.speedKmh)) {
    const speed = event.speedKmh;
    const mph = milesPerHour(speed);
    const prevMph = milesPerHour(row.prevKmh);
    const prevAt = row.prevAt;
    row.samples += 1;
    if (prevMph != null && typeof prevAt === "number" && Number.isFinite(prevAt) && mph != null && !row.blocked) {
      const dtSeconds = (now - prevAt) / 1000;
      if (dtSeconds > 0 && dtSeconds <= FLOOR_GAP_MS / 1000 && prevMph < FLOOR_TOP_MPH) {
        const expectedMph = curveMph(prevMph, dtSeconds);
        if (Math.round(mph * 100) < Math.round(expectedMph * 100)) {
          if (!row.active) row.t0 = now;
          row.active = true;
          row.held = true;
        }
      }
    }
    row.prevKmh = speed;
    row.prevAt = now;
  }
  if (row.active && now >= row.t0 + FLOOR_HOLD_MS && !row.held) row.active = false;
  return { state: row, plan: row.active ? "engine" : "none" };
}

// The gate that stopped a floored pedal, named in the order floorAssist runs them.
// Pass the row from before the step and the same speed event, so the numbers here
// are the numbers floorAssist used.
export const FLOOR_WHY = {
  armed: "Armed",
  refused: "Refused, lift the pedal",
  noPedal: "No pedal reading",
  pedal: "Pedal not floored",
  noSpeed: "No speed reading",
  first: "First speed sample",
  gap: "Speed gap over 4 s",
  top: "Over 65 mph",
  fast: "Ahead of the curve",
  reserve: "Held by Battery Reserve",
};

export function floorWhy(row, event) {
  const r = Object.assign(emptyFloor(), row || {});
  const e = event || {};
  const now = typeof e.now === "number" && Number.isFinite(e.now) ? e.now : 0;
  const hasSpeed = typeof e.speedKmh === "number" && Number.isFinite(e.speedKmh);
  const mph = milesPerHour(hasSpeed ? e.speedKmh : null);
  const prevMph = milesPerHour(r.prevKmh);
  let dt = null;
  let expectedMph = null;
  if (hasSpeed && prevMph != null && typeof r.prevAt === "number" && Number.isFinite(r.prevAt)) {
    const seconds = (now - r.prevAt) / 1000;
    if (seconds > 0) {
      dt = seconds;
      expectedMph = curveMph(prevMph, seconds);
    }
  }
  const down = floorDown(r);
  const held = e.boost === true && !(numeric(e.soc) && e.soc <= holdFloor(true));
  let why = "armed";
  if (r.blocked === true) why = "refused";
  else if (r.pedalKnown !== true) why = "noPedal";
  else if (!down) why = "pedal";
  else if (!hasSpeed) why = "noSpeed";
  else if (prevMph == null) why = "first";
  else if (dt == null || dt > FLOOR_GAP_MS / 1000) why = "gap";
  else if (prevMph >= FLOOR_TOP_MPH) why = "top";
  else if (!(Math.round(mph * 100) < Math.round(expectedMph * 100))) why = "fast";
  else if (held) why = "reserve";
  return {
    why,
    label: FLOOR_WHY[why],
    pedalPct: r.pedalKnown === true ? r.pedalPct : null,
    mph,
    prevMph,
    expectedMph,
    dt,
    blocked: r.blocked === true,
    active: r.active === true,
  };
}

export function emptyAccel() {
  return { on: false, since: null, idle: null };
}

// The floored curve never puts the engine-on frame on the bus. While the pedal is at or
// above 70% behind the 0-65 curve, Battery Mode lets go and the app releases and sends
// no mode. The ten seconds runs from the pedal coming off the floor, not from the arm.
// A spent pack does not get Battery Mode back on its own, and neither does a pack at or
// under the 22% floor: there the app stays silent until the driver presses it again.
export function stepAccel(state, event) {
  const row = Object.assign(emptyAccel(), state || {});
  const e = event || {};
  const now = typeof e.now === "number" && Number.isFinite(e.now) ? e.now : 0;
  const pedal = typeof e.pedalPct === "number" && Number.isFinite(e.pedalPct) ? e.pedalPct : null;
  const mph = typeof e.mph === "number" && Number.isFinite(e.mph) ? e.mph : null;
  const soc = typeof e.soc === "number" && Number.isFinite(e.soc) ? e.soc : null;
  const held = pedal != null && pedal >= FLOOR_PCT;
  const room = e.spent !== true && (soc == null || soc > holdFloor(false));
  if (!row.on) {
    if (e.armed === true && e.canRun === true) {
      row.on = true;
      row.since = now;
      row.idle = null;
      return { state: row, plan: "release" };
    }
    return { state: row, plan: "none" };
  }
  if (held) row.idle = null;
  else if (row.idle == null) row.idle = now;
  const top = mph != null && mph >= FLOOR_TOP_MPH;
  const settled = row.idle != null && now - row.idle >= ACCEL_RUN_MS;
  if ((settled || top) && room) {
    row.on = false;
    row.since = null;
    row.idle = null;
    return { state: row, plan: "battery" };
  }
  return { state: row, plan: "none" };
}

// Full pack, engine turning, and almost no current. A parked 100% at 0 rpm does not set it.
export function unusedPack(latched, sample) {
  const row = sample || {};
  const soc = row.soc;
  const rpm = row.rpm;
  const current = row.current;
  const socNum = typeof soc === "number" && Number.isFinite(soc);
  const currentNum = typeof current === "number" && Number.isFinite(current);
  let on = latched === true;
  if (on) {
    if (socNum && soc < 98) on = false;
    if (currentNum && Math.abs(current) >= 5) on = false;
  } else if (socNum && soc >= 98 && typeof rpm === "number" && Number.isFinite(rpm) && rpm >= 400 && currentNum && Math.abs(current) < 5) {
    on = true;
  }
  return on;
}

function desiredHold(mode, phase) {
  if (mode === "engine" || (mode === "cycle" && phase === "engine")) return "force-on";
  if (mode === "electric" || mode === "cycle") return "force-off";
  return "none";
}

// The engine-on frame goes out from the ten-second start window only when a mode is
// selected, never under Battery Reserve and never on a dark row, and from the Engine
// Mode hold, which is re-asserted every two seconds for as long as the button is
// pressed, at every rpm and every charge level. A dark row sends no engine-on frame:
// the frame latches in the HPCM, and the car's own engine demand then answers Engine
// Not Available until the diagnostic session ends, which outlives a key restart. The
// car starts on its own, so a dark row has nothing to force. Nothing else forces the
// engine on: the floored curve and every low-battery condition release and send no
// mode. A selected mode alone sends nothing but its own hold. Electric sends
// engine-off, and a latched pack stays silent because the car runs Mountain Mode on
// its own. Leaving a forced state always releases, so one release frame hands the
// computer back instead of letting the override sit on the bus until the session
// times out. A 0 that follows a crank sample sends nothing.
export function linkCommand(input) {
  const row = input || {};
  const mode = row.mode === "electric" || row.mode === "engine" || row.mode === "cycle" ? row.mode : "off";
  // Battery Reserve never engages the engine, and neither does a dark row: the
  // ten-second start window is skipped for both, so a stop or a crank there cannot
  // put the engine-on frame on the bus. Only a selected mode takes the window's frame.
  const starting = row.boost === true ? false : row.starting === true;
  if (starting && mode !== "off") return "force-on";
  const holdOn = mode === "engine" || (mode === "cycle" && row.phase === "engine");
  // A release plan hands the car back whatever the app put on the bus, and no mode
  // selected is no reason to keep an override: the engine-on frame from the start
  // window would otherwise sit in the computer until the car is restarted. Battery Mode
  // keeps its hold, and Engine Mode keeps its own, so neither is released here.
  if (row.plan === "release" && !holdOn) return "release";
  if (mode === "off") return "none";
  const rpm = typeof row.rpm === "number" && Number.isFinite(row.rpm) ? row.rpm : null;
  // Engine Mode holds the engine on: the frame the start window sends, kept going for
  // as long as the button is pressed. A crank, a stop, and a low pack do not cut it.
  if (holdOn) return "force-on";
  if (row.latched === true) return "none";
  let desired = row.plan === "force-on" || row.plan === "force-off" ? row.plan : null;
  if (row.plan === "release" || desired == null) desired = desiredHold(mode, row.phase);
  if (desired !== "force-off") return "none";
  if (rpm == null) return "none";
  if (rpm === 0 && holdGate(row.previousRpm, rpm) === "release") return "none";
  // A start in progress gets no engine-off. 1-399 is the engine turning over, and ran
  // stays set after an earlier catch, so a restart crank would otherwise still be cut.
  // Force-off sent while the engine is starting cuts that start, and an unfinished start
  // is the latch that only a key cycle clears.
  if (rpm > 0 && rpm < 400) return "none";
  // The engine has to have caught before the app asks for it off: ran is two consecutive
  // samples at or above 400, and only then may the engine-off hold go out.
  if (row.ran !== true) return "none";
  return "force-off";
}

// May the floored curve run? Battery Reserve never runs it and never forces the engine
// on, so the answer there is always no. Battery Mode runs the curve only above the 22%
// floor; at or under that floor the app releases and sends no mode. An unknown charge
// reading is not under the floor, so it still passes.
export function floorCommandsEngine(boost, soc) {
  if (boost) return false;
  return !(numeric(soc) && soc <= holdFloor(false));
}

// While the last pedal is floored, this tick asks speed, then pedal, then one other PID.
export function pollTick(rows, index, options) {
  const list = Array.isArray(rows) ? rows : [];
  const count = list.length;
  if (!count) return { jobs: [], index: 0 };
  const opts = options || {};
  const askFuel = opts.askFuel !== false;
  const askPedal = opts.askPedal !== false;
  const floored = opts.floored === true;
  let cursor = Number(index);
  if (!Number.isFinite(cursor) || cursor < 0) cursor = 0;
  const skipped = (tag) => (tag === "fuel" && !askFuel) || (tag === "pedal" && !askPedal);
  if (!floored) {
    for (let n = 0; n < count; n += 1) {
      const row = list[cursor % count];
      cursor += 1;
      if (skipped(row[2])) continue;
      return { jobs: [row], index: cursor };
    }
    return { jobs: [], index: cursor };
  }
  const jobs = [];
  const speed = list.find((row) => row[2] === "speed");
  const pedal = list.find((row) => row[2] === "pedal");
  // Speed, pedal, speed. A mode frame queued on the first reply lands after the second speed. A gap over 4 seconds is not a rate.
  if (speed) jobs.push(speed);
  if (pedal && !skipped("pedal")) jobs.push(pedal);
  if (speed) jobs.push(speed);
  for (let n = 0; n < count; n += 1) {
    const row = list[cursor % count];
    cursor += 1;
    if (row[2] === "speed" || row[2] === "pedal") continue;
    if (skipped(row[2])) continue;
    jobs.push(row);
    break;
  }
  return { jobs, index: cursor };
}

// Header is the one last written. A committed pedal or speed job keeps its own header.
export function commitWrite(header, job) {
  const row = job || {};
  const cmd = String(row.cmd || "");
  const now = header || "";
  const commands = [];
  if (row.tag !== "hdr" && row.head && row.head !== now) commands.push("ATSH " + row.head);
  if (cmd) commands.push(cmd);
  let next = now;
  for (const line of commands) {
    if (line.startsWith("ATSH ")) next = line.slice(5).trim();
  }
  return { commands, header: next };
}

export function floorFace(mode, phase, assist) {
  const cycle = mode === "cycle";
  const enginePhase = phase === "engine";
  return {
    cycle,
    electric: !assist && (mode === "electric" || (cycle && !enginePhase)),
    engine: !!assist || mode === "engine" || (cycle && enginePhase),
  };
}

// Rpm 0 holds the engine off when the previous sample was stopped or already running.
// A 0 after a crank sample (1–399) is still that start, so the hold does not go out.
// 1–399 is a start, so the hold lets go.
// One sample at 400 can be the crank. The next sample at 400 or more may hold again.
// Speed is not an input.
export function holdGate(previousRpm, rpm) {
  if (!numeric(rpm)) return "wait";
  if (rpm === 0) {
    if (numeric(previousRpm) && previousRpm > 0 && previousRpm < 400) return "release";
    return "hold";
  }
  if (rpm > 0 && rpm < 400) return "release";
  if (rpm >= 400 && numeric(previousRpm) && previousRpm >= 400) return "hold";
  return "wait";
}

export function engineKnown(row) {
  const item = row || {};
  if (item.proved === true) return true;
  const rpmOk = typeof item.rpm === "number" && Number.isFinite(item.rpm);
  if (rpmOk && item.rpm >= 400) return true;
  if (typeof item.speedKmh === "number" && Number.isFinite(item.speedKmh) && item.speedKmh > 0 && rpmOk) return true;
  return false;
}

export function tripRecord(trip) {
  const row = trip && typeof trip === "object" ? trip : {};
  const miles = Number(row.miles);
  const electricMiles = Number(row.electricMiles);
  return {
    miles: Number.isFinite(miles) && miles >= 0 ? miles : 0,
    electricMiles: Number.isFinite(electricMiles) && electricMiles >= 0 ? electricMiles : 0,
  };
}

export function clearedTrip() {
  return { miles: 0, electricMiles: 0 };
}

// One counter. Engine shut off is rpm under 400. A null rpm does not add electric miles.
// A gap of 60 seconds still counts. A longer gap adds nothing. Speed under 1 mph adds nothing.
export function tripStep(trip, sample) {
  const base = tripRecord(trip);
  const row = sample || {};
  const dt = Number(row.dt);
  const mph = Number(row.mph);
  let miles = base.miles;
  let electricMiles = base.electricMiles;
  if (dt > 0 && dt <= 60 && Number.isFinite(mph) && mph >= 1) {
    const added = (mph * dt) / 3600;
    miles += added;
    const rpm = row.rpm;
    const engine = row.engine === true;
    if (!engine && typeof rpm === "number" && Number.isFinite(rpm) && rpm < 400) electricMiles += added;
  }
  return { miles, electricMiles };
}

export function decodeDtcBytes(a, b) {
  const prefix = "PCBU"[a >> 6] || "P";
  const digit = (a >> 4) & 3;
  const rest = ((a & 0x0f) << 8) | (b & 0xff);
  return prefix + String(digit) + rest.toString(16).toUpperCase().padStart(3, "0");
}

export function parseDtcResponse(text) {
  const raw = String(text || "").toUpperCase();
  if (!raw.trim()) return null;
  if (raw.includes("NO DATA") || raw.includes("UNABLE") || raw.includes("ERROR") || raw.includes("STOPPED") || raw.includes("?")) {
    return null;
  }
  const compact = raw.replace(/[^0-9A-F]/g, "");
  const match = compact.match(/4(?:3|7|A)([0-9A-F]{2})([0-9A-F]*)/);
  if (!match) return null;
  const count = parseInt(match[1], 16);
  if (!Number.isFinite(count)) return null;
  const data = match[2];
  const codes = [];
  for (let i = 0; i < count; i++) {
    const hex = data.slice(i * 4, i * 4 + 4);
    if (hex.length < 4) break;
    codes.push(decodeDtcBytes(parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16)));
  }
  return codes;
}

export function clearAccepted(text) {
  const raw = String(text || "").toUpperCase();
  if (!raw.includes(">")) return false;
  if (raw.includes("NO DATA") || raw.includes("UNABLE") || raw.includes("ERROR") || raw.includes("STOPPED") || raw.includes("?")) {
    return false;
  }
  const compact = raw.replace(/[^0-9A-F]/g, "");
  if (compact.includes("7F")) return false;
  if (raw.includes("OK")) return true;
  return compact.includes("44");
}

export function adapterLine(input) {
  const row = input || {};
  if (!row.hasBluetooth) return "No Bluetooth";
  if (row.availability === false) return "Bluetooth Off";
  const errorName = row.errorName || "";
  if (errorName === "NotAllowedError" || errorName === "SecurityError") return "Allow Nearby Devices";
  if (row.reconnecting) return "Reconnecting";
  if (row.connected) {
    const name = row.name || "Adapter";
    return row.noReply ? name + " · No Reply" : name;
  }
  return "Not Connected";
}

export function connectFace(input) {
  const row = input || {};
  const lit = !!(row.connected && !row.reconnecting);
  return { label: lit ? "CONNECTED" : "CONNECT", lit };
}
