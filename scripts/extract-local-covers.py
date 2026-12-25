import difflib
import glob
import json
import os
import re
import unicodedata

import pymupdf
from PIL import Image, ImageEnhance


ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PDF_ROOT = os.path.join(ROOT, "المناهج-الدراسية")
COVERS_DIR = os.path.join(ROOT, "assets", "covers")


def normalize(value):
    value = unicodedata.normalize("NFKC", str(value)).lower()
    value = value.replace("التلميذ", "التلميذ")
    value = re.sub(r"\.pdf$", "", value, flags=re.IGNORECASE)
    value = re.sub(r"[^0-9\u0600-\u06ffa-z]+", " ", value)
    return re.sub(r"\s+", " ", value).strip()


def title_score(file_name, book_title):
    left = normalize(file_name)
    right = normalize(book_title)
    score = difflib.SequenceMatcher(None, left, right).ratio()
    left_tokens = set(left.split())
    right_tokens = set(right.split())
    if left_tokens and right_tokens:
        score += 0.08 * len(left_tokens & right_tokens) / max(len(left_tokens), len(right_tokens))
    if left.startswith(right) or right.startswith(left):
        score += 0.12
    return min(score, 1.0)


with open(os.path.join(ROOT, "books.json"), "r", encoding="utf-8") as source:
    books = json.load(source)

os.makedirs(COVERS_DIR, exist_ok=True)
pdf_files = glob.glob(os.path.join(PDF_ROOT, "**", "*.pdf"), recursive=True)

matches = []
unmatched_pdfs = []
used_book_ids = set()
manual_matches = {
    "كتاب الحاسوب الصف الثامن.pdf": "book-bc297e3eca5d",
    "كتاب-القران-الكريم-الصف-السادس.pdf": "book-folder-b9f4ddcc6087",
}
pre_matched_pdfs = set()
for pdf_path in sorted(pdf_files):
    rel = os.path.relpath(pdf_path, PDF_ROOT)
    grade = rel.split(os.sep)[0]
    candidates = [book for book in books if book.get("grade") == grade]
    file_name = os.path.basename(pdf_path)
    manual_id = manual_matches.get(file_name)
    if manual_id:
        exact_book = next((book for book in candidates if book["id"] == manual_id), None)
    else:
        exact_candidates = []
        for book in candidates:
            if book["id"] in used_book_ids:
                continue
            source_names = [book.get("title"), book.get("sourceName"), book.get("driveFilename")]
            if any(normalize(file_name) == normalize(source_name) for source_name in source_names if source_name):
                exact_candidates.append(book)
        exact_book = exact_candidates[0] if exact_candidates else None
    if exact_book:
        used_book_ids.add(exact_book["id"])
        matches.append((pdf_path, exact_book, 1.0))
        pre_matched_pdfs.add(pdf_path)

for pdf_path in sorted(pdf_files):
    if pdf_path in pre_matched_pdfs:
        continue
    rel = os.path.relpath(pdf_path, PDF_ROOT)
    grade = rel.split(os.sep)[0]
    candidates = [book for book in books if book.get("grade") == grade]
    file_name = os.path.basename(pdf_path)

    exact_candidates = []
    for book in candidates:
        if book["id"] in used_book_ids:
            continue
        source_names = [book.get("title"), book.get("sourceName"), book.get("driveFilename")]
        if any(normalize(file_name) == normalize(source_name) for source_name in source_names if source_name):
            exact_candidates.append(book)
    if exact_candidates:
        exact_book = exact_candidates[0]
        used_book_ids.add(exact_book["id"])
        matches.append((pdf_path, exact_book, 1.0))
        continue

    manual_id = manual_matches.get(file_name)
    if manual_id:
        manual_book = next((book for book in candidates if book["id"] == manual_id), None)
        if manual_book and manual_book["id"] not in used_book_ids:
            used_book_ids.add(manual_book["id"])
            matches.append((pdf_path, manual_book, 1.0))
            continue

    ranked = []
    for book in candidates:
        if book["id"] in used_book_ids:
            continue
        ranked.append((title_score(file_name, book["title"]), book))
    ranked.sort(key=lambda item: item[0], reverse=True)

    if ranked and ranked[0][0] >= 0.58:
        score, book = ranked[0]
        used_book_ids.add(book["id"])
        matches.append((pdf_path, book, score))
    else:
        unmatched_pdfs.append({
            "pdf": rel,
            "grade": grade,
            "reason": "لم يوجد عنوان مطابق بثقة كافية",
            "bestMatch": ranked[0][1]["title"] if ranked else "",
            "score": round(ranked[0][0], 3) if ranked else 0
        })

extracted = []
failed = []

for pdf_path, book, score in matches:
    temp_png = os.path.join(COVERS_DIR, ".tmp-" + book["id"] + ".png")
    output = os.path.join(COVERS_DIR, book["id"] + ".webp")
    try:
        document = pymupdf.open(pdf_path)
        if document.page_count < 1:
            raise ValueError("الملف لا يحتوي على صفحات")
        page = document[0]
        pixmap = page.get_pixmap(matrix=pymupdf.Matrix(2.0, 2.0), alpha=False)
        pixmap.save(temp_png)
        document.close()

        image = Image.open(temp_png).convert("RGB")
        image.thumbnail((900, 1350), Image.Resampling.LANCZOS)
        image = ImageEnhance.Contrast(image).enhance(1.04)
        image.save(output, "WEBP", quality=90, method=6)
        book["cover"] = "assets/covers/" + book["id"] + ".webp"
        extracted.append({
            "id": book["id"],
            "title": book["title"],
            "grade": book["grade"],
            "pdf": os.path.relpath(pdf_path, ROOT),
            "cover": book["cover"],
            "matchScore": round(score, 3),
            "sourcePage": 1
        })
    except Exception as error:
        failed.append({
            "id": book["id"],
            "title": book["title"],
            "pdf": os.path.relpath(pdf_path, ROOT),
            "reason": str(error)
        })
    finally:
        if os.path.exists(temp_png):
            os.remove(temp_png)

with open(os.path.join(ROOT, "books.json"), "w", encoding="utf-8") as destination:
    json.dump(books, destination, ensure_ascii=False, indent=2)

matched_ids = {book["id"] for _, book, _ in matches}
catalog_without_pdf = [
    {
        "id": book["id"],
        "title": book["title"],
        "grade": book["grade"],
        "reason": "لم يتم العثور على ملف PDF مطابق داخل المجلد"
    }
    for book in books
    if book["id"] not in matched_ids
]

report = {
    "pdfCount": len(pdf_files),
    "matchedPdfCount": len(matches),
    "extractedCount": len(extracted),
    "failedExtractionCount": len(failed),
    "unmatchedPdfCount": len(unmatched_pdfs),
    "catalogWithoutPdfCount": len(catalog_without_pdf),
    "extracted": extracted,
    "failedExtraction": failed,
    "unmatchedPdfs": unmatched_pdfs,
    "catalogWithoutPdf": catalog_without_pdf
}

with open(os.path.join(ROOT, "cover-processing-report.json"), "w", encoding="utf-8") as destination:
    json.dump(report, destination, ensure_ascii=False, indent=2)

print(json.dumps({
    "pdfCount": report["pdfCount"],
    "matchedPdfCount": report["matchedPdfCount"],
    "extractedCount": report["extractedCount"],
    "failedExtractionCount": report["failedExtractionCount"],
    "unmatchedPdfCount": report["unmatchedPdfCount"],
    "catalogWithoutPdfCount": report["catalogWithoutPdfCount"]
}, ensure_ascii=False, indent=2))
