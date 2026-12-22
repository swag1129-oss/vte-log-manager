// Depositions that ran while the app was closed (12-22 Al by PID: opened 30 min 28 s after the shutter, so auto start never saw it).
const assert = require("assert/strict");
global.localStorage = {getItem: () => null};
const T0 = require("../src/mobile/thick.js"); const T = global.VTEThick || T0;
const S = Date.parse("2026-12-22T23:44:00+09:00"), H = 3600000, at = m => S + m * 60000;
const run = (a, b, name, x = {}) => ({port: "A", source: "shutter", partial: 0, t0: at(a) / 1000, t1: at(b) / 1000, material_name: name, material_no: 8, ...x});
const lif = {sensor_port: "A", material: "LiF", started_ms: at(46), ended_ms: at(51)}, al = {sensor_port: "A", material: "Al"};
const runs = [run(46, 51, "LiF"), run(53, 55, "Al", {source: "rate"}), run(57, 85, "Al_auto")], now = at(88);
assert.equal(T.missedRun(al, [lif, al], runs, S, now), runs[2], "PID slot name matches, shutterless warm-up ignored");
assert.equal(T.missedRun({...al, material: "Ag"}, [lif], runs, S, now), null, "other material");
assert.equal(T.missedRun({...al, sensor_port: "B"}, [lif], runs, S, now), null, "other port");
assert.equal(T.missedRun({...al, auto_skip_ms: at(57)}, [lif, al], runs, S, now), null, "cancelled by the user stays cancelled");
assert.equal(T.missedRun(al, [lif, al], [run(51 + 200, 51 + 210, "Al")], S, at(400)), null, "someone else's run hours later");
assert.equal(T.missedRun(al, [al], [run(-30, -5, "Al")], S, now), null, "before the log was made");
assert.equal(T.missedRun(al, [al], runs, 0, now), null, "no reference time");
assert.equal(T.missedRun(al, [{sensor_port: "A", started_ms: at(80)}, al], runs, S, now), null, "port busy");
// Two waiting layers take the runs in order; one layer with a false start takes the last run.
const a1 = {...al}, a2 = {...al}, two = [run(10, 20, "Al"), run(30, 40, "Al")];
assert.equal(T.missedRun(a1, [a1, a2], two, S, now), two[0]);
assert.equal(T.missedRun(a2, [{...a1, started_ms: at(10), ended_ms: at(20)}, a2], two, S, now), two[1]);
assert.equal(T.missedRun(al, [al], two, S, now), two[1]);
// Still running since longer than the pre-Start watch.
const open = [{port: "A", kind: "shutter_open", ts: at(57) / 1000, blip: 0}];
assert.equal(T.missedRunning(al, [lif, al], open, "Al_auto", S, at(90)), at(57));
assert.equal(T.missedRunning(al, [lif, al], open, "LiF", S, at(90)), null);
assert.equal(T.missedRunning(al, [lif, al], [...open, {port: "A", kind: "shutter_close", ts: at(85) / 1000, blip: 0}], "Al_auto", S, at(90)), null);
console.log("thick missed ok");
