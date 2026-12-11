// Card and tag reading. Two ways, same result (the tag's serial number as lowercase hex):
// - Inside the dreem Clock Android app: the native ClockNfc reader (Android reader mode). Reads whenever it is on,
//   no browser permission, no "Empty tag" pop-up.
// - In Chrome on Android: Web NFC (HTTPS only), started with the Start scanning button.
// Only the serial number is used, so any cheap 13.56 MHz NTAG card, wristband or sticker works.
const NATIVE = () => typeof window !== "undefined" && window.Capacitor?.isNativePlatform?.() && window.Capacitor?.Plugins?.ClockNfc;
export const isNativeApp = () => !!(typeof window !== "undefined" && window.Capacitor?.isNativePlatform?.());
export const nativeNfc = () => !!NATIVE();
export const nfcSupported = () => !!NATIVE() || (typeof window !== "undefined" && "NDEFReader" in window);

let ctrl = null, nativeSub = null, nativeOn = false, last = { id: "", at: 0 };
export const normSerial = s => String(s || "").toLowerCase().replace(/[^0-9a-f]/g, "");

function deliver(raw, onTag, onError) {
  const id = normSerial(raw);
  if (!id) return onError?.("This tag has no serial number. Use another card.");
  if (id === last.id && Date.now() - last.at < 2500) return;
  last = { id, at: Date.now() };
  onTag(id);
}

// Start listening. onTag(serial) for each new tap (the same card within 2.5 s is ignored).
export async function startScan(onTag, onError) {
  stopScan();
  const P = NATIVE();
  if (P) {
    const st = await P.status();
    if (!st.supported) throw new Error("This phone has no NFC reader.");
    if (!st.enabled) { const e = new Error("NFC is switched off. Switch it on in the phone's settings."); e.name = "NfcOff"; throw e; }
    nativeSub = await P.addListener("tag", d => deliver(d.id, onTag, onError));
    await P.start(); nativeOn = true;
    return;
  }
  if (!("NDEFReader" in window)) throw new Error("This phone or browser can't read NFC. Use Chrome on an Android phone with NFC switched on.");
  ctrl = new AbortController();
  const reader = new NDEFReader();
  reader.onreading = e => deliver(e.serialNumber, onTag, onError);
  reader.onreadingerror = () => onError?.("Couldn't read that card. Hold it still against the back of the phone.");
  await reader.scan({ signal: ctrl.signal });
}
export function stopScan() {
  if (ctrl) { try { ctrl.abort(); } catch (e) {} ctrl = null; }
  if (nativeOn || nativeSub) { const P = NATIVE(); try { P?.stop(); } catch (e) {} try { nativeSub?.remove(); } catch (e) {} nativeSub = null; nativeOn = false; }
}
export const scanning = () => !!ctrl || nativeOn;
export const openNfcSettings = () => { try { NATIVE()?.openSettings(); } catch (e) {} };

// Feedback the supervisor can feel and hear in the orchard.
let ac = null;
export function beep(ok = true) {
  try { navigator.vibrate?.(ok ? 80 : [60, 60, 60, 60, 200]); } catch (e) {}
  try {
    ac ||= new (window.AudioContext || window.webkitAudioContext)();
    const o = ac.createOscillator(), g = ac.createGain();
    o.frequency.value = ok ? 1320 : 300; o.type = ok ? "sine" : "square";
    g.gain.setValueAtTime(0.25, ac.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + (ok ? 0.15 : 0.5));
    o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime + (ok ? 0.15 : 0.5));
  } catch (e) {}
}
