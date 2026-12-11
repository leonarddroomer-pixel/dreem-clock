// dreem Clock – screens. Logic lives in day.js (pure) and store.js (data); this file only draws and wires.
import * as S from "./store.js";
import { buildDay, nowStatus, teamNow, fmtMins, hhmm, parseSaId, csvLines, pieceRate, TRAVEL } from "./day.js";
import { nfcSupported, startScan, stopScan, scanning, beep, normSerial } from "./nfc.js";
import { VERSION } from "./config.js";

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const app = $("#app");
const LS = { get: (k, d) => { try { return JSON.parse(localStorage.getItem("dclock-" + k)) ?? d; } catch (e) { return d; } }, set: (k, v) => { try { localStorage.setItem("dclock-" + k, JSON.stringify(v)); } catch (e) {} } };

const U = {
  view: "team", farmId: LS.get("farm", ""), teamKey: LS.get("team", ""), date: S.today(), mode: "in", unit: LS.get("unit", "bin"),
  day: { events: [], days: {} }, unDay: null, sheet: null, officeTab: "days", officeDate: S.today(), q: "", busy: false
};

function toast(msg, ok = true) {
  const t = $("#toast"); t.textContent = msg; t.className = ok ? "" : "bad"; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, ok ? 2200 : 4500);
}
const timeOf = (hm, date = U.date) => { const [h, m] = hm.split(":").map(Number); const d = new Date(date + "T00:00:00"); d.setHours(h, m, 0, 0); return d.getTime(); };
const nowHM = () => hhmm(Date.now());
const blockLabel = code => code || "–";
const posText = p => !p ? "Not started" : p.act === TRAVEL ? "Travel between blocks" : `Block ${blockLabel(p.block)} · ${S.actName(p.act) || "no activity"}`;

// ---------- boot ----------
S.watchAuth(me => {
  stopScan();
  if (!me) return drawSignIn();
  if (me.error) return drawSignIn(me.error.message);
  if (!S.canClock()) return drawNoAccess();
  render();
});
S.onChange(() => { if (!U.sheet || U.sheet.live) render(); });
window.addEventListener("online", () => render()); window.addEventListener("offline", () => render());

function ensureDay() {
  const key = U.farmId + "|" + U.date;
  if (U.dayKey === key) return;
  U.unDay?.(); U.dayKey = key; U.day = { events: [], days: {} };
  if (!U.farmId) return;
  U.unDay = S.watchDay(U.farmId, U.date, d => { U.day = d; if (!U.sheet || U.sheet.live) render(); });
}

// ---------- sign-in ----------
async function drawSignIn(err = "") {
  app.innerHTML = `<div class="pad center"><h1 class="logo">dreem Clock</h1><p class="muted">Sign in with your dreem staff name and PIN.</p>
    <select id="who"><option value="">Loading names…</option></select>
    <input id="pin" type="password" inputmode="numeric" maxlength="6" placeholder="6-digit PIN" autocomplete="current-password">
    <button id="go" class="big">Sign in</button><p class="err">${esc(err)}</p></div>`;
  try {
    const names = await S.loginNames();
    $("#who").innerHTML = `<option value="">Tap your name</option>` + names.map(n => `<option value="${esc(n.staffId)}">${esc(n.name)}</option>`).join("");
    const last = LS.get("who", ""); if (last) $("#who").value = last;
  } catch (e) { $("#who").innerHTML = `<option value="">No signal – type your staff ID below</option>`; $("#who").insertAdjacentHTML("afterend", `<input id="sid" placeholder="Staff ID">`); }
  $("#go").onclick = async () => {
    const id = $("#who").value || $("#sid")?.value, pin = $("#pin").value;
    if (!id || !/^\d{6}$/.test(pin)) return toast("Pick your name and type your 6-digit PIN.", false);
    $("#go").disabled = true; LS.set("who", id);
    try { await S.signIn(id, pin); } catch (e) { $("#go").disabled = false; $(".err").textContent = "That PIN is not right. Try again."; }
  };
}
function drawNoAccess() {
  app.innerHTML = `<div class="pad center"><h1 class="logo">dreem Clock</h1><p>Hi ${esc(S.state.me.name)}. You don't have access to Clock yet.</p>
  <p class="muted">Ask the owner to give you Supervisor or Office access in Clock › Office › Access.</p><button id="out" class="ghost">Sign out</button></div>`;
  $("#out").onclick = () => S.signOutNow();
}

// ---------- layout ----------
function render() {
  if (!S.state.me || !S.canClock()) return;
  if ((S.state.ready & 1535) !== 1535) { app.innerHTML = `<div class="splash">dreem Clock<br><small>Loading…</small></div>`; return; }
  if (!U.farmId && S.state.farms.length === 1) U.farmId = S.state.farms[0].id;
  ensureDay();
  const tabs = [["team", "👥", "Team"], ["roll", "✅", "Roll call"], ["close", "🌙", "Close day"]].concat(S.isOffice() ? [["office", "🏢", "Office"]] : []);
  const pending = U.day.events.filter(e => e.pending).length;
  const net = navigator.onLine ? (pending ? `<span class="sync wait">⏳ ${pending} to send</span>` : `<span class="sync ok">● Synced</span>`) : `<span class="sync off">✈ Offline${pending ? " · " + pending + " waiting" : ""}</span>`;
  const body = U.view === "office" ? officeHtml() : !U.teamKey || !S.state.teams.some(t => S.teamKey(t) === U.teamKey) ? pickTeamHtml()
    : U.view === "roll" ? rollHtml() : U.view === "close" ? closeHtml() : teamHtml();
  app.innerHTML = `<header><div><b>dreem Clock</b> <small>${esc(teamLabel())}</small></div><div>${net}<button class="icon" id="menu">☰</button></div></header>
    <main>${body}</main>
    <nav>${tabs.map(([k, i, l]) => `<button data-tab="${k}" class="${U.view === k ? "on" : ""}"><span>${i}</span>${l}</button>`).join("")}</nav>
    ${U.sheet ? `<div class="veil"></div><div class="sheet">${U.sheet.html()}</div>` : ""}`;
  document.querySelectorAll("[data-tab]").forEach(b => b.onclick = () => { U.view = b.dataset.tab; U.sheet = null; if (U.view !== "team") { stopScan(); } render(); });
  $("#menu").onclick = menu;
  if (U.view === "office") wireOffice(); else if (!U.teamKey) wirePickTeam(); else if (U.view === "roll") wireRoll(); else if (U.view === "close") wireClose(); else wireTeam();
  if (U.sheet) { $(".veil").onclick = closeSheet; U.sheet.wire(); }
}
const teamLabel = () => [S.state.farms.find(f => f.id === U.farmId)?.name, S.teamName(U.teamKey), U.date !== S.today() ? U.date : ""].filter(Boolean).join(" · ");
function sheet(html, wire, live = false) { U.sheet = { html, wire, live }; render(); }
function closeSheet() { U.sheet = null; render(); }

function menu() {
  sheet(() => `<h3>${esc(S.state.me.name)}</h3>
    <button class="row" id="m-team">Change farm or team</button>
    <label class="row">Day <input type="date" id="m-date" value="${U.date}" max="${S.today()}"></label>
    <button class="row" id="m-up">⟳ Update the app</button>
    <button class="row" id="m-out">Sign out</button><p class="muted small">dreem Clock ${VERSION}</p>`, () => {
    $("#m-team").onclick = () => { U.teamKey = ""; LS.set("team", ""); U.view = "team"; closeSheet(); };
    $("#m-date").onchange = e => { U.date = e.target.value || S.today(); closeSheet(); };
    $("#m-up").onclick = async () => { const r = await navigator.serviceWorker?.getRegistration(); await r?.update(); location.reload(); };
    $("#m-out").onclick = () => { U.sheet = null; S.signOutNow(); };
  });
}

