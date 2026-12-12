// In-memory stand-in for Firebase Auth (tests only).
const users = JSON.parse(sessionStorage.getItem("fakeUsers") || "{}");
let cur = JSON.parse(sessionStorage.getItem("fakeCur") || "null"); const ls = new Set();
export const getAuth = () => ({}); export const connectAuthEmulator = () => {}; export const setPersistence = async () => {}; export const browserLocalPersistence = {};
export const onAuthStateChanged = (a, cb) => { ls.add(cb); setTimeout(() => cb(cur), 0); return () => ls.delete(cb); };
export async function signInWithEmailAndPassword(a, email, pin) { const u = window.__fakeUsers?.[email]; if (!u || u.pin !== pin) throw new Error("auth/wrong"); cur = { uid: u.uid, email }; sessionStorage.setItem("fakeCur", JSON.stringify(cur)); ls.forEach(f => f(cur)); }
export async function signOut() { cur = null; sessionStorage.removeItem("fakeCur"); ls.forEach(f => f(null)); }
export async function createUserWithEmailAndPassword(a, email, pin) { window.__fakeUsers ||= {}; if (window.__fakeUsers[email]) { const e = new Error("auth/email-already-in-use"); e.code = "auth/email-already-in-use"; throw e; } const uid = "n" + Object.keys(window.__fakeUsers).length; window.__fakeUsers[email] = { uid, pin }; return { user: { uid, email } }; }
