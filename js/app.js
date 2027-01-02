import { validateBooks, validateDriveFiles, reconcileDriveBooks, escapeHTML, normalize, gradeNames, displayGrade, availableMetadataValue, bookMetadataParts, coverMarkup, groupBooksByGrade, localPDFPath } from "./library.js";
import { getOfflineBook, saveOfflineBook, deleteOfflineBook, listOfflineBooks } from "./offline-books.js";
import { blobToUint8Array, validatePDFBlob } from "./pdf-validation.js";
import { isStandaloneMode, supportsIOSInstallGuide } from "./pwa-state.js";
import { isIOSLike, openPDFInBrowser, startPDFDownload } from "./pdf-actions.js";

const main = document.querySelector("#main");
const state = { books:[], catalogView:"shelves", readerCleanup:null, catalogWarning:null, failedBooks:new Map(), activeDownloads:new Map(), actualDownloads:new Set() };
let pdfjsPromise;
const PDF_RANGE_CHUNK_SIZE = 524288;
const PARTIAL_CACHE_NAME = "pioneers-library-partials-v1";

function toast(message, type="") {
  const region = document.querySelector("#toast-region");
  const item = document.createElement("div");
  item.className = `toast ${type}`;
  item.textContent = message;
  region.append(item);
  setTimeout(() => item.remove(), 4200);
}

function partialKey(bookId,index) {
  return new URL(`./partial/${encodeURIComponent(bookId)}/${index}`,location.href).href;
}

function partialMetaKey(bookId) {
  return new URL(`./partial/${encodeURIComponent(bookId)}/meta`,location.href).href;
}

async function savePartialChunk(bookId,index,bytes,nextOffset,total) {
  if(!("caches" in globalThis)) return;
  try {
    const cache=await caches.open(PARTIAL_CACHE_NAME);
    await cache.put(partialKey(bookId,index),new Response(bytes));
    await cache.put(partialMetaKey(bookId),new Response(JSON.stringify({ nextOffset,total })));
  } catch(error) {
    console.warn("Could not persist a partial PDF chunk.", { bookId,index,error });
  }
}

async function getPartialDownload(bookId) {
  if(!("caches" in globalThis)) return null;
  try {
    const cache=await caches.open(PARTIAL_CACHE_NAME);
    const metaResponse=await cache.match(partialMetaKey(bookId));
    if(!metaResponse) return null;
    const meta=await metaResponse.json();
    const keys=await cache.keys();
    const prefix=`/partial/${encodeURIComponent(bookId)}/`;
    const chunkKeys=keys
      .filter((request)=>new URL(request.url).pathname.startsWith(prefix))
      .map((request)=>({ request,index:Number(new URL(request.url).pathname.split("/").pop()) }))
      .filter(({index})=>Number.isSafeInteger(index)&&index>=0)
      .sort((a,b)=>a.index-b.index);
    const chunks=[];
    for(const {request,index} of chunkKeys) {
      const response=await cache.match(request);
      if(!response) return null;
      chunks[index]=new Uint8Array(await response.arrayBuffer());
    }
    if(!chunks.length||chunks.some((chunk)=>!chunk)) return null;
    return { ...meta,chunks };
  } catch(error) {
    console.warn("Could not read a partial PDF download.", { bookId,error });
    return null;
  }
}

async function deletePartialDownload(bookId) {
  if(!("caches" in globalThis)) return;
  try {
    const cache=await caches.open(PARTIAL_CACHE_NAME);
    const keys=await cache.keys();
    const prefix=`/partial/${encodeURIComponent(bookId)}/`;
    await Promise.all(keys
      .filter((request)=>new URL(request.url).pathname.startsWith(prefix))
      .map((request)=>cache.delete(request)));
  } catch(error) {
    console.warn("Could not delete partial PDF download data.", { bookId,error });
  }
}

async function fetchRangeDownload(url,onProgress,signal,bookId,partial=null) {
  let chunks=partial?.chunks ? [...partial.chunks] : [];
  let nextOffset=partial?.nextOffset || 0;
  let total=partial?.total || null;
  if(!total) {
    const initial=await fetchPDFRange(url,0,PDF_RANGE_CHUNK_SIZE,signal);
    total=initial.length;
    chunks=[initial.bytes];
    nextOffset=initial.bytes.length;
    await savePartialChunk(bookId,0,initial.bytes,nextOffset,total);
    onProgress(nextOffset,total);
  }
  while(nextOffset<total) {
    const end=Math.min(total,nextOffset+PDF_RANGE_CHUNK_SIZE);
    const {bytes}=await fetchPDFRange(url,nextOffset,end,signal,total);
    chunks.push(bytes);
    nextOffset=end;
    await savePartialChunk(bookId,chunks.length-1,bytes,nextOffset,total);
    onProgress(nextOffset,total);
  }
  return new Blob(chunks,{type:"application/pdf"});
}

function readLocalPreference(key) {
  try {
    return localStorage.getItem(key);
  } catch (error) {
    console.warn(`Could not read local preference "${key}".`, error);
    return null;
  }
}

function writeLocalPreference(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    console.warn(`Could not save local preference "${key}".`, error);
  }
}

function catalogWarningMarkup() {
  return state.catalogWarning
    ? `<p class="source-warning" role="status">${escapeHTML(state.catalogWarning)}</p>`
    : "";
}

async function readJSON(url, label) {
  let response;
  try {
    response=await fetch(url,{ cache:"no-store" });
  } catch(error) {
    const failure=new Error(`${label}: تعذّر الاتصال بالمسار ${url.href}`);
    failure.cause=error;
    failure.url=url.href;
    throw failure;
  }
  if (!response.ok) {
    const failure=new Error(`${label}: HTTP ${response.status} ${response.statusText || ""}`.trim());
    failure.url=url.href;
    failure.status=response.status;
    failure.statusText=response.statusText;
    throw failure;
  }
  const contentType=response.headers.get("Content-Type") || "";
  if (!contentType.includes("application/json") && !contentType.includes("+json")) {
    const failure=new Error(`${label}: استجابة غير JSON (${contentType || "بدون Content-Type"})`);
    failure.url=url.href;
    failure.status=response.status;
    failure.contentType=contentType;
    throw failure;
  }
  try {
    return await response.json();
  } catch(error) {
    const failure=new Error(`${label}: تعذّر تحليل JSON من ${url.href}`);
    failure.cause=error;
    failure.url=url.href;
    failure.status=response.status;
    throw failure;
  }
}

async function readJSONWithFallback(urls, label) {
  let lastError;
  for (const url of urls) {
    try {
      return await readJSON(url,label);
    } catch(error) {
      lastError=error;
      console.warn(`${label}: فشل المسار البديل`, {
        url:url.href,
        status:error?.status,
        contentType:error?.contentType,
        error
      });
    }
  }
  throw lastError || new Error(`${label}: لا توجد مسارات متاحة.`);
}

function catalogURLCandidates(filename) {
  const moduleURL=new URL(`../${filename}`,import.meta.url);
  const locationURL=new URL(`./${filename}`,location.href);
  const rootURL=new URL(`/${filename}`,location.origin);
  return [...new Map([moduleURL,locationURL,rootURL].map((url)=>[url.href,url])).values()];
}

function unavailableDriveBook(file, index) {
  const sourceName = typeof file?.name === "string" ? file.name : `ملف PDF غير معروف ${index + 1}`;
  const title = sourceName.replace(/\.pdf$/i, "");
  const grade = typeof file?.grade === "string" ? file.grade : "الصف غير محدد";
  return {
    id:`drive-unavailable-${index + 1}`,
    title,
    grade,
    gradeNumber:gradeNames.findIndex((gradeName) => normalize(gradeName) === normalize(grade)) + 1,
    subject:"غير مصنف",
    term:"غير محدد",
    type:"غير محدد",
    format:"pdf",
    cover:null,
    fileId:null,
    fileSource:"drive",
    fileStatus:"invalid-source",
    metadataStatus:"invalid",
    sourceName
  };
}

async function loadBooks() {
  const [booksResult, driveResult] = await Promise.allSettled([
    readJSONWithFallback(catalogURLCandidates("books.json"), "فهرس الكتب"),
    readJSONWithFallback(catalogURLCandidates("drive-files.json"), "جرد ملفات الكتب")
  ]);
  let books = [];
  let inventory = null;
  let hasIssues = false;
  const unavailable = [];

  if (booksResult.status === "fulfilled") {
    try {
      books = validateBooks(booksResult.value);
      if (books.length !== booksResult.value.length) {
        hasIssues = true;
        console.error("Some invalid catalog records were rejected.", {
          received:booksResult.value.length,
          accepted:books.length
        });
      }
    } catch (error) {
      hasIssues = true;
      console.error("The book catalog is invalid.", error);
    }
  } else {
    hasIssues = true;
    console.error("Could not load the book catalog.", booksResult.reason);
  }

  if (driveResult.status === "fulfilled") {
    const rawInventory = driveResult.value;
    if (!rawInventory || !Array.isArray(rawInventory.files)) {
      hasIssues = true;
      console.error("The Drive inventory does not contain a files array.", rawInventory);
    } else {
      inventory = [];
      const seenFileIds = new Set();
      rawInventory.files.forEach((file, index) => {
        if (typeof file?.name !== "string" || !file.name.toLowerCase().endsWith(".pdf")) {
          hasIssues = true;
          console.error("A Drive inventory record is not a PDF.", { index, file });
          return;
        }
        try {
          const [validatedFile] = validateDriveFiles({ files:[file] });
          if (seenFileIds.has(validatedFile.fileId)) {
            hasIssues = true;
            console.error("A duplicate Drive file ID was ignored.", { index, fileId:validatedFile.fileId });
            return;
          }
          seenFileIds.add(validatedFile.fileId);
          inventory.push(validatedFile);
        } catch (error) {
          hasIssues = true;
          console.error("A Drive PDF has invalid source metadata.", { index, file, error });
          unavailable.push(unavailableDriveBook(file, index));
        }
      });
    }
  } else {
    hasIssues = true;
    console.error("Could not load the Drive inventory.", driveResult.reason);
  }

  if (inventory?.length) {
    const catalog = reconcileDriveBooks(books, inventory);
    if (catalog.some((book) => book.metadataStatus === "missing")) hasIssues = true;
    state.catalogWarning = hasIssues
      ? "تعذّر التحقق من بعض بيانات المصدر؛ أُبقيت الكتب المكتشفة ظاهرة ويمكن محاولة فتحها."
      : null;
    return [...catalog, ...unavailable];
  }

  if (books.length) {
    state.catalogWarning = "تعذّر التحقق من جرد Google Drive؛ تظهر السجلات المعروفة بحالة مصدر غير مؤكدة.";
    return [
      ...books.map((book) => ({ ...book, fileStatus:"source-unverified" })),
      ...unavailable
    ];
  }

  if (unavailable.length) {
    state.catalogWarning = "تعذّر التحقق من بعض ملفات Google Drive؛ أُبقيت سجلاتها ظاهرة.";
    return unavailable;
  }

  throw new Error("تعذّر تحميل بيانات المكتبة ومصدر الكتب. أعد المحاولة لاحقاً.");
}

