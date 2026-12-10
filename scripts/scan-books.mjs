import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const curriculum = path.join(root, "المناهج-الدراسية");
const output = path.join(root, "data");
const overridesPath = path.join(output, "metadata-overrides.json");
const gradeMap = new Map(["الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع", "الثامن", "التاسع"].map((name, index) => [name, index + 1]));
const subjects = [
  ["الرياضيات", /رياضيات/], ["اللغة العربية", /اللغة العربية|العربية/], ["العلوم", /علوم|العلوم/],
  ["التربية الإسلامية", /التربية الإسلامية|التربية الاسلامية|إسلامية|اسلامية/], ["الحاسوب", /حاسوب|الحاسوب/],
  ["التربية الفنية", /التربية الفنية/], ["التربية الموسيقية", /التربية الموسيقية/],
  ["التربية البدنية", /التربية البدنية/], ["التربية الوطنية", /التربية الوطنية/],
  ["الاجتماعيات", /اجتماعيات|الاجتماعيات/], ["اللغة الأمازيغية", /أمازيغية|امازيغية|الأمازيغية/],
  ["الخط العربي", /الخط العربي|كراسة الخط/],
];

async function walk(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); }
  catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else if (entry.isFile() && /\.pdf$/i.test(entry.name)) files.push(full);
  }
  return files;
}

async function metadata(file) {
  const relative = path.relative(root, file).split(path.sep).join("/");
  const filename = path.basename(file);
  const title = filename.replace(/\.pdf$/i, "").trim();
  const folderGrade = path.basename(path.dirname(file)).match(/^الصف\s+(.+)$/)?.[1];
  const titleGrade = title.match(/الصف\s+(الأول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع)/)?.[1];
  const grade = gradeMap.get(folderGrade) || gradeMap.get(titleGrade) || null;
  const subject = subjects.find(([, pattern]) => pattern.test(title))?.[0] || null;
  const semesterMatch = title.match(/الفصل(?:\s+الدراسي)?\s+(الأول|الثاني)/);
  const semester = semesterMatch ? (semesterMatch[1] === "الأول" ? "first" : "second") : "unknown";
  let type = "unknown";
  if (/دليل المعلم/.test(title)) type = "teacher-guide";
  else if (/كراسة.*الخط|الخط العربي/.test(title)) type = "handwriting-book";
  else if (/كراسة.*(أنشطة|النشاط)/.test(title)) type = "activity-book";
  else if (/كراسة.*(تدريبات|التدريب)/.test(title)) type = "workbook";
  else if (/كتاب التلميذ/.test(title)) type = "student-book";
  const year = title.match(/\b(20\d{2}[-–]\d{4})\b/)?.[1] || null;
  const stage = grade ? (grade <= 6 ? "primary" : "preparatory") : "unclassified";
  const id = `book-${createHash("sha256").update(relative).digest("hex").slice(0, 12)}`;
  const { size } = await stat(file);
  const partName = title.match(/الجزء\s+(الأول|الثاني|1|2)/)?.[1];
  const part = partName === "الأول" || partName === "1" ? 1 : partName === "الثاني" || partName === "2" ? 2 : null;
  return { id, title, filename, subject, stage, grade, semester, part, type, edition: null, year, pdf: relative, cover: `covers/${id}.webp`, size, keywords: subject ? [subject] : [], description: "", fileSource: "local", fileStatus: "unverified" };
}

await mkdir(output, { recursive: true });
let existingBooks = [];
try { existingBooks = JSON.parse(await readFile(path.join(output, "library.json"), "utf8")).books || []; }
catch (error) { if (error.code !== "ENOENT") throw error; }
const files = (await walk(curriculum)).sort((a, b) => a.localeCompare(b, "ar"));
const books = await Promise.all(files.map(metadata));
let overrides = {};
try { overrides = JSON.parse(await readFile(overridesPath, "utf8")); }
catch (error) { if (error.code !== "ENOENT") throw error; }
const existingById = new Map(existingBooks.map((book) => [book.id, book]));
const scannedIds = new Set(books.map((book) => book.id));
const scanned = books.map((book) => ({
  ...book,
  ...existingById.get(book.id),
  ...overrides[book.id],
  id: book.id,
  pdf: book.pdf,
  filename: book.filename,
  cover: book.cover,
  size: book.size,
  fileSource: "local",
  fileStatus: "unverified",
}));
const retained = existingBooks.filter((book) => !scannedIds.has(book.id)).map((book) => {
  const override = overrides[book.id] || {};
  const fileSource = override.fileSource || book.fileSource || (book.driveFileId ? "drive" : "local");
  return {
    ...book,
    ...override,
    fileSource,
    fileStatus: override.fileStatus || book.fileStatus || (fileSource === "drive" ? "unverified" : "missing"),
  };
});
const curated = [...scanned, ...retained];
await writeFile(path.join(output, "library.json"), `${JSON.stringify({ version: 1, generatedAt: new Date().toISOString(), books: curated }, null, 2)}\n`, "utf8");
const unclassified = curated.filter((book) => !book.grade || !book.subject || book.type === "unknown");
await writeFile(path.join(output, "unclassified.json"), `${JSON.stringify(unclassified.map(({ id, title, pdf, grade, subject, type }) => ({ id, title, pdf, grade, subject, type })), null, 2)}\n`, "utf8");

const byName = new Map();
const byHash = new Map();
for (const file of files) {
  const name = path.basename(file).toLocaleLowerCase("ar");
  const relative = path.relative(root, file).split(path.sep).join("/");
  if (!byName.has(name)) byName.set(name, []);
  byName.get(name).push(relative);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  const digest = hash.digest("hex");
  if (!byHash.has(digest)) byHash.set(digest, []);
  byHash.get(digest).push(relative);
}
const duplicateNames = [...byName.values()].filter((group) => group.length > 1);
const duplicateContent = [...byHash.entries()].filter(([, group]) => group.length > 1).map(([sha256, files]) => ({ sha256, files }));
await writeFile(path.join(output, "duplicates.json"), `${JSON.stringify({ duplicateNames, duplicateContent }, null, 2)}\n`, "utf8");
const lines = [
  "تقرير فهرس المكتبة",
  `ملفات PDF في المجلدات: ${files.length}`,
  `سجلات الكتالوج: ${curated.length}`,
  `سجلات تحتاج مراجعة بيانات: ${unclassified.length}`,
  `مجموعات أسماء متكررة: ${duplicateNames.length}`,
  `مجموعات محتوى متطابق (SHA-256): ${duplicateContent.length}`,
  "",
  "ملفات تحتاج مراجعة بيانات:",
  ...unclassified.map((book) => `- ${book.pdf} (الصف: ${book.grade ?? "غير محدد"}، المادة: ${book.subject ?? "غير محددة"}، النوع: ${book.type})`),
  "",
  "مجموعات المحتوى المتطابق:",
  ...duplicateContent.map((group) => `- ${group.files.join(" = ")} [${group.sha256}]`),
];
await writeFile(path.join(output, "catalog-report.txt"), `${lines.join("\n")}\n`, "utf8");
console.log(`Scanned ${files.length} PDFs; wrote ${curated.length} catalog entries, ${unclassified.length} metadata-review records, and ${duplicateContent.length} identical-content groups.`);
