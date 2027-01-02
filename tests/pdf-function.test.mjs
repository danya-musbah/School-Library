import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { onRequestGet } from "../functions/api/pdf/[bookId].js";

const catalog = JSON.parse(await readFile(new URL("../books.json", import.meta.url), "utf8"));
const driveFiles = JSON.parse(await readFile(new URL("../drive-files.json", import.meta.url), "utf8"));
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

test("PDF proxy reads catalog metadata through the Pages ASSETS binding", async () => {
  let assetRequests = 0;
  let catalogFetches = 0;
  const env = {
    ASSETS:{
      fetch:async(input)=>{
        assetRequests++;
        assert.equal(new URL(input.url).pathname,"/books.json");
        return new Response(JSON.stringify(catalog), {
          headers:{ "Content-Type":"application/json" }
        });
      }
    }
  };
  const response = await withFetch(async (input) => {
    const url = new URL(input);
    if (url.pathname === "/books.json") {
      catalogFetches++;
      throw new Error("Catalog metadata must use the ASSETS binding.");
    }
    return new Response("<html>sign-in required</html>", {
      status:200,
      headers:{ "Content-Type":"text/html" }
    });
  }, () => onRequestGet({
    request:new Request(`https://assets-binding-test.example/api/pdf/${listedBook.id}`, {
      headers:{ Range:"bytes=0-4" }
    }),
    params:{ bookId:listedBook.id },
    env
  }));

  assert.equal(response.status, 502);
  assert.equal(assetRequests, 1);
  assert.equal(catalogFetches, 0);
});

