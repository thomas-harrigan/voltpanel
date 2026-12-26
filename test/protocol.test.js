import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BLE_SERVICES,
  FORCE_OFF,
  FORCE_ON,
  RELEASE,
  TESTER,
  dataByteCount,
  decodeCurrent,
  decodeFuelLph,
  decodeMaf,
  decodeRpm,
  decodeSoc,
  decodeVoltage,
  economy,
  engineKnown,
  holdGate,
  noteVoltFuel,
  promptAfterTimeout,
  takePrompt,
  attachRelease,
  forceOnCommands,
  holdCommands,
  holdRefused,
  kilowatts,
  onHoldRefused,
  parseReply,
  replySilent,
  holdFloor,
  electricBlocked,
  quietPlan,
  releaseCommands,
  restorePhase,
  stepDrive,
  clearedTrip,
  decodeDtcBytes,
  parseDtcResponse,
  tripRecord,
  tripStep,
  emptyFloor,
  floorAssist,
  floorWhy,
  stepAccel,
  emptyAccel,
  floorCommandsEngine,
  floorFace,
  freshCharge,
  decodePedal,
  linkCommand,
  emptyStart,
  startAssist,
  START_HOLD_MS,
  unusedPack,
  pollTick,
  commitWrite,
  FLOOR_PCT,
} from "../js/protocol.js";

function drive(partial) {
  return {
    mode: "off",
    boost: false,
    phase: "battery",
    soc: null,
    lockUntil: null,
    previousPlan: "none",
    ...partial,
  };
}

test("voltage current and kilowatts stay signed", () => {
  assert.equal(decodeVoltage(0x5a, 0x00), 360);
  assert.equal(decodeCurrent(0x01, 0x90), 20);
  assert.equal(kilowatts(360, 20), 7.2);
  assert.equal(decodeCurrent(0xff, 0x38), -10);
  assert.ok(Math.abs(kilowatts(360, decodeCurrent(0xff, 0x38)) + 3.6) < 1e-9);
  assert.ok(kilowatts(360, -20) < 0);
});

test("rpm fuel maf and soc", () => {
  assert.equal(decodeRpm(0x17, 0x70), 1500);
  assert.equal(decodeFuelLph(0x00, 0x14), 1);
  assert.equal(decodeMaf(0x03, 0xe8), 10);
  assert.ok(Math.abs(decodeSoc(41) - 16.078) < 0.01);
});

test("boost off, soc 22 is blocked and 22.1 press Electric, the engine hold turns on", () => {
  assert.equal(holdFloor(false), 22);
  assert.equal(electricBlocked({ soc: 22, boost: false }), true);
  assert.equal(electricBlocked({ soc: 22.1, boost: false }), false);
  const pressed = stepDrive(drive({ soc: 22.1 }), { type: "electric" });
  assert.equal(pressed.state.mode, "electric");
  assert.equal(pressed.plan, "force-off");
});

test("boost off, soc 49, press Electric, mode electric, plan force-off", () => {
  const pressed = stepDrive(drive({ soc: 49 }), { type: "electric" });
  assert.equal(pressed.state.mode, "electric");
  assert.equal(pressed.state.phase, "battery");
  assert.equal(pressed.plan, "force-off");
  assert.equal(electricBlocked(pressed.state), false);
});

test("boost off, Electric hold at 48.1 stays electric and force-off, lockUntil is null", () => {
  const held = stepDrive(drive({ mode: "electric", phase: "battery", soc: 60, previousPlan: "force-off" }), { type: "soc", soc: 48.1 });
  assert.equal(held.state.mode, "electric");
  assert.equal(held.state.phase, "battery");
  assert.equal(held.plan, "force-off");
  assert.equal(held.state.lockUntil, null);
  const again = stepDrive(held.state, { type: "electric" });
  assert.equal(again.state.mode, "off");
  assert.equal(again.plan, "release");
  assert.equal(again.state.previousPlan, "none");
  assert.equal(again.state.lockUntil, null);
});

test("Battery lets go at the 22 floor and sends nothing until it is pressed again", () => {
  const held = stepDrive(drive({ mode: "electric", phase: "battery", soc: 60, previousPlan: "force-off" }), { type: "soc", soc: 60 });
  assert.equal(held.state.mode, "electric");
  assert.equal(held.plan, "force-off");
  const dropped = stepDrive(held.state, { type: "soc", soc: 22 });
  assert.equal(dropped.state.mode, "off");
  assert.equal(dropped.state.phase, "battery");
  assert.equal(dropped.state.previousPlan, "none");
  assert.equal(dropped.plan, "release");
  const quiet = stepDrive(dropped.state, { type: "soc", soc: 21.5 });
  assert.equal(quiet.state.mode, "off");
  assert.equal(quiet.plan, "none");
  assert.notEqual(quiet.plan, "release");
  const again = stepDrive(quiet.state, { type: "electric" });
  assert.equal(again.state.mode, "electric");
  assert.equal(again.plan, "force-off");
});

test("a stale lockUntil of 50 does not block a press at soc 49", () => {
  const pressed = stepDrive(drive({ soc: 49, lockUntil: 50 }), { type: "electric" });
  assert.equal(pressed.state.mode, "electric");
  assert.equal(pressed.plan, "force-off");
  assert.equal(stepDrive(drive({ soc: 30, lockUntil: 30 }), { type: "electric" }).state.mode, "electric");
  assert.equal(stepDrive(drive({ soc: 49.9, lockUntil: 50 }), { type: "electric" }).state.mode, "electric");
});

test("no charge reading keeps Electric pressable", () => {
  assert.equal(electricBlocked({ soc: null }), false);
  assert.equal(electricBlocked({}), false);
  const pressed = stepDrive(drive({ soc: null }), { type: "electric" });
  assert.equal(pressed.state.mode, "electric");
  assert.equal(pressed.plan, "force-off");
  const row = drive();
  delete row.soc;
  assert.equal(stepDrive(row, { type: "electric" }).state.mode, "electric");
});

test("boost on, soc 16.1, press Electric, mode electric", () => {
  assert.equal(holdFloor(true), 16);
  assert.equal(electricBlocked({ soc: 16.1, boost: true }), false);
  const pressed = stepDrive(drive({ soc: 16.1, boost: true }), { type: "electric" });
  assert.equal(pressed.state.mode, "electric");
  assert.equal(pressed.plan, "force-off");
  assert.equal(stepDrive(drive({ soc: 45, boost: true }), { type: "electric" }).state.mode, "electric");
  assert.equal(stepDrive(drive({ soc: 16.1, boost: true, lockUntil: 23.5 }), { type: "electric" }).state.mode, "electric");
});

test("boost on, soc 15.9, press Electric, the engine hold turns on", () => {
  assert.equal(electricBlocked({ soc: 15.9, boost: true }), true);
  const pressed = stepDrive(drive({ soc: 15.9, boost: true }), { type: "electric" });
  assert.equal(pressed.state.mode, "electric");
  assert.equal(pressed.plan, "force-off");
});

test("Battery Reserve lets go at 16 and sends no mode, the same way Battery lets go at 22", () => {
  const low = stepDrive(drive({ mode: "electric", boost: true, phase: "battery", soc: 40, previousPlan: "force-off" }), { type: "soc", soc: 15.9 });
  assert.equal(low.state.boost, true);
  assert.equal(low.state.mode, "off");
  assert.equal(low.state.phase, "battery");
  assert.equal(low.state.previousPlan, "none");
  assert.equal(low.state.spent, true);
  assert.equal(low.plan, "release");
  const held = stepDrive(drive({ mode: "engine", phase: "engine", boost: true, soc: 40, previousPlan: "none" }), { type: "soc", soc: 15.5 });
  assert.equal(held.state.boost, true);
  assert.equal(held.state.mode, "off");
  assert.equal(held.state.phase, "battery");
  assert.equal(held.plan, "none");
  const at16 = stepDrive(drive({ mode: "electric", boost: true, soc: 40, previousPlan: "force-off" }), { type: "soc", soc: 16 });
  assert.equal(at16.state.mode, "off");
  assert.equal(at16.state.boost, true);
  assert.equal(at16.plan, "release");
  const above = stepDrive(drive({ mode: "electric", boost: true, soc: 40, previousPlan: "force-off" }), { type: "soc", soc: 16.1 });
  assert.equal(above.state.mode, "electric");
  assert.equal(above.state.boost, true);
  assert.equal(above.plan, "force-off");
});

test("boost on, soc 30, a stale lockUntil does not block Electric", () => {
  const armed = stepDrive(drive({ mode: "engine", soc: 30, lockUntil: 47 }), { type: "boost" });
  assert.equal(armed.state.mode, "electric");
  assert.equal(armed.state.phase, "battery");
  assert.equal(armed.state.boost, true);
  assert.equal(armed.plan, "force-off");
  assert.equal(electricBlocked(armed.state), false);
  const pressed = stepDrive(drive({ soc: 30, lockUntil: 47, boost: true }), { type: "electric" });
  assert.equal(pressed.state.mode, "electric");
  assert.equal(pressed.plan, "force-off");
  const polled = stepDrive(pressed.state, { type: "soc", soc: 30 });
  assert.equal(polled.state.mode, "electric");
  assert.equal(polled.plan, "force-off");
  assert.equal(polled.state.lockUntil, 47);
});

test("engine mode does not shut off for charge power", () => {
  let result = stepDrive(drive({ mode: "engine", phase: "engine", soc: 50, previousPlan: "none" }), { type: "soc", soc: 50, kw: -50, now: 0 });
  assert.equal(result.state.mode, "engine");
  assert.equal(result.state.phase, "engine");
  assert.notEqual(result.plan, "force-off");
  result = stepDrive(result.state, { type: "soc", soc: 50, kw: -50, now: 60000 });
  assert.notEqual(result.plan, "force-off");
  assert.equal(result.state.regenOffUntil, undefined);
});

test("manual engine does not set a lock, and the two modes clear each other", () => {
  const manual = stepDrive(drive({ soc: 50 }), { type: "engine" });
  assert.equal(manual.state.mode, "engine");
  assert.equal(manual.state.phase, "engine");
  assert.equal(manual.state.lockUntil, null);
  const cleared = stepDrive(drive({ mode: "electric", phase: "battery", soc: 50, previousPlan: "force-off" }), { type: "engine" });
  assert.equal(cleared.state.mode, "engine");
  assert.equal(cleared.plan, "force-on");
  const back = stepDrive(drive({ mode: "engine", phase: "engine", soc: 50 }), { type: "electric" });
  assert.equal(back.state.mode, "electric");
  assert.equal(back.state.phase, "battery");
  assert.equal(back.plan, "force-off");
});

test("cycle holds on the battery, releases at 22, and returns at 23", () => {
  let result = stepDrive(drive({ soc: 60 }), { type: "cycle" });
  assert.equal(result.state.mode, "cycle");
  assert.equal(result.state.phase, "battery");
  assert.equal(result.plan, "force-off");
  result = stepDrive(result.state, { type: "soc", soc: 22.1 });
  assert.equal(result.state.mode, "cycle");
  assert.equal(result.state.phase, "battery");
  assert.equal(result.plan, "force-off");
  result = stepDrive(result.state, { type: "soc", soc: 22 });
  assert.equal(result.state.mode, "cycle");
  assert.equal(result.state.phase, "engine");
  assert.equal(result.state.lockUntil, null);
  assert.equal(result.plan, "force-on");
  result = stepDrive(result.state, { type: "soc", soc: 22.5 });
  assert.equal(result.state.phase, "engine");
  assert.equal(result.state.mode, "cycle");
  assert.equal(result.plan, "force-on");
  result = stepDrive(result.state, { type: "soc", soc: 23 });
  assert.equal(result.state.phase, "engine");
  assert.equal(result.plan, "force-on");
  assert.notEqual(result.plan, "release");
  result = stepDrive(result.state, { type: "soc", soc: 23 });
  assert.equal(result.state.phase, "battery");
  assert.equal(result.plan, "force-off");
  assert.notEqual(result.plan, "release");
  assert.equal(result.state.lockUntil, null);
  result = stepDrive(result.state, { type: "soc", soc: 22.5 });
  assert.equal(result.state.phase, "battery");
  assert.equal(result.plan, "force-off");
});

test("cycle with Battery Reserve on lets go at 16 and sends no mode", () => {
  let result = stepDrive(drive({ soc: 60, boost: true }), { type: "cycle" });
  assert.equal(result.state.boost, true);
  assert.equal(result.state.phase, "battery");
  assert.equal(result.plan, "force-off");
  result = stepDrive(result.state, { type: "soc", soc: 16 });
  assert.equal(result.state.boost, true);
  assert.equal(result.state.mode, "off");
  assert.equal(result.state.phase, "battery");
  assert.equal(result.plan, "release");
  result = stepDrive(result.state, { type: "soc", soc: 10 });
  assert.equal(result.state.mode, "off");
  assert.equal(result.state.boost, true);
  assert.equal(result.plan, "none");
});

