import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  gradeNames,
  coverMarkup,
  canonicalDriveFileId,
  displayGrade,
  normalize,
  parseGoogleDriveFileId,
  reconcileDriveBooks,
  groupBooksByGrade,
  validateBooks,
  validateDriveFiles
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
  assert.match(markup, /كتب عامة/);
  assert.equal(displayGrade("غير مصنف"), "كتب عامة");
  assert.ok(gradeNames.every((grade) => displayGrade(grade) === grade));
});
