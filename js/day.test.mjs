import { buildDay, workerDay, parseSaId, teamMembersNow, nowStatus, csvLines, payrollLines, fmtMins, YARD, distToShape } from "./day.js";
import assert from "node:assert/strict";
const T = (h, m = 0) => new Date(2026, 11, 14, h, m).getTime();
let n = 0; const ev = (o) => ({ id: "e" + (++n), by: "sup", ...o });

// ---- Leonard's day (12 Dec 2026): yard in, drive, block scan, crew moves, lunch out/in on any phone, block scan, out ----
const E = [
  ev({ kind: "att", workerId: "w1", at: T(6, 30), by: "phoneA" }),
  ev({ kind: "att", workerId: "w1", at: T(6, 31), by: "phoneB" }),          // double tap on another phone: counts once
  ev({ kind: "team", teamId: "A", block: "C6", act: "prune", at: T(6, 35) }),
  ev({ kind: "in", workerId: "w1", teamId: "A", at: T(6, 42) }),             // block scan: 12 min travel
  ev({ kind: "in", workerId: "w1", teamId: "A", at: T(6, 43) }),             // scanned twice at the block: ignored
  ev({ kind: "team", teamId: "A", block: "D2", act: "thin", at: T(10, 30) }), // crew moves, no rescan
  ev({ kind: "att", workerId: "w1", at: T(12, 5), by: "office" }),           // out for lunch at the office scan point
  ev({ kind: "att", workerId: "w1", at: T(12, 50), by: "phoneC" }),          // back in on any phone (45 min, not paid)
  ev({ kind: "in", workerId: "w1", teamId: "A", at: T(12, 58) }),            // block scan after lunch
  ev({ kind: "att", workerId: "w1", at: T(17), by: "phoneA" }),              // home
];
const r1 = buildDay(["w1"], E, {}, {})[0];
assert.equal(r1.att.length, 2);
assert.equal(r1.total, (12 * 60 + 5 - (6 * 60 + 30)) + (17 * 60 - (12 * 60 + 50)), "paid = yard in/out only");
assert.equal(r1.breaks[0].mins, 45);
assert.equal(r1.byAct["A|-|travel"], 12 + 8, "yard-to-block time booked to the crew as travel");
assert.equal(r1.byAct["A|C6|prune"], 10 * 60 + 30 - (6 * 60 + 42));
assert.equal(r1.byAct["A|D2|thin"], (12 * 60 + 5 - (10 * 60 + 30)) + (17 * 60 - (12 * 60 + 58)));
assert.equal(Object.values(r1.byAct).reduce((a, b) => a + b, 0), r1.total, "costing adds up to paid hours");
assert.deepEqual(r1.issues, []);

// A block scan never clocks out; a block scan without a yard scan clocks in and is noted.
const E2 = [ev({ kind: "team", teamId: "A", block: "C6", act: "prune", at: T(7) }), ev({ kind: "in", workerId: "w2", teamId: "A", at: T(7, 10) }),
  ev({ kind: "in", workerId: "w2", teamId: "A", at: T(9) }), ev({ kind: "out", workerId: "w2", at: T(15) })];
const r2 = buildDay(["w2"], E2)[0];
assert.equal(r2.total, 15 * 60 - (7 * 60 + 10)); assert.equal(r2.notes[0].code, "noYard"); assert.deepEqual(r2.issues, []);

// Yard scan but no block scan for an hour: flagged, booked "not on a block"; fixed with a move.
const E3 = [ev({ kind: "team", teamId: "A", block: "C6", act: "prune", at: T(7) }), ev({ kind: "att", workerId: "w3", at: T(7) }),
  ev({ kind: "in", workerId: "w3", teamId: "A", at: T(8) }), ev({ kind: "att", workerId: "w3", at: T(12) })];
const r3 = buildDay(["w3"], E3, { travelMax: 30 })[0];
assert.equal(r3.issues[0].code, "unalloc"); assert.equal(r3.byAct["A|-|-"], 60); assert.equal(r3.total, 300);
const r3b = buildDay(["w3"], [...E3, ev({ kind: "move", workerId: "w3", teamId: "A", block: "C6", act: "prune", at: T(7) + 1 })], { travelMax: 30 })[0];
assert.deepEqual(r3b.issues, []); assert.equal(r3b.byAct["A|C6|prune"], 300);

// Still at the yard: present, not on a crew; never on a crew all day: shows under YARD.
const E4 = [ev({ kind: "att", workerId: "w4", at: T(7) })];
assert.equal(nowStatus(["w4"], E4).w4.teamId, YARD);
const r4 = buildDay(["w4"], [...E4, ev({ kind: "att", workerId: "w4", at: T(8) })], { travelMax: 90 })[0];
assert.equal(r4.byAct[YARD + "|-|travel"], 60);

// Transfer between crews; tapping a block phone right after clocking out does not clock back in.
const E5 = [ev({ kind: "team", teamId: "A", block: "C6", act: "prune", at: T(6) }), ev({ kind: "team", teamId: "B", block: "E1", act: "pick", at: T(6) }),
  ev({ kind: "att", workerId: "w5", at: T(7) }), ev({ kind: "in", workerId: "w5", teamId: "A", at: T(7, 10) }), ev({ kind: "in", workerId: "w5", teamId: "B", at: T(12) }),
  ev({ kind: "att", workerId: "w5", at: T(16) }), ev({ kind: "in", workerId: "w5", teamId: "B", at: T(16, 1) })];
