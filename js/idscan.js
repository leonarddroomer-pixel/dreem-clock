// dreem Clock – read the barcode on a South African ID so a new worker's details fill themselves in.
//   Smart ID card: PDF417 on the back = SURNAME|NAMES|SEX|NATIONALITY|ID NUMBER|DATE OF BIRTH|COUNTRY OF BIRTH|STATUS|…
//   Green ID book: a 1-D barcode (Code 39) with the 13-digit ID number only.
// The photo is read on the phone (never sent anywhere) and is not kept: only the filled-in fields are saved.
// Uses the phone's own barcode reader (BarcodeDetector) when Chrome has one, else ZXing (js/vendor/zxing.min.js,
// Apache 2.0, cached by the service worker so it also works offline).

const titleCase = s => String(s || "").toLowerCase().replace(/(^|[\s'-])\p{L}/gu, m => m.toUpperCase()).trim();

// Barcode text -> {idNumber, names, surname, sex, kind} or null.
export function parseIdBarcode(text) {
  const t = String(text || "").trim();
  if (!t) return null;
  if (t.includes("|")) {
    const f = t.split("|").map(x => x.trim());
    const idNumber = f.find(x => /^\d{13}$/.test(x));
    if (!idNumber) return null;
    const sex = /^(M|MALE)$/i.test(f[2]) ? "M" : /^(F|FEMALE)$/i.test(f[2]) ? "F" : "";
    return { kind: "smart", idNumber, surname: titleCase(f[0]), names: titleCase(f[1]), sex };
  }
  const digits = t.replace(/\D/g, "");
  return digits.length === 13 ? { kind: "book", idNumber: digits, surname: "", names: "", sex: "" } : null;
}

let zxing = null;
function loadZxing() {
  if (window.ZXing) return Promise.resolve(window.ZXing);
  return zxing ||= new Promise((ok, no) => {
    const s = document.createElement("script");
    s.src = new URL("./vendor/zxing.min.js", import.meta.url).href;
    s.onload = () => window.ZXing ? ok(window.ZXing) : no(new Error("Barcode reader didn't load."));
    s.onerror = () => { zxing = null; no(new Error("Barcode reader didn't load. Open the app once with signal.")); };
    document.head.appendChild(s);
  });
}

// Draw the photo on a canvas no wider than max, optionally turned 90 degrees.
async function toCanvas(file, max, turn) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const c = document.createElement("canvas");
  c.width = turn ? h : w; c.height = turn ? w : h;
  const g = c.getContext("2d", { willReadFrequently: true });
  if (turn) { g.translate(h, 0); g.rotate(Math.PI / 2); }
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  return c;
}

// Read an ID barcode from a photo file. Returns the parsed fields, or throws with a plain message.
export async function readIdBarcode(file) {
  const texts = [];
  if ("BarcodeDetector" in window) {
    try {
      const formats = await BarcodeDetector.getSupportedFormats();
      const want = ["pdf417", "code_39", "code_128"].filter(f => formats.includes(f));
      if (want.length) {
        const found = await new BarcodeDetector({ formats: want }).detect(await createImageBitmap(file));
        found.forEach(b => texts.push(b.rawValue));
      }
    } catch (e) { /* fall through to ZXing */ }
  }
  for (const t of texts) { const p = parseIdBarcode(t); if (p) return p; }
  const Z = await loadZxing();
  const hints = new Map([[Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.PDF_417, Z.BarcodeFormat.CODE_39, Z.BarcodeFormat.CODE_128]], [Z.DecodeHintType.TRY_HARDER, true]]);
  const reader = new Z.MultiFormatReader(); reader.setHints(hints);
  for (const [max, turn] of [[2000, false], [2000, true], [1400, false], [2800, false], [1400, true]]) {
    try {
      const c = await toCanvas(file, max, turn);
      const bin = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(c)));
      const p = parseIdBarcode(reader.decode(bin, hints).getText());
      if (p) return p;
    } catch (e) { /* try the next size or angle */ }
  }
  throw new Error("Couldn't read the barcode. Fill the photo with the barcode, hold still, in good light, or type the details.");
}
