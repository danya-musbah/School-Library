import { Reader } from "./reader.js";

const $ = (selector, root = document) => root.querySelector(selector);
const gradeNames = ["الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع", "الثامن", "التاسع"];
const stageNames = { primary: "المرحلة الابتدائية", preparatory: "المرحلة الإعدادية", unclassified: "غير مصنّف" };
const semesterNames = { first: "الفصل الأول", second: "الفصل الثاني", both: "الفصلان", none: "غير محدد", unknown: "غير معروف" };
const typeNames = { "student-book": "كتاب تلميذ", workbook: "كراسة تدريبات", "activity-book": "كراسة أنشطة", "teacher-guide": "دليل معلم", "handwriting-book": "كراسة خط", supplementary: "مادة مساندة", unknown: "النوع غير محدد" };
const normalize = (value) => String(value ?? "").normalize("NFD").replace(/[\u064B-\u065F\u0670\u0640]/g, "").replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ").toLocaleLowerCase("ar");
const formatNumber = (value, options) => new Intl.NumberFormat("en-US", options).format(value);
const baseURL = new URL("../../", import.meta.url);
const assetURL = (path) => new URL(path.split("/").map(encodeURIComponent).join("/"), baseURL).href;
const driveFileURL = (fileId, action) => {
  if (!/^[A-Za-z0-9_-]+$/.test(fileId)) throw new Error("معرّف ملف Google Drive غير صالح.");
  return `https://drive.google.com/file/d/${fileId}/${action}`;
};
const driveDownloadURL = (fileId) => {
  if (!/^[A-Za-z0-9_-]+$/.test(fileId)) throw new Error("معرّف ملف Google Drive غير صالح.");
  return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
};
const state = { books: [], stage: "", grade: "", query: "", reader: null, toastTimer: 0 };
const readerDialog = $("#reader-dialog");
const controls = $("#filters");
const toast = (message) => { const el = $("#toast"); el.textContent = message; el.classList.add("show"); clearTimeout(state.toastTimer); state.toastTimer = setTimeout(() => el.classList.remove("show"), 2800); };
const available = (book) => [book.title, book.subject, book.grade ? `الصف ${gradeNames[book.grade - 1]}` : "", book.semester && semesterNames[book.semester], book.type && typeNames[book.type], book.edition, book.year, ...(book.keywords || [])].filter(Boolean).join(" ");
const canOpenBook = (book) => book.fileStatus === "available" && ["drive", "local"].includes(book.fileSource) && (book.fileSource !== "drive" || Boolean(book.driveFileId));
const fileStatusMessage = (book) => {
  if (book.fileStatus === "requires-login") return "ملف Drive يتطلب إتاحة عامة (أي شخص لديه الرابط — مشاهد).";
  if (book.fileStatus === "invalid") return "الملف الموجود لا يحتوي على ملف PDF صالح.";
  if (book.fileStatus === "missing") return "ملف PDF غير موجود في النشر.";
  return "لم يتم التحقق من إتاحة ملف PDF بعد.";
};

function renderGrades() {
  const counts = Array.from({ length: 9 }, (_, i) => state.books.filter((book) => book.grade === i + 1).length);
  $("#grade-list").innerHTML = counts.map((count, i) => `<button class="grade-chip" type="button" data-grade="${i + 1}" aria-pressed="${state.grade === String(i + 1)}"><strong>الصف ${gradeNames[i]}</strong><small>${count} كتاب</small></button>`).join("");
  const gradeSelect = controls.elements.grade;
  gradeSelect.innerHTML = `<option value="">كل الصفوف</option>${gradeNames.map((name, i) => `<option value="${i + 1}">الصف ${name}</option>`).join("")}`;
  const subjects = [...new Set(state.books.map((book) => book.subject).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ar"));
  controls.elements.subject.innerHTML = `<option value="">كل المواد</option>${subjects.map((subject) => `<option value="${escapeHTML(subject)}">${escapeHTML(subject)}</option>`).join("")}`;
}

function escapeHTML(value) { return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]); }

