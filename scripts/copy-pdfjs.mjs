import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageRoot = path.join(root, "node_modules", "pdfjs-dist");
const source = path.join(packageRoot, "build");
const target = path.join(root, "assets", "vendor", "pdfjs");
await mkdir(target, { recursive: true });
for (const filename of ["pdf.min.mjs", "pdf.worker.min.mjs"]) {
  await copyFile(path.join(source, filename), path.join(target, filename));
}
await copyFile(path.join(packageRoot, "LICENSE"), path.join(target, "LICENSE"));
console.log("Copied the pinned PDF.js viewer and worker into assets/vendor/pdfjs.");
