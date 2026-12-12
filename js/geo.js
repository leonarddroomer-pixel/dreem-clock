// dreem Clock – the phone's location for each scan (office setting "gps", on by default; POPIA: workers are told).
// The phone keeps one live position while Clock is open, so a card tap never waits for GPS. GPS works with no signal.
let watchId = null, fix = null;
export function startGeo() {
  if (watchId != null || !navigator.geolocation) return;
  try {
    watchId = navigator.geolocation.watchPosition(
      p => { fix = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, at: Date.now() }; },
      () => {}, { enableHighAccuracy: true, maximumAge: 30000, timeout: 60000 });
  } catch (e) { watchId = null; }
}
export function stopGeo() { if (watchId != null) { try { navigator.geolocation.clearWatch(watchId); } catch (e) {} } watchId = null; fix = null; }
// The position to save with a scan: only if it is less than 3 minutes old. {lat, lng, acc (m)} or null.
export function scanLocation() {
  if (!fix || Date.now() - fix.at > 180000) return null;
  return { lat: Math.round(fix.lat * 1e6) / 1e6, lng: Math.round(fix.lng * 1e6) / 1e6, acc: Math.round(fix.acc) };
}
export const geoOn = () => watchId != null;
export const mapLink = l => `https://maps.google.com/?q=${l.lat},${l.lng}`;