test("PDF proxy falls back to the origin when the Pages ASSETS binding cannot load the catalog", async () => {
  let assetRequests = 0;
  let originCatalogRequests = 0;
  const env = {
    ASSETS:{
      fetch:async()=>{
        assetRequests++;
        return new Response("not found", { status:404 });
      }
    }
  };
  const response = await withFetch(async (input, init) => {
    const url = new URL(input);
    if (url.pathname === "/books.json") {
      originCatalogRequests++;
      return new Response(JSON.stringify(catalog), {
        headers:{ "Content-Type":"application/json" }
      });
    }
    assert.equal(new Headers(init.headers).get("Range"), "bytes=0-4");
    return new Response(new Uint8Array([37,80,68,70,45]), {
      status:206,
      headers:{
        "Content-Type":"application/pdf",
        "Content-Range":"bytes 0-4/100",
        "Content-Length":"5"
      }
    });
  }, () => onRequestGet({
    request:new Request(`https://assets-fallback.example/api/pdf/${listedBook.id}`, {
      headers:{ Range:"bytes=0-4" }
    }),
    params:{ bookId:listedBook.id },
    env
  }));

  assert.equal(response.status, 206);
  assert.equal(assetRequests, 1);
  assert.equal(originCatalogRequests, 1);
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

test("Google sign-in redirects are reported as a sharing permission error", async () => {
  const signInResponse = new Response("<html>sign in</html>", {
    status:200,
    headers:{ "Content-Type":"text/html" }
  });
  Object.defineProperties(signInResponse, {
    redirected:{ value:true },
    url:{ value:"https://accounts.google.com/signin" }
  });
  const response = await withFetch(async (input) => {
    if (new URL(input).pathname === "/books.json") {
      return new Response(JSON.stringify(catalog), { headers:{ "Content-Type":"application/json" } });
    }
    return signInResponse;
  }, () => onRequestGet({
    request:request(listedBook.id),
    params:{ bookId:listedBook.id }
  }));

  assert.equal(response.status, 403);
  assert.match((await response.json()).error, /يتطلب هذا الملف تسجيل الدخول/);
});

test("previous login-required status is rechecked against Drive and downloads use attachment headers", async () => {
  const restrictedBook = catalog.find((book) => book.fileStatus === "requires-login");
  assert.ok(restrictedBook);
  let upstreamRequest;
  const response = await withFetch(async (input, init) => {
    const url = new URL(input);
    if (url.pathname === "/books.json") {
      return new Response(JSON.stringify(catalog), { headers:{ "Content-Type":"application/json" } });
    }
    upstreamRequest = { url, headers:new Headers(init.headers) };
    return new Response(new Uint8Array([37,80,68,70,45]), {
      status:206,
      headers:{
        "Content-Type":"application/pdf",
        "Content-Range":"bytes 0-4/100",
        "Content-Length":"5",
        "Accept-Ranges":"bytes"
      }
    });

  }, () => onRequestGet({
    request:new Request(`https://library.example/api/pdf/${restrictedBook.id}?download=1`, {
      headers:{ Range:"bytes=0-4" }
    }),
    params:{ bookId:restrictedBook.id }
  }));

  assert.equal(response.status, 206);
  assert.equal(upstreamRequest.url.searchParams.get("id"), restrictedBook.fileId);
  assert.match(response.headers.get("Content-Disposition"), /^attachment;/);
  assert.match(response.headers.get("Content-Disposition"), /filename\*=UTF-8''/);
  assert.equal(response.headers.get("Accept-Ranges"), "bytes");
});

test("download query produces attachment disposition while inline requests remain inline", async () => {
  await withFetch(async (input) => {
    if (new URL(input).pathname === "/books.json") {
      return new Response(JSON.stringify(catalog), { headers:{ "Content-Type":"application/json" } });
    }
    return new Response(new Uint8Array([37,80,68,70,45]), {
      status:200,
      headers:{ "Content-Type":"application/pdf","Content-Length":"5" }
    });
  }, async () => {
    const download=await onRequestGet({
      request:new Request(`https://library.example/api/pdf/${listedBook.id}?download=1`),
      params:{ bookId:listedBook.id }
    });
    const inline=await onRequestGet({
      request:new Request(`https://library.example/api/pdf/${listedBook.id}`),
      params:{ bookId:listedBook.id }
    });
    assert.match(download.headers.get("Content-Disposition"),/^attachment;/);
    assert.equal(inline.headers.get("Content-Disposition"),"inline");
  });
});

test("repeated page-range requests reuse the validated catalog metadata", async () => {
  let catalogRequests = 0;
  let upstreamRequests = 0;
  const response = await withFetch(async (input, init) => {
    const url = new URL(input);
    if (url.pathname === "/books.json") {
      catalogRequests++;
      return new Response(JSON.stringify(catalog), { headers:{ "Content-Type":"application/json" } });
    }
    upstreamRequests++;
    assert.equal(new Headers(init.headers).get("Range"), `bytes=0-${upstreamRequests+4}`);
    return new Response(new Uint8Array([37,80,68,70,45]), {
      status:206,
      headers:{
        "Content-Type":"application/pdf",
        "Content-Range":`bytes 0-${upstreamRequests+4}/100`,
        "Accept-Ranges":"bytes"
      }
    });
  }, async () => {
    const origin = "https://metadata-cache-test.example";
    for (const range of ["bytes=0-5", "bytes=0-6"]) {
      const result = await onRequestGet({
        request:new Request(`${origin}/api/pdf/${listedBook.id}`, { headers:{ Range:range } }),
        params:{ bookId:listedBook.id }
      });
      assert.equal(result.status, 206);
      await result.arrayBuffer();
    }
  });

  assert.equal(response, undefined);
  assert.equal(catalogRequests, 1);
  assert.equal(upstreamRequests, 2);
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

test("metadata-free source IDs remain readable through the Drive allowlist", async () => {
  const file = driveFiles.files[0];
  const bytes = new Uint8Array([37, 80, 68, 70, 45, 10]);
  let upstreamRequest;
  const response = await withFetch(async (input, init) => {
    if (new URL(input).pathname === "/drive-files.json") {
      return new Response(JSON.stringify(driveFiles), { headers:{ "Content-Type":"application/json" } });
    }
    upstreamRequest = { url:new URL(input), headers:new Headers(init.headers) };
    return new Response(bytes, {
      status:206,
      headers:{
        "Content-Type":"application/octet-stream",
        "Content-Range":"bytes 0-5/100",
        "Content-Length":"6",
        "Accept-Ranges":"bytes"
      }
    });
  }, () => onRequestGet({
    request:request(`drive-${file.fileId}`, { Range:"bytes=0-5" }),
    params:{ bookId:`drive-${file.fileId}` }
  }));

  assert.equal(response.status, 206);
  assert.equal(response.headers.get("Content-Disposition"), "inline");
  assert.equal(response.headers.get("Content-Range"), "bytes 0-5/100");
  assert.equal(upstreamRequest.url.searchParams.get("id"), file.fileId);
  assert.equal(upstreamRequest.headers.get("Range"), "bytes=0-5");
  assert.equal(new TextDecoder().decode(await response.arrayBuffer()).slice(0, 5), "%PDF-");
});
