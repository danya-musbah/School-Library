function jsonError(message, status) {
  return new Response(JSON.stringify({ error:message }), {
    status,
    headers:{
      "Content-Type":"application/json; charset=utf-8",
      "Cache-Control":"no-store",
      "X-Content-Type-Options":"nosniff"
    }
  });
}

function googleErrorMessage(status) {
  if (status === 403) return "لا تسمح صلاحيات Google Drive بقراءة هذا الملف.";
  if (status === 404) return "لم يعد ملف الكتاب موجوداً في Google Drive.";
  if (status === 429) return "فرض Google Drive حداً مؤقتاً للطلبات. أعد المحاولة بعد قليل.";
  if (status >= 500) return "واجه Google Drive عطلاً مؤقتاً أثناء قراءة الملف.";
  return "رفض Google Drive طلب قراءة هذا الملف.";
}

const metadataCache = new Map();
const METADATA_CACHE_TTL = 60_000;

async function fetchMetadata(request, pathname, env) {
  const url = new URL(pathname, request.url);
  const key = url.href;
  const cached = metadataCache.get(key);
  if (cached?.expiresAt > Date.now()) return cached.response.clone();
  if (cached?.pending) return (await cached.pending).clone();

  const fetchAsset = async () => {
    if (env?.ASSETS?.fetch) {
      try {
        const response = await env.ASSETS.fetch(new Request(url));
        if (response.ok) return response;
        console.warn("The Pages ASSETS binding returned a non-success metadata response.", {
          pathname,
          status:response.status
        });
      } catch (error) {
        console.warn("The Pages ASSETS binding could not load metadata.", { pathname, error });
      }
    }
    return fetch(url);
  };
  const pending = fetchAsset().then((response) => {
    if (response.ok) {
      metadataCache.set(key, { response:response.clone(), expiresAt:Date.now()+METADATA_CACHE_TTL });
    } else {
      metadataCache.delete(key);
    }
    return response;
  }).catch((error) => {
    metadataCache.delete(key);
    throw error;
  });
  metadataCache.set(key, { pending, expiresAt:0 });
  return pending;
}