function matchingBooks() {
  const data = new FormData(controls);
  const q = normalize(state.query);
  return state.books.filter((book) => {
    for (const key of ["stage", "grade", "subject", "semester", "type"]) {
      const value = data.get(key);
      if (value && String(book[key] ?? "") !== value) return false;
    }
    return !q || normalize(available(book)).includes(q);
  }).sort((a, b) => {
    const sort = data.get("sort");
    if (sort === "title") return a.title.localeCompare(b.title, "ar");
    if (sort === "subject") return (a.subject || "ي").localeCompare(b.subject || "ي", "ar") || a.title.localeCompare(b.title, "ar");
    return (a.grade ?? 10) - (b.grade ?? 10) || (a.subject || "").localeCompare(b.subject || "", "ar") || a.title.localeCompare(b.title, "ar");
  });
}

function renderBooks() {
  const selectedGrade = controls.elements.grade.value || "";
  $("#grade-list").querySelectorAll("[data-grade]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.grade === selectedGrade));
  });
  const books = matchingBooks();
  $("#result-count").textContent = `${formatNumber(books.length)} من ${formatNumber(state.books.length)} كتاب`;
  const active = [];
  const data = new FormData(controls);
  if (state.query) active.push(`البحث: ${state.query}`);
  if (data.get("stage")) active.push(stageNames[data.get("stage")]);
  if (data.get("grade")) active.push(`الصف ${gradeNames[Number(data.get("grade")) - 1]}`);
  ["subject", "semester", "type"].forEach((key) => {
    const value = controls.elements[key].value;
    if (value) active.push(key === "subject" ? value : key === "semester" ? semesterNames[value] : typeNames[value]);
  });
  $("#active-filters").textContent = active.length ? `التصفية النشطة: ${active.join(" · ")}` : "";
  if (!books.length) {
    $("#book-shelves").innerHTML = `<div class="empty-state"><strong>لم نعثر على كتب مطابقة.</strong><br>جرّب تغيير كلمات البحث أو مسح التصفية.</div>`;
    return;
  }
  $("#book-shelves").innerHTML = books.map((book) => bookCard(book)).join("") + '<div class="shelf" aria-hidden="true"></div>';
  $("#book-shelves").querySelectorAll(".book-cover img").forEach((img) => {
    img.addEventListener("error", () => { img.remove(); }, { once: true });
  });
}

function bookCard(book) {
  const size = book.size ? `${formatNumber(book.size / (1024 * 1024), { maximumFractionDigits: 1 })} ميجابايت` : "";
  const details = [book.grade ? `الصف ${gradeNames[book.grade - 1]}` : "صف غير محدد", book.subject || "مادة غير محددة", book.semester && book.semester !== "none" ? semesterNames[book.semester] : "", size].filter(Boolean);
  const cover = book.cover ? `<img loading="lazy" decoding="async" src="${assetURL(book.cover)}" alt="غلاف ${escapeHTML(book.title)}">` : `<span class="cover-fallback">${escapeHTML(book.subject || "كتاب مدرسي")}</span>`;
  const coverControl = `<button class="book-cover" type="button" data-details="${escapeHTML(book.id)}" aria-label="عرض تفاصيل ${escapeHTML(book.title)}">${cover}</button>`;
  const fileAction = canOpenBook(book)
    ? book.fileSource === "drive"
      ? `<a href="${driveDownloadURL(book.driveFileId)}" target="_blank" rel="noopener noreferrer">تحميل PDF</a>`
      : `<a href="${assetURL(book.pdf)}" download="${escapeHTML(book.filename || book.title + ".pdf")}">تحميل PDF</a>`
    : `<span class="file-status" role="status">${escapeHTML(fileStatusMessage(book))}</span>`;
  const readAction = canOpenBook(book) ? `<button type="button" data-open="${escapeHTML(book.id)}">اقرأ</button>` : "";
  return `<article class="book-card">${coverControl}<div class="book-meta"><h3>${escapeHTML(book.title)}</h3><p>${details.map(escapeHTML).join(" · ")}</p><div class="book-actions">${readAction}${fileAction}<button type="button" data-share="${escapeHTML(book.id)}">مشاركة</button></div></div></article>`;
}

