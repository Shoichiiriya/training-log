"use strict";

/* ================= state ================= */

const LS = {
  cfg: "tl_cfg",       // {token, repo, path}
  cache: "tl_cache",   // last synced data
  draft: "tl_draft",   // today's in-progress workout {date, entries:{exId:[{w,r,memo}]}}
  timer: "tl_timer",   // per-exercise rest seconds
};

let cfg = load(LS.cfg) || { token: "", repo: "", path: "data.json" };
let data = load(LS.cache) || emptyData();
let draft = load(LS.draft) || null;
let sha = null;
let calCursor = null; // "YYYY-MM"
let editMode = false;
let syncMsg = "";

function emptyData() {
  return { parts: ["胸", "背中", "脚", "肩", "腕", "腹", "有酸素運動", "その他"], exercises: [], workouts: {} };
}
function load(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }
function save(k, v) { localStorage.setItem(k, JSON.stringify(v)); }

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function fmtDate(iso) { const [y, m, d] = iso.split("-"); return `${y}/${m}/${d}`; }
function daysAgo(iso) {
  const diff = Math.floor((new Date(today()) - new Date(iso)) / 864e5);
  return diff === 0 ? "今日" : `${diff}日前`;
}
function rm(w, r) { return r > 0 ? (w * (1 + r / 40)).toFixed(2) : ""; }
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

/* ================= github sync ================= */

