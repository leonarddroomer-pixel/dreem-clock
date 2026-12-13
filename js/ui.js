// dreem Clock – screens. Logic lives in day.js (pure) and store.js (data); this file only draws and wires.
import * as S from "./store.js";
import { buildDay, nowStatus, teamNow, fmtMins, hhmm, parseSaId, csvLines, payrollLines, lastClockChange, pieceRate, TRAVEL, YARD, DUP_MS } from "./day.js";
import { nfcSupported, nativeNfc, startScan, stopScan, scanning, beep, normSerial, openNfcSettings } from "./nfc.js";
import { VERSION } from "./config.js";
import { startGeo, stopGeo, scanLocation, mapLink } from "./geo.js";
import { readIdBarcode } from "./idscan.js";

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const app = $("#app");
const LS = { get: (k, d) => { try { return JSON.parse(localStorage.getItem("dclock-" + k)) ?? d; } catch (e) { return d; } }, set: (k, v) => { try { localStorage.setItem("dclock-" + k, JSON.stringify(v)); } catch (e) {} } };

const U = {
  view: "team", farmId: LS.get("farm", ""), teamKey: LS.get("team", ""), date: S.today(), mode: ["yard", "block", "count"].includes(LS.get("mode", "")) ? LS.get("mode", "") : "yard", unit: LS.get("unit", "bin"),
  day: { events: [], days: {} }, unDay: null, sheet: null, officeTab: "days", officeDate: S.today(), q: "", busy: false
};

function toast(msg, ok = true) {
  const t = $("#toast"); t.textContent = msg; t.className = ok ? "" : "bad"; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, ok ? 2200 : 4500);
}
const timeOf = (hm, date = U.date) => { const [h, m] = hm.split(":").map(Number); const d = new Date(date + "T00:00:00"); d.setHours(h, m, 0, 0); return d.getTime(); };
const nowHM = () => hhmm(Date.now());
const blockLabel = code => code || "–";
const posText = p => !p ? "Not started" : p.unalloc ? "Not on a block" : p.teamId === YARD && p.act === TRAVEL ? "Clocked in, not on a crew yet" : p.act === TRAVEL ? "Travel" : `Block ${blockLabel(p.block)} · ${S.actName(p.act) || "no activity"}`;

