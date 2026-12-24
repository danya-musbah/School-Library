from PIL import Image, ImageDraw, ImageFont
import json
import os

with open("books.json", "r", encoding="utf-8") as source:
    books = json.load(source)

os.makedirs("assets/covers", exist_ok=True)


def font(size, bold=False):
    path = r"C:\Windows\Fonts\arialbd.ttf" if bold else r"C:\Windows\Fonts\arial.ttf"
    try:
        return ImageFont.truetype(path, size)
    except OSError:
        return ImageFont.load_default()


def wrap(text, text_font, limit):
    words = str(text).strip().split()
    lines = []
    current = ""
    for word in words:
        test = (current + " " + word).strip()
        if text_font.getbbox(test)[2] > limit and current:
            lines.append(current)
            current = word
        else:
            current = test
    if current:
        lines.append(current)
    return lines[:4]


generated = 0
for book in books:
    if book.get("cover"):
        continue

    width, height = 800, 1200
    image = Image.new("RGB", (width, height), (245, 241, 232))
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, width, height), fill=(36, 75, 58))
    draw.rectangle((38, 38, width - 38, height - 38), outline=(182, 154, 106), width=8)
    draw.rectangle((64, 64, width - 64, 210), fill=(25, 59, 45))
    draw.rectangle((64, 230, width - 64, height - 64), fill=(245, 241, 232))
    draw.rectangle((64, 230, width - 64, 238), fill=(182, 154, 106))

    title_font = font(54, True)
    subject_font = font(34)
    grade_font = font(30, True)

    title = book.get("title", "كتاب مدرسي")
    subject = book.get("subject", "المادة غير محددة")
    grade = book.get("grade", "كتب عامة")

    y = 285
    for line in wrap(title, title_font, 620):
        box = draw.textbbox((0, 0), line, font=title_font)
        draw.text(((width - (box[2] - box[0])) / 2, y), line, font=title_font, fill=(48, 44, 38))
        y += 72

    draw.rectangle((180, y + 20, width - 180, y + 28), fill=(101, 80, 128))
    y += 65
    for line in wrap(subject, subject_font, 620):
        box = draw.textbbox((0, 0), line, font=subject_font)
        draw.text(((width - (box[2] - box[0])) / 2, y), line, font=subject_font, fill=(101, 69, 47))
        y += 48

    draw.rounded_rectangle((150, height - 220, width - 150, height - 150), radius=24, fill=(128, 92, 64))
    box = draw.textbbox((0, 0), grade, font=grade_font)
    draw.text(((width - (box[2] - box[0])) / 2, height - 205), grade, font=grade_font, fill=(255, 255, 255))

    label_font = font(24, True)
    label = "غلاف بديل"
    box = draw.textbbox((0, 0), label, font=label_font)
    draw.text(((width - (box[2] - box[0])) / 2, 120), label, font=label_font, fill=(182, 154, 106))

    path = "assets/covers/" + book["id"] + ".webp"
    image.save(path, "WEBP", quality=82, method=6)
    book["cover"] = path
    generated += 1

with open("books.json", "w", encoding="utf-8") as destination:
    json.dump(books, destination, ensure_ascii=False, indent=2)

print(generated)