function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob(b64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}
function ghHeaders() {
  return {
    Authorization: `Bearer ${cfg.token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}
function ghUrl() { return `https://api.github.com/repos/${cfg.repo}/contents/${cfg.path}`; }

async function ghLoad() {
  if (!cfg.token || !cfg.repo) throw new Error("設定が未入力");
  const res = await fetch(ghUrl(), { headers: ghHeaders(), cache: "no-store" });
  if (res.status === 404) { sha = null; return null; } // file not yet created
  if (!res.ok) throw new Error(`GitHub取得失敗 (${res.status})`);
  const j = await res.json();
  sha = j.sha;
  return JSON.parse(b64decode(j.content));
}

async function ghSave(message) {
  const body = { message, content: b64encode(JSON.stringify(data, null, 1)) };
  if (sha) body.sha = sha;
  const res = await fetch(ghUrl(), { method: "PUT", headers: ghHeaders(), body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`GitHub保存失敗 (${res.status})`);
  const j = await res.json();
  sha = j.content.sha;
}

async function syncPull() {
  try {
    const remote = await ghLoad();
    if (remote) { data = remote; save(LS.cache, data); }
    syncMsg = `<span class="ok">✓ 同期OK</span> ${new Date().toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })}`;
  } catch (e) {
    syncMsg = `<span class="ng">✗ ${esc(e.message)}</span>`;
  }
  render();
}

/* ================= draft (today's workout) ================= */

function getDraft() {
  if (draft && draft.date !== today() && Object.keys(draft.entries).length === 0) draft = null;
  if (!draft) draft = { date: today(), entries: {} };
  return draft;
}
function draftSets(exId) {
  const d = getDraft();
  if (!d.entries[exId]) d.entries[exId] = [{ w: "", r: "", memo: "" }, { w: "", r: "", memo: "" }, { w: "", r: "", memo: "" }, { w: "", r: "", memo: "" }];
  return d.entries[exId];
}
function saveDraft() { save(LS.draft, draft); }

function draftHasContent() {
  if (!draft) return false;
  return Object.values(draft.entries).some(sets => sets.some(s => s.w !== "" && s.r !== ""));
}

async function finishWorkout() {
  if (!draftHasContent()) { toast("記録が空"); return; }
  const btn = document.getElementById("finishbtn");
  if (btn) { btn.disabled = true; btn.textContent = "保存中…"; }
  try {
    // pull latest first to get fresh sha & avoid clobbering
    const remote = await ghLoad();
    if (remote) data = remote;
    const date = draft.date;
    const entries = [];
    for (const [exId, sets] of Object.entries(draft.entries)) {
      const done = sets.filter(s => s.w !== "" && s.r !== "").map(s => ({ w: +s.w, r: +s.r, ...(s.memo ? { memo: s.memo } : {}) }));
      if (done.length) entries.push({ exerciseId: exId, sets: done });
    }
    if (!data.workouts[date]) data.workouts[date] = { entries: [] };
    // merge: same exercise on same day → append sets
    for (const e of entries) {
      const ex = data.workouts[date].entries.find(x => x.exerciseId === e.exerciseId);
      if (ex) ex.sets.push(...e.sets); else data.workouts[date].entries.push(e);
    }
    await ghSave(`workout: ${date}`);
    save(LS.cache, data);
    draft = null;
    localStorage.removeItem(LS.draft);
    toast("✓ 保存した");
    location.hash = "#home";
  } catch (e) {
    toast(`保存失敗: ${e.message}`);
    if (btn) { btn.disabled = false; btn.textContent = "トレ終了・保存"; }
  }
}

/* ================= exercise helpers ================= */

function exById(id) { return data.exercises.find(e => e.id === id); }

function lastRecord(exId, beforeDate) {
  const dates = Object.keys(data.workouts).filter(d => d < beforeDate).sort().reverse();
  for (const d of dates) {
    const e = data.workouts[d].entries.find(x => x.exerciseId === exId);
    if (e && e.sets.length) return { date: d, sets: e.sets };
  }
  return null;
}
function lastDoneDate(exId) {
  const dates = Object.keys(data.workouts).sort().reverse();
  for (const d of dates) {
    if (data.workouts[d].entries.some(x => x.exerciseId === exId && x.sets.length)) return d;
  }
  return null;
}
function partLastDone(part) {
  let latest = null;
  for (const ex of data.exercises.filter(e => e.part === part)) {
    const d = lastDoneDate(ex.id);
    if (d && (!latest || d > latest)) latest = d;
  }
  return latest;
}

function addExercise(part) {
  const name = prompt(`${part} に追加する種目名`);
  if (!name || !name.trim()) return;
  data.exercises.push({ id: "e" + Date.now().toString(36), name: name.trim(), part });
  save(LS.cache, data);
  ghSave(`add exercise: ${name.trim()}`).then(() => save(LS.cache, data)).catch(e => toast(`同期失敗: ${e.message}`));
  render();
}
function deleteExercise(id) {
  const ex = exById(id);
  if (!confirm(`「${ex.name}」を削除？（過去の記録は残る）`)) return;
  data.exercises = data.exercises.filter(e => e.id !== id);
  save(LS.cache, data);
  ghSave(`remove exercise: ${ex.name}`).catch(e => toast(`同期失敗: ${e.message}`));
  render();
}

/* ================= timer ================= */

let timer = { left: 0, total: 0, iv: null, exId: null };

function timerDefault(exId) {
  const t = load(LS.timer) || {};
  return t[exId] || 110;
}
function setTimerDefault(exId, sec) {
  const t = load(LS.timer) || {};
  t[exId] = sec;
  save(LS.timer, t);
}
function startTimer(exId) {
  const inp = document.getElementById("timersec");
  const sec = Math.max(5, +inp.value || 110);
  setTimerDefault(exId, sec);
  clearInterval(timer.iv);
  timer = { left: sec, total: sec, exId, iv: setInterval(tickTimer, 1000) };
  tickTimerDisp();
}
function stopTimer() { clearInterval(timer.iv); timer.iv = null; timer.left = 0; tickTimerDisp(); }
function tickTimer() {
  timer.left--;
  if (timer.left <= 0) {
    stopTimer();
    beep();
    if (navigator.vibrate) navigator.vibrate([300, 100, 300, 100, 300]);
    toast("⏱ インターバル終了");
  }
  tickTimerDisp();
}
function tickTimerDisp() {
  const el = document.getElementById("timerdisp");
  if (!el) return;
  if (timer.iv) {
    el.textContent = `${Math.floor(timer.left / 60)}:${String(timer.left % 60).padStart(2, "0")}`;
    el.classList.add("run");
  } else {
    el.textContent = "--:--";
    el.classList.remove("run");
  }
}
function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const now = ctx.currentTime;
    for (let i = 0; i < 3; i++) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination);
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.4, now + i * 0.35);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.35 + 0.25);
      o.start(now + i * 0.35); o.stop(now + i * 0.35 + 0.3);
    }
  } catch {}
}

