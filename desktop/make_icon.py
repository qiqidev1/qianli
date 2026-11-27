"""生成阡理桌面图标（多尺寸 .ico）。

零第三方依赖之外只用到本机 Pillow（Python 3.12 + Pillow 12）。
    python desktop\\make_icon.py
产出：desktop\\qianli.ico（16/24/32/48/64/128/256 共 7 档）
"""

import os
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "qianli.ico")

S = 1024  # 先在 1024 画布上画，缩到小尺寸时边缘更干净
TOP = (28, 68, 56)      # 墨绿（与工作台主色 #1f4a3d 同族，略深）
BOTTOM = (48, 112, 91)  # 略亮的墨绿
CREAM = (250, 248, 243) # 米白，与界面底色一致

# 1) 竖向渐变底
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
draw = ImageDraw.Draw(img)
for y in range(S):
    t = y / (S - 1)
    c = tuple(int(TOP[i] + (BOTTOM[i] - TOP[i]) * t) for i in range(3)) + (255,)
    draw.line([(0, y), (S, y)], fill=c)

# 2) 圆角裁切
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.225), fill=255)
img.putalpha(mask)

# 3) 内描边（浅色细线，小尺寸时也能看出边界）
ring = Image.new("RGBA", (S, S), (0, 0, 0, 0))
inset = int(S * 0.035)
ImageDraw.Draw(ring).rounded_rectangle(
    [inset, inset, S - inset, S - inset],
    radius=int(S * 0.195), outline=(255, 255, 255, 46), width=max(2, int(S * 0.010)),
)
img = Image.alpha_composite(img, ring)

# 4) 居中一个「阡」字
font = None
for path, idx in ((r"C:\Windows\Fonts\msyhbd.ttc", 0), (r"C:\Windows\Fonts\msyh.ttc", 0), (r"C:\Windows\Fonts\simhei.ttf", 0)):
    try:
        font = ImageFont.truetype(path, int(S * 0.58), index=idx)
        break
    except Exception:
        continue
if font is None:
    font = ImageFont.load_default()

text = "阡"
draw = ImageDraw.Draw(img)
bbox = draw.textbbox((0, 0), text, font=font)
tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
draw.text(
    ((S - tw) / 2 - bbox[0], (S - th) / 2 - bbox[1] - int(S * 0.012)),
    text, font=font, fill=CREAM + (255,),
)

# 5) 右下角一个米白小方块，暗示「句」的层级（小而克制）
dot = int(S * 0.075)
pad = int(S * 0.155)
ImageDraw.Draw(img).rounded_rectangle(
    [S - pad - dot, S - pad - dot, S - pad, S - pad],
    radius=int(dot * 0.28), fill=(212, 226, 210, 210),
)

img.save(OUT, format="ICO", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("icon written:", OUT, os.path.getsize(OUT), "bytes")
