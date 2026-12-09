import { createCanvas, DOMMatrix, ImageData, Path2D } from "@napi-rs/canvas";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

globalThis.DOMMatrix ||= DOMMatrix;
globalThis.ImageData ||= ImageData;
globalThis.Path2D ||= Path2D;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(await readFile(path.join(root, "data/library.json"), "utf8"));
const covers = path.join(root, "covers");
await mkdir(covers, { recursive: true });
let generated = 0;
for (let index = 0; index < catalog.books.length; index += 1) {
  const book = catalog.books[index];
  const target = path.join(root, ...book.cover.split("/"));
  const bytes = new Uint8Array(await readFile(path.join(root, ...book.pdf.split("/"))));
  const document = await pdfjs.getDocument({ data: bytes, useSystemFonts: true }).promise;
  const page = await document.getPage(1);
  const source = page.getViewport({ scale: 1 });
  const scale = 320 / source.width;
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
  await writeFile(target, canvas.toBuffer("image/webp", 78));
  page.cleanup();
  await document.destroy();
  generated += 1;
  console.log(`[${index + 1}/${catalog.books.length}] ${book.title}`);
}
console.log(`Generated ${generated} WebP cover thumbnails.`);