test("one sample at 23 stays force-on until the next sample at 23", () => {
  const entered = stepDrive(drive({ mode: "cycle", phase: "battery", soc: 50, previousPlan: "force-off" }), { type: "soc", soc: 22 });
  assert.equal(entered.state.phase, "engine");
  assert.equal(entered.plan, "force-on");
  const once = stepDrive(entered.state, { type: "soc", soc: 23 });
  assert.equal(once.state.phase, "engine");
  assert.equal(once.plan, "force-on");
  assert.notEqual(once.plan, "release");
  assert.equal(forceOnCommands().commands.at(-1), FORCE_ON);
  assert.equal(FORCE_ON, "AE 31 06 00 00 00 00");
  const twice = stepDrive(once.state, { type: "soc", soc: 23 });
  assert.equal(twice.state.phase, "battery");
  assert.equal(twice.plan, "force-off");
  assert.notEqual(twice.plan, "release");
  const high = stepDrive(entered.state, { type: "soc", soc: 23 });
  const dropped = stepDrive(high.state, { type: "soc", soc: 22 });
  assert.equal(dropped.state.phase, "engine");
  assert.equal(dropped.plan, "force-on");
  assert.notEqual(dropped.plan, "release");
  const again = stepDrive(dropped.state, { type: "soc", soc: 23 });
  assert.equal(again.state.phase, "engine");
  assert.equal(again.plan, "force-on");
});

test("a stretch end does not replay the last charge", () => {
  const once = stepDrive(drive({ mode: "cycle", phase: "engine", soc: 48, previousPlan: "force-on" }), { type: "soc", soc: 49 });
  assert.equal(once.state.phase, "engine");
  assert.equal(once.plan, "force-on");
  const twice = stepDrive(once.state, { type: "soc", soc: 49 });
  assert.equal(twice.state.phase, "battery");
  assert.equal(twice.plan, "force-off");
  assert.equal(freshCharge(46), true);
  assert.equal(freshCharge(0), true);
  assert.equal(freshCharge(null), false);
  assert.equal(freshCharge(undefined), false);
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const reply = app.slice(app.indexOf("const parsed = timedOut"), app.indexOf("function startPoll"));
  assert.equal(reply.includes("freshCharge(parsed.soc)"), true);
  assert.equal(reply.includes("wasActive && !floor.active"), false);
  assert.equal(reply.includes("applyDrive({ type: \"soc\", soc: state.soc })"), true);
  const fresh = reply.slice(reply.indexOf("if (freshCharge(parsed.soc))"), reply.indexOf("paintLive();"));
  assert.equal(fresh.includes("applyDrive"), true);
  assert.equal(fresh.includes('driveEnact(finalPlan(keptPlan()), job.tag === "rpm" && !timedOut)'), true);
  assert.equal(fresh.indexOf("applyDrive"), fresh.lastIndexOf("applyDrive"));
});

test("boost on while engine is showing selects electric", () => {
  const fromEngine = stepDrive(drive({ mode: "engine", phase: "engine", soc: 30 }), { type: "boost" });
  assert.equal(fromEngine.state.mode, "electric");
  assert.equal(fromEngine.state.boost, true);
  assert.equal(fromEngine.plan, "force-off");
  const fromCycle = stepDrive(drive({ mode: "cycle", phase: "engine", soc: 40, previousPlan: "none" }), { type: "boost" });
  assert.equal(fromCycle.state.mode, "electric");
  assert.equal(fromCycle.state.phase, "battery");
  assert.equal(fromCycle.state.boost, true);
  assert.equal(fromCycle.plan, "force-off");
  const batteryPhase = stepDrive(drive({ mode: "cycle", phase: "battery", soc: 50, boost: false, previousPlan: "force-off" }), { type: "boost" });
  assert.equal(batteryPhase.state.mode, "electric");
  assert.equal(batteryPhase.state.phase, "battery");
  assert.equal(batteryPhase.state.boost, true);
  assert.equal(batteryPhase.plan, "force-off");
  const at21 = stepDrive(drive({ mode: "engine", phase: "engine", soc: 21 }), { type: "boost" });
  assert.equal(at21.state.boost, true);
  assert.equal(at21.state.mode, "electric");
  assert.equal(at21.state.phase, "battery");
  assert.equal(at21.plan, "force-off");
  const fromOff = stepDrive(drive({ mode: "off", soc: 80 }), { type: "boost" });
  assert.equal(fromOff.state.boost, true);
  assert.equal(fromOff.state.mode, "electric");
  assert.equal(fromOff.plan, "force-off");
  const unread = stepDrive(drive({ mode: "engine", phase: "engine", soc: null }), { type: "boost" });
  assert.equal(unread.state.mode, "electric");
  assert.equal(unread.state.boost, true);
  assert.equal(unread.plan, "force-off");
});

test("a second press of Battery Reserve turns it off and stops the hold", () => {
  const on = stepDrive(drive({ mode: "engine", phase: "engine", soc: 40, previousPlan: "none" }), { type: "boost" });
  assert.equal(on.state.boost, true);
  assert.equal(on.state.mode, "electric");
  assert.equal(on.plan, "force-off");
  const off = stepDrive(on.state, { type: "boost" });
  assert.equal(off.state.boost, false);
  assert.equal(off.state.mode, "off");
  assert.equal(off.plan, "release");
  assert.equal(off.state.previousPlan, "none");
});

test("boost pressed at 16 selects Electric, and the next sample at 16 lets it go", () => {
  const pressed = stepDrive(drive({ mode: "cycle", phase: "engine", soc: 16, boost: false, previousPlan: "none" }), { type: "boost" });
  assert.equal(pressed.state.boost, true);
  assert.equal(pressed.state.mode, "electric");
  assert.equal(pressed.plan, "force-off");
  const again = stepDrive(pressed.state, { type: "soc", soc: 16 });
  assert.equal(again.state.boost, true);
  assert.equal(again.state.mode, "off");
  assert.equal(again.state.phase, "battery");
  assert.equal(again.plan, "release");
  assert.equal(again.state.lockUntil, null);
});

test("restorePhase keeps a cycle charge in the engine phase", () => {
  assert.equal(restorePhase("cycle", "engine"), "engine");
  assert.equal(restorePhase("cycle", "battery"), "battery");
  assert.equal(restorePhase("engine", "battery"), "engine");
  assert.equal(restorePhase("electric", "engine"), "battery");
});

test("cycle at 22.5 starts on the battery and stays there until 22", () => {
  let result = stepDrive(drive({ soc: 22.5, lockUntil: 50 }), { type: "cycle" });
  assert.equal(result.state.mode, "cycle");
  assert.equal(result.state.phase, "battery");
  assert.equal(result.plan, "force-off");
  assert.equal(result.state.lockUntil, 50);
  result = stepDrive(result.state, { type: "soc", soc: 22.5 });
  assert.equal(result.state.phase, "battery");
  assert.equal(result.plan, "force-off");
  result = stepDrive(result.state, { type: "soc", soc: 22 });
  assert.equal(result.state.phase, "engine");
  assert.equal(result.plan, "force-on");
  assert.equal(result.state.lockUntil, 50);
});

test("a stale lock does not block the cycle return at 49 or bounce it off", () => {
  let result = stepDrive(drive({
    mode: "cycle",
    phase: "engine",
    soc: 48.5,
    lockUntil: 50,
    previousPlan: "none",
  }), { type: "soc", soc: 49 });
  assert.equal(result.state.mode, "cycle");
  assert.equal(result.state.phase, "engine");
  assert.equal(result.plan, "force-on");
  assert.equal(result.state.lockUntil, 50);
  result = stepDrive(result.state, { type: "soc", soc: 49 });
  assert.equal(result.state.mode, "cycle");
  assert.equal(result.state.phase, "battery");
  assert.equal(result.plan, "force-off");
  assert.equal(result.state.lockUntil, 50);
  result = stepDrive(result.state, { type: "soc", soc: 49 });
  assert.equal(result.state.mode, "cycle");
  assert.equal(result.state.phase, "battery");
  assert.equal(result.plan, "force-off");
  assert.equal(result.state.lockUntil, 50);
  const boost = stepDrive(drive({
    mode: "cycle",
    phase: "engine",
    boost: true,
    soc: 22.5,
    lockUntil: 47,
    previousPlan: "none",
  }), { type: "soc", soc: 23 });
  assert.equal(boost.state.mode, "electric");
  assert.equal(boost.state.boost, true);
  assert.equal(boost.state.phase, "battery");
  assert.equal(boost.plan, "force-off");
  assert.equal(boost.state.lockUntil, 47);
});

test("cycle with an empty charge reading holds the battery and leaves the engine phase alone", () => {
  const pressed = stepDrive(drive({ soc: null }), { type: "cycle" });
  assert.equal(pressed.state.mode, "cycle");
  assert.equal(pressed.state.phase, "battery");
  assert.equal(pressed.state.soc, null);
  assert.equal(pressed.plan, "force-off");

  const held = stepDrive(pressed.state, { type: "soc", soc: null });
  assert.equal(held.state.mode, "cycle");
  assert.equal(held.state.phase, "battery");
  assert.equal(held.state.soc, null);
  assert.equal(held.state.previousPlan, "force-off");
  assert.equal(held.plan, "force-off");

  const engine = stepDrive(drive({
    mode: "cycle",
    phase: "engine",
    soc: null,
    previousPlan: "none",
  }), { type: "soc", soc: null });
  assert.equal(engine.state.mode, "cycle");
  assert.equal(engine.state.phase, "engine");
  assert.equal(engine.state.soc, null);
  assert.notEqual(engine.plan, "force-off");

  const row = drive();
  delete row.soc;
  const omitted = stepDrive(row, { type: "cycle" });
  assert.equal(omitted.state.phase, "battery");
  assert.equal(omitted.state.soc, null);
  assert.equal(omitted.plan, "force-off");
  const omittedPoll = stepDrive(omitted.state, { type: "soc" });
  assert.equal(omittedPoll.state.phase, "battery");
  assert.equal(omittedPoll.state.soc, null);
  assert.equal(omittedPoll.plan, "force-off");
  const running = drive({ mode: "cycle", phase: "engine", previousPlan: "none" });
  delete running.soc;
  const omittedEngine = stepDrive(running, { type: "soc" });
  assert.equal(omittedEngine.state.mode, "cycle");
  assert.equal(omittedEngine.state.phase, "engine");
  assert.equal(omittedEngine.state.soc, null);
  assert.notEqual(omittedEngine.plan, "force-off");
});

test("leaving cycle keeps the phase it was in", () => {
  const battery = stepDrive(drive({ mode: "cycle", phase: "battery", soc: 40, previousPlan: "force-off" }), { type: "cycle" });
  assert.equal(battery.state.mode, "electric");
  assert.equal(battery.state.phase, "battery");
  assert.equal(battery.plan, "force-off");
  const running = stepDrive(drive({ mode: "cycle", phase: "engine", soc: 28, previousPlan: "none" }), { type: "cycle" });
  assert.equal(running.state.mode, "engine");
  assert.equal(running.state.phase, "engine");
  assert.notEqual(running.plan, "force-off");
});

test("cycle under the floor does not release unless a hold was on", () => {
  const locked = stepDrive(drive({ mode: "off", soc: 22, lockUntil: 26, previousPlan: "none" }), { type: "cycle" });
  assert.equal(locked.state.mode, "cycle");
  assert.equal(locked.state.phase, "engine");
  assert.equal(locked.plan, "force-on");
  const fromEngine = stepDrive(drive({ mode: "engine", soc: 20, previousPlan: "none" }), { type: "cycle" });
  assert.equal(fromEngine.plan, "force-on");
  const held = stepDrive(drive({ mode: "electric", phase: "battery", soc: 20, previousPlan: "force-off" }), { type: "cycle" });
  assert.equal(held.state.mode, "cycle");
  assert.equal(held.state.phase, "engine");
  assert.equal(held.plan, "force-on");
});

test("cycle during the lock does not enter the battery phase", () => {
  const pressed = stepDrive(drive({ soc: 22, lockUntil: 26 }), { type: "cycle" });
  assert.equal(pressed.state.mode, "cycle");
  assert.equal(pressed.state.phase, "engine");
  const held = stepDrive(drive({ mode: "cycle", phase: "engine", soc: 22, lockUntil: 26 }), { type: "soc", soc: 22 });
  assert.equal(held.state.phase, "engine");
  assert.notEqual(held.plan, "force-off");
});

