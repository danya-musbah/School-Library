import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(await readFile(path.join(root, "data/library.json"), "utf8"));
const all = [];
async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const current = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(current);
    else if (/\.pdf$/i.test(entry.name)) all.push(path.relative(root, current).split(path.sep).join("/"));
  }
}
await walk(path.join(root, "المناهج-الدراسية"));
const ids = new Set();
const paths = new Set();
const errors = [];
for (const book of catalog.books) {
  if (ids.has(book.id)) errors.push(`Duplicate id: ${book.id}`);
  if (paths.has(book.pdf)) errors.push(`Duplicate catalog path: ${book.pdf}`);
  ids.add(book.id); paths.add(book.pdf);
  try { await stat(path.join(root, ...book.pdf.split("/"))); }
  catch { errors.push(`Missing PDF: ${book.pdf}`); }
  if (!book.title || !book.pdf) errors.push(`Incomplete required metadata: ${book.id}`);
}
const missing = all.filter((file) => !paths.has(file));
const extra = [...paths].filter((file) => !all.includes(file));
console.log(`Filesystem PDFs: ${all.length}\nCatalog entries: ${catalog.books.length}\nMissing from catalog: ${missing.length}\nCatalog paths missing on disk: ${extra.length}`);
const noCover = [];
for (const book of catalog.books) {
  try { await stat(path.join(root, ...book.cover.split("/"))); }
  catch { noCover.push(book.id); errors.push(`Missing cover: ${book.cover}`); }
}
console.log(`Generated covers: ${catalog.books.length - noCover.length}/${catalog.books.length}`);
if (missing.length) console.log(`Uncataloged files:\n${missing.map((file) => ` - ${file}`).join("\n")}`);
if (errors.length || missing.length || extra.length) {
  console.error([...errors, ...extra.map((file) => `Catalog path not found: ${file}`)].join("\n"));
  process.exitCode = 1;
}
