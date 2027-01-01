/* Thickness-monitor server client (Telemark loggers on the evaporator PC). All calls fail soft: no server means manual entry only. */
(function (root) {
  "use strict";
  const Core = root.VTECore || (typeof require === "function" ? require("../core/vte-core.js") : null);
  const KEY = "vte.thickUrl";
  const SENSORS = ["A", "B", "C", "D"];
  // Evaporation source -> [monitor port, sensor number on that port]. Single place to edit when the monitor wiring changes.
  const SOURCE_SENSOR = {"M-1": ["A", 1], "M-2": ["A", 2], "M-3": ["B", 1], "O-1": ["B", 2], "O-2": ["B", 2], "O-3": ["C", 1], "O-4": ["C", 1], "O-5": ["C", 2], "O-6": ["D", 1], "O-7": ["D", 1], "O-8": ["D", 2], "O-9": ["D", 2]};
  const BUILTIN_SENSOR = JSON.stringify(SOURCE_SENSOR);
  // Server /config (sources.json) replaces the table in place; any failure keeps the built-in/last good table.
  function applyConfig(cfg) {
    const src = cfg && cfg.sources;
    if (!src || typeof src !== "object") return false;
    const next = {};
    for (const [k, v] of Object.entries(src)) if (v && /^[A-D]$/.test(v.port) && Number.isFinite(Number(v.sensor))) next[String(k).toUpperCase()] = [v.port, Number(v.sensor)];
    if (!Object.keys(next).length) return false;
    for (const k of Object.keys(SOURCE_SENSOR)) delete SOURCE_SENSOR[k];
    Object.assign(SOURCE_SENSOR, next);
    return true;
  }
  const resetConfig = () => { for (const k of Object.keys(SOURCE_SENSOR)) delete SOURCE_SENSOR[k]; Object.assign(SOURCE_SENSOR, JSON.parse(BUILTIN_SENSOR)); };
  let cfgAt = 0, cfgBusy = null;
  function ensureConfig() {
    if (Date.now() - cfgAt < 3600000) return Promise.resolve();
    if (!cfgBusy) cfgBusy = getJson("/config", 5000).then(c => { cfgAt = Date.now() - (applyConfig(c) ? 0 : 3300000); }).catch(() => {}).finally(() => { cfgBusy = null; });
    return cfgBusy;
  }
  const sensorFor = src => { const m = SOURCE_SENSOR[String(src || "").trim().toUpperCase()]; return m ? {port: m[0], sensor: m[1]} : null; };
  const sourceNames = (port, sensor) => Object.keys(SOURCE_SENSOR).filter(k => SOURCE_SENSOR[k][0] === port && SOURCE_SENSOR[k][1] === sensor).join("/");
  // Sets layer.sensor_port from its source unless the user picked one by hand (or an existing log already has one).
  function autoSensor(layer, editing) {
    if (layer.sensor_manual || (editing && layer.sensor_port)) return false;
    const m = sensorFor(layer.port);
    if (!m || layer.sensor_port === m.port) return false;
    layer.sensor_port = m.port;
    return true;
  }
  // Fills only blank sensor_port on every layer (loaded presets/logs/drafts); keeps existing and manual values.
  function fillSensors(layers) {
    let n = 0;
    for (const l of layers || []) if (!l.sensor_port && !l.sensor_manual && autoSensor(l, false)) n++;
    return n;
  }
  // Warning when the monitor port's active sensor differs from the one wired to the layer's source. `livePorts` = /live `ports`.
  function sensorWarning(layer, livePorts) {
    const m = sensorFor(layer.port);
    if (!m || layer.sensor_port !== m.port) return "";
    const p = livePorts && livePorts[m.port];
    if (!p || p.sensor === null || p.sensor === undefined || Number(p.sensor) === m.sensor) return "";
    return `${m.port}는 지금 센서 ${p.sensor}(${sourceNames(m.port, Number(p.sensor)) || "?"}) — ${layer.port}는 센서 ${m.sensor}`;
  }
  // 861 slot vs the layer's chosen material. Names: lowercase alphanumerics, trailing "_<number>" (tooling factor) stripped; TF compared within +-0.5.
  // Material identity = first "_" token, letters/digits only (861 slots carry suffixes: _100 tooling, _auto, _O_9, _monit3).
  // Trailing digits are tried off as well (Ag100 = Ag) only when the plain tokens differ; the tooling check catches _100 vs _150.
  const slotBody = n => String(n === null || n === undefined ? "" : n).split("_")[0].toLowerCase().replace(/[^a-z0-9]/g, "");
  const sameMat = (a, b) => { const x = slotBody(a), y = slotBody(b); return x === y || (x.replace(/\d+$/, "") === y.replace(/\d+$/, "") && x.replace(/\d+$/, "") !== "" && (/^\D+$/.test(x) || /^\D+$/.test(y))); };
  function slotOf(layer, livePorts) {
    const p = livePorts && layer && layer.sensor_port && livePorts[layer.sensor_port];
    if (!p || p.material_name === undefined) return null;
    return {no: p.material_no, name: p.material_name, tooling: p.material_tooling};
  }
  function matCheck(layer, slot) {
    const mat = String((layer && layer.material) || "").trim();
    const nm = slot && slot.name !== null && slot.name !== undefined ? String(slot.name).trim() : "";
    if (!mat || !nm) return {state: "none", text: !mat ? "재료 미선택 — 861 슬롯 비교 불가" : "861 슬롯 이름 정보 없음"};
    const tf = Number(layer.tooling_factor), st = Number(slot.tooling);
    const haveTf = String(layer.tooling_factor ?? "").trim() !== "" && Number.isFinite(tf) && slot.tooling !== null && slot.tooling !== undefined && Number.isFinite(st);
    const sfx = n => (/_(\d+(?:\.\d+)?)\s*$/.exec(String(n)) || [])[1], sa = sfx(mat), sb = sfx(nm);
    const nameOk = sameMat(mat, nm) && !(sa && sb && Number(sa) !== Number(sb)), tfOk = !haveTf || Math.abs(tf - st) <= 0.5;
    if (nameOk && tfOk) return {state: "ok", text: ""};
    const fmt = v => (Number.isFinite(Number(v)) && String(v ?? "") !== "" ? String(Math.round(Number(v) * 100) / 100) : "?");
    return {state: "bad", text: `861 ${layer.sensor_port}#${slot.no} ${nm} (TF ${fmt(slot.tooling)}) ≠ 선택 ${mat} (TF ${fmt(layer.tooling_factor)})`};
  }
  // Remember the slot a layer was recorded against (running/preheating layers only; finished layers keep what they had).
  // A 12-05: layers set up in advance (not started) are not stamped/blocked — the 861 is still on the current layer's slot.
  function stampSlot(layer, livePorts) {
    if (!layer || layer.ended_ms || !layer.started_ms) return;
    const s = slotOf(layer, livePorts);
    if (s) { layer.slot_no = s.no === null || s.no === undefined ? "" : String(s.no); layer.slot_name = s.name === null || s.name === undefined ? "" : String(s.name); layer.slot_tf = s.tooling === null || s.tooling === undefined ? "" : String(s.tooling); }
  }
  const layerSlot = l => (l && l.slot_name ? {no: l.slot_no, name: l.slot_name, tooling: l.slot_tf === "" || l.slot_tf === undefined ? null : Number(l.slot_tf)} : null);
  const matCheckLayer = l => (l && l.sensor_port ? matCheck(l, layerSlot(l)) : {state: "ok", text: ""});
  // Layers of one co-dep block that share a physical sensor (e.g. O-1 + O-2) read the summed thickness.
  function sharedSensorNote(layers) {
    if (!layers || layers.length < 2) return "";
    const seen = new Map();
    for (const l of layers) { const m = sensorFor(l.port); if (m) { const k = m.port + m.sensor; seen.set(k, [...(seen.get(k) || []), l.port]); } }
    const hit = [...seen.values()].find(a => new Set(a).size > 1);
    return hit ? `센서 공유(${[...new Set(hit)].join("+")}) — 두께 합산` : "";
  }
  const DEFAULT_URL = "https://thermalevaporator.tail95c053.ts.net";
  const url = () => (localStorage.getItem(KEY) || DEFAULT_URL).trim().replace(/\/+$/, "");
  const enabled = () => Boolean(url());

  async function getJson(path, ms = 8000) {
    const base = url();
    if (!base) return null;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ms);
    try {
      const r = await fetch(base + path, {signal: ac.signal, cache: "no-store"});
      return r.ok ? await r.json() : null;
    } catch (e) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  // Tells the alert service which thickness a layer must reach (best effort; failures ignored).
  const TOKEN_KEY = "vte.thickToken", POST_KEY = "vte.thickLastPost";
  const lastPost = () => { try { return JSON.parse(localStorage.getItem(POST_KEY) || "null"); } catch (e) { return null; } };
  async function postJson(path, body) {
    const base = url();
    if (!base) return null;
    const tok = (localStorage.getItem(TOKEN_KEY) || "").trim();
    let rec;
    try {
      const r = await fetch(base + path, {method: "POST", body: JSON.stringify(body), keepalive: true, headers: tok ? {"X-Thick-Token": tok} : {}});
      rec = {at: Date.now(), path, ok: r.ok, status: r.status};
    } catch (e) { rec = {at: Date.now(), path, ok: false, status: 0}; }
    try { localStorage.setItem(POST_KEY, JSON.stringify(rec)); } catch (e) { /* ignore */ }
    return rec;
  }
  const setTarget = (port, label, targetNm, startNm, logId) => {
    const t = Number(targetNm), s = Number(startNm);
    return t > 0 && Number.isFinite(s) ? postJson("/target", {port, layer_label: label || "", target_monitor_nm: t, start_thk_nm: s, log_id: logId || ""}) : null;
  };
  const clearTarget = (port, label) => postJson("/target/clear", {port, layer_label: label || ""});
  // Optional 2nd arg: /live row. Mixed-ASCII rows (proto "mixed") also carry the active crystal; older rows lack it and the badge is unchanged.
  const healthBadge = (h, p) => (h === null || h === undefined || Number.isNaN(Number(h)) ? null : {text: `health ${Math.round(Number(h))}%${p && p.proto === "mixed" && p.crystal ? ` · 결정 ${p.crystal}` : ""}`, color: Number(h) <= 70 ? "#d33" : Number(h) <= 80 ? "#e8890c" : ""});
  const live = async () => (await getJson("/live"))?.ports || null;
  // lite=1: only the fields this app reads (server also gzips: 30 min ≈ 45 KB instead of 1.5 MB).
  // pre: preheat view — server drops 861 rows with power 0 and keeps one row per 5 s (flag rows always kept).
  async function range(port, fromMs, toMs, ms = 8000, pre = false) {
    const j = await getJson(`/range?port=${encodeURIComponent(port)}&from=${Math.floor(fromMs / 1000)}&to=${Math.ceil(toMs / 1000)}&lite=1${pre ? "&on=1&every=5" : ""}`, ms);
    return j ? (j.rows || []) : null;
  }
  // Source thermocouple controllers (TK4S) exist for O-n only; M-n has no temperature.
  const tempSource = l => { const m = /^O-\d$/.exec(String((l && l.port) || "").trim().toUpperCase()); return m ? m[0] : null; };
  async function tempRange(source, fromMs, toMs, ms = 8000) {
    const j = await getJson(`/temp_range?source=${encodeURIComponent(source)}&from=${Math.floor(fromMs / 1000)}&to=${Math.ceil(toMs / 1000)}`, ms);
    return j ? (j.rows || []) : null;
  }
  async function layersRange(port, fromMs, toMs, ms = 8000) {
    const j = await getJson(`/layers?port=${encodeURIComponent(port)}&from=${Math.floor(fromMs / 1000)}&to=${Math.ceil(toMs / 1000)}`, ms);
    return j && Array.isArray(j.rows) ? j.rows : null;
  }
  async function eventsRange(port, fromMs, toMs, ms = 8000) {
    const j = await getJson(`/events?port=${encodeURIComponent(port)}&from=${Math.floor(fromMs / 1000)}&to=${Math.ceil(toMs / 1000)}`, ms);
    return j && Array.isArray(j.rows) ? j.rows : null;
  }
  const MATCH_S = 5;
  // Server layer (shutter open..close) on this port whose start is within ±5 s of the layer's start; null -> caller falls back to the local logic.
  function matchLayer(srvLayers, port, startMs) {
    let best = null, bd = MATCH_S * 1000 + 1;
    for (const r of srvLayers || []) {
      if (!r || r.port !== port || !Number.isFinite(Number(r.t0))) continue;
      const d = Math.abs(r.t0 * 1000 - startMs);
      if (d < bd) { best = r; bd = d; }
    }
    return bd <= MATCH_S * 1000 ? best : null;
  }
  // Blank-only fields from a matched server layer. End values need a finished (non-partial) layer whose close is within ±5 s of the layer's end.
  function layerPatch(l, m) {
    const p = {};
    if (!m) return p;
    const put = (k, v, d) => { if (!l[k] && num(v) !== null) p[k] = fmtNum(num(v), d); };
    put("start_thk", m.thk0_nm, 2); put("start_power", m.p0, 1); put("start_temp", m.temp0, 1);
    put("xtal_h0", m.xtal_health0, 0); put("xtal_f0", m.xtal_freq0, 0);  // crystal life (%) / frequency (Hz) at start, server median of 30 s
    if (!l.det_ms) { p.det_ms = Math.round(m.t0 * 1000); if (!l.det_power && num(m.p0) !== null) p.det_power = fmtNum(num(m.p0), 1); if (!l.det_temp && num(m.temp0) !== null) p.det_temp = fmtNum(num(m.temp0), 1); }
    if (l.ended_ms && !m.partial && Math.abs(m.t1 * 1000 - l.ended_ms) <= MATCH_S * 1000) {
      put("end_thk", m.thk1_nm, 2); put("end_rate", m.rate_end, 3); put("end_power", m.p1, 1); put("end_temp", m.temp1, 1);
      put("avg_rate", m.rate_avg, 3); put("mon_diff", m.dthk_nm, 2);
      put("xtal_h1", m.xtal_health1, 0); put("xtal_f1", m.xtal_freq1, 0);
    }
    return p;
  }
  // Server events -> auto start/stop (shutter open/close, blip=1 ignored). Same contract as findAutoStart/findAutoStop.
  function eventStart(l, layers, events, now) {
    if (!l || l.started_ms || !l.sensor_port) return null;
    const same = (layers || []).filter(x => x && x.sensor_port === l.sensor_port);
    if (same.some(x => x.started_ms && !x.ended_ms)) return null;
    const floor = Math.max(l.auto_skip_ms || 0, ...same.map(x => Math.max(x.started_ms || 0, x.ended_ms || 0)));
    let best = null;
    for (const e of events || []) if (e.kind === "shutter_open" && !e.blip && e.port === l.sensor_port && Math.round(e.ts * 1000) > floor && e.ts * 1000 <= now - BLIP_MS) best = e;
    return best ? Math.round(best.ts * 1000) : null;
  }
  function eventStop(l, events, now) {
    if (!l || !l.started_ms || l.ended_ms || !l.sensor_port) return null;
    const floor = Math.max(l.started_ms, l.auto_end_skip_ms || 0);
    for (const e of events || []) if (e.kind === "shutter_close" && !e.blip && e.port === l.sensor_port && Math.round(e.ts * 1000) > floor && e.ts * 1000 <= now + 5000) return Math.round(e.ts * 1000);
    return null;
  }
  const num = v => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
  // Depositions the phone missed because the app was closed: the pre-Start watch only looks back PRE_MS (12-22 Al: opened 28 s too late).
  // A run belongs to an unstarted layer when port and 861 slot name match and it began after the log was made / after the port's last layer
  // and within MISSED_MS of the log's last activity. `runs` = finished shutter layers from the server.
  const MISSED_MS = 3 * 3600000;
  function missedWindow(l, layers, since) {
    if (!l || l.started_ms || !l.sensor_port || !String(l.material || "").trim()) return null;
    const last = x => Math.max(x.started_ms || 0, x.ended_ms || 0);
    const all = (layers || []).filter(Boolean), same = all.filter(x => x.sensor_port === l.sensor_port);
    if (same.some(x => x.started_ms && !x.ended_ms)) return null;
    const base = Math.max(since || 0, ...all.map(last));
    return base ? {from: Math.max(since || 0, l.auto_skip_ms || 0, ...same.map(last)), to: base + MISSED_MS} : null;
  }
  function missedRun(l, layers, runs, since, now) {
    const w = missedWindow(l, layers, since);
    if (!w || !w.from) return null;
    const hits = (runs || []).filter(r => r && r.port === l.sensor_port && r.source === "shutter" && !r.partial && r.t1 && Math.round(r.t0 * 1000) > w.from && r.t0 * 1000 <= w.to
      && r.t1 * 1000 <= now - BLIP_MS && (r.t1 - r.t0) * 1000 > BLIP_MS && r.material_name && sameMat(l.material, r.material_name)).sort((a, b) => a.t0 - b.t0);
    // Several layers of this material may still be waiting: each takes its own run in order; with more runs than layers the earliest ones were false starts.
    const waiting = layers.filter(x => x && !x.started_ms && x.sensor_port === l.sensor_port && sameMat(x.material, l.material)).length;
    return hits.length ? hits[Math.max(0, hits.length - waiting)] : null;
  }
  // Still depositing, but opened longer ago than the pre-Start watch can see.
  function missedRunning(l, layers, events, slotName, since, now) {
    const w = missedWindow(l, layers, since);
    if (!w || !w.from || !slotName || !sameMat(l.material, slotName)) return null;
    const ev = (events || []).filter(e => e && e.port === l.sensor_port && !e.blip && (e.kind === "shutter_open" || e.kind === "shutter_close")).sort((a, b) => a.ts - b.ts);
    const e = ev[ev.length - 1], ms = e ? Math.round(e.ts * 1000) : 0;
    return e && e.kind === "shutter_open" && ms > w.from && ms <= w.to && ms <= now - PRE_MS ? ms : null;
  }
  let missedAt = 0, missedBusy = null;
  // ctx: {layers(), since(), missed(i, run, runsByPort), autoStart(i, ms)}. Returns how many layers were filled in.
  function backfill(ctx, force = false) {
    if (!enabled() || !ctx.missed) return Promise.resolve(0);
    if (missedBusy) return missedBusy;
    if (!force && Date.now() - missedAt < 60000) return Promise.resolve(0);
    missedAt = Date.now();
    missedBusy = (async () => {
      const layers = ctx.layers(), since = ctx.since(), now = Date.now(), runs = {}, events = {};
      const waiting = layers.filter(l => missedWindow(l, layers, since));
      if (!waiting.length) return 0;
      const lo = Math.min(...waiting.map(l => missedWindow(l, layers, since).from)), hi = Math.min(now, Math.max(...waiting.map(l => missedWindow(l, layers, since).to)));
      if (!lo || hi <= lo) return 0;
      const ports = [...new Set(layers.filter(l => l && l.sensor_port).map(l => l.sensor_port))];
      const [lp] = await Promise.all([live(), ...ports.map(async p => { [runs[p], events[p]] = await Promise.all([layersRange(p, lo, hi, 6000), eventsRange(p, lo, now, 6000)]); })]);
      let n = 0;
      for (let i = 0; i < layers.length; i++) {
        if (ctx.layers() !== layers) break;  // another log was opened meanwhile
        const l = layers[i], p = l && l.sensor_port, run = p ? missedRun(l, layers, runs[p], since, now) : null;
        if (run) { ctx.missed(i, run, runs); n++; continue; }
        const ms = p ? missedRunning(l, layers, events[p], lp && lp[p] && lp[p].material_name, since, now) : null;
        if (ms) { ctx.autoStart(i, ms); n++; }
      }
      return n;
    })().catch(() => 0).finally(() => { missedBusy = null; });
    return missedBusy;
  }
  // Values for the form: thickness (5 s median) in nm, rate_fit (adaptive 10-60 s slope of it) in Å/s, power in %. Raw RS232 `rate` is never used for autofill.
  async function snapshot(port) {
    let lp = await live();
    if (!lp) lp = await live();
    const p = lp?.[port];
    if (!p || !p.ok) return null;
    // 861 reports the source power (%) on the wire; 0 means the source is not wired to it (or off), so it is never autofilled. Other models: power is a manual knob.
    return {thk: num(p.thk_med ?? p.thk_nm), rate: num(p.rate_fit), power: is861(p) && num(p.power) > 0 ? num(p.power) : null, proto: p.proto || "360c", crystal: num(p.crystal), avg_rate: num(p.avg_rate)};
  }

  const is861 = r => Boolean(r) && String(r.model) === "861";
  const hasPower861 = rows => rows.some(r => is861(r) && num(r.power) > 0);
  const fmtNum = (v, d) => (v === null || v === undefined ? "" : String(Math.round(v * 10 ** d) / 10 ** d));
  const hms = ms => new Date(ms).toTimeString().slice(0, 8);

  // ---------- chart ----------
  const PANELS = [
    {key: "thk_med", label: "두께", unit: "nm", color: "#2b6cb0", slope: true, zero: 0.3},
    {key: "rate_fit", label: "레이트", unit: "Å/s", color: "#c05621", dots: "rate", zero: 1},
    {key: "power", label: "파워", unit: "%", color: "#2f855a", zero: 0, minSpan: 2},  // ROI: axis fits the data (12-22 A), at least 2 %p tall
    {key: "temp", label: "온도", unit: "°C", color: "#b83280", zero: 0}
  ];
  const TEMP_KEY = "vte.chart.temp";
  const tempOn = () => { try { return localStorage.getItem(TEMP_KEY) === "1"; } catch (e) { return false; } };
  const hm = ms => new Date(ms).toTimeString().slice(0, 5);
  function niceStep(span, n) {
    const raw = span / n, p = 10 ** Math.floor(Math.log10(raw)), m = raw / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
  }
  const MIN_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360];
  // opts.panels: keys to draw (default: those with data). opts.title: header text (time range is appended). The y axis follows the fitted line only; gray raw RS232 dots are clipped to it.
  const LAST5_KEY = "vte.chart.last5";
  const last5 = () => { try { return localStorage.getItem(LAST5_KEY) === "1"; } catch (e) { return false; } };
  function drawChart(canvas, rows, t0, t1, startMs, endMs, port, opts = {}) {
    if (opts.toggle) {
      canvas._args = [rows, t0, t1, startMs, endMs, port, opts];
      if (!canvas._chipBound && canvas.addEventListener) {
        canvas._chipBound = true;
        canvas.addEventListener("click", e => {
          const r = canvas.getBoundingClientRect(), hit = c => c && e.clientX - r.left >= c[0] && e.clientX - r.left <= c[0] + c[2] && e.clientY - r.top >= c[1] && e.clientY - r.top <= c[1] + c[3];
          if (hit(canvas._chip)) { try { localStorage.setItem(LAST5_KEY, last5() ? "0" : "1"); } catch (err) { /* ignore */ } }
          else if (hit(canvas._chipT)) { try { localStorage.setItem(TEMP_KEY, tempOn() ? "0" : "1"); } catch (err) { /* ignore */ } }
          else return;
          for (const cv of document.querySelectorAll("canvas")) if (cv._args && cv._chipBound) drawChart(cv, ...cv._args);
        });
      }
      if (last5() && t1 - t0 > 300000) t0 = t1 - 300000;
    }
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 300;
    const tempSer = opts.tempSeries ? opts.tempSeries.filter(t => t.rows && t.rows.length) : null;  // co-dep: one temperature line per source
    const hasTemp = Boolean(tempSer ? tempSer.length : opts.temps && opts.temps.length);
    const wanted = opts.panels ? PANELS.filter(p => opts.panels.includes(p.key)) : PANELS.filter(p => p.key !== "temp" && rows.some(r => num(r[p.key]) !== null) && !(p.key === "power" && (port === "D" && !rows.some(is861) || rows.some(is861) && !hasPower861(rows))));
    const show = wanted.length ? wanted : PANELS.slice(0, 2);
    if (hasTemp && tempOn()) show.push(PANELS[3]);
    const ph = opts.height || 92, titleH = 18, gap = 26, top = titleH;
    const h = top + show.length * (ph + gap) - gap + 22 + 14;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.height = h + "px";
    const g = canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const cs = getComputedStyle(canvas), fg = cs.color || "#444";
    const grid = "rgba(128,128,128,.32)", gridMinor = "rgba(128,128,128,.14)", axis = "rgba(128,128,128,.9)";
    const left = 46, right = w - 8, x = ms => left + (ms - t0) / Math.max(1, t1 - t0) * (right - left);
    const SER = opts.series || [{rows, color: null, name: ""}], multi = Boolean(opts.series);
    const marks = (multi ? SER.flatMap(s => s.rows) : rows).filter(r => r.flag).map(r => ({ms: r.ts * 1000, flag: r.flag}));
    const spanMin = (t1 - t0) / 60000;
    const stepMin = MIN_STEPS.find(s => spanMin / s <= Math.max(2, Math.floor((right - left) / 50))) || 360;
    const xticks = [];
    for (let m = Math.ceil(t0 / 60000 / stepMin) * stepMin; m * 60000 <= t1; m += stepMin) xticks.push(m * 60000);
    g.font = "11px sans-serif";
    g.textBaseline = "alphabetic";
    g.fillStyle = fg;
    g.textAlign = "center";
    g.font = "bold 12px sans-serif";
    const range = `${hm(startMs || t0)}–${hm(endMs || t1)}`;
    g.fillText([opts.title, range].filter(Boolean).join("  "), (left + right) / 2, 12);
    g.font = "11px sans-serif";
    show.forEach((p, k) => {
      const y0 = top + k * (ph + gap);
      const tpts = rs => rs.map(r => [r.ts * 1000, r.ok === false ? null : num(r.pv)]).filter(q => q[1] !== null && q[0] >= t0 && q[0] <= t1);
      const sers = p.key === "temp" && tempSer ? tempSer.map(t => ({...t, pts: tpts(t.rows)})) : p.key === "temp" ? [{color: null, pts: opts.temps.map(r => [r.ts * 1000, r.ok === false ? null : num(r.pv)]).filter(q => q[1] !== null && q[0] >= t0 && q[0] <= t1)}] : SER.map(s => ({...s, pts: s.rows.map(r => [r.ts * 1000, num(r[p.key])]).filter(q => q[1] !== null && q[0] >= t0)}));
      const pts = multi ? sers.flatMap(s => s.pts) : sers[0].pts;
      const dots = !multi && p.dots && port !== "D" && !is861(rows[rows.length - 1]) ? rows.map(r => [r.ts * 1000, num(r[p.dots])]).filter(q => q[1] !== null && q[0] >= t0) : [];
      let lo = pts.length ? Math.min(...pts.map(q => q[1])) : 0, hi = pts.length ? Math.max(...pts.map(q => q[1])) : 1;
      if (hi - lo < 1e-9) { lo -= 0.5; hi += 0.5; }
      if (p.minSpan && hi - lo < p.minSpan) { const c = (hi + lo) / 2; lo = Math.max(0, c - p.minSpan / 2); hi = lo + p.minSpan; }
      if (lo > 0 && lo < hi * p.zero) lo = 0;
      const pad = (hi - lo) * 0.06;
      hi += pad;
      lo = lo === 0 ? -pad : lo - pad;
      const y = v => y0 + ph - (v - lo) / (hi - lo) * ph;
      g.save();
      g.beginPath();
      g.rect(left, y0, right - left, ph);
      g.clip();
      if (startMs) {
        g.fillStyle = "rgba(237,137,54,.14)";
        const a = Math.max(left, x(startMs)), b = Math.min(right, x(endMs || t1));
        if (b > a) g.fillRect(a, y0, b - a, ph);
      }
      g.restore();
      // grid
      const ystep = niceStep(hi - lo, Math.max(2, Math.floor(ph / 26)));
      const dec = ystep >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(ystep)));
      g.strokeStyle = gridMinor;
      g.lineWidth = 1;
      g.beginPath();
      for (let v = Math.ceil(lo / (ystep / 2)) * (ystep / 2); v <= hi; v += ystep / 2) { g.moveTo(left, Math.round(y(v)) + .5); g.lineTo(right, Math.round(y(v)) + .5); }
      for (let m = Math.ceil(t0 / 60000 / (stepMin / 2)) * (stepMin / 2); m * 60000 <= t1; m += stepMin / 2) { const xm = Math.round(x(m * 60000)) + .5; g.moveTo(xm, y0); g.lineTo(xm, y0 + ph); }
      g.stroke();
      g.strokeStyle = grid;
      g.beginPath();
      for (let v = Math.ceil(lo / ystep) * ystep; v <= hi; v += ystep) { g.moveTo(left, Math.round(y(v)) + .5); g.lineTo(right, Math.round(y(v)) + .5); }
      for (const m of xticks) { g.moveTo(Math.round(x(m)) + .5, y0); g.lineTo(Math.round(x(m)) + .5, y0 + ph); }
      g.stroke();
      g.strokeStyle = axis;
      g.strokeRect(left + .5, y0 + .5, right - left - 1, ph - 1);
      g.fillStyle = fg;
      g.textAlign = "right";
      g.textBaseline = "middle";
      for (let v = Math.ceil(lo / ystep) * ystep; v <= hi; v += ystep) g.fillText((Math.abs(v) < ystep / 1e6 ? 0 : v).toFixed(dec), left - 4, y(v));
      g.textAlign = "center";
      g.textBaseline = "alphabetic";
      for (const m of xticks) g.fillText(hm(m), x(m), y0 + ph + 13);
      g.save();
      g.translate(9, y0 + ph / 2);
      g.rotate(-Math.PI / 2);
      g.fillText(`${p.label} (${p.unit})`, 0, 3);
      g.restore();
      // y = 0 baseline
      if (lo < 0 && hi > 0) {
        g.strokeStyle = "rgba(60,60,60,.85)";
        g.lineWidth = 1.2;
        g.beginPath();
        g.moveTo(left, y(0));
        g.lineTo(right, y(0));
        g.stroke();
      }
      g.save();
      g.beginPath();
      g.rect(left, y0, right - left, ph);
      g.clip();
      if (startMs) {
        g.strokeStyle = "rgba(237,137,54,.9)";
        g.lineWidth = 1;
        g.beginPath();
        for (const m of [startMs, endMs]) if (m && m >= t0 && m <= t1) { g.moveTo(x(m), y0); g.lineTo(x(m), y0 + ph); }
        g.stroke();
      }
      if (opts.detMs && opts.detMs >= t0 && opts.detMs <= t1) {
        g.strokeStyle = "rgba(47,133,90,.95)";
        g.setLineDash([3, 2]);
        g.beginPath();
        g.moveTo(x(opts.detMs), y0);
        g.lineTo(x(opts.detMs), y0 + ph);
        g.stroke();
        g.setLineDash([]);
      }
      for (const m of marks) {
        if (m.ms < t0 || m.ms > t1) continue;
        const ev = m.flag === "start" || m.flag === "stop";
        g.strokeStyle = m.flag === "reset" ? "rgba(197,48,48,.8)" : ev ? "rgba(47,133,90,.95)" : "rgba(214,158,46,.8)";
        g.beginPath();
        g.moveTo(x(m.ms), y0);
        g.lineTo(x(m.ms), y0 + (ev ? 12 : 6));
        g.stroke();
        if (ev) { g.fillStyle = "rgba(47,133,90,.95)"; g.font = "9px sans-serif"; g.textAlign = "center"; g.fillText(m.flag === "start" ? "▶" : "■", x(m.ms), y0 + 21); g.textAlign = "left"; g.font = "11px sans-serif"; }
      }
      if (pts.length) {
        g.fillStyle = "rgba(128,128,128,.6)";
        for (const q of dots) if (q[1] >= lo && q[1] <= hi) g.fillRect(x(q[0]) - 1, y(q[1]) - 1, 2, 2);
        for (const s of sers) {
          g.strokeStyle = s.color || p.color;
          g.lineWidth = 1.6;
          g.lineJoin = "round";
          g.beginPath();
          s.pts.forEach((q, n) => { if (n) g.lineTo(x(q[0]), y(q[1])); else g.moveTo(x(q[0]), y(q[1])); });
          g.stroke();
        }
        if (p.slope && !multi) {
          // tangent over the server's adaptive window (10-60 s): slope = rate_fit (A/s) = rate/10 nm/s
          const last = rows[rows.length - 1], rf = last && num(last.rate_fit), lv = last && num(last.thk_med);
          const win = num(last && last.rate_win) || 10;
          if (rf !== null && lv !== null && last.ts * 1000 <= t1) {
            g.strokeStyle = "#e53e3e";
            g.lineWidth = 2.2;
            g.beginPath();
            g.moveTo(x(last.ts * 1000 - win * 1000), y(lv - rf / 10 * win));
            g.lineTo(x(last.ts * 1000), y(lv));
            g.stroke();
          }
        }
      }
      g.restore();
      // legend (top-left inside the panel)
      if (multi ? k === 0 : (p.dots || p.slope)) {
        g.font = "10.5px sans-serif";
        const items = multi ? SER.map(s => ["line", s.name, s.color]) : p.dots ? (dots.length ? [["dot", "RS232 원값"], ["line", "기울기"]] : [["line", "기울기"]]) : [["line", "두께 (5초 중앙값)"]];
        const lum = (fg.match(/[\d.]+/g) || [0, 0, 0]).slice(0, 3).reduce((a, v, n) => a + v * [.2126, .7152, .0722][n], 0);
        const legendBg = lum > 128 ? "rgba(24,24,24,.82)" : "rgba(255,255,255,.85)";  // chart text light => dark theme
        let lx = left + 6;
        g.textAlign = "left";
        g.textBaseline = "middle";
        for (const [kind, text, col] of items) {
          const tw = g.measureText(text).width;
          g.fillStyle = legendBg;
          g.fillRect(lx - 2, y0 + 3, tw + 22, 14);
          if (kind === "dot") { g.fillStyle = "rgba(110,110,110,.9)"; g.beginPath(); g.arc(lx + 4, y0 + 10, 2.2, 0, 7); g.fill(); }
          else { g.strokeStyle = kind === "tan" ? "#e53e3e" : col || p.color; g.lineWidth = kind === "tan" ? 2.2 : 1.6; g.beginPath(); g.moveTo(lx, y0 + 10); g.lineTo(lx + 9, y0 + 10); g.stroke(); }
          g.fillStyle = fg;
          g.fillText(text, lx + 12, y0 + 10);
          lx += tw + 28;
        }
        g.font = "11px sans-serif";
      }
      g.textBaseline = "alphabetic";
      g.lineWidth = 1;
    });
    g.font = "10px sans-serif"; g.textAlign = "left"; g.textBaseline = "alphabetic";
    let lx2 = left;
    if (opts.toggle) {
      const txt = last5() ? "최근 5분" : "전체", cw = g.measureText(txt).width + 12;
      canvas._chip = [2, h - 15, cw, 14];
      g.strokeStyle = "rgba(128,128,128,.8)"; g.lineWidth = 1; g.strokeRect(2.5, h - 14.5, cw, 13);
      g.fillStyle = fg; g.fillText(txt, 8, h - 4);
      lx2 = 2 + cw + 8;
      canvas._chipT = null;
      if (hasTemp) {
        const on = tempOn(), tw2 = g.measureText("온도").width + 12;
        canvas._chipT = [lx2, h - 15, tw2, 14];
        g.strokeStyle = on ? "#b83280" : "rgba(128,128,128,.8)"; g.strokeRect(lx2 + .5, h - 14.5, tw2, 13);
        g.fillStyle = on ? "#b83280" : fg; g.fillText("온도", lx2 + 6, h - 4);
        lx2 += tw2 + 8;
      }
    }
    for (const [col, txt, dash] of [["rgba(237,137,54,.9)", "시작·끝", 0], ["rgba(47,133,90,.95)", "증착시작", 1], ["rgba(197,48,48,.8)", "리셋", 0], ["rgba(47,133,90,.95)", "▶장비Start ■Stop", 2]]) {
      g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1.4; g.setLineDash(dash === 1 ? [3, 2] : []);
      if (dash !== 2) { g.beginPath(); g.moveTo(lx2, h - 11); g.lineTo(lx2, h - 2); g.stroke(); lx2 += 4; }
      g.setLineDash([]); g.fillStyle = "rgba(128,128,128,.95)";
      g.fillText(txt, lx2, h - 3); lx2 += g.measureText(txt).width + 12;
    }
    g.fillStyle = fg; g.lineWidth = 1;
  }

  // First row at or after `ms` (fallback: last row before it), so start/end values come from the server's clock at the click, not from whenever the app got an answer.
  function rowAt(rows, ms, field, maxLagMs = 60000) {
    const t = ms / 1000;
    let best = null;
    for (const r of rows) if (r.ts >= t - 1 && r.ts <= t + maxLagMs / 1000 && num(r[field]) !== null) { best = r; break; }
    return best;
  }
  // Last 861 row with power > 0 within 10 s up to `ms` (+1 s for clock skew); null if none (power 0 = source not on this monitor).
  function powerAt(rows, ms) {
    const t = ms / 1000;
    let best = null;
    for (const r of rows) { if (r.ts > t + 1) break; if (r.ts >= t - 10 && is861(r) && num(r.power) > 0) best = num(r.power); }
    return best;
  }
  // Instrument Start/Zero (flag start|reset) within 5 s of the layer start: the monitor was zeroed, so the layer's start thickness is 0 (the event row itself still carries the pre-Zero median).
  function zeroEvent(rows, startMs) {
    const t = startMs / 1000;
    return rows.some(r => (r.flag === "start" || r.flag === "reset") && Math.abs(r.ts - t) <= 5);
  }
  // Instrument Start (flag "start") on this layer's port that no layer has used yet; null if a layer on the port is already running.
  function findAutoStart(l, layers, rows, now) {
    if (!l || l.started_ms || !l.sensor_port) return null;
    const same = (layers || []).filter(x => x && x.sensor_port === l.sensor_port);
    if (same.some(x => x.started_ms && !x.ended_ms)) return null;
    const floor = Math.max(l.auto_skip_ms || 0, ...same.map(x => Math.max(x.started_ms || 0, x.ended_ms || 0)));
    let best = null;
    for (let k = 0; k < rows.length; k++) {
      const r = rows[k];
      if (r.flag !== "start" || Math.round(r.ts * 1000) <= floor || r.ts * 1000 > now - BLIP_MS) continue;
      // Shutter open ≤ 1 s (e.g. Start with Final Thickness 0 → instant Process Complete) is not a deposition.
      const stop = rows.slice(k + 1).find(x => x.flag === "stop" || x.flag === "start");
      if (stop && stop.flag === "stop" && (stop.ts - r.ts) * 1000 < BLIP_MS) continue;
      best = r;
    }
    return best ? Math.round(best.ts * 1000) : null;
  }
  const BLIP_MS = 1500;  // 1 Hz sampling: a sub-1 s open shows as ≤ 1 sample (~1 s) apart
  // Instrument Stop (flag "stop") on this running layer's port after its start and not yet skipped (cancelled); null otherwise.
  function findAutoStop(l, rows, now) {
    if (!l || !l.started_ms || l.ended_ms || !l.sensor_port) return null;
    const floor = Math.max(l.started_ms, l.auto_end_skip_ms || 0);
    let best = null;
    for (const r of rows) if (r.flag === "stop" && Math.round(r.ts * 1000) > floor && r.ts * 1000 <= now + 5000) { best = r; break; }
    return best ? Math.round(best.ts * 1000) : null;
  }
  // Nearest good temperature reading within 30 s of `ms`; null if none (e.g. M-source, server down).
  function tempAt(temps, ms) {
    let best = null, bd = 30000;
    for (const r of temps || []) { const d = Math.abs(r.ts * 1000 - ms); if (d <= bd && r.ok !== false && num(r.pv) !== null) { best = num(r.pv); bd = d; } }
    return best;
  }
  const mmss = sec => `${Math.floor(sec / 60)}:${String(Math.max(0, Math.round(sec % 60))).padStart(2, "0")}`;

  // Everything the page does with a running or finished layer, from one server fetch: chart, big numbers, delayed start/end values, start detection, heat check, one-touch result.
  // ctx: {layers(): draft layers, set(i, patch)}
  function analyze(l, i, rows, now, ctx, temps = [], srv = null) {
    const out = {};
    const patch = {};
    if (srv && l.started_ms) { Object.assign(patch, layerPatch(l, matchLayer(srv.layers, l.sensor_port, l.started_ms))); l = {...l, ...patch}; out.serverLayer = Object.keys(patch).length > 0; }
    const startMs = l.started_ms, endMs = l.ended_ms;
    if (startMs && !endMs && !l.start_zero && zeroEvent(rows, startMs)) {
      patch.start_zero = "1";
      if (num(l.start_thk) !== 0) patch.start_thk = "0";
      if (l.sensor_port && ctx.zeroTarget) ctx.zeroTarget(i);
    }
    if (startMs && !l.start_temp) { const t = tempAt(temps, startMs); if (t !== null) patch.start_temp = fmtNum(t, 1); }
    if (endMs && !l.end_temp) { const t = tempAt(temps, endMs); if (t !== null) patch.end_temp = fmtNum(t, 1); }
    // 861 power at the start/end moment (also for shutter-driven auto start/end); typed values are never overwritten.
    if (startMs && !l.start_power) { const p = powerAt(rows, startMs); if (p !== null) patch.start_power = fmtNum(p, 1); }
    if (endMs && !l.end_power) { const p = powerAt(rows, endMs); if (p !== null) patch.end_power = fmtNum(p, 1); }
    if (startMs && (l.start_pending || !l.start_thk)) {
      const t = rowAt(rows, startMs, "thk_med"), r = rowAt(rows, startMs, "rate_fit", 120000);
      if (t && !l.start_thk && !patch.start_thk) patch.start_thk = fmtNum(zeroEvent(rows, startMs) ? 0 : t.thk_med, 2);
      if (r && !l.start_rate) patch.start_rate = fmtNum(r.rate_fit, 3);
      const need = [!(l.start_thk || patch.start_thk), !(l.start_rate || patch.start_rate)];
      if (!need[0] && (!need[1] || now - startMs > 120000)) patch.start_pending = "";
    }
    if (endMs && (l.end_pending || !l.end_thk)) {
      const t = rowAt(rows, endMs, "thk_med"), r = rowAt(rows, endMs, "rate_fit", 120000);
      if (t && !l.end_thk) patch.end_thk = fmtNum(t.thk_med, 2);
      if (r && !l.end_rate) patch.end_rate = fmtNum(r.rate_fit, 3);
      const need = [!(l.end_thk || patch.end_thk), !(l.end_rate || patch.end_rate)];
      if (!need[0] && (!need[1] || now - endMs > 120000)) patch.end_pending = "";
    }
    const merged = {...l, ...patch};
    if (endMs && merged.start_thk && merged.end_thk && !merged.mon_diff) {
      const res = Core.thickResult({startThk: merged.start_thk, endThk: merged.end_thk, startMs, endMs});
      if (res) { patch.mon_diff = fmtNum(res.diff, 2); patch.avg_rate = fmtNum(res.avgRate, 3); }
    }
    if (startMs && !l.det_ms) {
      const hit = Core.detectStart(rows.filter(r => r.ts >= startMs / 1000 && (!endMs || r.ts <= endMs / 1000)));
      if (hit) {
        const row = rows.find(r => r.ts === hit.start);
        Object.assign(patch, {det_ms: Math.round(hit.start * 1000), det_power: l.det_power || l.start_power || (row && is861(row) && num(row.power) > 0 ? fmtNum(row.power, 1) : ""), det_temp: l.det_temp || (tempAt(temps, hit.start * 1000) !== null ? fmtNum(tempAt(temps, hit.start * 1000), 1) : "") || l.start_temp || ""});
      }
    }
    if (endMs && !l.heat && merged.end_thk) {
      if (now >= endMs + 185000) {
        const res = Core.heatCheck(rows.filter(r => r.ts * 1000 > endMs), merged.end_thk);
        if (res) Object.assign(patch, {heat: res.suspect ? "1" : "0", heat_delta: fmtNum(res.delta, 2)});
      } else out.heatWait = Math.ceil((endMs + 180000 - now) / 1000);
    }
    return {patch, out, merged: {...merged, ...patch}};
  }

  const MEMBER_COLORS = ["#2b6cb0", "#dd6b20", "#2f855a"];
  const nf = v => (v === null || v === undefined || String(v).trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  // Co-dep doping ratio. members: [{port, sensor_port, ratio, vol, dThk (monitor nm gained), rate (monitor A/s)}].
  // Real thickness = monitor value x ratio (actual/monitor); cum = share of each member in the summed real thickness gained since the start, inst = same with current rates.
  // Two sources on one sensor read a summed thickness, so no ratio can be computed (shared).
  function codepDoping(members) {
    const keys = members.map(m => { const s = sensorFor(m.port); return s ? s.port + s.sensor : "p" + (m.sensor_port || ""); });
    const shared = new Set(keys).size < keys.length;
    const rat = m => { const r = nf(m.ratio); return r !== null && r > 0 ? r : null; };
    const assumed = members.some(m => rat(m) === null);
    const share = f => {
      const a = members.map(m => { const v = nf(m[f]); return v === null ? null : v * (rat(m) ?? 1); });
      if (a.some(v => v === null || v < 0)) return null;
      const sum = a.reduce((x, y) => x + y, 0);
      return sum > 0 ? a.map(v => v / sum * 100) : null;
    };
    const target = members.map(m => nf(m.vol));
    const base = target.every(v => v !== null) ? target : null;
    const cum = shared ? null : share("dThk"), inst = shared ? null : share("rate");
    const ref = base || cum || inst || members.map(() => 0);
    const host = ref.indexOf(Math.max(...ref));
    return {shared, assumed, cum, inst, target: base, host};
  }
  const pct = v => (Math.round(v * 10) / 10).toFixed(1);
  // Short readout lines for the non-host members: "Ir(ppy)3 누적 7.2% (목표 7%)" and "지금 6.8%".
  function dopingTexts(members, d) {
    if (d.shared) return {cum: "센서 공유 — 도핑비 계산 불가", inst: ""};
    const others = members.map((m, k) => k).filter(k => k !== d.host);
    const line = (arr, word, tgt) => (arr ? others.map(k => `${members[k].material || "?"} ${word} ${pct(arr[k])}%${tgt && d.target ? ` (목표 ${fmtNum(d.target[k], 1)}%)` : ""}`).join(" · ") : "");
    return {cum: (d.cum ? line(d.cum, "누적", true) : "누적 도핑비 –") + (d.cum && d.assumed ? " · ratio 없음(1 가정)" : ""), inst: d.inst ? line(d.inst, "지금", false) : ""};
  }
  function chartTitle(port, rows, material) {
    const no = [...rows].reverse().map(r => r.material_no).find(v => v !== null && v !== undefined);
    return `${port}${no !== undefined ? " #" + no : ""}${material ? "/" + material : ""}`;
  }
  // Redraws every chart canvas ([data-thickchart]) on the page and updates the big numbers next to it.
  const cache = new Map();
  let timer = null, wakeBound = false, curCtx = null, curActive = null;
  async function refresh(ctx, root = document) {
    if (!enabled()) return;
    await backfill(ctx);
    const warns = [...root.querySelectorAll("[data-thickwarn]")];
    const badges = [...root.querySelectorAll("[data-thickhealth]")];
    const mats = [...root.querySelectorAll("[data-matwarn]")];
    if (warns.length || badges.length || mats.length) {
      const lp = await live();
      if (lp) for (const l of ctx.layers()) stampSlot(l, lp);
      for (const el of mats) {
        const ls = ctx.layers(), mem = String(el.dataset.matwarn).split(",").map(Number).map(j => ls[j]).filter(l => l && l.sensor_port && !l.ended_ms);
        // started layers: checked against the slot they ran on (red when different);
        // not started: informational grey note against the slot the 861 is on right now (it will change before this layer runs).
        const rs = mem.map(l => {
          if (l.started_ms) return matCheckLayer(l);
          const r = matCheck(l, slotOf(l, lp));
          return r.state === "bad" ? {state: "pre", text: "시작 전 · 지금 " + r.text.replace(/ ≠ .*/, "") + " — 시작할 때 슬롯 확인"} : {state: "ok", text: ""};
        }).filter(r => r.state !== "ok" && r.state !== "none" || (r.state === "none" && mem.some(l => l.started_ms)));
        el.textContent = rs.map(r => r.text).join(" / ");
        el.style.color = rs.some(r => r.state === "bad") ? "#d33" : "#888";
        el.style.fontWeight = rs.some(r => r.state === "bad") ? "600" : "";
      }
      for (const el of badges) {
        const hp = lp?.[el.dataset.thickhealth], b = healthBadge(hp?.health, hp);
        el.textContent = b ? b.text : ""; el.style.color = b ? b.color : "";
      }
      for (const el of warns) {
        const idx = String(el.dataset.thickwarn).split(",").map(Number), ls = ctx.layers();
        const own = ls[idx[0]];
        el.textContent = [own ? sensorWarning(own, lp) : "", sharedSensorNote(idx.map(j => ls[j]).filter(Boolean))].filter(Boolean).join(" · ");
      }
    }
    const allLayers = ctx.layers(), nextPre = new Set();
    // Per port, the pre-Start (preheat) poll goes to the layer whose "예열 rate" button is on, else the first unstarted layer.
    for (const port of new Set(allLayers.filter(x => x && x.sensor_port && !x.started_ms).map(x => x.sensor_port))) {
      const w = allLayers.findIndex(x => x && x.sensor_port === port && !x.started_ms && preWatch.has(x));
      nextPre.add(w >= 0 ? w : allLayers.findIndex(x => x && x.sensor_port === port && !x.started_ms));
    }
    for (const canvas of root.querySelectorAll("canvas[data-thickchart], canvas[data-thickco]")) {
      if (canvas.dataset.thickco) { await refreshCodep(canvas, root, allLayers, nextPre, ctx); continue; }
      const i = Number(canvas.dataset.i);
      const l = allLayers[i];
      const box = canvas.closest("[data-thickbox]");
      const label = root.querySelector(`[data-thickstatus][data-i="${i}"]`) || (box && box.querySelector("[data-thickstatus]")) || (box && box.parentElement && box.parentElement.querySelector("[data-thickstatus]")) || canvas.closest("section,article,.card,.layer")?.querySelector("[data-thickstatus]") || null;
      const r = await serve(l, i, nextPre, ctx, label);
      if (!r) continue;
      drawChart(canvas, thin(r.hit.rows), r.t0, Math.max(r.t1, r.t0 + 1000), l.started_ms, l.ended_ms, l.sensor_port, {toggle: true, temps: tempSource(l) ? r.hit.temps : null, detMs: r.merged.det_ms, title: chartTitle(l.sensor_port, r.hit.rows, l.material)});
      updateLive(box, r.merged, r.hit.rows, r.running, r.out, r.now, tempSource(l) ? r.hit.temps : null);
    }
  }
  const CHUNK_MS = 60 * 60000;  // lite+gzip made 5-min chunks unnecessary; still bounds one request to 1 h
  // Layers whose pre-Start rate the user asked to see (session only, never saved).
  const preWatch = new WeakSet();
  const isPreWatched = l => Boolean(l) && preWatch.has(l);
  const togglePreWatch = l => { if (!l) return false; if (preWatch.has(l)) preWatch.delete(l); else preWatch.add(l); return preWatch.has(l); };
  const PRE_MS = 30 * 60000;  // before Start: show the last 30 min of preheat so 전체/최근 5분 differ
  const thin = rows => (rows.length > 3000 ? rows.filter((r, k) => k % Math.ceil(rows.length / 3000) === 0 || r.flag || k === rows.length - 1) : rows);
  // Fetches (cached) and analyzes one layer; returns null while there is nothing to show.
  async function serve(l, i, nextPre, ctx, label) {
    if (!l || !l.sensor_port) return null;
    ensureConfig();
    const now = Date.now();
    const running = l.started_ms && !l.ended_ms;
    const t0 = l.started_ms ? l.started_ms - 180000 : now - PRE_MS;
    const t1 = l.ended_ms ? Math.min(now, l.ended_ms + 180000) : now;
    const settled = l.ended_ms && now > l.ended_ms + 190000;
    const pre = !l.started_ms;
    if (pre && !nextPre.has(i)) { if (label) label.textContent = "시작 전"; return null; }
    const id = pre ? `${l.sensor_port}|pre` : `${l.sensor_port}|${t0}|${l.ended_ms || ""}`;
    let hit = cache.get(id);
    if (!hit) { hit = {srv: null, rows: [], temps: [], tLast: 0, tFull: false, lastTs: 0, okAt: 0, nextAt: 0, fails: 0, busy: false, full: false, done: false}; cache.set(id, hit); }
    if (!hit.done && !hit.busy && now >= hit.nextAt) {
      hit.busy = true;
      try {
        // Initial load in CHUNK_MS pieces; kept rows accumulate across retries.
        // hit.cur = time fetched up to (not the last row: with on=1 a powered-off port returns no rows, and from=lastTs=0 asked for the whole DB on 11-09).
        const from = hit.full ? Math.max(t0, (hit.cur || t0) - 5000) : (hit.cur || t0);
        const to = hit.full || l.ended_ms ? t1 + 2000 : Math.min(t1 + 2000, from + CHUNK_MS);
        const rows = await range(l.sensor_port, from, to, hit.full ? 8000 : 15000, pre);
        if (rows && !hit.full && to < t1 + 2000) {
          for (const r of rows) if (r.ts > hit.lastTs) { hit.rows.push(r); hit.lastTs = r.ts; }
          hit.cur = to; hit.fails = 0; hit.nextAt = 0;
          if (label) label.textContent = `불러오는 중… ${hit.rows.length}점`;
        } else if (rows) {
          for (const r of rows) if (r.ts > hit.lastTs) hit.rows.push(r);
          hit.cur = Math.min(to, Date.now());
          if (pre) { const cut = (now - PRE_MS - 20000) / 1000; if (hit.rows.length && hit.rows[0].ts < cut) hit.rows = hit.rows.filter(r => r.ts >= cut); }
          if (hit.rows.length) hit.lastTs = hit.rows[hit.rows.length - 1].ts;
          const ts = tempSource(l);
          if (ts) {
            const tr = await tempRange(ts, hit.tFull ? Math.max(t0, hit.tLast * 1000) : t0, t1 + 2000);
            if (tr) {
              if (!hit.tFull) hit.temps = tr; else for (const r of tr) if (r.ts > hit.tLast) hit.temps.push(r);
              if (pre) { const cut = (now - PRE_MS - 20000) / 1000; if (hit.temps.length && hit.temps[0].ts < cut) hit.temps = hit.temps.filter(r => r.ts >= cut); }
              if (hit.temps.length) hit.tLast = hit.temps[hit.temps.length - 1].ts;
              hit.tFull = true;
            }
          }
          if (l.sensor_port) {
            const [ly, ev] = await Promise.all([layersRange(l.sensor_port, t0 - 10000, t1 + 10000, 6000), eventsRange(l.sensor_port, t0 - 10000, t1 + 10000, 6000)]);
            hit.srv = ly || ev ? {layers: ly, events: ev} : null;
          }
          hit.full = true; hit.fails = 0; hit.okAt = Date.now(); hit.nextAt = hit.okAt + 1800;
          if (settled) hit.done = true;
        } else { hit.fails++; hit.nextAt = Date.now() + Math.min(5000, 1000 * hit.fails); }
      } finally { hit.busy = false; }
    }
    if (!hit.okAt) { if (label) label.textContent = hit.fails >= 3 ? "서버 연결 안 됨" : hit.cur ? `불러오는 중… ${hit.rows.length}점` : "연결 중…"; return null; }
    if (pre && ctx.autoStart) {
      const ev = hit.srv && hit.srv.events ? eventStart(l, ctx.layers(), hit.srv.events, now) : findAutoStart(l, ctx.layers(), hit.rows, now);
      if (ev) { ctx.autoStart(i, ev, hit.rows); return null; }
    }
    if (running && ctx.autoEnd) {
      const ev = hit.srv && hit.srv.events ? eventStop(l, hit.srv.events, now) : findAutoStop(l, hit.rows, now);
      if (ev) { ctx.autoEnd(i, ev); return null; }
    }
    const {patch, out, merged} = analyze(l, i, hit.rows, now, ctx, hit.temps, hit.srv && hit.srv.layers ? hit.srv : null);
    if (Object.keys(patch).length) ctx.set(i, patch);
    const age = Math.max(0, Math.round((Date.now() - hit.okAt) / 1000));
    if (label) {
      label.textContent = (hit.rows.length ? `${hit.rows.length}점 · ${running ? "실시간" : l.ended_ms ? "구간 기록" : "예열 30분"}` : "데이터 없음") + (hit.done ? "" : ` · 갱신 ${age}초 전`);
      label.style.color = !hit.done && age > 10 ? "#e8890c" : "";
      if (!hit.done && (hit.fails >= 3 || age > 15)) label.textContent = "서버 연결 안 됨";
    }
    return {hit, t0, t1, running, merged, out, now};
  }
  // One chart + one doping readout for a co-deposition block (canvas[data-thickco="i,j,.."]).
  async function refreshCodep(canvas, root, allLayers, nextPre, ctx) {
    const idx = canvas.dataset.thickco.split(",").map(Number);
    const box = canvas.closest("[data-thickbox]");
    const rs = [];
    for (const j of idx) rs.push(await serve(allLayers[j], j, nextPre, ctx, root.querySelector(`[data-thickstatus][data-i="${j}"]`)));
    const ok = rs.map((r, k) => r && {r, l: allLayers[idx[k]], k}).filter(Boolean);
    if (!ok.length) return;
    const l0 = allLayers[idx[0]];
    const t0 = Math.min(...ok.map(o => o.r.t0)), t1 = Math.max(...ok.map(o => o.r.t1));
    const series = ok.map(o => ({name: `${o.l.material || "?"} · ${o.l.sensor_port}`, color: MEMBER_COLORS[o.k % MEMBER_COLORS.length], rows: thin(o.r.hit.rows)}));
    drawChart(canvas, [], t0, Math.max(t1, t0 + 1000), l0.started_ms, l0.ended_ms, l0.sensor_port, {toggle: true, series, tempSeries: ok.filter(o => tempSource(o.l)).map(o => ({name: `${o.l.material || "?"} · ${tempSource(o.l)}`, color: MEMBER_COLORS[o.k % MEMBER_COLORS.length], rows: o.r.hit.temps})), panels: ["thk_med", "rate_fit", ...(ok.some(o => hasPower861(o.r.hit.rows)) ? ["power"] : [])], detMs: ok[0].r.merged.det_ms, title: idx.map(j => allLayers[j].material || "?").join(":")});
    const parts = idx.map((j, k) => {
      const r = rs[k];
      return r ? {...liveParts(r.merged, r.hit.rows, r.running, r.out), l: r.merged} : null;
    });
    if (!box) return;
    const set = (k, v) => { const el = box.querySelector(`[data-co="${k}"]`); if (el && el.textContent !== v) el.textContent = v; };
    const ms = idx.map((j, k) => ({...allLayers[j], dThk: parts[k] && parts[k].layerThk, rate: parts[k] && parts[k].rate}));
    set("rates", idx.map((j, k) => `${allLayers[j].material || "?"}: ${parts[k] && parts[k].rate !== null ? fmtNum(parts[k].rate, 2) : "–"}`).join("  ·  ") + " Å/s");
    const d = codepDoping(ms);
    const txt = dopingTexts(ms, d);
    set("dope", txt.cum);
    set("inst", txt.inst);
    set("note", parts.flatMap((p, k) => (p ? p.warns.map(w => (idx.length > 1 ? `${allLayers[idx[k]].material}: ` : "") + w) : [])).join(" · "));
    const done = idx.every(j => allLayers[j].ended_ms) && d.cum && !d.shared && idx.every((j, k) => parts[k] && parts[k].layerThk !== null);
    if (done) {
      d.cum.forEach((v, k) => { const cv = fmtNum(v, 2); if (allLayers[idx[k]].codep_cv !== cv) ctx.set(idx[k], {codep_cv: cv}); });
    }
  }
  function liveParts(l, rows, running, out) {
    const last = [...rows].reverse().find(r => num(r.thk_med) !== null) || null;
    const cur = rows[rows.length - 1];
    const rate = cur ? num(cur.rate_fit) : null;
    const startThk = num(l.start_thk);
    let layerThk = null;
    if (l.ended_ms && num(l.mon_diff) !== null) layerThk = num(l.mon_diff);
    else if (running && startThk !== null && last) layerThk = num(last.thk_med) - startThk;
    const notes = [], warns = [];
    const warn = t => { notes.push(t); warns.push(t); };
    if (l.ended_ms) {
      if (l.mon_diff) notes.push(`모니터 ${l.mon_diff} nm · 평균 ${l.avg_rate || "–"} Å/s · 끝 ${l.end_rate || "측정 중"} Å/s`);
      if (out.heatWait) notes.push(`열 영향 관찰 중 ${mmss(out.heatWait)}`);
      else if (l.heat === "1" && !Core.heatIsReset(l.end_thk, l.heat_delta)) warn(`열 영향 의심: 끝난 뒤 ${l.heat_delta} nm 감소`);
      else if (l.heat === "0") notes.push("끝난 뒤 두께 변화 없음");
    } else if (l.started_ms) {
      if (l.start_pending) notes.push("시작값 측정 중 (Zero 후 약 3초)");
      notes.push(l.det_ms ? `증착 시작 ${hms(l.det_ms)} · P ${l.det_power || "–"} · T ${l.det_temp || "–"}` : "증착 시작 대기 (rate 0.1 Å/s 이상 10초)");
    }
    const flags = rows.filter(r => r.flag && (!l.started_ms || r.ts * 1000 >= l.started_ms) && (!l.ended_ms || r.ts * 1000 <= l.ended_ms));
    const resets = flags.filter(r => r.flag === "reset").length, spikes = flags.filter(r => r.flag === "spike").length;
    if (resets) warn(`층 도중 리셋 ${resets}회 — 두께차 신뢰 불가`);
    if (spikes) notes.push(`스파이크 ${spikes}점 제외`);
    return {rate, layerThk, notes, warns};
  }
  function updateLive(box, l, rows, running, out, now, temps) {
    if (!box) return;
    const set = (k, v) => { const el = box.querySelector(`[data-live="${k}"]`); if (el && el.textContent !== v) el.textContent = v; };
    const {rate, notes, layerThk: rawThk} = liveParts(l, rows, running, out);
    const layerThk = rawThk !== null && rawThk < 0 ? null : rawThk;
    set("rate", rate === null ? "측정 중" : fmtNum(rate, 2));
    set("thk", layerThk === null ? (l.started_ms && !l.start_thk ? "측정 중" : "–") : fmtNum(layerThk, 2));
    let eta = "–";
    const target = num(l.monitor);
    if (running && layerThk !== null && target !== null) {
      if (layerThk >= target) eta = "도달";
      else if (rate && rate > 0.02 && (target - layerThk) > 0) { const sec = (target - layerThk) * 10 / rate; if (Number.isFinite(sec) && sec >= 0) eta = mmss(sec); }
    }
    set("eta", eta);
    set("note", notes.join(" · "));
    const lt = temps && temps.length ? temps[temps.length - 1] : null;
    const el = box.querySelector('[data-live="temp"]');
    if (el) el.textContent = lt && lt.ok !== false && num(lt.pv) !== null && Date.now() - lt.ts * 1000 < 15000 ? `지금 ${fmtNum(num(lt.pv), 1)} °C` : "";
  }
  function watch(ctx, active) {
    clearInterval(timer);
    timer = null;
    if (!enabled()) return;
    curCtx = ctx; curActive = active;
    refresh(ctx);
    timer = setInterval(() => { if (active() && !document.hidden) refresh(ctx); }, 1000);
    if (typeof document !== "undefined" && !wakeBound) {
      wakeBound = true;
      const wake = () => { if (timer && !document.hidden) { for (const h of cache.values()) h.nextAt = 0; if (curActive()) refresh(curCtx); } };
      document.addEventListener("visibilitychange", wake);
      window.addEventListener("pageshow", wake);
    }
  }
  function stop() { clearInterval(timer); timer = null; }

  // Series for the xlsx extra sheet. A /range reply is ~1 MB per 20 min (no compression), so a 28-layer log must not be fetched all at once:
  // at most `conc` requests in flight, each with its own timeout counted from when it actually starts, three tries, then a last sweep of the failures.
  // Returns {rows: [rows|null per item], failed}.
  async function layerSeries(items, capMs = 25000, conc = 4) {
    const one = async l => {
      const to = l.ended_ms ? Math.min(Date.now(), l.ended_ms + 180000) : Date.now();
      const from = l.started_ms - 180000;
      for (let a = 0; a < 3; a++) {
        const r = await series(l.sensor_port, from, to, 600, capMs);
        if (r) return r;
      }
      return null;
    };
    const rows = new Array(items.length).fill(null);
    const pass = async idx => {
      let next = 0;
      await Promise.all(Array.from({length: Math.min(conc, idx.length)}, async () => {
        while (next < idx.length) { const k = idx[next++]; rows[k] = await one(items[k]); }
      }));
    };
    await pass(items.map((_, k) => k));
    await pass(rows.map((r, k) => (r ? -1 : k)).filter(k => k >= 0));
    return {rows, failed: rows.filter(r => !r).length};
  }
  // Fetched in CHUNK_MS pieces: a 30-min co-dep window is ~2 MB and timed out on phones (11-02 log lost layers 3, 4, 7).
  async function series(port, fromMs, toMs, max = 600, ms = 8000) {
    const rows = [];
    for (let a = fromMs; a < toMs; a += CHUNK_MS) {
      const part = await range(port, a, Math.min(toMs, a + CHUNK_MS), ms);
      if (!part) return null;
      for (const r of part) if (!rows.length || r.ts > rows[rows.length - 1].ts) rows.push(r);
    }
    const step = Math.max(1, Math.ceil(rows.length / max));
    return rows.filter((r, i) => i % step === 0 || r.flag);
  }

  root.VTEThick = {powerAt, isPreWatched, togglePreWatch, findAutoStart, findAutoStop, zeroEvent, SOURCE_SENSOR, applyConfig, resetConfig, ensureConfig, matchLayer, layerPatch, missedRun, missedRunning, backfill, eventStart, eventStop, layersRange, eventsRange, sensorFor, autoSensor, fillSensors, sensorWarning, sharedSensorNote, matCheck, matCheckLayer, stampSlot, slotOf, layerSlot, analyze, tempAt, tempSource, rowAt, codepDoping, dopingTexts, MEMBER_COLORS, SENSORS, enabled, url, KEY, TOKEN_KEY, lastPost, postJson, getJson, live, range, snapshot, setTarget, clearTarget, healthBadge, series, layerSeries, watch, stop, refresh, drawChart, chartTitle, fmtNum};
})(typeof globalThis !== "undefined" ? globalThis : this);