test("engine frames are the two published payloads", () => {
  assert.equal(dataByteCount(TESTER), 1);
  assert.equal(dataByteCount(FORCE_OFF), 7);
  assert.equal(dataByteCount(FORCE_ON), 7);
  assert.equal(dataByteCount(RELEASE), 7);
  assert.deepEqual(holdCommands().commands, ["ATSH 7E1", "3E", FORCE_OFF]);
  assert.deepEqual(forceOnCommands().commands, ["ATSH 7E1", "3E", FORCE_ON]);
  assert.deepEqual(releaseCommands(), ["ATSH 7E1", TESTER, RELEASE]);
  const src = readFileSync(new URL("../js/protocol.js", import.meta.url), "utf8");
  const payloads = src.match(/AE[ 0-9A-F]+/g);
  assert.deepEqual(payloads, ["AE 31 05 00 00 00 00", "AE 31 06 00 00 00 00", "AE 00 00 00 00 00 00"]);
  assert.equal(holdFloor(true), 16);
  assert.equal(holdFloor(false), 22);
  assert.equal(src.includes("? 16 : 22"), true);
  assert.equal(src.includes("? 22 : 48"), false);
  assert.equal(src.includes("soc >= 55"), false);
  assert.equal(src.includes("floor + 1"), true);
  assert.equal(src.includes("soc + 2"), false);
  assert.equal(src.includes("engineKnown"), true);
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  assert.equal(app.includes('setItem("voltpanel.lockUntil"'), false);
  assert.equal(app.includes('removeItem("voltpanel.lockUntil")'), true);
  assert.equal(app.includes("protocol.js?v=71"), true);
  assert.equal(app.includes('enact("force-on", true, stopHold)'), true);
  assert.equal(app.includes('if (fromFloor) considerOn(true);'), true);
  assert.equal(app.includes("01 49"), true);
  assert.equal(app.includes("floorBus"), false);
  assert.equal(src.includes("floorBus"), false);
  assert.equal(app.includes("stretchOn"), false);
  assert.equal(app.includes("considerOn"), true);
  assert.equal(app.includes('if (plan === "force-on") return'), false);
  assert.equal(app.includes("holdGate"), true);
  assert.equal(app.includes("engineKnown"), false);
  const refused = app.slice(app.indexOf('job.tag === "hold" && !timedOut'), app.indexOf('job.tag === "on"'));
  assert.equal(refused.includes("asserted = false"), false);
  assert.equal(refused.includes('busKind = "none"'), false);
  assert.equal(refused.includes("onHoldRefused(queue, false)"), true);
  assert.equal(src.includes("enginePlan"), false);
  assert.equal(src.includes("regen"), false);
  assert.equal(/\b2200\b/.test(src), false);
  assert.equal(/\b1400\b/.test(src), false);
  assert.equal(/setpoint/i.test(src), false);
});

test("engine mode in the 45% band sends the engine-on command and quietPlan does not", () => {
  assert.equal(quietPlan({ mode: "off" }), "none");
  assert.equal(quietPlan({ mode: "off", soc: null, rpm: 0, kw: 0, boost: false }), "none");

  const running = { mode: "engine", phase: "engine", soc: 50, boost: false, lockUntil: null, now: 1000 };
  assert.equal(quietPlan({ ...running, rpm: 4000 }), "none");
  assert.equal(quietPlan({ ...running, soc: 50, rpm: 4000, kw: 18 }), "none");
  assert.equal(quietPlan({ ...running, rpm: 2400, kw: 18 }), "none");
  assert.equal(quietPlan({ ...running, rpm: 0, kw: 40 }), "none");
  assert.equal(quietPlan({ ...running, rpm: 0, kw: -40 }), "none");
  assert.equal(quietPlan({ ...running, rpm: 2400, kw: -50 }), "none");
  assert.equal(quietPlan({ ...running, forceOnOk: false, rpm: 2400 }), "none");
  assert.equal(quietPlan({ ...running, forceOnOk: false, rpm: 4000 }), "none");
  assert.equal(quietPlan({ ...running, soc: 20, rpm: 4000 }), "none");
  assert.equal(quietPlan({ ...running, boost: true, soc: 18, rpm: 4000 }), "none");
  assert.equal(quietPlan({ ...running, boost: true, soc: 50, rpm: 0, kw: -10 }), "none");
  assert.equal(quietPlan({ ...running, soc: 25, lockUntil: 27, rpm: 4000 }), "none");
  assert.equal(quietPlan({ mode: "cycle", phase: "engine", soc: 28, rpm: 4000 }), "none");
  assert.equal(quietPlan({ mode: "cycle", phase: "engine", rpm: 1400 }), "none");
  assert.equal(quietPlan({ mode: "cycle", phase: "battery", rpm: 4000 }), "none");
  assert.equal(quietPlan({ mode: "electric", rpm: 0 }), "none");
  assert.equal(quietPlan({ ...running, soc: null, rpm: 4000 }), "none");

  let cycle = stepDrive(drive({ soc: 60 }), { type: "cycle" });
  cycle = stepDrive(cycle.state, { type: "soc", soc: 22 });
  assert.equal(cycle.state.phase, "engine");
  assert.equal(cycle.plan, "force-on");
  assert.equal(quietPlan({ ...cycle.state, soc: 22, rpm: 4000, kw: -40 }), "none");
  cycle = stepDrive(cycle.state, { type: "soc", soc: 22.5 });
  assert.equal(cycle.state.phase, "engine");
  assert.equal(cycle.state.mode, "cycle");
  assert.equal(quietPlan({ ...cycle.state, soc: 22.5, rpm: 2400, kw: 10 }), "none");
  cycle = stepDrive(cycle.state, { type: "soc", soc: 23 });
  assert.equal(cycle.state.phase, "engine");
  assert.equal(cycle.plan, "force-on");
  assert.equal(quietPlan({ ...cycle.state, soc: 23, rpm: 0 }), "none");
  cycle = stepDrive(cycle.state, { type: "soc", soc: 23 });
  assert.equal(cycle.state.phase, "battery");
  assert.equal(cycle.plan, "force-off");
  assert.equal(quietPlan({ ...cycle.state, soc: 23, rpm: 0 }), "none");

  const stopped = onHoldRefused([
    { cmd: "3E", tag: "hold" },
    { cmd: FORCE_OFF, tag: "hold" },
    { cmd: "01 0C", tag: "rpm" },
  ], true);
  assert.deepEqual(stopped.commands, ["ATSH 7E1", TESTER, RELEASE]);
  assert.equal(stopped.commands.includes(FORCE_ON), false);
  assert.equal(quietPlan({ mode: "engine", phase: "engine", forceOnOk: false, rpm: 4000, soc: 50 }), "none");
  const refused = stepDrive(drive({ mode: "electric", phase: "battery", soc: 40, previousPlan: "force-off" }), { type: "refuse" });
  assert.equal(refused.state.mode, "electric");
  assert.equal(refused.plan, "force-off");
  assert.notEqual(refused.plan, "release");
  const quiet = stepDrive(drive({ mode: "off", previousPlan: "force-off" }), { type: "refuse" });
  assert.equal(quiet.state.mode, "off");
  assert.equal(quiet.plan, "release");
});

test("attach sends no module frame for any mode", () => {
  assert.deepEqual(attachRelease({ mode: "off" }), []);
  assert.deepEqual(attachRelease({ mode: "electric", phase: "battery", soc: 50 }), []);
  assert.deepEqual(attachRelease({ mode: "cycle", phase: "battery", soc: 32 }), []);
  assert.deepEqual(attachRelease({ mode: "engine", phase: "engine", soc: 50, rpm: 4000 }), []);
  assert.deepEqual(attachRelease({ mode: "engine", phase: "engine", soc: null, rpm: 0 }), []);
  assert.deepEqual(attachRelease({ mode: "cycle", phase: "engine", soc: 24, rpm: 4000 }), []);
  assert.deepEqual(attachRelease({ mode: "cycle", phase: "engine", soc: 31.9 }), []);
  assert.equal(attachRelease({ mode: "engine", soc: 50 }).includes(FORCE_ON), false);
  assert.equal(quietPlan({ mode: "engine", phase: "engine", soc: 50, rpm: 4000 }), "none");
  assert.equal(quietPlan({ mode: "cycle", phase: "engine", soc: 24, rpm: 2400 }), "none");
});

test("a negative reply clears the hold without a sentence", () => {
  assert.equal(holdRefused("7F AE 11"), true);
  assert.equal(holdRefused("02 6E 31"), false);
  assert.equal(holdRefused("NO DATA"), false);
  const queued = [
    { cmd: "3E", tag: "hold" },
    { cmd: "AE 31 05 00 00 00 00", tag: "hold" },
    { cmd: "01 0C", tag: "rpm" },
  ];
  const stopped = onHoldRefused(queued, true);
  assert.deepEqual(stopped.queue, [{ cmd: "01 0C", tag: "rpm" }]);
  assert.equal(stopped.asserted, false);
  assert.equal(stopped.electric, false);
  assert.equal(stopped.note, undefined);
  assert.deepEqual(stopped.commands, ["ATSH 7E1", TESTER, RELEASE]);
  assert.deepEqual(onHoldRefused(queued, false).commands, []);
  const src = readFileSync(new URL("../js/protocol.js", import.meta.url), "utf8");
  assert.equal(src.includes('"Reserve"'), false);
  assert.equal(src.includes('"Refused"'), false);
});

test("pid decode and silent fuel", () => {
  const live = parseReply("41 0C 17 70\r41 0D 64\r41 5E 00 14\r41 10 03 E8\r41 5B 80\r62 24 29 5A 00\r62 24 14 01 90");
  assert.equal(live.rpm, 1500);
  assert.equal(live.speedKmh, 100);
  assert.equal(live.fuelLph, 1);
  assert.equal(live.mafGs, 10);
  assert.equal(live.voltage, 360);
  assert.equal(live.current, 20);
  assert.ok(live.soc > 50);
  assert.deepEqual(parseReply("NO DATA"), {});
  assert.deepEqual(parseReply("7F 01 5E 11"), {});
});

test("mpg stays MPG, zero when stopped, and finite from a fuel sample", () => {
  assert.deepEqual(economy({ speedKmh: 0, fuelKnown: true, fuelLph: 1 }), { label: "MPG", value: 0 });
  const moving = economy({ speedKmh: 100, fuelKnown: true, fuelLph: 1, mafKnown: true, mafGs: 20 });
  assert.equal(moving.label, "MPG");
  assert.equal(Number.isFinite(moving.value), true);
  assert.ok(moving.value > 0);
  assert.equal(JSON.stringify(moving).includes("MPGe"), false);
  const maf = economy({ speedKmh: 100, rpm: 1500, fuelKnown: false, mafKnown: true, mafGs: 5 });
  assert.equal(maf.label, "MPG");
  assert.equal(Number.isFinite(maf.value), true);
  assert.equal(economy({ speedKmh: 100, fuelKnown: true, fuelLph: 0 }).value, null);
  assert.equal(economy({ speedKmh: 100, rpm: 0, fuelKnown: false, mafKnown: false }).value, null);
  assert.equal(economy({ speedKmh: 100, fuelKnown: false, mafKnown: false }).value, null);
  assert.equal(economy({ speedKmh: 100, rpm: 400, fuelKnown: false, mafKnown: false }).value, null);
  assert.equal(economy({ speedKmh: 100, rpm: 1800, fuelKnown: false, mafKnown: false }).value, null);
  const rate = economy({ speedKmh: 100, fuelKnown: true, fuelLph: 1 });
  assert.ok(rate.value > 0);
  assert.ok(rate.value <= 250);
  assert.notEqual(rate.value, 40);
  const src = readFileSync(new URL("../js/protocol.js", import.meta.url), "utf8");
  assert.equal(src.includes("MPGe"), false);
});

test("moving with rpm 0 and no fuel answer is blank", () => {
  assert.equal(economy({ speedKmh: 100, rpm: 0, fuelKnown: false, mafKnown: false }).value, null);
  assert.equal(economy({ speedKmh: 16, rpm: 0 }).value, null);
  assert.equal(economy({ speedKmh: 100, rpm: 399, fuelLph: 0.04, fuelKnown: true }).value, null);
  const coast = economy({ speedKmh: 100, rpm: 800, fuelKnown: true, fuelLph: 0.01 });
  assert.equal(Number.isFinite(coast.value), true);
  assert.ok(coast.value > 0);
  assert.ok(coast.value <= 250);
  assert.equal(economy({ speedKmh: 100, rpm: 800, fuelKnown: true, fuelLph: 0 }).value, 250);
  const lowMaf = economy({ speedKmh: 100, rpm: 900, fuelKnown: false, mafKnown: true, mafGs: 0.1 });
  assert.equal(Number.isFinite(lowMaf.value), true);
  assert.ok(lowMaf.value <= 250);
  const electricFuel = economy({ speedKmh: 100, rpm: 0, fuelKnown: true, fuelLph: 1 });
  assert.equal(Number.isFinite(electricFuel.value), true);
  assert.ok(electricFuel.value > 0 && electricFuel.value <= 250);
  const kept = noteVoltFuel({ mafKnown: true, mafGs: 4, fuelKnown: true, fuelLph: 1, askFuel: true }, "NO DATA", false);
  assert.equal(kept.askFuel, false);
  assert.equal(kept.fuelKnown, false);
  assert.equal(kept.mafKnown, true);
  assert.equal(kept.mafGs, 4);
  const timed = noteVoltFuel({ mafKnown: true, mafGs: 4, askFuel: true }, "", true);
  assert.equal(timed.askFuel, false);
  assert.equal(timed.mafKnown, true);
});

test("rpm at least 400 with both sources refused is null", () => {
  assert.equal(economy({ speedKmh: 100, rpm: 400, fuelKnown: false, mafKnown: false }).value, null);
  assert.equal(economy({ speedKmh: 100, rpm: 900, fuelKnown: false, mafKnown: false, mafGs: null }).value, null);
  const airflow = economy({ speedKmh: 100, rpm: 900, fuelKnown: false, mafKnown: true, mafGs: 5 });
  assert.equal(Number.isFinite(airflow.value), true);
});

test("a timeout discards the next prompt", () => {
  assert.equal(promptAfterTimeout(true), true);
  const late = takePrompt(promptAfterTimeout(true), "NO DATA\r>");
  assert.equal(late.text, "");
  assert.equal(late.discardNext, false);
  const kept = takePrompt(false, "41 10 03 E8\r>");
  assert.equal(kept.text.includes("41 10"), true);
});

