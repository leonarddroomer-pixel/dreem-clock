// dreem Clock – turns raw scans into each worker's day. Pure logic: no Firebase, no DOM,
// so it runs the same on the phone, in the office and in tests (node js/day.test.mjs).
//
// Events (orgs/{org}/clockEvents, never changed or deleted once written):
//   kind "in"   worker scanned in   {workerId, teamId, block?, act?}
//   kind "out"  worker scanned out  {workerId}
//   kind "team" the supervisor set where the whole team works {teamId, block, act}; act "travel" = walking between blocks
//   kind "move" one worker moved on their own {workerId, block, act}
//   kind "void" cancels an earlier event {ref: eventId, note}
//   kind "gapok" a person decided a long gap is not paid {workerId, at: start of the gap, note}
//   kind "piece" units handed in (bins, bags, crates…) {workerId, teamId, block, act, unit, qty}
// Every event has `at` = the phone's clock in ms when it was scanned (scan time rules, not sync time).

export const TRAVEL = "travel";

const byTime = (a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id));

// Where each team was working at any moment: sorted "team" events per team.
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

// One worker's day: segments {teamId, block, act, from, to (null = still open)} and team transfers.
export function workerDay(workerId, allEvents, tl = teamTimeline(liveEvents(allEvents))) {
  const events = liveEvents(allEvents);
  const mine = events.filter(e => e.workerId === workerId && ["in", "out", "move"].includes(e.kind));
  const timeline = [...mine, ...events.filter(e => e.kind === "team")].sort(byTime);
  const segs = [], transfers = [];
  let cur = null, team = null;
  const close = at => { if (cur) { cur.to = at; if (cur.to > cur.from) segs.push(cur); cur = null; } };
  const open = (at, block, act, e) => { cur = { teamId: team, block, act, from: at, to: null, by: e.by || "" }; };
  for (const e of timeline) {
    if (e.kind === "team") {
      if (cur && e.teamId === team) { close(e.at); open(e.at, e.block || "", e.act || "", e); }
      continue;
    }
    if (e.kind === "in") {
      if (cur && team && e.teamId !== team) transfers.push({ workerId, from: team, to: e.teamId, at: e.at });
      if (cur && e.teamId === team) continue; // double scan into the same team: ignore
      close(e.at);
      team = e.teamId;
      const pos = teamAt(tl, team, e.at);
      open(e.at, e.block || pos.block, e.act || pos.act, e);
    } else if (e.kind === "out") {
      close(e.at);
    } else if (e.kind === "move" && cur) {
      close(e.at); open(e.at, e.block || "", e.act || "", e);
    }
  }
  if (cur) segs.push(cur);
  return { workerId, segs, transfers };
}

// Fill short gaps between a clock-out and the next clock-in with the account's gap rule.
// rule: "next" = give the gap to the next block, "prev" = to the block before, "split" = half each,
// "travel" = book it as travel (farm overhead). Gaps over maxMin are left for a person to decide.
export function fillGaps(segs, { rule = "travel", maxMin = 45, unpaid = [] } = {}) {
  const out = [], gaps = [];
  const s = segs.map(x => ({ ...x })).sort((a, b) => a.from - b.from);
  for (let i = 0; i < s.length; i++) {
    out.push(s[i]);
    const nx = s[i + 1];
    if (!nx || s[i].to == null) continue;
    const gap = nx.from - s[i].to;
    if (gap <= 0) continue;
    const mins = Math.round(gap / 60000);
    if (unpaid.includes(s[i].to)) { gaps.push({ from: s[i].to, to: nx.from, mins, filled: true, rule: "unpaid" }); continue; }
    if (mins > maxMin) { gaps.push({ from: s[i].to, to: nx.from, mins, filled: false }); continue; }
    gaps.push({ from: s[i].to, to: nx.from, mins, filled: true, rule });
    if (rule === "next") nx.from = s[i].to;
    else if (rule === "prev") s[i].to = nx.from;
    else if (rule === "split") { const mid = s[i].to + Math.round(gap / 2); s[i].to = mid; nx.from = mid; }
    else out.push({ teamId: s[i].teamId, block: "", act: TRAVEL, from: s[i].to, to: nx.from, gapFill: true });
  }
  return { segs: out, gaps };
}

const mins = s => s.to == null ? 0 : Math.round((s.to - s.from) / 60000);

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

