// dreem Clock – turns raw scans into each worker's day. Pure logic: no Firebase, no DOM,
// so it runs the same on the phone, in the office and in tests (node js/day.test.mjs).
//
// Two layers run side by side (Leonard, 12 Dec 2026):
//   ATTENDANCE (pay): yard scans on ANY phone or the office scan point. The first tap clocks in, the next clocks out,
//     in time order across all phones. The gap between an OUT and the next IN (lunch, however long) is never paid.
//   ALLOCATION (costing): the supervisor's block scan puts a person on his crew at the crew's block and activity.
//     A block scan never clocks anyone out. Each person's paid time is split along the crew's timeline, so
//     costing always adds up to exactly the paid hours.
//
// Events (orgs/{org}/clockEvents, never changed or deleted once written):
//   kind "att"  yard scan, any phone or scan point {workerId}: toggles in/out
//   kind "in"   block scan: joins the crew {workerId, teamId}; clocks in too if the yard scan was missed
//   kind "out"  clock out (typed by a supervisor or at day end) {workerId}
//   kind "team" the supervisor set where the whole crew works {teamId, block, act}; act "travel" = between blocks
//   kind "move" one worker moved on their own {workerId, block, act, teamId?}
//   kind "void" cancels an earlier event {ref: eventId, note}
//   kind "piece" units handed in (bins, bags, crates…) {workerId, teamId, block, act, unit, qty}
//   (kind "gapok" from version 5 and earlier is ignored: breaks are never paid now.)
// Every event has `at` = the phone's clock in ms when it was scanned (scan time rules, not sync time).

export const TRAVEL = "travel";
export const YARD = "yard";          // clocked in but not on a crew yet (between the yard scan and the block scan)
export const DUP_MS = 2 * 60000;     // the same card again within 2 minutes, on any phone, counts once

const byTime = (a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id));
const hm = ms => { const d = new Date(ms); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };

// Where each crew was working at any moment: sorted "team" events per crew.
function teamTimeline(events) {
  const t = {};
  events.filter(e => e.kind === "team").sort(byTime).forEach(e => (t[e.teamId] ||= []).push(e));
  return t;
}
function teamAt(tl, teamId, at) {
  let pos = null;
  for (const e of tl[teamId] || []) { if (e.at <= at) pos = e; else break; }
  return pos ? { block: pos.block || "", act: pos.act || "" } : { block: "", act: "" };
}

// Drop voided events.
export function liveEvents(events) {
  const voided = new Set(events.filter(e => e.kind === "void").map(e => e.ref));
  return events.filter(e => e.kind !== "void" && !voided.has(e.id));
}