test("only the two published radio services", () => {
  assert.equal(BLE_SERVICES.length, 2);
  assert.ok(BLE_SERVICES.every((id) => !id.includes("ffe0") && !id.includes("6e400001")));
});

test("60 mph for 60s at rpm 0 adds 1.0 mile to trip and to electric miles", () => {
  const next = tripStep({ miles: 0, electricMiles: 0 }, { mph: 60, rpm: 0, dt: 60 });
  assert.equal(next.miles, 1);
  assert.equal(next.electricMiles, 1);
  const slow = tripStep({ miles: 2, electricMiles: 1 }, { mph: 0.99, rpm: 0, dt: 60 });
  assert.equal(slow.miles, 2);
  assert.equal(slow.electricMiles, 1);
});

test("60 mph for 60s at rpm 2000 adds 1.0 trip mile and 0 electric miles", () => {
  const next = tripStep({ miles: 0, electricMiles: 0 }, { mph: 60, rpm: 2000, dt: 60 });
  assert.equal(next.miles, 1);
  assert.equal(next.electricMiles, 0);
  const edge = tripStep({ miles: 0, electricMiles: 0 }, { mph: 60, rpm: 399, dt: 60 });
  assert.equal(edge.miles, 1);
  assert.equal(edge.electricMiles, 1);
  const running = tripStep({ miles: 0, electricMiles: 0 }, { mph: 60, rpm: 400, dt: 60 });
  assert.equal(running.miles, 1);
  assert.equal(running.electricMiles, 0);
});

test("rpm null adds trip miles and does not add electric miles", () => {
  const next = tripStep({ miles: 0, electricMiles: 0 }, { mph: 60, rpm: null, dt: 60 });
  assert.equal(next.miles, 1);
  assert.equal(next.electricMiles, 0);
});

test("a 61s gap adds nothing", () => {
  const next = tripStep({ miles: 4, electricMiles: 2 }, { mph: 60, rpm: 0, dt: 61 });
  assert.equal(next.miles, 4);
  assert.equal(next.electricMiles, 2);
});

test("reset zeros both", () => {
  assert.deepEqual(clearedTrip(), { miles: 0, electricMiles: 0 });
  assert.deepEqual(tripRecord({ miles: 3.5, electricMiles: 1.25, rpm: 1800, speedKmh: 90 }), {
    miles: 3.5,
    electricMiles: 1.25,
  });
});

test("dtc bytes match the gauge decoder", () => {
  assert.equal(decodeDtcBytes(0x03, 0x01), "P0301");
  assert.deepEqual(parseDtcResponse("43 01 03 01"), ["P0301"]);
  assert.deepEqual(parseDtcResponse("43 00"), []);
  assert.equal(parseDtcResponse("NO DATA"), null);
});

test("engine known is spin, motion with a finite rpm, or an earlier proof", () => {
  assert.equal(engineKnown({}), false);
  assert.equal(engineKnown({ rpm: 0 }), false);
  assert.equal(engineKnown({ rpm: 0, speedKmh: 0 }), false);
  assert.equal(engineKnown({ rpm: 400 }), true);
  assert.equal(engineKnown({ rpm: 0, speedKmh: 1 }), true);
  assert.equal(engineKnown({ proved: true }), true);
  assert.equal(holdCommands().commands.includes(FORCE_ON), false);
});

test("hold gate is stopped, a start, or two running samples", () => {
  assert.equal(holdGate(null, undefined), "wait");
  assert.equal(holdGate(null, null), "wait");
  assert.equal(holdGate(0, NaN), "wait");
  assert.equal(holdGate(null, 0), "hold");
  assert.equal(holdGate(0, 0), "hold");
  assert.equal(holdGate(200, 0), "release");
  assert.equal(holdGate(399, 0), "release");
  assert.equal(holdGate(400, 0), "hold");
  assert.equal(holdGate(800, 0), "hold");
  assert.equal(holdGate(0, 200), "release");
  assert.equal(holdGate(200, 399), "release");
  assert.equal(holdGate(0, 400), "wait");
  assert.equal(holdGate(400, 800), "hold");
  assert.equal(holdGate(800, 800), "hold");
  assert.equal(holdGate(null, 400), "wait");
  assert.equal(engineKnown({ rpm: 200, speedKmh: 10 }), true);
  assert.equal(holdGate(0, 200), "release");
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const hold = app.slice(app.indexOf("function considerHold"), app.indexOf("function enact"));
  assert.equal(hold.includes("holdGate(previousRpm, proofRpm)"), true);
  assert.equal(hold.includes("proofRpm === 0"), true);
  assert.equal(hold.includes("engineKnown"), false);
  assert.equal(hold.includes("speed"), false);
  assert.equal(hold.includes('enact("release")'), false);
  assert.equal(hold.includes("considerOn"), false);
  assert.equal(app.includes("previousRpm = proofRpm"), true);
  const cleared = app.slice(app.indexOf("function clearProof"), app.indexOf("function onLinkDrop"));
  assert.equal(cleared.includes("previousRpm = null"), true);
  assert.equal(cleared.includes("proofRpm = null"), true);
});

function floorDown(state, pedal) {
  return floorAssist(state, { type: "pedal", pedalPct: pedal, now: 0 }).state;
}

test("pedal byte 243 is floored and 242 is not", () => {
  assert.ok(decodePedal(243) >= 95);
  assert.ok(decodePedal(242) < 95);
  assert.equal(parseReply("41 49 F3").pedalPct, decodePedal(0xf3));
  assert.ok(decodePedal(0xb2) < FLOOR_PCT);
  assert.ok(decodePedal(0xb3) >= FLOOR_PCT);
  assert.equal(parseReply("41 49 00").pedalPct, 0);
  assert.equal(parseReply("41 49 00\r41 49 F3").pedalPct, decodePedal(0xf3));
  assert.equal(replySilent("41 49 F3"), false);
  assert.equal(replySilent("7F 01 49 11"), true);
});

test("empty floor and one speed sample do not start the engine", () => {
  assert.equal(floorAssist(emptyFloor(), { type: "tick", now: 0 }).plan, "none");
  const down = floorDown(emptyFloor(), 100);
  const once = floorAssist(down, { type: "speed", speedKmh: 40, now: 1000 });
  assert.equal(once.plan, "none");
  assert.equal(once.state.samples, 1);
});

test("the floored curve never puts the engine-on frame on the bus, at any charge", () => {
  let state = floorDown(emptyFloor(), 100);
  state = floorAssist(state, { type: "speed", speedKmh: 64, now: 1000 }).state;
  const stuck = floorAssist(state, { type: "speed", speedKmh: 64, now: 2500 });
  assert.equal(stuck.plan, "engine");
  assert.equal(stuck.state.active, true);
  // The curve may run only above the floor. Battery Reserve never runs it at all.
  assert.equal(floorCommandsEngine(false, 50), true);
  assert.equal(floorCommandsEngine(false, 23), true);
  assert.equal(floorCommandsEngine(false, 22), false);
  assert.equal(floorCommandsEngine(false, 30), true);
  assert.equal(floorCommandsEngine(false, 10), false);
  assert.equal(floorCommandsEngine(false, null), true);
  assert.equal(floorCommandsEngine(true, 60), false);
  assert.equal(floorCommandsEngine(true, 30), false);
  assert.equal(floorCommandsEngine(true, 22), false);
  assert.equal(floorCommandsEngine(true, 21), false);
  assert.equal(floorCommandsEngine(true, null), false);
  const plain = stepDrive(drive({ mode: "engine", phase: "engine", soc: 50, previousPlan: "none" }), { type: "soc", soc: 50 });
  assert.equal(plain.plan, "force-on");
  assert.equal(plain.state.previousPlan, "force-on");
  const bandExit = stepDrive(drive({ mode: "engine", phase: "engine", soc: 50, previousPlan: "force-off" }), { type: "soc", soc: 50 });
  assert.equal(bandExit.plan, "force-on");
  assert.equal(floorFace("electric", "battery", true).engine, true);
  assert.equal(floorFace("electric", "battery", true).electric, false);
  assert.equal(floorFace("electric", "battery", false).engine, false);
  assert.equal(floorFace("cycle", "battery", true).engine, true);
  assert.equal(floorFace("cycle", "battery", true).electric, false);
  const fast = floorAssist(floorDown(emptyFloor(), 100), { type: "speed", speedKmh: 105, now: 1000 }).state;
  const still = floorAssist(fast, { type: "speed", speedKmh: 105, now: 2000 });
  assert.equal(still.plan, "none");
});

test("a 40 percent pedal and a one mile per hour line do not arm the stretch", () => {
  const kmh = (mph) => mph / 0.621371;
  const run = (pedal, prevMph, actualMph, dt = 1000) => {
    let state = floorDown(emptyFloor(), pedal);
    state = floorAssist(state, { type: "speed", speedKmh: kmh(prevMph), now: 0 }).state;
    return floorAssist(state, { type: "speed", speedKmh: kmh(actualMph), now: dt });
  };
  assert.equal(FLOOR_PCT, 70);
  assert.equal(run(40, 30, 30.5).plan, "none");
  const armed = run(95, 30, 32);
  assert.equal(armed.plan, "engine");
  assert.equal(armed.state.samples > 1, true);
  assert.equal(floorCommandsEngine(false, 50), true);
  assert.equal(floorCommandsEngine(true, 30), false);
  assert.equal(floorCommandsEngine(true, 22), false);
  assert.equal(run(95, 30, 40).plan, "none");
  assert.equal(run(20, 30, 30.2).plan, "none");
  assert.equal(run(95, 30, 30.2, 5000).plan, "none");
  assert.equal(run(95, 70, 70).plan, "none");
  const faster = floorAssist(armed.state, { type: "speed", speedKmh: kmh(40), now: 2000 });
  assert.equal(faster.plan, "engine");
  assert.equal(faster.state.active, true);
  assert.equal(FORCE_ON, "AE 31 06 00 00 00 00");
});

test("a floored pedal behind the 11-second curve arms the engine", () => {
  const kmh = (mph) => mph / 0.621371;
  const run = (pedal, prevMph, actualMph, dt = 1000) => {
    let state = floorDown(emptyFloor(), pedal);
    state = floorAssist(state, { type: "speed", speedKmh: kmh(prevMph), now: 0 }).state;
    return floorAssist(state, { type: "speed", speedKmh: kmh(actualMph), now: dt });
  };
  const floored = decodePedal(243);
  assert.ok(floored >= FLOOR_PCT);
  assert.ok(decodePedal(178) < FLOOR_PCT);
  assert.ok(decodePedal(179) >= FLOOR_PCT);
  const armed = run(floored, 10, 10, 1000);
  assert.equal(armed.plan, "engine");
  assert.equal(armed.state.active, true);
  assert.equal(run(69, 10, 10, 1000).plan, "none");
  assert.equal(run(floored, 10, 10, 4000).plan, "engine");
  assert.equal(run(floored, 10, 10, 4001).plan, "none");
  assert.equal(run(floored, 65, 65, 1000).plan, "none");
  const held = floorAssist(armed.state, { type: "speed", speedKmh: kmh(40), now: 2000 });
  assert.equal(held.plan, "engine");
  assert.equal(held.state.active, true);
});

test("the floor readout names the gate that stopped the engine-on frame", () => {
  const kmh = (mph) => mph / 0.621371;
  const say = (row, event) => floorWhy(row, Object.assign({ now: 1000 }, event)).why;
  const blank = floorDown(emptyFloor(), 100);
  assert.equal(say(emptyFloor(), { type: "speed", speedKmh: kmh(10) }), "noPedal");
  assert.equal(say(floorDown(emptyFloor(), 40), { type: "speed", speedKmh: kmh(10) }), "pedal");
  assert.equal(say(blank, { type: "speed" }), "noSpeed");
  assert.equal(say(blank, { type: "speed", speedKmh: kmh(10) }), "first");
  assert.equal(say(floorAssist(blank, { type: "speed", speedKmh: kmh(10), now: 0 }).state, { type: "speed", speedKmh: kmh(10), now: 6000 }), "gap");
  assert.equal(say(floorAssist(blank, { type: "speed", speedKmh: kmh(70), now: 0 }).state, { type: "speed", speedKmh: kmh(70), now: 1000 }), "top");
  assert.equal(say(floorAssist(blank, { type: "speed", speedKmh: kmh(10), now: 0 }).state, { type: "speed", speedKmh: kmh(40), now: 1000 }), "fast");
  const armed = floorAssist(floorDown(emptyFloor(), 100), { type: "speed", speedKmh: kmh(10), now: 0 });
  assert.equal(say(armed.state, { type: "speed", speedKmh: kmh(10), now: 1000 }), "armed");
  assert.equal(say(floorAssist(blank, { type: "refused", now: 500 }).state, { type: "speed", speedKmh: kmh(10), now: 1000 }), "refused");
  assert.equal(say(armed.state, { type: "speed", speedKmh: kmh(10), now: 1000, boost: true, soc: 30 }), "reserve");
  assert.equal(say(armed.state, { type: "speed", speedKmh: kmh(10), now: 1000, boost: true, soc: 16 }), "armed");
  assert.equal(say(armed.state, { type: "speed", speedKmh: kmh(10), now: 1000, boost: true }), "reserve");
});

