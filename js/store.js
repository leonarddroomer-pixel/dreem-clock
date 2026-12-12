// dreem Clock – data. All reads and writes go through this file (one door to the backend), no DOM here.
// Everything lives in the account folder orgs/{org}/… on the dreem Chat Firebase project:
//   workers/{id}        {no, name, idNumber, dob, sex, farmId, teamId, companyId, payType, active, cardId, hasIdPhoto, createdBy, …}
//   workerFiles/{id}    {idPhoto (data URL)}  – office only (POPIA: ID copies are personal information)
//   clockCards/{serial} {workerId, active}     – a worker's NFC card or wristband
//   clockTags/{serial}  {farmId, block}        – the fixed NFC tag at a block entrance
//   clockEvents/{id}    {kind att|in|out|team|move|void|piece (+ unit, qty), loc {lat, lng, acc m} when GPS is on, farmId, date, at, workerId, teamId, block, act, ref, note, manual, by, byName, srv}
//                       written once, never changed or deleted (the audit trail)
//   clockDays/{farm}_{date}_{team} {roll {workerId: present|absent|late|sick|leave}, rollAt, rollBy, status open|closed|approved, …}
//   meta/clock          {travelMax (min), dayMax, minWage (R/h), units ["bin","bag","crate"]}
//   clockRates/{id}     {unit, block, act, rate (R per unit), from "YYYY-MM-DD", active} – piece rates with start dates
// Shared with the Planner: planFarms, planTeams, planBlocks, jobTypes (activities = the clocking activity codes).
// Who may use Clock: staff.clock = "supervisor" | "office" | "scanpoint"; the owner and managers count as office.
// A scan point (gate phone or tablet) can only record yard scans: it never reads names, hours or scans.
import { firebaseConfig, STAFF_EMAIL_DOMAIN, ORG_ID } from "./config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword, signOut, onAuthStateChanged, setPersistence, browserLocalPersistence } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  initializeFirestore, connectFirestoreEmulator, persistentLocalCache, persistentMultipleTabManager, doc, getDoc, setDoc, updateDoc, collection,
  query, where, onSnapshot, serverTimestamp, getDocs, writeBatch
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
setPersistence(auth, browserLocalPersistence).catch(() => {});
// Offline first: reads come from the phone's copy and writes queue until there is signal.
// Developer testing only: ?emu=1 on localhost uses the local Firebase emulators.
export const EMU = new URLSearchParams(location.search).has("emu") && /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
export const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
if (EMU) { connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true }); connectFirestoreEmulator(db, "127.0.0.1", 8080); }

const col = n => collection(db, "orgs", ORG_ID, n), ref = (n, id) => doc(db, "orgs", ORG_ID, n, id);
export const state = { user: null, me: null, farms: [], teams: [], acts: [], blocks: {}, workers: [], cards: {}, tags: {}, settings: {}, rates: [], staff: [], crewNames: {}, ready: 0 };
const listeners = new Set(), subs = [];
export const onChange = fn => (listeners.add(fn), () => listeners.delete(fn));
const emit = w => listeners.forEach(fn => fn(w));

// Minimum wage: R30.23 an hour from 1 March 2026 (national minimum wage, farm workers included). Office can change it.
export const DEFAULT_SETTINGS = { gps: true, farMax: 100, travelMax: 30, dayMax: 12, minWage: 30.23, units: ["bin", "bag", "crate"] };
export const settings = () => ({ ...DEFAULT_SETTINGS, ...state.settings });
export const role = () => ["owner", "manager"].includes(state.me?.role) ? "office" : (state.me?.clock || "");
export const isOffice = () => role() === "office";
export const isOwner = () => state.me?.role === "owner";
export const isScanPoint = () => role() === "scanpoint";
export const canClock = () => !!role();
export const today = (d = new Date()) => d.toLocaleDateString("en-CA");

// ---------- sign-in (same staff ID + PIN as dreem Chat) ----------
export const emailFor = staffId => { const id = String(staffId).trim().toLowerCase(); return `${ORG_ID === "dreem" ? id : ORG_ID + "--" + id}@${STAFF_EMAIL_DOMAIN}`; };
export async function loginNames() {
  const s = await getDocs(col("loginNames"));
  return s.docs.map(d => ({ staffId: d.id, ...d.data() })).filter(x => x.active !== false).sort((a, b) => a.name.localeCompare(b.name));
}
export const signIn = (staffId, pin) => signInWithEmailAndPassword(auth, emailFor(staffId), pin);
export async function signOutNow() { stopAll(); await signOut(auth); }

