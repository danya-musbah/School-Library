import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(await readFile(path.join(root, "data/library.json"), "utf8"));
const all = [];
async function walk(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); }
  catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const current = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(current);
    else if (/\.pdf$/i.test(entry.name)) all.push(path.relative(root, current).split(path.sep).join("/"));
  }
}
await walk(path.join(root, "المناهج-الدراسية"));
const ids = new Set();
const paths = new Set();
const driveFileIds = new Set();
const localPaths = new Set();
const unavailable = [];
const errors = [];
const statusCounts = { available: 0, "requires-login": 0, missing: 0, invalid: 0, unverified: 0 };
for (const book of catalog.books) {
  if (ids.has(book.id)) errors.push(`Duplicate id: ${book.id}`);
  if (paths.has(book.pdf)) errors.push(`Duplicate catalog path: ${book.pdf}`);
  ids.add(book.id); paths.add(book.pdf);
  if (!book.title || !book.pdf) errors.push(`Incomplete required metadata: ${book.id}`);
  const fileSource = book.fileSource || (book.driveFileId ? "drive" : "local");
  const fileStatus = book.fileStatus || "unverified";
  if (!["drive", "local"].includes(fileSource)) errors.push(`Invalid file source: ${book.id}`);
  if (!Object.hasOwn(statusCounts, fileStatus)) errors.push(`Invalid file status: ${book.id}`);
  else statusCounts[fileStatus] += 1;
  if (book.driveFileId != null) {
    if (!/^[A-Za-z0-9_-]+$/.test(book.driveFileId)) errors.push(`Invalid Google Drive file ID: ${book.id}`);
    if (driveFileIds.has(book.driveFileId)) errors.push(`Duplicate Google Drive file ID: ${book.driveFileId}`);
    driveFileIds.add(book.driveFileId);
  }
  if (fileSource === "drive") {
    if (!book.driveFileId) errors.push(`Drive source has no file ID: ${book.id}`);
    continue;
  }
  localPaths.add(book.pdf);
  try {
    const info = await stat(path.join(root, ...book.pdf.split("/")));
    if (!info.isFile() && fileStatus !== "invalid") errors.push(`Local path is not a file: ${book.id}`);
    if (info.isFile() && fileStatus !== "available" && fileStatus !== "invalid") errors.push(`Local PDF exists but is not marked available: ${book.id}`);
  }
  catch (error) {
    if (error.code === "ENOENT") {
      unavailable.push(book);
      if (fileStatus === "available") errors.push(`Local PDF is marked available but missing: ${book.id}`);
    }
    else throw error;
  }
}
const missing = all.filter((file) => !localPaths.has(file));
console.log(`Filesystem PDFs: ${all.length}\nCatalog entries: ${catalog.books.length}\nGoogle Drive mappings: ${driveFileIds.size}\nFile status: ${statusCounts.available} available, ${statusCounts["requires-login"]} require Google access, ${statusCounts.missing} missing, ${statusCounts.invalid} invalid, ${statusCounts.unverified} unverified\nUnlinked books without local PDFs: ${unavailable.length}\nUncataloged local PDFs: ${missing.length}`);
const noCover = [];
for (const book of catalog.books) {
  try { await stat(path.join(root, ...book.cover.split("/"))); }
  catch { noCover.push(book.id); errors.push(`Missing cover: ${book.cover}`); }
}
console.log(`Generated covers: ${catalog.books.length - noCover.length}/${catalog.books.length}`);
if (missing.length) console.log(`Uncataloged files:\n${missing.map((file) => ` - ${file}`).join("\n")}`);
if (unavailable.length) console.warn(`Unlinked books have no local PDF and will not open until mapped:\n${unavailable.map((book) => ` - ${book.title} (${book.pdf})`).join("\n")}`);
const loginRequired = catalog.books.filter((book) => book.fileSource === "drive" && book.fileStatus === "requires-login");
if (loginRequired.length) console.warn(`Google Drive files require public Viewer access:\n${loginRequired.map((book) => ` - ${book.title} (${book.driveFileId})`).join("\n")}`);
if (errors.length || missing.length) {
  console.error([...errors, ...missing.map((file) => `Uncataloged PDF: ${file}`)].join("\n"));
  process.exitCode = 1;
}