// One worker's day.
//   att:  attendance periods {from, to (null = still in), src "yard"|"block"} – this is what is paid
//   segs: where that time went {teamId, block, act, from, to}; teamId YARD = not on a crew yet
//   transfers between crews, and notes (e.g. clocked in at the block without a yard scan)
export function workerDay(workerId, allEvents, tl = teamTimeline(liveEvents(allEvents))) {
  const events = liveEvents(allEvents);
  const mine = events.filter(e => e.workerId === workerId && ["att", "in", "out", "move"].includes(e.kind));
  const timeline = [...mine, ...events.filter(e => e.kind === "team")].sort(byTime);
  const att = [], segs = [], transfers = [], notes = [];
  let present = null, lastChange = -Infinity, team = null, cur = null;
  const closeSeg = at => { if (cur) { cur.to = at; if (cur.to > cur.from) segs.push(cur); cur = null; } };
  const openSeg = (at, block, act, by) => { cur = { teamId: team || YARD, block, act, from: at, to: null, by: by || "" }; };
  const start = (at, src) => { present = { from: at, to: null, src }; att.push(present); lastChange = at; };
  const end = at => { closeSeg(at); present.to = at; present = null; team = null; lastChange = at; };
  for (const e of timeline) {
    if (e.kind === "team") {
      if (present && team && e.teamId === team) { closeSeg(e.at); openSeg(e.at, e.block || "", e.act || "", e.by); }
      continue;
    }
    if (e.kind === "att") {
      if (e.at - lastChange < DUP_MS) continue;               // double tap on the same or another phone
      if (!present) { start(e.at, "yard"); team = null; openSeg(e.at, "", TRAVEL, e.by); }
      else end(e.at);
    } else if (e.kind === "in") {
      if (!present) {
        if (att.length && e.at - lastChange < DUP_MS) continue; // tapped a block phone straight after clocking out
        start(e.at, "block");
        notes.push({ code: "noYard", at: e.at, text: `Clocked in at the block at ${hm(e.at)} (no yard scan)` });
      } else if (team === e.teamId) continue;                  // already in this crew
      else if (team) transfers.push({ workerId, from: team, to: e.teamId, at: e.at });
      closeSeg(e.at); team = e.teamId;
      const pos = teamAt(tl, team, e.at);
      openSeg(e.at, e.block || pos.block, e.act || pos.act, e.by);
    } else if (e.kind === "out") {
      if (present) end(e.at);
    } else if (e.kind === "move" && present) {
      closeSeg(e.at); if (!team && e.teamId && e.teamId !== YARD) team = e.teamId;
      openSeg(e.at, e.block || "", e.act || "", e.by);
    }
  }
  if (cur) segs.push(cur);
  return { workerId, att, segs, transfers, notes };
}

const mins = s => s.to == null ? 0 : Math.round((s.to - s.from) / 60000);

// Time between the yard scan and the block scan: booked to the crew the person then joined, as travel if it is
// short, as "not on a block" (and flagged) if it is longer than travelMax minutes.
function placeYardTime(segs, travelMax) {
  const s = segs.map(x => ({ ...x }));
  for (let i = 0; i < s.length; i++) {
    if (s[i].teamId !== YARD || s[i].to == null) continue;
    const nx = s[i + 1];
    if (nx && nx.from === s[i].to && nx.teamId !== YARD) s[i].teamId = nx.teamId;
    if (s[i].act === TRAVEL && !s[i].block && mins(s[i]) > travelMax) { s[i].act = ""; s[i].unalloc = true; }
  }
  return s;
}

// Split total minutes over keys in proportion to the time on each (largest remainder), so the parts add up exactly.
function splitMinutes(msByKey, total) {
  const keys = Object.keys(msByKey), exact = keys.map(k => msByKey[k] / 60000);
  const out = {}; let used = 0;
  keys.forEach((k, i) => { out[k] = Math.floor(exact[i]); used += out[k]; });
  keys.map((k, i) => [k, exact[i] - Math.floor(exact[i])]).sort((a, b) => b[1] - a[1]).slice(0, Math.max(0, total - used)).forEach(([k]) => out[k]++);
  return out;
}

// The rate (rand per unit) for a unit on a block and activity on a date. Rates have start dates, so old days keep
// the rate that applied then. A rate for this exact block beats one for this activity, which beats a general one.
// rates: [{id, unit, block?, act?, rate, from "YYYY-MM-DD", active}]
export function pieceRate(rates, { unit, block = "", act = "", date }) {
  let best = null, bestScore = -1;
  for (const r of rates || []) {
    if (r.active === false || r.unit !== unit || (r.from && date && r.from > date)) continue;
    if (r.block && r.block !== block) continue;
    if (r.act && r.act !== act) continue;
    const score = (r.block ? 2 : 0) + (r.act ? 1 : 0);
    if (score > bestScore || (score === bestScore && String(r.from || "") > String(best.from || ""))) { best = r; bestScore = score; }
  }
  return best;
}

