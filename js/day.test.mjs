import { buildDay, workerDay, parseSaId, teamMembersNow, csvLines, fmtMins } from "./day.js";
import assert from "node:assert/strict";
const T = (h, m = 0) => Date.UTC(2026, 11, 14, h, m);
let n = 0; const ev = (o) => ({ id: "e" + (++n), by: "sup", ...o });
// Team A: 07:00 block C6 pruning; 10:00 end block (travel); 10:20 block D2 thinning; 16:00 team out
const E = [
  ev({ kind: "team", teamId: "A", block: "C6", act: "prune", at: T(7) }),
  ev({ kind: "in", workerId: "w1", teamId: "A", at: T(7, 2) }),
  ev({ kind: "in", workerId: "w2", teamId: "A", at: T(7, 5) }),
  ev({ kind: "in", workerId: "w2", teamId: "A", at: T(7, 6) }), // double scan
  ev({ kind: "team", teamId: "A", block: "", act: "travel", at: T(10) }),
  ev({ kind: "team", teamId: "A", block: "D2", act: "thin", at: T(10, 20) }),
  // w2 moves to team B at 12:00 on another phone, B is in block E1 harvesting
  ev({ kind: "team", teamId: "B", block: "E1", act: "pick", at: T(6) }),
  ev({ kind: "in", workerId: "w2", teamId: "B", at: T(12) }),
  ev({ kind: "out", workerId: "w1", at: T(16) }),
  ev({ kind: "out", workerId: "w2", at: T(16, 30) }),
  // w3: in, out for 30 min, back in (gap filled), never clocked out
  ev({ kind: "in", workerId: "w3", teamId: "A", at: T(7) }),
  ev({ kind: "out", workerId: "w3", at: T(9) }),
  ev({ kind: "in", workerId: "w3", teamId: "A", at: T(9, 30) }),
];
const rows = buildDay(["w1", "w2", "w3", "w4"], E, { gapRule: "travel", gapMax: 45, dayMax: 12 }, { w4: "present", w1: "present" });
const r = Object.fromEntries(rows.map(x => [x.workerId, x]));
assert.equal(r.w1.total, 8 * 60 + 58);
assert.equal(r.w1.byAct["A|C6|prune"], 178);
assert.equal(r.w1.byAct["A|-|travel"], 20);
assert.equal(r.w1.byAct["A|D2|thin"], 340);
assert.deepEqual(r.w1.issues, []);
assert.equal(r.w2.transfers.length, 1);
assert.equal(r.w2.byAct["B|E1|pick"], 270);
assert.equal(r.w2.byAct["A|D2|thin"], 100);
assert.equal(r.w3.issues[0].code, "noOut");
assert.equal(r.w3.gaps[0].filled, true);
assert.equal(r.w4.issues[0].code, "noScan");
assert.deepEqual(teamMembersNow("A", E.filter(e => e.at < T(13))).sort(), ["w1", "w3"]);
// void cancels a wrong out
const E2 = [...E, ev({ kind: "void", ref: E.find(e => e.workerId === "w3" && e.kind === "out").id, at: T(17) })];
const r3 = buildDay(["w3"], E2)[0];
assert.equal(r3.gaps.length, 0);
// long gap left for a person
const E3 = [ev({ kind: "in", workerId: "x", teamId: "A", block: "C6", act: "prune", at: T(7) }), ev({ kind: "out", workerId: "x", at: T(9) }), ev({ kind: "in", workerId: "x", teamId: "A", block: "C6", act: "prune", at: T(11) }), ev({ kind: "out", workerId: "x", at: T(15) })];
const rx = buildDay(["x"], E3, { gapMax: 45 })[0];
assert.equal(rx.issues[0].code, "gap"); assert.equal(rx.total, 360);
for (const rule of ["next", "prev", "split"]) { const ry = buildDay(["x"], E3, { gapMax: 200, gapRule: rule })[0]; assert.equal(ry.total, 480, rule); }
const rz = buildDay(["x"], [...E3, ev({ kind: "gapok", workerId: "x", at: T(9) })], { gapMax: 45 })[0];
assert.equal(rz.issues.length, 0); assert.equal(rz.total, 360);
// Piece work: bins with rates by block and start date, minimum wage check
const RATES = [{ unit: "bin", rate: 30, from: "2026-01-01" }, { unit: "bin", block: "E1", rate: 35, from: "2026-01-01" }, { unit: "bin", block: "E1", rate: 40, from: "2027-01-01" }, { unit: "bag", act: "pick", rate: 5, from: "2026-01-01" }];
const P = [ev({ kind: "team", teamId: "P", block: "E1", act: "pick", at: T(7) }), ev({ kind: "in", workerId: "p1", teamId: "P", at: T(7) }), ev({ kind: "out", workerId: "p1", at: T(15) })];
for (let i = 0; i < 6; i++) P.push(ev({ kind: "piece", workerId: "p1", teamId: "P", block: "E1", act: "pick", unit: "bin", qty: 1, at: T(8 + i) }));
P.push(ev({ kind: "piece", workerId: "p1", teamId: "P", block: "C6", act: "pick", unit: "bin", qty: 2, at: T(14) }));
const wrong = ev({ kind: "piece", workerId: "p1", teamId: "P", block: "E1", act: "pick", unit: "bin", qty: 1, at: T(14, 30) }); P.push(wrong, ev({ kind: "void", ref: wrong.id, at: T(14, 31) }));
P.push(ev({ kind: "piece", workerId: "p1", teamId: "P", block: "E1", act: "pick", unit: "crate", qty: 3, at: T(14, 40) }));
const rp = buildDay(["p1"], P, { minWage: 30.23 }, {}, RATES, "2026-12-14")[0];
assert.equal(rp.pieces["P|E1|pick|bin"].qty, 6); assert.equal(rp.pieces["P|E1|pick|bin"].rate, 35);
assert.equal(rp.pieces["P|C6|pick|bin"].rate, 30);
assert.equal(rp.pieceAmount, 6 * 35 + 2 * 30);
assert.equal(rp.issues[0].code, "noRate");
assert.equal(rp.minPay, Math.round(8 * 30.23 * 100) / 100); assert.equal(rp.topUp, 0);
const rp2 = buildDay(["p1"], P, { minWage: 60 }, {}, RATES, "2026-12-14")[0]; assert.equal(rp2.topUp, 480 - 270);
const csvP = csvLines([{ date: "2026-12-14", status: "approved", rows: [rp2] }], { p1: { name: "Piet", no: "201" } });
assert.ok(csvP.includes(",6,bin,35.00,210.00,approved")); assert.ok(csvP.includes("NO RATE")); assert.ok(csvP.includes("Minimum wage top-up (check),,,,,210.00"));
// SA ID
assert.equal(parseSaId("8001015009087").ok, true);
assert.equal(parseSaId("8001015009087").dob, "1980-01-01");
assert.equal(parseSaId("8001015009088").ok, false);
console.log(csvLines([{ date: "2026-12-14", team: "A", status: "approved", rows }], { w1: { name: "Sipho", no: "101" } }).split("\n").slice(0, 4).join("\n"));
console.log("all tests passed", fmtMins(r.w1.total));