const r5 = buildDay(["w5"], E5)[0];
assert.equal(r5.transfers.length, 1); assert.equal(r5.att.length, 1); assert.equal(r5.total, 9 * 60);
assert.equal(r5.byAct["B|E1|pick"], 4 * 60); assert.equal(r5.byAct["A|-|travel"], 10);
assert.deepEqual(teamMembersNow("A", E5.filter(e => e.at < T(11))), ["w5"]);

// Void a wrong yard tap; old version-5 days (in/out only) still work.
const wrongOut = ev({ kind: "att", workerId: "w6", at: T(9) });
const r6 = buildDay(["w6"], [ev({ kind: "att", workerId: "w6", at: T(7) }), wrongOut, ev({ kind: "void", ref: wrongOut.id, at: T(9, 1) }), ev({ kind: "att", workerId: "w6", at: T(15) })])[0];
assert.equal(r6.total, 8 * 60);
const r7 = buildDay(["w7"], [ev({ kind: "team", teamId: "A", block: "C6", act: "prune", at: T(7) }), ev({ kind: "in", workerId: "w7", teamId: "A", at: T(7) }), ev({ kind: "out", workerId: "w7", at: T(9) }), ev({ kind: "in", workerId: "w7", teamId: "A", at: T(9, 30) })], {}, { w8: "present" })[0];
assert.equal(r7.issues[0].code, "noOut"); assert.equal(r7.total, 120);
assert.equal(buildDay(["w8"], [], {}, { w8: "present" })[0].issues[0].code, "noScan");

// Piece work: bins with rates by block and start date, minimum wage check
const RATES = [{ unit: "bin", rate: 30, from: "2026-01-01" }, { unit: "bin", block: "E1", rate: 35, from: "2026-01-01" }, { unit: "bin", block: "E1", rate: 40, from: "2027-01-01" }, { unit: "bag", act: "pick", rate: 5, from: "2026-01-01" }];
const P = [ev({ kind: "team", teamId: "P", block: "E1", act: "pick", at: T(7) }), ev({ kind: "att", workerId: "p1", at: T(7) }), ev({ kind: "in", workerId: "p1", teamId: "P", at: T(7) + 1000 }), ev({ kind: "att", workerId: "p1", at: T(15) })];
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
const names = { p1: { name: "Piet", no: "201", idNumber: "8001015009087" }, w1: { name: "Sipho", no: "101" }, __acts: { prune: "110 Pruning", thin: "120 Thinning", travel: "Travel" } };
const csvP = csvLines([{ date: "2026-12-14", status: "approved", rows: [rp2] }], names);
assert.ok(csvP.includes(",6,bin,35.00,210.00,approved")); assert.ok(csvP.includes("NO RATE")); assert.ok(!csvP.includes("8001015009087"), "no ID numbers in costing");
const pay = payrollLines([{ date: "2026-12-14", status: { p1: "approved", w1: "closed" }, rows: [rp2, r1] }], names);
assert.ok(pay.includes("2026-12-14,201,Piet,8001015009087,07:00,15:00,8.00,0,11,270.00,210.00,approved"), pay);
assert.ok(pay.includes("2026-12-14,101,Sipho,,06:30,17:00,9.75,45,,,,closed"), pay);
// Location: block outline check (F1 from Farm Master Data › Map Features)
const F1 = [[-33.5404784,19.2310771],[-33.5401386,19.2303582],[-33.5400671,19.2303636],[-33.5397898,19.2305245],[-33.5394724,19.230723],[-33.5392265,19.2308679],[-33.5395797,19.2316457]];
assert.equal(distToShape({ lat: -33.5398, lng: 19.2310 }, F1), 0);
const far = distToShape({ lat: -33.5398, lng: 19.2410 }, F1); assert.ok(far > 800 && far < 1000, far);
const G = [ev({ kind: "team", teamId: "A", block: "F1", act: "prune", at: T(7) }), ev({ kind: "att", workerId: "g1", at: T(7) }),
  ev({ kind: "in", workerId: "g1", teamId: "A", at: T(7, 5), loc: { lat: -33.5398, lng: 19.2410, acc: 10 } }), ev({ kind: "att", workerId: "g1", at: T(9) }),
  ev({ kind: "att", workerId: "g2", at: T(7) }), ev({ kind: "in", workerId: "g2", teamId: "A", at: T(7, 5), loc: { lat: -33.5398, lng: 19.2310, acc: 10 } }), ev({ kind: "att", workerId: "g2", at: T(9) })];
const rg = buildDay(["g1", "g2"], G, { blockShapes: { F1 } });
assert.equal(rg[0].issues[0].code, "farBlock"); assert.deepEqual(rg[1].issues, []);
// SA ID
assert.equal(parseSaId("8001015009087").ok, true);
assert.equal(parseSaId("8001015009087").dob, "1980-01-01");
assert.equal(parseSaId("8001015009088").ok, false);
console.log(csvLines([{ date: "2026-12-14", status: "approved", rows: [r1] }], names));
console.log(pay);
console.log("all tests passed", fmtMins(r1.total));