// Metres from a point {lat, lng} to a block outline [[lat, lng], …] (0 if inside). Flat-earth maths: fine for a farm.
export function distToShape(loc, shape) {
  if (!loc || !shape || shape.length < 3) return null;
  const k = 111320, kx = k * Math.cos(loc.lat * Math.PI / 180);
  const P = shape.map(([la, ln]) => [(ln - loc.lng) * kx, (la - loc.lat) * k]);
  let inside = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [xi, yi] = P[i], [xj, yj] = P[j];
    if ((yi > 0) !== (yj > 0) && 0 < (xj - xi) * (0 - yi) / (yj - yi) + xi) inside = !inside;
  }
  if (inside) return 0;
  let best = Infinity;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [ax, ay] = P[j], [bx, by] = P[i], dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return Math.round(best);
}

// Full picture for a list of workers on one day, with the exceptions a person must look at.
// settings: {travelMax (min from yard scan to block scan before it is flagged), dayMax (hours), minWage (R/h)}
// roll: {workerId: "present"|"absent"|"late"|"sick"|"leave"}
// rates and date: for piece work (see pieceRate).
export function buildDay(workerIds, events, settings = {}, roll = {}, rates = [], date = "") {
  const live = liveEvents(events);
  const tl = teamTimeline(live);
  const travelMax = settings.travelMax ?? 30;
  const rows = workerIds.map(id => {
    const d = workerDay(id, live, tl);
    const segs = placeYardTime(d.segs, travelMax);
    // Paid time comes ONLY from the attendance periods; breaks between them are never paid.
    const paidMs = d.att.reduce((a, p) => a + (p.to == null ? 0 : p.to - p.from), 0);
    const total = Math.round(paidMs / 60000);
    const breaks = [];
    for (let i = 1; i < d.att.length; i++) if (d.att[i - 1].to != null) breaks.push({ from: d.att[i - 1].to, to: d.att[i].from, mins: Math.round((d.att[i].from - d.att[i - 1].to) / 60000) });
    // Costing: the same paid minutes split by crew|block|activity, adding up exactly to the paid total.
    const ms = {};
    segs.forEach(s => { if (s.to != null) { const k = (s.teamId || "-") + "|" + (s.block || "-") + "|" + (s.act || "-"); ms[k] = (ms[k] || 0) + (s.to - s.from); } });
    const byAct = splitMinutes(ms, total);
    const travel = Object.entries(byAct).filter(([k]) => k.endsWith("|" + TRAVEL)).reduce((a, [, m]) => a + m, 0);
    const unallocMins = segs.filter(s => s.unalloc).reduce((a, s) => a + mins(s), 0);
    // Piece work: units per crew|block|act|unit, and what they earn.
    const pieces = {}; let pieceAmount = 0, pieceUnits = 0; const noRate = new Set();
    live.filter(e => e.kind === "piece" && e.workerId === id).forEach(e => {
      const k = (e.teamId || "-") + "|" + (e.block || "-") + "|" + (e.act || "-") + "|" + e.unit;
      const p = pieces[k] ||= { teamId: e.teamId || "", block: e.block || "", act: e.act || "", unit: e.unit, qty: 0, rate: null, amount: 0 };
      p.qty += Number(e.qty) || 0;
    });
    Object.values(pieces).forEach(p => {
      const r = pieceRate(rates, { unit: p.unit, block: p.block, act: p.act, date: date || events.find(e => e.date)?.date });
      p.rate = r ? Number(r.rate) : null; p.amount = r ? Math.round(p.qty * r.rate * 100) / 100 : 0;
      if (!r && p.qty) noRate.add(p.unit);
      pieceAmount += p.amount; pieceUnits += p.qty;
    });
    pieceAmount = Math.round(pieceAmount * 100) / 100;
    // Minimum wage check for piece workers: what the paid hours would earn at the minimum wage, against piece earnings.
    const minPay = settings.minWage ? Math.round(total / 60 * settings.minWage * 100) / 100 : 0;
    const topUp = pieceUnits && minPay > pieceAmount ? Math.round((minPay - pieceAmount) * 100) / 100 : 0;
    const open = d.att.find(p => p.to == null);
    const issues = [];
    noRate.forEach(u => issues.push({ code: "noRate", text: `No rate set for ${u}` }));
    if (pieceUnits && total === 0 && !open) issues.push({ code: "pieceNoHours", text: "Piece work but no hours clocked" });
    const scanned = d.att.length > 0;
    if (open) issues.push({ code: "noOut", text: "No clock-out" });
    segs.filter(s => s.unalloc).forEach(s => issues.push({ code: "unalloc", text: `Not on a block for ${mins(s)} min after clocking in at ${hm(s.from)}`, from: s.from, to: s.to }));
    if (total > (settings.dayMax ?? 12) * 60) issues.push({ code: "long", text: `Over ${settings.dayMax ?? 12} hours` });
    if (segs.some(s => !s.act && !s.unalloc && s.teamId !== YARD)) issues.push({ code: "noAct", text: "Time with no activity" });
    // Location check: a block scan saved far from the block's outline (Farm Master Data › Map Features).
    if (settings.blockShapes) live.filter(e => e.kind === "in" && e.workerId === id && e.loc).forEach(e => {
      const seg = segs.find(x => x.from === e.at), block = seg?.block, dist = block ? distToShape(e.loc, settings.blockShapes[block]) : null;
      if (dist != null && dist > Math.max(settings.farMax ?? 100, e.loc.acc || 0)) issues.push({ code: "farBlock", text: `Block scan at ${hm(e.at)} was ${dist} m from block ${block}`, loc: e.loc });
    });
    if (d.transfers.length >= 3) issues.push({ code: "pingpong", text: `Moved between crews ${d.transfers.length} times` });
    const r = roll[id];
    if (scanned && (r === "absent" || r === "sick" || r === "leave")) issues.push({ code: "roll", text: `Scanned in but marked ${r}` });
    const anyWork = scanned || pieceUnits > 0;
    if (!anyWork && (r === "present" || r === "late")) issues.push({ code: "noScan", text: `Marked ${r} but never scanned` });
    return { workerId: id, att: d.att, breaks, segs, transfers: d.transfers, notes: d.notes, total, travel, unallocMins, byAct, pieces, pieceAmount, pieceUnits, minPay, topUp, issues, scanned, roll: r || "",
      firstIn: d.att[0]?.from ?? null, lastOut: d.att.length && d.att[d.att.length - 1].to != null ? d.att[d.att.length - 1].to : null };
  });
  return rows;
}