export function watchAuth(cb) {
  return onAuthStateChanged(auth, async user => {
    stopAll(); state.user = user; state.me = null;
    if (!user) return cb(null);
    let s;
    try { s = await getDoc(ref("staff", user.uid)); } catch (e) { return cb({ error: e }); }
    if (!s.exists() || s.data().active === false) { await signOut(auth); return cb({ error: new Error("This account is not active.") }); }
    state.me = { uid: user.uid, ...s.data() };
    // 12 Dec 2026: Clock is its own product. orgs/{org}.modules.clock === false switches it off for the account
    // (a missing switch counts as on; offline counts as on). The owner always gets in.
    let mods = {}; try { mods = (await getDoc(doc(db, "orgs", ORG_ID))).data()?.modules || {}; } catch (e) { /* offline */ }
    state.modules = mods;
    if (mods.clock === false && state.me.role !== "owner") { await signOut(auth); return cb({ error: new Error("dreem Clock is not switched on for this account. Ask the owner.") }); }
    if (canClock()) startAll();
    cb(state.me);
  });
}
function stopAll() { while (subs.length) { try { subs.pop()(); } catch (e) {} } state.ready = 0; }
const rows = s => s.docs.map(d => ({ id: d.id, ...d.data() }));
function sub(q, fn, bit) {
  subs.push(onSnapshot(q, s => { fn(s); state.ready |= bit; emit(bit); }, e => { console.warn("watch", bit, e.code); state.ready |= bit; emit(bit); }));
}
export const READY_ALL = 1535, READY_SCANPOINT = 67;
function startAll() {
  sub(ref("staff", state.user.uid), s => { if (s.exists()) state.me = { uid: state.user.uid, ...s.data() }; }, 1);
  sub(col("planFarms"), s => state.farms = rows(s).sort((a, b) => a.name.localeCompare(b.name)), 2);
  if (isScanPoint()) { sub(col("clockCards"), s => { state.cards = {}; s.docs.forEach(d => { if (d.data().active !== false) state.cards[d.id] = d.data().workerId; }); }, 64); return; }
  sub(col("planTeams"), s => state.teams = rows(s).filter(t => t.active !== false).sort((a, b) => (a.order ?? 99) - (b.order ?? 99)), 4);
  sub(col("jobTypes"), s => state.acts = rows(s).sort((a, b) => String(a.label).localeCompare(String(b.label))), 8);
  sub(col("planBlocks"), s => { state.blocks = {}; s.docs.forEach(d => { const b = d.data(); (state.blocks[b.farmId] ||= []).push(b); }); Object.values(state.blocks).forEach(l => l.sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || String(a.code).localeCompare(String(b.code)))); }, 16);
  sub(col("workers"), s => state.workers = rows(s).sort((a, b) => a.name.localeCompare(b.name)), 32);
  sub(col("clockCards"), s => { state.cards = {}; s.docs.forEach(d => { if (d.data().active !== false) state.cards[d.id] = d.data().workerId; }); }, 64);
  sub(col("clockTags"), s => { state.tags = {}; s.docs.forEach(d => state.tags[d.id] = d.data()); }, 128);
  sub(ref("meta", "clock"), s => state.settings = s.exists() ? s.data() : {}, 256);
  sub(col("clockRates"), s => state.rates = rows(s).sort((a, b) => String(a.unit).localeCompare(String(b.unit)) || String(b.from).localeCompare(String(a.from))), 1024);
  if (isOwner()) sub(col("staff"), s => state.staff = rows(s).filter(p => p.active !== false).sort((a, b) => a.name.localeCompare(b.name)), 512);
}