/* ================= views ================= */

const view = document.getElementById("view");

function render() {
  const h = location.hash || "#home";
  document.querySelectorAll("#tabbar button").forEach(b => {
    b.classList.toggle("active", h.startsWith(b.dataset.nav) || (b.dataset.nav === "#home" && h.startsWith("#log")) || (b.dataset.nav === "#history" && h.startsWith("#day")));
  });
  if (h.startsWith("#log/")) return renderLog(decodeURIComponent(h.slice(5)));
  if (h.startsWith("#day/")) return renderDay(h.slice(5));
  if (h.startsWith("#history")) return renderHistory();
  if (h.startsWith("#settings")) return renderSettings();
  renderHome();
}

function renderHome() {
  const t = today();
  const d = getDraft();
  let html = `<div class="pagehead">
    <div><h1>${fmtDate(t)}</h1><div class="sub">種目を選択</div></div>
    <button id="editbtn">${editMode ? "完了" : "編集"}</button>
  </div>
  <div class="syncstate">${syncMsg || "未同期"}</div>`;

  if (draftHasContent()) {
    const n = Object.values(d.entries).flat().filter(s => s.w !== "" && s.r !== "").length;
    html += `<button class="btn green" id="finishbtn">トレ終了・保存（${n}セット記録中）</button>`;
  }

  for (const part of data.parts) {
    const exs = data.exercises.filter(e => e.part === part);
    const last = partLastDone(part);
    html += `<div class="card">
      <div class="cardhead"><span>${esc(part)}</span>${last ? `<span class="ago">${daysAgo(last)}</span>` : ""}</div>`;
    for (const ex of exs) {
      const inDraft = d.entries[ex.id]?.some(s => s.w !== "" && s.r !== "");
      html += `<div class="exrow" data-ex="${ex.id}">
        <span>${esc(ex.name)}</span>
        ${editMode ? `<button class="del" data-del="${ex.id}">✕</button>` : inDraft ? `<span class="done">✓ 記録中</span>` : ""}
      </div>`;
    }
    html += `<div class="addrow" data-add="${esc(part)}">＋ 種目を追加</div></div>`;
  }
  view.innerHTML = html;

  document.getElementById("editbtn").onclick = () => { editMode = !editMode; render(); };
  const fb = document.getElementById("finishbtn");
  if (fb) fb.onclick = finishWorkout;
  view.querySelectorAll("[data-del]").forEach(b => b.onclick = ev => { ev.stopPropagation(); deleteExercise(b.dataset.del); });
  view.querySelectorAll(".exrow").forEach(r => r.onclick = () => { if (!editMode) location.hash = "#log/" + r.dataset.ex; });
  view.querySelectorAll("[data-add]").forEach(r => r.onclick = () => addExercise(r.dataset.add));
}

