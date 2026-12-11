// Card and tag reading with the phone's NFC (Web NFC: Chrome on Android, HTTPS only).
// We only use the tag's serial number, so any cheap 13.56 MHz NTAG card, wristband or sticker works.
export const nfcSupported = () => typeof window !== "undefined" && "NDEFReader" in window;

let ctrl = null, last = { id: "", at: 0 };
export const normSerial = s => String(s || "").toLowerCase().replace(/[^0-9a-f]/g, "");

// Start listening. onTag(serial) for each new tap (the same card within 2.5 s is ignored).
export async function startScan(onTag, onError) {
  stopScan();
  if (!nfcSupported()) throw new Error("This phone or browser can't read NFC. Use Chrome on an Android phone with NFC switched on.");
  ctrl = new AbortController();
  const reader = new NDEFReader();
  reader.onreading = e => {
    const id = normSerial(e.serialNumber);
    if (!id) return onError?.("This tag has no serial number. Use another card.");
    if (id === last.id && Date.now() - last.at < 2500) return;
    last = { id, at: Date.now() };
    onTag(id);
  };
  reader.onreadingerror = () => onError?.("Couldn't read that card. Hold it still against the back of the phone.");
  await reader.scan({ signal: ctrl.signal });
}
export function stopScan() { if (ctrl) { try { ctrl.abort(); } catch (e) {} ctrl = null; } }
export const scanning = () => !!ctrl;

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
