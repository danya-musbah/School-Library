import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const defaultOrigin = "https://school-library-6pk.pages.dev";

export async function inspectBook(book, origin, fetchImpl = fetch) {
  if (!/^[A-Za-z0-9_-]{20,}$/.test(book.fileId || "")) {
    return { book, ok:false, reason:"لا يحتوي سجل الكتاب على معرّف Google Drive صالح." };
  }

  const url = new URL(`/api/pdf/${encodeURIComponent(book.id)}`, origin);
  let response;
  try {
    response = await fetchImpl(url, { headers:{ Range:"bytes=0-4" } });
  } catch (error) {
    return { book, ok:false, reason:`تعذّر الاتصال بمسار PDF: ${error.message}` };
  }

  if (response.status !== 206) {
    let reason = `أعاد مسار PDF الحالة HTTP ${response.status}.`;
    if ((response.headers.get("Content-Type") || "").includes("application/json")) {
      const body = await response.json();
      if (typeof body?.error === "string") reason = body.error;
    } else {
      await response.body?.cancel();
    }
    return { book, ok:false, reason };
  }

  const contentType = (response.headers.get("Content-Type") || "").toLowerCase();
  const contentRange = response.headers.get("Content-Range") || "";
  if (!contentType.includes("application/pdf") && !contentType.includes("application/octet-stream")) {
    await response.body?.cancel();
    return { book, ok:false, reason:`نوع المحتوى غير متوقع: ${contentType || "غير محدد"}.` };
  }
  if (!/^bytes 0-4\/\d+$/i.test(contentRange)) {
    await response.body?.cancel();
    return { book, ok:false, reason:`نطاق البيانات غير صالح: ${contentRange || "غير موجود"}.` };
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (new TextDecoder().decode(bytes) !== "%PDF-") {
    return { book, ok:false, reason:"استجاب المصدر بنطاق لا يبدأ بتوقيع PDF صالح." };
  }
  return { book, ok:true, contentRange };
}

async function runDiagnostics() {
  const args = process.argv.slice(2);
  const all = args.includes("--all");
  const originArg = args.find((argument) => argument.startsWith("--origin="));
  const origin = originArg ? originArg.slice("--origin=".length) : defaultOrigin;
  const requestedIds = args.filter((argument) => argument !== "--all" && !argument.startsWith("--origin="));

  if (!all && requestedIds.length === 0) {
    console.error("Usage: node scripts/drive-diagnostics.mjs --all [--origin=URL]");
    console.error("   or: node scripts/drive-diagnostics.mjs BOOK_ID [...] [--origin=URL]");
    process.exitCode = 2;
    return;
  }

  const books = JSON.parse(await readFile(new URL("../books.json", import.meta.url), "utf8"));
  const selected = all
    ? books
    : books.filter((book) => requestedIds.includes(book.id));
  const foundIds = new Set(selected.map((book) => book.id));
  const unknownIds = requestedIds.filter((id) => !foundIds.has(id));
  if (unknownIds.length) {
    console.error(`معرّفات كتب غير موجودة في books.json: ${unknownIds.join(", ")}`);
    process.exitCode = 2;
    return;
  }

  let cursor = 0;
  let passed = 0;
  const worker = async () => {
    while (cursor < selected.length) {
      const book = selected[cursor++];
      const result = await inspectBook(book, origin);
      if (result.ok) {
        passed++;
        console.log(`OK | ${book.title} | ${book.grade} | ${result.contentRange}`);
      } else {
        console.log(`FAIL | ${book.title} | ${book.grade} | ${result.reason}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  };
  await Promise.all(Array.from({ length:Math.min(2, selected.length) }, worker));
  console.log(`النتيجة: ${passed}/${selected.length} ملفاً أمكن الوصول إليه بنطاق PDF.`);
  if (passed !== selected.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDiagnostics().catch((error) => {
    console.error("تعذّر تنفيذ تشخيص Google Drive.", error);
    process.exitCode = 1;
  });
}