// Who is clocked in right now, per worker: {teamId (YARD = not on a crew yet), block, act, since, inSince} or null.
export function nowStatus(workerIds, events) {
  const live = liveEvents(events), tl = teamTimeline(live), res = {};
  workerIds.forEach(id => {
    const d = workerDay(id, live, tl), p = d.att.find(a => a.to == null), o = d.segs.find(s => s.to == null);
    const last = d.att.length ? (d.att[d.att.length - 1].to ?? d.att[d.att.length - 1].from) : null;
    res[id] = p && o ? { teamId: o.teamId, block: o.block, act: o.act, since: o.from, inSince: p.from, lastChange: last } : null;
  });
  return res;
}
// When this worker last clocked in or out today (ms), or null: used to ignore a double tap on this phone.
export function lastClockChange(workerId, events) {
  const d = workerDay(workerId, events);
  if (!d.att.length) return null;
  const p = d.att[d.att.length - 1];
  return p.to ?? p.from;
}

// Where a team is working now (last "team" event).
export function teamNow(teamId, events) {
  const tl = teamTimeline(liveEvents(events));
  const list = tl[teamId] || [];
  return list.length ? list[list.length - 1] : null;
}

// Workers whose current team is teamId (they scanned in to it and have not left).
export function teamMembersNow(teamId, events) {
  const live = liveEvents(events), ids = [...new Set(live.filter(e => e.workerId).map(e => e.workerId))];
  const st = nowStatus(ids, live);
  return ids.filter(id => st[id]?.teamId === teamId);
}

export const fmtMins = m => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
export const hhmm = ms => { const d = new Date(ms); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };

