// In-memory stand-in for Firestore (tests only): enough of the API that dreem Clock uses.
const D = window.__fakeDB ||= {}; const L = new Set(); let n = 0;
const key = segs => segs.join("/");
export const initializeFirestore = () => ({}); export const connectFirestoreEmulator = () => {}; export const persistentLocalCache = () => ({}); export const persistentMultipleTabManager = () => ({});
export const serverTimestamp = () => ({ __ts: Date.now() });
export function collection(db, ...segs) { return { type: "col", path: key(segs) }; }
export function doc(a, ...segs) { if (a && a.type === "col" && !segs.length) return { type: "doc", path: a.path + "/" + "auto" + (++n) + Math.random().toString(36).slice(2, 6), get id() { return this.path.split("/").pop(); } };
  const p = a && a.type === "col" ? a.path + "/" + segs.join("/") : key(segs); return { type: "doc", path: p, get id() { return p.split("/").pop(); } }; }
export const where = (f, op, v) => ({ f, op, v });
export const query = (c, ...w) => ({ type: "q", path: c.path, w });
const match = (d, w) => w.every(({ f, op, v }) => op === "==" ? d[f] === v : op === ">=" ? d[f] >= v : op === "<=" ? d[f] <= v : true);
const inCol = (p, col) => p.startsWith(col + "/") && !p.slice(col.length + 1).includes("/");
const snapDoc = p => ({ id: p.split("/").pop(), exists: () => p in D, data: () => D[p] ? structuredClone(D[p]) : undefined, metadata: { hasPendingWrites: false } });
function run(r) { if (r.type === "doc") return snapDoc(r.path); const w = r.w || []; const docs = Object.keys(D).filter(p => inCol(p, r.path) && match(D[p], w)).map(snapDoc); return { docs, forEach: f => docs.forEach(f), metadata: { hasPendingWrites: false } }; }
export const getDoc = async r => run(r); export const getDocs = async q => run(q);
export function onSnapshot(r, a, b, c) { const next = typeof a === "function" ? a : b; const fn = () => next(run(r)); L.add(fn); setTimeout(fn, 0); return () => L.delete(fn); }
const fire = () => setTimeout(() => L.forEach(f => f()), 0);
function write(p, data, merge) { if (window.__deny && window.__deny(p, data)) throw new Error("permission-denied"); D[p] = merge ? { ...(D[p] || {}), ...data } : { ...data }; window.__writes = (window.__writes || 0) + 1; }
export async function setDoc(r, data, o) { write(r.path, data, o?.merge); fire(); }
export async function updateDoc(r, data) { if (!(r.path in D)) throw new Error("not-found"); write(r.path, data, true); fire(); }
export function writeBatch() { const ops = []; return { set(r, d, o) { ops.push(() => write(r.path, d, o?.merge)); }, update(r, d) { ops.push(() => write(r.path, d, true)); }, delete(r) { ops.push(() => { delete D[r.path]; }); }, async commit() { ops.forEach(f => f()); fire(); } }; }