// ---------- pick farm and team ----------
function pickTeamHtml() {
  const teams = S.state.teams.filter(t => t.farmId === U.farmId);
  return `<div class="pad"><h2>Which team are you clocking?</h2>
    ${S.state.farms.length > 1 ? `<label>Farm <select id="farm"><option value="">Pick a farm</option>${S.state.farms.map(f => `<option value="${f.id}" ${f.id === U.farmId ? "selected" : ""}>${esc(f.name)}</option>`).join("")}</select></label>` : ""}
    ${!S.state.farms.length ? `<p class="muted">No farms are set up yet. The Planner setup in dreem Chat creates the farm, teams and blocks.</p>` : ""}
    <div class="list">${teams.map(t => `<button class="row big-row" data-team="${S.teamKey(t)}"><b>${esc(t.name)}</b><small>${esc(t.section || "")} ${S.rosterOf(S.teamKey(t)).length} workers</small></button>`).join("") || (U.farmId ? `<p class="muted">This farm has no teams yet.</p>` : "")}</div></div>`;
}
function wirePickTeam() {
  $("#farm") && ($("#farm").onchange = e => { U.farmId = e.target.value; LS.set("farm", U.farmId); render(); });
  document.querySelectorAll("[data-team]").forEach(b => b.onclick = () => { U.teamKey = b.dataset.team; LS.set("team", U.teamKey); LS.set("farm", U.farmId); U.view = "team"; render(); });
}

// ---------- team screen (the supervisor's main screen) ----------
function teamState() {
  const ev = U.day.events, ids = [...new Set([...ev.filter(e => e.workerId).map(e => e.workerId), ...S.rosterOf(U.teamKey).map(w => w.id)])];
  const st = nowStatus(ids, ev);
  const inNow = ids.filter(id => st[id]?.teamId === U.teamKey);
  const roster = S.rosterOf(U.teamKey).map(w => w.id).filter(id => !inNow.includes(id));
  const elsewhere = roster.filter(id => st[id]);
  const notIn = roster.filter(id => !st[id]);
  const pos = teamNow(U.teamKey, ev);
  // Workers who left this team for another one today (the old supervisor is told).
  const moved = [];
  ids.forEach(id => { buildDay([id], ev)[0].transfers.filter(t => t.from === U.teamKey).forEach(t => moved.push({ ...t })); });
  return { st, inNow, notIn, elsewhere, pos, moved: moved.sort((a, b) => b.at - a.at) };
}
const wname = id => S.worker(id)?.name || "Unknown worker";
const R = n => "R" + Number(n || 0).toFixed(2);
const unitWord = (u, n) => n === 1 ? u : (u.endsWith("s") ? u : u + "s");
// Units each worker handed in today, per unit: {workerId: {bin: 6}}
function countsToday(events = U.day.events) {
  const voided = new Set(events.filter(e => e.kind === "void").map(e => e.ref)), c = {};
  events.forEach(e => { if (e.kind === "piece" && !voided.has(e.id)) { const w = c[e.workerId] ||= {}; w[e.unit] = (w[e.unit] || 0) + (Number(e.qty) || 0); } });
  return c;
}
const countText = m => m ? Object.entries(m).map(([u, n]) => `${n} ${unitWord(u, n)}`).join(", ") : "";

function teamHtml() {
  const T = teamState(), past = U.date !== S.today(), counts = countsToday();
  const posLine = T.pos ? `${posText(T.pos)} <small>since ${hhmm(T.pos.at)}</small>` : "Not started – scan the block tag or pick the block";
  const nfc = nfcSupported();
  return `<div class="pad">
    ${past ? `<p class="warn">You are looking at ${U.date}. Scans here are booked on that day.</p>` : ""}
    <div class="pos ${T.pos?.act === TRAVEL ? "travel" : ""}"><div>${posLine}</div>
      <div class="btns"><button id="setpos">${T.pos ? "Move team" : "Set block & activity"}</button>${T.pos && T.pos.act !== TRAVEL ? `<button id="travel" class="ghost">End block · travel</button>` : ""}</div></div>
    <div class="scanbar">
      <div class="seg"><button data-mode="in" class="${U.mode === "in" ? "on" : ""}">Clock IN</button><button data-mode="out" class="${U.mode === "out" ? "on out" : ""}">Clock OUT</button><button data-mode="count" class="${U.mode === "count" ? "on cmode" : ""}">Count</button></div>
      ${U.mode === "count" ? `<div class="chips unitbar">${S.settings().units.map(u => `<button class="chip ${U.unit === u ? "on" : ""}" data-unit="${esc(u)}">+1 ${esc(u)}</button>`).join("")}</div><p class="muted small">Each card tap adds 1 ${esc(U.unit)} for that worker, on the block and activity they are working.</p>` : ""}
      <button id="scan" class="big ${scanning() ? "live" : ""}">${scanning() ? "📶 Scanning… tap cards on the phone" : nfc ? "📶 Start scanning cards" : "📶 NFC not available on this device"}</button>
    </div>
    ${T.moved.length ? `<div class="note">${T.moved.slice(0, 5).map(m => `↪ ${esc(wname(m.workerId))} moved to ${esc(S.teamName(m.to))} at ${hhmm(m.at)}`).join("<br>")}</div>` : ""}
    <h3>In now <span class="count">${T.inNow.length}</span></h3>
    <div class="list">${T.inNow.map(id => { const s = T.st[id]; const same = T.pos && s.block === T.pos.block && s.act === T.pos.act;
      return `<button class="row" data-w="${id}"><b>${esc(wname(id))}</b><small>${counts[id] ? `<span class="cnt">${esc(countText(counts[id]))}</span> ` : ""}${same ? "" : esc(posText(s)) + " · "}in since ${hhmm(s.since)}</small></button>`; }).join("") || `<p class="muted">Nobody clocked in yet.</p>`}</div>
    <h3>Not in yet <span class="count">${T.notIn.length}</span></h3>
    <div class="list">${T.notIn.map(id => `<button class="row dim" data-w="${id}"><b>${esc(wname(id))}</b><small>${esc(S.worker(id)?.no || "")}</small></button>`).join("") || `<p class="muted">Everyone on the team list is in.</p>`}</div>
    ${T.elsewhere.length ? `<h3>Working in another team <span class="count">${T.elsewhere.length}</span></h3><div class="list">${T.elsewhere.map(id => `<button class="row dim" data-w="${id}"><b>${esc(wname(id))}</b><small>${esc(S.teamName(T.st[id].teamId))}</small></button>`).join("")}</div>` : ""}
    <div class="btns wide"><button id="addw" class="ghost">＋ Clock in someone not on the list</button>${T.inNow.length ? `<button id="allout" class="ghost">Clock everyone out</button>` : ""}</div></div>`;
}

