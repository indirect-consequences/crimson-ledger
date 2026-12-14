"""One-off: derive Overwolf icons from assets/icons/crimson-ledger.png (256x256 PNG under 30 KB, grey variant, .ico)."""
from pathlib import Path
from PIL import Image, ImageOps
root = Path(__file__).resolve().parent.parent
src = Image.open(root.parent / "assets" / "icons" / "crimson-ledger.png").convert("RGBA").resize((256, 256), Image.LANCZOS)
out = root / "public" / "icons"; out.mkdir(parents=True, exist_ok=True)
q = src.quantize(colors=64, method=Image.FASTOCTREE)          # keeps the PNG under the 30 KB store limit
q.save(out / "IconMouseOver.png", optimize=True)
grey = ImageOps.grayscale(src).convert("RGBA"); grey.putalpha(src.getchannel("A"))
grey.quantize(colors=32, method=Image.FASTOCTREE).save(out / "IconMouseNormal.png", optimize=True)
src.save(out / "desktop-icon.ico", sizes=[(16, 16), (32, 32), (48, 48), (256, 256)])
for f in out.iterdir(): print(f.name, f.stat().st_size)
