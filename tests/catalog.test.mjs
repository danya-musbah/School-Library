import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  gradeNames,
  normalize,
  reconcileDriveBooks,
  validateBooks,
  validateDriveFiles
} from "../js/library.js";

const books = JSON.parse(await readFile(new URL("../books.json", import.meta.url), "utf8"));
const source = JSON.parse(await readFile(new URL("../drive-files.json", import.meta.url), "utf8"));

test("the complete Drive snapshot maps to unique catalog books", () => {
  const driveFiles = validateDriveFiles(source);
  const catalog = reconcileDriveBooks(validateBooks(books), driveFiles);

  assert.equal(driveFiles.length, 126);
  assert.equal(new Set(driveFiles.map((file) => file.fileId)).size, driveFiles.length);
  assert.equal(catalog.length, driveFiles.length);
  assert.equal(new Set(catalog.map((book) => book.id)).size, catalog.length);
  assert.ok(catalog.every((book) => book.fileStatus === "source-listed" && book.fileId));
  assert.ok(catalog.every((book) => book.subject !== "غير مصنف"));
  assert.ok(catalog.every((book) => book.gradeNumber > 0));
  for (const book of catalog) {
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

test("a Drive file without a matching catalog record is rejected", () => {
  const file = source.files[0];
  assert.throws(
    () => reconcileDriveBooks(validateBooks(books.slice(1)), [file]),
    /لا يوجد سجل مطابق/
  );
});
