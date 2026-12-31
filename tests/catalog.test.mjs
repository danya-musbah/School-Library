import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  gradeNames,
  coverMarkup,
  bookMetadataParts,
  canonicalDriveFileId,
  displayGrade,
  normalize,
  parseGoogleDriveFileId,
  reconcileDriveBooks,
  groupBooksByGrade,
  validateBooks,
  validateDriveFiles,
  localPDFPath
} from "../js/library.js";

const books = JSON.parse(await readFile(new URL("../books.json", import.meta.url), "utf8"));
const source = JSON.parse(await readFile(new URL("../drive-files.json", import.meta.url), "utf8"));

test("the complete Drive snapshot maps to unique catalog books", () => {
  const driveFiles = validateDriveFiles(source);
  const validatedBooks = validateBooks(books);
  const catalog = reconcileDriveBooks(validatedBooks, driveFiles);
  const sourceListed = catalog.filter((book) => book.fileStatus === "source-listed");
  const catalogOnly = catalog.filter((book) => book.metadataStatus === "catalog-only");
  const sourceIds = new Set(driveFiles.map((file) => file.fileId));
  const unmatchedBooks = validatedBooks.filter((book) => !sourceIds.has(book.fileId));

  assert.equal(driveFiles.length, 126);
  assert.equal(new Set(driveFiles.map((file) => file.fileId)).size, driveFiles.length);
  assert.equal(catalog.length, driveFiles.length + unmatchedBooks.length);
  assert.equal(catalogOnly.length, unmatchedBooks.length);
  assert.equal(new Set(catalog.map((book) => book.id)).size, catalog.length);
  assert.ok(sourceListed.every((book) => book.fileId && book.subject !== "غير مصنف"));
  assert.ok(sourceListed.every((book) => book.gradeNumber > 0));
  assert.deepEqual(catalogOnly.map((book) => book.id).sort(), unmatchedBooks.map((book) => book.id).sort());
  for (const book of sourceListed) {
    assert.equal(
      book.gradeNumber,
      gradeNames.findIndex((grade) => normalize(grade) === normalize(book.grade)) + 1
    );
  }
});

test("duplicate source file IDs are rejected", () => {
  const file = source.files[0];
  assert.throws(() => validateDriveFiles({ files:[file, file] }), /غير صالح أو مكرر/);
});

test("Google Drive file IDs are extracted from common sharing and document URLs", () => {
  const fileId = source.files[0].fileId;
  for (const url of [
    `https://drive.google.com/file/d/${fileId}/view?usp=sharing`,
    `https://drive.google.com/open?id=${fileId}`,
    `https://drive.google.com/uc?export=download&id=${fileId}`,
    `https://docs.google.com/document/d/${fileId}/edit`
  ]) {
    assert.equal(parseGoogleDriveFileId(url), fileId);
  }
  assert.equal(canonicalDriveFileId({ fileId }), fileId);
  assert.equal(canonicalDriveFileId({ fileId:"short-id" }), "");
});

test("a title/grade match consumes its existing catalog record even when the file ID changed", () => {
  const file = source.files[0];
  const staleRecord = {
    id:"book-existing",
    title:file.name.replace(/\.pdf$/i, ""),
    grade:file.grade,
    subject:"المادة",
    term:"غير محدد",
    type:"كتاب الطالب",
    format:"pdf",
    fileId:"1".repeat(25)
  };
  const catalog = reconcileDriveBooks([staleRecord], [file]);

  assert.equal(catalog.length, 1);
  assert.equal(catalog[0].id, staleRecord.id);
  assert.equal(catalog[0].fileId, file.fileId);
});

test("duplicate file IDs prefer the original catalog record with its cover and stable book ID", () => {
  const file = source.files.find((candidate) => candidate.fileId === "1D6Xo1E1AQIInjIvtfE9ok7rq_8yu824A");
  const records = books.filter((book) => book.fileId === file.fileId);
  const original = records.find((book) => book.cover);
  const catalog = reconcileDriveBooks(validateBooks(records), [file]);

  assert.ok(original);
  assert.equal(catalog.length, 1);
  assert.equal(catalog[0].id, original.id);
  assert.equal(catalog[0].cover, original.cover);
});

test("a Drive file without a matching record remains visible with source metadata", () => {
  const file = source.files[0];
  const [book] = reconcileDriveBooks([], [file]);

  assert.equal(book.fileId, file.fileId);
  assert.equal(book.fileStatus, "source-listed");
  assert.equal(book.metadataStatus, "missing");
  assert.equal(book.title, file.name.replace(/\.pdf$/i, ""));
  assert.equal(book.grade, file.grade);
});

