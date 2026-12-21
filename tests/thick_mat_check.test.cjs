// 861 slot vs selected material: match / mismatch / notation / no info; summary columns; meta round trip.
const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const Core = require("../src/core/vte-core.js");
global.localStorage = {getItem: () => "http://127.0.0.1:1", setItem() {}};
global.document = {hidden: false};
new Function(fs.readFileSync(path.join(__dirname, "..", "src", "mobile", "thick.js"), "utf8")).call(global);
const T = global.VTEThick;
const L = (material, tf, extra = {}) => ({...Core.DRAFT_LAYER_DEFAULTS, material, tooling_factor: tf, sensor_port: "C", ...extra});
const S = (name, tooling, no = 17) => ({no, name, tooling});

// match, notation differences ignored
assert.equal(T.matCheck(L("Irppy3_100", "100"), S("Irppy3_100", 100)).state, "ok");
assert.equal(T.matCheck(L("Ir(ppy)3", "100"), S("Irppy3_100", 100)).state, "ok");
assert.equal(T.matCheck(L("CBP", "50.3"), S("cbp_50", 50)).state, "ok");
// mismatch: TF and name
const tfBad = T.matCheck(L("Irppy3_100", "100"), S("Irppy3_150", 150, 18));
assert.equal(tfBad.state, "bad");
assert.equal(tfBad.text, "861 C#18 Irppy3_150 (TF 150) ≠ 선택 Irppy3_100 (TF 100)");
assert.equal(T.matCheck(L("TPBi", "100"), S("Irppy3_100", 100)).state, "bad");
assert.equal(T.matCheck(L("Irppy3", "100"), S("Irppy3_100", 100)).state, "ok");
// TF tolerance and unknown TF
assert.equal(T.matCheck(L("Al", "20.4"), S("Al", 20)).state, "ok");
assert.equal(T.matCheck(L("Al", "21"), S("Al", 20)).state, "bad");
assert.equal(T.matCheck(L("Al", ""), S("Al", 20)).state, "ok");
assert.equal(T.matCheck(L("Al", "20"), S("Al", null)).state, "ok");
// no information -> grey, never red
assert.equal(T.matCheck(L("", "20"), S("Al", 20)).state, "none");
assert.equal(T.matCheck(L("Al", "20"), null).state, "none");
assert.equal(T.matCheck(L("Al", "20"), S("", 20)).state, "none");

// stamping from /live; finished layers are not touched; old server (no material_name) leaves layer alone
const lp = {C: {material_no: 18, material_name: "Irppy3_150", material_tooling: 150}};
const run = L("Irppy3_100", "100", {started_ms: 1}); T.stampSlot(run, lp);
assert.equal(T.matCheckLayer(run).state, "bad");
// prepared ahead (not started): never stamped, so saving it is not blocked (A 12-05)
const ahead = L("Irppy3_100", "100"); T.stampSlot(ahead, lp); assert.equal(ahead.slot_name, undefined);
assert.notEqual(T.matCheckLayer(ahead).state, "bad");
const done = L("Irppy3_100", "100", {started_ms: 1, ended_ms: 5}); T.stampSlot(done, lp); assert.equal(done.slot_name, undefined);
const old = L("Irppy3_100", "100", {started_ms: 1}); T.stampSlot(old, {C: {material_no: 18}}); assert.equal(old.slot_name, undefined);
assert.equal(T.matCheckLayer(old).state, "none");

// xlsx summary: new columns appended, old ones keep their positions; meta round trip
const row = Core.thickSummaryRow(run, 0);
const h = Core.SUMMARY_HEAD, n = h.length;
assert.deepEqual(h.slice(19, 22), ["861 slot", "861 name", "861 tooling"]);
assert.equal(h[0], "Layer"); assert.equal(h[18], "Codep cum vol% (real)");
assert.deepEqual(row.slice(19, 22), ["18", "Irppy3_150", "150"]);
const back = Core.thickFromMeta({[Core.THICK_KEY]: Core.thickToMeta([run])[Core.THICK_KEY]}, [L("Irppy3_100", "100")])[0];
assert.equal(back.slot_name, "Irppy3_150"); assert.equal(back.slot_tf, "150");
// an old-format sheet (16 summary columns) still parses and merges
const oldSheet = [h.slice(0, 19), [1, "X", "O1", "C", "t", "t", "", "", "", "", "", "", "", "", "", "", 1000, 2000, ""], [], Core.SERIES_HEAD];
assert.ok(Core.thickSheetParse(oldSheet));
console.log("thick_mat_check ok");

// crystal life/freq (12-22): server /layers xtal_* -> layer -> xlsx columns 22..25, meta round trip
{
  const lp = T.layerPatch({}, {t0: 10, xtal_health0: 96, xtal_freq0: 5930716.4});
  assert.equal(lp.xtal_h0, "96"); assert.equal(lp.xtal_f0, "5930716");
  assert.deepEqual(Core.SUMMARY_HEAD.slice(22, 26), ["Crystal life start (%)", "Crystal life end (%)", "Crystal freq start (Hz)", "Crystal freq end (Hz)"]);
  const x = Object.assign(L("TAPC_100", "100", {started_ms: 1, ended_ms: 5}), {xtal_h0: "96", xtal_h1: "95", xtal_f0: "5930716", xtal_f1: "5929718"});
  assert.deepEqual(Core.thickSummaryRow(x, 0).slice(22, 26), ["96", "95", "5930716", "5929718"]);
  const xb = Core.thickFromMeta({[Core.THICK_KEY]: Core.thickToMeta([x])[Core.THICK_KEY]}, [L("TAPC_100", "100")])[0];
  assert.equal(xb.xtal_f1, "5929718");
}
console.log("thick xtal ok");
