# dreem Clock launcher icons from ../icon-512.png (run in the cloud build after `npx cap add android`).
import os
from PIL import Image
SRC = os.path.join(os.path.dirname(__file__), "..", "icon-512.png")
RES = os.path.join(os.path.dirname(__file__), "android", "app", "src", "main", "res")
src = Image.open(SRC).convert("RGBA")
for d, k in {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}.items():
    folder = os.path.join(RES, "mipmap-" + d); os.makedirs(folder, exist_ok=True)
    s = round(48 * k)
    src.resize((s, s), Image.LANCZOS).save(os.path.join(folder, "ic_launcher.png"))
    src.resize((s, s), Image.LANCZOS).save(os.path.join(folder, "ic_launcher_round.png"))
    f = round(108 * k); fg = Image.new("RGBA", (f, f), (0, 0, 0, 0)); inner = round(f * 0.66)
    fg.paste(src.resize((inner, inner), Image.LANCZOS), ((f - inner) // 2, (f - inner) // 2))
    fg.save(os.path.join(folder, "ic_launcher_foreground.png"))
vals = os.path.join(RES, "values"); os.makedirs(vals, exist_ok=True)
open(os.path.join(vals, "ic_launcher_background.xml"), "w").write(
    '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#1F5F3A</color>\n</resources>\n')
print("icons done")