test("grade shelf groups always remain in numeric order and include empty grades", () => {
  const booksForGrades = [9, 3, 1].map((gradeNumber) => ({
    id:`grade-${gradeNumber}`,
    grade:gradeNames[gradeNumber - 1]
  }));
  const groups = groupBooksByGrade(booksForGrades);

  assert.deepEqual(groups.map((group) => group.title), gradeNames);
  assert.deepEqual(groups[0].books.map((book) => book.id), ["grade-1"]);
  assert.deepEqual(groups[1].books, []);
  assert.deepEqual(groups[2].books.map((book) => book.id), ["grade-3"]);
  assert.deepEqual(groups[3].books, []);
  assert.deepEqual(groups[8].books.map((book) => book.id), ["grade-9"]);
});

test("book metadata omits placeholders, empty fields, and a term already in the title", () => {
  assert.deepEqual(bookMetadataParts({
    title:"كراسة التدريبات الجزء الأول",
    grade:"الصف الثالث",
    subject:"الرياضيات",
    term:"غير محدد"
  }),["الصف الثالث","الرياضيات"]);
  assert.deepEqual(bookMetadataParts({
    title:"علوم كتاب التلميذ الفصل الأول",
    grade:"الصف الثامن",
    subject:"العلوم",
    term:"الفصل الأول"
  }),["الصف الثامن","العلوم"]);
  assert.deepEqual(bookMetadataParts({
    title:"كتاب اختياري",
    grade:"",
    subject:"غير محدد",
    term:"الفصل الثاني"
  }),["الفصل الثاني"]);
});

test("books without original artwork receive a complete text cover", () => {
  const markup = coverMarkup({
    id:"book-test",
    title:"Title <safe>",
    subject:"Science",
    grade:"غير مصنف",
    cover:null
  });

  assert.match(markup, /data-cover-book-id="book-test"/);
  assert.match(markup, /Title &lt;safe&gt;/);
  assert.match(markup, /Science/);
  assert.doesNotMatch(markup, /كتب عامة|غير محدد/);
  assert.equal(displayGrade("غير مصنف"), "كتب عامة");
  assert.ok(gradeNames.every((grade) => displayGrade(grade) === grade));
});

test("Quran records use unique page-two cover assets for all nine grades", async () => {
  const quranBooks=books.filter((book)=>book.subject==="القرآن الكريم").sort((a,b)=>a.gradeNumber-b.gradeNumber);
  assert.deepEqual(quranBooks.map((book)=>book.gradeNumber),[1,2,3,4,5,6,7,8,9]);
  assert.equal(new Set(quranBooks.map((book)=>book.cover)).size,quranBooks.length);
  for(const book of quranBooks){
    assert.equal(book.cover,`assets/covers/quran-grade-${book.gradeNumber}-page-2.webp`);
    const bytes=await readFile(new URL(`../${book.cover}`,import.meta.url));
    assert.equal(bytes.toString("ascii",0,4),"RIFF");
    assert.equal(bytes.toString("ascii",8,12),"WEBP");
    assert.ok(bytes.length>10000);
  }
});

test("Grade 8 Quran uses its own local PDF source without a fabricated Drive ID", async () => {
  const book=books.find((record)=>record.id==="book-quran-grade-8-local");
  assert.ok(book);
  assert.equal(book.gradeNumber,8);
  assert.equal(book.grade,"الصف الثامن");
  assert.equal(book.subject,"القرآن الكريم");
  assert.equal(book.fileId,undefined);
  assert.equal(localPDFPath(book),"assets/pdfs/quran-grade-8.pdf");
  assert.equal(localPDFPath({localPDF:"../assets/pdfs/quran-grade-8.pdf"}),"");
  const reconciled=reconcileDriveBooks(validateBooks(books),validateDriveFiles(source));
  const catalogBook=reconciled.find((record)=>record.id===book.id);
  assert.equal(catalogBook.fileStatus,"local");
  assert.equal(catalogBook.metadataStatus,"catalog-only");
  assert.equal(catalogBook.fileSource,"local");
  const pdf=await readFile(new URL("../assets/pdfs/quran-grade-8.pdf",import.meta.url));
  assert.equal(pdf.toString("ascii",0,5),"%PDF-");
  assert.equal(pdf.length,3410204);
});
