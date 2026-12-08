// Saving keeps only the draft's own ThickMon rows: stale rows of another log (11-20 CBP log carried 11-17 rows) are dropped.
const assert = require("assert/strict");
const Core = require("../src/core/vte-core.js");
const H = Core.SUMMARY_HEAD, S = Core.SERIES_HEAD;
const row = (n, mat, port, t0, t1) => { const r = Array(H.length).fill(null); r[0] = n; r[1] = mat; r[3] = port; r[4] = "x" + t0; r[16] = t0; r[17] = t1; return r; };
const ser = (n, port, t) => [n, port, "", t / 1000, 1, 0.1, null, 10, null];
const old = [H, row(1, "CBP", "B", 1000000, 2000000), row(6, "BPhen", "D", 9000000, 9500000), [], S, ser(1, "B", 1500000), ser(6, "D", 9200000)];
const out = Core.thickSheetMerge(old, [row(1, "CBP", "B", 1000000, 2000000)], [ser(1, "B", 1600000)]);
const p = Core.thickSheetParse(out);
assert.deepEqual(p.summary.map(r => r[1]), ["CBP"]);
assert.ok(p.series.every(r => r[1] === "B"), "foreign series dropped");
assert.equal(p.series.length, 2);
console.log("thick_merge_drop ok");