export async function onRequestGet({ request, params, env }) {
  const bookId = String(params.bookId || "");
  if (!/^[a-zA-Z0-9_-]+$/.test(bookId)) {
    return jsonError("معرّف الكتاب غير صالح.", 400);
  }

  let fileId;
  let downloadName = bookId;
  const syntheticId = bookId.match(/^drive-([A-Za-z0-9_-]{20,})$/);
  if (syntheticId) {
    let inventoryResponse;
    try {
      inventoryResponse = await fetchMetadata(request, "/drive-files.json", env);
    } catch (error) {
      console.error("Could not load the Drive allowlist for a metadata-free PDF.", { bookId, error });
      return jsonError("تعذر التحقق من وجود ملف الكتاب في جرد Google Drive.", 503);
    }
    if (!inventoryResponse.ok) {
      console.error("The Drive allowlist request failed.", { bookId, status:inventoryResponse.status });
      return jsonError("تعذر التحقق من وجود ملف الكتاب في جرد Google Drive.", 503);
    }
    let inventory;
    try {
      inventory = await inventoryResponse.json();
    } catch (error) {
      console.error("The Drive allowlist JSON is invalid.", { bookId, error });
      return jsonError("بيانات جرد Google Drive غير صالحة.", 500);
    }
    const listedFile = Array.isArray(inventory?.files)
      ? inventory.files.find((file) => file?.fileId === syntheticId[1])
      : null;
    if (!listedFile) {
      console.error("The synthetic book ID is not in the Drive allowlist.", { bookId });
      return jsonError("هذا الكتاب غير موجود في جرد ملفات PDF المنشور.", 404);
    }
    fileId = syntheticId[1];
    downloadName = String(listedFile.name || bookId).replace(/\.pdf$/i, "");
  } else {
    let catalogResponse;
    try {
      catalogResponse = await fetchMetadata(request, "/books.json", env);
    } catch (error) {
      console.error("Could not load the catalog for a PDF request.", { bookId, error });
      return jsonError("تعذر تحميل بيانات فهرس الكتب.", 503);
    }
    if (!catalogResponse.ok) {
      console.error("The catalog request for a PDF failed.", {
        bookId,
        status:catalogResponse.status
      });
      return jsonError("تعذر تحميل بيانات فهرس الكتب.", 503);
    }

    let catalog;
    try {
      catalog = await catalogResponse.json();
    } catch (error) {
      console.error("The catalog JSON for a PDF request is invalid.", { bookId, error });
      return jsonError("بيانات فهرس الكتب غير صالحة.", 500);
    }
    const book = Array.isArray(catalog)
      ? catalog.find((item) => item?.id === bookId && ["source-listed","public","requires-login"].includes(item.fileStatus))
      : null;
    if (!book || !/^[A-Za-z0-9_-]{20,}$/.test(book.fileId || "")) {
      console.error("The requested book has no valid listed PDF source.", {
        bookId,
        catalogEntryFound:Boolean(book),
        fileId:book?.fileId
      });
      return jsonError("هذا الكتاب غير موجود في جرد ملفات PDF المنشور.", 404);
    }
    fileId = book.fileId;
    downloadName = book.title || bookId;
  }

  const upstreamURL = new URL("https://drive.usercontent.google.com/download");
  upstreamURL.searchParams.set("id", fileId);
  upstreamURL.searchParams.set("export", "download");
  upstreamURL.searchParams.set("confirm", "t");
  const headers = new Headers({ Accept:"application/pdf, application/octet-stream" });
  const range = request.headers.get("Range");
  const ifRange = request.headers.get("If-Range");
  if (range) headers.set("Range", range);
  if (ifRange) headers.set("If-Range", ifRange);

  let upstream;
  try {
    upstream = await fetch(upstreamURL, { headers, redirect:"follow" });
  } catch (error) {
    console.error("Could not reach the Google Drive PDF source.", { bookId, fileId, error });
    return jsonError("تعذر الاتصال بمصدر الكتاب في Google Drive.", 502);
  }
  if (upstream.redirected && upstream.url) {
    let destination;
    try {
      destination = new URL(upstream.url);
    } catch (error) {
      console.error("Google Drive returned an invalid redirect URL.", { bookId, fileId, error });
      return jsonError("أعاد Google Drive رابط تحويل غير صالح لهذا الكتاب.", 502);
    }
    if (destination.hostname === "accounts.google.com") {
      await upstream.body?.cancel();
      console.error("Google Drive requires sign-in for this PDF.", { bookId, fileId });
      return jsonError("يتطلب هذا الملف تسجيل الدخول إلى Google. غيّر إعداد المشاركة إلى «أي شخص لديه الرابط» للقراءة العامة.", 403);
    }
  }
  const contentType = (upstream.headers.get("Content-Type") || "").toLowerCase();
  if (!upstream.ok) {
    await upstream.body?.cancel();
    console.error("Google Drive rejected the PDF request.", {
      bookId,
      fileId,
      status:upstream.status,
      contentType,
      redirected:upstream.redirected
    });
    const status = upstream.status >= 400 && upstream.status <= 599 ? upstream.status : 502;
    return jsonError(googleErrorMessage(upstream.status), status);
  }
  if (!contentType.includes("application/pdf") && !contentType.includes("application/octet-stream")) {
    await upstream.body?.cancel();
    console.error("Google Drive returned a non-PDF response.", {
      bookId,
      fileId,
      status:upstream.status,
      contentType,
      redirected:upstream.redirected
    });
    return jsonError("أعاد Google Drive محتوى غير PDF لهذا الكتاب.", 502);
  }

  const isDownload = new URL(request.url).searchParams.get("download") === "1";
  const safeFilename = `${String(downloadName).replace(/[^\x20-\x7E]|["\\;/:]/g, "_")}.pdf`;
  const encodedFilename = encodeURIComponent(`${downloadName}.pdf`);
  const responseHeaders = new Headers({
    "Content-Type":"application/pdf",
    "Content-Disposition":isDownload
      ? `attachment; filename="${safeFilename}"; filename*=UTF-8''${encodedFilename}`
      : "inline",
    "Cache-Control":"public, max-age=3600",
    "X-Content-Type-Options":"nosniff"
  });
  for (const header of ["Accept-Ranges","Content-Length","Content-Range","ETag","Last-Modified"]) {
    const value = upstream.headers.get(header);
    if (value) responseHeaders.set(header, value);
  }
  if (responseHeaders.has("Content-Length")) responseHeaders.set("Accept-Ranges", "bytes");
  return new Response(upstream.body, {
    status:upstream.status,
    statusText:upstream.statusText,
    headers:responseHeaders
  });
}
