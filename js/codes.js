import { meaning } from "./meanings.js?v=1";
import {
  decodeDtcBytes,
  decodeFuelLph,
  decodeMaf,
  decodePedal,
  decodeRpm,
  decodeSoc,
  milesPerHour,
} from "./protocol.js?v=35";

const SYSTEMS = { P: "Powertrain", C: "Chassis", B: "Body", U: "Network" };

const AREAS = {
  0: "Fuel and Air Metering and Auxiliary Emission Controls",
  1: "Fuel and Air Metering",
  2: "Fuel and Air Metering (Injector Circuit)",
  3: "Ignition System or Misfire",
  4: "Auxiliary Emission Controls",
  5: "Vehicle Speed and Idle Control",
  6: "Computer and Output Circuit",
  7: "Transmission",
  8: "Transmission",
};

export function codeFacts(code) {
  const text = String(code || "").toUpperCase();
  const system = SYSTEMS[text[0]] || "";
  const second = text[1];
  const third = text[2];
  let source = "";
  if (text[0] === "P") {
    if (second === "0" || second === "2") source = "Generic";
    else if (second === "1") source = "Manufacturer";
    else if (second === "3") source = "Jointly Defined";
  } else if (text[0] === "C" || text[0] === "B" || text[0] === "U") {
    if (second === "0") source = "Generic";
    else if (second === "1" || second === "2" || second === "3") source = "Manufacturer";
  }
  const area = text[0] === "P" && Object.hasOwn(AREAS, third) ? AREAS[third] : "";
  return { system, source, area };
}

export function codesView(result, refused) {
  const stored = result && result.stored;
  const pending = result && result.pending;
  const permanent = result && result.permanent;
  const answered = !!result && (stored != null || pending != null || permanent != null);
  if (!answered) return { status: refused ? "Not Cleared" : "No Answer", groups: [] };
  const groups = [];
  let count = 0;
  for (const [title, codes] of [["Stored", stored], ["Pending", pending], ["Permanent", permanent]]) {
    if (!codes || !codes.length) continue;
    count += codes.length;
    groups.push({
      title,
      rows: codes.map((code) => ({ code, meaning: meaning(code) || "No listed meaning" })),
    });
  }
  return { status: refused ? "Not Cleared" : (count ? "" : "No Codes"), groups };
}

export function codeDetail(code, sets) {
  const want = String(code || "").toUpperCase();
  const facts = codeFacts(want);
  const rows = [
    { label: "code", value: want },
    { label: "meaning", value: meaning(want) || "No listed meaning" },
  ];
  const groups = sets || {};
  for (const [label, key] of [["Stored", "stored"], ["Pending", "pending"], ["Permanent", "permanent"]]) {
    const list = groups[key];
    const value = Array.isArray(list) ? (list.includes(want) ? "Yes" : "No") : "No Answer";
    rows.push({ label, value });
  }
  if (facts.system) rows.push({ label: "System", value: facts.system });
  if (facts.source) rows.push({ label: "Source", value: facts.source });
  if (facts.area) rows.push({ label: "Area", value: facts.area });
  return rows;
}

export function parseFreezeCode(text) {
  const compact = String(text || "").toUpperCase().replace(/[^0-9A-F]/g, "");
  const at = compact.indexOf("4202");
  if (at < 0) return { state: "none", code: "" };
  const rest = compact.slice(at + 4);
  let hex = "";
  if (rest.length >= 6) hex = rest.slice(2, 6);
  else if (rest.length >= 4) hex = rest.slice(0, 4);
  else return { state: "none", code: "" };
  if (hex === "0000") return { state: "empty", code: "" };
  return { state: "code", code: decodeDtcBytes(parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16)) };
}

export function freezeSection(code, parsed, rows) {
  const want = String(code || "").toUpperCase();
  if (!parsed || parsed.state !== "code" || parsed.code !== want) {
    return { line: "No Freeze Frame", rows: [] };
  }
  return { line: "", rows: rows || [] };
}

function num(value, places) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  if (places <= 0) return String(Math.round(value));
  return (Math.round(value * 10 ** places) / 10 ** places).toFixed(places);
}

function unit(value, places, suffix) {
  const text = num(value, places);
  if (!text) return "";
  if (suffix === "%") return text + "%";
  return text + " " + suffix;
}

export function mode02Bytes(text, pid, n) {
  const compact = String(text || "").toUpperCase().replace(/[^0-9A-F]/g, "");
  const marker = "42" + Number(pid).toString(16).toUpperCase().padStart(2, "0");
  const at = compact.indexOf(marker);
  if (at < 0) return null;
  let rest = compact.slice(at + marker.length);
  if (rest.length >= (n + 1) * 2 && rest.slice(0, 2) === "00") rest = rest.slice(2);
  if (rest.length < n * 2) return null;
  const out = [];
  for (let i = 0; i < n; i += 1) out.push(parseInt(rest.slice(i * 2, i * 2 + 2), 16));
  return out;
}

export function freezeCommand(pid) {
  return "02 " + Number(pid).toString(16).toUpperCase().padStart(2, "0") + " 00";
}

export const FREEZE = [
  { pid: 0x0D, n: 1 },
  { pid: 0x0C, n: 2 },
  { pid: 0x49, n: 1 },
  { pid: 0x5B, n: 1 },
  { pid: 0x10, n: 2 },
  { pid: 0x5E, n: 2 },
];

export function freezeValues(byPid) {
  const rows = [];
  const add = (name, value) => {
    if (value) rows.push({ name, value });
  };
  const got = byPid || {};
  if (got[0x0D]) add("Speed", unit(milesPerHour(got[0x0D][0]), 0, "mph"));
  if (got[0x0C] && got[0x0C].length >= 2) add("RPM", unit(decodeRpm(got[0x0C][0], got[0x0C][1]), 0, "rpm"));
  if (got[0x49]) add("Pedal", unit(decodePedal(got[0x49][0]), 0, "%"));
  if (got[0x5B]) add("Battery", unit(decodeSoc(got[0x5B][0]), 0, "%"));
  if (got[0x10] && got[0x10].length >= 2) add("Mass Air Flow", unit(decodeMaf(got[0x10][0], got[0x10][1]), 1, "g/s"));
  if (got[0x5E] && got[0x5E].length >= 2) add("Fuel Rate", unit(decodeFuelLph(got[0x5E][0], got[0x5E][1]), 1, "L/h"));
  return rows;
}
