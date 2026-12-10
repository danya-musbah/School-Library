import { open, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const catalogPath = path.join(root, "data", "library.json");
const overridesPath = path.join(root, "data", "metadata-overrides.json");
const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
let overrides = {};
try { overrides = JSON.parse(await readFile(overridesPath, "utf8")); }
catch (error) { if (error.code !== "ENOENT") throw error; }

async function getResponse(url) {
  return fetch(url, {
    headers: { Range: "bytes=0-4" },
    signal: AbortSignal.timeout(15000),
  });
}

async function pdfResponseStatus(response) {
  const reader = response.body?.getReader();
  const { value = new Uint8Array() } = reader ? await reader.read() : {};
  await reader?.cancel();
  const signature = Buffer.from(value).subarray(0, 5).toString("ascii");
  if (new URL(response.url).hostname === "accounts.google.com" || response.status === 401 || response.status === 403) return "requires-login";
  if (signature === "%PDF-") return "available";
  if (response.status === 404 || response.status === 410) return "missing";
  return "unverified";
}

async function checkDrive(book) {
  if (!/^[A-Za-z0-9_-]+$/.test(book.driveFileId)) {
    console.warn(`Invalid Google Drive file ID for ${book.id}.`);
    return "unverified";
  }
  try {
    const id = encodeURIComponent(book.driveFileId);
    const download = await getResponse(`https://drive.google.com/uc?export=download&id=${id}`);
    const downloadStatus = await pdfResponseStatus(download);
    if (downloadStatus !== "available") return downloadStatus;

    const preview = await getResponse(`https://drive.google.com/file/d/${id}/preview`);
    const previewHost = new URL(preview.url).hostname;
    await preview.body?.cancel();
    if (previewHost === "accounts.google.com" || preview.status === 401 || preview.status === 403) return "requires-login";
    return preview.ok ? "available" : "unverified";
  } catch (error) {
    console.warn(`Could not verify Google Drive access for ${book.id}: ${error.message}`);
    return "unverified";
  }
}

async function checkLocal(book) {
  try {
    const filePath = path.join(root, ...book.pdf.split("/"));
    const info = await stat(filePath);
    if (!info.isFile()) return "invalid";
    const handle = await open(filePath, "r");
    const signature = Buffer.alloc(5);
    try { await handle.read(signature, 0, signature.length, 0); }
    finally { await handle.close(); }
    if (signature.toString("ascii") !== "%PDF-") return "invalid";
    return "available";
  } catch (error) {
    if (error.code === "ENOENT") return "missing";
    throw error;
  }
}

const driveBooks = catalog.books.filter((book) => (book.fileSource || (book.driveFileId ? "drive" : "local")) === "drive" && book.driveFileId);
const driveStatuses = new Map();
let nextDriveBook = 0;
async function verifyDriveBatch() {
  while (nextDriveBook < driveBooks.length) {
    const book = driveBooks[nextDriveBook++];
    driveStatuses.set(book.id, await checkDrive(book));
  }
}
await Promise.all(Array.from({ length: Math.min(3, driveBooks.length) }, verifyDriveBatch));

const results = await Promise.all(catalog.books.map(async (book) => {
  const fileSource = book.fileSource || (book.driveFileId ? "drive" : "local");
  const fileStatus = fileSource === "drive" && book.driveFileId
    ? driveStatuses.get(book.id) || "unverified"
    : fileSource === "local"
      ? await checkLocal(book)
      : "unverified";
  book.fileSource = fileSource;
  book.fileStatus = fileStatus;
  if (fileSource === "drive" && book.driveFileId) {
    overrides[book.id] = {
      ...overrides[book.id],
      driveFileId: book.driveFileId,
      fileSource,
      fileStatus,
    };
  }
  return { title: book.title, fileSource, fileStatus, driveFileId: book.driveFileId || null };
}));

catalog.generatedAt = new Date().toISOString();
await writeFile(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
await writeFile(overridesPath, `${JSON.stringify(overrides, null, 2)}\n`, "utf8");

const counts = results.reduce((summary, item) => {
  summary[item.fileStatus] = (summary[item.fileStatus] || 0) + 1;
  return summary;
}, {});
console.log(`Checked ${results.length} books: ${counts.available || 0} available, ${counts["requires-login"] || 0} require Google access, ${counts.missing || 0} missing, ${counts.invalid || 0} invalid, ${counts.unverified || 0} unverified.`);
for (const item of results.filter((book) => book.fileStatus !== "available")) {
  console.log(` - ${item.title}: ${item.fileStatus}${item.driveFileId ? ` (${item.driveFileId})` : ""}`);
}
