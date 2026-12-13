// In-memory stand-in for Firebase Storage (tests only).
const F = window.__fakeFiles ||= {};
export const getStorage = () => ({});
export const ref = (st, path) => ({ path });
export async function uploadBytes(r, blob, meta) { F[r.path] = { size: blob.size, type: meta?.contentType || blob.type, blob }; return { ref: r }; }
export async function getBlob(r) { if (!F[r.path]) throw new Error("storage/object-not-found"); return F[r.path].blob; }
export async function getDownloadURL(r) { if (!F[r.path]) throw new Error("storage/object-not-found"); return "about:blank#" + encodeURIComponent(r.path); }