// ---------- boot ----------
S.watchAuth(me => {
  stopScan(); U.teamKey = ""; U.sheet = null; // a new sign-in always starts on that person's own crew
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
  U.unDay = S.watchDay(U.farmId, U.date, d => { S.noteCrews(d.events); U.day = d; if (!U.sheet || U.sheet.live) render(); });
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
  syncGeo();
  if (S.isScanPoint()) return renderScanPoint();
  if ((S.state.ready & S.READY_ALL) !== S.READY_ALL) { app.innerHTML = `<div class="splash">dreem Clock<br><small>Loading…</small></div>`; return; }
  if (!U.farmId && S.state.farms.length === 1) U.farmId = S.state.farms[0].id;
  if (!U.teamKey) U.teamKey = S.myCrew();
  ensureDay();
  const tabs = [["team", "📶", "Clock"], ["roll", "✅", "Roll call"], ["close", "🌙", "Close day"], ["people", "🪪", "Workers"]].concat(S.isOffice() ? [["office", "🏢", "Office"]] : []);
  const pending = U.day.events.filter(e => e.pending).length;
  const net = navigator.onLine ? (pending ? `<span class="sync wait">⏳ ${pending} to send</span>` : `<span class="sync ok">● Synced</span>`) : `<span class="sync off">✈ Offline${pending ? " · " + pending + " waiting" : ""}</span>`;
  const body = U.view === "office" ? officeHtml() : U.view === "people" ? peopleHtml() : !U.farmId ? pickFarmHtml()
    : U.view === "roll" ? rollHtml() : U.view === "close" ? closeHtml() : teamHtml();
  app.innerHTML = `<header><div><b>dreem Clock</b> <small>${esc(teamLabel())}</small></div><div>${net}<button class="icon" id="menu">☰</button></div></header>
    <main>${body}</main>
    <nav>${tabs.map(([k, i, l]) => `<button data-tab="${k}" class="${U.view === k ? "on" : ""}"><span>${i}</span>${l}</button>`).join("")}</nav>
    ${U.sheet ? `<div class="veil"></div><div class="sheet">${U.sheet.html()}</div>` : ""}`;
  // A tab always shows your own crew; only Office › Days › Open shows another supervisor's crew.
  document.querySelectorAll("[data-tab]").forEach(b => b.onclick = () => { U.view = b.dataset.tab; U.sheet = null; U.teamKey = S.myCrew(); U.nfcTried = false; if (U.view !== "team") { stopScan(); } render(); });
  $("#menu").onclick = menu;
  if (U.view === "office") wireOffice(); else if (U.view === "people") wirePeople(); else if (!U.farmId) wirePickFarm(); else if (U.view === "roll") wireRoll(); else if (U.view === "close") wireClose(); else wireTeam();
  if (U.sheet) { $(".veil").onclick = closeSheet; U.sheet.wire(); }
}
// Location with each scan: on when the office setting is on (not on the fixed scan point: it never moves).
function syncGeo() {
  const on = S.settings().gps !== false && !S.isScanPoint() && S.state.me;
  if (on) { startGeo(); S.setLocator(scanLocation); } else { stopGeo(); S.setLocator(null); }
}
const teamLabel = () => [S.state.farms.length > 1 ? S.state.farms.find(f => f.id === U.farmId)?.name : "", U.teamKey !== S.myCrew() ? S.teamName(U.teamKey) : "", U.date !== S.today() ? U.date : ""].filter(Boolean).join(" · ");
function sheet(html, wire, live = false, kind = "") { U.sheet = { html, wire, live, kind }; render(); }
function closeSheet() { U.sheet = null; render(); }

function menu() {
  sheet(() => `<h3>${esc(S.state.me.name)}</h3>
    ${S.state.farms.length > 1 ? `<button class="row" id="m-team">Change farm</button>` : ""}
    <label class="row">Day <input type="date" id="m-date" value="${U.date}" max="${S.today()}"></label>
    <button class="row" id="m-up">⟳ Update the app</button>
    <button class="row" id="m-out">Sign out</button><p class="muted small">dreem Clock ${VERSION}</p>`, () => {
    $("#m-team") && ($("#m-team").onclick = () => { U.farmId = ""; LS.set("farm", ""); U.view = "team"; closeSheet(); });
    $("#m-date").onchange = e => { U.date = e.target.value || S.today(); closeSheet(); };
    $("#m-up").onclick = async () => { const r = await navigator.serviceWorker?.getRegistration(); await r?.update(); location.reload(); };
    $("#m-out").onclick = () => { U.sheet = null; S.signOutNow(); };
  });
}

// ---------- pick farm (only when the account has more than one) ----------
function pickFarmHtml() {
  return `<div class="pad"><h2>Which farm are you on?</h2>
    ${!S.state.farms.length ? `<p class="muted">No farms are set up yet. The Planner setup in dreem Chat creates the farm and blocks.</p>` : ""}
    <div class="list">${S.state.farms.map(f => `<button class="row big-row" data-farm="${f.id}"><b>${esc(f.name)}</b></button>`).join("")}</div></div>`;
}
function wirePickFarm() { document.querySelectorAll("[data-farm]").forEach(b => b.onclick = () => { U.farmId = b.dataset.farm; LS.set("farm", U.farmId); render(); }); }

// ---------- team screen (the supervisor's main screen) ----------
function teamState() {
  const ev = U.day.events, ids = [...new Set(ev.filter(e => e.workerId).map(e => e.workerId))];
  const st = nowStatus(ids, ev);
  const inNow = ids.filter(id => st[id]?.teamId === U.teamKey);
  const voided = new Set(ev.filter(e => e.kind === "void").map(e => e.ref));
  // Expected: block-scanned onto this crew earlier today but not on it now (e.g. after lunch, before the block scan).
  const expected = ids.filter(id => !inNow.includes(id) && ev.some(e => e.workerId === id && e.kind === "in" && e.teamId === U.teamKey && !voided.has(e.id)));
  // Farm-wide: clocked in at the yard but not on any crew yet; "late" once longer than the travel time allowed.
  const yardNow = ids.filter(id => st[id]?.teamId === YARD);
  const lateYard = U.date === S.today() ? yardNow.filter(id => Date.now() - st[id].inSince > S.settings().travelMax * 60000) : [];
  const pos = teamNow(U.teamKey, ev);
  const moved = [];
  buildDay(ids, ev, S.settings()).forEach(r => r.transfers.filter(t => t.from === U.teamKey).forEach(t => moved.push({ ...t })));
  return { st, inNow, expected, yardNow, lateYard, pos, moved: moved.sort((a, b) => b.at - a.at) };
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
  const T = teamState(), past = U.date !== S.today(), counts = countsToday(), set = S.settings();
  const nfc = nfcSupported(), yard = U.mode === "yard";
  const scanBtn = `<button id="scan" class="big ${scanning() ? "live" : ""}">${scanning() ? (nativeNfc() ? "📶 Ready – tap cards on the phone" : "📶 Scanning… tap cards on the phone") : nfc ? "📶 Start scanning cards" : "📶 NFC not available on this device"}</button>`;
  const modes = `<div class="seg"><button data-mode="yard" class="${yard ? "on ymode" : ""}">🏠 Yard</button><button data-mode="block" class="${U.mode === "block" ? "on" : ""}">🌳 Block</button><button data-mode="count" class="${U.mode === "count" ? "on cmode" : ""}">Count</button></div>`;
  const posLine = T.pos ? `${posText(T.pos)} <small>since ${hhmm(T.pos.at)}</small>` : "Pick the block and activity (or scan the block tag), then scan cards";
  const row = id => { const s = T.st[id]; const same = T.pos && s.block === T.pos.block && s.act === T.pos.act;
    return `<button class="row" data-w="${id}"><b>${esc(wname(id))}</b><small>${counts[id] ? `<span class="cnt">${esc(countText(counts[id]))}</span> ` : ""}${same ? "" : esc(posText(s)) + " · "}here since ${hhmm(s.since)}</small></button>`; };
  const where = id => { const s = T.st[id]; return !s ? "not clocked in" : s.teamId === YARD ? `clocked in ${hhmm(s.inSince)}, not on a crew yet` : `in ${S.teamName(s.teamId)}`; };
  return `<div class="pad">
    ${past ? `<p class="warn">You are looking at ${U.date}. Scans here are booked on that day.</p>` : ""}
    <div class="scanbar">${modes}
      ${yard ? `<div class="pos yard"><div><b>Yard scan</b> – any worker, any crew. First tap clocks IN, the next tap clocks OUT (lunch, home). Breaks are never paid.</div></div>`
        : `<div class="pos ${T.pos?.act === TRAVEL ? "travel" : ""}"><div>${posLine}</div>
          <div class="btns"><button id="setpos">${T.pos ? "Move crew" : "Set block & activity"}</button>${T.pos && T.pos.act !== TRAVEL ? `<button id="travel" class="ghost">End block · travel</button>` : ""}</div></div>
          ${U.mode === "block" ? `<p class="muted small">Block scan: each tap puts the person on your crew here. It never clocks anyone out.</p>` : ""}`}
      ${U.mode === "count" ? `<div class="chips unitbar">${set.units.map(u => `<button class="chip ${U.unit === u ? "on" : ""}" data-unit="${esc(u)}">+1 ${esc(u)}</button>`).join("")}</div><p class="muted small">Each card tap adds 1 ${esc(U.unit)} for that worker, on the block and activity they are working.</p>` : ""}
      ${scanBtn}
    </div>
    ${T.lateYard.length ? `<p class="warn">Clocked in but not on any crew for over ${set.travelMax} min: ${T.lateYard.map(id => esc(wname(id))).join(", ")}</p>` : ""}
    ${T.moved.length ? `<div class="note">${T.moved.slice(0, 5).map(m => `↪ ${esc(wname(m.workerId))} moved to ${esc(S.teamName(m.to))} at ${hhmm(m.at)}`).join("<br>")}</div>` : ""}
    ${yard ? `<h3>Clocked in, not on a crew yet <span class="count">${T.yardNow.length}</span></h3>
      <div class="list">${T.yardNow.map(id => `<button class="row" data-w="${id}"><b>${esc(wname(id))}</b><small>in since ${hhmm(T.st[id].inSince)}</small></button>`).join("") || `<p class="muted">Nobody waiting at the yard.</p>`}</div>`
    : `<h3>In my crew now <span class="count">${T.inNow.length}</span></h3>
    <div class="list">${T.inNow.map(row).join("") || `<p class="muted">Nobody on your crew yet.</p>`}</div>
    ${T.expected.length ? `<h3>Expected – with you earlier today <span class="count">${T.expected.length}</span></h3>
    <div class="list">${T.expected.map(id => `<button class="row dim" data-w="${id}"><b>${esc(wname(id))}</b><small>${esc(where(id))}</small></button>`).join("")}</div>` : ""}`}
    <div class="btns wide"><button id="addw" class="ghost">＋ ${yard ? "Yard scan by name (no card)" : "Put on my crew by name (no card)"}</button>${!yard && T.inNow.length ? `<button id="allout" class="ghost">Clock everyone out</button>` : ""}</div></div>`;
}

function wireTeam() {
  document.querySelectorAll("[data-mode]").forEach(b => b.onclick = () => { U.mode = b.dataset.mode; LS.set("mode", U.mode); render(); });
  document.querySelectorAll("[data-unit]").forEach(b => b.onclick = () => { U.unit = b.dataset.unit; LS.set("unit", U.unit); render(); });
  $("#scan").onclick = toggleScan;
  // In the Android app the reader switches itself on on the Clock screen: no Start button needed.
  if (nativeNfc() && !scanning() && !U.nfcTried) { U.nfcTried = true; toggleScan(); }
  $("#setpos") && ($("#setpos").onclick = () => posSheet());
  $("#travel") && ($("#travel").onclick = () => { const ev = S.addEvent({ kind: "team", farmId: U.farmId, date: U.date, teamId: U.teamKey, act: TRAVEL, at: atFor() }); U.lastPos = { teamKey: U.teamKey, date: U.date, block: "", act: TRAVEL, at: ev.at }; toast("Travel started. Scan the next block tag when you get there."); });
  document.querySelectorAll("[data-w]").forEach(b => b.onclick = () => workerSheet(b.dataset.w));
  $("#addw").onclick = () => U.mode === "yard" ? pickWorkerSheet("Yard scan by name", (id, note) => attTap(id, true, note), { note: true })
    : pickWorkerSheet("Put on my crew by name", (id, note) => clockIn(id, true, note), { note: true });
  $("#allout") && ($("#allout").onclick = () => allOutSheet());
}
// Scans on a past day are booked at noon unless a time is typed; today's scans use the real time.
const atFor = () => U.date === S.today() ? Date.now() : timeOf("12:00");

async function toggleScan() {
  if (scanning()) { stopScan(); render(); return; }
  try { await startScan(onTag, msg => { beep(false); toast(msg, false); }); toast("Ready. Tap a card or block tag on the back of the phone."); render(); }
  catch (e) {
    toast(e.name === "NotAllowedError" ? "Allow NFC for dreem Clock in Chrome, then try again." : e.message, false);
    if (e.name === "NfcOff") openNfcSettings();
  }
}

// Test hook (emulator only): window.__tag("serial") acts like a card tap.
if (S.EMU) window.__tag = s => S.isScanPoint() ? onScanPointTag(s) : onTag(s);
function onTag(serial) {
  serial = normSerial(serial);
  const tag = S.state.tags[serial];
  if (tag) {
    if (tag.farmId !== U.farmId) { beep(false); return toast("That block tag belongs to another farm.", false); }
    beep(true); if (U.mode === "yard") { U.mode = "block"; LS.set("mode", "block"); } return posSheet(tag.block);
  }
  const wid = S.state.cards[serial];
  if (!wid) { beep(false); return unknownCardSheet(serial); }
  const w = S.worker(wid);
  if (!w || w.active === false) { beep(false); return toast(`${w?.name || "This worker"} is not active. Ask the office.`, false); }
  if (U.mode === "yard") attTap(wid, false); else if (U.mode === "block") clockIn(wid, false); else addCount(wid, 1, false);
}

// Nobody is clocked in before the crew has a block AND an activity (Leonard, 11 Dec 2026): every hour must land on
// a block and activity. A card tapped too early is held, and clocked in as soon as the block and activity are saved.
const crewReady = pos => !!(pos && pos.block && pos.act && pos.act !== TRAVEL);
// The crew's position: the latest saved one, or the one this phone just set (before the database has caught up).
function crewPos() {
  const db = teamNow(U.teamKey, U.day.events), mine = U.lastPos;
  return mine && mine.teamKey === U.teamKey && mine.date === U.date && (!db || mine.at > db.at) ? mine : db;
}
// Yard scan (attendance): first tap IN, next tap OUT, on any phone. A second tap within 2 minutes counts once.
function attTap(wid, manual = false, note = "") {
  const at = atFor(), last = Math.max(lastClockChange(wid, U.day.events) ?? -Infinity, U.lastAtt?.[wid] ?? -Infinity);
  if (at - last < DUP_MS) { beep(true); return toast(`${wname(wid)} was just scanned at ${hhmm(last)}.`); }
  const st = nowStatus([wid], U.day.events)[wid];
  S.addEvent({ kind: "att", farmId: U.farmId, date: U.date, workerId: wid, at, manual, note });
  (U.lastAtt ||= {})[wid] = at;
  beep(true); toast(st ? `✔ ${wname(wid)} OUT ${hhmm(at)}` : `✔ ${wname(wid)} IN ${hhmm(at)}`);
}
// Block scan (allocation): puts the person on this crew at the crew's block and activity. Never clocks out.
function clockIn(wid, manual, note = "") {
  const st = nowStatus([wid], U.day.events)[wid];
  if (st?.teamId === U.teamKey) { beep(true); return toast(`${wname(wid)} is already on your crew.`); }
  const pos = crewPos();
  if (!crewReady(pos)) {
    beep(false);
    U.pendingIn = [...(U.pendingIn || []).filter(p => p.wid !== wid), { wid, manual, note }];
    if (U.sheet?.kind === "pos") { toast(`${wname(wid)} goes on your crew once the block and activity are saved.`, false); return render(); }
    return posSheet();
  }
  S.addEvent({ kind: "in", farmId: U.farmId, date: U.date, teamId: U.teamKey, workerId: wid, at: atFor(), manual, note });
  beep(true);
  toast(`✔ ${wname(wid)} · ${pos.block} · ${S.actName(pos.act)}${!st ? " (clocked in – no yard scan)" : st.teamId !== YARD ? ` (moved from ${S.teamName(st.teamId)})` : ""}`);
}
// Piece work: units on the block and activity the worker is on now (or the team's, if not clocked in).
function addCount(wid, qty, manual, note = "", unit = U.unit) {
  const st = nowStatus([wid], U.day.events)[wid], pos = st || crewPos();
  if (!pos || !pos.act || pos.act === TRAVEL) { beep(false); return toast("Set the block and activity first.", false); }
  S.addEvent({ kind: "piece", farmId: U.farmId, date: U.date, workerId: wid, teamId: st?.teamId || U.teamKey, block: pos.block, act: pos.act, unit, qty, at: atFor(), manual, note });
  const n = (countsToday()[wid]?.[unit] || 0) + qty;
  beep(true); toast(`✔ ${wname(wid)} +${qty} ${unit} · ${n} today${st ? "" : " (not clocked in!)"}`, !!st);
}
function clockOut(wid, manual, at, note = "") {
  const st = nowStatus([wid], U.day.events)[wid];
  if (!st) { beep(false); return toast(`${wname(wid)} is not clocked in.`, false); }
  S.addEvent({ kind: "out", farmId: U.farmId, date: U.date, workerId: wid, teamId: st.teamId === YARD ? "" : st.teamId, at: at || atFor(), manual, note });
  beep(true); toast(`✔ ${wname(wid)} OUT`);
}

// Block + activity for the whole team (also used after scanning a block tag).
function posSheet(block = "", why = "") {
  const cur = teamNow(U.teamKey, U.day.events);
  const recent = LS.get("acts", []);
  let act = cur && cur.act !== TRAVEL ? cur.act : "", q = "";
  const blocks = S.farmBlocks(U.farmId);
  sheet(() => {
    const list = S.activeActs().filter(a => !q || (a.label + " " + a.code + " " + (a.group || "")).toLowerCase().includes(q.toLowerCase()));
    const top = recent.map(id => S.activeActs().find(a => a.id === id)).filter(Boolean);
    const held = (U.pendingIn || []).map(p => wname(p.wid));
    return `<h3>${cur && cur.act !== TRAVEL ? "Move the crew" : "Where is your crew working?"}</h3>
    ${held.length ? `<p class="warn">Choose the block and activity first. Waiting to go on your crew: <b>${held.map(esc).join(", ")}</b></p>` : ""}
    <label>Block <select id="p-block"><option value="">Pick the block</option>${blocks.map(b => `<option value="${esc(b.code)}" ${b.code === (block || (cur?.act !== TRAVEL ? cur?.block : "")) ? "selected" : ""}>${esc(b.code)}${b.cultivar ? " · " + esc(b.cultivar) : ""}</option>`).join("")}</select></label>
    ${block ? `<p class="ok small">✔ Block tag scanned: ${esc(block)}</p>` : ""}
    <p class="lbl">Activity ${act ? `<b>${esc(S.actName(act))}</b>` : ""}</p>
    ${top.length ? `<div class="chips">${top.map(a => `<button class="chip ${a.id === act ? "on" : ""}" data-act="${a.id}">${esc(a.label)}</button>`).join("")}</div>` : ""}
    <input id="p-q" placeholder="Search activities" value="${esc(q)}">
    <div class="list short">${list.slice(0, 40).map(a => `<button class="row ${a.id === act ? "on" : ""}" data-act="${a.id}"><b>${esc(a.label)}</b><small>${esc(a.code || "")} ${esc(a.group || "")}</small></button>`).join("")}</div>
    <div class="btns"><button id="p-ok" class="big">Save – crew works here from ${hhmm(atFor())}</button><button id="p-x" class="ghost">Cancel</button></div>`;
  }, () => {
    $("#p-q").oninput = e => { q = e.target.value; const pos = e.target.selectionStart; render(); $("#p-q").focus(); $("#p-q").setSelectionRange(pos, pos); };
    document.querySelectorAll("[data-act]").forEach(b => b.onclick = () => { act = b.dataset.act; block = $("#p-block").value || block; render(); });
    $("#p-block").onchange = e => { block = e.target.value; };
    $("#p-x").onclick = () => { if (U.pendingIn?.length) toast(`Not put on your crew: ${U.pendingIn.map(p => wname(p.wid)).join(", ")}.`, false); U.pendingIn = []; closeSheet(); };
    $("#p-ok").onclick = () => {
      const b = $("#p-block").value;
      if (!b) return toast("Pick the block, or scan its tag.", false);
      if (!act) return toast("Pick the activity.", false);
      const ev = S.addEvent({ kind: "team", farmId: U.farmId, date: U.date, teamId: U.teamKey, block: b, act, at: atFor() });
      U.lastPos = { teamKey: U.teamKey, date: U.date, block: b, act, at: ev.at };
      // Clock in the cards that were tapped before the block and activity were set, a moment after the crew position.
      const held = U.pendingIn || []; U.pendingIn = [];
      held.forEach(p => S.addEvent({ kind: "in", farmId: U.farmId, date: U.date, teamId: U.teamKey, workerId: p.wid, at: atFor() + 1, manual: p.manual, note: p.note }));
      if (held.length) beep(true);
      LS.set("acts", [act, ...recent.filter(x => x !== act)].slice(0, 6));
      U.sheet = null; toast(`Crew now on block ${b} · ${S.actName(act)}${held.length ? ` · ${held.length} on your crew` : ""}`); render();
    };
  }, false, "pos");
}

function workerSheet(wid) {
  const w = S.worker(wid), st = nowStatus([wid], U.day.events)[wid];
  const mine = U.day.events.filter(e => e.workerId === wid && ["att", "in", "out", "move", "piece"].includes(e.kind) && !U.day.events.some(v => v.kind === "void" && v.ref === e.id)).sort((a, b) => b.at - a.at);
  const cnt = countsToday()[wid];
  sheet(() => `<h3>${esc(w?.name || "Worker")}</h3><p class="muted small">${esc(w?.no || "")} ${st ? "· " + esc(posText(st)) + " · in since " + hhmm(st.inSince) : "· not clocked in"}</p>
    ${st && st.teamId !== U.teamKey && st.teamId === YARD ? `<label>Clock out at <input type="time" id="w-t" value="${nowHM()}"></label><button id="w-out" class="big out">Clock out</button>` : ""}
    ${st?.teamId === U.teamKey ? `<label>Clock out at <input type="time" id="w-t" value="${nowHM()}"></label><button id="w-out" class="big out">Clock out</button>
      <button id="w-move" class="row">Move ${esc(w?.name?.split(" ")[0] || "")} alone to another block or activity</button>
      <p class="lbl">Piece work today: ${cnt ? esc(countText(cnt)) : "none"}</p>
      <div class="btns"><input id="w-qty" type="number" min="1" max="500" value="1" style="max-width:90px"><select id="w-unit">${S.settings().units.map(u => `<option ${u === U.unit ? "selected" : ""}>${esc(u)}</option>`).join("")}</select></div>
      <input id="w-cnote" placeholder="Reason for typing a count (e.g. card lost)"><button id="w-count" class="row">＋ Add count by hand</button>`
      : `<label>Reason (no card, forgot card…) <input id="w-note" placeholder="Why by name?"></label><button id="w-in" class="big">Put on my crew</button>`}
    ${mine.length ? `<p class="lbl">Today's scans</p><div class="list">${mine.slice(0, 8).map(e => `<div class="row flat"><span>${hhmm(e.at)} ${e.kind === "piece" ? `+${e.qty} ${esc(e.unit)}` : ({ att: "YARD", in: "BLOCK", out: "OUT", move: "MOVE" })[e.kind]}${e.manual ? " ✍" : ""} <small>${esc(S.teamName(e.teamId))} ${esc(e.byName)}</small>${e.loc ? ` <a href="${mapLink(e.loc)}" target="_blank" rel="noopener" title="Where the phone was (±${e.loc.acc} m)">📍</a>` : ""}</span>${e.by === S.state.user.uid || S.isOffice() ? `<button class="mini" data-void="${e.id}">Undo</button>` : ""}</div>`).join("")}</div>` : ""}
    <button id="w-x" class="ghost">Close</button>`, () => {
    $("#w-x").onclick = closeSheet;
    $("#w-out") && ($("#w-out").onclick = () => { const t = $("#w-t").value, at = t ? timeOf(t) : atFor(), manual = !!t && Math.abs(at - Date.now()) > 120000; U.sheet = null; clockOut(wid, manual, at, manual ? "Time typed by supervisor" : ""); render(); });
    $("#w-in") && ($("#w-in").onclick = () => { const note = $("#w-note").value.trim(); if (!note) return toast("Type why you do this by name.", false); U.sheet = null; clockIn(wid, true, note); render(); });
    $("#w-move") && ($("#w-move").onclick = () => moveOneSheet(wid));
    $("#w-count") && ($("#w-count").onclick = () => { const n = $("#w-cnote").value.trim(), q = Math.round(+$("#w-qty").value); if (!n) return toast("Type why you add the count by hand.", false); if (!(q >= 1 && q <= 500)) return toast("Type a count from 1 to 500.", false); U.sheet = null; addCount(wid, q, true, n, $("#w-unit").value); render(); });
    document.querySelectorAll("[data-void]").forEach(b => b.onclick = () => { const reason = prompt("Why undo this scan?"); if (!reason) return; S.addEvent({ kind: "void", farmId: U.farmId, date: U.date, ref: b.dataset.void, note: reason, manual: true }); toast("Scan undone."); closeSheet(); });
  });
}
function moveOneSheet(wid, fromAt = null) {
  let act = "";
  sheet(() => `<h3>${fromAt ? `Book ${esc(wname(wid))} from ${hhmm(fromAt)}` : `Move ${esc(wname(wid))}`}</h3><label>Block <select id="o-b"><option value="">Pick</option>${S.farmBlocks(U.farmId).map(b => `<option>${esc(b.code)}</option>`).join("")}</select></label>
    <label>Activity <select id="o-a"><option value="">Pick</option>${S.activeActs().map(a => `<option value="${a.id}">${esc(a.label)}</option>`).join("")}</select></label>
    <button id="o-ok" class="big">${fromAt ? "Save" : `Move from ${nowHM()}`}</button><button id="o-x" class="ghost">Cancel</button>`, () => {
    $("#o-x").onclick = closeSheet;
    $("#o-ok").onclick = () => { const b = $("#o-b").value; act = $("#o-a").value; if (!b || !act) return toast("Pick block and activity.", false); S.addEvent({ kind: "move", farmId: U.farmId, date: U.date, workerId: wid, teamId: U.teamKey === YARD ? "" : U.teamKey, block: b, act, at: fromAt ? fromAt + 1 : atFor(), manual: !!fromAt, note: fromAt ? "Booked by " + (S.state.me?.name || "") : "" }); U.sheet = null; toast(`${wname(wid)} booked to ${b}.`); render(); };
  });
}
function allOutSheet() {
  sheet(() => `<h3>Clock everyone out</h3><p>Everyone still in your crew is clocked out at this time.</p><label>Time <input type="time" id="a-t" value="${nowHM()}"></label>
    <button id="a-ok" class="big out">Clock all out</button><button id="a-x" class="ghost">Cancel</button>`, () => {
    $("#a-x").onclick = closeSheet;
    $("#a-ok").onclick = () => { const at = timeOf($("#a-t").value || nowHM()); const T = teamState(); T.inNow.forEach(id => S.addEvent({ kind: "out", farmId: U.farmId, date: U.date, workerId: id, teamId: U.teamKey, at, manual: Math.abs(at - Date.now()) > 120000, note: "Whole team clocked out" })); U.sheet = null; toast(`${T.inNow.length} clocked out.`); render(); };
  });
}
function pickWorkerSheet(title, done, { note: wantNote = false, filter = () => true } = {}) {
  let q = "";
  sheet(() => { const l = S.state.workers.filter(w => w.active !== false && filter(w) && (!q || (w.name + " " + w.no).toLowerCase().includes(q.toLowerCase())));
    return `<h3>${esc(title)}</h3><input id="k-q" placeholder="Search name or number" value="${esc(q)}">
    ${wantNote ? `<input id="k-note" placeholder="Reason (no card, forgot card…)">` : ""}
    <div class="list short">${l.slice(0, 50).map(w => `<button class="row" data-k="${w.id}"><b>${esc(w.name)}</b><small>${esc(w.no || "")} ${esc(S.teamName(w.teamId))}</small></button>`).join("") || `<p class="muted">No match.</p>`}</div>
    <button id="k-new" class="ghost">＋ New worker (photo of ID)</button><button id="k-x" class="ghost">Cancel</button>`; }, () => {
    $("#k-q").oninput = e => { q = e.target.value; const note = $("#k-note")?.value; render(); $("#k-q").focus(); if (note) $("#k-note").value = note; };
    $("#k-x").onclick = closeSheet;
    $("#k-new").onclick = () => workerForm({ farmId: U.farmId });
    document.querySelectorAll("[data-k]").forEach(b => b.onclick = () => {
      const note = $("#k-note")?.value.trim();
      if ($("#k-note") && !note) return toast("Type why you do this by name.", false);
      U.sheet = null; done(b.dataset.k, note); render();
    });
  });
}
function unknownCardSheet(serial) {
  sheet(() => `<h3>New card</h3><p>This card isn't linked to anyone yet.</p><p class="muted small">Card ${esc(serial)}</p>
    <button id="u-link" class="big">Give this card to a worker</button><button id="u-new" class="row">＋ New worker (photo of ID)</button><button id="u-x" class="ghost">Cancel</button>`, () => {
    $("#u-x").onclick = closeSheet;
    $("#u-new").onclick = () => workerForm({ farmId: U.farmId, cardId: serial });
    $("#u-link").onclick = () => pickWorkerSheet("Who gets this card?", async id => {
      const w = S.worker(id);
      if (w?.cardId && !confirm(`${w.name} already has a card. The old card stops working. Carry on?`)) return;
      await S.linkCard(serial, id).catch(e => toast(e.message, false)); toast(`Card linked to ${w?.name}.`);
    });
  });
}

// ---------- Workers: set people up before clocking (photo of ID, details, card now or later) ----------
let peopleFilter = "all";
function peopleHtml() {
  const q = U.q.toLowerCase(), act = S.state.workers.filter(w => w.active !== false);
  const l = S.state.workers.filter(w => (!q || (w.name + " " + w.no + " " + w.idNumber).toLowerCase().includes(q))
    && (peopleFilter === "all" ? w.active !== false : peopleFilter === "nocard" ? w.active !== false && !w.cardId : peopleFilter === "nophoto" ? w.active !== false && !w.hasIdPhoto : peopleFilter === "noemp" ? w.active !== false && !S.currentEmployment(w.id) : w.active === false));
  return `<div class="pad"><h2>Workers</h2>
    ${S.canAddWorkers() ? `<button id="w-new" class="big">＋ New worker (scan the ID)</button>` : `<p class="muted small">You can give workers their cards. Adding new workers needs the owner's "Can add new workers" tick.</p>`}
    <p class="muted small">${act.length} active · ${act.filter(w => !w.cardId).length} without a card · ${act.filter(w => !w.hasIdPhoto).length} without an ID photo</p>
    <input id="w-q" placeholder="Search name, number or ID" value="${esc(U.q)}">
    ${S.isOffice() && S.idPhotosToCopy().length ? `<button id="w-copyid" class="ghost">Copy ${S.idPhotosToCopy().length} ID photos to file storage</button>` : ""}
    <div class="chips">${[["all", "Everyone"], ["nocard", "No card"], ["nophoto", "No ID photo"]].concat(S.isOffice() ? [["noemp", "No employment"], ["inactive", "Inactive"]] : []).map(([k, l]) => `<button class="chip ${peopleFilter === k ? "on" : ""}" data-pf="${k}">${l}</button>`).join("")}</div>
    <div class="list">${l.slice(0, 300).map(w => `<button class="row ${w.active === false ? "dim" : ""}" data-ew="${w.id}"><b>${esc(w.name)}</b><small>${esc(w.no || "")}${w.cardId ? " · 🪪" : " · no card"}${w.hasIdPhoto ? "" : " · no ID photo"}${S.isOffice() && w.active !== false && !S.currentEmployment(w.id) ? " · no employment" : ""}</small></button>`).join("") || `<p class="muted">Nobody here.</p>`}</div></div>`;
}
function wirePeople() {
  $("#w-q").oninput = e => { U.q = e.target.value; const pos = e.target.selectionStart; render(); $("#w-q").focus(); $("#w-q").setSelectionRange(pos, pos); };
  document.querySelectorAll("[data-pf]").forEach(b => b.onclick = () => { peopleFilter = b.dataset.pf; render(); });
  $("#w-new") && ($("#w-new").onclick = () => workerForm({ farmId: U.farmId }));
  // Office edits everything; a supervisor can give an existing worker a card.
  document.querySelectorAll("[data-ew]").forEach(b => b.onclick = () => { const w = S.worker(b.dataset.ew); if (S.isOffice()) workerFile(w.id); else cardSheet(w); });
  $("#w-copyid") && ($("#w-copyid").onclick = async () => {
    const btn = $("#w-copyid"); btn.disabled = true;
    const r = await S.copyIdPhotos((d, f, n) => { btn.textContent = `Copying… ${d + f} of ${n}`; });
    toast(`${r.done} ID photos copied${r.failed ? `, ${r.failed} not (try again with signal)` : ""}.`, !r.failed); render();
  });
}
// Tap a card for one worker (used by the worker form and the supervisor's card sheet).
async function tapCardFor(name, done) {
  try {
    await startScan(serial => {
      stopScan(); beep(true);
      const other = S.state.cards[serial];
      if (other && S.worker(other) && !confirm(`This card belongs to ${S.worker(other).name}. Give it to ${name || "this worker"} instead?`)) return;
      done(serial);
    }, m => { beep(false); toast(m, false); });
    toast(`Tap ${name ? name + "'s" : "the"} card on the back of the phone.`);
  } catch (e) {
    if (S.EMU && window.__nextCard) { const v = window.__nextCard; window.__nextCard = ""; done(normSerial(v)); return; }
    toast(e.name === "NotAllowedError" ? "Allow NFC for dreem Clock in Chrome, then try again." : e.message, false);
  }
}
function cardSheet(w) {
  sheet(() => `<h3>${esc(w.name)}</h3><p class="muted small">${esc(w.no || "")} ${w.cardId ? "· has a card" : "· no card yet"}</p>
    <button id="cs-tap" class="big">📶 ${w.cardId ? "Give a new card (old one stops working)" : "Tap their card now"}</button><button id="cs-log" class="ghost">＋ Note or PPE issued</button><button id="cs-x" class="ghost">Close</button>`, () => {
    $("#cs-log").onclick = () => logSheet(w.id, ["note", "ppe"], () => cardSheet(w));
    $("#cs-x").onclick = () => { stopScan(); closeSheet(); };
    $("#cs-tap").onclick = () => tapCardFor(w.name, async serial => { try { await S.linkCard(serial, w.id); toast(`Card given to ${w.name}.`); closeSheet(); } catch (e) { toast(e.message, false); } });
  });
}

// ---------- new / edit worker, with a photo of the ID ----------
function workerForm(w = {}) {
  let photo = "", f = { payType: "hourly", ...w };
  const teams = S.state.teams;
  sheet(() => `<h3>${f.id ? "Edit worker" : "New worker"}</h3>
    <label class="photo">${photo ? `<img src="${photo}" alt="ID">` : f.hasIdPhoto ? "📷 ID photo on file – tap to replace" : "📷 Take a photo of the ID book or card"}<input type="file" accept="image/*" capture="environment" id="f-ph" hidden></label>
    ${photo ? `<label class="check"><input type="checkbox" id="f-cons" ${f.cons ? "checked" : ""}> I told the worker why we keep a copy of their ID (employment records, BCEA and UIF) and that only the office can see it, and they agreed.</label>` : ""}
    <label class="photo scanid">🔎 Read the ID barcode – back of the smart ID card, or the barcode in the ID book<input type="file" accept="image/*" capture="environment" id="f-bc" hidden></label>
    <p class="small muted" id="f-bcmsg">${f._bc ? esc(f._bc) : "Fills in the name and ID number. The barcode photo is not kept."}</p>
    <label>ID number <input id="f-id" inputmode="numeric" maxlength="13" value="${esc(f.idNumber || "")}"></label><p class="small" id="f-idok"></p>
    <label>Full name <input id="f-name" value="${esc(f.name || "")}" autocapitalize="words"></label>
    <label>Worker number <input id="f-no" value="${esc(f.no || "")}"></label>
    <label>Usual team (optional) <select id="f-team"><option value="">None</option>${teams.map(t => `<option value="${S.teamKey(t)}" ${S.teamKey(t) === f.teamId ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>
    <label>Pay <select id="f-pay">${[["hourly", "Hourly"], ["piece", "Piece work"], ["both", "Hourly and piece"]].map(([k, l]) => `<option value="${k}" ${f.payType === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    <label>Cell number <input id="f-ph2" inputmode="tel" value="${esc(f.phone || "")}"></label>
    ${f.id ? `<label class="check"><input type="checkbox" id="f-act" ${f.active !== false ? "checked" : ""}> Active</label>` : ""}
    <div class="cardbox">${f.cardId ? `<span class="ok">✔ Card ready</span> <small>${esc(f.cardId)}</small>` : `<span class="muted">No card yet – tap one now, or give it later.</span>`}
      <button id="f-card" class="ghost">📶 ${f.cardId ? "Tap a different card" : "Tap card now"}</button></div>
    <div class="btns"><button id="f-ok" class="big">Save worker</button></div>
    ${f.id ? "" : `<button id="f-next" class="ghost">Save and add the next worker</button>`}<button id="f-x" class="ghost">Cancel</button>`, () => {
    const keep = () => Object.assign(f, { idNumber: $("#f-id").value, name: $("#f-name").value, no: $("#f-no").value, teamId: $("#f-team").value, payType: $("#f-pay").value, phone: $("#f-ph2").value, cons: $("#f-cons") ? $("#f-cons").checked : f.cons, active: $("#f-act") ? $("#f-act").checked : true });
    const check = () => { const v = $("#f-id").value.replace(/\D/g, ""); if (!v) { $("#f-idok").textContent = ""; return null; } const p = parseSaId(v); $("#f-idok").className = "small " + (p.ok ? "ok" : "err"); $("#f-idok").textContent = p.ok ? `✔ Born ${p.dob} · ${p.sex === "M" ? "male" : "female"}${p.citizen ? "" : " · permanent resident"}` : p.why; return p; };
    check(); $("#f-id").oninput = check;
    $("#f-ph").onchange = async e => { const file = e.target.files[0]; if (!file) return; keep(); try { photo = await S.shrinkPhoto(file); } catch (er) { toast("Couldn't read that photo.", false); } render(); };
    $("#f-bc").onchange = async e => {
      const file = e.target.files[0]; if (!file) return; keep();
      $("#f-bcmsg").textContent = "Reading the barcode…";
      try {
        const r = await readIdBarcode(file);
        f.idNumber = r.idNumber;
        if (r.names || r.surname) f.name = [r.names, r.surname].filter(Boolean).join(" ");
        if (r.sex) f.sex = r.sex;
        f._bc = r.kind === "smart" ? "✔ Read from the smart ID card. Check the name and ID number." : "✔ ID number read from the ID book. Type the name.";
        beep(true);
      } catch (er) { f._bc = er.message; beep(false); }
      render();
    };
    $("#f-x").onclick = () => { stopScan(); closeSheet(); };
    $("#f-card").onclick = () => { keep(); tapCardFor(f.name, serial => { f.cardId = serial; render(); }); };
    const save = async next => {
      keep(); const p = check();
      if (f.idNumber && p && !p.ok && !confirm(p.why + " Save anyway?")) return;
      if (!f.id && !photo && !confirm("No ID photo yet. Save without it?")) return;
      if (photo && !$("#f-cons")?.checked) return toast("Tick that the worker agreed to the ID copy, or remove the photo.", false);
      try {
        stopScan();
        delete f._bc;
        const id = await S.saveWorker({ ...f, dob: p?.ok ? p.dob : f.dob, sex: p?.ok ? p.sex : f.sex, farmId: f.farmId || U.farmId }, photo);
        if (f.cardId && f.cardId !== w.cardId) await S.linkCard(f.cardId, id);
        toast(`${f.name} saved${f.cardId ? " with a card" : " – give a card later"}.`);
        if (next) workerForm({ farmId: f.farmId || U.farmId, teamId: f.teamId, payType: f.payType }); else { U.sheet = null; render(); }
      } catch (e) { toast(e.message, false); }
    };
    $("#f-ok").onclick = () => save(false);
    $("#f-next") && ($("#f-next").onclick = () => save(true));
  });
}

// ---------- worker file (office): details, employment history, documents, history log ----------
const optList = (list, cur) => list.map(([k, l]) => `<option value="${k}" ${cur === k ? "selected" : ""}>${l}</option>`).join("");
const lbl = (list, k) => (list.find(x => x[0] === k) || [k, k])[1];
const fmtRate = e => e.rate ? `R${Number(e.rate).toFixed(2)} ${lbl(S.RATE_UNITS, e.rateUnit)}` : "";
let fileOff = null;
function workerFile(wid) {
  const w = S.worker(wid); if (!w) return;
  let data = { docs: [], log: [] }, loaded = false;
  fileOff?.(); fileOff = S.watchWorkerFile(wid, d => { data = d; loaded = true; if (U.sheet?.kind === "file") render(); });
  sheet(() => {
    const cur = S.currentEmployment(wid), all = S.employmentOf(wid), past = all.filter(e => e !== cur);
    return `<h3>${esc(w.name)}</h3>
    <p class="muted small">${esc(w.no || "no number")} · ID ${esc(w.idNumber || "–")}${w.dob ? ` · born ${esc(w.dob)}` : ""} · ${w.cardId ? "has a card" : "no card"}${w.active === false ? " · inactive" : ""}</p>
    <div class="btns"><button id="wf-edit" class="ghost">Edit details</button><button id="wf-card" class="ghost">📶 Card</button></div>
    <p class="lbl">Employment</p>
    ${cur ? `<div class="row flat"><span><b>${esc(lbl(S.EMP_TYPES, cur.type))}</b>${cur.job ? " · " + esc(cur.job) : ""}<br><small>from ${esc(cur.start)}${cur.end ? " to " + esc(cur.end) : ""} · ${esc(fmtRate(cur))}${cur.hoursWeek ? ` · ${cur.hoursWeek} h/week` : ""}</small></span></div>`
      : `<p class="warn">No employment line for today. Add one (start date, type, rate) before they clock.</p>`}
    <div class="btns"><button id="wf-emp" class="ghost">＋ Add employment</button>${cur ? `<button id="wf-end" class="ghost">End employment</button>` : ""}</div>
    ${past.length ? `<details><summary class="small">Earlier lines (${past.length})</summary>${past.map(e => `<div class="row flat"><small>${esc(lbl(S.EMP_TYPES, e.type))}${e.job ? " · " + esc(e.job) : ""} · ${esc(e.start)} to ${esc(e.end || "…")} · ${esc(fmtRate(e))}${e.endReason ? " · " + esc(lbl(S.END_REASONS, e.endReason)) : ""}</small></div>`).join("")}</details>` : ""}
    <p class="lbl">Documents</p>
    <div class="list">${data.docs.map(d => `<div class="row flat"><span>${esc(lbl(S.DOC_KINDS, d.kind))} <small>${esc(d.name)}${d.at?.seconds ? " · " + new Date(d.at.seconds * 1000).toLocaleDateString("en-CA") : ""}</small></span><span><button class="mini" data-open-doc="${d.id}">Open</button></span></div>`).join("") || `<p class="muted small">${loaded ? "No documents yet." : "Loading…"}</p>`}</div>
    <button id="wf-doc" class="ghost">＋ Add a document (photo or PDF)</button>
    <p class="lbl">History</p>
    <div class="list">${data.log.slice(0, 30).map(l => `<div class="row flat"><small><b>${esc(l.date)}</b> · ${esc(lbl(S.LOG_KINDS, l.kind))}: ${esc(l.text)} <span class="muted">– ${esc(l.byName || "")}</span></small></div>`).join("") || `<p class="muted small">${loaded ? "Nothing logged yet." : "Loading…"}</p>`}</div>
    <button id="wf-log" class="ghost">＋ Add to history</button>
    <button id="wf-x" class="ghost">Close</button>`;
  }, () => {
    const close = () => { fileOff?.(); fileOff = null; closeSheet(); };
    $("#wf-x").onclick = close;
    $("#wf-edit").onclick = () => { fileOff?.(); fileOff = null; workerForm({ ...S.worker(wid) }); };
    $("#wf-card").onclick = () => { fileOff?.(); fileOff = null; cardSheet(S.worker(wid)); };
    $("#wf-emp").onclick = () => empSheet(wid);
    $("#wf-end") && ($("#wf-end").onclick = () => endEmpSheet(wid, S.currentEmployment(wid)));
    $("#wf-doc").onclick = () => docSheet(wid);
    $("#wf-log").onclick = () => logSheet(wid, S.LOG_KINDS.map(x => x[0]), () => workerFile(wid));
    document.querySelectorAll("[data-open-doc]").forEach(b => b.onclick = async () => {
      const d = data.docs.find(x => x.id === b.dataset.openDoc); if (!d) return;
      const win = window.open("", "_blank");
      try { const url = await S.openWorkerFile(d); if (win) win.location = url; else location.href = url; setTimeout(() => URL.revokeObjectURL(url), 60000); } catch (e) { win?.close(); toast(navigator.onLine ? "Couldn't open that file." : "Opening a document needs signal.", false); }
    });
  }, false, "file");
}
function empSheet(wid) {
  const w = S.worker(wid), set = S.settings(), prev = S.employmentOf(wid)[0];
  const f = { type: prev?.type || "seasonal", start: S.today(), end: "", job: prev?.job || "", payType: w.payType || "hourly", rate: prev?.rate || set.minWage, rateUnit: prev?.rateUnit || "hour", hoursWeek: prev?.hoursWeek || 45, note: "" };
  sheet(() => `<h3>Employment: ${esc(w.name)}</h3>
    <label>Type <select id="e-type">${optList(S.EMP_TYPES, f.type)}</select></label>
    <label>First day <input type="date" id="e-start" value="${f.start}"></label>
    <label>Last day <small>(empty = open-ended)</small> <input type="date" id="e-end" value="${f.end}"></label>
    <label>Job <input id="e-job" value="${esc(f.job)}" placeholder="e.g. General farm worker, Tractor driver"></label>
    <label>Pay <select id="e-pay">${optList([["hourly", "Hourly"], ["piece", "Piece work"], ["both", "Hourly and piece"]], f.payType)}</select></label>
    <div class="btns"><label>Rate (R) <input id="e-rate" inputmode="decimal" value="${f.rate}"></label><label>&nbsp;<select id="e-unit">${optList(S.RATE_UNITS, f.rateUnit)}</select></label></div>
    <label>Ordinary hours a week <input id="e-hours" inputmode="numeric" value="${f.hoursWeek}"></label>
    <label>Note <input id="e-note" placeholder="Optional"></label>
    <p class="muted small">A change (new season, new rate, new job) is a new line from its first day; earlier lines stay as history. The minimum wage is R${Number(set.minWage).toFixed(2)} an hour.</p>
    <div class="btns"><button id="e-ok" class="big">Save</button></div><button id="e-x" class="ghost">Cancel</button>`, () => {
    $("#e-x").onclick = () => workerFile(wid);
    $("#e-ok").onclick = async () => {
      const e = { workerId: wid, type: $("#e-type").value, start: $("#e-start").value, end: $("#e-end").value, job: $("#e-job").value, payType: $("#e-pay").value, rate: $("#e-rate").value.replace(",", "."), rateUnit: $("#e-unit").value, hoursWeek: $("#e-hours").value, note: $("#e-note").value };
      if ((e.type === "fixed" || e.type === "seasonal") && !e.end && !confirm("A seasonal or fixed-term line normally has a last day. Save without one?")) return;
      if (e.rateUnit === "hour" && +e.rate < set.minWage && !confirm(`R${e.rate} an hour is below the minimum wage (R${Number(set.minWage).toFixed(2)}). Save anyway?`)) return;
      // A line that is still running on the new first day ends the day before, so only one line applies on any day.
      const open = S.employmentOf(wid).find(x => x.start < e.start && (!x.end || x.end >= e.start));
      try {
        if (open) { const d = new Date(e.start + "T12:00:00"); d.setDate(d.getDate() - 1); await S.endEmployment(open.id, d.toLocaleDateString("en-CA"), "changed"); }
        await S.addEmployment(e); toast("Employment saved."); workerFile(wid);
      } catch (er) { toast(er.message, false); }
    };
  });
}
function endEmpSheet(wid, cur) {
  sheet(() => `<h3>End employment: ${esc(S.worker(wid).name)}</h3>
    <label>Last working day <input type="date" id="x-end" value="${S.today()}"></label>
    <label>Why <select id="x-why">${optList(S.END_REASONS, "ended")}</select></label>
    <p class="muted small">The line stays in their history. Mark them inactive under Edit details when they have left.</p>
    <div class="btns"><button id="x-ok" class="big">End</button></div><button id="x-x" class="ghost">Cancel</button>`, () => {
    $("#x-x").onclick = () => workerFile(wid);
    $("#x-ok").onclick = async () => { try { await S.endEmployment(cur.id, $("#x-end").value, $("#x-why").value); toast("Employment ended."); workerFile(wid); } catch (e) { toast(e.message, false); } };
  });
}
function docSheet(wid) {
  let file = null;
  sheet(() => `<h3>Add a document</h3>
    <label>What is it <select id="d-kind">${optList(S.DOC_KINDS, "contract")}</select></label>
    <label class="photo">${file ? `📄 ${esc(file.name)} <small>(${Math.round(file.size / 1024)} KB)</small>` : "📷 Take a photo or pick a PDF"}<input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" id="d-file" hidden></label>
    <label>Note <input id="d-note" placeholder="Optional, e.g. season 2026-27"></label>
    <p class="muted small">Stored with this worker's file. Only the office can open it.</p>
    <div class="btns"><button id="d-ok" class="big">Upload</button></div><button id="d-x" class="ghost">Cancel</button>`, () => {
    $("#d-x").onclick = () => workerFile(wid);
    $("#d-file").onchange = e => { file = e.target.files[0] || null; const k = $("#d-kind").value, n = $("#d-note").value; render(); $("#d-kind").value = k; $("#d-note").value = n; };
    $("#d-ok").onclick = async () => {
      if (!file) return toast("Pick the photo or PDF first.", false);
      const btn = $("#d-ok"); btn.disabled = true; btn.textContent = "Uploading…";
      try {
        const up = file.type.startsWith("image/") ? S.dataUrlToBlob(await S.shrinkPhoto(file)) : file;
        await S.uploadWorkerFile(wid, up, { kind: $("#d-kind").value, name: file.name, note: $("#d-note").value });
        toast("Document saved."); workerFile(wid);
      } catch (e) { toast(e.message, false); btn.disabled = false; btn.textContent = "Upload"; }
    };
  });
}
function logSheet(wid, kinds, back) {
  sheet(() => `<h3>Add to ${esc(S.worker(wid).name)}'s history</h3>
    <label>What <select id="l-kind">${optList(S.LOG_KINDS.filter(([k]) => kinds.includes(k)), kinds[0])}</select></label>
    <label>Date <input type="date" id="l-date" value="${S.today()}"></label>
    <label>Details <input id="l-text" placeholder="e.g. gumboots and gloves, size 8"></label>
    <p class="muted small">History can't be changed or deleted later; add a new line to correct it.</p>
    <div class="btns"><button id="l-ok" class="big">Save</button></div><button id="l-x" class="ghost">Cancel</button>`, () => {
    $("#l-x").onclick = back;
    $("#l-ok").onclick = async () => { try { await S.addLog(wid, $("#l-kind").value, $("#l-text").value, $("#l-date").value); toast("Saved."); back(); } catch (e) { toast(e.message, false); } };
  });
}

// ---------- roll call: the whole farm, any supervisor can mark anyone ----------
const ROLL = [["present", "Present", "P"], ["late", "Late", "L"], ["absent", "Absent", "A"], ["sick", "Sick", "S"], ["leave", "Leave", "Lv"]];
const farmRoll = () => U.day.days.roll?.roll || {};
let rollDraft = null, rollQ = "", rollFilter = "todo";
function rollHtml() {
  const saved = farmRoll(), key = U.farmId + U.date;
  if (rollDraft?.key !== key) rollDraft = { key, marks: {} };
  const ev = U.day.events, st = nowStatus([...new Set(ev.filter(e => e.workerId).map(e => e.workerId))], ev);
  const mark = id => rollDraft.marks[id] ?? saved[id] ?? (st[id] ? "present" : "");
  const all = S.state.workers.filter(w => w.active !== false && (!w.farmId || w.farmId === U.farmId)).sort((a, b) => a.name.localeCompare(b.name));
  const q = rollQ.toLowerCase();
  const list = all.filter(w => (!q || (w.name + " " + w.no).toLowerCase().includes(q)) && (rollFilter === "all" || (rollFilter === "todo" ? !saved[w.id] && !rollDraft.marks[w.id] : rollFilter === "mine" ? st[w.id]?.teamId === S.myCrew() : !!mark(w.id))));
  const counts = ROLL.map(([k, l]) => `${l} ${all.filter(w => mark(w.id) === k).length}`).join(" · ");
  const bad = all.filter(w => st[w.id] && ["absent", "sick", "leave"].includes(mark(w.id)));
  const dirty = Object.keys(rollDraft.marks).length;
  return `<div class="pad"><h2>Roll call <small>${U.day.days.roll?.rollAt ? `<span class="ok">last saved by ${esc(U.day.days.roll.rollName || "")}</span>` : "not saved yet"}</small></h2>
    <p class="muted small">Whole farm. Anyone scanned in is ticked present. ${counts} · not marked ${all.filter(w => !mark(w.id)).length}</p>
    ${bad.length ? `<p class="warn">Scanned in but marked away: ${bad.map(w => esc(w.name)).join(", ")}</p>` : ""}
    <input id="r-q" placeholder="Search name or number" value="${esc(rollQ)}">
    <div class="chips">${[["todo", "Not saved yet"], ["mine", "In my crew"], ["marked", "Marked"], ["all", "Everyone"]].map(([k, l]) => `<button class="chip ${rollFilter === k ? "on" : ""}" data-rf="${k}">${l}</button>`).join("")}</div>
    <div class="list">${list.map(w => `<div class="roll"><span>${esc(w.name)}${st[w.id] ? ` <small class='ok'>● ${st[w.id].teamId === S.myCrew() ? "in" : esc(S.teamName(st[w.id].teamId))}</small>` : ""}</span><span class="rb">${ROLL.map(([k, l, sh]) => `<button class="${mark(w.id) === k ? "on " + k : ""}" data-r="${w.id}|${k}" title="${l}">${sh}</button>`).join("")}</span></div>`).join("") || `<p class="muted">Nobody here.</p>`}</div>
    <button id="r-save" class="big" ${dirty || list.some(w => !saved[w.id] && mark(w.id)) ? "" : "disabled"}>Save roll call</button></div>`;
}
function wireRoll() {
  $("#r-q").oninput = e => { rollQ = e.target.value; const pos = e.target.selectionStart; render(); $("#r-q").focus(); $("#r-q").setSelectionRange(pos, pos); };
  document.querySelectorAll("[data-rf]").forEach(b => b.onclick = () => { rollFilter = b.dataset.rf; render(); });
  document.querySelectorAll("[data-r]").forEach(b => b.onclick = () => { const [id, k] = b.dataset.r.split("|"); const cur = rollDraft.marks[id] ?? farmRoll()[id]; rollDraft.marks[id] = cur === k ? "" : k; render(); });
  $("#r-save").onclick = () => {
    // Save what was tapped, plus the scanned-in people shown as present that nobody saved yet.
    const ev = U.day.events, st = nowStatus([...new Set(ev.filter(e => e.workerId).map(e => e.workerId))], ev), saved = farmRoll();
    const marks = { ...rollDraft.marks };
    Object.keys(st).forEach(id => { if (st[id] && !saved[id] && marks[id] === undefined) marks[id] = "present"; });
    S.saveRoll(U.farmId, U.date, marks).catch(e => toast(e.message, false));
    rollDraft.marks = {}; toast(`Roll call saved (${Object.keys(marks).length} people).`); render();
  };
}

// ---------- close the day ----------
function dayRows(teamKey, events = U.day.events, roll = U.day.days.roll?.roll || {}) {
  const ids = [...new Set(events.filter(e => e.workerId).map(e => e.workerId))];
  const date = events.find(e => e.date)?.date || U.date;
  return buildDay(ids, events, { ...S.settings(), blockShapes: S.blockShapes(U.farmId) }, roll, S.state.rates, date).filter(r => r.segs.some(s => s.teamId === teamKey) || Object.values(r.pieces).some(p => p.teamId === teamKey))
    // A worker still working in ANOTHER team is that team's business: no "no clock-out" here, and this team never clocks them out.
    .map(r => ({ ...r, issues: r.issues.filter(i => (i.code !== "noOut" || r.segs.some(s => s.to == null && s.teamId === teamKey)) && (i.code !== "noAct" || r.segs.some(s => !s.act && s.teamId === teamKey))) }));
}
function closeHtml() {
  const rows = dayRows(U.teamKey), day = U.day.days[U.teamKey] || {};
  const issues = rows.filter(r => r.issues.length), set = S.settings();
  const status = day.status === "approved" ? `<span class="ok">Approved by ${esc(day.approvedName || "")}</span>` : day.status === "closed" ? `<span class="ok">Closed by ${esc(day.closedName || "")}</span>` : "Open";
  return `<div class="pad"><h2>Close the day <small>${status}</small></h2>
    <p class="muted small">${rows.length} people · ${issues.length} to check · paid time = yard IN to OUT; breaks between are not paid. Up to ${set.travelMax} min from the yard scan to the block scan counts as travel.</p>
    ${!U.day.days.roll?.rollAt ? `<p class="warn">Roll call is not saved yet today.</p>` : ""}
    ${issues.length ? `<h3>To check</h3><div class="list">${issues.map(r => `<div class="card bad"><b>${esc(wname(r.workerId))}</b> <small>${fmtMins(r.total)}</small>${r.issues.map(i => `<div class="issue">⚠ ${esc(i.text)} ${i.loc ? `<a href="${mapLink(i.loc)}" target="_blank" rel="noopener">📍 map</a>` : ""} ${fixBtn(r, i)}</div>`).join("")}</div>`).join("")}</div>
      ${issues.some(r => r.issues.some(i => i.code === "noOut")) ? `<label>Clock out everyone without a clock-out at <input type="time" id="c-t" value="${nowHM()}"></label><button id="c-allout" class="ghost">Apply to all</button>` : ""}` : `<p class="ok">✔ Every day adds up.</p>`}
    ${rows.some(r => r.pieceUnits) ? `<p class="small">Piece work: ${rows.reduce((a, r) => a + r.pieceUnits, 0)} units · ${R(rows.reduce((a, r) => a + r.pieceAmount, 0))}${rows.some(r => r.topUp) ? ` · <span class="err">${rows.filter(r => r.topUp).length} below minimum wage (payroll tops up)</span>` : ""}</p>` : ""}
    <h3>Everyone</h3><div class="list">${rows.map(r => `<details class="card"><summary><b>${esc(wname(r.workerId))}</b> <span>${fmtMins(r.total)}${r.travel ? ` <small>(travel ${fmtMins(r.travel)})</small>` : ""}${r.pieceUnits ? ` <small>· ${esc(countText(Object.values(r.pieces).reduce((m, p) => (m[p.unit] = (m[p.unit] || 0) + p.qty, m), {})))} · ${R(r.pieceAmount)}</small>` : ""}</span></summary>
      ${Object.values(r.pieces).map(p => `<div class="seg-row">${p.qty} ${esc(unitWord(p.unit, p.qty))} · block ${esc(p.block || "–")} · ${esc(S.actName(p.act))} · ${p.rate == null ? `<span class="err">no rate</span>` : `${R(p.rate)} = ${R(p.amount)}`}</div>`).join("")}
      ${r.topUp ? `<div class="seg-row err">Below minimum wage: ${fmtMins(r.total)} h × ${R(S.settings().minWage)} = ${R(r.minPay)}. Top-up ${R(r.topUp)} by payroll.</div>` : ""}
      ${r.att.length ? `<div class="seg-row"><b>Paid:</b> ${r.att.map(a => `${hhmm(a.from)}–${a.to ? hhmm(a.to) : "…"}`).join(", ")}${r.breaks.length ? ` <small>(breaks ${r.breaks.map(b => b.mins + " min").join(", ")}, not paid)</small>` : ""}</div>` : ""}
      ${r.notes.map(n => `<div class="seg-row muted small">ℹ ${esc(n.text)}</div>`).join("")}
      ${r.segs.map(s => `<div class="seg-row">${hhmm(s.from)}–${s.to ? hhmm(s.to) : "…"} · ${esc(posText(s))}${s.teamId !== U.teamKey ? ` <small>${esc(S.teamName(s.teamId))}</small>` : ""}</div>`).join("") || `<div class="muted small">No scans. Roll call: ${esc(r.roll || "–")}</div>`}</details>`).join("")}</div>
    ${day.status === "approved" ? "" : `<button id="c-close" class="big">${day.status === "closed" ? "Close again (after changes)" : "Close the day"}</button>`}
    ${S.isOffice() && day.status === "closed" ? `<button id="c-appr" class="big ok">Approve for payroll</button>` : ""}</div>`;
}
const fixBtn = (r, i) => i.code === "noOut" ? `<button class="mini" data-fix="out|${r.workerId}">Clock out…</button>` : i.code === "unalloc" ? `<button class="mini" data-fix="book|${r.workerId}|${i.from}">Book to a block…</button>` : "";
function wireClose() {
  document.querySelectorAll("[data-fix]").forEach(b => b.onclick = () => {
    const [k, wid, from, to] = b.dataset.fix.split("|");
    if (k === "out") sheet(() => `<h3>Clock out ${esc(wname(wid))}</h3><label>Time <input type="time" id="x-t" value="${nowHM()}"></label><label>Reason <input id="x-n" placeholder="e.g. forgot to scan out"></label><button id="x-ok" class="big">Save</button><button id="x-x" class="ghost">Cancel</button>`, () => {
      $("#x-x").onclick = closeSheet;
      $("#x-ok").onclick = () => { const n = $("#x-n").value.trim(); if (!n) return toast("Type a reason.", false); const st = nowStatus([wid], U.day.events)[wid]; S.addEvent({ kind: "out", farmId: U.farmId, date: U.date, workerId: wid, teamId: st && st.teamId !== YARD ? st.teamId : "", at: timeOf($("#x-t").value), manual: true, note: n }); closeSheet(); };
    });
    if (k === "book") moveOneSheet(wid, +from);
  });
  $("#c-allout") && ($("#c-allout").onclick = () => { const at = timeOf($("#c-t").value); dayRows(U.teamKey).filter(r => r.issues.some(i => i.code === "noOut")).forEach(r => { const st = nowStatus([r.workerId], U.day.events)[r.workerId]; S.addEvent({ kind: "out", farmId: U.farmId, date: U.date, workerId: r.workerId, teamId: st && st.teamId !== YARD ? st.teamId : "", at, manual: true, note: "Clocked out at day end" }); }); toast("Done."); });
  $("#c-close") && ($("#c-close").onclick = () => {
    const rows = dayRows(U.teamKey), left = rows.filter(r => r.issues.length).length;
    if (left && !confirm(`${left} people still have something to check. Close anyway? The office will see them.`)) return;
    S.setDayStatus(U.farmId, U.date, U.teamKey, "closed", { people: rows.length, issues: left, minutes: rows.reduce((a, r) => a + r.total, 0) }); toast("Day closed. Thank you!");
  });
  $("#c-appr") && ($("#c-appr").onclick = () => { S.setDayStatus(U.farmId, U.date, U.teamKey, "approved"); toast("Approved."); });
}

// ---------- office ----------
function officeHtml() {
  const tabs = [["days", "Days"], ["export", "Export"], ["rates", "Piece rates"], ["tags", "Block tags"], ["settings", "Settings"]].concat(S.isOwner() ? [["access", "People & access"]] : []);
  const t = U.officeTab;
  return `<div class="pad"><div class="chips">${tabs.map(([k, l]) => `<button class="chip ${t === k ? "on" : ""}" data-ot="${k}">${l}</button>`).join("")}</div>
    ${t === "days" ? officeDays() : t === "export" ? officeExport() : t === "rates" ? officeRates() : t === "tags" ? officeTags() : t === "settings" ? officeSettings() : officeAccess()}</div>`;
}
function officeDays() {
  const ev = U.day.events, roll = U.day.days.roll?.roll || {};
  const keys = [...new Set([...ev.map(e => e.teamId).filter(Boolean), YARD, ...Object.keys(U.day.days).filter(k => k !== "roll")])];
  const list = keys.map(k => { const d = U.day.days[k] || {}, rows = dayRows(k, ev, roll); return { t: { name: S.teamName(k) }, k, d, rows, issues: rows.filter(r => r.issues.length).length, mins: rows.reduce((a, r) => a + r.total, 0) }; }).filter(x => x.rows.length || x.d.status);
  const worked = new Set(ev.filter(e => e.workerId && e.kind !== "void").map(e => e.workerId));
  const noScan = Object.entries(roll).filter(([id, v]) => (v === "present" || v === "late") && !worked.has(id)).map(([id]) => wname(id));
  return `<label>Day <input type="date" id="o-date" value="${U.date}" max="${S.today()}"></label><p class="small">${U.day.days.roll?.rollAt ? `<span class="ok">✔ Roll call saved by ${esc(U.day.days.roll.rollName || "")}</span>` : `<span class="err">No roll call saved for this day yet.</span>`}</p><p class="muted small">Each supervisor closes their crew's day; approve each one before payroll.</p>
    ${noScan.length ? `<p class="warn">Marked present on the roll call but never scanned: ${noScan.map(esc).join(", ")}</p>` : ""}
    <div class="list">${list.map(x => `<div class="card ${x.issues ? "bad" : ""}"><b>${esc(x.t.name)}</b> <small>${x.rows.length} people · ${fmtMins(x.mins)} h${x.issues ? ` · ⚠ ${x.issues} to check` : ""}</small>
      <div class="small">${x.d.status === "approved" ? `<span class="ok">✔ Approved by ${esc(x.d.approvedName)}</span>` : x.d.status === "closed" ? `Closed by ${esc(x.d.closedName)}` : "Still open"}</div>
      <div class="btns"><button class="mini" data-open="${x.k}">Open</button>${x.d.status === "closed" ? `<button class="mini ok" data-appr="${x.k}">Approve</button>` : ""}</div></div>`).join("") || `<p class="muted">No clocking on this day yet.</p>`}</div>
    ${list.filter(x => x.d.status === "closed" && !x.issues).length > 1 ? `<button id="o-apprall" class="big">Approve all closed days without problems</button>` : ""}`;
}
function officeExport() {
  const from = LS.get("exFrom", S.today()), to = LS.get("exTo", S.today());
  return `<label>From <input type="date" id="e-from" value="${from}"></label><label>To <input type="date" id="e-to" value="${to}"></label>
    <label class="check"><input type="checkbox" id="e-all"> Include days not approved yet</label>
    <button id="e-pay" class="big">Payroll CSV</button><p class="muted small">One line per worker per day: first in, last out, paid hours (yard scans only), unpaid breaks, piece work and minimum wage top-up. For SimplePay.</p>
    <button id="e-cost" class="big ghost">Costing CSV</button><p class="muted small">The same hours split by crew, block and activity, plus piece work. Adds up exactly to the payroll hours.</p>
    <p class="muted small" id="e-msg"></p>`;
}
function officeRates() {
  const live = S.state.rates.filter(r => r.active !== false), old = S.state.rates.filter(r => r.active === false);
  const line = r => `<div class="row flat"><span><b>${R(r.rate)}</b> per ${esc(r.unit)} <small>${r.block ? "block " + esc(r.block) : "all blocks"} · ${r.act ? esc(S.actName(r.act)) : "all activities"} · from ${esc(r.from)}</small></span>${r.active !== false ? `<button class="mini" data-endrate="${r.id}">End</button>` : ""}</div>`;
  return `<p>Rates per unit, with a start date. To change a rate, add a new one from the new date: old days keep the rate that applied then. A rate for a block beats one for an activity, which beats a general rate.</p>
    <label>Unit <select id="rt-unit">${S.settings().units.map(u => `<option>${esc(u)}</option>`).join("")}</select></label>
    <label>Block (optional) <select id="rt-block"><option value="">All blocks</option>${S.farmBlocks(U.farmId).map(b => `<option>${esc(b.code)}</option>`).join("")}</select></label>
    <label>Activity (optional) <select id="rt-act"><option value="">All activities</option>${S.activeActs().map(a => `<option value="${a.id}">${esc(a.label)}</option>`).join("")}</select></label>
    <label>Rate in rand per unit <input id="rt-rate" type="number" step="0.01" min="0" inputmode="decimal"></label>
    <label>Starts on <input id="rt-from" type="date" value="${S.today()}"></label>
    <button id="rt-add" class="big">Add rate</button>
    <h3>Rates in use</h3><div class="list">${live.map(line).join("") || `<p class="muted">No rates yet.</p>`}</div>
    ${old.length ? `<h3>Ended</h3><div class="list dim">${old.map(line).join("")}</div>` : ""}`;
}
function officeSettings() {
  const s = S.settings();
  return `<label>Time allowed from the yard scan to the block scan (minutes) <input type="number" id="s-travel" value="${s.travelMax}" min="5" max="180"></label>
    <p class="muted small">Booked as travel. Longer than this is flagged as "not on a block" for the supervisor to book.</p>
    <label class="check"><input type="checkbox" id="s-gps" ${s.gps !== false ? "checked" : ""}> Save the phone's location with each scan</label>
    <p class="muted small">Workers must be told that scan locations are recorded (POPIA). The scan point never saves a location.</p>
    <label>Flag a block scan further than this from the block (metres) <input type="number" id="s-far" value="${s.farMax}" min="25" max="2000"></label>
    <p class="muted small">Uses the block outlines in Farm Master Data › Map Features.</p>
    <label>Flag days longer than (hours) <input type="number" id="s-day" value="${s.dayMax}" min="4" max="24"></label>
    <label>Minimum wage (rand per hour) <input type="number" id="s-min" value="${s.minWage}" step="0.01" min="0"></label>
    <label>Piece work units, separated by commas <input id="s-units" value="${esc(s.units.join(", "))}"></label>
    <button id="s-save" class="big">Save settings</button><p class="muted small">Rules apply the same way every day, to every team.</p>`;
}
let staffQ = "", staffAll = false;
function officeAccess() {
  const roleName = p => ["owner", "manager"].includes(p.role) ? "Office (" + p.role + ")" : ({ supervisor: "Supervisor", office: "Office", scanpoint: "Scan point" })[p.clock] || "No Clock access";
  const list = S.state.staff.filter(p => (staffAll || p.active !== false) && (!staffQ || (p.name + " " + p.staffId).toLowerCase().includes(staffQ.toLowerCase())));
  return `<p>Everyone who signs in to dreem Clock (the same accounts as dreem Chat: one staff ID and PIN for both). Only the owner changes this.</p>
    <button id="a-new" class="big">＋ Add a person</button>
    <input id="a-q" placeholder="Search name or staff ID" value="${esc(staffQ)}">
    <label class="check"><input type="checkbox" id="a-all" ${staffAll ? "checked" : ""}> Show people who left</label>
    <div class="list">${list.map(p => `<button class="row ${p.active === false ? "dim" : ""}" data-staff="${p.id}"><b>${esc(p.name)}</b><small>${esc(p.staffId || "")} · ${esc(roleName(p))}${p.clockAdd ? " · adds workers" : ""}${p.clockContract ? " · issues contracts" : ""}${p.active === false ? " · left" : ""}</small></button>`).join("") || `<p class="muted">Nobody here.</p>`}</div>
    <p class="muted small"><b>Supervisor:</b> scans at the yard and on their blocks. <b>Office:</b> approves days, edits workers, exports. <b>Scan point:</b> a gate phone or office tablet that only records yard scans and can't see names or hours. Owner and managers are always office.</p>`;
}
function staffSheet(p) {
  const isNew = !p, f = p ? { ...p } : { name: "", staffId: "", clock: "supervisor", clockAdd: false, clockContract: false };
  const fixed = p && ["owner", "manager"].includes(p.role);
  sheet(() => `<h3>${isNew ? "Add a person" : esc(f.name)}</h3>
    ${isNew ? `<label>Full name <input id="sp-name" autocapitalize="words" value="${esc(f.name)}"></label>
      <label>Staff ID (what they type to sign in) <input id="sp-id" autocapitalize="none" value="${esc(f.staffId)}" placeholder="e.g. pieter"></label>
      <label>6-digit PIN <input id="sp-pin" inputmode="numeric" maxlength="6" placeholder="Give it to them in person"></label>`
      : `<p class="muted small">Staff ID ${esc(f.staffId || "")}${f.createdIn === "clock" ? " · added in Clock" : ""}</p>`}
    ${fixed ? `<p>${esc(f.role)}: always office in Clock.</p>` : `<label>Clock access <select id="sp-clock">${[["", "No Clock access"], ["supervisor", "Supervisor"], ["office", "Office"], ["scanpoint", "Scan point (gate phone or tablet)"]].map(([k, l]) => `<option value="${k}" ${(f.clock || "") === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>`}
    <label class="check"><input type="checkbox" id="sp-add" ${f.clockAdd ? "checked" : ""}> Can add new workers <small>(the office always can)</small></label>
    <label class="check"><input type="checkbox" id="sp-con" ${f.clockContract ? "checked" : ""}> Can issue contracts</label>
    <div class="btns"><button id="sp-ok" class="big">${isNew ? "Add" : "Save"}</button></div>
    ${!isNew && f.id !== S.state.user.uid ? `<div class="btns"><button id="sp-pin2" class="ghost">New PIN</button><button id="sp-act" class="ghost">${f.active === false ? "Bring back" : "Has left (switch off sign-in)"}</button></div>` : ""}
    <button id="sp-x" class="ghost">Cancel</button>`, () => {
    $("#sp-x").onclick = closeSheet;
    $("#sp-ok").onclick = async () => {
      const ticks = { clockAdd: $("#sp-add").checked, clockContract: $("#sp-con").checked };
      const clock = $("#sp-clock") ? $("#sp-clock").value : f.clock;
      try {
        if (isNew) {
          const comps = (await S.companies()).map(c => c.id);
          await S.addStaff({ name: $("#sp-name").value, staffId: $("#sp-id").value, pin: $("#sp-pin").value, clock, ...ticks, companyIds: comps });
          toast(`${$("#sp-name").value.trim()} added. They sign in with staff ID and PIN.`);
        } else { await S.updateStaff(f.id, { ...(fixed ? {} : { clock: clock || null }), ...ticks }); toast("Saved."); }
        closeSheet();
      } catch (e) { toast(e.message, false); }
    };
    $("#sp-pin2") && ($("#sp-pin2").onclick = async () => {
      const pin = prompt(`New 6-digit PIN for ${f.name}:`); if (!pin) return;
      try { await S.resetPin(f.id, pin.trim()); toast("PIN changed. Give it to them in person."); } catch (e) { toast(e.message, false); }
    });
    $("#sp-act") && ($("#sp-act").onclick = async () => {
      const off = f.active !== false;
      if (off && !confirm(`${f.name} can no longer sign in to Clock or Chat. Their records stay. Go ahead?`)) return;
      try { await S.updateStaff(f.id, { active: !off }); toast(off ? "Sign-in switched off." : "Welcome back."); closeSheet(); } catch (e) { toast(e.message, false); }
    });
  });
}
function wireOffice() {
  document.querySelectorAll("[data-ot]").forEach(b => b.onclick = () => { U.officeTab = b.dataset.ot; stopScan(); render(); });
  $("#o-date") && ($("#o-date").onchange = e => { U.date = e.target.value || S.today(); render(); });
  document.querySelectorAll("[data-open]").forEach(b => b.onclick = () => { U.teamKey = b.dataset.open; U.view = "close"; render(); });
  document.querySelectorAll("[data-appr]").forEach(b => b.onclick = () => { S.setDayStatus(U.farmId, U.date, b.dataset.appr, "approved"); toast("Approved."); });
  $("#o-apprall") && ($("#o-apprall").onclick = () => { Object.entries(U.day.days).forEach(([k, d]) => { if (k !== "roll" && d?.status === "closed" && !dayRows(k).some(r => r.issues.length)) S.setDayStatus(U.farmId, U.date, k, "approved"); }); toast("Approved."); });
  $("#e-pay") && ($("#e-pay").onclick = () => exportCsv("pay"));
  $("#e-cost") && ($("#e-cost").onclick = () => exportCsv("cost"));
  $("#t-scan") && ($("#t-scan").onclick = async () => {
    try { await startScan(serial => { beep(true); stopScan(); tagSheet(serial); }, m => toast(m, false)); toast("Tap the block tag on the back of the phone."); }
    catch (e) { toast(e.message, false); const s = prompt("No NFC here. Type the tag's serial number to link it by hand:"); if (s) tagSheet(normSerial(s)); }
  });
  $("#s-save") && ($("#s-save").onclick = () => {
    const units = [...new Set($("#s-units").value.split(",").map(u => u.trim().toLowerCase()).filter(Boolean))].slice(0, 12);
    S.saveSettings({ gps: $("#s-gps").checked, farMax: Math.min(2000, Math.max(25, +$("#s-far").value || 100)), travelMax: Math.min(180, Math.max(5, +$("#s-travel").value || 30)), dayMax: Math.max(4, +$("#s-day").value || 12), minWage: Math.max(0, Math.round((+$("#s-min").value || 0) * 100) / 100), units: units.length ? units : ["bin"] }); toast("Settings saved.");
  });
  $("#rt-add") && ($("#rt-add").onclick = async () => { try { await S.saveRate({ unit: $("#rt-unit").value, block: $("#rt-block").value, act: $("#rt-act").value, rate: $("#rt-rate").value, from: $("#rt-from").value }); toast("Rate added."); } catch (e) { toast(e.message, false); } });
  document.querySelectorAll("[data-endrate]").forEach(b => b.onclick = () => { if (confirm("End this rate? Days already worked keep it; new counts won't use it.")) S.endRate(b.dataset.endrate); });
  $("#a-new") && ($("#a-new").onclick = () => staffSheet(null));
  $("#a-q") && ($("#a-q").oninput = e => { staffQ = e.target.value; const pos = e.target.selectionStart; render(); $("#a-q").focus(); $("#a-q").setSelectionRange(pos, pos); });
  $("#a-all") && ($("#a-all").onchange = e => { staffAll = e.target.checked; render(); });
  document.querySelectorAll("[data-staff]").forEach(b => b.onclick = () => staffSheet(S.state.staff.find(p => p.id === b.dataset.staff)));
}
function tagSheet(serial) {
  const cur = S.state.tags[serial];
  sheet(() => `<h3>Block tag</h3><p class="muted small">Tag ${esc(serial)}${cur ? ` · now ${esc(cur.block)}` : ""}</p><label>Block <select id="g-b">${S.farmBlocks(U.farmId).map(b => `<option ${b.code === cur?.block ? "selected" : ""}>${esc(b.code)}</option>`).join("")}</select></label>
    <button id="g-ok" class="big">Save</button><button id="g-x" class="ghost">Cancel</button>`, () => {
    $("#g-x").onclick = closeSheet;
    $("#g-ok").onclick = () => { S.saveTag(serial, U.farmId, $("#g-b").value); U.sheet = null; toast("Tag saved."); render(); };
  });
}
async function exportCsv(kind) {
  const from = $("#e-from").value, to = $("#e-to").value, all = $("#e-all").checked;
  if (!from || !to || from > to) return toast("Pick the dates.", false);
  LS.set("exFrom", from); LS.set("exTo", to); $("#e-msg").textContent = "Fetching…";
  try {
    const { events, days } = await S.rangeData(U.farmId, from, to);
    const cost = [], pay = [], skipped = [];
    [...new Set(events.map(e => e.date))].sort().forEach(date => {
      const evD = events.filter(e => e.date === date);
      S.noteCrews(evD);
      const rollD = days.find(x => x.date === date && x.teamId === "roll")?.roll || {};
      const ids = [...new Set(evD.filter(e => e.workerId).map(e => e.workerId))];
      const rows = buildDay(ids, evD, S.settings(), rollD, S.state.rates, date);
      const status = k => days.find(x => x.date === date && x.teamId === k)?.status || "open";
      // A worker's day is approved for payroll when every crew they worked in that day is approved.
      const personStatus = {};
      rows.forEach(r => {
        const crews = [...new Set([...r.segs.map(s => s.teamId), ...Object.values(r.pieces).map(p => p.teamId)].filter(Boolean))];
        const sts = crews.map(status);
        personStatus[r.workerId] = sts.length && sts.every(x => x === "approved") ? "approved" : sts.some(x => x === "open") || !sts.length ? "open" : "closed";
      });
      const keep = rows.filter(r => all || personStatus[r.workerId] === "approved");
      if (keep.length < rows.filter(r => r.scanned || r.pieceUnits).length) skipped.push(`${date} (${rows.filter(r => (r.scanned || r.pieceUnits) && !keep.includes(r)).length} people)`);
      pay.push({ date, rows: keep, status: personStatus });
      // Costing: one block per crew, only the part of each day spent in that crew, so nobody is counted twice.
      [...new Set(keep.flatMap(r => [...r.segs.map(s => s.teamId), ...Object.values(r.pieces).map(p => p.teamId)]).filter(Boolean))].forEach(k => {
        const part = keep.map(r => ({ ...r, byAct: Object.fromEntries(Object.entries(r.byAct).filter(([key]) => key.startsWith(k + "|"))), pieces: Object.fromEntries(Object.entries(r.pieces).filter(([key]) => key.startsWith(k + "|"))) }))
          .filter(r => Object.keys(r.byAct).length || Object.keys(r.pieces).length);
        if (part.length) cost.push({ date, status: status(k), rows: part });
      });
    });
    const names = Object.fromEntries(S.state.workers.map(w => [w.id, w]));
    names.__acts = Object.fromEntries(S.state.acts.map(a => [a.id, a.code ? `${a.code} ${a.label}` : a.label])); names.__acts.travel = "Travel";
    names.__teams = Object.fromEntries([...new Set(events.map(e => e.teamId).filter(Boolean)), YARD].map(k => [k, S.teamName(k)]));
    const csv = kind === "pay" ? payrollLines(pay, names) : csvLines(cost, names);
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = `dreem-clock_${kind === "pay" ? "payroll" : "costing"}_${from}_${to}.csv`; a.click();
    $("#e-msg").textContent = `${csv.split("\n").length - 1} lines.${skipped.length ? ` Left out (not approved yet): ${skipped.join(", ")}` : ""}`;
  } catch (e) { $("#e-msg").textContent = "Couldn't fetch: " + e.message; }
}

// ---------- scan point: a gate phone or office tablet that only records yard scans ----------
// It never reads names, hours or scans (the database rules don't let it), so it only says "scanned".
// IN or OUT is worked out later from all phones' scans in time order.
const SP = { recent: LS.get("sp-recent", []), last: {} };
function renderScanPoint() {
  if ((S.state.ready & S.READY_SCANPOINT) !== S.READY_SCANPOINT) { app.innerHTML = `<div class="splash">dreem Clock<br><small>Loading…</small></div>`; return; }
  if (!U.farmId && S.state.farms.length === 1) U.farmId = S.state.farms[0].id;
  if (!U.farmId) { app.innerHTML = `<header><div><b>dreem Clock</b> <small>Scan point</small></div></header><main>${pickFarmHtml()}</main>`; return wirePickFarm(); }
  const today = SP.recent.filter(r => r.date === S.today());
  const nfc = nfcSupported(), pending = !navigator.onLine;
  app.innerHTML = `<header><div><b>dreem Clock</b> <small>Scan point · ${esc(S.state.farms.find(f => f.id === U.farmId)?.name || "")}</small></div><div>${pending ? `<span class="sync off">✈ Offline – scans are kept</span>` : `<span class="sync ok">● Online</span>`}<button class="icon" id="menu">☰</button></div></header>
    <main><div class="pad center kiosk">
      <div id="sp-flash" class="flash ${SP.flash?.ok === false ? "bad" : SP.flash ? "ok" : ""}">${SP.flash ? esc(SP.flash.text) : "Tap your card"}</div>
      <p class="muted">Morning, lunch and home time. The first tap clocks you in, the next tap clocks you out.</p>
      ${nativeNfc() ? "" : `<button id="scan" class="big ${scanning() ? "live" : ""}">${scanning() ? "📶 Ready – tap cards" : nfc ? "📶 Start scanning cards" : "📶 NFC not available on this device"}</button>`}
      <p class="small">${today.length} ${today.length === 1 ? "scan" : "scans"} on this scan point today</p></div></main>`;
  $("#menu").onclick = () => { if (confirm("Sign this scan point out?")) { clearTimeout(SP.t); SP.flash = null; stopScan(); S.signOutNow(); } };
  $("#scan") && ($("#scan").onclick = toggleScanPoint);
  if (nativeNfc() && !scanning() && !U.nfcTried) { U.nfcTried = true; toggleScanPoint(); }
}
async function toggleScanPoint() {
  if (scanning()) { stopScan(); return renderScanPoint(); }
  try { await startScan(onScanPointTag, msg => spFlash(msg, false)); renderScanPoint(); }
  catch (e) { toast(e.name === "NotAllowedError" ? "Allow NFC for dreem Clock in Chrome, then try again." : e.message, false); if (e.name === "NfcOff") openNfcSettings(); }
}
function spFlash(text, ok = true) {
  beep(ok); SP.flash = { text, ok }; renderScanPoint();
  clearTimeout(SP.t); SP.t = setTimeout(() => { SP.flash = null; if (S.state.user && S.isScanPoint()) renderScanPoint(); }, ok ? 2500 : 4000);
}
function onScanPointTag(serial) {
  serial = normSerial(serial);
  const wid = S.state.cards[serial];
  if (!wid) return spFlash("✖ Card not known – see the office", false);
  const at = Date.now();
  if (at - (SP.last[wid] || 0) < DUP_MS) return spFlash(`✔ Already scanned at ${hhmm(SP.last[wid])}`);
  SP.last[wid] = at;
  S.addEvent({ kind: "att", farmId: U.farmId, date: S.today(), workerId: wid, at, note: "Scan point" });
  SP.recent = [...SP.recent.filter(r => r.date === S.today()), { date: S.today(), at }].slice(-2000); LS.set("sp-recent", SP.recent);
  spFlash(`✔ Scanned ${hhmm(at)}`);
}