function renderLog(exId) {
  const ex = exById(exId);
  if (!ex) { location.hash = "#home"; return; }
  const sets = draftSets(exId);
  const last = lastRecord(exId, today());

  let html = `<div class="pagehead">
    <button class="backbtn" onclick="location.hash='#home'">‹ 戻る</button>
    <h1 style="font-size:17px">${esc(ex.name)}</h1>
    <span style="width:50px"></span>
  </div>`;

  html += `<div class="timerbar">
    <input type="number" id="timersec" value="${timerDefault(exId)}" inputmode="numeric">
    <span class="tdisp" id="timerdisp">--:--</span>
    <button id="timerstart">START</button>
  </div>`;

  if (last) {
    html += `<div class="lastrec">
      <div class="d"><span>前回: ${fmtDate(last.date)}（${daysAgo(last.date)}）</span><button class="copy" id="copylast">前回コピー</button></div>
      ${last.sets.map((s, i) => `<div>${i + 1}&nbsp;&nbsp;${s.w} kg × ${s.r} 回${s.memo ? `　<span style="color:var(--sub)">${esc(s.memo)}</span>` : ""}</div>`).join("")}
    </div>`;
  } else {
    html += `<div class="lastrec"><div class="d">前回記録なし</div></div>`;
  }

  html += `<div class="card"><div class="sethead"><span>Set</span><span>重さ kg</span><span>回数</span><span>RM</span></div>`;
  sets.forEach((s, i) => {
    html += `<div class="setrow">
      <span class="num">${i + 1}</span>
      <input type="number" inputmode="decimal" step="0.5" placeholder="kg" value="${s.w}" data-i="${i}" data-f="w">
      <input type="number" inputmode="numeric" placeholder="回" value="${s.r}" data-i="${i}" data-f="r">
      <span class="rm" id="rm${i}">${s.w && s.r ? rm(+s.w, +s.r) : ""}</span>
    </div>
    <div class="memorow"><input type="text" placeholder="メモ" value="${esc(s.memo)}" data-i="${i}" data-f="memo"></div>`;
  });
  html += `</div>
  <button class="btn ghost" id="addset">＋ セット追加</button>
  <button class="btn green" id="finishbtn">トレ終了・保存</button>`;

  view.innerHTML = html;

  view.querySelectorAll("input[data-f]").forEach(inp => {
    inp.oninput = () => {
      const s = sets[+inp.dataset.i];
      s[inp.dataset.f] = inp.value;
      saveDraft();
      if (inp.dataset.f !== "memo") {
        const el = document.getElementById("rm" + inp.dataset.i);
        el.textContent = s.w && s.r ? rm(+s.w, +s.r) : "";
      }
    };
  });
  document.getElementById("addset").onclick = () => { sets.push({ w: "", r: "", memo: "" }); saveDraft(); render(); };
  document.getElementById("finishbtn").onclick = finishWorkout;
  document.getElementById("timerstart").onclick = () => startTimer(exId);
  const cp = document.getElementById("copylast");
  if (cp) cp.onclick = () => {
    last.sets.forEach((s, i) => {
      if (!sets[i]) sets.push({ w: "", r: "", memo: "" });
      sets[i].w = String(s.w); sets[i].r = String(s.r);
    });
    saveDraft(); render();
  };
  tickTimerDisp();
}