test("the floor readout agrees with the plan floorAssist returns", () => {
  const kmh = (mph) => mph / 0.621371;
  const run = (pedal, prevMph, actualMph, dt = 1000) => {
    let state = floorDown(emptyFloor(), pedal);
    state = floorAssist(state, { type: "speed", speedKmh: kmh(prevMph), now: 0 }).state;
    const stepped = floorAssist(state, { type: "speed", speedKmh: kmh(actualMph), now: dt });
    const why = floorWhy(state, { type: "speed", speedKmh: kmh(actualMph), now: dt, boost: false, soc: 50 });
    return { stepped, why };
  };
  const floored = decodePedal(243);
  for (const [pedal, prevMph, actualMph, dt] of [
    [floored, 10, 10, 1000],
    [94, 10, 10, 1000],
    [floored, 10, 10, 4000],
    [floored, 10, 10, 4001],
    [floored, 65, 65, 1000],
    [floored, 10, 40, 1000],
    [floored, 30, 32, 1000],
    [floored, 30, 40, 1000],
  ]) {
    const { stepped, why } = run(pedal, prevMph, actualMph, dt);
    assert.equal(why.why === "armed", stepped.plan === "engine", `${pedal} ${prevMph} -> ${actualMph} in ${dt}ms`);
  }
  const first = run(floored, 10, 10, 1000);
  assert.equal(first.why.why, "armed");
  assert.ok(first.why.expectedMph > first.why.mph);
  assert.ok(Math.abs(floorWhy(emptyFloor(), { type: "speed", speedKmh: 16, now: 0 }).mph - 16 * 0.621371) < 1e-9);
  assert.equal(floorWhy(emptyFloor(), { type: "speed", speedKmh: null, now: 0 }).mph, null);
});

test("Battery needs a pack above 22 and Battery Reserve above 16, and a greyed button sends nothing", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const paint = app.slice(app.indexOf("function paintModes"), app.indexOf("function bindDepression"));
  assert.equal(paint.includes("electricBlocked({ soc: state.soc, boost: false })"), true);
  assert.equal(paint.includes("electricBlocked({ soc: state.soc, boost: true })"), true);
  const press = app.slice(app.indexOf("function pressMode"), app.indexOf("function press(type)"));
  assert.equal(press.includes('aria-disabled') , true);
  assert.equal(electricBlocked({ soc: 22, boost: false }), true);
  assert.equal(electricBlocked({ soc: 22.1, boost: false }), false);
  assert.equal(electricBlocked({ soc: 15.9, boost: true }), true);
  assert.equal(electricBlocked({ soc: 16.1, boost: true }), false);
});

test("a floored pedal above 70 lets Battery Mode go until 65", () => {
  const base = { armed: true, canRun: true, pedalPct: 84, mph: 10, rpm: 900, soc: 60 };
  const first = stepAccel(emptyAccel(), Object.assign({}, base, { now: 0 }));
  assert.equal(first.plan, "release");
  assert.equal(first.state.on, true);
  const second = stepAccel(first.state, Object.assign({}, base, { now: 1000 }));
  assert.equal(second.plan, "none");
  assert.equal(second.state.on, true);
  const early = stepAccel(second.state, Object.assign({}, base, { now: 9000 }));
  assert.equal(early.plan, "none");
  const back = stepAccel(second.state, Object.assign({}, base, { now: 11000, mph: 66 }));
  assert.equal(back.plan, "battery");
  assert.equal(back.state.on, false);
});

test("a pedal under the floor ends the accel hold and Reserve never engages", () => {
  const base = { armed: true, canRun: true, pedalPct: 84, mph: 20, rpm: 900, soc: 60 };
  const first = stepAccel(emptyAccel(), Object.assign({}, base, { now: 0 }));
  const second = stepAccel(first.state, Object.assign({}, base, { now: 1000 }));
  // The ten seconds runs from the pedal coming off the floor, not from the arm.
  const lifted = stepAccel(second.state, Object.assign({}, base, { now: 12000, pedalPct: 40 }));
  assert.equal(lifted.plan, "none");
  assert.equal(lifted.state.idle, 12000);
  const tenLater = stepAccel(lifted.state, Object.assign({}, base, { now: 22000, pedalPct: 40 }));
  assert.equal(tenLater.plan, "battery");
  assert.equal(tenLater.state.on, false);
  const reserve = stepAccel(emptyAccel(), Object.assign({}, base, { now: 0, armed: true, canRun: false, pedalPct: 84 }));
  assert.equal(reserve.plan, "none");
  assert.equal(reserve.state.on, false);
  const spent = stepAccel(first.state, Object.assign({}, base, { now: 11000, mph: 66, soc: 22 }));
  assert.equal(spent.plan, "none");
  assert.equal(spent.state.on, true);
});

test("the floored curve never puts the engine-on frame on the bus", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const src = readFileSync(new URL("../js/protocol.js", import.meta.url), "utf8");
  assert.equal(app.includes("stretchOn"), false);
  assert.equal(app.includes("floorBus"), false);
  assert.equal(src.includes("floorBus"), false);
  // The engine-on frames are the ten-second start window with a mode selected and the
  // Engine Mode hold. Reserve skips the window, and so does the dark row: a frame with
  // no mode latches in the HPCM and the car answers Engine Not Available to its own
  // engine demand until the session ends.
  const command = src.slice(src.indexOf("function linkCommand"), src.indexOf("// May the floored curve run"));
  assert.equal(command.includes("row.stretch"), false);
  assert.equal(linkCommand({ mode: "off", phase: "battery", plan: "none", starting: false, rpm: 900 }), "none");
  // The engine is running, so it has caught: the engine-off hold may go out.
  assert.equal(linkCommand({ mode: "electric", phase: "battery", plan: "force-off", starting: false, rpm: 900, previousRpm: 900, ran: true }), "force-off");
  assert.equal(linkCommand({ mode: "electric", phase: "battery", plan: "force-on", starting: false, rpm: 900 }), "none");
  // The dark row skips the start window: it sends no engine-on frame of its own.
  assert.equal(linkCommand({ mode: "off", phase: "battery", plan: "none", starting: true, rpm: 0 }), "none");
  // A selected mode still takes the window's frame.
  assert.equal(linkCommand({ mode: "electric", phase: "battery", plan: "none", starting: true, rpm: 0 }), "force-on");
  assert.equal(linkCommand({ mode: "off", phase: "battery", plan: "none", starting: true, boost: true, rpm: 0 }), "none");
});

test("a saved adapter re-attaches on first tap, like Tahoe, and puts no mode on the bus", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  // ble-link / Bluefy have no getDevices / getLiveDevice; the picker is the
  // only way back, and the saved id gates the first-tap retry like Tahoe.
  assert.equal(app.includes("getLiveDevice"), false);
  assert.equal(app.includes("async function reconnectSaved()"), true);
  const fn = app.slice(app.indexOf("async function reconnectSaved()"), app.indexOf("function disconnect()"));
  assert.equal(fn.includes("navigator.bluetooth.getDevices"), true);
  assert.equal(fn.includes('localStorage.getItem("voltpanel.device")'), true);
  assert.equal(fn.includes("await attach(saved)"), true);
  assert.equal(app.includes('addEventListener("pointerdown"'), true);
  // The drive starts empty, so the re-attach path has no mode to re-assert.
  assert.equal(app.includes("function loadDrive()"), true);
  const load = app.slice(app.indexOf("function loadDrive"), app.indexOf("function loadTrip"));
  assert.equal(load.includes('mode: "off"'), true);
  assert.equal(load.includes('previousPlan: "none"'), true);
});

test("the ten seconds is wall time from the pedal coming off the floor", () => {
  const base = { armed: true, canRun: true, pedalPct: 84, mph: 20, soc: 60 };
  const first = stepAccel(emptyAccel(), Object.assign({}, base, { now: 0 }));
  assert.equal(first.plan, "release");
  assert.equal(first.state.since, 0);
  assert.equal(first.state.idle, null);
  // Still floored: the clock has not started, however long the hold runs.
  const held = stepAccel(first.state, Object.assign({}, base, { now: 60000 }));
  assert.equal(held.plan, "none");
  assert.equal(held.state.idle, null);
  // The pedal comes off the floor. The clock starts here, not at the arm.
  const lifted = stepAccel(first.state, Object.assign({}, base, { now: 10000, pedalPct: 40 }));
  assert.equal(lifted.plan, "none");
  assert.equal(lifted.state.idle, 10000);
  const early = stepAccel(lifted.state, Object.assign({}, base, { now: 19999, pedalPct: 40 }));
  assert.equal(early.plan, "none");
  const later = stepAccel(lifted.state, Object.assign({}, base, { now: 20000, pedalPct: 40 }));
  assert.equal(later.plan, "battery");
  assert.equal(later.state.on, false);
});

test("a spent pack keeps Battery Mode off through regen until the driver presses it", () => {
  const held = stepDrive(drive({ mode: "electric", phase: "battery", soc: 60, previousPlan: "force-off" }), { type: "soc", soc: 60 });
  const dropped = stepDrive(held.state, { type: "soc", soc: 22 });
  assert.equal(dropped.state.spent, true);
  assert.equal(dropped.state.mode, "off");
  const regened = stepDrive(dropped.state, { type: "soc", soc: 70 });
  assert.equal(regened.state.mode, "off");
  assert.equal(regened.plan, "none");
  assert.equal(regened.state.spent, true);
  const pressed = stepDrive(regened.state, { type: "electric" });
  assert.equal(pressed.state.spent, false);
  assert.equal(pressed.state.mode, "electric");
  assert.equal(pressed.plan, "force-off");
  const reserve = stepDrive(dropped.state, { type: "boost" });
  assert.equal(reserve.state.spent, false);
  assert.equal(reserve.state.boost, true);
});

test("a spent pack does not get Battery Mode back from the accel hold", () => {
  const base = { armed: true, canRun: true, pedalPct: 84, mph: 66, soc: 60 };
  const first = stepAccel(emptyAccel(), Object.assign({}, base, { now: 0 }));
  const blocked = stepAccel(first.state, Object.assign({}, base, { now: 11000, spent: true }));
  assert.equal(blocked.plan, "none");
  assert.equal(blocked.state.on, true);
  const open = stepAccel(first.state, Object.assign({}, base, { now: 11000, spent: false }));
  assert.equal(open.plan, "battery");
});

test("a floored poll asks speed and pedal before the other PIDs", () => {
  const rows = [
    ["7DF", "01 0C", "rpm"],
    ["7DF", "01 0D", "speed"],
    ["7DF", "01 49", "pedal"],
    ["7DF", "01 5E", "fuel"],
    ["7E0", "01 10", "maf"],
    ["7DF", "01 5B", "soc"],
    ["7E1", "22 2429", "voltage"],
    ["7E1", "22 2414", "current"],
  ];
  const first = pollTick(rows, 0, { floored: true, askFuel: true, askPedal: true });
  assert.deepEqual(first.jobs.map((row) => row[2]), ["speed", "pedal", "speed", "rpm"]);
  assert.equal(first.jobs[0], first.jobs[2]);
  let index = 0;
  const others = [];
  for (let n = 0; n < 6; n += 1) {
    const step = pollTick(rows, index, { floored: true, askFuel: true, askPedal: true });
    assert.equal(step.jobs[0][2], "speed");
    assert.equal(step.jobs[1][2], "pedal");
    assert.equal(step.jobs[2][2], "speed");
    others.push(step.jobs[3][2]);
    index = step.index;
  }
  assert.deepEqual(others.slice().sort(), ["current", "fuel", "maf", "rpm", "soc", "voltage"]);
  const plain = pollTick(rows, 0, { floored: false, askFuel: true, askPedal: true });
  assert.deepEqual(plain.jobs.map((row) => row[2]), ["rpm"]);
  const skipped = pollTick(rows, 3, { floored: false, askFuel: false, askPedal: true });
  assert.equal(skipped.jobs[0][2], "maf");
});

test("a committed pedal keeps 7DF when the adapter is on 7E1", () => {
  const pedal = { cmd: "01 49", tag: "pedal", head: "7DF" };
  const speed = { cmd: "01 0D", tag: "speed", head: "7DF" };
  const hold = commitWrite("7DF", { cmd: "ATSH 7E1", tag: "hdr" });
  assert.deepEqual(hold.commands, ["ATSH 7E1"]);
  assert.equal(pedal.head, "7DF");
  assert.equal(speed.head, "7DF");
  assert.deepEqual(commitWrite("7E1", pedal).commands, ["ATSH 7DF", "01 49"]);
  assert.deepEqual(commitWrite("7E1", speed).commands, ["ATSH 7DF", "01 0D"]);
  assert.deepEqual(commitWrite("7DF", pedal).commands, ["01 49"]);
  assert.equal(pedal.head, "7DF");
});

test("the stretch is 10 seconds or the press, whichever is longer", () => {
  let state = floorDown(emptyFloor(), 100);
  state = floorAssist(state, { type: "speed", speedKmh: 40, now: 0 }).state;
  state = floorAssist(state, { type: "speed", speedKmh: 40, now: 1000 }).state;
  assert.equal(state.active, true);
  const lifted = floorAssist(state, { type: "pedal", pedalPct: 10, now: 3000 });
  assert.equal(lifted.state.active, true);
  assert.equal(floorAssist(lifted.state, { type: "tick", now: 10999 }).state.active, true);
  assert.equal(floorAssist(lifted.state, { type: "tick", now: 11000 }).state.active, false);
  const held = floorAssist(state, { type: "tick", now: 20000 });
  assert.equal(held.state.active, true);
  assert.equal(floorAssist(held.state, { type: "pedal", pedalPct: 0, now: 20000 }).state.active, false);
  const again = floorAssist(lifted.state, { type: "tick", now: 11000 });
  assert.equal(floorAssist(again.state, { type: "tick", now: 15000 }).plan, "none");
});

