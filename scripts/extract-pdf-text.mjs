import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(await readFile(path.join(root, "data/library.json"), "utf8"));
const outputDir = path.join(root, "data", "extracted");
await mkdir(outputDir, { recursive: true });
let searchable = 0;
const scanned = [];
for (let index = 0; index < catalog.books.length; index += 1) {
  const book = catalog.books[index];
  const data = new Uint8Array(await readFile(path.join(root, ...book.pdf.split("/"))));
  const document = await pdfjs.getDocument({ data, useSystemFonts: true }).promise;
  const pages = [];
  let characters = 0;
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    const text = content.items.map((item) => "str" in item ? item.str : "").join(" ").replace(/\s+/g, " ").trim();
    if (text) { pages.push({ page: pageNumber, text }); characters += text.length; }
  }
  const record = { id: book.id, title: book.title, pages, pageCount: document.numPages, characters };
  await writeFile(path.join(outputDir, `${book.id}.json`), `${JSON.stringify(record)}\n`, "utf8");
  if (characters >= 100) searchable += 1; else scanned.push({ id: book.id, title: book.title, pdf: book.pdf, characters });
  await document.destroy();
  console.log(`[${index + 1}/${catalog.books.length}] ${book.title}: ${characters} text characters across ${pages.length} pages`);
}
await writeFile(path.join(outputDir, "report.json"), `${JSON.stringify({ pdfCount: catalog.books.length, searchable, scanned }, null, 2)}\n`);
console.log(`Extracted text for ${searchable} books. ${scanned.length} have insufficient extractable text and may require OCR.`);
