import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { onRequestGet } from "../functions/api/pdf/[bookId].js";

const catalog = JSON.parse(await readFile(new URL("../books.json", import.meta.url), "utf8"));
const listedBook = catalog.find((book) => book.fileStatus === "source-listed");

async function withFetch(mockFetch, callback) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    return await callback();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function request(bookId, headers = {}) {
  return new Request(`https://library.example/api/pdf/${bookId}`, { headers });
}

test("the PDF proxy forwards Range and rejects non-PDF upstream responses", async () => {
  let upstreamRequest;
  const response = await withFetch(async (input, init) => {
    if (new URL(input).pathname === "/books.json") {
      return new Response(JSON.stringify(catalog), { headers:{ "Content-Type":"application/json" } });
    }
    upstreamRequest = { url:new URL(input), headers:new Headers(init.headers), redirect:init.redirect };
    return new Response("<html>sign-in required</html>", {
      status:200,
      headers:{ "Content-Type":"text/html" }
    });
  }, () => onRequestGet({
    request:request(listedBook.id, { Range:"bytes=0-4" }),
    params:{ bookId:listedBook.id }
  }));

  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /محتوى غير PDF/);
  assert.equal(upstreamRequest.url.searchParams.get("id"), listedBook.fileId);
  assert.equal(upstreamRequest.headers.get("Range"), "bytes=0-4");
  assert.equal(upstreamRequest.redirect, "follow");
});

test("Google Drive permission and rate-limit statuses remain distinguishable", async () => {
  for (const [status, message] of [
    [403, /صلاحيات Google Drive/],
    [429, /حداً مؤقتاً/]
  ]) {
    const response = await withFetch(async (input) => {
      if (new URL(input).pathname === "/books.json") {
        return new Response(JSON.stringify(catalog), { headers:{ "Content-Type":"application/json" } });
      }
      return new Response("upstream error", { status, headers:{ "Content-Type":"text/plain" } });
    }, () => onRequestGet({
      request:request(listedBook.id),
      params:{ bookId:listedBook.id }
    }));

    assert.equal(response.status, status);
    assert.match((await response.json()).error, message);
  }
});

test("unknown book IDs return a localized 404 without contacting Drive", async () => {
  let upstreamCount = 0;
  const response = await withFetch(async (input) => {
    if (new URL(input).pathname === "/books.json") {
      return new Response(JSON.stringify(catalog), { headers:{ "Content-Type":"application/json" } });
    }
    upstreamCount++;
    throw new Error("Google Drive should not be contacted for an unknown ID.");
  }, () => onRequestGet({
    request:request("not-a-listed-book"),
    params:{ bookId:"not-a-listed-book" }
  }));

  assert.equal(response.status, 404);
  assert.match((await response.json()).error, /غير موجود/);
  assert.equal(upstreamCount, 0);
});
