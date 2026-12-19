import sys
from PIL import Image, ImageDraw, ImageFont
root = sys.argv[1]
tones = "#f6ede4 #f3e7db #f7ead0 #eadaba #d7bd96 #a07e56 #825c43 #604134 #3a312a #292420".split()
S, LAB, COLS = 512, 56, 5
sheet = Image.new("RGB", (COLS * S, 2 * (S + LAB)), "white")
dr = ImageDraw.Draw(sheet)
try: font = ImageFont.truetype("arial.ttf", 26)
except OSError: font = ImageFont.load_default()
for i, t in enumerate(tones):
    x, y = (i % COLS) * S, (i // COLS) * (S + LAB)
    sheet.paste(Image.open(f"{root}/m{i + 1:02d}/avatar_front34.png").convert("RGB"), (x, y))
    dr.rectangle([x + 16, y + S + 12, x + 48, y + S + 44], fill=t, outline="#888888")
    dr.text((x + 60, y + S + 13), f"Monk {i + 1:02d}  {t}", fill="#222222", font=font)
sheet.save(f"{root}/monk_contact_sheet.png")
print("SHEET", sheet.size)