test("a refused pedal or no pedal does not start the stretch", () => {
  let state = floorDown(emptyFloor(), null);
  state = floorAssist(state, { type: "speed", speedKmh: 20, now: 0 }).state;
  assert.equal(floorAssist(state, { type: "speed", speedKmh: 20, now: 1000 }).plan, "none");
  let live = floorDown(emptyFloor(), 100);
  live = floorAssist(live, { type: "speed", speedKmh: 20, now: 0 }).state;
  live = floorAssist(live, { type: "speed", speedKmh: 20, now: 1000 }).state;
  const refused = floorAssist(live, { type: "refused", now: 1500 });
  assert.equal(refused.plan, "none");
  const stuck = floorAssist(refused.state, { type: "speed", speedKmh: 20, now: 2000 });
  assert.equal(stuck.plan, "none");
  const up = floorAssist(stuck.state, { type: "pedal", pedalPct: 0, now: 3000 }).state;
  let next = floorDown(up, 100);
  next = floorAssist(next, { type: "speed", speedKmh: 20, now: 4000 }).state;
  assert.equal(floorAssist(next, { type: "speed", speedKmh: 20, now: 5000 }).plan, "engine");
  assert.equal(floorAssist(live, { type: "cancel", now: 1600 }).plan, "none");
});

test("engine mode plans force-on at 10, 45, and 50", () => {
  for (const soc of [10, 45, 50]) {
    const result = stepDrive(drive({ mode: "engine", phase: "engine", soc, previousPlan: "none" }), { type: "soc", soc });
    assert.equal(result.state.mode, "engine");
    assert.equal(result.plan, "force-on");
  }
  const empty = stepDrive(drive({ mode: "engine", phase: "engine", soc: null, previousPlan: "none" }), { type: "soc", soc: null });
  assert.equal(empty.plan, "force-on");
  const above = stepDrive(drive({ mode: "engine", phase: "engine", soc: 80, previousPlan: "force-on" }), { type: "soc", soc: 80 });
  assert.equal(above.plan, "force-on");
});

test("cycle plans force-on at 22 and 22.5 and force-off at 23", () => {
  let result = stepDrive(drive({ soc: 60 }), { type: "cycle" });
  result = stepDrive(result.state, { type: "soc", soc: 22 });
  assert.equal(result.state.mode, "cycle");
  assert.equal(result.state.phase, "engine");
  assert.equal(result.plan, "force-on");
  result = stepDrive(result.state, { type: "soc", soc: 22.5 });
  assert.equal(result.state.phase, "engine");
  assert.equal(result.plan, "force-on");
  result = stepDrive(result.state, { type: "soc", soc: 23 });
  assert.equal(result.state.phase, "engine");
  assert.equal(result.plan, "force-on");
  result = stepDrive(result.state, { type: "soc", soc: 23 });
  assert.equal(result.state.phase, "battery");
  assert.equal(result.plan, "force-off");
});

test("a refused hold keeps the selected mode and does not pulse the engine on", () => {
  const refused = stepDrive(drive({ mode: "cycle", phase: "battery", soc: 50, previousPlan: "force-off" }), { type: "refuse" });
  assert.equal(refused.state.mode, "cycle");
  assert.equal(refused.state.phase, "battery");
  assert.equal(refused.plan, "force-off");
  assert.notEqual(refused.plan, "release");
  const charging = stepDrive(drive({ mode: "cycle", phase: "engine", soc: 44, previousPlan: "force-on" }), { type: "refuse" });
  assert.equal(charging.plan, "force-on");
  const stopped = onHoldRefused([
    { cmd: FORCE_OFF, tag: "hold" },
    { cmd: "01 0C", tag: "rpm" },
  ], false);
  assert.equal(stopped.commands.includes(RELEASE), false);
  assert.equal(stopped.queue.some((item) => item.tag === "hold"), false);
});

test("the start window holds engine-on and engine-off waits for the catch", () => {
  // A crank sample before the engine has caught gets no engine-off. Force-off sent while
  // the engine is starting cuts that start, and an unfinished start is the latch that
  // only a key cycle clears.
  for (const mode of ["electric", "cycle"]) {
    const command = linkCommand({
      mode,
      phase: "battery",
      plan: "force-off",
      starting: false,
      rpm: 200,
      previousRpm: 0,
      samples: [50, 50],
      ageMs: 5000,
    });
    assert.equal(command, "none");
    assert.notEqual(command, "release");
  }
  const held = linkCommand({
    mode: "electric",
    phase: "battery",
    plan: "force-off",
    starting: true,
    rpm: 0,
    previousRpm: 200,
    samples: [50, 50],
    ageMs: 5000,
  });
  assert.equal(held, "force-on");
  // Parked with the engine never running: nothing has caught, so nothing goes out.
  const stopped = linkCommand({
    mode: "electric",
    phase: "battery",
    plan: "force-off",
    starting: false,
    rpm: 0,
    previousRpm: 0,
    samples: [50, 50],
    ageMs: 5000,
  });
  assert.equal(stopped, "none");
  const cut = linkCommand({
    mode: "cycle",
    phase: "battery",
    plan: "force-off",
    starting: false,
    rpm: 0,
    previousRpm: 200,
    samples: [60, 60],
    ageMs: 5000,
  });
  assert.equal(cut, "none");
  assert.notEqual(cut, "release");
  // The engine caught earlier on this link (ran) and has since stopped: the hold resumes.
  const afterRun = linkCommand({
    mode: "electric",
    phase: "battery",
    plan: "force-off",
    starting: false,
    rpm: 0,
    previousRpm: 800,
    ran: true,
    samples: [50, 50],
    ageMs: 5000,
  });
  assert.equal(afterRun, "force-off");
  // Cycle's engine phase is an engine hold too: it goes out at every rpm, a stop included.
  const cycleEngine = linkCommand({
    mode: "cycle",
    phase: "engine",
    plan: "force-on",
    starting: false,
    rpm: 0,
    previousRpm: 0,
    samples: [45, 45],
    ageMs: 5000,
  });
  assert.equal(cycleEngine, "force-on");
  assert.notEqual(cycleEngine, "release");
});

test("no engine-off frame goes out before the catch, and none during any crank", () => {
  // The cut that latches: force-off while the engine is starting. Silence is the only
  // safe answer until two consecutive samples at or above 400 prove the engine caught.
  for (const row of [
    { mode: "electric", phase: "battery", plan: "force-off", rpm: 200, previousRpm: 0 },
    { mode: "electric", phase: "battery", plan: "force-off", rpm: 350, previousRpm: 0 },
    { mode: "electric", phase: "battery", plan: "force-off", rpm: 0, previousRpm: 0 },
    { mode: "cycle", phase: "battery", plan: "force-off", rpm: 200, previousRpm: 900 },
    { mode: "electric", phase: "battery", plan: "force-off", rpm: 900, previousRpm: 200 },
  ]) {
    assert.equal(linkCommand(row), "none");
  }
  // ran stays set after an earlier catch, so a restart crank is still a start in
  // progress: the crank band gets no engine-off even when ran is true.
  assert.equal(linkCommand({ mode: "electric", phase: "battery", plan: "force-off", rpm: 250, previousRpm: 900, ran: true }), "none");
  // Once the engine has caught, the hold may go out again, at a stop or while running.
  assert.equal(linkCommand({ mode: "electric", phase: "battery", plan: "force-off", rpm: 0, previousRpm: 900, ran: true }), "force-off");
  assert.equal(linkCommand({ mode: "electric", phase: "battery", plan: "force-off", rpm: 900, previousRpm: 900, ran: true }), "force-off");
  const src = readFileSync(new URL("../js/protocol.js", import.meta.url), "utf8");
  const link = src.slice(src.indexOf("export function linkCommand"), src.indexOf("// May the floored curve run"));
  assert.equal(link.includes("row.ran !== true"), true);
  assert.equal(link.includes("rpm > 0 && rpm < 400"), true);
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  assert.equal(app.includes("ran: startRun.ran === true"), true);
});