async function shareBook(book) {
  const url = new URL(`#/book/${encodeURIComponent(book.id)}`, location.href).href;
  const copyFallback = async () => {
    const text = `${book.title}\n${url}`;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.append(textarea);
      textarea.select();
      document.execCommand("copy");
      textarea.remove();
    }
  };
  try {
    if (navigator.share) await navigator.share({ title: book.title, text: book.title, url });
    else { await copyFallback(); toast("تم نسخ عنوان الكتاب ورابطه."); }
  } catch (error) {
    if (error?.name === "AbortError") return;
    try { await copyFallback(); toast("تم نسخ عنوان الكتاب ورابطه."); }
    catch { toast("تعذّرت المشاركة أو النسخ في هذا المتصفح."); }
  }
}

function openDetails(book) {
  const dialog = $("#book-details-dialog");
  $("#book-details-title").textContent = book.title;
  $("#details-type").textContent = book.type ? typeNames[book.type] || typeNames.unknown : "كتاب مدرسي";
  $("#details-cover").innerHTML = book.cover
    ? `<img src="${assetURL(book.cover)}" alt="غلاف ${escapeHTML(book.title)}">`
    : `<span class="cover-fallback">${escapeHTML(book.subject || "كتاب مدرسي")}</span>`;
  const meta = [
    ["المرحلة", book.stage ? stageNames[book.stage] : "غير مصنّف"],
    ["الصف", book.grade ? `الصف ${gradeNames[book.grade - 1]}` : "غير محدد"],
    ["المادة", book.subject || "غير محددة"],
    ["الفصل", book.semester && semesterNames[book.semester] ? semesterNames[book.semester] : "غير محدد"],
    ["الجزء", book.part ? formatNumber(book.part) : "غير محدد"],
    ["الحجم", book.size ? `${formatNumber(book.size / (1024 * 1024), { maximumFractionDigits: 1 })} ميجابايت` : "غير محدد"],
  ];
  $("#details-meta").innerHTML = meta.map(([label, value]) => `<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd></div>`).join("");
  $("#details-status").textContent = canOpenBook(book) ? "الملف متاح للقراءة أو التنزيل." : fileStatusMessage(book);
  const readButton = $("#details-read");
  const download = $("#details-download");
  readButton.hidden = !canOpenBook(book);
  readButton.onclick = () => {
    dialog.close();
    openBook(book);
  };
  if (canOpenBook(book)) {
    download.hidden = false;
    if (book.fileSource === "drive") {
      download.href = driveDownloadURL(book.driveFileId);
      download.removeAttribute("download");
      download.target = "_blank";
      download.rel = "noopener noreferrer";
    } else {
      download.href = assetURL(book.pdf);
      download.download = book.filename || `${book.title}.pdf`;
      download.removeAttribute("target");
      download.removeAttribute("rel");
    }
  } else {
    download.hidden = true;
  }
  $("#details-share").onclick = () => shareBook(book);
  if (!location.hash.endsWith("/details")) location.hash = `/book/${encodeURIComponent(book.id)}/details`;
  if (!dialog.open) dialog.showModal();
}

