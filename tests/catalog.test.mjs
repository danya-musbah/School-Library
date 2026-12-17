import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  gradeNames,
  coverMarkup,
  normalize,
  reconcileDriveBooks,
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

test("a Drive file without a matching record remains visible with source metadata", () => {
  const file = source.files[0];
  const [book] = reconcileDriveBooks([], [file]);

  assert.equal(book.fileId, file.fileId);
  assert.equal(book.fileStatus, "source-listed");
  assert.equal(book.metadataStatus, "missing");
  assert.equal(book.title, file.name.replace(/\.pdf$/i, ""));
  assert.equal(book.grade, file.grade);
});

test("books without original artwork receive a complete text cover", () => {
  const markup = coverMarkup({
    id:"book-test",
    title:"Title <safe>",
    subject:"Science",
    grade:"Grade 1",
    cover:null
  });

  assert.match(markup, /data-cover-book-id="book-test"/);
  assert.match(markup, /Title &lt;safe&gt;/);
  assert.match(markup, /Science/);
  assert.match(markup, /Grade 1/);
});