function renderHistory() {
  if (!calCursor) calCursor = today().slice(0, 7);
  const [y, m] = calCursor.split("-").map(Number);
  const first = new Date(y, m - 1, 1);
  const startDow = first.getDay();
  const daysInMonth = new Date(y, m, 0).getDate();
  const t = today();

  let html = `<div class="pagehead"><div><h1>履歴</h1></div></div>
  <div class="cal">
    <div class="calnav">
      <button id="calprev">‹</button>
      <span class="m">${y}年${String(m).padStart(2, "0")}月</span>
      <button id="calnext">›</button>
    </div>
    <div class="calgrid">
      ${["日", "月", "火", "水", "木", "金", "土"].map(w => `<span class="wd">${w}</span>`).join("")}`;

  for (let i = 0; i < startDow; i++) html += `<span class="day out"></span>`;
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const has = data.workouts[iso]?.entries?.length;
    html += `<span class="day${has ? " has" : ""}${iso === t ? " today" : ""}" ${has ? `data-day="${iso}"` : ""}>${d}</span>`;
  }
  html += `</div></div>`;

  // recent list
  const recent = Object.keys(data.workouts).sort().reverse().slice(0, 10);
  if (recent.length) {
    html += `<h2 class="sec">最近のトレーニング</h2>`;
    for (const d of recent) {
      const w = data.workouts[d];
      const names = w.entries.map(e => exById(e.exerciseId)?.name || "?").join("・");
      html += `<div class="card"><div class="exrow" data-day="${d}">
        <span>${fmtDate(d)}</span><span class="ago" style="color:var(--sub);font-size:13px;max-width:55%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(names)}</span>
      </div></div>`;
    }
  }
  view.innerHTML = html;

  document.getElementById("calprev").onclick = () => { calCursor = shiftMonth(calCursor, -1); render(); };
  document.getElementById("calnext").onclick = () => { calCursor = shiftMonth(calCursor, 1); render(); };
  view.querySelectorAll("[data-day]").forEach(el => el.onclick = () => location.hash = "#day/" + el.dataset.day);
}
function shiftMonth(ym, diff) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(y, m - 1 + diff, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function renderDay(date) {
  const w = data.workouts[date];
  if (!w) { location.hash = "#history"; return; }
  let totalSets = 0, totalReps = 0, totalVol = 0;
  for (const e of w.entries) for (const s of e.sets) { totalSets++; totalReps += s.r; totalVol += s.w * s.r; }

  let html = `<div class="pagehead">
    <button class="backbtn" onclick="location.hash='#history'">‹ 履歴</button>
    <h1 style="font-size:17px">${fmtDate(date)}</h1><span style="width:50px"></span>
  </div>
  <div class="stats">
    <div class="stat"><div class="v">${w.entries.length}</div><div class="k">種目</div></div>
    <div class="stat"><div class="v">${totalSets}</div><div class="k">セット</div></div>
    <div class="stat"><div class="v">${totalReps}</div><div class="k">レップ</div></div>
    <div class="stat"><div class="v">${Math.round(totalVol).toLocaleString()}</div><div class="k">負荷量 kg</div></div>
  </div>`;

  for (const e of w.entries) {
    const ex = exById(e.exerciseId);
    html += `<div class="card"><div class="cardhead"><span>${esc(ex?.name || "?")}</span></div>`;
    e.sets.forEach((s, i) => {
      html += `<div class="recset"><span>${i + 1}&nbsp;&nbsp;<b>${s.w}</b> kg × <b>${s.r}</b> 回</span><span class="rm">RM ${rm(s.w, s.r)}</span></div>`;
      if (s.memo) html += `<div class="recmemo">📝 ${esc(s.memo)}</div>`;
    });
    html += `</div>`;
  }
  view.innerHTML = html;
}

function renderSettings() {
  view.innerHTML = `<div class="pagehead"><div><h1>設定</h1></div></div>
  <div class="field"><label>GitHub Fine-grained PAT（データリポジトリのContents読み書き権限）</label>
    <input type="password" id="cfgtoken" value="${esc(cfg.token)}" placeholder="github_pat_..."></div>
  <div class="field"><label>データリポジトリ（owner/repo）</label>
    <input type="text" id="cfgrepo" value="${esc(cfg.repo)}" placeholder="Shoichiiriya/training-data"></div>
  <div class="field"><label>ファイルパス</label>
    <input type="text" id="cfgpath" value="${esc(cfg.path)}"></div>
  <button class="btn" id="cfgsave">保存して同期テスト</button>
  <div class="syncstate">${syncMsg}</div>
  <p class="note">記録は「トレ終了・保存」でGitHubにコミットされる。入力中の下書きはこの端末のlocalStorageに常時保存。<br>
  PATはこの端末にのみ保存され、GitHub API以外には送信されない。</p>`;

  document.getElementById("cfgsave").onclick = async () => {
    cfg.token = document.getElementById("cfgtoken").value.trim();
    cfg.repo = document.getElementById("cfgrepo").value.trim();
    cfg.path = document.getElementById("cfgpath").value.trim() || "data.json";
    save(LS.cfg, cfg);
    toast("設定保存。同期中…");
    await syncPull();
    if (location.hash.startsWith("#settings")) renderSettings();
  };
}

/* ================= toast / boot ================= */

let toastTimer = null;
function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2500);
}

document.querySelectorAll("#tabbar button").forEach(b => b.onclick = () => location.hash = b.dataset.nav);
window.addEventListener("hashchange", render);

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

render();
if (cfg.token && cfg.repo) syncPull();
else if (!cfg.token) location.hash = "#settings";
