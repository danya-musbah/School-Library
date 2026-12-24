import json
import subprocess
import urllib.request
import urllib.error
import os

import pymupdf
from PIL import Image, ImageEnhance, ImageChops

original_text = subprocess.check_output(
    ["git", "show", "HEAD:books.json"], text=True, encoding="utf-8"
)
original = json.loads(original_text)
alternate_missing = {
    book["id"] for book in original
    if book.get("cover") == "assets/covers/" + book["id"] + ".webp"
}

with open("books.json", "r", encoding="utf-8") as source:
    books = json.load(source)

extracted = 0
failed = []

for book in books:
    if book["id"] not in alternate_missing:
        continue

    file_id = book.get("fileId")
    if not file_id:
        failed.append(book["id"])
        continue

    url = "http://127.0.0.1:4174/api/pdf/" + book["id"]
    pdf_path = "assets/covers/.tmp-" + book["id"] + ".pdf"
    try:
        with urllib.request.urlopen(url, timeout=40) as response:
            pdf_bytes = response.read()
        if len(pdf_bytes) < 5 or not pdf_bytes.startswith(b"%PDF-"):
            raise ValueError("Not a PDF response")
        with open(pdf_path, "wb") as pdf_file:
            pdf_file.write(pdf_bytes)

        document = pymupdf.open(pdf_path)
        if document.page_count < 1:
            raise ValueError("Empty PDF")
        pixmap = document[0].get_pixmap(matrix=pymupdf.Matrix(2.0, 2.0), alpha=False)
        temp_image = "assets/covers/.tmp-" + book["id"] + ".png"
        pixmap.save(temp_image)
        document.close()

        image = Image.open(temp_image).convert("RGB")
        non_white = ImageChops_invert(image)
        crop_box = non_white.point(lambda value: 255 if value > 248 else 0).getbbox()
        if crop_box:
            image = image.crop(crop_box)

        image.thumbnail((900, 1350), Image.Resampling.LANCZOS)
        image = ImageEnhance.Contrast(image).enhance(1.06)
        output = "assets/covers/" + book["id"] + ".webp"
        image.save(output, "WEBP", quality=88, method=6)
        book["cover"] = output
        extracted += 1
    except (urllib.error.URLError, urllib.error.HTTPError, OSError, ValueError, RuntimeError) as error:
        failed.append(book["id"])
        print("Failed", book["id"], str(error))
    finally:
        for temp_path in (pdf_path, "assets/covers/.tmp-" + book["id"] + ".png"):
            if os.path.exists(temp_path):
                os.remove(temp_path)

with open("books.json", "w", encoding="utf-8") as destination:
    json.dump(books, destination, ensure_ascii=False, indent=2)

print("extracted=" + str(extracted))
print("failed=" + str(len(failed)))
print("failed_ids=" + ",".join(failed))
