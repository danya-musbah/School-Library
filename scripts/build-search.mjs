import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extractedDir = path.join(root, "data", "extracted");
const buckets = new Map();
const normalize = (value) => value.normalize("NFD").replace(/[\u064B-\u065F\u0670\u0640]/g, "").replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ").toLocaleLowerCase("ar");
for (const filename of (await readdir(extractedDir)).filter((name) => name.endsWith(".json") && name !== "report.json")) {
  const document = JSON.parse(await readFile(path.join(extractedDir, filename), "utf8"));
  for (const page of document.pages) {
    const sentences = page.text.match(/[^.!؟?]+[.!؟?]?/g) || [page.text];
    let chunk = "";
    for (const sentence of sentences) {
      const next = `${chunk} ${sentence}`.trim();
      if (next.length > 420 && chunk) {
        addChunk({ id: document.id, page: page.page, text: chunk });
        chunk = sentence.trim();
      } else chunk = next;
    }
    if (chunk) addChunk({ id: document.id, page: page.page, text: chunk });
  }
}
function addChunk(record) {
  const terms = new Set(normalize(record.text).split(" ").filter(Boolean));
  for (const term of terms) {
    const letter = term[0];
    if (!buckets.has(letter)) buckets.set(letter, new Map());
    const index = buckets.get(letter);
    if (!index.has(term)) index.set(term, new Map());
    index.get(term).set(`${record.id}:${record.page}`, { id: record.id, page: record.page });
  }
}
const output = path.join(root, "data", "search");
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const manifest = {};
let postings = 0;
for (const [letter, index] of buckets) {
  const filename = `u${letter.codePointAt(0).toString(16)}.json`;
  const shard = Object.fromEntries([...index].map(([term, pages]) => [term, [...pages.values()]]));
  postings += Object.values(shard).reduce((sum, records) => sum + records.length, 0);
  await writeFile(path.join(output, filename), `${JSON.stringify(shard)}\n`, "utf8");
  manifest[letter] = filename;
}
await writeFile(path.join(output, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
console.log(`Built ${postings} term postings across ${buckets.size} lazy-loaded search shards.`);