function openBook(book, page = 1) {
  if (!canOpenBook(book)) { toast(fileStatusMessage(book)); return; }
  state.reader?.destroy();
  $("#reader-title").textContent = book.title;
  const driveBacked = book.fileSource === "drive";
  const pdfUrl = driveBacked ? driveFileURL(book.driveFileId, "preview") : assetURL(book.pdf);
  const openLink = $("#download-book");
  openLink.href = driveBacked ? driveDownloadURL(book.driveFileId) : pdfUrl;
  openLink.textContent = "تحميل PDF";
  if (driveBacked) {
    openLink.removeAttribute("download");
    openLink.target = "_blank";
    openLink.rel = "noopener noreferrer";
  } else {
    openLink.download = book.filename || `${book.title}.pdf`;
    openLink.removeAttribute("target");
    openLink.removeAttribute("rel");
  }
  $("#reader-toolbar").hidden = driveBacked;
  $("#reader-note").textContent = driveBacked
    ? "تُعرض المعاينة من Google Drive. إذا طُلب تسجيل الدخول، فتأكد من مشاركة الملف مع أي شخص لديه الرابط بصفة مشاهد."
    : "قد يعرض قارئ PDF المدمج بعض عناصر التحكم وفقًا للمتصفح. وضع الكتاب يحتاج اتصالًا بمكتبة PDF.js المثبتة على الموقع.";
  state.reader = new Reader({ pdfUrl, page, externalPreview: driveBacked, onStatus: (message) => { $("#reader-status").textContent = message; }, onPage: (value, total) => { $("#reader-page").value = String(value); $("#reader-total").textContent = total ? `/ ${total}` : ""; } });
  state.reader.mount();
  updateOfflineButton(book);
  $("#reader-page").value = String(page);
  $("#reader-page").onchange = () => state.reader.goTo(Number($("#reader-page").value));
  $("#reader-prev").onclick = () => state.reader.turn(-1);
  $("#reader-next").onclick = () => state.reader.turn(1);
  $("#reader-mode").onclick = () => state.reader.toggleMode();
  $("#reader-zoom-out").onclick = () => state.reader.zoomBy(-0.15);
  $("#reader-zoom-in").onclick = () => state.reader.zoomBy(0.15);
  $("#reader-fullscreen").onclick = async () => { try { await $("#reader-stage").requestFullscreen(); } catch { toast("ملء الشاشة غير متاح."); } };
  $("#share-book").onclick = () => shareBook(book);
  $("#offline-book").onclick = () => toggleOffline(book);
  const hashPage = !driveBacked && page > 1 ? `?page=${page}` : "";
  location.hash = `/book/${encodeURIComponent(book.id)}${hashPage}`;
  readerDialog.showModal();
}

async function updateOfflineButton(book) {
  const button = $("#offline-book");
  if (book.fileSource === "drive") {
    button.textContent = "غير متاح دون اتصال لملفات Drive";
    button.disabled = true;
    return;
  }
  if (!("caches" in window)) {
    button.textContent = "التخزين دون اتصال غير مدعوم";
    button.disabled = true;
    return;
  }
  button.disabled = true;
  button.textContent = "جارٍ التحقق من التخزين…";
  try {
    const cache = await caches.open("school-library-books-v1");
    const saved = await cache.match(assetURL(book.pdf));
    button.textContent = saved ? "إزالة من التخزين دون اتصال" : "إتاحة للقراءة دون إنترنت";
  } catch (error) {
    button.textContent = "إتاحة للقراءة دون إنترنت";
    toast(error.message || "تعذر التحقق من التخزين المحلي.");
  } finally { button.disabled = false; }
}

async function toggleOffline(book) {
  if (book.fileSource === "drive") { toast("لا يتاح التخزين دون اتصال لملفات Google Drive."); return; }
  if (!("caches" in window)) { toast("التخزين دون اتصال غير مدعوم في هذا المتصفح."); return; }
  const key = "school-library-books-v1";
  const url = assetURL(book.pdf);
  const button = $("#offline-book");
  button.disabled = true;
  try {
    const cache = await caches.open(key);
    if (await cache.match(url)) {
      await cache.delete(url);
      button.textContent = "إتاحة للقراءة دون إنترنت";
      toast("أزيل الكتاب من التخزين دون اتصال.");
    } else {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`تعذر تنزيل الملف (${response.status}).`);
      await cache.put(url, response);
      button.textContent = "إزالة من التخزين دون اتصال";
      toast("أصبح الكتاب متاحًا دون اتصال على هذا الجهاز.");
    }
  } catch (error) { toast(error.message || "تعذر حفظ الكتاب. تحقق من مساحة التخزين والاتصال."); }
  finally { button.disabled = false; }
}

