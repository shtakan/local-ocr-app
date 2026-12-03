from PIL import Image, ImageDraw, ImageFilter

S = 2048
img = Image.new("RGB", (S, S), "#0a0c11")

# diagonal gradient
top = (26, 34, 64)
bottom = (8, 10, 18)
grad = Image.new("RGB", (1, S))
for y in range(S):
    t = y / (S - 1)
    grad.putpixel((0, y), tuple(round(top[i] * (1 - t) + bottom[i] * t) for i in range(3)))
grad = grad.resize((S, S))
img.paste(grad, (0, 0))

# soft teal glow behind the document
glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
gd = ImageDraw.Draw(glow)
gd.ellipse((520, 620, 1528, 1500), fill=(45, 212, 191, 70))
glow = glow.filter(ImageFilter.GaussianBlur(180))
img = Image.alpha_composite(img.convert("RGBA"), glow)

layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(layer)

# document card
d.rounded_rectangle((714, 604, 1334, 1420), radius=52, fill=(16, 22, 42, 245), outline=(58, 72, 112, 255), width=10)

# text lines
lines = [(800, 760, 452, (196, 208, 238, 235)),
         (800, 872, 368, (196, 208, 238, 235)),
         (800, 984, 420, (94, 234, 212, 255)),
         (800, 1096, 252, (196, 208, 238, 200))]
for x, y, w, color in lines:
    d.rounded_rectangle((x, y, x + w, y + 38), radius=19, fill=color)

# scan brackets
arm = 210
pad = 258
width = 66
col = (232, 238, 255, 255)
for cx, cy, sx, sy in [(pad, pad, 1, 1), (S - pad, pad, -1, 1), (pad, S - pad, 1, -1), (S - pad, S - pad, -1, -1)]:
    d.line((cx, cy, cx + sx * arm, cy), fill=col, width=width)
    d.line((cx, cy, cx, cy + sy * arm), fill=col, width=width)

# scan line with glow
scan = Image.new("RGBA", (S, S), (0, 0, 0, 0))
sd = ImageDraw.Draw(scan)
sd.rounded_rectangle((420, 1152, 1628, 1178), radius=13, fill=(45, 212, 191, 235))
scan = scan.filter(ImageFilter.GaussianBlur(22))
layer = Image.alpha_composite(layer, scan)
d = ImageDraw.Draw(layer)
d.rounded_rectangle((460, 1158, 1588, 1172), radius=7, fill=(153, 246, 228, 255))

img = Image.alpha_composite(img, layer)

# rounded square mask
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle((0, 0, S - 1, S - 1), radius=452, fill=255)
img.putalpha(mask)
img = img.resize((1024, 1024), Image.LANCZOS)
img.save("app-icon.png")
print("saved app-icon.png", img.size)
