/* VTE Log Manager PWA: Dropbox login, offline cache, log viewer, calibration lookup; editor.js adds recording. */
(function () {
  "use strict";
  const CONFIG = {
    appKey: "5rz8t9p1imu4wa9",
    defaultRoot: "/NEXT LAB/Log/A222/VTE log/VTE_MANAGER",
    version: "2027-01-01-666f476b"
  };
  const LS = {author: "vte.author", root: "vte.root"};
  const {fmt, displayDate, calcRequiredMonitor, calcMonitorRate} = VTECore;

  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));
  const esc = s => String(s ?? "").replace(/[&<>"']/g, ch => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"}[ch]));

  const app = {client: null, store: null, model: VTEData.createModel([]), files: new Map(), tab: "logs", logType: "", logLimit: 100, syncing: false};
  let editor = null;

  const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, "");
  const rootPath = () => localStorage.getItem(LS.root) || CONFIG.defaultRoot;

  function makeClient() {
    app.client = VTEDropbox.createClient({onRetry: r => badge(`동기화 재시도 중… (${r.attempt}/3)`), appKey: CONFIG.appKey, redirectUri: redirectUri(), rootPath: rootPath()});
  }
  function show(screen) {
    $$(".screen").forEach(s => { s.hidden = s.id !== `screen-${screen}`; });
    const main = ["logs", "log-detail", "record", "chamber", "cal", "cal-detail", "settings"].includes(screen);
    $("#tabbar").hidden = !main;
    $("#syncBtn").hidden = !main;
    $("#structurePanel").hidden = !((screen === "record" && editor?.hasDraft()) || screen === "log-detail");
    $("#startPanel").hidden = $("#structurePanel").hidden;
    window.scrollTo(0, 0);
  }
  function setTab(tab) {
    app.tab = tab;
    if (tab === "chamber") VTEChamber.start(() => app.store.get("draft")); else VTEChamber.stop();
    $$("#tabbar button").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
    if (tab === "logs") renderLogs();
    if (tab === "cal") renderMaterials();
    if (tab === "settings") renderSettings();
    if (tab === "record") editor.render();
    show(tab);
  }
  function badge(text) {
    const b = $("#syncBadge");
    b.textContent = text || "";
    b.hidden = !text;
  }
  function status(text) { $("#syncStatus").textContent = text; }

  // ---------- data ----------
  async function loadModel() {
    const files = await app.store.allFiles();
    app.files = new Map(files.map(f => [f.relPath, {rev: f.rev, name: f.name, modified: f.modified}]));
    // In test mode, test files appear at their normal place with a "테스트" badge. With test mode off they are left out,
    // so test calibrations and presets never feed real runs.
    const prefix = VTEEditor.TEST_PREFIX;
    const testMode = localStorage.getItem("vte.testMode") === "1";
    app.model = VTEData.createModel(files
      .filter(f => testMode || !f.relPath.startsWith(prefix))
      .map(f => (f.relPath.startsWith(prefix) ? {...f, viewPath: f.relPath.slice(prefix.length)} : f)));
    const last = await app.store.get("lastSync");
    status(last ? `로그 ${app.model.logs.length}개 · ${new Date(last.at).toLocaleString("ko-KR", {month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit"})} 동기화` : "아직 동기화 전");
  }
  async function runSync() {
    if (app.syncing) return;
    if (!navigator.onLine) { status("오프라인 — 캐시된 데이터 표시 중"); return; }
    app.syncing = true;
    badge("");
    $("#syncBtn").disabled = true;
    try {
      const res = await VTEStore.sync({
        client: app.client, store: app.store, XLSX,
        onProgress: p => status(p.phase === "list" ? "Dropbox 목록 확인 중…" : `받는 중 ${p.done}/${p.total}`)
      });
      $("#syncError").hidden = true;
      badge("");
      await loadModel();
      editor.flushQueue();
      if (res.failed.length) status(`동기화 완료 · ${res.failed.length}개 파일 실패`);
      if (app.tab === "logs") renderLogs();
      if (app.tab === "cal") renderMaterials();
      if (app.tab === "settings") renderSettings();
      if (app.tab === "record" && !editor.hasDraft()) editor.render();
    } catch (err) {
      if (/required scope|missing_scope/.test(`${err.summary} ${err.message}`)) {
        app.client.logout();
        $("#loginError").textContent = "Dropbox 앱에 파일 권한이 없어요.\n개발자 콘솔 Permissions 탭에서 files.metadata.read / files.content.read / files.content.write를 체크하고 Submit한 뒤 다시 로그인해 주세요.";
        show("login");
      } else if (err.status === 401 || err.summary === "not_logged_in" || /invalid_grant/.test(err.summary || "")) {
        app.client.logout();
        $("#loginError").textContent = "로그인이 만료됐어요. 다시 로그인해 주세요.";
        show("login");
      } else if (/not_found/.test(err.summary || "")) {
        status("Dropbox 폴더를 찾지 못했어요 — 설정에서 경로 확인");
      } else if (err.network) {
        badge("오프라인 목록 표시 중 · 탭해서 재시도");
        app.lastError = `${new Date().toLocaleString("ko-KR")}\n${err.name}: ${err.message}`;
        console.error(err);
      } else {
        status(`동기화 실패: ${err.message}`);
      }
      if (!err.network) {
        app.lastError = `${new Date().toLocaleString("ko-KR")}\n${err.name}: ${err.message}${err.status ? `\nHTTP ${err.status}` : ""}${err.summary ? `\n${err.summary}` : ""}${err.stack ? `\n${String(err.stack).split("\n").slice(0, 4).join("\n")}` : ""}`;
        console.error(err);
        $("#syncError").textContent = `동기화 오류 (이 화면을 캡처해서 보내주세요)\n\n${app.lastError}`;
        $("#syncError").hidden = false;
      }
    } finally {
      app.syncing = false;
      $("#syncBtn").disabled = false;
    }
  }

  // ---------- logs ----------
  function renderLogs() {
    const logs = app.model.searchLogs({query: $("#logSearch").value, type: app.logType});
    $("#logCount").textContent = `${logs.length}개 로그`;
    const list = $("#logList");
    list.innerHTML = logs.slice(0, app.logLimit).map((log, i) => `
      <li data-i="${i}">
        <div class="meta"><span>${esc(displayDate(log.dateStr) || "날짜 없음")}</span><span>${log.test ? '<span class="badge test">테스트</span> ' : ""}<span class="badge ${log.type === "툴링" ? "tooling" : ""}">${esc(log.type)}</span></span></div>
        <div class="name">${esc(log.filename.replace(/\.xlsx$/i, ""))}</div>
      </li>`).join("") + (logs.length > app.logLimit ? `<li class="center" data-more="1">더 보기 (${logs.length - app.logLimit}개 남음)</li>` : "");
    list.onclick = e => {
      const li = e.target.closest("li");
      if (!li) return;
      if (li.dataset.more) { app.logLimit += 100; renderLogs(); return; }
      renderLogDetail(logs[Number(li.dataset.i)]);
    };
  }
  function pair(a, b) {
    if (a !== null && a !== undefined && a !== "" && b !== null && b !== undefined && b !== "" && String(a) !== String(b)) return `${fmt(a)} → ${fmt(b)}`;
    return fmt(a ?? b ?? "");
  }
  // Sheets after the first (ThickMon etc.). Files cached before those were kept are read again once, only when a log is opened or edited.
  app.ensureExtra = async log => {
    let extra = app.model.extraOf(log.realPath);
    if (extra) return extra;
    try {
      const {data} = await app.client.download(log.realPath);
      extra = VTEStore.readWorkbook(XLSX, data).extra;
      const rec = await app.store.getFile(log.realPath);
      if (rec) await app.store.putFile({...rec, extra});
      app.model.setExtra(log.realPath, extra);
      return extra;
    } catch (e) {
      return null;
    }
  };
  // A cached ThickMon sheet can be older than the file (saved mid-recording elsewhere). When the log's own metadata lists layers
  // that have no chart data, read the file again once per session instead of showing nothing.
  const thickRefetched = new Set();
  async function refreshThickIfIncomplete(log, thick) {
    if (!app.client || !navigator.onLine || thickRefetched.has(log.realPath)) return;
    const items = VTECore.thickItems(VTECore.readSheetMeta(app.model.rowsOf(log.realPath) || [])).filter(it => it.t0);
    if (!items.length || items.every(it => thick.get(Number(it.i) + 1)?.points.length)) return;
    thickRefetched.add(log.realPath);
    try {
      const {data, rev, contentHash} = await app.client.download(log.realPath);
      const wb = VTEStore.readWorkbook(XLSX, data);
      const rec = await app.store.getFile(log.realPath);
      if (rec) await app.store.putFile({...rec, ...wb, rev: rev || rec.rev, contentHash: contentHash || rec.contentHash});
      app.model.setExtra(log.realPath, wb.extra);
      if ($("#screen-log-detail") && !$("#screen-log-detail").hidden && $("#logDetail").dataset.path === log.realPath) renderLogDetail(log);
    } catch (e) {}
  }
  function thickSummary(sum) {
    if (!sum) return "";
    const v = k => (sum[k] === null || sum[k] === undefined || sum[k] === "" ? null : sum[k]);
    const parts = [];
    if (v(8) !== null) parts.push(`모니터 ${esc(fmt(v(8), 2))} nm`);
    if (v(9) !== null) parts.push(`평균 레이트 ${esc(fmt(v(9), 3))} Å/s`);
    if (v(10) !== null) parts.push(`끝 ${esc(fmt(v(10), 3))} Å/s`);
    if (v(11) !== null) parts.push(`증착 시작 ${esc(v(11))}${v(12) !== null ? ` · P ${esc(fmt(v(12)))}` : ""}${v(13) !== null ? ` · T ${esc(fmt(v(13)))}` : ""}`);
    if (v(14) === "suspect" && !VTECore.heatIsReset(v(7), v(15))) parts.push(`<b class="warn">열 영향 의심 (끝난 뒤 ${esc(fmt(v(15), 2))} nm 감소)</b>`);
    return parts.length ? `<div class="thick-note">${parts.join(" · ")}</div>` : "";
  }
  function renderLogDetail(log) {
    const parsed = app.model.parseLog(log);
    const layers = app.model.orderedLayers(log);
    const thick = app.model.thickOf(log.realPath);
    if (app.model.extraOf(log.realPath) === undefined && app.client) {
      app.ensureExtra(log).then(extra => { if (extra && extra.some(s => s.name === VTECore.THICK_SHEET) && $("#screen-log-detail") && !$("#screen-log-detail").hidden && $("#logDetail").dataset.path === log.realPath) renderLogDetail(log); });
    }
    if (app.model.extraOf(log.realPath) !== undefined) refreshThickIfIncomplete(log, thick);
    const kv = (label, value) => value === "" || value === null || value === undefined ? "" : `<div><span>${label}</span><span>${esc(value)}</span></div>`;
    // Consecutive layers of one co-dep group share a single chart + doping readout, shown under the group's first layer.
    const coGroups = new Map();
    const coInfo = app.model.codepInfo(log);
    layers.forEach((l, i) => {
      if (!coInfo[i].codep) return;
      const prev = coInfo[i - 1];
      if (prev && prev.codep === coInfo[i].codep) coGroups.get([...coGroups.keys()].pop()).push(i + 1);
      else coGroups.set(i, [i + 1]);
    });
    const coMember = new Set([...coGroups.values()].filter(g => g.length > 1).flat());
    const coHtml = i => {
      const g = coGroups.get(i);
      if (!g || g.length < 2) return "";
      const hasData = g.some(n => thick.get(n)?.points.length);
      if (!hasData) return "";
      const ms = g.map(n => {
        const t = thick.get(n) || {points: []}, sum = t.sum || [], l = layers[n - 1];
        const pts = t.points.filter(p => p.thk_med !== null);
        const d = Number(sum[8]);
        return {material: l.material, port: l.port, sensor_port: sum[3] || (pts[0] && pts[0].sensor) || "", ratio: l.ratio, vol: coInfo[n - 1].vol, dThk: sum[8] !== "" && sum[8] !== undefined && Number.isFinite(d) ? d : null, rec: sum[18]};
      });
      const d = VTEThick.codepDoping(ms);
      const rec = ms.map(m => Number(m.rec));
      if (!d.shared && rec.every(v => Number.isFinite(v) && v > 0)) { d.cum = rec; d.assumed = false; }
      const tx = VTEThick.dopingTexts(ms, d);
      return `<div class="co-dope">${esc(tx.cum)}</div><canvas class="thick-chart" data-logco="${g.join(",")}"></canvas>`;
    };
    $("#logDetail").innerHTML = `
      <div class="card">
        <div class="meta"><span>${esc(displayDate(log.dateStr))}</span> <span class="badge ${log.type === "툴링" ? "tooling" : ""}">${esc(log.type)}</span></div>
        <h2>${esc(log.filename.replace(/\.xlsx$/i, ""))}</h2>
        ${parsed.error ? `<p class="error">${esc(parsed.error)}</p>` : ""}
        <div class="chips">${parsed.material_list.map(m => `<span class="chip">${esc(m.material)} · ${esc(m.port)}</span>`).join("")}</div>
        ${logMetaLine(log)}
        ${sampleLines(log, layers)}
        <div class="row" style="margin-top:8px"><button id="editLogBtn">수정</button><button id="deleteLogBtn" class="danger">삭제</button>${log.test ? '<span class="badge test">테스트 폴더 파일</span>' : ""}</div>
      </div>
      ${layers.map((l, i) => `
        <div class="layer" data-layer="${i}" style="border-left-color:${VTEStack.colorOf(l.material.split(":")[0])}">
          <h3><span>${i + 1}. ${esc(l.material)}</span><span class="badge none">${l.mask ? `Mask ${esc(l.mask)}` : ""}</span></h3>
          <div class="kv">
            ${kv("진공", pair(l.start_pressure, l.end_pressure))}
            ${kv("파워", pair(l.start_power, l.end_power))}
            ${kv("온도", pair(l.start_temp, l.end_temp))}
            ${kv("레이트", pair(l.rate, l.end_rate))}
            ${kv("모니터", fmt(l.monitor_thickness))}
            ${kv("실측", fmt(l.actual_thickness))}
            ${kv("목표 실제", fmt(l.target_actual))}
            ${kv("필요 모니터", fmt(l.required_monitor))}
            ${kv("Ratio", fmt(l.ratio, 6))}
            ${kv("TF", fmt(l.tooling_factor))}
          </div>
          ${thickSummary(thick.get(i + 1)?.sum)}
          ${coGroups.has(i) && coGroups.get(i).length > 1 ? coHtml(i) : coMember.has(i + 1) ? "" : thick.get(i + 1)?.points.length ? `<canvas class="thick-chart" data-logchart="${i + 1}"></canvas>` : ""}
          ${l.notes ? `<div class="notes">${esc(l.notes)}</div>` : ""}
        </div>`).join("") || `<p class="hint">레이어 기록이 없어요.</p>`}
      <p class="hint">${esc(log.realPath || log.relPath)}</p>`;
    $("#editLogBtn").onclick = () => editor.editLog(log);
    $("#deleteLogBtn").onclick = () => deleteLog(log);
    const holders = VTECore.maskHoldersFromMeta(VTECore.readSheetMeta(app.model.rowsOf(log.realPath) || []));
    renderLogStack(layers, VTECore.sampleVariants(layers, holders, "").variants, 1);
    $("#logDetail").dataset.path = log.realPath;
    show("log-detail");
    for (const canvas of $$("#logDetail canvas[data-logco]")) {
      try {
        const nos = canvas.dataset.logco.split(",").map(Number);
        const series = nos.map((n, k) => ({name: `${layers[n - 1].material} · ${(thick.get(n)?.sum || [])[3] || ""}`, color: VTEThick.MEMBER_COLORS[k % 3], rows: (thick.get(n)?.points || []).slice().sort((a, b) => a.ts - b.ts)})).filter(s => s.rows.length);
        const all = series.flatMap(s => s.rows.map(r => r.ts));
        const t0 = Math.min(...all) * 1000, t1 = Math.max(...all) * 1000;
        const sum = thick.get(nos[0]).sum || [];
        VTEThick.drawChart(canvas, [], t0, Math.max(t1, t0 + 1000), Number(sum[16]) || 0, Number(sum[17]) || 0, "", {series, panels: ["thk_med", "rate_fit"], height: 92, title: nos.map(n => layers[n - 1].material).join(":")});
      } catch (e) { console.error("thick chart", e); }
    }
    for (const canvas of $$("#logDetail canvas[data-logchart]")) {
      const t = thick.get(Number(canvas.dataset.logchart));
      try {
      const pts = t.points.slice().sort((a, b) => a.ts - b.ts);
      const sum = t.sum || [];
      VTEThick.drawChart(canvas, pts, pts[0].ts * 1000, Math.max(pts[pts.length - 1].ts * 1000, pts[0].ts * 1000 + 1000), Number(sum[16]) || 0, Number(sum[17]) || 0, pts[0].sensor, {panels: ["thk_med", "rate_fit"], height: 92, title: VTEThick.chartTitle(pts[0].sensor, [], layers[Number(canvas.dataset.logchart) - 1]?.material)});
      } catch (e) { console.error("thick chart", e); }
    }
  }

  // Stack drawing for a saved log. Co-deposition layers ("A:B") are split into side-by-side parts.
  // With several kinds of sample the panel draws one kind at a time, chosen by its tab.
  function renderLogStack(allLayers, variants, selected) {
    const shown = variants.find(v => v.n === selected) || variants[0];
    // A layer this kind never received is dropped, but the blocks keep pointing at the layer card
    // they came from, so the numbering in the detail list still lines up.
    const layers = allLayers.map((l, i) => ({l, i}))
      .filter(({i}) => variants.length < 2 || !shown || shown.layerIndexes.includes(i));
    const num = v => VTECore.toFloat(v);
    const hasTargets = layers.some(({l}) => num(l.target_actual));
    let total = 0;
    const items = layers.map(({l, i}) => {
      const mats = String(l.material).split(":").map(m => m.trim()).filter(Boolean);
      const target = String(l.target_actual ?? "").split("/").map(num);
      const monitor = String(l.required_monitor ?? l.monitor_thickness ?? "").split("/").map(num);
      const parts = mats.map((material, k) => {
        const t = target.length === mats.length ? target[k] : (mats.length === 1 ? target[0] : null);
        const m = monitor.length === mats.length ? monitor[k] : (mats.length === 1 ? monitor[0] : null);
        const thick = hasTargets ? t : m;
        total += thick || 0;
        return {material, thick: thick || 0, label: thick ? fmt(thick, 1) : ""};
      });
      return {parts, mask: l.mask ? String(l.mask) : "", state: "", jump: i, co: /^co-dep (.+?) \([\d.]+ vol%\)/.exec(l.notes || "")?.[1] || null};
    });
    // Phone co-dep logs keep one layer per material with a "co-dep A:B (x vol%)" note; draw each group as one split block.
    const merged = [];
    for (const it of items) {
      const last = merged[merged.length - 1];
      if (it.co && last && last.co === it.co && last.parts.length < it.co.split(":").length) last.parts.push(...it.parts);
      else merged.push({...it, parts: [...it.parts]});
    }
    VTEStack.renderStart(app.model.startConditions(allLayers.flatMap(l => String(l.material).split(":")).map(m => m.trim()).filter(Boolean)));
    VTEStack.render(merged, {
      totalText: items.length ? `총 ${fmt(total, 1) || 0} nm (${hasTargets ? "목표" : "모니터"})` : "",
      variants,
      selected: shown ? shown.n : 1,
      onVariant: n => renderLogStack(allLayers, variants, n),
      onItem: i => VTEStack.scrollToEl($(`#logDetail [data-layer="${i}"]`))
    });
  }
  async function deleteLog(log) {
    const testMode = localStorage.getItem("vte.testMode") === "1";
    if (!log.test && testMode) return alert("테스트 모드에서는 실제 로그 폴더의 파일을 지울 수 없어요.\n설정에서 테스트 모드를 끈 뒤 삭제해 주세요.");
    if (!navigator.onLine) return alert("오프라인이라 지금은 삭제할 수 없어요.");
    const name = log.filename;
    if (!confirm(`이 로그를 삭제할까요?\n\n${name}\n\nDropbox 휴지통에서 복구할 수 있어요.`)) return;
    if (!log.test && !confirm("실제 로그 폴더의 파일이에요. 정말 삭제할까요?")) return;
    if (!(await editor.discardIfEditing(log.realPath))) return;
    try {
      await app.client.remove(log.realPath, {rev: app.files.get(log.realPath)?.rev || null});
      await app.store.deleteFiles([log.realPath]);
      await loadModel();
      status(`삭제됨: ${name}`);
      setTab("logs");
    } catch (err) {
      alert(/conflict|not_found/.test(err.summary || "")
        ? "다른 기기에서 이미 수정되거나 삭제된 파일이에요. 동기화 후 다시 확인해 주세요."
        : `삭제 실패: ${err.message}`);
    }
  }
  // The kinds of sample this run made, each with its own id and the substrates it sits on.
  function sampleLines(log, layers) {
    const meta = VTECore.readSheetMeta(app.model.rowsOf(log.realPath) || []);
    const {variants, unused} = VTECore.sampleVariants(layers, VTECore.maskHoldersFromMeta(meta), meta[VTECore.PROCESS_ID_KEY] || "");
    if (variants.length < 2) return "";
    const rows = variants.map(v => `<div><span>${esc(v.id)}</span><span>기판 ${v.cells.join(", ")}</span></div>`).join("");
    return `<div class="kv samples">${rows}</div>`
      + (unused.length ? `<p class="hint">증착 없음: 기판 ${unused.join(", ")}</p>` : "");
  }
  function logMetaLine(log) {
    const meta = VTECore.readSheetMeta(app.model.rowsOf(log.realPath) || []);
    const parts = [meta.Author && `작성 ${meta.Author}`, meta["Created At"], meta["Modified By"] && `수정 ${meta["Modified By"]} ${meta["Modified At"] || ""}`, meta.Preset && `프리셋 ${meta.Preset}`].filter(Boolean);
    return parts.length ? `<p class="hint">${esc(parts.join(" · "))}</p>` : "";
  }

  // ---------- calibration ----------
  function renderMaterials() {
    const q = $("#matSearch").value.trim().toLowerCase();
    const mats = app.model.materials.filter(m => !q || [m, ...(app.model.aliases.get(m) || [])].some(n => n.toLowerCase().includes(q)));
    $("#matList").innerHTML = mats.map(mat => {
      const combos = app.model.comboOptions(mat);
      const rows = combos.map(c => {
        const has = c.ratio !== null && c.ratio !== 0;
        return `<div class="combo-line"><span>TF ${esc(fmt(c.tooling_factor) || "?")} · ${esc(c.source || "소스?")}</span>
          <span><b class="${has ? "" : "muted"}">${has ? esc(fmt(c.ratio, 4)) : "실측 없음"}</b> <small>${esc(displayDate(c.date) || "날짜 없음")}</small></span></div>`;
      }).join("");
      return `<li data-mat="${esc(mat)}">
        <div class="name">${esc(mat)}</div>
        ${app.model.aliases.get(mat)?.length ? `<p class="hint">합친 이름: ${esc(app.model.aliases.get(mat).join(", "))}</p>` : ""}
        ${rows || '<div class="combo-line"><span class="muted">calibration 기록 없음</span></div>'}
      </li>`;
    }).join("") || `<p class="hint">재료가 없어요. 동기화를 먼저 해주세요.</p>`;
    $("#matList").onclick = e => {
      const li = e.target.closest("li[data-mat]");
      if (li) renderCalDetail(li.dataset.mat);
    };
  }
  function renderCalDetail(material) {
    const combos = app.model.comboOptions(material);
    const history = app.model.calibrationHistory(material);
    $("#calDetail").innerHTML = `
      <div class="card"><h2>${esc(material)}</h2><p class="hint">TF·소스 조합별 최신 실측 ratio예요. 카드를 누르면 모니터 두께를 계산해요.</p>
        <button id="addCalBtn">+ 실측 추가</button></div>
      ${combos.map((c, i) => {
        const has = c.ratio !== null && c.ratio !== 0;
        return `<div class="combo" data-i="${i}">
          <div class="meta"><span><b>TF ${esc(fmt(c.tooling_factor) || "?")}</b> · ${esc(c.source || "소스 미기록")}</span><span>${esc(displayDate(c.date) || "날짜 없음")}</span></div>
          <div class="ratio">${has ? esc(fmt(c.ratio, 4)) : "실측 없음"}</div>
          ${has ? `<div class="hint">모니터 ${esc(fmt(c.monitor_thickness, 3))} → 실측 ${esc(fmt(c.actual_thickness, 3))} nm</div>` : ""}
          <div class="calc" hidden>
            <label>목표 실제 두께 (nm)<input inputmode="decimal" data-k="thick"></label>
            <label>필요 모니터 두께<output data-o="thick"></output></label>
            <label>목표 실제 레이트 (Å/s)<input inputmode="decimal" data-k="rate"></label>
            <label>모니터 레이트<output data-o="rate"></output></label>
          </div>
        </div>`;
      }).join("") || `<p class="hint">이 재료의 calibration 기록이 없어요.</p>`}
      <h2 style="margin:14px 2px 8px">기록</h2>
      <div class="scroll-x"><table class="hist">
        <thead><tr><th>날짜</th><th>Ratio</th><th>TF</th><th>소스</th><th>모니터</th><th>실측</th><th>레이트</th></tr></thead>
        <tbody>${history.map(m => `<tr>
          <td>${esc(displayDate(m.date || m.file.dateStr) || "-")}</td>
          <td>${m.ratio === null ? "실측 없음" : esc(fmt(m.ratio, 4))}</td>
          <td>${esc(fmt(m.tooling_factor))}</td><td>${esc(m.source || "")}</td>
          <td>${esc(fmt(m.monitor_thickness, 3))}</td><td>${esc(fmt(m.actual_thickness, 3))}</td><td>${esc(fmt(m.rate))}</td>
        </tr>`).join("")}</tbody>
      </table></div>`;
    $$("#calDetail .combo").forEach(card => {
      const combo = combos[Number(card.dataset.i)];
      card.onclick = e => {
        if (e.target.closest("input")) return;
        $$("#calDetail .combo").forEach(c => { c.classList.toggle("selected", c === card); c.querySelector(".calc").hidden = c !== card; });
      };
      card.querySelectorAll("input").forEach(input => {
        input.oninput = () => {
          const fn = input.dataset.k === "thick" ? calcRequiredMonitor : calcMonitorRate;
          const v = fn(input.value, combo.ratio);
          card.querySelector(`output[data-o="${input.dataset.k}"]`).textContent = v === null ? (input.value ? "ratio 없음" : "") : fmt(v, input.dataset.k === "thick" ? 3 : 4);
        };
      });
    });
    $("#addCalBtn").onclick = () => {
      const selected = $("#calDetail .combo.selected");
      const form = editor.calibrationForm(material, selected ? combos[Number(selected.dataset.i)] : combos[0]);
      $("#addCalBtn").closest(".card").after(form);
      form.querySelector("input[data-f=monitor]").focus();
    };
    show("cal-detail");
  }

  // ---------- settings ----------
  function showThickPost() {
    const r = VTEThick.lastPost(), el = $("#thickPostInfo");
    if (!el) return;
    el.textContent = r ? `목표 전송 마지막: ${r.ok ? "성공" : r.status ? `실패 (HTTP ${r.status}${r.status === 401 || r.status === 403 ? " — 토큰 확인" : ""})` : "실패 (연결/CORS)"} · ${new Date(r.at).toLocaleString("ko-KR")}` : "목표 전송: 아직 기록 없음";
  }
  async function renderSettings() {
    $("#authorEdit").value = localStorage.getItem(LS.author) || "";
    $("#rootInput").value = rootPath();
    $("#testModeToggle").checked = localStorage.getItem("vte.testMode") === "1";
    $("#thickUrl").value = localStorage.getItem(VTEThick.KEY) || "";
    $("#thickToken").value = localStorage.getItem(VTEThick.TOKEN_KEY) || "";
    showThickPost();
    $("#chLimP").value = localStorage.getItem(VTEChamber.KP) || "";
    $("#chLimT").value = localStorage.getItem(VTEChamber.KT) || "";
    const last = await app.store.get("lastSync");
    $("#cacheInfo").textContent = last
      ? `파일 ${last.files}개 · 마지막 동기화 ${new Date(last.at).toLocaleString("ko-KR")}${last.failed?.length ? ` · 실패 ${last.failed.length}개` : ""}`
      : "아직 동기화하지 않았어요.";
    $("#versionInfo").textContent = `버전 ${CONFIG.version}`;
  }

  // ---------- start ----------
  function bind() {
    for (const [id, k] of [["#chLimP", VTEChamber.KP], ["#chLimT", VTEChamber.KT]]) {
      $(id).onchange = () => { const v = Number($(id).value); if (v > 0) localStorage.setItem(k, String(v)); else { localStorage.removeItem(k); $(id).value = ""; } };
    }
    $("#thickForm").onsubmit = async e => {
      e.preventDefault();
      const v = $("#thickUrl").value.trim().replace(/\/+$/, "");
      if (v) localStorage.setItem(VTEThick.KEY, v); else localStorage.removeItem(VTEThick.KEY);
      const tk = $("#thickToken").value.trim();
      if (tk) localStorage.setItem(VTEThick.TOKEN_KEY, tk); else localStorage.removeItem(VTEThick.TOKEN_KEY);
      const info = $("#thickInfo");
      if (!v) { info.textContent = "서버 주소를 지웠어요. 수동 입력만 쓰여요."; editor?.render(); return; }
      info.textContent = "연결 확인 중…";
      const ports = await VTEThick.live();
      info.textContent = ports ? `연결됨 · 센서 ${Object.keys(ports).join(", ")}` : "연결 안 됨 (주소 확인). 수동 입력은 그대로 돼요.";
      if (ports && tk) { await VTEThick.postJson("/target/clear", {port: "_test", layer_label: ""}); showThickPost(); }
      editor?.render();
    };
    $("#loginBtn").onclick = async () => { location.href = await app.client.beginLogin(); };
    $("#authorForm").onsubmit = e => {
      e.preventDefault();
      localStorage.setItem(LS.author, $("#authorInput").value.trim());
      enterMain();
    };
    $("#authorEditForm").onsubmit = e => {
      e.preventDefault();
      localStorage.setItem(LS.author, $("#authorEdit").value.trim());
      status("작성자 이름을 바꿨어요.");
    };
    $("#rootForm").onsubmit = async e => {
      e.preventDefault();
      try {
        const value = $("#rootInput").value.trim().replace(/\/+$/, "");
        VTEDropbox.createClient({appKey: CONFIG.appKey, redirectUri: redirectUri(), rootPath: value});
        localStorage.setItem(LS.root, value);
        makeClient();
        await app.store.clear();
        await loadModel();
        await runSync();
      } catch (err) { status(err.message); }
    };
    $("#resyncBtn").onclick = async () => { await app.store.clear(); await loadModel(); await runSync(); };
    $("#logoutBtn").onclick = async () => {
      const pending = (await editor.queueJobs()).length;
      const unsaved = editor.hasDraft() ? "작성 중인 초안" : "";
      const warn = [pending && `업로드 대기 ${pending}건`, unsaved].filter(Boolean).join(", ");
      if (warn && !confirm(`${warn}이 아직 Dropbox에 없어요. 로그아웃하면 이 폰에서 지워져요. 그래도 로그아웃할까요?`)) return;
      if (!confirm("로그아웃할까요? 이 기기의 캐시도 지워져요.")) return;
      app.client.logout();
      await app.store.clear();
      app.model = VTEData.createModel([]);
      show("login");
    };
    $("#testModeToggle").onchange = e => {
      if (!e.target.checked && !confirm("테스트 모드를 끄면 폰에서 저장하는 파일이 실제 로그 폴더에 생겨요. 끌까요?")) { e.target.checked = true; return; }
      localStorage.setItem("vte.testMode", e.target.checked ? "1" : "0");
      loadModel();
      status(e.target.checked ? "테스트 폴더에만 저장해요." : "실제 로그 폴더에 저장해요.");
    };
    $("#syncBtn").onclick = runSync;
    $("#syncBadge").onclick = runSync;
    $("#syncStatus").onclick = () => alert(app.lastError ? `마지막 오류\n\n${app.lastError}` : $("#syncStatus").textContent);
    $$("#tabbar button").forEach(b => { b.onclick = () => setTab(b.dataset.tab); });
    $$("[data-back]").forEach(b => { b.onclick = () => setTab(b.dataset.back); });
    $("#logSearch").oninput = () => { app.logLimit = 100; renderLogs(); };
    $$("#logType button").forEach(b => {
      b.onclick = () => {
        app.logType = b.dataset.type;
        $$("#logType button").forEach(x => x.classList.toggle("active", x === b));
        app.logLimit = 100;
        renderLogs();
      };
    });
    $("#matSearch").oninput = renderMaterials;
    window.addEventListener("online", runSync);
  }
  async function enterMain() {
    setTab("logs");
    await loadModel();
    renderLogs();
    runSync();
  }
  // ---------- offline upload queue ----------
  function renderQueue(jobs) {
    const failed = jobs.filter(j => j.error).length;
    $("#queueBanner").hidden = !jobs.length;
    $("#queueText").textContent = `업로드 대기 ${jobs.length}건${failed ? ` · 실패 ${failed}건` : ""}${navigator.onLine ? "" : " (오프라인)"}`;
  }
  async function showQueue() {
    const jobs = await editor.queueJobs();
    const sheet = document.createElement("div");
    sheet.className = "sheet-backdrop";
    sheet.innerHTML = `<div class="sheet" role="dialog">
      <div class="meta"><b>업로드 대기</b><button data-close>닫기</button></div>
      <p class="hint">인터넷이 연결되면 자동으로 올려요. 다른 기기에서 먼저 수정된 파일은 덮어쓰지 않고 여기에 남겨둬요. 직접 '새 파일로 저장'이나 '버리기'를 고르세요.</p>
      <ul class="list">${jobs.map(j => `<li>
        <div class="name">${esc(j.label)}</div>
        <div class="hint">${esc(j.queuedAt)} 보관${j.error ? ` · <span class="error">${esc(j.error)}</span>` : ""}</div>
        <div class="row wrap" style="margin-top:6px">
          ${j.newer ? `<button data-asnew="${esc(j.id)}">새 파일로 저장</button>` : ""}
          ${j.draft ? `<button data-restore="${esc(j.id)}">초안으로 되돌리기</button>` : ""}
          <button data-remove="${esc(j.id)}" class="danger">버리기</button>
        </div></li>`).join("") || '<p class="hint">대기 중인 업로드가 없어요.</p>'}</ul>
      ${jobs.length ? '<button class="primary wide" data-retry style="margin-top:10px">지금 올리기</button>' : ""}
    </div>`;
    sheet.onclick = async e => {
      const t = e.target;
      if (t === sheet || t.closest("[data-close]")) return sheet.remove();
      if (t.dataset.retry !== undefined) { sheet.remove(); if (!navigator.onLine) return alert("아직 오프라인이에요."); return editor.flushQueue(); }
      if (t.dataset.asnew) { sheet.remove(); return editor.saveJobAsNew(t.dataset.asnew); }
      if (t.dataset.restore) { sheet.remove(); return editor.restoreJob(t.dataset.restore); }
      if (t.dataset.remove && confirm("이 업로드를 버릴까요? 폰에 보관된 내용이 사라져요.")) { sheet.remove(); return editor.removeJob(t.dataset.remove); }
    };
    document.body.appendChild(sheet);
  }

  // A new app version activates in the background; offer a one-tap reload instead of "open the app twice".
  function registerServiceWorker() {
    if (!("serviceWorker" in navigator) || location.protocol !== "https:") return;
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hadController) $("#updateBanner").hidden = false;
    });
    // Refresh sw.js in the HTTP cache first; otherwise reg.update() can reuse a copy up to 10 minutes old.
    const checkUpdate = reg => fetch("sw.js", {cache: "reload"}).catch(() => {}).then(() => reg.update()).catch(() => {});
    navigator.serviceWorker.register("sw.js").then(reg => {
      checkUpdate(reg);
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkUpdate(reg); });
    }).catch(() => {});
    $("#updateBtn").onclick = async () => {
      await editor.flush();
      location.reload();
    };
  }
  async function start() {
    registerServiceWorker();
    VTEStack.bind();
    editor = VTEEditor.create({app, $, $$, esc, status, show, loadModel, openLog: renderLogDetail, renderCalDetail, setTab, config: CONFIG, renderQueue,
      onQueueUploaded: () => { if (app.tab === "logs") renderLogs(); if (app.tab === "cal") renderMaterials(); }});
    bind();
    editor.bind();
    makeClient();
    app.store = await VTEStore.createStore();
    await editor.loadDraft();
    renderQueue(await editor.queueJobs());
    window.addEventListener("online", async () => { renderQueue(await editor.queueJobs()); editor.flushQueue(); });
    window.addEventListener("offline", async () => renderQueue(await editor.queueJobs()));
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") editor.flushQueue(); });
    $("#queueBtn").onclick = showQueue;
    try {
      if (await app.client.completeLogin(location.search)) history.replaceState(null, "", redirectUri());
    } catch (err) {
      history.replaceState(null, "", redirectUri());
      $("#loginError").textContent = err.message;
    }
    if (!app.client.isLoggedIn()) return show("login");
    if (!localStorage.getItem(LS.author)) return show("author");
    enterMain();
  }
  start();
})();