async function runFullTextSearch(query) {
  const output = $("#fulltext-results");
  const needle = normalize(query);
  if (!needle) { output.textContent = "اكتب كلمة للبحث في محتوى الكتب."; return; }
  output.textContent = "جارٍ البحث في الفهرس المحلي…";
  try {
    const terms = [...new Set(needle.split(" "))];
    const manifestResponse = await fetch(new URL("data/search/manifest.json", baseURL));
    if (!manifestResponse.ok) throw new Error("الفهرس النصي غير منشأ بعد. شغّل npm run extract-text ثم npm run build-search.");
    const manifest = await manifestResponse.json();
    const buckets = [...new Set(terms.map((term) => term[0]))];
    const shards = await Promise.all(buckets.map(async (letter) => {
      const file = manifest[letter];
      if (!file) return {};
      const response = await fetch(new URL(`data/search/${file}`, baseURL));
      if (!response.ok) throw new Error(`تعذر تحميل جزء الفهرس ${letter}.`);
      return response.json();
    }));
    const postings = Object.assign({}, ...shards);
    const termResults = terms.map((term) => postings[term] || []);
    let candidates = termResults[0] || [];
    for (const next of termResults.slice(1)) {
      const keys = new Set(next.map((record) => `${record.id}:${record.page}`));
      candidates = candidates.filter((record) => keys.has(`${record.id}:${record.page}`));
    }
    const bookIds = [...new Set(candidates.map((record) => record.id))];
    const documents = new Map(await Promise.all(bookIds.map(async (id) => {
      const response = await fetch(new URL(`data/extracted/${encodeURIComponent(id)}.json`, baseURL));
      if (!response.ok) throw new Error(`تعذر تحميل نص الكتاب ${id}.`);
      return [id, await response.json()];
    })));
    const hits = candidates.map((record) => {
      const document = documents.get(record.id);
      const page = document?.pages.find((item) => item.page === record.page);
      return { book: state.books.find((candidate) => candidate.id === record.id), page: record.page, text: page?.text || "" };
    }).filter((hit) => hit.book && terms.every((term) => normalize(hit.text).includes(term)));
    output.innerHTML = hits.length ? hits.slice(0, 30).map(({ book, page, text }) => `<article class="fulltext-result"><strong>${escapeHTML(book.title)} — صفحة ${formatNumber(page)}</strong><p>${escapeHTML(text.slice(0, 260))}</p><button type="button" data-open-page="${book.id}" data-page="${formatNumber(page)}">افتح عند هذه الصفحة</button></article>`).join("") : '<div class="empty-state">لا توجد نتائج في النص المفهرس. قد تكون بعض الكتب مصوّرة ولا تحتوي على نص قابل للاستخراج.</div>';
  } catch (error) { output.innerHTML = `<div class="empty-state">${escapeHTML(error.message)}</div>`; }
}

