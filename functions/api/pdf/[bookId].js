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

export async function onRequestGet({ request, params }) {
  const bookId = String(params.bookId || "");
  if (!/^[a-zA-Z0-9_-]+$/.test(bookId)) {
    return jsonError("معرّف الكتاب غير صالح.", 400);
  }

  let catalogResponse;
  try {
    catalogResponse = await fetch(new URL("/books.json", request.url));
  } catch {
    return jsonError("تعذر تحميل بيانات فهرس الكتب.", 503);
  }
  if (!catalogResponse.ok) {
    return jsonError("تعذر تحميل بيانات فهرس الكتب.", 503);
  }

  let catalog;
  try {
    catalog = await catalogResponse.json();
  } catch {
    return jsonError("بيانات فهرس الكتب غير صالحة.", 500);
  }
  const book = Array.isArray(catalog)
    ? catalog.find((item) => item?.id === bookId && item.fileStatus === "source-listed")
    : null;
  if (!book || !/^[A-Za-z0-9_-]{20,}$/.test(book.fileId || "")) {
    return jsonError("هذا الكتاب غير موجود في جرد ملفات PDF المنشور.", 404);
  }

  const upstreamURL = new URL("https://drive.usercontent.google.com/download");
  upstreamURL.searchParams.set("id", book.fileId);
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
  } catch {
    return jsonError("تعذر الاتصال بمصدر الكتاب في Google Drive.", 502);
  }
  const contentType = (upstream.headers.get("Content-Type") || "").toLowerCase();
  if (!upstream.ok || (!contentType.includes("application/pdf") && !contentType.includes("application/octet-stream"))) {
    await upstream.body?.cancel();
    return jsonError("ملف Google Drive غير متاح للقراءة العامة أو لم يُرجع ملف PDF.", 502);
  }

  const responseHeaders = new Headers({
    "Content-Type":"application/pdf",
    "Content-Disposition":"inline",
    "Cache-Control":"public, max-age=3600",
    "X-Content-Type-Options":"nosniff"
  });
  for (const header of ["Accept-Ranges","Content-Length","Content-Range","ETag","Last-Modified"]) {
    const value = upstream.headers.get(header);
    if (value) responseHeaders.set(header, value);
  }
  return new Response(upstream.body, {
    status:upstream.status,
    statusText:upstream.statusText,
    headers:responseHeaders
  });
}
