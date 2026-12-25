import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { codeDetail, codeFacts, codesView, freezeSection, freezeValues, parseFreezeCode } from "../js/codes.js";
import { meaning } from "../js/meanings.js";
import { parseDtcResponse } from "../js/protocol.js";

test("empty list, one code, and many codes have no cap", () => {
  const empty = codesView({ stored: [], pending: [], permanent: [] }, false);
  assert.equal(empty.status, "No Codes");
  assert.deepEqual(empty.groups, []);
  const one = codesView({ stored: ["P0420"], pending: [], permanent: [] }, false);
  assert.equal(one.groups[0].rows[0].meaning, "Catalyst System Efficiency Below Threshold Bank 1");
  const many = Array.from({ length: 40 }, (_, index) => "P" + index.toString(16).toUpperCase().padStart(4, "0"));
  assert.equal(codesView({ stored: many, pending: [], permanent: [] }, false).groups[0].rows.length, 40);
});

test("a missing title and a refused parse stay plain", () => {
  assert.equal(meaning("NOTACODE"), "");
  assert.equal(codesView({ stored: ["NOTACODE"], pending: [], permanent: [] }, false).groups[0].rows[0].meaning, "No listed meaning");
  assert.equal(parseDtcResponse("NO DATA"), null);
  assert.equal(codesView(null, false).status, "No Answer");
  assert.equal(codesView({ stored: null, pending: null, permanent: null }, false).status, "No Answer");
});

test("P0420 facts and a manufacturer P1 code", () => {
  const facts = codeFacts("P0420");
  assert.equal(facts.system, "Powertrain");
  assert.equal(facts.source, "Generic");
  assert.equal(facts.area, "Auxiliary Emission Controls");
  const detail = codeDetail("P0420", { stored: ["P0420"], pending: [], permanent: [] });
  const value = Object.fromEntries(detail.map((row) => [row.label, row.value]));
  assert.equal(value.meaning, "Catalyst System Efficiency Below Threshold Bank 1");
  assert.equal(value.Stored, "Yes");
  assert.equal(value.Pending, "No");
  assert.equal(value.System, "Powertrain");
  assert.equal(value.Source, "Generic");
  assert.equal(value.Area, "Auxiliary Emission Controls");
  assert.equal(codeFacts("P3000").source, "Jointly Defined");
  const missingList = codeDetail("P0420", { stored: null, pending: ["P0133"] });
  const missingValue = Object.fromEntries(missingList.map((row) => [row.label, row.value]));
  assert.equal(missingValue.Stored, "No Answer");
  assert.equal(missingValue.Pending, "No");
  assert.equal(missingValue.Permanent, "No Answer");
  assert.equal(codeFacts("P1300").source, "Manufacturer");
  assert.equal(codeFacts("P1300").area, "Ignition System or Misfire");
  assert.equal(codeFacts("P0900").area, "");
});

test("freeze frame zero and a frame for another code", () => {
  assert.equal(parseFreezeCode("42 02 00 00 00").state, "empty");
  assert.equal(freezeSection("P0420", parseFreezeCode("42 02 00 00 00"), []).line, "No Freeze Frame");
  assert.equal(parseFreezeCode("42 02 00 01 33").code, "P0133");
  assert.equal(freezeSection("P0420", parseFreezeCode("42 02 00 01 33"), []).line, "No Freeze Frame");
  const rows = freezeValues({ 0x0D: [100], 0x0C: [0x17, 0x70] });
  const section = freezeSection("P0420", parseFreezeCode("42 02 00 04 20"), rows);
  assert.equal(section.line, "");
  assert.equal(section.rows[0].value, "62 mph");
  assert.equal(section.rows[1].value, "1500 rpm");
});

test("the volt button row stays three buttons", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../css/app.css", import.meta.url), "utf8");
  const ids = [...html.matchAll(/id="(diag|data|trip-reset|connect)"/g)].map((match) => match[1]);
  assert.deepEqual(ids, ["diag", "trip-reset", "connect"]);
  assert.equal(html.includes(">DATA<"), false);
  assert.equal(css.includes("justify-content: center"), true);
  assert.equal(css.includes("space-evenly"), false);
});