// South African ID number: YYMMDD SSSS C A Z. Returns {ok, dob "YYYY-MM-DD", sex, citizen} or {ok:false, why}.
export function parseSaId(raw) {
  const id = String(raw || "").replace(/\D/g, "");
  if (id.length !== 13) return { ok: false, why: "An SA ID number has 13 digits." };
  let sum = 0;
  for (let i = 0; i < 13; i++) { let d = +id[i]; if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; } sum += d; }
  if (sum % 10 !== 0) return { ok: false, why: "This ID number's check digit is wrong. Please check it." };
  const yy = +id.slice(0, 2), mm = +id.slice(2, 4), dd = +id.slice(4, 6);
  const nowYY = new Date().getFullYear() % 100;
  const year = (yy > nowYY ? 1900 : 2000) + yy;
  const dt = new Date(Date.UTC(year, mm - 1, dd));
  if (dt.getUTCMonth() !== mm - 1 || dt.getUTCDate() !== dd) return { ok: false, why: "The date of birth in this ID number is not a real date." };
  return { ok: true, id, dob: `${year}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`, sex: +id.slice(6, 10) >= 5000 ? "M" : "F", citizen: id[10] === "0" };
}

const csvq = v => { const s = String(v ?? ""); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

// COSTING CSV: one line per worker, day, crew, block and activity (hours), and one per unit type (piece work).
// The hours per worker add up exactly to their paid hours in the payroll CSV. No ID numbers here (not needed).
export function csvLines(days, names) {
  const out = [["Date", "Worker no", "Name", "Crew", "Block", "Activity", "Hours", "Units", "Unit", "Rate", "Amount", "Status"].join(",")];
  const tn = t => t === "-" || !t ? "" : (names.__teams?.[t] || t), an = a => a === "-" || !a ? "Not on a block" : (names.__acts?.[a] || a);
  days.forEach(({ date, status, rows }) => rows.forEach(r => {
    const w = names[r.workerId] || {};
    const who = [date, w.no || r.workerId, w.name || ""];
    Object.entries(r.byAct).forEach(([k, m]) => {
      if (!m) return;
      const [team, block, act] = k.split("|");
      out.push([...who, tn(team), block === "-" ? "" : block, an(act), (m / 60).toFixed(2), "", "", "", "", status || ""].map(csvq).join(","));
    });
    Object.values(r.pieces || {}).forEach(p => {
      out.push([...who, tn(p.teamId), p.block, an(p.act), "", p.qty, p.unit, p.rate == null ? "NO RATE" : p.rate.toFixed(2), p.amount.toFixed(2), status || ""].map(csvq).join(","));
    });
  }));
  return out.join("\n");
}

// PAYROLL CSV (for SimplePay): one line per worker per day. Hours come only from the yard (in/out) scans.
// days: [{date, rows: buildDay rows for everyone that day, status: {workerId: "approved"|"closed"|"open"}}]
export function payrollLines(days, names) {
  const out = [["Date", "Worker no", "Name", "ID number", "First in", "Last out", "Paid hours", "Unpaid breaks (min)", "Piece units", "Piece amount", "Minimum wage top-up", "Status", "To check"].join(",")];
  days.forEach(({ date, rows, status }) => rows.forEach(r => {
    if (!r.scanned && !r.pieceUnits) return;
    const w = names[r.workerId] || {};
    out.push([date, w.no || r.workerId, w.name || "", w.idNumber || "", r.firstIn ? hm(r.firstIn) : "", r.lastOut ? hm(r.lastOut) : "",
      (r.total / 60).toFixed(2), r.breaks.reduce((a, b) => a + b.mins, 0), r.pieceUnits || "", r.pieceUnits ? r.pieceAmount.toFixed(2) : "",
      r.topUp ? r.topUp.toFixed(2) : "", status?.[r.workerId] || "open", r.issues.map(i => i.text).join("; ")].map(csvq).join(","));
  }));
  return out.join("\n");
}