// ---------- lookups ----------
export const worker = id => state.workers.find(w => w.id === id);
export const team = id => state.teams.find(t => t.id === id || t.farmId + "_" + t.id === id);
export const teamKey = t => t.farmId + "_" + t.id;
// Clocking follows the supervisor, not a fixed team: each supervisor's phone clocks their own crew, "c_<uid>".
// Workers move between crews by being scanned on another supervisor's phone. Planner teams stay as a worker's usual team.
export const crewKey = uid => "c_" + uid;
export const myCrew = () => crewKey(state.user.uid);
export function noteCrews(events) { (events || []).forEach(e => { if (e.teamId?.startsWith("c_") && e.by === e.teamId.slice(2) && e.byName) state.crewNames[e.teamId] = e.byName; }); }
export const teamName = key => {
  if (!key) return "";
  if (key === "yard") return "Not on a crew";
  if (key.startsWith("c_")) { const n = key === myCrew() ? state.me?.name : state.crewNames[key] || state.staff.find(p => "c_" + p.id === key)?.name; return n ? `${n}'s crew` : "another crew"; }
  const t = state.teams.find(x => teamKey(x) === key); return t ? t.name : key;
};
export const actName = id => id === "travel" ? "Travel" : (state.acts.find(a => a.id === id)?.label || id || "");
export const actCode = id => id === "travel" ? "TRAVEL" : (state.acts.find(a => a.id === id)?.code || id || "");
export const farmBlocks = farmId => state.blocks[farmId] || [];
// Block outlines for the location check: planBlocks.shape, copied read-only from Farm Master Data › Map Features.
export function blockShapes(farmId) {
  const out = {};
  farmBlocks(farmId).forEach(b => {
    let sh = b.shape; try { if (typeof sh === "string") sh = JSON.parse(sh); } catch (e) { sh = null; }
    if (Array.isArray(sh) && sh.length >= 3) out[b.code] = sh.map(p => Array.isArray(p) ? p : [p.lat, p.lng]);
  });
  return out;
}
export const rosterOf = key => state.workers.filter(w => w.active !== false && w.teamId === key);

// ---------- the day: events + team-day records for one farm and date ----------
export function watchDay(farmId, date, cb) {
  const st = { events: [], days: {} };
  const send = () => cb({ ...st });
  const u1 = onSnapshot(query(col("clockEvents"), where("farmId", "==", farmId), where("date", "==", date)), { includeMetadataChanges: true },
    s => { st.events = s.docs.map(d => ({ id: d.id, pending: d.metadata.hasPendingWrites, ...d.data() })); st.pending = s.metadata.hasPendingWrites; send(); }, e => { console.warn("events", e.code); send(); });
  const u2 = onSnapshot(query(col("clockDays"), where("farmId", "==", farmId), where("date", "==", date)),
    s => { st.days = {}; s.docs.forEach(d => st.days[d.data().teamId] = { id: d.id, ...d.data() }); send(); }, e => { console.warn("days", e.code); send(); });
  return () => { u1(); u2(); };
}

// Where the phone is (set by the screens when the office has "gps" on). Saved with every scan except undo.
let locator = () => null;
export const setLocator = fn => { locator = fn || (() => null); };
// Write one scan. Never awaits the server: offline it is queued and syncs later.
export function addEvent(e) {
  const r = doc(col("clockEvents"));
  const at = e.at || Date.now();
  const data = {
    kind: e.kind, farmId: e.farmId, date: e.date || today(new Date(at)), at,
    workerId: e.workerId || "", teamId: e.teamId || "", block: e.block || "", act: e.act || "", ref: e.ref || "",
    note: String(e.note || "").slice(0, 300), manual: !!e.manual, ...(e.kind !== "void" && locator() ? { loc: locator() } : {}),
    ...(e.kind === "piece" ? { unit: String(e.unit || "bin").slice(0, 20), qty: Math.max(1, Math.min(500, Math.round(Number(e.qty) || 1))) } : {}), by: state.user.uid, byName: state.me?.name || "", srv: serverTimestamp()
  };
  setDoc(r, data).catch(err => console.warn("event", err.code));
  return { id: r.id, ...data };
}

const dayId = (farmId, date, teamId) => `${farmId}_${date}_${teamId}`;
// Roll call is for the whole farm: one record per farm and day. Each save merges only the people this person marked,
// so two supervisors marking different people at the same time don't overwrite each other.
export function saveRoll(farmId, date, marks) {
  return setDoc(ref("clockDays", dayId(farmId, date, "roll")), { farmId, date, teamId: "roll", status: "roll", roll: marks, rollAt: serverTimestamp(), rollBy: state.user.uid, rollName: state.me?.name || "" }, { merge: true });
}
export function setDayStatus(farmId, date, teamId, status, extra = {}) {
  const who = status === "approved" ? { approvedAt: serverTimestamp(), approvedBy: state.user.uid, approvedName: state.me?.name || "" }
    : status === "closed" ? { closedAt: serverTimestamp(), closedBy: state.user.uid, closedName: state.me?.name || "" } : {};
  return setDoc(ref("clockDays", dayId(farmId, date, teamId)), { farmId, date, teamId, status, ...who, ...extra }, { merge: true });
}