function pdfURL(book) {
  const localPDF=localPDFPath(book);
  return localPDF
    ? new URL(`../${localPDF}`,import.meta.url).href
    : new URL(`../api/pdf/${encodeURIComponent(book.id)}`,import.meta.url).href;
}

function pdfDownloadURL(book) {
  const localPDF=localPDFPath(book);
  if(localPDF) {
    const url=pdfURL(book);
    return `${url}${url.includes("?")?"&":"?"}download=1`;
  }
  const fileId=String(book.fileId || "").trim();
  if(!/^[A-Za-z0-9_-]{20,}$/.test(fileId)) return pdfURL(book);
  const url=new URL("https://drive.usercontent.google.com/download");
  url.searchParams.set("id",fileId);
  url.searchParams.set("export","download");
  url.searchParams.set("confirm","t");
  return url.href;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "غير معروف";
  if (bytes < 1024) return `${bytes} بايت`;
  const units = ["كيلوبايت","ميغابايت","غيغابايت"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }

  return `${value.toFixed(1)} ${units[unit]}`;
}

async function validateSavedPDF(blob) {
  await validatePDFBlob(blob);
  const pdfjs=await getPDFJS();
  let objectURL=null;
  let loadingTask;
  try {
    if (typeof URL.createObjectURL==="function") {
      objectURL=URL.createObjectURL(blob);
      loadingTask=pdfjs.getDocument({ url:objectURL });
      await loadingTask.promise;
      return;
    }
    throw new Error("Object URLs are unavailable.");
  } catch(error) {
    console.warn("Could not parse the saved PDF with an object URL; using Blob conversion.", error);
    loadingTask?.destroy?.().catch(()=>{});
    loadingTask=pdfjs.getDocument({ data:await blobToUint8Array(blob) });
    await loadingTask.promise;
  } finally {
    loadingTask?.destroy?.().catch(()=>{});
    if(objectURL) URL.revokeObjectURL(objectURL);
  }
}

async function fetchCompletePDF(url, onProgress, signal) {
  let response;
  try {
    response = await fetch(url, { cache:"no-store", signal });
  } catch (error) {
    if (error?.name==="AbortError") throw error;
    throw new Error("تعذّر الاتصال بخادم الكتب. تحقق من الإنترنت أو حاول لاحقاً.");
  }

  if (!response.ok) {
    let message = "";
    if ((response.headers.get("Content-Type") || "").includes("application/json")) {
      try {
        const body = await response.json();
        if (typeof body?.error === "string") message = body.error;
      } catch (error) {
        console.warn("Could not read the PDF proxy error response.", error);
      }
    }
    throw new Error(message || `تعذّر تنزيل الكتاب (HTTP ${response.status}).`);
  }
  if (response.status !== 200) {
    try { await response.body?.cancel(); } catch(error) { console.warn("Could not cancel an incomplete PDF response.",error); }
    throw new Error("أعاد مصدر الكتاب جزءاً من الملف فقط؛ لم يُحفظ أي ملف غير مكتمل.");
  }

  const contentType = (response.headers.get("Content-Type") || "").toLowerCase();
  if (!contentType.includes("application/pdf") && !contentType.includes("application/octet-stream")) {
    try { await response.body?.cancel(); } catch(error) { console.warn("Could not cancel a non-PDF response.",error); }
    throw new Error("لم يُرجع Google Drive ملف PDF صالحاً. قد يتطلب الملف تسجيل الدخول أو تغيير إعدادات المشاركة.");
  }

  const expectedSize = Number(response.headers.get("Content-Length"));
  const total = Number.isSafeInteger(expectedSize) && expectedSize > 0 ? expectedSize : null;
  let blob;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.byteLength;
        onProgress(received, total);
      }
    } catch (error) {
      if (error?.name==="AbortError") throw error;
      await reader.cancel().catch((cancelError) => console.warn("Could not cancel an incomplete PDF download.", cancelError));
      throw new Error("انقطع تنزيل الكتاب قبل اكتماله؛ لم يُحفظ الملف.");
    }
    blob = new Blob(chunks, { type:"application/pdf" });
    if (total !== null && received !== total) {
      throw new Error("حجم ملف PDF لا يطابق الحجم المعلن؛ لم يُحفظ الملف.");
    }
  } else {
    blob = await response.blob();
    onProgress(blob.size, total);
    if (total !== null && blob.size !== total) {
      throw new Error("حجم ملف PDF لا يطابق الحجم المعلن؛ لم يُحفظ الملف.");
    }
  }

  await validatePDFBlob(blob);
  return blob;
}

async function pdfResponseError(response) {
  let message = "";
  if ((response.headers.get("Content-Type") || "").includes("application/json")) {
    const body = await response.json();
    if (typeof body?.error === "string") message = body.error;
  }
  const error = new Error(message || `PDF source returned HTTP ${response.status}.`);
  error.status = response.status;
  return error;
}

async function fetchPDFRange(url, begin, end, signal, expectedLength = null) {
  const response = await fetch(url, {
    headers:{ Range:`bytes=${begin}-${end - 1}` },
    signal
  });
  if (!response.ok) throw await pdfResponseError(response);
  if (response.status !== 206) {
    await response.body?.cancel();
    const error = new Error("لم يُرجع مصدر الكتاب نطاق PDF جزئياً؛ أُوقف التحميل لتجنّب تنزيل الملف كاملاً.");
    error.code = "PDF_RANGE_NOT_SUPPORTED";
    throw error;
  }
  const contentType = (response.headers.get("Content-Type") || "").toLowerCase();
  if (!contentType.includes("application/pdf") && !contentType.includes("application/octet-stream")) {
    throw new Error("أعاد مصدر الكتاب محتوى غير PDF.");
  }
  const contentRange = response.headers.get("Content-Range") || "";
  const match = contentRange.match(/^bytes (\d+)-(\d+)\/(\d+)$/i);
  if (!match || Number(match[1]) !== begin) {
    throw new Error("أعاد مصدر الكتاب نطاق بيانات غير صالح.");
  }
  const rangeEnd = Number(match[2]);
  const length = Number(match[3]);
  if (!Number.isSafeInteger(length) || length <= rangeEnd
    || (expectedLength !== null && length !== expectedLength)) {
    throw new Error("حجم ملف PDF أو نطاق بياناته غير صالح.");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== rangeEnd - begin + 1) {
    throw new Error("انقطع تحميل جزء من ملف PDF قبل اكتماله.");
  }
  return { bytes, length };
}

function bookPreviewURL(book) {
  const localPDF=localPDFPath(book);
  if(localPDF) return new URL(`../${localPDF}`,import.meta.url).href;
  return /^[A-Za-z0-9_-]{20,}$/.test(book.fileId || "")
    ? `https://drive.google.com/file/d/${encodeURIComponent(book.fileId)}/preview`
    : "";
}

function openPDFBrowser(book) {
  openPDFInBrowser(pdfURL(book), window);
}

function availabilityMarkup(book) {
  const failure = state.failedBooks.get(book.id);
  if ((book.fileStatus === "source-listed" || localPDFPath(book)) && !failure) return "";
  const status = failure
    ? `تعذّر فتح الكتاب: ${failure}`
    : book.fileStatus === "requires-login"
      ? "تعذّر الوصول في فحص سابق؛ تحقّق من المشاركة عند الفتح"
      : book.fileStatus === "public"
        ? "متاح وفق آخر فحص لمصدر Google Drive"
        : "مصدر الكتاب غير مؤكد";
  return `<span class="availability ${failure || book.fileStatus === "requires-login" ? "unavailable" : ""}">${escapeHTML(status)}</span>`;
}

function getPDFJS() {
  if (!pdfjsPromise) {
    pdfjsPromise = import("../assets/vendor/pdfjs/pdf.min.mjs").then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("../assets/vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
      return pdfjs;
    }).catch((error) => {
      pdfjsPromise = null;
      throw error;
    });
  }
  return pdfjsPromise;
}

function bindCoverErrors(root) {
  root.querySelectorAll("img[data-cover-book-id]").forEach((image) => {
    image.addEventListener("error", () => {
      const book = bookById(image.dataset.coverBookId);
      if (!book) return;
      const fallback = document.createElement("template");
      fallback.innerHTML = coverMarkup({ ...book, cover:null });
      const node = fallback.content.firstElementChild;
      if (!node) return;
      image.parentElement?.classList.remove("has-cover");
      image.replaceWith(node);
    }, { once:true });
  });
}

function bookById(id) {
  return state.books.find((book) => book.id === id);
}

