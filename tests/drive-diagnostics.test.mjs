import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectBook } from "../scripts/drive-diagnostics.mjs";

const book = {
  id:"book-test",
  title:"كتاب اختبار",
  grade:"الصف الأول",
  fileId:"1xy1QLD95wiZ7HQQPQqWNpPBH_AavxJi_"
};

test("Drive diagnostics validate a real partial PDF response", async () => {
  const result = await inspectBook(book, "https://library.example", async (input, init) => {
    assert.equal(new URL(input).pathname, `/api/pdf/${book.id}`);
    assert.equal(new Headers(init.headers).get("Range"), "bytes=0-4");
    return new Response(new Uint8Array([37,80,68,70,45]), {
      status:206,
      headers:{
        "Content-Type":"application/pdf",
        "Content-Range":"bytes 0-4/12345"
      }
    });
  });

  assert.equal(result.ok, true);
  assert.equal(result.contentRange, "bytes 0-4/12345");
});

test("Drive diagnostics report the server's access reason", async () => {
  const result = await inspectBook(book, "https://library.example", async () => new Response(
    JSON.stringify({ error:"لا تسمح صلاحيات Google Drive بقراءة هذا الملف." }),
    { status:403, headers:{ "Content-Type":"application/json" } }
  ));

  assert.equal(result.ok, false);
  assert.match(result.reason, /صلاحيات Google Drive/);
});

test("Drive diagnostics reject non-PDF bytes and invalid source IDs", async () => {
  const nonPdf = await inspectBook(book, "https://library.example", async () => new Response(
    "<html>",
    { status:206, headers:{ "Content-Type":"application/pdf", "Content-Range":"bytes 0-4/5" } }
  ));
  const invalidId = await inspectBook({ ...book, fileId:"short" }, "https://library.example");

  assert.equal(nonPdf.ok, false);
  assert.match(nonPdf.reason, /توقيع PDF/);
  assert.equal(invalidId.ok, false);
  assert.match(invalidId.reason, /معرّف Google Drive صالح/);
});
