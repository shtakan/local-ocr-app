from PIL import Image, ImageDraw, ImageFont

W, H = 900, 1100
img = Image.new("RGB", (W, H), "#f7f4ec")
d = ImageDraw.Draw(img)

font_path = "C:/Windows/Fonts/segoeui.ttf"
bold_path = "C:/Windows/Fonts/segoeuib.ttf"
f_title = ImageFont.truetype(bold_path, 44)
f_text = ImageFont.truetype(font_path, 34)
f_small = ImageFont.truetype(font_path, 28)

y = 80
lines = [
    ("ООО «Ромашка»", f_title, "#111111"),
    ("Кассовый чек № 0042", f_text, "#222222"),
    ("Дата: 12.03.2026 14:35", f_text, "#222222"),
    ("", f_small, "#222222"),
    ("1. Кофе латте   2 × 250.00 = 500.00", f_text, "#111111"),
    ("2. Круассан     1 × 180.00 = 180.00", f_text, "#111111"),
    ("3. Сок апельсин 1 × 120.00 = 120.00", f_text, "#111111"),
    ("", f_small, "#222222"),
    ("ИТОГО: 800.00 RUB", f_title, "#111111"),
    ("Оплата: банковская карта", f_text, "#222222"),
    ("Спасибо за покупку!", f_small, "#444444"),
]
for text, font, color in lines:
    if text:
        d.text((70, y), text, font=font, fill=color)
    y += 78 if font is f_title else 62

d.rectangle((40, 40, W - 40, H - 40), outline="#c9c2b2", width=4)
img.save("docs/receipt-test.png", quality=95)
print("saved docs/receipt-test.png")
