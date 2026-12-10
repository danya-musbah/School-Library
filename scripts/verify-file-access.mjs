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

async function previewResponseStatus(book) {
  try {
    const response = await getResponse(`https://drive.google.com/file/d/${encodeURIComponent(book.driveFileId)}/preview`);
    const finalHost = new URL(response.url).hostname;
    await response.body?.cancel();
    if (finalHost === "accounts.google.com" || response.status === 401 || response.status === 403) return "requires-login";
    if (response.status === 404 || response.status === 410) return "missing";
    return response.ok ? "available" : "unverified";
  } catch (error) {
    console.warn(`Could not verify Google Drive preview for ${book.id}: ${error.message}`);
    return "unverified";
  }
}

async function checkDrive(book) {
  if (!/^[A-Za-z0-9_-]+$/.test(book.driveFileId)) {
    console.warn(`Invalid Google Drive file ID for ${book.id}.`);
    return { status: "unverified", downloadStatus: "unverified", previewStatus: "unverified" };
  }
  let downloadStatus = "unverified";
  try {
    const id = encodeURIComponent(book.driveFileId);
    const download = await getResponse(`https://drive.google.com/uc?export=download&id=${id}`);
    downloadStatus = await pdfResponseStatus(download);
  } catch (error) {
    console.warn(`Could not verify Google Drive download for ${book.id}: ${error.message}`);
  }
  const previewStatus = await previewResponseStatus(book);
  const statuses = [downloadStatus, previewStatus];
  const status = statuses.includes("requires-login")
    ? "requires-login"
    : statuses.includes("missing")
      ? "missing"
      : statuses.every((item) => item === "available")
        ? "available"
        : "unverified";
  return { status, downloadStatus, previewStatus };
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
  const driveStatus = fileSource === "drive" && book.driveFileId ? driveStatuses.get(book.id) : null;
  const fileStatus = driveStatus
    ? driveStatus.status
    : fileSource === "local"
      ? await checkLocal(book)
      : "unverified";
  book.fileSource = fileSource;
  book.fileStatus = fileStatus;
  if (fileSource === "drive" && book.driveFileId) {
    book.fileVerification = driveStatus
      ? { download: driveStatus.downloadStatus, preview: driveStatus.previewStatus }
      : undefined;
    overrides[book.id] = {
      ...overrides[book.id],
      driveFileId: book.driveFileId,
      fileSource,
      fileStatus,
      fileVerification: driveStatus
        ? { download: driveStatus.downloadStatus, preview: driveStatus.previewStatus }
        : undefined,
    };
  }
  return {
    title: book.title,
    fileSource,
    fileStatus,
    driveFileId: book.driveFileId || null,
    downloadStatus: driveStatus?.downloadStatus,
    previewStatus: driveStatus?.previewStatus,
  };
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
  const details = item.fileSource === "drive" ? ` (download: ${item.downloadStatus}, preview: ${item.previewStatus})` : "";
  console.log(` - ${item.title}: ${item.fileStatus}${details}`);
}