function wireTeam() {
  document.querySelectorAll("[data-mode]").forEach(b => b.onclick = () => { U.mode = b.dataset.mode; render(); });
  document.querySelectorAll("[data-unit]").forEach(b => b.onclick = () => { U.unit = b.dataset.unit; LS.set("unit", U.unit); render(); });
  $("#scan").onclick = toggleScan;
  $("#setpos").onclick = () => posSheet();
  $("#travel") && ($("#travel").onclick = () => { S.addEvent({ kind: "team", farmId: U.farmId, date: U.date, teamId: U.teamKey, act: TRAVEL, at: atFor() }); toast("Travel started. Scan the next block tag when you get there."); });
  document.querySelectorAll("[data-w]").forEach(b => b.onclick = () => workerSheet(b.dataset.w));
  $("#addw").onclick = () => pickWorkerSheet("Clock in by name", id => clockIn(id, true));
  $("#allout") && ($("#allout").onclick = () => allOutSheet());
}
// Scans on a past day are booked at noon unless a time is typed; today's scans use the real time.
const atFor = () => U.date === S.today() ? Date.now() : timeOf("12:00");

async function toggleScan() {
  if (scanning()) { stopScan(); render(); return; }
  try { await startScan(onTag, msg => { beep(false); toast(msg, false); }); toast("Ready. Tap a card or block tag on the back of the phone."); render(); }
  catch (e) { toast(e.name === "NotAllowedError" ? "Allow NFC for dreem Clock in Chrome, then try again." : e.message, false); }
}

// Test hook (emulator only): window.__tag("serial") acts like a card tap.
if (S.EMU) window.__tag = s => onTag(s);
function onTag(serial) {
  serial = normSerial(serial);
  const tag = S.state.tags[serial];
  if (tag) {
    if (tag.farmId !== U.farmId) { beep(false); return toast("That block tag belongs to another farm.", false); }
    beep(true); return posSheet(tag.block);
  }
  const wid = S.state.cards[serial];
  if (!wid) { beep(false); return unknownCardSheet(serial); }
  const w = S.worker(wid);
  if (!w || w.active === false) { beep(false); return toast(`${w?.name || "This worker"} is not active. Ask the office.`, false); }
  if (U.mode === "in") clockIn(wid, false); else if (U.mode === "out") clockOut(wid, false); else addCount(wid, 1, false);
}

function clockIn(wid, manual, note = "") {
  const st = nowStatus([wid], U.day.events)[wid];
  if (st?.teamId === U.teamKey) { beep(true); return toast(`${wname(wid)} is already in.`); }
  const pos = teamNow(U.teamKey, U.day.events);
  S.addEvent({ kind: "in", farmId: U.farmId, date: U.date, teamId: U.teamKey, workerId: wid, at: atFor(), manual, note });
  beep(true);
  toast(`✔ ${wname(wid)} IN${st ? ` (moved from ${S.teamName(st.teamId)})` : ""}${pos ? "" : " – now set the block and activity"}`);
}
// Piece work: units on the block and activity the worker is on now (or the team's, if not clocked in).
function addCount(wid, qty, manual, note = "", unit = U.unit) {
  const st = nowStatus([wid], U.day.events)[wid], pos = st || teamNow(U.teamKey, U.day.events);
  if (!pos || !pos.act || pos.act === TRAVEL) { beep(false); return toast("Set the block and activity first.", false); }
  S.addEvent({ kind: "piece", farmId: U.farmId, date: U.date, workerId: wid, teamId: st?.teamId || U.teamKey, block: pos.block, act: pos.act, unit, qty, at: atFor(), manual, note });
  const n = (countsToday()[wid]?.[unit] || 0) + qty;
  beep(true); toast(`✔ ${wname(wid)} +${qty} ${unit} · ${n} today${st ? "" : " (not clocked in!)"}`, !!st);
}
function clockOut(wid, manual, at, note = "") {
  const st = nowStatus([wid], U.day.events)[wid];
  if (!st) { beep(false); return toast(`${wname(wid)} is not clocked in.`, false); }
  S.addEvent({ kind: "out", farmId: U.farmId, date: U.date, workerId: wid, teamId: st.teamId, at: at || atFor(), manual, note });
  beep(true); toast(`✔ ${wname(wid)} OUT`);
}

// Block + activity for the whole team (also used after scanning a block tag).
function posSheet(block = "") {
  const cur = teamNow(U.teamKey, U.day.events);
  const recent = LS.get("acts", []);
  let act = cur && cur.act !== TRAVEL ? cur.act : "", q = "";
  const blocks = S.farmBlocks(U.farmId);
  sheet(() => {
    const list = S.state.acts.filter(a => !q || (a.label + " " + a.code + " " + (a.group || "")).toLowerCase().includes(q.toLowerCase()));
    const top = recent.map(id => S.state.acts.find(a => a.id === id)).filter(Boolean);
    return `<h3>${cur ? "Move the team" : "Where is the team working?"}</h3>
    <label>Block <select id="p-block"><option value="">Pick the block</option>${blocks.map(b => `<option value="${esc(b.code)}" ${b.code === (block || (cur?.act !== TRAVEL ? cur?.block : "")) ? "selected" : ""}>${esc(b.code)}${b.cultivar ? " · " + esc(b.cultivar) : ""}</option>`).join("")}</select></label>
    ${block ? `<p class="ok small">✔ Block tag scanned: ${esc(block)}</p>` : ""}
    <p class="lbl">Activity ${act ? `<b>${esc(S.actName(act))}</b>` : ""}</p>
    ${top.length ? `<div class="chips">${top.map(a => `<button class="chip ${a.id === act ? "on" : ""}" data-act="${a.id}">${esc(a.label)}</button>`).join("")}</div>` : ""}
    <input id="p-q" placeholder="Search activities" value="${esc(q)}">
    <div class="list short">${list.slice(0, 40).map(a => `<button class="row ${a.id === act ? "on" : ""}" data-act="${a.id}"><b>${esc(a.label)}</b><small>${esc(a.code || "")} ${esc(a.group || "")}</small></button>`).join("")}</div>
    <div class="btns"><button id="p-ok" class="big">Save – team works here from ${hhmm(atFor())}</button><button id="p-x" class="ghost">Cancel</button></div>`;
  }, () => {
    $("#p-q").oninput = e => { q = e.target.value; const pos = e.target.selectionStart; render(); $("#p-q").focus(); $("#p-q").setSelectionRange(pos, pos); };
    document.querySelectorAll("[data-act]").forEach(b => b.onclick = () => { act = b.dataset.act; block = $("#p-block").value || block; render(); });
    $("#p-block").onchange = e => { block = e.target.value; };
    $("#p-x").onclick = closeSheet;
    $("#p-ok").onclick = () => {
      const b = $("#p-block").value;
      if (!b) return toast("Pick the block, or scan its tag.", false);
      if (!act) return toast("Pick the activity.", false);
      S.addEvent({ kind: "team", farmId: U.farmId, date: U.date, teamId: U.teamKey, block: b, act, at: atFor() });
      LS.set("acts", [act, ...recent.filter(x => x !== act)].slice(0, 6));
      U.sheet = null; toast(`Team now on block ${b} · ${S.actName(act)}`); render();
    };
  });
}