function getHashRoute() {
  const hash = (location.hash.replace(/^#/, "") || "/").split("?")[0];
  const parts = hash.split("/").filter(Boolean);
  return { name:parts[0] && parts[0] !== "/" ? parts[0] : "home", id:parts[1] ? decodeURIComponent(parts[1]) : "" };
}

function refreshIcons() {
  if (window.lucide?.createIcons) {
    window.lucide.createIcons({
      attrs: { width:"20", height:"20", "stroke-width":"1.8" }
    });
  }
}

function subjects() {
  return [...new Set(state.books.map((book) => book.subject).filter(Boolean))].sort((a,b) => a.localeCompare(b,"ar"));
}

function buildHeroScene() {
  const scene=document.querySelector("#scene");
  if(!scene) return;
  const NS="http://www.w3.org/2000/svg";
  const pal=["var(--color-primary)","var(--color-secondary)","var(--color-accent)","var(--color-gold)"];
  let seed=7;
  const random=()=>{seed=(seed*9301+49297)%233280;return seed/233280};
  let seedIndex=0;
  [100,195,295,400].forEach((y)=>{
    for(let x=185;x<760;){
      const w=10+random()*14,h=45+random()*40,c=pal[Math.floor(random()*pal.length)];
      const rect=document.createElementNS(NS,"rect");
      rect.setAttribute("x",x);rect.setAttribute("y",y-h);rect.setAttribute("width",w);rect.setAttribute("height",h);rect.setAttribute("rx","1.5");rect.setAttribute("fill",c);
      seedIndex++;
      if(seedIndex%9===0){rect.setAttribute("class","pop");rect.style.animationDelay=(seedIndex%7)+"s";}
      scene.append(rect);
      const line1=document.createElementNS(NS,"rect");line1.setAttribute("x",x);line1.setAttribute("y",y-h+8);line1.setAttribute("width",w);line1.setAttribute("height","3");line1.setAttribute("fill","rgba(255,255,255,.35)");
      const line2=document.createElementNS(NS,"rect");line2.setAttribute("x",x);line2.setAttribute("y",y-14);line2.setAttribute("width",w);line2.setAttribute("height","3");line2.setAttribute("fill","rgba(255,255,255,.35)");
      scene.append(line1,line2);
      x+=w+1+(random()>.9?6:0);
    }
    const board=document.createElementNS(NS,"rect");board.setAttribute("x","150");board.setAttribute("y",y);board.setAttribute("width","700");board.setAttribute("height","11");board.setAttribute("fill","var(--wood)");
    const board2=document.createElementNS(NS,"rect");board2.setAttribute("x","150");board2.setAttribute("y",y+11);board2.setAttribute("width","700");board2.setAttribute("height","5");board2.setAttribute("fill","var(--wood2)");
    scene.append(board,board2);
  });
  [["var(--color-accent)",283],["var(--color-secondary)",270],["var(--color-primary)",257]].forEach(([fill,y])=>{
    const NS="http://www.w3.org/2000/svg";const rect=document.createElementNS(NS,"rect");
    rect.setAttribute("x","640");rect.setAttribute("y",y);rect.setAttribute("width","84");rect.setAttribute("height","12");rect.setAttribute("rx","1.5");rect.setAttribute("fill",fill);scene.append(rect);
  });
  const dust=document.querySelector("#dust");
  if(dust){for(let i=0;i<14;i++){const mote=document.createElement("i");mote.className="mote";mote.style.cssText=`--x:${Math.random()*100}%;--dx:${Math.random()*120-60}px;--d:${9+Math.random()*10}s;animation-delay:-${Math.random()*14}s`;dust.append(mote)}}
  const hsv=document.querySelector("#hsv");
  document.querySelector(".hero")?.addEventListener("pointermove",(event)=>hsv?.style.setProperty("--px",((event.clientX/innerWidth)-.5).toFixed(2)));
}

function buildShelf(container,title,books) {
  if(!container) return;
  const shelf=document.createElement("div");
  shelf.className="shelf";
  shelf.innerHTML=`<div class="shead"><h3>${escapeHTML(title)}<span><bdi dir="ltr">${books.length}</bdi> كتاب</span></h3><div class="nav"><button type="button" class="prev">السابق</button><button type="button" class="next">التالي</button></div></div><div class="row"></div><div class="board"></div><div class="shelf-scroll" aria-hidden="true"><span></span></div>`;
  const row=shelf.querySelector(".row");
  if (!books.length) {
    row.innerHTML=`<p class="shelf-empty">لا توجد كتب مطابقة في هذا الرف.</p>`;
    shelf.querySelectorAll(".nav button").forEach((button)=>{button.disabled=true;});
  }
  const scrollTrack=shelf.querySelector(".shelf-scroll");
  const scrollThumb=scrollTrack.querySelector("span");
  const updateShelfScroll=()=>{
    const overflow=Math.max(0,row.scrollWidth-row.clientWidth);
    if(overflow<=0){
      scrollTrack.hidden=true;
      return;
    }
    scrollTrack.hidden=false;
    const thumbWidth=Math.max(12,Math.min(100,(row.clientWidth/row.scrollWidth)*100));
    const available=100-thumbWidth;
    const position=overflow>0?Math.max(0,Math.min(1,row.scrollLeft/overflow))*available:0;
    scrollThumb.style.width=`${thumbWidth}%`;
    scrollThumb.style.transform=`translateX(${position}%)`;
  };
  row.addEventListener("scroll",updateShelfScroll,{passive:true});
  window.addEventListener("resize",updateShelfScroll);
  books.forEach((book,index)=>{
    const link=document.createElement("a");
    link.className=`book${state.failedBooks.has(book.id)?" book-unavailable":""}`;
    link.style.setProperty("--i",index);
    link.href=`#/book/${encodeURIComponent(book.id)}`;
    link.title=book.title;
    link.setAttribute("aria-label",`${book.title}${state.failedBooks.has(book.id)?"، تعذّر فتحه في المحاولة السابقة":""}، عرض تفاصيل الكتاب`);
    link.innerHTML=`<span class="cv ${book.cover?"has-cover":""}">${coverMarkup(book)}</span>`;
    row.append(link);
  });
  shelf.querySelector(".prev").onclick=()=>row.scrollBy({left:row.clientWidth*.7,behavior:"smooth"});
  shelf.querySelector(".next").onclick=()=>row.scrollBy({left:-row.clientWidth*.7,behavior:"smooth"});
  container.append(shelf);
  requestAnimationFrame(updateShelfScroll);
  bindCoverErrors(shelf);
  onceShelfVisible(shelf);
}

function onceShelfVisible(shelf) {
  if(!("IntersectionObserver" in window)){shelf.classList.add("in");return;}
  const observer=new IntersectionObserver((entries)=>{
    entries.forEach((entry)=>{
      if(entry.isIntersecting){entry.target.classList.add("in");observer.unobserve(entry.target);}
    });
  },{threshold:.25});
  observer.observe(shelf);
}

function buildHomeExtras(books) {
  const nf=(n)=>n.toLocaleString("en-US-u-nu-latn");
  const observe=(element,callback)=>{
    if(!element) return;
    if(!("IntersectionObserver" in window)){callback();return;}
    const observer=new IntersectionObserver((entries)=>{
      if(entries[0].isIntersecting){observer.disconnect();callback();}
    },{threshold:.15});
    observer.observe(element);
  };
  document.querySelectorAll(".rv").forEach((element)=>observe(element,()=>element.classList.add("on")));
  const spot=document.querySelector("#spot");
  const featured=books.find((book)=>bookPreviewURL(book)) || books[0];
  if(featured && spot){
    const metadata=bookMetadataParts(featured).map(escapeHTML).join(" · ");
    spot.innerHTML=`<a class="spc" href="#/book/${encodeURIComponent(featured.id)}" aria-label="${escapeHTML(featured.title)}"><span class="cv ${featured.cover?"has-cover":""}">${coverMarkup(featured)}</span></a><div><small>كتاب اليوم</small><h2>${escapeHTML(featured.title)}</h2><p>${metadata?`${metadata} — `:""}مرتب في مكتبة المدرسة الرقمية.</p><a class="btn" href="#/book/${encodeURIComponent(featured.id)}">اقرأ التفاصيل</a></div>`;
  }
  if(spot) bindCoverErrors(spot);
  const marquee=document.querySelector("#mq");
  if(marquee){
    const build=(items,reverse="")=>{
      const html=items.map((text)=>`<span>${text}</span>`).join("");
      return `<div class="mqi ${reverse}">${html+html+html+html}</div>`;
    };
    marquee.innerHTML=build(["القراءة سفرٌ بلا حقائب","كتابٌ واحد قد يغيّر مساءً كاملاً","في كل رفٍّ حكاية تنتظرك","الصفحة التالية دائماً أجمل"])+build(["اقرأ لتسمع صوتاً غير صوتك","المكتبة بيتٌ بنوافذ كثيرة","خذ نفَساً، وافتح كتاباً","لا شيء يشبه رائحة الورق"],"rev");
  }
  observe(document.querySelector("#stats"),()=>{
    document.querySelectorAll("#stats b[data-n]").forEach((element)=>{
      const target=Number(element.dataset.n)||0;
      const start=performance.now();
      const animate=(time)=>{
        const progress=Math.min(1,(time-start)/1600);
        element.textContent=nf(Math.round(target*(1-Math.pow(1-progress,3))));
        if(progress<1) requestAnimationFrame(animate);
      };
      requestAnimationFrame(animate);
    });
  });
  const cta=document.querySelector("#cta");
  if(cta){
    const floating=[
      {left:"5%",top:"12%",delay:"0s",book:books[4],shelfIndex:0,index:4},
      {left:"19%",top:"46%",delay:"-2s",book:books[2],shelfIndex:1,index:2},
      {left:"33%",top:"10%",delay:"-4s",book:books[3],shelfIndex:2,index:3}
    ];
    floating.forEach((item)=>{
      if(!item.book) return;
      const span=document.createElement("span");
      span.className="fc";
      span.style.cssText=`left:${item.left};top:${item.top};animation-delay:${item.delay}`;
      span.innerHTML=`<span class="cv ${item.book.cover?"has-cover":""}">${coverMarkup(item.book)}</span>`;
      cta.append(span);
    });
    bindCoverErrors(cta);
  }
}

function renderHome() {
  const recent = [...state.books].slice(0,10);
  main.innerHTML = `
    ${catalogWarningMarkup()}
    <section class="hero">
      <div class="dust" id="dust"></div>
      <div class="copy">
        <h1><span>المكتبة</span> <span>الإلكترونية</span></h1>
        <p>اقرأ في أي وقت ومن أي مكان. مناهج الصفوف الأول إلى التاسع مرتبة على رفوف رقمية، تتصفحها بسهولة وتبدأ القراءة بنقرة واحدة.</p>
        <a class="btn" href="#/catalog">تصفّح الرفوف</a>
      </div>
      <div class="art">
        <svg id="hsv" viewBox="190 0 560 414" preserveAspectRatio="xMaxYMid meet" role="img" aria-label="رفوف كتب ملونة">
          <defs><clipPath id="blob"><rect x="300" y="52" width="520" height="140" rx="62"/><rect x="332" y="186" width="480" height="108" rx="50"/><rect x="188" y="288" width="640" height="150" rx="62"/><rect x="560" y="-40" width="260" height="480"/><rect x="420" y="100" width="200" height="250"/></clipPath></defs>
          <g clip-path="url(#blob)" id="scene"><rect x="150" y="-50" width="700" height="520" fill="var(--wall)"/></g>
          <circle cx="388" cy="100" r="13" fill="var(--dot)"/><circle cx="253" cy="328" r="19" fill="var(--dot)"/>
        </svg>
      </div>
    </section>
    <section class="stats" id="stats">
      <div><b data-n="${state.books.length}">0</b><span>كتاب</span></div>
      <div><b data-n="9">0</b><span>صفوف دراسية</span></div>
      <div><b data-n="${subjects().length}">0</b><span>مادة دراسية</span></div>
      <div><b data-n="24">0</b><span>ساعة متاحة يومياً</span></div>
    </section>
    <section class="sec rv"><div class="sh"><h2>من رفوفنا</h2><a href="#/catalog">عرض كل الرفوف ←</a></div><div class="case" id="hcase"></div></section>
    <section class="sec spot rv" id="spot"></section>
    <section class="sec"><h2 class="rv">كيف تعمل المكتبة؟</h2><div class="steps">
      <div class="step rv"><h3>تصفّح الرفوف</h3><p>اختر كتاباً من رفوف مرتبة بالصف والمادة.</p></div>
      <div class="step rv" style="transition-delay:.15s"><h3>افتح تفاصيل الكتاب</h3><p>لكل كتاب صفحة تعريف وزر يفتح معاينة الكتاب مباشرة.</p></div>
      <div class="step rv" style="transition-delay:.3s"><h3>اقرأ وشارك</h3><p>اقرأ صفحات الكتاب داخل الموقع وشارك رابط صفحته.</p></div>
    </div></section>
    <section class="mq" id="mq" aria-hidden="true"></section>
    <section class="cta rv" id="cta"><h2>رفّك الأول ينتظرك</h2><p>ابدأ كتابك التالي الآن، واترك الباقي للصفحات.</p><a class="btn" href="#/catalog">ابدأ القراءة</a></section>`;
  buildHeroScene();
  buildShelf(document.querySelector("#hcase"), "كتب مختارة", recent.slice(0,10));
  buildHomeExtras(recent);
}

function queryParams() {
  const route = getHashRoute();
  const queryIndex = location.hash.indexOf("?");
  return new URLSearchParams(queryIndex >= 0 ? location.hash.slice(queryIndex+1) : "");
}

function renderCatalog() {
  const params = queryParams();
  main.innerHTML = `
    ${catalogWarningMarkup()}
    <section class="lib">
      <h2>رفوف المكتبة</h2>
      <p>اختر كتاباً من الرفوف لعرض بياناته وفتح معاينة الكتاب.</p>
      <div class="catalog-tools">
        <div class="field"><label for="q">البحث</label><input id="q" type="search" value="${escapeHTML(params.get("q") || "")}" placeholder="اسم الكتاب"></div>
        <div class="field"><label for="grade-filter">الصف</label><select id="grade-filter"><option value="">كل الصفوف</option>${gradeNames.map((grade,index)=>`<option value="${index+1}" ${params.get("grade")==String(index+1)?"selected":""}>${grade}</option>`).join("")}</select></div>
        <div class="field"><label for="subject-filter">المادة</label><select id="subject-filter"><option value="">كل المواد</option>${subjects().map((subject)=>`<option ${params.get("subject")==subject?"selected":""}>${escapeHTML(subject)}</option>`).join("")}</select></div>
        <div class="field"><label for="term-filter">الفصل</label><select id="term-filter"><option value="">كل الفصول</option><option>الفصل الأول</option><option>الفصل الثاني</option><option>الفصلان</option><option>غير محدد</option></select></div>
        <div class="field"><label for="type-filter">نوع الكتاب</label><select id="type-filter"><option value="">كل الأنواع</option>${[...new Set(state.books.map((book)=>book.type).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"ar")).map((type)=>`<option ${params.get("type")==type?"selected":""}>${escapeHTML(type)}</option>`).join("")}</select></div>
        <div class="field sort-field"><label for="sort-filter">ترتيب</label><select id="sort-filter"><option value="title">حسب العنوان</option><option value="grade">حسب الصف</option></select></div>
        <button class="button secondary" id="clear-filters" type="button">مسح</button>
        <button class="button secondary view-toggle" id="shelves-view" type="button" aria-pressed="true">رفوف</button>
        <button class="button secondary view-toggle" id="grid-view" type="button" aria-pressed="false">شبكة</button>
      </div>
      <p class="catalog-count" id="catalog-count" role="status"></p>
      <div class="case" id="catalog-case"></div>
    </section>`;
  const controls = main.querySelectorAll("input,select");
  controls.forEach((control) => control.addEventListener(control.tagName==="SELECT"?"change":"input", applyCatalogFilters));
  main.querySelector("#clear-filters").addEventListener("click", () => {
    controls.forEach((control) => control.value = "");
    applyCatalogFilters();
  });
  main.querySelector("#shelves-view").addEventListener("click",()=>setCatalogView("shelves"));
  main.querySelector("#grid-view").addEventListener("click",()=>setCatalogView("grid"));
  applyCatalogFilters();
}

function setCatalogView(view) {
  state.catalogView=view;
  document.querySelector("#shelves-view")?.setAttribute("aria-pressed",String(view==="shelves"));
  document.querySelector("#grid-view")?.setAttribute("aria-pressed",String(view==="grid"));
  applyCatalogFilters();
}

function applyCatalogFilters() {
  const q = normalize(document.querySelector("#q")?.value);
  const grade = document.querySelector("#grade-filter")?.value;
  const subject = document.querySelector("#subject-filter")?.value;
  const term = document.querySelector("#term-filter")?.value;
  const type = document.querySelector("#type-filter")?.value;
  const sort = document.querySelector("#sort-filter")?.value;
  let results = state.books.filter((book) => {
    const searchable = normalize(`${book.title} ${book.subject} ${book.grade} ${book.term} ${book.type}`);
    return (!q || searchable.includes(q))
      && (!grade || book.gradeNumber === Number(grade))
      && (!subject || book.subject === subject)
      && (!term || book.term === term)
      && (!type || book.type === type);
  });
  results.sort(sort === "grade"
    ? (a,b) => (a.gradeNumber||99)-(b.gradeNumber||99) || a.title.localeCompare(b.title,"ar")
    : (a,b) => a.title.localeCompare(b.title,"ar"));
  const caseEl=document.querySelector("#catalog-case");
  if(!caseEl) return;
  document.querySelector("#catalog-count").textContent=`يتم عرض ${results.length} من أصل ${state.books.length} كتاب`;
  caseEl.innerHTML="";
  if(!results.length&&state.catalogView==="grid"){
    caseEl.innerHTML=`<div class="empty-state"><strong>لا توجد كتب مطابقة</strong><p>جرّب تغيير كلمات البحث أو مسح التصفية.</p></div>`;
    return;
  }
  if(state.catalogView==="grid"){
    caseEl.className="catalog-grid";
    caseEl.innerHTML=results.map((book,index)=>{
      const previewURL=bookPreviewURL(book);
      const metadata=bookMetadataParts(book).map(escapeHTML).join(" · ");
      return `<article class="catalog-grid-card">
        <a class="catalog-grid-cover ${book.cover?"has-cover":""}" href="#/book/${encodeURIComponent(book.id)}" aria-label="تفاصيل ${escapeHTML(book.title)}">
          ${coverMarkup(book)}
        </a>
        <div class="catalog-grid-info"><h3><a href="#/book/${encodeURIComponent(book.id)}">${escapeHTML(book.title)}</a></h3>${metadata?`<p>${metadata}</p>`:""}${availabilityMarkup(book)}<div class="card-actions">${previewURL?`<a class="open-book-button" href="#/read/${encodeURIComponent(book.id)}" aria-label="فتح الكتاب ${escapeHTML(book.title)}"><i data-lucide="book-open" class="open-book-icon" aria-hidden="true"></i><span>فتح الكتاب</span></a>`:""}</div></div>
      </article>`;
    }).join("");
    bindCoverErrors(caseEl);
    return;
  }
  caseEl.className="case";
  groupBooksByGrade(results).forEach(({books,title})=>buildShelf(caseEl,title,books));
}

async function shareBook(book) {
  const url = new URL(`#/book/${encodeURIComponent(book.id)}`, location.href).href;
  if (navigator.share) {
    try { await navigator.share({ title:book.title, text:book.title, url }); return; } catch (error) { if (error?.name==="AbortError") return; }
  }

  try {
    await navigator.clipboard.writeText(url);
    toast("تم نسخ رابط الكتاب.");
  } catch {
    toast("تعذّر نسخ الرابط؛ انسخ عنوان الصفحة من شريط المتصفح.", "error");
  }
}

async function renderDetails(id) {
  const book=bookById(id);
  if (!book) { renderNotFound("تعذر العثور على الكتاب"); return; }
  const metadata=bookMetadataParts(book);
  const grade=availableMetadataValue(book.grade);
  const term=availableMetadataValue(book.term);
  const type=availableMetadataValue(book.type);
  const showTerm=term && metadata.includes(term);
  const showType=type && !normalize(book.title).includes(normalize(type));
  let savedBook=null;
  try {
    savedBook=await getOfflineBook(book.id);
    if (savedBook) await validateSavedPDF(savedBook.blob);
  } catch(error) {
    console.error("Could not verify the saved PDF for this book.", { bookId:book.id, error });
    savedBook=null;
  }
  const previewURL=bookPreviewURL(book);
  main.innerHTML=`
    <div class="container detail-layout">
      <div class="detail-cover ${book.cover?"has-cover":""}">${coverMarkup(book)}</div>
      <section class="detail-info">
        <p class="eyebrow">${escapeHTML(book.subject)}</p><h1>${escapeHTML(book.title)}</h1>
        ${availabilityMarkup(book)}
        <div class="info-grid">
          ${grade?`<div class="info-item"><span>الصف أو التصنيف</span><strong>${escapeHTML(displayGrade(grade))}</strong></div>`:""}
          ${showTerm?`<div class="info-item"><span>الفصل أو الجزء</span><strong>${escapeHTML(term)}</strong></div>`:""}
          ${showType?`<div class="info-item"><span>النوع</span><strong>${escapeHTML(type)}</strong></div>`:""}
          <div class="info-item"><span>المصدر</span><strong>مجلد الكتب المدرسية</strong></div>
        </div>
        <div class="detail-actions">
          ${previewURL?`<a class="open-book-button" href="#/read/${encodeURIComponent(book.id)}" aria-label="فتح الكتاب ${escapeHTML(book.title)}"><i data-lucide="book-open" class="open-book-icon" aria-hidden="true"></i><span>فتح الكتاب</span></a>`:""}
          ${previewURL?`<button class="button" id="download-book" type="button" data-book-id="${escapeHTML(book.id)}">تنزيل الكتاب</button>`:""}
          ${savedBook?`<a class="button secondary" href="#/offline-read/${encodeURIComponent(book.id)}">فتح النسخة المحفوظة دون اتصال</a>`:""}
        </div>
        <p id="offline-download-status" class="offline-help" role="status" aria-live="polite"></p>
        <progress id="offline-download-progress" class="offline-progress" max="100" value="0" aria-label="تقدم تنزيل الكتاب" hidden></progress>
      </section>
    </div>`;
  bindCoverErrors(main);
  main.querySelector("#download-book")?.addEventListener("click",()=>downloadBook(book));
}

function downloadBook(book) {
  const button=main.querySelector("#download-book");
  const status=main.querySelector("#offline-download-status");
  if(state.actualDownloads.has(book.id)) return;
  state.actualDownloads.add(book.id);
  if(button) button.disabled=true;
  try {
    const result=startPDFDownload({
      url:pdfDownloadURL(book),
      filename:`${book.title}.pdf`,
      isIOS:isIOSLike(window),
      environment:window
    });
    if(result==="browser") {
      const message=isIOSLike(window)
        ? "تم فتح الملف في المتصفح. استخدم مشاركة أو حفظ إلى الملفات."
        : "تم فتح الملف في المتصفح. استخدم خيارات الحفظ أو المشاركة.";
      if(status) status.textContent=message;
      toast(message);
    } else {
      const message="بدأ تنزيل الملف. إذا لم يبدأ، افتح الكتاب في المتصفح ثم استخدم الحفظ أو المشاركة.";
      if(status) status.textContent=message;
      toast(message);
    }
  } catch(error) {
    console.error("Could not start the PDF download.", { bookId:book.id, error });
    const message="تعذّر بدء تنزيل الكتاب. افتح الكتاب في المتصفح وحاول مرة أخرى.";
    if(status) status.textContent=message;
    toast(message,"error");
  } finally {
    state.actualDownloads.delete(book.id);
    if(button) button.disabled=false;
  }
}

async function downloadOfflineBook(book) {
  const button=main.querySelector("#download-offline");
  const status=main.querySelector("#offline-download-status");
  const progress=main.querySelector("#offline-download-progress");
  if (state.activeDownloads.has(book.id)) return;
  const controller=new AbortController();
  const active={ controller, book, received:0, total:null, status:"جارٍ تنزيل ملف PDF…" };
  state.activeDownloads.set(book.id,active);
  if (button) button.disabled=true;
  if (progress) {
    progress.hidden=false;
    progress.removeAttribute("value");
  }
  if (status) status.textContent="جارٍ تنزيل ملف PDF والتحقق منه…";

  try {
    const existing=await getOfflineBook(book.id);
    if (existing) {
      try {
        await validateSavedPDF(existing.blob);
        if (status) status.textContent="هذا الكتاب محفوظ بالفعل على هذا الجهاز.";
        if (button) {
          button.textContent="تم الحفظ للقراءة دون اتصال";
          button.disabled=true;
        }
        toast("هذا الكتاب محفوظ بالفعل على هذا الجهاز.");
        return;
      } catch(error) {
        console.warn("An invalid saved copy will be replaced by a verified download.", { bookId:book.id, error });
      }
    }

    const partial=await getPartialDownload(book.id);
    const rangeDownload=!localPDFPath(book);
    let blob;
    try {
      blob=rangeDownload
        ? await fetchRangeDownload(pdfURL(book),(received,total)=>{
          active.received=received;
          active.total=total;
          active.status=`جارٍ استئناف التنزيل: ${Math.min(100,Math.round(received/total*100))}%`;
          updateActiveDownloadUI(book.id);
          if(progress&&total) progress.value=Math.min(100,received/total*100);
          if(status) status.textContent=active.status;
        },controller.signal,book.id,partial)
        : await fetchCompletePDF(pdfURL(book),(received,total)=>{
        active.received=received;
        active.total=total;
        active.status=total
          ? `جارٍ التنزيل: ${Math.min(100,Math.round(received/total*100))}%`
          : `جارٍ التنزيل: ${formatBytes(received)}`;
        updateActiveDownloadUI(book.id);
        if (progress && total) progress.value=Math.min(100,received/total*100);
        if (status) status.textContent=total
          ? `جارٍ التنزيل: ${Math.min(100,Math.round(received/total*100))}%`
          : `جارٍ التنزيل: ${formatBytes(received)}`;
      },controller.signal);
    } catch(error) {
      if (!rangeDownload || error?.code !== "PDF_RANGE_NOT_SUPPORTED") throw error;
      if (status) status.textContent="المصدر لا يدعم التنزيل الجزئي؛ جارٍ تنزيل الملف كاملاً…";
      blob=await fetchCompletePDF(pdfURL(book),(received,total)=>{
        active.received=received;
        active.total=total;
        active.status=total
          ? `جارٍ التنزيل الكامل: ${Math.min(100,Math.round(received/total*100))}%`
          : `جارٍ التنزيل الكامل: ${formatBytes(received)}`;
        updateActiveDownloadUI(book.id);
        if (progress && total) progress.value=Math.min(100,received/total*100);
        if (status) status.textContent=active.status;
      },controller.signal);
    }
    const stored=await saveOfflineBook(book,blob);
    await validateSavedPDF(stored.blob);
    await deletePartialDownload(book.id);
    if (progress) progress.value=100;
    if (status) status.textContent=`اكتمل التنزيل والتحقق (${formatBytes(stored.size)}).`;
    toast("تم حفظ الكتاب والتحقق منه للقراءة دون اتصال.");
    if (button) {
      button.textContent="تم الحفظ للقراءة دون اتصال";
      button.disabled=true;
    }
  } catch(error) {
    if (error?.name==="AbortError") {
      if (status) status.textContent="تم إيقاف التنزيل.";
      toast("تم إيقاف التنزيل.");
      return;
    }
    console.warn("Offline PDF download did not complete.", { bookId:book.id, error });
    if (progress) progress.hidden=true;
    if (status) status.textContent=error instanceof Error
      ? error.message
      : "تعذّر تنزيل الكتاب أو التحقق منه. قد يتطلب Google Drive صلاحية عامة أو لا يسمح بالتنزيل.";
    toast(status?.textContent || "تعذّر حفظ الكتاب دون اتصال.", "error");
  } finally {
    state.activeDownloads.delete(book.id);
    if (getHashRoute().name==="offline") await renderOfflineBooks();
    else updateActiveDownloadUI(book.id);
    if (button && !button.textContent.includes("تم الحفظ")) button.disabled=false;
  }

}

function updateActiveDownloadUI(bookId) {
  const active=state.activeDownloads.get(bookId);
  const card=[...document.querySelectorAll("[data-active-download]")]
    .find((element)=>element.dataset.activeDownload===bookId);
  if (!card) return;
  const status=card.querySelector("[data-active-download-status]");
  const progress=card.querySelector("[data-active-download-progress]");
  if (status) status.textContent=active?.status||"جارٍ التنزيل…";
  if (progress && active?.total) progress.value=Math.min(100,active.received/active.total*100);
}

function cancelActiveDownload(bookId) {
  const active=state.activeDownloads.get(bookId);
  if (!active) return;
  active.status="جارٍ إيقاف التنزيل…";
  updateActiveDownloadUI(bookId);
  active.controller.abort();
}

async function renderOfflineBooks() {
  main.innerHTML=`
    <section class="offline-library">
      <h1>الكتب المحفوظة</h1>
      <p>تُخزّن الملفات على هذا الجهاز فقط، ويمكن فتحها دون اتصال بالإنترنت.</p>
      <p class="offline-storage" id="offline-storage" role="status">جارٍ فحص مساحة التخزين…</p>
      <div class="offline-grid" id="offline-books-list"></div>
    </section>`;
  const list=main.querySelector("#offline-books-list");
  try {
    const records=await listOfflineBooks();
    const books=await Promise.all(records.map(async(book)=>{
      try {
        const stored=await getOfflineBook(book.id);
        if (!stored) throw new Error("The IndexedDB record no longer exists.");
        await validateSavedPDF(stored.blob);
        return { ...book, catalogBook:bookById(book.id)||null, valid:true };
      } catch(error) {
        console.error("A saved PDF failed integrity validation.", { bookId:book.id, error });
        return { ...book, catalogBook:bookById(book.id)||null, valid:false };
      }
    }));
    const totalBytes=books.reduce((sum,book)=>sum+(Number(book.size)||0),0);
    const storage=main.querySelector("#offline-storage");
    let usageText=`حجم الكتب المحفوظة: ${formatBytes(totalBytes)}.`;
    if (navigator.storage?.estimate) {
      try {
        const estimate=await navigator.storage.estimate();
        if (Number.isFinite(estimate.usage) && Number.isFinite(estimate.quota)) {
          usageText+=` استخدام هذا الموقع: ${formatBytes(estimate.usage)} من ${formatBytes(estimate.quota)}.`;
        }
      } catch(error) {
        console.warn("Could not estimate browser storage usage.", error);
      }
    }
    if (storage) storage.textContent=usageText;
    const activeMarkup=[...state.activeDownloads.values()].map(({book,received,total,status})=>`
      <article class="offline-book-card active-download" data-active-download="${escapeHTML(book.id)}">
        <div class="offline-book-info">
          <h2>${escapeHTML(book.title)}</h2>
          <p class="offline-book-storage" data-active-download-status>${escapeHTML(status)}</p>
          <progress class="offline-progress" data-active-download-progress max="100" value="${total?Math.min(100,received/total*100):0}" aria-label="تقدم تنزيل ${escapeHTML(book.title)}"></progress>
          <div class="offline-book-actions">
            <button class="button secondary" type="button" data-cancel-download="${escapeHTML(book.id)}">إيقاف التنزيل</button>
          </div>
        </div>
      </article>`).join("");
    if (!books.length && !state.activeDownloads.size) {
      list.innerHTML=`<div class="empty-state"><strong>لا توجد كتب محفوظة بعد</strong><p>تظهر هنا النسخ المحفوظة سابقاً للقراءة دون اتصال.</p><a class="button" href="#/catalog">تصفّح الرفوف</a></div>`;
      return;
    }
    list.innerHTML=activeMarkup+books.map((book)=>{
      const catalogBook=book.catalogBook;
      const coverBook={
        ...(catalogBook||{}),
        id:book.id,
        title:catalogBook?.title||book.title||"كتاب محفوظ",
        cover:catalogBook?.cover||null
      };
      const metadata=catalogBook?bookMetadataParts(catalogBook).map(escapeHTML).join(" · "):"";
      const savedDate=book.savedAt?new Date(book.savedAt):null;
      const savedDateLabel=savedDate&&!Number.isNaN(savedDate.getTime())
        ? savedDate.toLocaleDateString("en-US-u-nu-latn")
        : "";
      return `
      <article class="offline-book-card">
        <div class="offline-book-cover"><span class="cv ${coverBook.cover?"has-cover":""}">${coverMarkup(coverBook)}</span></div>
        <div class="offline-book-info">
          <h2>${escapeHTML(coverBook.title)}</h2>
          ${metadata?`<p class="offline-book-metadata">${metadata}</p>`:""}
          <p class="offline-book-storage">${book.valid?`حجم الملف: ${formatBytes(book.size)}`:"تعذّر التحقق من سلامة ملف PDF"}${savedDateLabel?` · تاريخ الحفظ: ${escapeHTML(savedDateLabel)}`:""}</p>
          <div class="offline-book-actions">
            ${book.valid?`<a class="button" href="#/offline-read/${encodeURIComponent(book.id)}">فتح</a>`:""}
            <button class="button secondary" type="button" data-delete-offline="${escapeHTML(book.id)}">حذف النسخة</button>
          </div>
        </div>
      </article>`;
    }).join("");
    list.querySelectorAll("[data-cancel-download]").forEach((button)=>{
      button.addEventListener("click",()=>cancelActiveDownload(button.dataset.cancelDownload));
    });
    list.querySelectorAll("[data-delete-offline]").forEach((button)=>{
      button.addEventListener("click",async()=>{
        button.disabled=true;
        try {
          await deleteOfflineBook(button.dataset.deleteOffline);
          toast("تم حذف النسخة المحفوظة من هذا الجهاز.");
          await renderOfflineBooks();
        } catch(error) {
          console.error("Could not delete the saved PDF.", { bookId:button.dataset.deleteOffline, error });
          button.disabled=false;
          toast("تعذّر حذف النسخة المحفوظة.", "error");
        }
      });
    });
  } catch(error) {
    console.error("Could not load saved offline books.", error);
    list.innerHTML=`<div class="error-state"><strong>تعذّر تحميل الكتب المحفوظة</strong><p>تعذّر الوصول إلى مساحة التخزين على هذا الجهاز.</p></div>`;
  }
}

async function renderReader(id, offlineOnly=false) {
  const book=bookById(id);
  if (!book) { renderNotFound("تعذر العثور على الكتاب"); return; }
  let offlineBook=null;
  if (offlineOnly) {
    try {
      offlineBook=await getOfflineBook(book.id);
      if (!offlineBook) throw new Error("لا توجد نسخة محفوظة من هذا الكتاب على هذا الجهاز.");
      await validateSavedPDF(offlineBook.blob);
    } catch(error) {
      console.error("Could not open the requested offline PDF.", { bookId:book.id, error });
      main.innerHTML=`<div class="container" style="padding:5rem 0"><div class="error-state"><strong>تعذّر فتح النسخة دون اتصال</strong><p>${escapeHTML(error.message||"النسخة المحفوظة غير متاحة أو تالفة.")}</p><a class="button" href="#/offline">العودة إلى الكتب المحفوظة</a></div></div>`;
      return;
    }
  }
  main.innerHTML=`
    <section class="reader-shell" aria-label="قارئ الكتاب">
      <header class="reader-toolbar">
        <a class="reader-close" href="${offlineOnly?"#/offline":"#/book/"+encodeURIComponent(book.id)}" aria-label="إغلاق القارئ" title="إغلاق القارئ"><i data-lucide="x" aria-hidden="true"></i><span>إغلاق</span></a>
        <h1 class="reader-title">${escapeHTML(book.title)}</h1>
        <div class="reader-tools">
          <button class="reader-button" id="fit-width" type="button" title="ملاءمة العرض" aria-label="ملاءمة العرض"><i data-lucide="move-horizontal" aria-hidden="true"></i></button>
          <button class="reader-button" id="fit-page" type="button" title="ملاءمة الصفحة" aria-label="ملاءمة الصفحة"><i data-lucide="maximize" aria-hidden="true"></i></button>
          <button class="reader-button" id="zoom-out" type="button" title="تصغير" aria-label="تصغير"><i data-lucide="zoom-out" aria-hidden="true"></i></button>
          <button class="reader-button" id="zoom-in" type="button" title="تكبير" aria-label="تكبير"><i data-lucide="zoom-in" aria-hidden="true"></i></button>
          <button class="reader-button" id="fullscreen" type="button" title="ملء الشاشة" aria-label="ملء الشاشة"><i data-lucide="maximize-2" aria-hidden="true"></i></button>
        </div>
      </header>
      <div class="reader-progress" aria-hidden="true"><span id="reader-progress"></span></div>
      <p class="reader-status" id="reader-status" data-loading="true" role="status" aria-live="polite">${offlineOnly?"جارٍ فتح النسخة المحفوظة على هذا الجهاز…":"جارٍ الاتصال بمصدر الكتاب…"}</p>
      <div class="pdf-stage" id="pdf-stage" tabindex="0" aria-label="صفحة الكتاب. استخدم الأسهم أو عجلة الفأرة للتنقل."></div>
      <nav class="page-toolbar" aria-label="التنقل بين الصفحات">
        <button class="reader-button" id="prev-page" type="button" aria-label="الصفحة السابقة" title="الصفحة السابقة"><i data-lucide="chevron-right" aria-hidden="true"></i></button>
        <label class="page-number-label">صفحة <input id="page-number" type="number" min="1" value="1" dir="ltr" aria-label="رقم الصفحة للانتقال المباشر"> <span id="page-total" dir="ltr"></span></label>
        <button class="reader-button" id="next-page" type="button" aria-label="الصفحة التالية" title="الصفحة التالية"><i data-lucide="chevron-left" aria-hidden="true"></i></button>
        <input id="page-slider" class="page-slider" type="range" min="1" max="1" value="1" aria-label="مؤشر تقدم القراءة">
      </nav>
    </div>`;
  const stage=document.querySelector("#pdf-stage");
  document.querySelector("#fullscreen")?.addEventListener("click",async()=>{
    try {
      if(document.fullscreenElement) await document.exitFullscreen();
      else await document.querySelector(".reader-shell")?.requestFullscreen();
    } catch(error) {
      console.error("Could not change reader fullscreen mode.",error);
      toast("تعذّر تفعيل وضع ملء الشاشة.", "error");
    }
  });
  if (!offlineOnly) {
    try {
      offlineBook=await getOfflineBook(book.id);
      if (offlineBook) await validateSavedPDF(offlineBook.blob);
    } catch(error) {
      console.error("Could not check for a saved PDF before opening the reader.", { bookId:book.id, error });
      toast("تعذّر التحقق من النسخة المحلية؛ ستتم محاولة القراءة عبر الإنترنت.", "error");
      offlineBook=null;
    }
  }
  await initPDFJS(pdfURL(book),stage,book,offlineBook?.blob||null);
}

async function initPDFJS(url,stage,book,offlineBlob=null) {
  const status=document.querySelector("#reader-status");
  let loadingTask;
  let pdf;
  let rangeTransport;
  let renderTask;
  let resizeTimer;
  let renderTimer;
  const rangeControllers=new Set();
  let pageNumber=1;
  let scale=1;
  let fitMode="page";
  let renderVersion=0;
  let offlineObjectURL=null;
  let lastWheelTime=0;
  let wheelDelta=0;
  let pointerStart=null;
  let resizeHandler;
  let keyHandler=()=>{};
  let wheelHandler=()=>{};
  let pointerDown=()=>{};
  let pointerUp=()=>{};
  let failureShown=false;
  const cleanup=()=>{
    clearTimeout(resizeTimer);
    clearTimeout(renderTimer);
    if(resizeHandler) window.removeEventListener("resize",resizeHandler);
    window.removeEventListener("keydown",keyHandler);
    stage.removeEventListener("wheel",wheelHandler);
    stage.removeEventListener("pointerdown",pointerDown);
    stage.removeEventListener("pointerup",pointerUp);
    renderTask?.cancel();
    rangeTransport?.abort();
    rangeControllers.forEach((controller)=>controller.abort());
    rangeControllers.clear();
    loadingTask?.destroy().catch((error)=>console.warn("Could not stop the PDF loading task.",error));
    if(offlineObjectURL) URL.revokeObjectURL(offlineObjectURL);
    pdf?.destroy().catch((error)=>console.warn("Could not close the PDF document.",error));
  };
  state.readerCleanup=cleanup;
  const setStatusError=(error)=>{
    if(!stage.isConnected||failureShown) return;
    failureShown=true;
    const httpStatus=Number(error?.status||error?.httpStatus);
    const message=typeof error?.userMessage==="string"
      ? error.userMessage
      : offlineBlob
        ? "تعذّر فتح النسخة المحفوظة على هذا الجهاز. أعد تنزيل الكتاب أو احذفه ثم نزله مرة أخرى."
      : /[\u0600-\u06FF]/.test(String(error?.message||""))
        ? error.message
        : localPDFPath(book)
          ? httpStatus===404
            ? "ملف PDF المحلي غير موجود في أصول الموقع."
            : "تعذّر تحميل ملف PDF المحلي من الموقع."
          : httpStatus===403
            ? "رفض Google Drive إتاحة هذا الملف. راجع إعداد المشاركة للعرض العام."
            : httpStatus===404
              ? "لم يعثر Google Drive على الملف المرتبط بهذا الكتاب."
              : httpStatus===429||httpStatus===503
                ? "فرض Google Drive حداً مؤقتاً للطلبات. أعد المحاولة بعد قليل."
                : error?.name==="TypeError"
                  ? "تعذّر الاتصال بمصدر الكتاب. تحقق من الإنترنت ثم أعد المحاولة."
                  : "تعذّر تحميل ملف PDF من Google Drive. بقي الكتاب ظاهراً في الفهرس.";
    state.failedBooks.set(book.id,message);
    console.error("PDF reader failed.", {
      bookId:book.id,
      fileId:book.fileId,
      sourceName:book.sourceName,
      httpStatus,
      error
    });
    cleanup();
    status.dataset.loading="false";
    status.textContent="جارٍ فتح الملف في المتصفح…";
    cleanup();
    try {
      openPDFInBrowser(pdfURL(book),window);
      return;
    } catch(error) {
      console.error("Could not open the PDF fallback in a browser.", {
        bookId:book.id,
        url:pdfURL(book),
        error
      });
    }
    status.textContent="تعذّر تحميل الكتاب.";
    stage.innerHTML=`<div class="error-state"><strong>تعذّر فتح ملف PDF</strong><p>${escapeHTML(message)}</p><p>لم يُحذف الكتاب من الفهرس.</p><button class="button" id="reader-retry" type="button">إعادة المحاولة</button> <a class="button secondary" id="reader-browser" href="${escapeHTML(pdfURL(book))}" target="_blank" rel="noopener noreferrer">فتح في المتصفح</a> <a class="button secondary" href="#/catalog">العودة إلى المكتبة</a></div>`;
    stage.querySelector("#reader-retry")?.addEventListener("click",()=>{
      cleanup();
      stage.innerHTML="";
      status.textContent="جارٍ إعادة الاتصال بمصدر الكتاب…";
      initPDFJS(url,stage,book);
    });
    stage.querySelector("#reader-browser")?.addEventListener("click",(event)=>{
      event.preventDefault();
      openPDFBrowser(book);
    });
  };
  try {
    const pdfjs=await getPDFJS();
    if (offlineBlob) {
      status.textContent="جارٍ فتح النسخة المحفوظة على هذا الجهاز…";
      if (typeof URL.createObjectURL==="function") {
        try {
          offlineObjectURL=URL.createObjectURL(offlineBlob);
          loadingTask=pdfjs.getDocument({ url:offlineObjectURL });
          pdf=await loadingTask.promise;
        } catch(error) {
          console.warn("Could not use an object URL for the saved PDF; using Blob conversion.", error);
          loadingTask?.destroy?.().catch(()=>{});
          if(offlineObjectURL) URL.revokeObjectURL(offlineObjectURL);
          offlineObjectURL=null;
          loadingTask=pdfjs.getDocument({ data:await blobToUint8Array(offlineBlob) });
        }
      } else {
        loadingTask=pdfjs.getDocument({ data:await blobToUint8Array(offlineBlob) });
      }
      if(!pdf) pdf=await loadingTask.promise;
    } else {
      if(localPDFPath(book)){
        status.textContent="جارٍ تحميل ملف الكتاب من الموقع…";
        loadingTask=pdfjs.getDocument({
          url,
          rangeChunkSize:PDF_RANGE_CHUNK_SIZE,
          disableAutoFetch:true
        });
      }else{
        status.textContent="جارٍ التحقق من ملف Google Drive…";
        const initialController=new AbortController();
        rangeControllers.add(initialController);
        let initialRange;
        try {
          initialRange=await fetchPDFRange(url,0,PDF_RANGE_CHUNK_SIZE,initialController.signal);
        } finally {
          rangeControllers.delete(initialController);
        }
        if (!new TextDecoder().decode(initialRange.bytes.subarray(0,1024)).includes("%PDF-")) {
          throw new Error("لم يبدأ ملف Google Drive بتوقيع PDF صالح.");
        }
        rangeTransport=new pdfjs.PDFDataRangeTransport(
          initialRange.length,
          initialRange.bytes,
          initialRange.bytes.length===initialRange.length
        );
        let receivedBytes=initialRange.bytes.length;
        rangeTransport.requestDataRange=(begin,end)=>{
          const controller=new AbortController();
          rangeControllers.add(controller);
          fetchPDFRange(url,begin,end,controller.signal,initialRange.length)
            .then(({bytes})=>{
              if(!controller.signal.aborted){
                rangeTransport.onDataRange(begin,bytes);
                receivedBytes+=bytes.length;
                rangeTransport.onDataProgress(Math.min(receivedBytes,initialRange.length),initialRange.length);
              }
            })
            .catch((error)=>{
              if(!controller.signal.aborted) setStatusError(error);
            })
            .finally(()=>rangeControllers.delete(controller));
        };
        status.textContent="جارٍ تحميل بيانات صفحات الكتاب عند الطلب…";
        loadingTask=pdfjs.getDocument({
          range:rangeTransport,
          rangeChunkSize:PDF_RANGE_CHUNK_SIZE,
          disableAutoFetch:true
        });
      }
    }
    if(!pdf) pdf=await loadingTask.promise;
    stage.innerHTML=`<canvas id="pdf-canvas" aria-label="صفحة PDF"></canvas>`;
    const canvas=stage.querySelector("canvas");
    const total=document.querySelector("#page-total");
    const pageInput=document.querySelector("#page-number");
    const pageSlider=document.querySelector("#page-slider");
    const progress=document.querySelector("#reader-progress");
    const previous=document.querySelector("#prev-page");
    const next=document.querySelector("#next-page");
    pageInput.max=String(pdf.numPages);
    pageSlider.max=String(pdf.numPages);
    total.textContent=`/ ${pdf.numPages}`;
    const updateControls=()=>{
      previous.disabled=pageNumber<=1;
      next.disabled=pageNumber>=pdf.numPages;
      pageInput.value=String(pageNumber);
      pageSlider.value=String(pageNumber);
      progress.style.width=`${pageNumber/pdf.numPages*100}%`;
    };
    async function renderPage() {
      if(!stage.isConnected) return;
      const version=++renderVersion;
      renderTask?.cancel();
      status.dataset.loading="true";
      status.textContent="جارٍ عرض الصفحة…";
      const page=await pdf.getPage(pageNumber);
      if(version!==renderVersion||!stage.isConnected) return;
      const viewport=page.getViewport({scale:1});
      const widthFit=(stage.clientWidth-40)/viewport.width;
      const pageFit=Math.min(widthFit,(stage.clientHeight-40)/viewport.height);
      const fit=fitMode==="width"?widthFit:pageFit;
      const renderViewport=page.getViewport({scale:Math.max(.1,fit)*scale});
      const outputScale=Math.min(window.devicePixelRatio||1,2);
      canvas.width=Math.ceil(renderViewport.width*outputScale);
      canvas.height=Math.ceil(renderViewport.height*outputScale);
      canvas.style.width=`${Math.ceil(renderViewport.width)}px`;
      canvas.style.height=`${Math.ceil(renderViewport.height)}px`;
      const context=canvas.getContext("2d",{alpha:false});
      const currentTask=page.render({canvasContext:context,viewport:renderViewport,transform:outputScale===1?null:[outputScale,0,0,outputScale,0,0]});
      renderTask=currentTask;
      try {
        await currentTask.promise;
      } catch(error) {
        if(error.name==="RenderingCancelledException") return;
        throw error;
      }
      if(!stage.isConnected||version!==renderVersion) return;
      state.failedBooks.delete(book.id);
      status.dataset.loading="false";
      status.textContent=`صفحة ${pageNumber} من ${pdf.numPages}`;
      updateControls();
    }
    const rerender=()=>renderPage().catch(setStatusError);
    const scheduleRender=()=>{clearTimeout(renderTimer);renderTimer=setTimeout(rerender,70);};
    const goToPage=(value)=>{
      pageNumber=Math.max(1,Math.min(pdf.numPages,Math.round(Number(value)||1)));
      updateControls();
      scheduleRender();
    };
    previous.onclick=()=>goToPage(pageNumber-1);
    next.onclick=()=>goToPage(pageNumber+1);
    pageInput.onchange=()=>goToPage(pageInput.value);
    pageInput.onkeydown=(event)=>{if(event.key==="Enter"){event.preventDefault();pageInput.blur();goToPage(pageInput.value);}};
    pageSlider.oninput=()=>goToPage(pageSlider.value);
    document.querySelector("#zoom-in").onclick=()=>{fitMode="page";scale=Math.min(3,scale+.2);scheduleRender();};
    document.querySelector("#zoom-out").onclick=()=>{fitMode="page";scale=Math.max(.5,scale-.2);scheduleRender();};
    document.querySelector("#fit-width").onclick=()=>{fitMode="width";scale=1;scheduleRender();};
    document.querySelector("#fit-page").onclick=()=>{fitMode="page";scale=1;scheduleRender();};
    keyHandler=(event)=>{
      if(event.altKey||event.ctrlKey||event.metaKey||/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(event.target.tagName)) return;
      if(event.key==="ArrowLeft"||event.key==="PageDown"){event.preventDefault();goToPage(pageNumber+1);}
      else if(event.key==="ArrowRight"||event.key==="PageUp"){event.preventDefault();goToPage(pageNumber-1);}
    };
    wheelHandler=(event)=>{
      if(event.ctrlKey) return;
      const hasVerticalOverflow=stage.scrollHeight>stage.clientHeight+1;
      const canScrollWithinPage=hasVerticalOverflow
        && ((event.deltaY>0&&stage.scrollTop+stage.clientHeight<stage.scrollHeight-1)
          ||(event.deltaY<0&&stage.scrollTop>0));
      if(canScrollWithinPage){
        lastWheelTime=0;
        return;
      }
      event.preventDefault();
      wheelDelta+=event.deltaY;
      if(Math.abs(wheelDelta)<60) return;
      const now=Date.now();
      if(now-lastWheelTime<450) return;
      lastWheelTime=now;
      const direction=wheelDelta>0?1:-1;
      wheelDelta=0;
      goToPage(pageNumber+direction);
    };
    pointerDown=(event)=>{pointerStart={x:event.clientX,y:event.clientY};};
    pointerUp=(event)=>{
      if(!pointerStart) return;
      const dx=event.clientX-pointerStart.x;
      const dy=event.clientY-pointerStart.y;
      pointerStart=null;
      if(Math.max(Math.abs(dx),Math.abs(dy))<55) return;
      goToPage(pageNumber+(Math.abs(dy)>Math.abs(dx)?(dy<0?1:-1):(dx<0?1:-1)));
    };
    window.addEventListener("keydown",keyHandler);
    stage.addEventListener("wheel",wheelHandler,{passive:false});
    stage.addEventListener("pointerdown",pointerDown);
    stage.addEventListener("pointerup",pointerUp);
    resizeHandler=()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(rerender,150);};
    window.addEventListener("resize",resizeHandler);
    updateControls();
    await renderPage();
  } catch (error) {
    setStatusError(error);
  }
}

function renderNotFound(message="الصفحة غير موجودة") {
  main.innerHTML=`<div class="container" style="padding:5rem 0"><div class="error-state"><strong>${escapeHTML(message)}</strong><p>تأكد من الرابط أو ارجع إلى الرئيسية.</p><a class="button" href="#/">العودة للرئيسية</a></div></div>`;
}

async function route() {
  state.readerCleanup?.();
  state.readerCleanup=null;
  const route=getHashRoute();
  document.body.classList.toggle("v-read",route.name==="read"||route.name==="offline-read");
  const activeView=route.name==="offline-read"?"offline":route.name;
  document.querySelectorAll("[data-view]").forEach((link)=>link.classList.toggle("on",link.dataset.view===activeView));
  if(route.name==="home") renderHome();
  else if(route.name==="catalog") renderCatalog();
  else if(route.name==="offline") await renderOfflineBooks();
  else if(route.name==="book") await renderDetails(route.id);
  else if(route.name==="read") await renderReader(route.id);
  else if(route.name==="offline-read") await renderReader(route.id,true);
  else renderNotFound();
  refreshIcons();
  window.scrollTo({top:0,behavior:"instant"});
}

async function loadCatalogAndRoute() {
  main.innerHTML=`<section class="loading-state" role="status" aria-live="polite"><span class="loading-spinner" aria-hidden="true"></span><strong>جارٍ تجهيز رفوف المكتبة</strong><span>نحمّل فهرس الكتب وبيانات مصدرها.</span></section>`;
  try {
    state.books=await loadBooks();
    await route();
  } catch(error) {
    console.error("Library initialization failed.", error);
    main.innerHTML=`<div class="container" style="padding:3rem 0"><div class="error-state"><strong>تعذّر تحميل المكتبة</strong><p>تعذّر جلب بيانات الكتب ومصدرها. تحقق من الاتصال ثم أعد المحاولة.</p><button class="button" id="retry-catalog" type="button">إعادة المحاولة</button></div></div>`;
    main.querySelector("#retry-catalog")?.addEventListener("click",loadCatalogAndRoute);
  }
}

let updateRegistration=null;
let updateAfterReading=false;
let updateReloadPending=false;
let updateInProgress=false;

function showUpdateNotice(message="يتوفر تحديث جديد للمكتبة.") {
  const notice=document.querySelector("#update-notice");
  if (!notice) return;
  notice.querySelector("span").textContent=message;
  notice.hidden=false;
}

function activateWaitingWorker() {
  const worker=updateRegistration?.waiting;
  if (!worker) return;
  if (document.body.classList.contains("v-read")) {
    updateAfterReading=true;
    showUpdateNotice("سيبدأ التحديث بعد إغلاق قارئ الكتاب.");
    return;
  }
  updateInProgress=true;
  worker.postMessage({ type:"SKIP_WAITING" });
}

function openInstallGuide(kind) {
  const dialog=document.querySelector("#install-dialog");
  const guide=document.querySelector("#install-guide");
  if (!dialog || !guide) return;
  guide.innerHTML=kind==="ios"
    ? `<p>لإضافة المكتبة إلى الشاشة الرئيسية على iPhone أو iPad:</p><ol><li>افتح هذا الموقع في متصفح <strong>Safari</strong>.</li><li>اضغط زر <strong>المشاركة</strong> في شريط Safari.</li><li>اختر <strong>إضافة إلى الشاشة الرئيسية</strong> ثم اضغط «إضافة».</li></ol><p>قد لا يظهر خيار الإضافة في متصفحات iOS الأخرى.</p>`
    : `<p>لإضافة المكتبة إلى جهازك:</p><ol><li>افتح قائمة المتصفح.</li><li>اختر <strong>تثبيت التطبيق</strong> أو <strong>إضافة إلى الشاشة الرئيسية</strong>.</li><li>أكد الإضافة في النافذة التي تظهر.</li></ol>`;
  if (!dialog.open) dialog.showModal();
}

async function init() {
  let installPrompt=null;
  window.addEventListener("beforeinstallprompt",(event)=>{
    event.preventDefault();
    installPrompt=event;
    if (!isStandaloneMode(window)) {
      document.querySelectorAll("[data-install-button]").forEach((button)=>{button.hidden=false;});
    }
  });
  await loadCatalogAndRoute();

  const savedTheme=readLocalPreference("theme");
  if(savedTheme==="dark"||savedTheme==="light") document.documentElement.dataset.theme=savedTheme;
  const themeToggles=document.querySelectorAll("[data-theme-toggle]");
  const header=document.querySelector("#top");
  const isDarkTheme=()=>document.documentElement.dataset.theme==="dark";
  const installButtons=document.querySelectorAll("[data-install-button]");
  const standaloneQuery=window.matchMedia("(display-mode: standalone)");
  const hideInstallButtons=()=>installButtons.forEach((button)=>{button.hidden=true;});
  const showInstallButtons=()=> {
    if (!isStandaloneMode(window)) installButtons.forEach((button)=>{button.hidden=false;});
  };
  const showInstallDialog=()=>openInstallGuide(supportsIOSInstallGuide(window)?"ios":"android");
  const updateThemeLabel=()=>{
    const dark=isDarkTheme();
    const label=dark?"التبديل إلى الوضع النهاري":"التبديل إلى الوضع الليلي";
    themeToggles.forEach((button)=>{
      button.innerHTML=`<i data-lucide="${dark?"sun":"moon"}" aria-hidden="true"></i>`;
      button.setAttribute("aria-label",label);
      button.title=label;
    });
    refreshIcons();
  };
  updateThemeLabel();
  header?.addEventListener("click",async(event)=>{
    const target=event.target instanceof Element?event.target:null;
    if(!target) return;
    if(target.closest("[data-theme-toggle]")){
      const dark=isDarkTheme();
      document.documentElement.dataset.theme=dark?"light":"dark";
      writeLocalPreference("theme",dark?"light":"dark");
      updateThemeLabel();
      return;
    }
    if(!target.closest("[data-install-button]")) return;
    if(isStandaloneMode(window)){hideInstallButtons();return;}
    if(installPrompt){
      installPrompt.prompt();
      const choice=await installPrompt.userChoice;
      if(choice?.outcome==="accepted") hideInstallButtons();
      installPrompt=null;
      return;
    }
    if(supportsIOSInstallGuide(window)||/Android/i.test(navigator.userAgent)) showInstallDialog();
  });
  document.querySelector("#close-install-dialog")?.addEventListener("click",()=>document.querySelector("#install-dialog")?.close());
  window.addEventListener("appinstalled",()=>{
    installPrompt=null;
    hideInstallButtons();
    toast("تم تثبيت مكتبة رواد العلم.");
  });
  if (isStandaloneMode(window)) hideInstallButtons();
  else if (supportsIOSInstallGuide(window)||/Android/i.test(navigator.userAgent)) showInstallButtons();
  const standaloneChange=()=>isStandaloneMode(window)?hideInstallButtons():null;
  standaloneQuery.addEventListener?.("change",standaloneChange);

  document.querySelector("#apply-update")?.addEventListener("click",activateWaitingWorker);
  document.querySelector("#dismiss-update")?.addEventListener("click",()=>{
    document.querySelector("#update-notice").hidden=true;
  });
  if("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("controllerchange",()=>{
      if (!updateInProgress) return;
      if (document.body.classList.contains("v-read")) {
        updateInProgress=false;
        updateReloadPending=true;
        showUpdateNotice("التحديث جاهز؛ ستُعاد الصفحة بعد إغلاق قارئ الكتاب.");
        return;
      }
      location.reload();
    });
    try {
      updateRegistration=await navigator.serviceWorker.register(
        new URL("../sw.js",import.meta.url),
        { scope:new URL("../",import.meta.url).pathname }
      );
      const observeWaitingWorker=()=>{
        if (updateRegistration.waiting && navigator.serviceWorker.controller) showUpdateNotice();
      };
      observeWaitingWorker();
      updateRegistration.addEventListener("updatefound",()=>{
        const installing=updateRegistration.installing;
        installing?.addEventListener("statechange",()=>{
          if (installing.state==="installed" && navigator.serviceWorker.controller) observeWaitingWorker();
        });
      });
      await updateRegistration.update();
      observeWaitingWorker();
    } catch(error) {
      console.error("تعذر تسجيل Service Worker أو التحقق من تحديثه.",error);
    }
  }
}

window.addEventListener("hashchange",async()=>{
  await route();
  if (updateReloadPending && !["read","offline-read"].includes(getHashRoute().name)) {
    updateReloadPending=false;
    location.reload();
    return;
  }
  if (updateAfterReading && !["read","offline-read"].includes(getHashRoute().name)) {
    updateAfterReading=false;
    activateWaitingWorker();
  }
});
init();