// Events and team days for a date range (office export). One range filter only, so no extra index is needed.
export async function rangeData(farmId, from, to) {
  const [ev, dy] = await Promise.all([
    getDocs(query(col("clockEvents"), where("date", ">=", from), where("date", "<=", to))),
    getDocs(query(col("clockDays"), where("date", ">=", from), where("date", "<=", to)))
  ]);
  return { events: rows(ev).filter(e => e.farmId === farmId), days: rows(dy).filter(d => d.farmId === farmId) };
}

// ---------- workers, cards, block tags ----------
export async function saveWorker(w, photo) {
  const data = {
    no: String(w.no || "").trim().slice(0, 20), name: String(w.name || "").trim().slice(0, 80), idNumber: String(w.idNumber || "").replace(/\D/g, "").slice(0, 13),
    dob: w.dob || "", sex: w.sex || "", farmId: w.farmId || "", teamId: w.teamId || "", companyId: w.companyId || "", payType: w.payType || "hourly",
    phone: String(w.phone || "").trim().slice(0, 20), active: w.active !== false, updatedAt: serverTimestamp(), updatedBy: state.user.uid
  };
  if (!data.name) throw new Error("Type the worker's name.");
  if (data.no && state.workers.some(x => x.no === data.no && x.id !== w.id)) throw new Error(`Worker number ${data.no} is already used.`);
  if (data.idNumber && state.workers.some(x => x.idNumber === data.idNumber && x.id !== w.id)) throw new Error("A worker with this ID number already exists.");
  const r = w.id ? ref("workers", w.id) : doc(col("workers"));
  if (!w.id) Object.assign(data, { createdAt: serverTimestamp(), createdBy: state.user.uid, createdName: state.me?.name || "", cardId: "" });
  if (photo) data.hasIdPhoto = true;
  const b = writeBatch(db);
  b.set(r, data, { merge: true });
  if (photo) b.set(ref("workerFiles", r.id), { idPhoto: photo, at: serverTimestamp(), by: state.user.uid });
  b.commit().catch(err => console.warn("worker", err.code));
  return r.id;
}
export async function idPhoto(workerId) { try { const s = await getDoc(ref("workerFiles", workerId)); return s.exists() ? s.data().idPhoto : ""; } catch (e) { return ""; } }

// Give a worker a card. Their old card stops working (lost or broken card).
export function linkCard(serial, workerId) {
  const b = writeBatch(db), w = worker(workerId);
  if (w?.cardId && w.cardId !== serial) b.set(ref("clockCards", w.cardId), { active: false, endedAt: serverTimestamp() }, { merge: true });
  const other = state.cards[serial];
  if (other && other !== workerId) b.set(ref("workers", other), { cardId: "" }, { merge: true });
  b.set(ref("clockCards", serial), { workerId, active: true, at: serverTimestamp(), by: state.user.uid });
  b.set(ref("workers", workerId), { cardId: serial }, { merge: true });
  return b.commit();
}
export function unlinkCard(workerId) {
  const w = worker(workerId); if (!w?.cardId) return Promise.resolve();
  const b = writeBatch(db);
  b.set(ref("clockCards", w.cardId), { active: false, endedAt: serverTimestamp() }, { merge: true });
  b.set(ref("workers", workerId), { cardId: "" }, { merge: true });
  return b.commit();
}
export const saveTag = (serial, farmId, block) => setDoc(ref("clockTags", serial), { farmId, block, at: serverTimestamp(), by: state.user.uid });
export function saveRate(r) {
  const rate = Math.round(Number(r.rate) * 100) / 100;
  if (!r.unit || !(rate > 0)) throw new Error("Pick the unit and type a rate.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.from || "")) throw new Error("Pick the start date.");
  return setDoc(doc(col("clockRates")), { unit: r.unit, block: r.block || "", act: r.act || "", rate, from: r.from, active: true, at: serverTimestamp(), by: state.user.uid, byName: state.me?.name || "" });
}
export const endRate = id => setDoc(ref("clockRates", id), { active: false, endedAt: serverTimestamp(), endedBy: state.user.uid }, { merge: true });
export const saveSettings = s => setDoc(ref("meta", "clock"), { ...s, updatedAt: serverTimestamp(), updatedBy: state.user.uid }, { merge: true });
export const setStaffClock = (uid, clock) => updateDoc(ref("staff", uid), { clock: clock || null });

// Shrink a photo of an ID so it fits in one record (about 150–250 KB).
export async function shrinkPhoto(file, max = 1400) {
  const img = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  let q = 0.72, url = c.toDataURL("image/jpeg", q);
  while (url.length > 700000 && q > 0.3) { q -= 0.12; url = c.toDataURL("image/jpeg", q); }
  return url;
}