function routeFromHash() {
  const detailsMatch = location.hash.match(/^#\/book\/([^/]+)\/details$/);
  if (detailsMatch) {
    const id = decodeURIComponent(detailsMatch[1]);
    const book = state.books.find((item) => item.id === id);
    if (book) openDetails(book);
    return;
  }
  const match = location.hash.match(/^#\/book\/([^?]+)(?:\?page=(\d+))?$/);
  if (!match) { if (readerDialog.open) readerDialog.close(); return; }
  const id = decodeURIComponent(match[1]);
  const book = state.books.find((item) => item.id === id);
  if (book && !readerDialog.open) {
    if (canOpenBook(book)) openBook(book, Number(match[2]) || 1);
    else { toast(fileStatusMessage(book)); history.replaceState(null, "", `${location.pathname}${location.search}#library`); }
  }
}

async function init() {
  $("#year").textContent = String(new Date().getFullYear());
  try {
    const response = await fetch(new URL("data/library.json", baseURL));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    state.books = Array.isArray(data.books) ? data.books : [];
  } catch (error) {
    $("#book-shelves").innerHTML = `<div class="empty-state">تعذّر تحميل فهرس الكتب. ${escapeHTML(error.message)}</div>`;
    return;
  }
  renderGrades();
  renderBooks();
  controls.addEventListener("change", renderBooks);
  controls.addEventListener("reset", () => { state.stage = ""; state.grade = ""; state.query = ""; $("#search-input").value = ""; setTimeout(() => { renderGrades(); renderBooks(); }, 0); });
  $("#grade-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-grade]");
    if (!button) return;
    state.grade = state.grade === button.dataset.grade ? "" : button.dataset.grade;
    controls.elements.grade.value = state.grade;
    renderGrades(); renderBooks();
    $("#library").scrollIntoView({ behavior: "smooth" });
  });
  document.querySelectorAll("[data-stage-link]").forEach((link) => link.addEventListener("click", () => {
    state.stage = link.dataset.stageLink;
    controls.elements.stage.value = state.stage;
    renderGrades(); renderBooks();
  }));
  $("#search-form").addEventListener("submit", (event) => { event.preventDefault(); state.query = $("#search-input").value.trim(); renderBooks(); $("#library").scrollIntoView({ behavior: "smooth" }); });
  $("#fulltext-form").addEventListener("submit", (event) => { event.preventDefault(); runFullTextSearch($("#fulltext-input").value); });
  $("#book-shelves").addEventListener("click", (event) => {
    const open = event.target.closest("[data-open]");
    const share = event.target.closest("[data-share]");
    const details = event.target.closest("[data-details]");
    if (details) { const book = state.books.find((item) => item.id === details.dataset.details); if (book) openDetails(book); }
    if (open) { const book = state.books.find((item) => item.id === open.dataset.open); if (book) openBook(book); }
    if (share) { const book = state.books.find((item) => item.id === share.dataset.share); if (book) shareBook(book); }
  });
  $("#fulltext-results").addEventListener("click", (event) => {
    const button = event.target.closest("[data-open-page]");
    const book = button && state.books.find((item) => item.id === button.dataset.openPage);
    if (book) {
      if (canOpenBook(book)) openBook(book, Number(button.dataset.page) || 1);
      else toast(fileStatusMessage(book));
    }
  });
  $("#close-book-details").addEventListener("click", () => $("#book-details-dialog").close());
  $("#book-details-dialog").addEventListener("close", () => {
    if (location.hash.endsWith("/details")) history.replaceState(null, "", `${location.pathname}${location.search}#library`);
  });
  $("#close-reader").addEventListener("click", () => readerDialog.close());
  readerDialog.addEventListener("close", () => { state.reader?.destroy(); state.reader = null; if (location.hash.startsWith("#/book/")) history.replaceState(null, "", `${location.pathname}${location.search}#library`); });
  readerDialog.addEventListener("keydown", (event) => {
    if (state.reader?.mode !== "flip" || event.target.matches("input, textarea, select, button, a")) return;
    const directions = { ArrowLeft: 1, ArrowRight: -1, PageDown: 1, PageUp: -1 };
    if (directions[event.key]) { event.preventDefault(); state.reader.turn(directions[event.key]); }
    if (event.key === "Home") { event.preventDefault(); state.reader.goTo(1); }
    if (event.key === "End" && state.reader.pdf) { event.preventDefault(); state.reader.goTo(state.reader.pdf.numPages); }
  });
  const menuButton = $(".menu-toggle");
  menuButton.addEventListener("click", () => { const nav = $("#primary-nav"); const open = nav.classList.toggle("open"); menuButton.setAttribute("aria-expanded", String(open)); });
  $("#primary-nav").addEventListener("click", (event) => { if (event.target.closest("a")) { $("#primary-nav").classList.remove("open"); menuButton.setAttribute("aria-expanded", "false"); } });
  window.addEventListener("hashchange", routeFromHash);
  if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register(new URL("sw.js", baseURL)).catch((error) => console.warn("Service worker registration failed:", error));
  routeFromHash();
}

init();