// Full picture for a list of workers on one day, with the exceptions a person must look at.
// settings: {gapRule, gapMax (min), dayMax (hours), endOfDay (ms; open records after this are "no clock-out")}
// roll: {workerId: "present"|"absent"|"late"|"sick"|"leave"}
// rates and date: for piece work (see pieceRate). settings.minWage = rand per hour for the minimum wage check.
export function buildDay(workerIds, events, settings = {}, roll = {}, rates = [], date = "") {
  const live = liveEvents(events);
  const tl = teamTimeline(live);
  const rows = workerIds.map(id => {
    const d = workerDay(id, live, tl);
    const unpaid = live.filter(e => e.kind === "gapok" && e.workerId === id).map(e => e.at);
    const { segs, gaps } = fillGaps(d.segs, { rule: settings.gapRule || "travel", maxMin: settings.gapMax ?? 45, unpaid });
    const total = segs.reduce((a, s) => a + mins(s), 0);
    const travel = segs.filter(s => s.act === TRAVEL).reduce((a, s) => a + mins(s), 0);
    const byAct = {};
    segs.forEach(s => { if (s.to != null) { const k = (s.teamId || "-") + "|" + (s.block || "-") + "|" + (s.act || "-"); byAct[k] = (byAct[k] || 0) + mins(s); } });
    // Piece work: units per team|block|act|unit, and what they earn.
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
    // Minimum wage check for piece workers: what the hours would earn at the minimum wage, against piece earnings.
    const minPay = settings.minWage ? Math.round(total / 60 * settings.minWage * 100) / 100 : 0;
    const topUp = pieceUnits && minPay > pieceAmount ? Math.round((minPay - pieceAmount) * 100) / 100 : 0;
    const issues = [];
    noRate.forEach(u => issues.push({ code: "noRate", text: `No rate set for ${u}` }));
    if (pieceUnits && total === 0 && !segs.some(s => s.to == null)) issues.push({ code: "pieceNoHours", text: "Piece work but no hours clocked" });
    const open = segs.find(s => s.to == null);
    const scanned = segs.length > 0 || d.segs.length > 0;
    if (open) issues.push({ code: "noOut", text: "No clock-out" });
    gaps.filter(g => !g.filled).forEach(g => issues.push({ code: "gap", text: `Gap of ${g.mins} min not booked`, from: g.from, to: g.to }));
    if (total > (settings.dayMax ?? 12) * 60) issues.push({ code: "long", text: `Over ${settings.dayMax ?? 12} hours` });
    if (segs.some(s => !s.act)) issues.push({ code: "noAct", text: "Time with no activity" });
    if (d.transfers.length >= 3) issues.push({ code: "pingpong", text: `Moved between teams ${d.transfers.length} times` });
    const r = roll[id];
    if (scanned && (r === "absent" || r === "sick" || r === "leave")) issues.push({ code: "roll", text: `Scanned in but marked ${r}` });
    const anyWork = scanned || pieceUnits > 0;
    if (!anyWork && (r === "present" || r === "late")) issues.push({ code: "noScan", text: `Marked ${r} but never scanned` });
    return { workerId: id, segs, gaps, transfers: d.transfers, total, travel, byAct, pieces, pieceAmount, pieceUnits, minPay, topUp, issues, scanned, roll: r || "" };
  });
  return rows;
}

// Who is working right now, per worker: {teamId, block, act, since} or null.
export function nowStatus(workerIds, events) {
  const live = liveEvents(events), tl = teamTimeline(live), res = {};
  workerIds.forEach(id => { const d = workerDay(id, live, tl); const o = d.segs.find(s => s.to == null); res[id] = o ? { teamId: o.teamId, block: o.block, act: o.act, since: o.from } : null; });
  return res;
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

// CSV for payroll and checking: one line per worker, day, block and activity (hours), one per unit type (piece work),
// and a line when piece earnings are below the minimum wage for the hours worked (payroll tops up).
export function csvLines(days, names) {
  const q = v => { const s = String(v ?? ""); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const out = [["Date", "Worker no", "Name", "ID number", "Crew", "Block", "Activity", "Hours", "Units", "Unit", "Rate", "Amount", "Status"].join(",")];
  const tn = t => t === "-" || !t ? "" : (names.__teams?.[t] || t), an = a => a === "-" || !a ? "" : (names.__acts?.[a] || a);
  days.forEach(({ date, status, rows }) => rows.forEach(r => {
    const w = names[r.workerId] || {};
    const who = [date, w.no || r.workerId, w.name || "", w.idNumber || ""];
    Object.entries(r.byAct).forEach(([k, m]) => {
      const [team, block, act] = k.split("|");
      out.push([...who, tn(team), block === "-" ? "" : block, an(act), (m / 60).toFixed(2), "", "", "", "", status || ""].map(q).join(","));
    });
    Object.values(r.pieces || {}).forEach(p => {
      out.push([...who, tn(p.teamId), p.block, an(p.act), "", p.qty, p.unit, p.rate == null ? "NO RATE" : p.rate.toFixed(2), p.amount.toFixed(2), status || ""].map(q).join(","));
    });
    if (r.topUp > 0) out.push([...who, "", "", "Minimum wage top-up (check)", "", "", "", "", r.topUp.toFixed(2), status || ""].map(q).join(","));
  }));
  return out.join("\n");
}