test("a selected mode sends its hold and the window frame; a dark row never forces the engine on", () => {
  const parked = linkCommand({
    mode: "engine",
    phase: "engine",
    plan: "force-on",
    starting: true,
    rpm: 0,
  });
  assert.equal(parked, "force-on");
  assert.notEqual(parked, "release");
  assert.equal(linkCommand({
    mode: "engine",
    phase: "engine",
    plan: "force-on",
    starting: true,
    rpm: 200,
    previousRpm: 0,
  }), "force-on");
  assert.equal(linkCommand({
    mode: "cycle",
    phase: "engine",
    plan: "force-on",
    starting: true,
    rpm: 200,
  }), "force-on");
  assert.equal(linkCommand({
    mode: "cycle",
    phase: "engine",
    plan: "force-on",
    starting: false,
    stretch: false,
    rpm: 0,
  }), "force-on");
  assert.equal(linkCommand({
    mode: "cycle",
    phase: "battery",
    plan: "force-off",
    starting: false,
    stretch: false,
    ran: true,
    rpm: 0,
    samples: [50, 50],
  }), "force-off");
  // The dark row skips the start window, so a release plan there hands the car back
  // instead of the window overriding it with an engine-on frame.
  assert.equal(linkCommand({
    mode: "off",
    plan: "release",
    stretch: true,
    starting: true,
    rpm: 200,
  }), "release");
  const dark = linkCommand({
    mode: "off",
    plan: "release",
    starting: true,
    rpm: 0,
  });
  assert.equal(dark, "release");
  assert.equal(linkCommand({
    mode: "electric",
    phase: "battery",
    plan: "force-off",
    latched: true,
    starting: false,
    stretch: false,
    rpm: 800,
    samples: [99, 99],
  }), "none");
  assert.equal(linkCommand({
    mode: "electric",
    phase: "battery",
    plan: "force-off",
    latched: false,
    starting: true,
    rpm: 200,
    previousRpm: 0,
    samples: [50, 50],
  }), "force-on");
  const src = readFileSync(new URL("../js/protocol.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const link = src.slice(src.indexOf("export function linkCommand"), src.indexOf("export function floorCommandsEngine"));
  assert.equal(link.includes("ageMs"), false);
  assert.equal(link.includes("row.open"), false);
  assert.equal(link.includes("firstStart"), false);
  assert.equal(link.includes("FORCE_ON"), false);
  assert.equal(app.includes("engineAt"), false);
  assert.equal(app.includes("engagementOpen"), false);
  assert.equal(app.includes("firstStart"), false);
  assert.equal(START_HOLD_MS, 10000);
});

test("Cycle's engine side holds the engine on", () => {
  assert.equal(linkCommand({
    mode: "cycle",
    phase: "engine",
    plan: "force-on",
    rpm: 0,
  }), "force-on");
  assert.equal(linkCommand({
    mode: "cycle",
    phase: "engine",
    plan: "force-on",
    rpm: 2400,
    previousRpm: 2400,
  }), "force-on");
  assert.equal(linkCommand({
    mode: "cycle",
    phase: "engine",
    plan: "force-on",
    rpm: 200,
  }), "force-on");
  assert.equal(linkCommand({ mode: "off", plan: "release", rpm: 2400 }), "release");
  // stretch is no longer an input: the floored curve cannot put the engine-on frame out.
  assert.equal(linkCommand({
    mode: "cycle",
    phase: "battery",
    plan: "force-off",
    stretch: true,
    ran: true,
    rpm: 0,
  }), "force-off");
  for (const row of [
    { mode: "electric", phase: "battery", plan: "force-on", rpm: 900, previousRpm: 900 },
    { mode: "cycle", phase: "battery", plan: "force-on", rpm: 900 },
    { mode: "electric", phase: "battery", plan: "force-off", latched: true, rpm: 800, previousRpm: 800 },
    { mode: "cycle", phase: "battery", plan: "force-off", latched: true, rpm: 1800, previousRpm: 1800 },
  ]) {
    assert.notEqual(linkCommand(row), "force-on");
  }
  assert.equal(linkCommand({
    mode: "electric",
    phase: "battery",
    plan: "force-off",
    ran: true,
    rpm: 0,
  }), "force-off");
  assert.equal(linkCommand({
    mode: "cycle",
    phase: "battery",
    plan: "force-off",
    ran: true,
    rpm: 0,
    previousRpm: 0,
  }), "force-off");
  // clear is gone with the force-on release path; handBack() owns the release frame now.
  // The engine hold ignores it either way.
  assert.equal(linkCommand({
    mode: "cycle",
    phase: "engine",
    plan: "force-on",
    clear: true,
    rpm: 0,
    ran: false,
  }), "force-on");
  assert.equal(linkCommand({
    mode: "cycle",
    phase: "engine",
    plan: "force-on",
    clear: true,
    rpm: 0,
    ran: true,
  }), "force-on");
  // ran false: the engine never caught on this link, so no engine-off goes out.
  assert.equal(linkCommand({
    mode: "electric",
    phase: "battery",
    plan: "force-off",
    rpm: 0,
    previousRpm: 0,
    ran: false,
  }), "none");
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.equal(app.includes("clearOnce"), false);
  assert.equal(page.includes('id="app-version">101'), true);
  const handBack = app.slice(app.indexOf("function handBack"), app.indexOf("function enact"));
  assert.equal(handBack.includes("releaseCommands()"), true);
  assert.equal(handBack.includes("handedBack"), true);
  assert.equal(handBack.includes("releaseNeeded(drive)"), false);
  assert.equal(handBack.includes("!asserted"), false);
  const enact = app.slice(app.indexOf("function enact"), app.indexOf("function applyDrive"));
  assert.equal(enact.includes("considerOn"), true);
  // A release plan hands the car back; quietOn() stays for the no-frame "none" path.
  assert.equal(enact.includes("quietOn()"), false);
  assert.equal(enact.includes("handBack()"), true);
  const silent = app.slice(app.indexOf("function quietOn"), app.indexOf("function driveEnact"));
  assert.equal(silent.includes('job.tag === "release"'), true);
});

test("a car start holds engine-on for 10 seconds without a restart or a pause", () => {
  assert.equal(START_HOLD_MS, 10000);
  let step = startAssist(emptyStart(), { rpm: 0, now: 0 });
  assert.equal(step.plan, "force-on");
  assert.equal(step.state.until, 10000);
  step = startAssist(step.state, { rpm: 200, previousRpm: 0, now: 1000 });
  assert.equal(step.plan, "force-on");
  assert.equal(step.state.until, 10000);
  step = startAssist(step.state, { rpm: 0, previousRpm: 200, now: 2000 });
  assert.equal(step.plan, "force-on");
  assert.equal(step.state.until, 10000);
  step = startAssist(step.state, { rpm: 180, previousRpm: 0, now: 3000 });
  assert.equal(step.plan, "force-on");
  assert.equal(step.state.until, 10000);
  step = startAssist(step.state, { rpm: null, now: 4000 });
  assert.equal(step.plan, "force-on");
  assert.equal(step.state.until, 10000);
  step = startAssist(step.state, { rpm: 900, previousRpm: 180, now: 5000 });
  assert.equal(step.plan, "force-on");
  step = startAssist(step.state, { rpm: 950, previousRpm: 900, now: 6000 });
  assert.equal(step.plan, "force-on");
  assert.equal(step.state.caught, true);
  assert.equal(step.state.ran, true);
  const after = startAssist(step.state, { rpm: 0, previousRpm: 950, now: 7000 });
  assert.equal(after.state.ran, true);
  // ran false: a start that has not caught gets no engine-off, or the cut latches.
  assert.equal(linkCommand({
    mode: "electric",
    phase: "battery",
    plan: "force-off",
    rpm: 0,
    previousRpm: 0,
    ran: false,
  }), "none");
  assert.equal(linkCommand({
    mode: "electric",
    phase: "battery",
    plan: "force-on",
    rpm: 200,
    ran: false,
  }), "none");
  step = startAssist(step.state, { rpm: 950, previousRpm: 950, now: 10000 });
  assert.equal(step.plan, "none");
  let crankingLate = startAssist(emptyStart(), { rpm: 0, now: 0 });
  crankingLate = startAssist(crankingLate.state, { rpm: 220, previousRpm: 0, now: 1000 });
  crankingLate = startAssist(crankingLate.state, { rpm: 250, previousRpm: 220, now: 12000 });
  assert.equal(crankingLate.plan, "force-on");
  crankingLate = startAssist(crankingLate.state, { rpm: 0, previousRpm: 250, now: 13000 });
  assert.equal(crankingLate.plan, "none");
  const running = startAssist(emptyStart(), { rpm: 1500, now: 0 });
  assert.equal(running.plan, "none");
  const cranking = startAssist(emptyStart(), { rpm: 200, now: 500 });
  assert.equal(cranking.plan, "force-on");
  assert.equal(cranking.state.until, 10500);
  const laterStop = startAssist(running.state, { rpm: 0, previousRpm: 1500, now: 2000 });
  assert.equal(laterStop.plan, "none");
});

test("the start window sends engine-on in every selected mode, and the dark row skips it", () => {
  for (const mode of ["electric", "engine", "cycle"]) {
    assert.equal(linkCommand({ mode, phase: "battery", plan: "force-off", starting: true, rpm: 0 }), "force-on");
  }
  // The dark row sends no engine-on frame from the window: the frame latches in the
  // HPCM and the car then answers Engine Not Available to its own engine demand until
  // the diagnostic session ends, which outlives a key restart.
  assert.equal(linkCommand({ mode: "off", phase: "battery", plan: "force-off", starting: true, rpm: 0 }), "none");
  // Outside the start window the dark row sends nothing and Electric sends its
  // engine-off hold or nothing, while Engine Mode and Cycle's engine phase hold the
  // engine on at every rpm.
  assert.notEqual(linkCommand({ mode: "off", phase: "battery", plan: "force-off", starting: false, stretch: true, rpm: 0 }), "force-on");
  assert.notEqual(linkCommand({ mode: "off", phase: "battery", plan: "force-off", rpm: 900, previousRpm: 900 }), "force-on");
  assert.notEqual(linkCommand({ mode: "electric", phase: "battery", plan: "force-off", starting: false, stretch: true, rpm: 0 }), "force-on");
  assert.notEqual(linkCommand({ mode: "electric", phase: "battery", plan: "force-off", rpm: 900, previousRpm: 900 }), "force-on");
  assert.equal(linkCommand({ mode: "engine", phase: "engine", plan: "force-on", starting: false, rpm: 0 }), "force-on");
  assert.equal(linkCommand({ mode: "engine", phase: "engine", plan: "force-on", starting: false, rpm: 900, previousRpm: 900 }), "force-on");
  assert.equal(linkCommand({ mode: "cycle", phase: "engine", plan: "force-on", starting: false, rpm: 0 }), "force-on");
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const onFn = app.slice(app.indexOf("function considerOn"), app.indexOf("function considerHold"));
  assert.equal(onFn.includes("forceOnCommands()"), true);
  assert.equal(onFn.includes('dropBus("hold")'), true);
  assert.equal(onFn.includes('busKind = "on"'), true);
  assert.equal(onFn.includes("now - lastOn < 2000"), true);
  const holdFn = app.slice(app.indexOf("function considerHold"), app.indexOf("function enact"));
  assert.equal(holdFn.includes("FLOOR_PCT"), true);
  assert.equal(holdFn.includes('dropBus("hold")'), true);
  const refusedOn = app.slice(app.indexOf('job.tag === "on" && !timedOut'), app.indexOf('job.tag === "rpm" && timedOut'));
  assert.equal(refusedOn.includes('syncFloor({ type: "refused"'), true);
});

test("Engine Mode holds the engine on, and Battery is the only engine-off mode", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const fn = app.slice(app.indexOf("function modeSelected"), app.indexOf("function chargeStable"));
  assert.equal(fn.includes('drive.mode === "engine"'), false);
  assert.equal(fn.includes('drive.mode === "electric"'), true);
  assert.equal(fn.includes('drive.mode === "cycle"'), false);
  const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.equal(page.includes('id="engine"'), true);
  assert.equal(page.includes('id="cycle"'), false);
  // The wire gate holds the engine on for Engine Mode at every rpm and on every plan
  // but the toggle-off: a stop, a crank, and a low pack do not cut the hold.
  assert.equal(linkCommand({ mode: "engine", phase: "engine", plan: "force-on", rpm: 900, previousRpm: 900 }), "force-on");
  assert.equal(linkCommand({ mode: "engine", phase: "engine", plan: "force-on", rpm: 0, previousRpm: 0 }), "force-on");
  assert.equal(linkCommand({ mode: "engine", phase: "engine", plan: "force-on", rpm: 200, previousRpm: 0 }), "force-on");
  assert.equal(linkCommand({ mode: "engine", phase: "engine", plan: "release", rpm: 0 }), "force-on");
  assert.equal(linkCommand({ mode: "engine", phase: "engine", plan: "force-off", rpm: 0, previousRpm: 0 }), "force-on");
  // Cycle's engine phase holds the same way.
  assert.equal(linkCommand({ mode: "cycle", phase: "engine", plan: "force-on", rpm: 900 }), "force-on");
  const refusedHold = app.slice(app.indexOf('job.tag === "hold" && !timedOut'), app.indexOf('job.tag === "on" && !timedOut'));
  assert.equal(refusedHold.includes("if (modeSelected()) applyDrive({ type: \"refuse\" });"), true);
  const refusedOn = app.slice(app.indexOf('job.tag === "on" && !timedOut'), app.indexOf('job.tag === "rpm" && timedOut'));
  assert.equal(refusedOn.includes("handBack()"), true);
  assert.equal(refusedOn.includes("stretchOn()"), false);
});

test("the Engine Mode button holds the engine on and letting go hands the car back", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  // The button is wired like the other two, and it never greys out.
  assert.equal(app.includes('$("engine").addEventListener("click", () => pressMode("engine"));'), true);
  assert.equal(app.includes('for (const key of ["electric", "boost", "engine"]) bindDepression($(key));'), true);
  const paint = app.slice(app.indexOf("function paintModes"), app.indexOf("function bindDepression"));
  assert.equal(paint.includes('const engineOn = drive.mode === "engine";'), true);
  assert.equal(paint.includes('engineBtn.classList.toggle("on", engineOn);'), true);
  // Pressing any mode button ends the accel run, so the curve cannot rewrite the mode.
  const press = app.slice(app.indexOf("function press(type)"), app.indexOf("function bluetoothMissing"));
  assert.equal(press.includes("accel = emptyAccel();"), true);
  // The floored curve never arms under Engine Mode.
  const accel = app.slice(app.indexOf("function stepAccelRun"), app.indexOf("function quietOn"));
  assert.equal(accel.includes('drive.mode !== "engine"'), true);
  // A refused engine-on frame is not retried on the same link, and a new link resets it.
  const on = app.slice(app.indexOf("function considerOn"), app.indexOf("function considerHold"));
  assert.equal(on.includes("if (forceOnRejected) return;"), true);
  const gate = app.slice(app.indexOf("function resetLinkGate"), app.indexOf("// Battery needs a pack above 48%"));
  assert.equal(gate.includes("forceOnRejected = false;"), true);
});

test("Engine Mode clears Battery Reserve, and letting go sends the release", () => {
  // Reserve on: pressing Engine Mode replaces the engine-off hold with the engine hold.
  const reserve = stepDrive(drive({ soc: 40 }), { type: "boost" });
  assert.equal(reserve.state.mode, "electric");
  assert.equal(reserve.state.boost, true);
  const engine = stepDrive(reserve.state, { type: "engine" });
  assert.equal(engine.state.mode, "engine");
  assert.equal(engine.state.phase, "engine");
  assert.equal(engine.state.boost, false);
  assert.equal(engine.plan, "force-on");
  // The hold survives every charge reading while the button is pressed.
  const low = stepDrive(engine.state, { type: "soc", soc: 15 });
  assert.equal(low.state.mode, "engine");
  assert.equal(low.plan, "force-on");
  // Letting go: the mode empties with a release, and the car runs on its own computer.
  const off = stepDrive(low.state, { type: "engine" });
  assert.equal(off.state.mode, "off");
  assert.equal(off.plan, "release");
  assert.equal(linkCommand({ mode: off.state.mode, phase: off.state.phase, plan: off.plan, rpm: 900, previousRpm: 900 }), "release");
  // Battery Mode from Engine Mode takes the bus to the engine-off hold.
  const back = stepDrive(low.state, { type: "electric" });
  assert.equal(back.state.mode, "electric");
  assert.equal(back.plan, "force-off");
});

test("a full unused pack latches and a parked 100 percent at 0 rpm does not", () => {
  assert.equal(unusedPack(false, { soc: 98, rpm: 400, current: 1 }), true);
  assert.equal(unusedPack(false, { soc: 100, rpm: 900, current: -4 }), true);
  assert.equal(unusedPack(false, { soc: 100, rpm: 0, current: 0 }), false);
  assert.equal(unusedPack(true, { soc: 99, rpm: 800, current: 5 }), false);
  assert.equal(unusedPack(true, { soc: 97.9, rpm: 800, current: 1 }), false);
  assert.equal(unusedPack(true, { soc: 99, rpm: 800, current: 4.9 }), true);
  const latched = linkCommand({
    mode: "electric",
    phase: "battery",
    plan: "force-off",
    latched: true,
    rpm: 800,
    previousRpm: 800,
    samples: [99, 99],
    ageMs: 5000,
  });
  assert.equal(latched, "none");
  assert.notEqual(latched, "force-on");
  assert.notEqual(latched, "release");
  const parked = linkCommand({
    mode: "electric",
    phase: "battery",
    plan: "force-off",
    latched: unusedPack(false, { soc: 100, rpm: 0, current: 0 }),
    ran: true,
    rpm: 0,
    previousRpm: 0,
    samples: [100, 100],
    ageMs: 5000,
  });
  assert.equal(parked, "force-off");
  const missing = linkCommand({
    mode: "electric",
    phase: "battery",
    plan: "force-off",
    ran: true,
    rpm: 0,
    samples: [],
    ageMs: 3000,
  });
  assert.equal(missing, "force-off");
  assert.notEqual(missing, "force-on");
  const unseen = linkCommand({
    mode: "cycle",
    phase: "battery",
    plan: "force-off",
    rpm: null,
    samples: [],
    ageMs: 0,
  });
  assert.equal(unseen, "none");
  const moving = linkCommand({
    mode: "cycle",
    phase: "battery",
    plan: "force-off",
    ran: true,
    rpm: 0,
    samples: [72, 64],
    ageMs: 5000,
  });
  assert.equal(moving, "force-off");
  const partial = unusedPack(false, { soc: 80, rpm: 0, current: -15 });
  assert.equal(partial, false);
});

