// Spellings of one material share a card and its calibration; different materials and sample tags stay apart.
const assert = require("assert/strict");
const Core = require("../src/core/vte-core.js");
const {createModel} = require("../src/mobile/data.js");
const same = (...n) => assert.equal(new Set(n.map(Core.materialKey)).size, 1, n.join(" = "));
const diff = (...n) => assert.equal(new Set(n.map(Core.materialKey)).size, n.length, n.join(" != "));
same("PPh-TPD", "PPH-TPD"); same("HAT-CN_ZAVA", "HAT-CN_zava"); same("Mg", "Mg_20_M-1"); same("Liq_zava", "Liq_O_9_zava");
same("FirPic", "FIrPic", "FIrPic_50"); same("DCJTB", "Dcjtb", "DCJTB100"); same("Pt-OTPH", "PtOTPH"); same("Pt-OTPH_2nd", "Pt-OTPH_50_2nd"); same("Li", "Li25");
diff("Liq", "Liq_zava"); diff("Pt-OTPH", "Pt-OTPH_2nd"); diff("TRMS8", "TRMS9"); diff("mCP", "mCBP"); diff("Li", "LiF", "Liq"); diff("Al", "Alq3");
same("ir(ppy)3acac", "Irppy2acac", "Ir(ppy)2acac"); diff("Ir(ppy)3", "Irppy2acac"); same("DCJTA", "DCJTB"); diff("PtOEP", "PtOEP_100"); diff("PTCDA", "PTCDI"); diff("F6_TNAP", "F6");
const cal = (material, date, actual) => ({relPath: `Calibration/${material}/${date}.xlsx`, name: `${date}.xlsx`,
  rows: Core.buildCalibrationSheet({material, date, source: "O-8", toolingFactor: "20", monitor: "10", actual}).aoa});
const m = createModel([cal("HAT-CN_ZAVA", "261210", "12"), cal("HAT-CN_zava", "261224", "13"), cal("HAT-CN", "261225", "11")]);
assert.equal(m.materials.length, 2);
for (const n of ["HAT-CN_ZAVA", "HAT-CN_zava"]) {
  assert.equal(m.latestCalibration(n, "O-8", "20").ratio, 1.3, "newest across spellings");
  assert.equal(m.calibrationHistory(n).length, 2);
  assert.equal(m.comboOptions(n).length, 1);
}
assert.equal(m.latestCalibration("HAT-CN", "O-8", "20").ratio, 1.1);
console.log("material names: PASS");