function workerSheet(wid) {
  const w = S.worker(wid), st = nowStatus([wid], U.day.events)[wid];
  const mine = U.day.events.filter(e => e.workerId === wid && ["in", "out", "move", "piece"].includes(e.kind) && !U.day.events.some(v => v.kind === "void" && v.ref === e.id)).sort((a, b) => b.at - a.at);
  const cnt = countsToday()[wid];
  sheet(() => `<h3>${esc(w?.name || "Worker")}</h3><p class="muted small">${esc(w?.no || "")} ${st ? "· " + esc(posText(st)) + " since " + hhmm(st.since) : "· not clocked in"}</p>
    ${st?.teamId === U.teamKey ? `<label>Clock out at <input type="time" id="w-t" value="${nowHM()}"></label><button id="w-out" class="big out">Clock out</button>
      <button id="w-move" class="row">Move ${esc(w?.name?.split(" ")[0] || "")} alone to another block or activity</button>
      <p class="lbl">Piece work today: ${cnt ? esc(countText(cnt)) : "none"}</p>
      <div class="btns"><input id="w-qty" type="number" min="1" max="500" value="1" style="max-width:90px"><select id="w-unit">${S.settings().units.map(u => `<option ${u === U.unit ? "selected" : ""}>${esc(u)}</option>`).join("")}</select></div>
      <input id="w-cnote" placeholder="Reason for typing a count (e.g. card lost)"><button id="w-count" class="row">＋ Add count by hand</button>`
      : `<label>Reason (no card, forgot card…) <input id="w-note" placeholder="Why by name?"></label><button id="w-in" class="big">Clock in to ${esc(S.teamName(U.teamKey))}</button>`}
    ${mine.length ? `<p class="lbl">Today's scans</p><div class="list">${mine.slice(0, 8).map(e => `<div class="row flat"><span>${hhmm(e.at)} ${e.kind === "piece" ? `+${e.qty} ${esc(e.unit)}` : e.kind.toUpperCase()}${e.manual ? " ✍" : ""} <small>${esc(S.teamName(e.teamId))} ${esc(e.byName)}</small></span>${e.by === S.state.user.uid || S.isOffice() ? `<button class="mini" data-void="${e.id}">Undo</button>` : ""}</div>`).join("")}</div>` : ""}
    <button id="w-x" class="ghost">Close</button>`, () => {
    $("#w-x").onclick = closeSheet;
    $("#w-out") && ($("#w-out").onclick = () => { const t = $("#w-t").value, at = t ? timeOf(t) : atFor(), manual = !!t && Math.abs(at - Date.now()) > 120000; U.sheet = null; clockOut(wid, manual, at, manual ? "Time typed by supervisor" : ""); render(); });
    $("#w-in") && ($("#w-in").onclick = () => { const note = $("#w-note").value.trim(); if (!note) return toast("Type why you clock in by name.", false); U.sheet = null; clockIn(wid, true, note); render(); });
    $("#w-move") && ($("#w-move").onclick = () => moveOneSheet(wid));
    $("#w-count") && ($("#w-count").onclick = () => { const n = $("#w-cnote").value.trim(), q = Math.round(+$("#w-qty").value); if (!n) return toast("Type why you add the count by hand.", false); if (!(q >= 1 && q <= 500)) return toast("Type a count from 1 to 500.", false); U.sheet = null; addCount(wid, q, true, n, $("#w-unit").value); render(); });
    document.querySelectorAll("[data-void]").forEach(b => b.onclick = () => { const reason = prompt("Why undo this scan?"); if (!reason) return; S.addEvent({ kind: "void", farmId: U.farmId, date: U.date, ref: b.dataset.void, note: reason, manual: true }); toast("Scan undone."); closeSheet(); });
  });
}
function moveOneSheet(wid) {
  let act = "";
  sheet(() => `<h3>Move ${esc(wname(wid))}</h3><label>Block <select id="o-b"><option value="">Pick</option>${S.farmBlocks(U.farmId).map(b => `<option>${esc(b.code)}</option>`).join("")}</select></label>
    <label>Activity <select id="o-a"><option value="">Pick</option>${S.state.acts.map(a => `<option value="${a.id}">${esc(a.label)}</option>`).join("")}</select></label>
    <button id="o-ok" class="big">Move from ${nowHM()}</button><button id="o-x" class="ghost">Cancel</button>`, () => {
    $("#o-x").onclick = closeSheet;
    $("#o-ok").onclick = () => { const b = $("#o-b").value; act = $("#o-a").value; if (!b || !act) return toast("Pick block and activity.", false); S.addEvent({ kind: "move", farmId: U.farmId, date: U.date, workerId: wid, teamId: U.teamKey, block: b, act, at: atFor() }); U.sheet = null; toast(`${wname(wid)} moved to ${b}.`); render(); };
  });
}
function allOutSheet() {
  sheet(() => `<h3>Clock everyone out</h3><p>Everyone still in ${esc(S.teamName(U.teamKey))} is clocked out at this time.</p><label>Time <input type="time" id="a-t" value="${nowHM()}"></label>
    <button id="a-ok" class="big out">Clock all out</button><button id="a-x" class="ghost">Cancel</button>`, () => {
    $("#a-x").onclick = closeSheet;
    $("#a-ok").onclick = () => { const at = timeOf($("#a-t").value || nowHM()); const T = teamState(); T.inNow.forEach(id => S.addEvent({ kind: "out", farmId: U.farmId, date: U.date, workerId: id, teamId: U.teamKey, at, manual: Math.abs(at - Date.now()) > 120000, note: "Whole team clocked out" })); U.sheet = null; toast(`${T.inNow.length} clocked out.`); render(); };
  });
}
function pickWorkerSheet(title, done, filter = () => true) {
  let q = "";
  sheet(() => { const l = S.state.workers.filter(w => w.active !== false && filter(w) && (!q || (w.name + " " + w.no).toLowerCase().includes(q.toLowerCase())));
    return `<h3>${esc(title)}</h3><input id="k-q" placeholder="Search name or number" value="${esc(q)}">
    ${title.startsWith("Clock in") ? `<input id="k-note" placeholder="Reason (no card, forgot card…)">` : ""}
    <div class="list short">${l.slice(0, 50).map(w => `<button class="row" data-k="${w.id}"><b>${esc(w.name)}</b><small>${esc(w.no || "")} ${esc(S.teamName(w.teamId))}</small></button>`).join("") || `<p class="muted">No match.</p>`}</div>
    <button id="k-new" class="ghost">＋ New worker (photo of ID)</button><button id="k-x" class="ghost">Cancel</button>`; }, () => {
    $("#k-q").oninput = e => { q = e.target.value; const note = $("#k-note")?.value; render(); $("#k-q").focus(); if (note) $("#k-note").value = note; };
    $("#k-x").onclick = closeSheet;
    $("#k-new").onclick = () => workerForm({ teamId: U.teamKey, farmId: U.farmId });
    document.querySelectorAll("[data-k]").forEach(b => b.onclick = () => {
      const note = $("#k-note")?.value.trim();
      if ($("#k-note") && !note) return toast("Type why you clock in by name.", false);
      U.sheet = null; done(b.dataset.k, note); render();
    });
  });
}
function unknownCardSheet(serial) {
  sheet(() => `<h3>New card</h3><p>This card isn't linked to anyone yet.</p><p class="muted small">Card ${esc(serial)}</p>
    <button id="u-link" class="big">Give this card to a worker</button><button id="u-new" class="row">＋ New worker (photo of ID)</button><button id="u-x" class="ghost">Cancel</button>`, () => {
    $("#u-x").onclick = closeSheet;
    $("#u-new").onclick = () => workerForm({ teamId: U.teamKey, farmId: U.farmId, cardId: serial });
    $("#u-link").onclick = () => pickWorkerSheet("Who gets this card?", async id => {
      const w = S.worker(id);
      if (w?.cardId && !confirm(`${w.name} already has a card. The old card stops working. Carry on?`)) return;
      await S.linkCard(serial, id).catch(e => toast(e.message, false)); toast(`Card linked to ${w?.name}.`);
    });
  });
}

// ---------- new / edit worker, with a photo of the ID ----------
function workerForm(w = {}) {
  let photo = "", f = { payType: "hourly", ...w };
  const teams = S.state.teams;
  sheet(() => `<h3>${f.id ? "Edit worker" : "New worker"}</h3>
    <label class="photo">${photo ? `<img src="${photo}" alt="ID">` : f.hasIdPhoto ? "📷 ID photo on file – tap to replace" : "📷 Take a photo of the ID book or card"}<input type="file" accept="image/*" capture="environment" id="f-ph" hidden></label>
    <label>ID number <input id="f-id" inputmode="numeric" maxlength="13" value="${esc(f.idNumber || "")}"></label><p class="small" id="f-idok"></p>
    <label>Full name <input id="f-name" value="${esc(f.name || "")}" autocapitalize="words"></label>
    <label>Worker number <input id="f-no" value="${esc(f.no || "")}"></label>
    <label>Team <select id="f-team"><option value="">No team</option>${teams.map(t => `<option value="${S.teamKey(t)}" ${S.teamKey(t) === f.teamId ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>
    <label>Pay <select id="f-pay">${[["hourly", "Hourly"], ["piece", "Piece work"], ["both", "Hourly and piece"]].map(([k, l]) => `<option value="${k}" ${f.payType === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    <label>Cell number <input id="f-ph2" inputmode="tel" value="${esc(f.phone || "")}"></label>
    ${f.id ? `<label class="check"><input type="checkbox" id="f-act" ${f.active !== false ? "checked" : ""}> Active</label>` : ""}
    ${f.cardId ? `<p class="small ok">✔ Card ${esc(f.cardId)}</p>` : `<p class="small muted">Link a card afterwards by scanning it on the team screen.</p>`}
    <div class="btns"><button id="f-ok" class="big">Save worker</button><button id="f-x" class="ghost">Cancel</button></div>`, () => {
    const keep = () => Object.assign(f, { idNumber: $("#f-id").value, name: $("#f-name").value, no: $("#f-no").value, teamId: $("#f-team").value, payType: $("#f-pay").value, phone: $("#f-ph2").value, active: $("#f-act") ? $("#f-act").checked : true });
    const check = () => { const v = $("#f-id").value.replace(/\D/g, ""); if (!v) { $("#f-idok").textContent = ""; return null; } const p = parseSaId(v); $("#f-idok").className = "small " + (p.ok ? "ok" : "err"); $("#f-idok").textContent = p.ok ? `✔ Born ${p.dob} · ${p.sex === "M" ? "male" : "female"}${p.citizen ? "" : " · permanent resident"}` : p.why; return p; };
    check(); $("#f-id").oninput = check;
    $("#f-ph").onchange = async e => { const file = e.target.files[0]; if (!file) return; keep(); try { photo = await S.shrinkPhoto(file); } catch (er) { toast("Couldn't read that photo.", false); } render(); };
    $("#f-x").onclick = closeSheet;
    $("#f-ok").onclick = async () => {
      keep(); const p = check();
      if (f.idNumber && p && !p.ok && !confirm(p.why + " Save anyway?")) return;
      if (!f.id && !photo && !confirm("No ID photo yet. Save without it?")) return;
      try {
        const id = await S.saveWorker({ ...f, dob: p?.ok ? p.dob : f.dob, sex: p?.ok ? p.sex : f.sex, farmId: f.farmId || U.farmId }, photo);
        if (f.cardId && !w.id && f.cardId !== S.worker(id)?.cardId) await S.linkCard(f.cardId, id);
        U.sheet = null; toast(`${f.name} saved.`); render();
      } catch (e) { toast(e.message, false); }
    };
  });
}

// ---------- roll call ----------
const ROLL = [["present", "Present", "P"], ["late", "Late", "L"], ["absent", "Absent", "A"], ["sick", "Sick", "S"], ["leave", "Leave", "Lv"]];
let rollDraft = null;
function rollHtml() {
  const T = teamState(), day = U.day.days[U.teamKey] || {};
  const ids = [...new Set([...S.rosterOf(U.teamKey).map(w => w.id), ...T.inNow])].sort((a, b) => wname(a).localeCompare(wname(b)));
  rollDraft ||= { key: U.teamKey + U.date, roll: { ...(day.roll || {}) } };
  if (rollDraft.key !== U.teamKey + U.date) rollDraft = { key: U.teamKey + U.date, roll: { ...(day.roll || {}) } };
  ids.forEach(id => { if (!rollDraft.roll[id] && T.inNow.includes(id)) rollDraft.roll[id] = "present"; });
  const counts = ROLL.map(([k, l]) => `${l} ${ids.filter(id => rollDraft.roll[id] === k).length}`).join(" · ");
  const bad = ids.filter(id => T.inNow.includes(id) && ["absent", "sick", "leave"].includes(rollDraft.roll[id]));
  return `<div class="pad"><h2>Roll call ${day.rollAt ? `<small class="ok">saved by ${esc(day.rollName || "")}</small>` : ""}</h2>
    <p class="muted small">Scanned-in workers are ticked already. Check everyone, then save. ${counts} · not marked ${ids.filter(id => !rollDraft.roll[id]).length}</p>
    ${bad.length ? `<p class="warn">Scanned in but marked away: ${bad.map(wname).map(esc).join(", ")}</p>` : ""}
    <div class="list">${ids.map(id => `<div class="roll"><span>${esc(wname(id))}${T.inNow.includes(id) ? " <small class='ok'>● in</small>" : ""}</span><span class="rb">${ROLL.map(([k, l, s]) => `<button class="${rollDraft.roll[id] === k ? "on " + k : ""}" data-r="${id}|${k}" title="${l}">${s}</button>`).join("")}</span></div>`).join("") || `<p class="muted">No workers on this team yet.</p>`}</div>
    <button id="r-save" class="big">Save roll call (${ids.length} people)</button></div>`;
}
function wireRoll() {
  document.querySelectorAll("[data-r]").forEach(b => b.onclick = () => { const [id, k] = b.dataset.r.split("|"); rollDraft.roll[id] = rollDraft.roll[id] === k ? "" : k; render(); });
  $("#r-save").onclick = () => { const r = Object.fromEntries(Object.entries(rollDraft.roll).filter(([, v]) => v)); S.saveRoll(U.farmId, U.date, U.teamKey, r).catch(e => toast(e.message, false)); toast("Roll call saved."); };
}

// ---------- close the day ----------
function dayRows(teamKey, events = U.day.events, roll = U.day.days[teamKey]?.roll || {}) {
  const ids = [...new Set([...events.filter(e => e.workerId && (e.teamId === teamKey || e.kind === "piece" && e.teamId === teamKey)).map(e => e.workerId), ...S.rosterOf(teamKey).map(w => w.id).filter(id => roll[id]), ...Object.keys(roll)])];
  const date = events.find(e => e.date)?.date || U.date;
  return buildDay(ids, events, S.settings(), roll, S.state.rates, date).filter(r => r.segs.some(s => s.teamId === teamKey) || Object.values(r.pieces).some(p => p.teamId === teamKey) || (!r.scanned && roll[r.workerId]))
    // A worker still working in ANOTHER team is that team's business: no "no clock-out" here, and this team never clocks them out.
    .map(r => ({ ...r, issues: r.issues.filter(i => (i.code !== "noOut" || r.segs.some(s => s.to == null && s.teamId === teamKey)) && (i.code !== "noAct" || r.segs.some(s => !s.act && s.teamId === teamKey))) }));
}
function closeHtml() {
  const rows = dayRows(U.teamKey), day = U.day.days[U.teamKey] || {};
  const issues = rows.filter(r => r.issues.length), set = S.settings();
  const status = day.status === "approved" ? `<span class="ok">Approved by ${esc(day.approvedName || "")}</span>` : day.status === "closed" ? `<span class="ok">Closed by ${esc(day.closedName || "")}</span>` : "Open";
  return `<div class="pad"><h2>Close the day <small>${status}</small></h2>
    <p class="muted small">${rows.length} people · ${issues.length} to check · gaps up to ${set.gapMax} min are booked as ${set.gapRule === "travel" ? "travel" : set.gapRule === "next" ? "the next block" : set.gapRule === "prev" ? "the block before" : "half each"}.</p>
    ${!day.rollAt ? `<p class="warn">Roll call is not saved yet.</p>` : ""}
    ${issues.length ? `<h3>To check</h3><div class="list">${issues.map(r => `<div class="card bad"><b>${esc(wname(r.workerId))}</b> <small>${fmtMins(r.total)}</small>${r.issues.map(i => `<div class="issue">⚠ ${esc(i.text)} ${fixBtn(r, i)}</div>`).join("")}</div>`).join("")}</div>
      ${issues.some(r => r.issues.some(i => i.code === "noOut")) ? `<label>Clock out everyone without a clock-out at <input type="time" id="c-t" value="${nowHM()}"></label><button id="c-allout" class="ghost">Apply to all</button>` : ""}` : `<p class="ok">✔ Every day adds up.</p>`}
    ${rows.some(r => r.pieceUnits) ? `<p class="small">Piece work: ${rows.reduce((a, r) => a + r.pieceUnits, 0)} units · ${R(rows.reduce((a, r) => a + r.pieceAmount, 0))}${rows.some(r => r.topUp) ? ` · <span class="err">${rows.filter(r => r.topUp).length} below minimum wage (payroll tops up)</span>` : ""}</p>` : ""}
    <h3>Everyone</h3><div class="list">${rows.map(r => `<details class="card"><summary><b>${esc(wname(r.workerId))}</b> <span>${fmtMins(r.total)}${r.travel ? ` <small>(travel ${fmtMins(r.travel)})</small>` : ""}${r.pieceUnits ? ` <small>· ${esc(countText(Object.values(r.pieces).reduce((m, p) => (m[p.unit] = (m[p.unit] || 0) + p.qty, m), {})))} · ${R(r.pieceAmount)}</small>` : ""}</span></summary>
      ${Object.values(r.pieces).map(p => `<div class="seg-row">${p.qty} ${esc(unitWord(p.unit, p.qty))} · block ${esc(p.block || "–")} · ${esc(S.actName(p.act))} · ${p.rate == null ? `<span class="err">no rate</span>` : `${R(p.rate)} = ${R(p.amount)}`}</div>`).join("")}
      ${r.topUp ? `<div class="seg-row err">Below minimum wage: ${fmtMins(r.total)} h × ${R(S.settings().minWage)} = ${R(r.minPay)}. Top-up ${R(r.topUp)} by payroll.</div>` : ""}
      ${r.segs.map(s => `<div class="seg-row">${hhmm(s.from)}–${s.to ? hhmm(s.to) : "…"} · ${esc(posText(s))}${s.teamId !== U.teamKey ? ` <small>${esc(S.teamName(s.teamId))}</small>` : ""}${s.gapFill ? " <small>(gap rule)</small>" : ""}</div>`).join("") || `<div class="muted small">No scans. Roll call: ${esc(r.roll || "–")}</div>`}</details>`).join("")}</div>
    ${day.status === "approved" ? "" : `<button id="c-close" class="big">${day.status === "closed" ? "Close again (after changes)" : "Close the day"}</button>`}
    ${S.isOffice() && day.status === "closed" ? `<button id="c-appr" class="big ok">Approve for payroll</button>` : ""}</div>`;
}
const fixBtn = (r, i) => i.code === "noOut" ? `<button class="mini" data-fix="out|${r.workerId}">Clock out…</button>` : i.code === "gap" ? `<button class="mini" data-fix="gap|${r.workerId}|${i.from}|${i.to}">Book gap…</button>` : "";
function wireClose() {
  document.querySelectorAll("[data-fix]").forEach(b => b.onclick = () => {
    const [k, wid, from, to] = b.dataset.fix.split("|");
    if (k === "out") sheet(() => `<h3>Clock out ${esc(wname(wid))}</h3><label>Time <input type="time" id="x-t" value="${nowHM()}"></label><label>Reason <input id="x-n" placeholder="e.g. forgot to scan out"></label><button id="x-ok" class="big">Save</button><button id="x-x" class="ghost">Cancel</button>`, () => {
      $("#x-x").onclick = closeSheet;
      $("#x-ok").onclick = () => { const n = $("#x-n").value.trim(); if (!n) return toast("Type a reason.", false); const st = nowStatus([wid], U.day.events)[wid]; S.addEvent({ kind: "out", farmId: U.farmId, date: U.date, workerId: wid, teamId: st?.teamId || U.teamKey, at: timeOf($("#x-t").value), manual: true, note: n }); closeSheet(); };
    });
    if (k === "gap") sheet(() => `<h3>Gap ${hhmm(+from)}–${hhmm(+to)} for ${esc(wname(wid))}</h3><p class="muted small">Longer than the gap limit, so a person decides.</p>
      <button class="row" data-g="travel">Book as travel</button><button class="row" data-g="work">Book as work (no break)</button><button class="row" data-g="none">Not paid (left the farm)</button><label>Reason <input id="g-n"></label><button id="g-x" class="ghost">Cancel</button>`, () => {
      $("#g-x").onclick = closeSheet;
      document.querySelectorAll("[data-g]").forEach(b2 => b2.onclick = () => {
        const n = $("#g-n").value.trim(); if (!n) return toast("Type a reason.", false);
        const g = b2.dataset.g, ev = U.day.events.filter(e => e.workerId === wid && e.kind === "out" && e.at === +from);
        if (g === "none") { S.addEvent({ kind: "gapok", farmId: U.farmId, date: U.date, workerId: wid, teamId: U.teamKey, at: +from, manual: true, note: "Gap not paid: " + n }); }
        else { ev.forEach(e => S.addEvent({ kind: "void", farmId: U.farmId, date: U.date, ref: e.id, manual: true, note: "Gap booked: " + n }));
          if (g === "travel") S.addEvent({ kind: "move", farmId: U.farmId, date: U.date, workerId: wid, teamId: U.teamKey, act: TRAVEL, at: +from, manual: true, note: n }); }
        closeSheet();
      });
    });
  });
  $("#c-allout") && ($("#c-allout").onclick = () => { const at = timeOf($("#c-t").value); dayRows(U.teamKey).filter(r => r.issues.some(i => i.code === "noOut")).forEach(r => { const st = nowStatus([r.workerId], U.day.events)[r.workerId]; S.addEvent({ kind: "out", farmId: U.farmId, date: U.date, workerId: r.workerId, teamId: st?.teamId || U.teamKey, at, manual: true, note: "Clocked out at day end" }); }); toast("Done."); });
  $("#c-close") && ($("#c-close").onclick = () => {
    const rows = dayRows(U.teamKey), left = rows.filter(r => r.issues.length).length;
    if (left && !confirm(`${left} people still have something to check. Close anyway? The office will see them.`)) return;
    S.setDayStatus(U.farmId, U.date, U.teamKey, "closed", { people: rows.length, issues: left, minutes: rows.reduce((a, r) => a + r.total, 0) }); toast("Day closed. Thank you!");
  });
  $("#c-appr") && ($("#c-appr").onclick = () => { S.setDayStatus(U.farmId, U.date, U.teamKey, "approved"); toast("Approved."); });
}

// ---------- office ----------
function officeHtml() {
  const tabs = [["days", "Days"], ["export", "Export"], ["workers", "Workers"], ["rates", "Piece rates"], ["tags", "Block tags"], ["settings", "Settings"]].concat(S.isOwner() ? [["access", "Access"]] : []);
  const t = U.officeTab;
  return `<div class="pad"><div class="chips">${tabs.map(([k, l]) => `<button class="chip ${t === k ? "on" : ""}" data-ot="${k}">${l}</button>`).join("")}</div>
    ${t === "days" ? officeDays() : t === "export" ? officeExport() : t === "workers" ? officeWorkers() : t === "rates" ? officeRates() : t === "tags" ? officeTags() : t === "settings" ? officeSettings() : officeAccess()}</div>`;
}
function officeDays() {
  const teams = S.state.teams.filter(x => x.farmId === U.farmId);
  const ev = U.day.events;
  const list = teams.map(t => { const k = S.teamKey(t), d = U.day.days[k] || {}, rows = dayRows(k, ev, d.roll || {}); return { t, k, d, rows, issues: rows.filter(r => r.issues.length).length, mins: rows.reduce((a, r) => a + r.total, 0) }; }).filter(x => x.rows.length || x.d.status);
  return `<label>Day <input type="date" id="o-date" value="${U.date}" max="${S.today()}"></label><p class="muted small">Approve each team's day before payroll.</p>
    <div class="list">${list.map(x => `<div class="card ${x.issues ? "bad" : ""}"><b>${esc(x.t.name)}</b> <small>${x.rows.length} people · ${fmtMins(x.mins)} h${x.issues ? ` · ⚠ ${x.issues} to check` : ""}</small>
      <div class="small">${x.d.status === "approved" ? `<span class="ok">✔ Approved by ${esc(x.d.approvedName)}</span>` : x.d.status === "closed" ? `Closed by ${esc(x.d.closedName)}` : "Still open"}${x.d.rollAt ? " · roll call saved" : " · no roll call"}</div>
      <div class="btns"><button class="mini" data-open="${x.k}">Open</button>${x.d.status === "closed" ? `<button class="mini ok" data-appr="${x.k}">Approve</button>` : ""}</div></div>`).join("") || `<p class="muted">No clocking on this day yet.</p>`}</div>
    ${list.filter(x => x.d.status === "closed" && !x.issues).length > 1 ? `<button id="o-apprall" class="big">Approve all closed days without problems</button>` : ""}`;
}
function officeExport() {
  const from = LS.get("exFrom", S.today()), to = LS.get("exTo", S.today());
  return `<p>Hours per worker, day, block and activity, as a CSV file for SimplePay or Excel.</p>
    <label>From <input type="date" id="e-from" value="${from}"></label><label>To <input type="date" id="e-to" value="${to}"></label>
    <label class="check"><input type="checkbox" id="e-all"> Include days not approved yet</label><button id="e-go" class="big">Download CSV</button><p class="muted small" id="e-msg"></p>`;
}
function officeWorkers() {
  const q = U.q.toLowerCase(), l = S.state.workers.filter(w => !q || (w.name + " " + w.no + " " + w.idNumber).toLowerCase().includes(q));
  return `<div class="btns"><input id="w-q" placeholder="Search" value="${esc(U.q)}"><button id="w-new">＋ New worker</button></div>
    <p class="muted small">${S.state.workers.filter(w => w.active !== false).length} active · ${S.state.workers.filter(w => w.active !== false && !w.cardId).length} without a card</p>
    <div class="list">${l.slice(0, 200).map(w => `<button class="row ${w.active === false ? "dim" : ""}" data-ew="${w.id}"><b>${esc(w.name)}</b><small>${esc(w.no || "")} · ${esc(S.teamName(w.teamId) || "no team")} ${w.cardId ? "" : "· no card"} ${w.hasIdPhoto ? "" : "· no ID photo"}</small></button>`).join("")}</div>`;
}
function officeTags() {
  const tags = Object.entries(S.state.tags).filter(([, t]) => t.farmId === U.farmId).sort((a, b) => String(a[1].block).localeCompare(String(b[1].block)));
  const blocks = S.farmBlocks(U.farmId), have = new Set(tags.map(([, t]) => t.block));
  return `<p>Stick an NFC tag at each block entrance, then scan it here and pick the block.</p><button id="t-scan" class="big">📶 Scan a block tag</button>
    <p class="muted small">${tags.length} of ${blocks.length} blocks have a tag. Missing: ${blocks.filter(b => !have.has(b.code)).map(b => esc(b.code)).join(", ") || "none"}</p>
    <div class="list">${tags.map(([id, t]) => `<div class="row flat"><b>${esc(t.block)}</b><small>${esc(id)}</small></div>`).join("")}</div>`;
}
function officeRates() {
  const live = S.state.rates.filter(r => r.active !== false), old = S.state.rates.filter(r => r.active === false);
  const line = r => `<div class="row flat"><span><b>${R(r.rate)}</b> per ${esc(r.unit)} <small>${r.block ? "block " + esc(r.block) : "all blocks"} · ${r.act ? esc(S.actName(r.act)) : "all activities"} · from ${esc(r.from)}</small></span>${r.active !== false ? `<button class="mini" data-endrate="${r.id}">End</button>` : ""}</div>`;
  return `<p>Rates per unit, with a start date. To change a rate, add a new one from the new date: old days keep the rate that applied then. A rate for a block beats one for an activity, which beats a general rate.</p>
    <label>Unit <select id="rt-unit">${S.settings().units.map(u => `<option>${esc(u)}</option>`).join("")}</select></label>
    <label>Block (optional) <select id="rt-block"><option value="">All blocks</option>${S.farmBlocks(U.farmId).map(b => `<option>${esc(b.code)}</option>`).join("")}</select></label>
    <label>Activity (optional) <select id="rt-act"><option value="">All activities</option>${S.state.acts.map(a => `<option value="${a.id}">${esc(a.label)}</option>`).join("")}</select></label>
    <label>Rate in rand per unit <input id="rt-rate" type="number" step="0.01" min="0" inputmode="decimal"></label>
    <label>Starts on <input id="rt-from" type="date" value="${S.today()}"></label>
    <button id="rt-add" class="big">Add rate</button>
    <h3>Rates in use</h3><div class="list">${live.map(line).join("") || `<p class="muted">No rates yet.</p>`}</div>
    ${old.length ? `<h3>Ended</h3><div class="list dim">${old.map(line).join("")}</div>` : ""}`;
}
function officeSettings() {
  const s = S.settings();
  return `<label>Gaps between blocks <select id="s-rule">${[["travel", "Book as travel (farm overhead)"], ["next", "Give to the next block"], ["prev", "Give to the block before"], ["split", "Split between both"]].map(([k, l]) => `<option value="${k}" ${s.gapRule === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    <label>Fill gaps up to (minutes) <input type="number" id="s-max" value="${s.gapMax}" min="0" max="240"></label>
    <label>Flag days longer than (hours) <input type="number" id="s-day" value="${s.dayMax}" min="4" max="24"></label>
    <label>Minimum wage (rand per hour) <input type="number" id="s-min" value="${s.minWage}" step="0.01" min="0"></label>
    <label>Piece work units, separated by commas <input id="s-units" value="${esc(s.units.join(", "))}"></label>
    <button id="s-save" class="big">Save settings</button><p class="muted small">Rules apply the same way every day, to every team.</p>`;
}
function officeAccess() {
  return `<p>Who may use dreem Clock. Supervisors clock their teams; office approves days, manages workers and exports. Managers are always office.</p>
    <div class="list">${S.state.staff.map(p => `<div class="row flat"><span>${esc(p.name)} <small>${esc(p.role || "")}</small></span>${["owner", "manager"].includes(p.role) ? `<small>Office</small>` : `<select data-acc="${p.id}"><option value="">No access</option><option value="supervisor" ${p.clock === "supervisor" ? "selected" : ""}>Supervisor</option><option value="office" ${p.clock === "office" ? "selected" : ""}>Office</option></select>`}</div>`).join("")}</div>`;
}
function wireOffice() {
  document.querySelectorAll("[data-ot]").forEach(b => b.onclick = () => { U.officeTab = b.dataset.ot; stopScan(); render(); });
  $("#o-date") && ($("#o-date").onchange = e => { U.date = e.target.value || S.today(); render(); });
  document.querySelectorAll("[data-open]").forEach(b => b.onclick = () => { U.teamKey = b.dataset.open; U.view = "close"; render(); });
  document.querySelectorAll("[data-appr]").forEach(b => b.onclick = () => { S.setDayStatus(U.farmId, U.date, b.dataset.appr, "approved"); toast("Approved."); });
  $("#o-apprall") && ($("#o-apprall").onclick = () => { S.state.teams.filter(x => x.farmId === U.farmId).forEach(t => { const k = S.teamKey(t), d = U.day.days[k]; if (d?.status === "closed" && !dayRows(k, U.day.events, d.roll || {}).some(r => r.issues.length)) S.setDayStatus(U.farmId, U.date, k, "approved"); }); toast("Approved."); });
  $("#e-go") && ($("#e-go").onclick = exportCsv);
  $("#w-q") && ($("#w-q").oninput = e => { U.q = e.target.value; render(); $("#w-q").focus(); });
  $("#w-new") && ($("#w-new").onclick = () => workerForm({ farmId: U.farmId }));
  document.querySelectorAll("[data-ew]").forEach(b => b.onclick = () => { const w = S.worker(b.dataset.ew); workerForm({ ...w }); });
  $("#t-scan") && ($("#t-scan").onclick = async () => {
    try { await startScan(serial => { beep(true); stopScan(); tagSheet(serial); }, m => toast(m, false)); toast("Tap the block tag on the back of the phone."); }
    catch (e) { toast(e.message, false); const s = prompt("No NFC here. Type the tag's serial number to link it by hand:"); if (s) tagSheet(normSerial(s)); }
  });
  $("#s-save") && ($("#s-save").onclick = () => {
    const units = [...new Set($("#s-units").value.split(",").map(u => u.trim().toLowerCase()).filter(Boolean))].slice(0, 12);
    S.saveSettings({ gapRule: $("#s-rule").value, gapMax: Math.max(0, +$("#s-max").value || 0), dayMax: Math.max(4, +$("#s-day").value || 12), minWage: Math.max(0, Math.round((+$("#s-min").value || 0) * 100) / 100), units: units.length ? units : ["bin"] }); toast("Settings saved.");
  });
  $("#rt-add") && ($("#rt-add").onclick = async () => { try { await S.saveRate({ unit: $("#rt-unit").value, block: $("#rt-block").value, act: $("#rt-act").value, rate: $("#rt-rate").value, from: $("#rt-from").value }); toast("Rate added."); } catch (e) { toast(e.message, false); } });
  document.querySelectorAll("[data-endrate]").forEach(b => b.onclick = () => { if (confirm("End this rate? Days already worked keep it; new counts won't use it.")) S.endRate(b.dataset.endrate); });
  document.querySelectorAll("[data-acc]").forEach(s => s.onchange = () => { S.setStaffClock(s.dataset.acc, s.value).then(() => toast("Saved."), e => toast(e.message, false)); });
}
function tagSheet(serial) {
  const cur = S.state.tags[serial];
  sheet(() => `<h3>Block tag</h3><p class="muted small">Tag ${esc(serial)}${cur ? ` · now ${esc(cur.block)}` : ""}</p><label>Block <select id="g-b">${S.farmBlocks(U.farmId).map(b => `<option ${b.code === cur?.block ? "selected" : ""}>${esc(b.code)}</option>`).join("")}</select></label>
    <button id="g-ok" class="big">Save</button><button id="g-x" class="ghost">Cancel</button>`, () => {
    $("#g-x").onclick = closeSheet;
    $("#g-ok").onclick = () => { S.saveTag(serial, U.farmId, $("#g-b").value); U.sheet = null; toast("Tag saved."); render(); };
  });
}
async function exportCsv() {
  const from = $("#e-from").value, to = $("#e-to").value, all = $("#e-all").checked;
  if (!from || !to || from > to) return toast("Pick the dates.", false);
  LS.set("exFrom", from); LS.set("exTo", to); $("#e-msg").textContent = "Fetching…";
  try {
    const { events, days } = await S.rangeData(U.farmId, from, to);
    const out = [], skipped = [];
    [...new Set(events.map(e => e.date))].sort().forEach(date => {
      const evD = events.filter(e => e.date === date);
      S.state.teams.filter(t => t.farmId === U.farmId).forEach(t => {
        const k = S.teamKey(t), d = days.find(x => x.date === date && x.teamId === k) || {};
        const rows = dayRows(k, evD, d.roll || {});
        if (!rows.length) return;
        if (!all && d.status !== "approved") { skipped.push(`${date} ${t.name}`); return; }
        // Only the part of each worker's day spent in this team, so nobody is counted twice.
        rows.forEach(r => {
          r.byAct = Object.fromEntries(Object.entries(r.byAct).filter(([key]) => key.startsWith(k + "|")));
          r.pieces = Object.fromEntries(Object.entries(r.pieces).filter(([key]) => key.startsWith(k + "|")));
          // The top-up check is per worker per day: show it once, on the team where they started the day.
          if (r.segs[0]?.teamId && r.segs[0].teamId !== k) r.topUp = 0;
        });
        out.push({ date, status: d.status || "open", rows });
      });
    });
    const names = Object.fromEntries(S.state.workers.map(w => [w.id, w]));
    names.__acts = Object.fromEntries(S.state.acts.map(a => [a.id, a.code ? `${a.code} ${a.label}` : a.label])); names.__acts.travel = "Travel";
    names.__teams = Object.fromEntries(S.state.teams.map(t => [S.teamKey(t), t.name]));
    const csv = csvLines(out, names);
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = `dreem-clock_${from}_${to}.csv`; a.click();
    $("#e-msg").textContent = `${csv.split("\n").length - 1} lines.${skipped.length ? ` Left out (not approved): ${skipped.join(", ")}` : ""}`;
  } catch (e) { $("#e-msg").textContent = "Couldn't fetch: " + e.message; }
}