test("background listeners do not drop the hold", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  assert.equal(app.includes("askPedal = false"), false);
  const onFn = app.slice(app.indexOf("function considerOn"), app.indexOf("function considerHold"));
  const holdFn = app.slice(app.indexOf("function considerHold"), app.indexOf("function enact"));
  assert.equal(onFn.includes("visibilityState"), false);
  assert.equal(holdFn.includes("visibilityState"), false);
  assert.equal(app.includes('addEventListener("pagehide", saveTrip)'), true);
  assert.equal(app.includes('addEventListener("freeze", saveTrip)'), true);
  assert.equal(app.includes("resumeLink"), false);
  assert.equal(app.includes("async function reconnectSaved()"), true);
  assert.equal(app.includes("typeof AndroidBLE"), true);
  assert.equal(app.includes('title: "Volt"'), true);
  const miss = app.slice(app.indexOf('job.tag === "rpm" && timedOut'), app.indexOf("const parsed"));
  assert.equal(miss.includes('enact("release")'), false);
  assert.equal(miss.includes("clearProof()"), false);
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.equal(app.includes("setTimeout(pump, 200)"), false);
  assert.equal(app.includes("setInterval("), false);
  assert.equal(app.includes("setTimeout(pump, 0)"), true);
  assert.equal(app.includes("now - lastOn < 2000"), true);
  assert.equal(app.includes("now - lastHold < 2000"), true);
  assert.equal(sw.includes("voltpanel-101"), true);
  assert.equal(sw.includes("/js/app.js?v=101"), true);
  assert.equal(sw.includes("/js/protocol.js?v=71"), true);
  assert.equal(app.includes('command === "none" && !modeWantsOn'), false);
  const gate = app.slice(app.indexOf("function driveEnact"), app.indexOf("function considerOn"));
  assert.equal(gate.includes('if (command === "none")'), true);
  assert.equal(gate.includes('dropBus("on")') || gate.includes("quietOn()"), true);
  assert.equal(gate.includes('busKind = "none"') || gate.includes("quietOn()"), true);
  assert.equal(gate.includes("considerOn"), false);
  assert.equal(gate.includes("releaseCommands"), false);
  assert.equal(gate.includes("firstStart"), false);
  assert.equal(gate.includes("open: engagementOpen"), false);
  assert.equal(app.includes("engineAt"), false);
  assert.equal(app.includes("engagementOpen"), false);
  assert.equal(app.includes("row.open"), false);
  assert.equal(gate.includes("if (stretchOn())"), false);
  assert.equal(app.includes("startAssist(startRun"), true);
  assert.equal(app.includes("starting: started.plan === \"force-on\""), true);
  assert.equal(app.includes("ran: startRun.ran === true"), true);
  const holdNow = app.slice(app.indexOf("function considerHold"), app.indexOf("function enact"));
  assert.equal(holdNow.includes('gate === "release"'), true);
  assert.equal(holdNow.includes("chargeStable()"), false);
  assert.equal(holdNow.includes('if (gate !== "hold") return;'), true);
  assert.equal(sw.includes("/icon.png?v=1"), true);
  assert.equal(sw.includes("/icon.svg"), false);
});

test("the none path stays quiet and never releases a hold Battery Mode still wants", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const gate = app.slice(app.indexOf("function driveEnact"), app.indexOf("function considerOn"));
  const none = gate.slice(gate.indexOf('if (command === "none")'), gate.indexOf('if (command === "force-on"'));
  // Battery Mode re-evaluates on every poll, and linkCommand returns none whenever the
  // rpm row is dark or a stop follows a crank. A release on this path interleaves with
  // the engine-off hold and puts force-off, release, force-off on the bus.
  assert.equal(none.includes("quietOn()"), true);
  assert.equal(none.includes("handBack()"), false);
  assert.equal(none.includes("busKind ==="), false);
});

test("no mode selected still hands the car back when the app leaves a forced state", () => {
  // With no mode pressed the plan is release and the wire gate answers release, so the
  // override is handed back instead of sitting in the computer until a restart. The
  // dark row skips the start window, so the release plan is never overridden by an
  // engine-on frame, even during a crank.
  assert.equal(linkCommand({ mode: "off", phase: "battery", plan: "release", starting: false, rpm: 900, previousRpm: 900 }), "release");
  assert.equal(linkCommand({ mode: "off", phase: "battery", plan: "release", starting: false, rpm: 0, previousRpm: 0 }), "release");
  assert.equal(linkCommand({ mode: "off", phase: "battery", plan: "release", starting: true, rpm: 200 }), "release");
  assert.equal(linkCommand({ mode: "off", phase: "battery", plan: "none", starting: false, rpm: 900 }), "none");
  // Battery Mode keeps its hold: a release there interleaves with the engine-off hold.
  assert.equal(linkCommand({ mode: "electric", phase: "battery", plan: "release", starting: false, rpm: 900, previousRpm: 900 }), "release");
  // Engine Mode keeps its hold too: only the toggle-off, which empties the mode, sends
  // the release. A release plan that still names Engine Mode cannot cut the hold.
  assert.equal(linkCommand({ mode: "engine", phase: "engine", plan: "release", starting: false, rpm: 900 }), "force-on");
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const final = app.slice(app.indexOf("function finalPlan"), app.indexOf("function keptPlan"));
  assert.equal(final.includes("releaseNeeded(drive)"), true);
  assert.equal(final.includes('busKind !== "none"'), false);
  assert.equal(final.includes("if (modeSelected()) return fallback;"), true);
  const accel = app.slice(app.indexOf("function stepAccelRun"), app.indexOf("function quietOn"));
  assert.equal(accel.includes('if (releaseNeeded(drive)) enact("release", false, false);'), true);
  const src = readFileSync(new URL("../js/protocol.js", import.meta.url), "utf8");
  const link = src.slice(src.indexOf("export function linkCommand"), src.indexOf("export function floorCommandsEngine"));
  assert.equal(link.includes('row.plan === "release" && !holdOn'), true);
  assert.ok(link.indexOf('row.plan === "release"') < link.indexOf('if (mode === "off") return "none";'));
});

test("letting go of a hold releases it, and disconnect always releases", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  // Manual off and the 48% floor both leave the mode empty with a hold on the bus. The
  // car runs on its own computer, so the app hands control back instead of letting the
  // engine-off frame sit there until the car is restarted.
  const final = app.slice(app.indexOf("function finalPlan"), app.indexOf("function keptPlan"));
  assert.equal(final.includes('fallback !== "force-off" && fallback !== "force-on" && releaseNeeded(drive)'), true);
  const letGo = app.slice(app.indexOf("async function letGo"), app.indexOf("function disconnect()"));
  assert.equal(letGo.includes("handBack()"), true);
  assert.equal(letGo.includes("clearQueue()"), true);
  assert.equal(letGo.includes("disconnect()"), true);
  assert.equal(letGo.includes("lettingGo"), true);
  assert.equal(letGo.includes("Date.now() + 2500"), true);
  assert.ok(letGo.indexOf("handBack()") < letGo.indexOf("disconnect()"));
  // The release flush owns the bus: a late reply must not re-assert over it.
  const gate = app.slice(app.indexOf("function driveEnact"), app.indexOf("function considerOn"));
  assert.equal(gate.includes("if (lettingGo) return;"), true);
  assert.ok(gate.indexOf("if (lettingGo) return;") < gate.indexOf("packLatched = unusedPack"));
  assert.equal(app.includes("|| reconnecting) letGo();"), true);
  assert.equal(app.includes("|| reconnecting) disconnect();"), false);
  // driveEnact, letGo, and the Connect button each guard, so a flush is never re-asserted
  // over by a late reply and never raced by a connect.
  assert.equal(app.split("if (lettingGo) return;").length - 1, 3);
});

test("a drop retries the link like Tahoe, capped, until a tap takes over", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const drop = app.slice(app.indexOf("function onLinkDrop"), app.indexOf("function openSettings"));
  // An unexpected drop retries (capped by reconnectPlan), a user drop does not.
  assert.equal(drop.includes("scheduleRetry(next)"), true);
  assert.equal(drop.includes("if (userGone)"), true);
  assert.equal(app.includes("function scheduleRetry(next)"), true);
  assert.equal(app.includes("reconnectPlan({ userDisconnect: userGone, attempts: retryCount })"), true);
  const attach = app.slice(app.indexOf("async function attach"), app.indexOf("function bindGatt"));
  // Same as Tahoe: gatt.connect() always, even on a live GATT.
  assert.equal(attach.includes("const server = await next.gatt.connect();"), true);
  assert.equal(attach.includes("next.gatt.connected ? next.gatt : await next.gatt.connect()"), false);
  // And a stale attach (a drop during the await) must not keep going.
  assert.equal(attach.includes("if (generation !== linkGen) return;"), true);
  // A no-prompt openSession fails the attach, so the Connect tap reports it
  // instead of leaving the page connected-but-silent.
  assert.equal(attach.includes('throw new Error("no reply")'), true);
  const gone = app.slice(app.indexOf("function disconnect()"), app.indexOf("function scheduleCodes"));
  assert.equal(gone.includes("retryGen += 1;"), true);
  assert.equal(gone.includes("clearRetry();"), true);
});

test("openSession keeps probing behind the gate, so the poll cannot steal the ATZ", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const session = app.slice(app.indexOf("async function openSession"), app.indexOf("function onNotify"));
  // probing stays true for the whole probe: pump and startPoll both check it,
  // so a poll started mid-probe cannot push a job ahead of the ATZ waiter.
  assert.equal(session.includes("probing = true;"), true);
  assert.equal(session.includes("} finally {\n    probing = false;\n  }"), true);
  assert.equal(session.indexOf("probing = true;") < session.indexOf("await notifyChar.startNotifications();"), true);
  assert.equal(session.indexOf("await notifyChar.startNotifications();") < session.indexOf("} finally"), true);
  // The first write method that answers a prompt proves out for the link.
  assert.equal(session.includes("let ok = await probePrompt();"), true);
  assert.equal(session.includes("writeMethodIndex += 1;"), true);
  assert.equal(session.includes("ok = await probePrompt();"), true);
  // A bad startNotifications does not kill the session: the listener is
  // already on, and the probe still runs behind the gate.
  assert.equal(session.includes("} catch {\n      /* listener is on"), true);
  assert.equal(session.includes("throw err"), true);
});

test("a no-prompt attach fails so the Connect tap reports it", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const attach = app.slice(app.indexOf("async function attach"), app.indexOf("function bindGatt"));
  // A no-prompt openSession fails the attach. No re-probe loop: a slow
  // adapter still answers on the next tap, and a tap must open the picker.
  assert.equal(attach.includes('throw new Error("no reply")'), true);
  assert.equal(attach.includes("scheduleProbe"), false);
  assert.equal(app.includes("function scheduleProbe"), false);
  // On success the poll starts, so a good link shows data.
  assert.equal(attach.includes("for (const cmd of INIT) enqueue(cmd, \"init\");"), true);
  assert.equal(attach.includes("startPoll();"), true);
});

test("engine stretch miles stay on the trip and off the electric miles", () => {
  const next = tripStep({ miles: 0, electricMiles: 0 }, { mph: 60, rpm: 0, dt: 60, engine: true });
  assert.equal(next.miles, 1);
  assert.equal(next.electricMiles, 0);
  const plain = tripStep({ miles: 0, electricMiles: 0 }, { mph: 60, rpm: 0, dt: 60 });
  assert.equal(plain.electricMiles, 1);
  const many = tripStep({ miles: 3, electricMiles: 2 }, { mph: 60, rpm: 100, dt: 60, engine: true });
  assert.equal(many.miles, 4);
  assert.equal(many.electricMiles, 2);
});

test("a probe that answers but never delivers data re-opens the session", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const watch = app.slice(app.indexOf("function armSessionWatch"), app.indexOf("async function noteConnectError"));
  assert.equal(watch.includes("if (state.live) return;"), true);
  assert.equal(watch.includes("await openSession()"), true);
  assert.equal(watch.includes("for (const cmd of INIT) enqueue(cmd, \"init\");"), true);
  assert.equal(watch.includes("startPoll();"), true);
  assert.equal(app.includes("armSessionWatch(next);"), true);
});

test("startPoll keeps re-arming when a tick yields no job, so no mode selection can starve the poll", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const poll = app.slice(app.indexOf("function startPoll()"), app.indexOf("async function attach"));
  assert.equal(poll.includes("if (!queue.length) queueNextRead();"), true);
  assert.equal(poll.includes("if (!busy && queue.length) setTimeout(pump, 0);"), true);
  assert.equal(poll.includes("else setTimeout(startPoll, 200);"), true);
  assert.equal(poll.includes("else if (busy) setTimeout(startPoll, 200);"), false);
});
