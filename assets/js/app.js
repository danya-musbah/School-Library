import { Reader } from "./reader.js";

const $ = (selector, root = document) => root.querySelector(selector);
const gradeNames = ["الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع", "الثامن", "التاسع"];
const stageNames = { primary: "المرحلة الابتدائية", preparatory: "المرحلة الإعدادية", unclassified: "غير مصنّف" };
const semesterNames = { first: "الفصل الأول", second: "الفصل الثاني", both: "الفصلان", none: "غير محدد", unknown: "غير معروف" };
const typeNames = { "student-book": "كتاب تلميذ", workbook: "كراسة تدريبات", "activity-book": "كراسة أنشطة", "teacher-guide": "دليل معلم", "handwriting-book": "كراسة خط", supplementary: "مادة مساندة", unknown: "النوع غير محدد" };
const baseURL = new URL("../../", import.meta.url);
const assetURL = (path) => new URL(path.split("/").map(encodeURIComponent).join("/"), baseURL).href;
const formatNumber = (value, options) => {
  if (options) return new Intl.NumberFormat("en-US", options).format(value);
  if (typeof value === "number" && Number.isInteger(value)) return String(value);
  return new Intl.NumberFormat("en-US", { useGrouping: false }).format(value);
};
const normalize = (value) => String(value ?? "").normalize("NFD").replace(/[\u064B-\u065F\u0670\u0640]/g, "").replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ").toLocaleLowerCase("ar");
const state = {
  books: [],
  query: "",
  reader: null,
  toastTimer: 0,
  libraryTab: "all",
  viewMode: "grid",
  visibleCount: 24,
};
const controls = $("#filters");
const readerDialog = $("#reader-dialog");
const detailsDialog = $("#book-details-dialog");

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function readLocalList(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function writeLocalList(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

function favoriteIds() { return readLocalList("lib-favorites"); }

function recentBooks() {
  return readLocalList("lib-recent")
    .map((id) => state.books.find((book) => book.id === id))
    .filter(Boolean);
}

function trackRecent(book) {
  const recent = [book.id, ...readLocalList("lib-recent").filter((id) => id !== book.id)].slice(0, 12);
  writeLocalList("lib-recent", recent);
}

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
}

function canOpenBook(book) {
  if (book.fileSource === "drive") {
    return book.fileStatus === "available" && Boolean(driveFileURLCandidate(book.driveFileId));
  }
  return book.fileStatus === "available" && book.fileSource === "local" && Boolean(book.pdf);
}

function driveFileURLCandidate(fileId) {
  return typeof fileId === "string" && /^[A-Za-z0-9_-]+$/.test(fileId) ? fileId : "";
}

function fileStatusMessage(book) {
  if (book.fileStatus === "requires-login") return "ملف Drive يتطلب إتاحة عامة بالمشاهدة.";
  if (book.fileStatus === "invalid") return "الملف الموجود لا يحتوي على ملف PDF صالح.";
  if (book.fileStatus === "missing") return "ملف PDF غير موجود في النشر.";
  return "لم يتم التحقق من إتاحة ملف PDF بعد.";
}

function driveFileURL(fileId, action) {
  if (!/^[A-Za-z0-9_-]+$/.test(fileId)) throw new Error("معرّف ملف Google Drive غير صالح.");
  return `https://drive.google.com/file/d/${fileId}/${action}`;
}

function driveDownloadURL(fileId) {
  if (!/^[A-Za-z0-9_-]+$/.test(fileId)) throw new Error("معرّف ملف Google Drive غير صالح.");
  return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
}

function availableText(book) {
  return [book.title, book.subject, book.grade ? `الصف ${gradeNames[book.grade - 1]}` : "", book.semester && semesterNames[book.semester], book.type && typeNames[book.type], book.edition, book.year, ...(book.keywords || [])].filter(Boolean).join(" ");
}

function renderFilterOptions() {
  const gradeSelect = controls.elements.grade;
  gradeSelect.innerHTML = `<option value="">كل الصفوف</option>${gradeNames.map((name, i) => `<option value="${i + 1}">الصف ${name}</option>`).join("")}`;
  const subjects = [...new Set(state.books.map((book) => book.subject).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ar"));
  controls.elements.subject.innerHTML = `<option value="">كل المواد</option>${subjects.map((subject) => `<option value="${escapeHTML(subject)}">${escapeHTML(subject)}</option>`).join("")}`;
}

function matchingBooks() {
  const data = new FormData(controls);
  const query = normalize(state.query);
  let books = state.books.filter((book) => {
    for (const key of ["stage", "grade", "subject", "semester", "type"]) {
      const value = data.get(key);
      if (value && String(book[key] ?? "") !== value) return false;
    }
    return !query || normalize(availableText(book)).includes(query);
  });
  if (state.libraryTab === "favorites") {
    const favorites = new Set(favoriteIds());
    books = books.filter((book) => favorites.has(book.id));
  }
  if (state.libraryTab === "recent") books = recentBooks().filter((book) => books.includes(book));
  return books.sort((a, b) => {
    const sort = data.get("sort");
    if (sort === "title") return a.title.localeCompare(b.title, "ar");
    if (sort === "subject") return (a.subject || "ي").localeCompare(b.subject || "ي", "ar") || a.title.localeCompare(b.title, "ar");
    return (a.grade ?? 10) - (b.grade ?? 10) || (a.subject || "").localeCompare(b.subject || "", "ar") || a.title.localeCompare(b.title, "ar");
  });
}

function renderShelf(container, title, books) {
  const shelf = document.createElement("div");
  shelf.className = "shelf";
  shelf.innerHTML = `
    <div class="shead">
      <h3>${escapeHTML(title)}<span>${formatNumber(books.length)} كتاب</span></h3>
      <div class="nav"><button type="button" aria-label="السابق">›</button><button type="button" aria-label="التالي">‹</button></div>
    </div>
    <div class="row"></div><div class="board"></div>`;
  const row = shelf.querySelector(".row");
  books.forEach((book, index) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "book";
    card.style.setProperty("--i", index);
    card.dataset.details = book.id;
    card.title = book.title;
    card.setAttribute("aria-label", `${book.title}، عرض تفاصيل الكتاب`);
    const cover = book.cover
      ? `<span class="cv"><img loading="lazy" decoding="async" src="${assetURL(book.cover)}" alt="غلاف ${escapeHTML(book.title)}"></span>`
      : `<span class="cv"><span class="cv-fallback">${escapeHTML(book.subject || "كتاب مدرسي")}</span></span>`;
    card.innerHTML = cover;
    card.insertAdjacentHTML("beforeend", `<span class="list-title">${escapeHTML(book.title)}</span>`);
    row.append(card);
  });
  const buttons = shelf.querySelectorAll(".nav button");
  buttons[0].onclick = () => row.scrollBy({ left: row.clientWidth * .7, behavior: "smooth" });
  buttons[1].onclick = () => row.scrollBy({ left: -row.clientWidth * .7, behavior: "smooth" });
  container.append(shelf);
  return shelf;
}

function renderShelves() {
  const matched = matchingBooks();
  const books = matched;
  $("#result-count").textContent = `${formatNumber(matched.length)} من ${formatNumber(state.books.length)} كتاب`;
  $("#load-more").hidden = books.length >= matched.length;
  $("#load-more").textContent = `عرض المزيد (${formatNumber(matched.length - books.length)})`;
  const active = [];
  const data = new FormData(controls);
  if (state.query) active.push(`البحث: ${state.query}`);
  if (data.get("stage")) active.push(stageNames[data.get("stage")]);
  if (data.get("grade")) active.push(`الصف ${gradeNames[Number(data.get("grade")) - 1]}`);
  ["subject", "semester", "type"].forEach((key) => {
    const value = data.get(key);
    if (value) active.push(key === "subject" ? value : key === "semester" ? semesterNames[value] : typeNames[value]);
  });
  $("#active-filters").textContent = active.length ? `التصفية النشطة: ${active.join(" · ")}` : "";

  const caseEl = $("#case");
  caseEl.innerHTML = "";
  if (!books.length) {
    caseEl.innerHTML = `<div class="empty-state"><strong>لم نعثر على كتب مطابقة.</strong><br>جرّب تغيير كلمات البحث أو مسح التصفية.</div>`;
  } else {
    const groups = new Map();
    for (let grade = 1; grade <= 9; grade++) {
      groups.set(grade, books.filter((book) => book.grade === grade));
    }
    groups.set("unclassified", books.filter((book) => !book.grade));
    [...groups.entries()].forEach(([grade, items]) => {
      if (grade !== "unclassified" || items.length) {
        const title = grade === "unclassified" ? "الصف غير مصنف" : `الصف ${gradeNames[Number(grade) - 1]}`;
        renderShelf(caseEl, title, items);
      }
    });
  }
  once(".shelf", "in", .25);
}

async function shareBook(book) {
  const url = new URL(`#/book/${encodeURIComponent(book.id)}/details`, location.href).href;
  const copyFallback = async () => {
    const text = `${book.title}\n${url}`;
    try { await navigator.clipboard.writeText(text); }
    catch {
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

function openDetails(book, navigate = true) {
  if (navigate) {
    location.hash = `/book/${encodeURIComponent(book.id)}/details`;
    return;
  }
  trackRecent(book);
  $("#book-details-title").textContent = book.title;
  $("#book-details-title-page").textContent = book.title;
  $("#details-type").textContent = book.type ? typeNames[book.type] || typeNames.unknown : "كتاب مدرسي";
  $("#details-type-page").textContent = book.type ? typeNames[book.type] || typeNames.unknown : "كتاب مدرسي";
  $("#details-cover").innerHTML = book.cover
    ? `<img src="${assetURL(book.cover)}" alt="غلاف ${escapeHTML(book.title)}">`
    : `<span class="cv-fallback">${escapeHTML(book.subject || "كتاب مدرسي")}</span>`;
  $("#details-cover-page").innerHTML = book.cover
    ? `<img src="${assetURL(book.cover)}" alt="غلاف ${escapeHTML(book.title)}">`
    : `<span class="cv-fallback">${escapeHTML(book.subject || "كتاب مدرسي")}</span>`;
  const meta = [
    ["المرحلة", book.stage ? stageNames[book.stage] : "غير مصنّف"],
    ["الصف", book.grade ? `الصف ${gradeNames[book.grade - 1]}` : "غير محدد"],
    ["المادة", book.subject || "غير محددة"],
    ["الفصل", book.semester && semesterNames[book.semester] ? semesterNames[book.semester] : "غير محدد"],
    ["الجزء", book.part ? formatNumber(book.part) : "غير محدد"],
    ["الحجم", book.size ? `${formatNumber(book.size / (1024 * 1024), { maximumFractionDigits: 1 })} ميجابايت` : "غير محدد"],
  ];
  $("#details-meta").innerHTML = meta.map(([label, value]) => `<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd></div>`).join("");
  $("#details-meta-page").innerHTML = meta.map(([label, value]) => `<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd></div>`).join("");
  fetch(new URL(`data/extracted/${encodeURIComponent(book.id)}.json`, baseURL))
    .then((response) => response.ok ? response.json() : null)
    .then((extracted) => {
      const count = Number(extracted?.pageCount);
      if (!count) return;
      const row = document.createElement("div");
      row.innerHTML = `<dt>عدد الصفحات</dt><dd>${formatNumber(count)} صفحة</dd>`;
      $("#details-meta").append(row);
      $("#details-meta-page").append(row.cloneNode(true));
    })
    .catch(() => {});
  $("#details-status").textContent = canOpenBook(book)
    ? (book.fileStatus === "requires-login"
      ? "الملف متاح عبر Google Drive وقد يتطلب تسجيل الدخول إذا لم تكن المشاركة عامة."
      : "الملف متاح للقراءة أو التنزيل.")
    : fileStatusMessage(book);
  $("#details-status-page").textContent = $("#details-status").textContent;
  const readButton = $("#details-read");
  const download = $("#details-download");
  const pageReadButton = $("#details-read-page");
  const pageDownload = $("#details-download-page");
  readButton.hidden = !canOpenBook(book);
  pageReadButton.hidden = !canOpenBook(book);
  readButton.onclick = () => {
    openBook(book, 1);
  };
  pageReadButton.onclick = () => openBook(book, 1);
  if (canOpenBook(book)) {
    download.hidden = false;
    pageDownload.hidden = false;
    if (book.fileSource === "drive") {
      download.href = driveDownloadURL(book.driveFileId);
      download.removeAttribute("download");
      download.target = "_blank";
      download.rel = "noopener noreferrer";
      pageDownload.href = download.href;
      pageDownload.target = "_blank";
      pageDownload.rel = "noopener noreferrer";
    } else {
      download.href = assetURL(book.pdf);
      download.download = book.filename || `${book.title}.pdf`;
      download.removeAttribute("target");
      download.removeAttribute("rel");
      pageDownload.href = download.href;
      pageDownload.download = download.download;
      pageDownload.removeAttribute("target");
      pageDownload.removeAttribute("rel");
    }
  } else {
    download.hidden = true;
    pageDownload.hidden = true;
  }
  $("#details-share").onclick = () => shareBook(book);
  $("#details-share-page").onclick = () => shareBook(book);
  const favoriteButton = $("#details-favorite");
  const isFavorite = favoriteIds().includes(book.id);
  favoriteButton.textContent = isFavorite ? "إزالة من المفضلة" : "إضافة للمفضلة";
  const pageFavoriteButton = $("#details-favorite-page");
  pageFavoriteButton.textContent = favoriteButton.textContent;
  const toggleFavorite = () => {
    const favorites = favoriteIds();
    const next = favorites.includes(book.id)
      ? favorites.filter((id) => id !== book.id)
      : [book.id, ...favorites];
    writeLocalList("lib-favorites", next);
    favoriteButton.textContent = next.includes(book.id) ? "إزالة من المفضلة" : "إضافة للمفضلة";
    pageFavoriteButton.textContent = favoriteButton.textContent;
    toast(next.includes(book.id) ? "أُضيف الكتاب إلى المفضلة." : "أُزيل الكتاب من المفضلة.");
    renderShelves();
  };
  favoriteButton.onclick = toggleFavorite;
  pageFavoriteButton.onclick = toggleFavorite;
  $("#details-copy-link").onclick = async () => {
    const url = new URL(`#/book/${encodeURIComponent(book.id)}/details`, location.href).href;
    try {
      await navigator.clipboard.writeText(url);
      toast("تم نسخ رابط الكتاب.");
    } catch {
      toast("تعذّر نسخ الرابط في هذا المتصفح.");
    }
  };
  $("#details-copy-link-page").onclick = async () => {
    const url = new URL(`#/book/${encodeURIComponent(book.id)}/details`, location.href).href;
    try { await navigator.clipboard.writeText(url); toast("تم نسخ رابط الكتاب."); }
    catch { toast("تعذّر نسخ الرابط في هذا المتصفح."); }
  };
  let progress = 0;
  try {
    const saved = JSON.parse(localStorage.getItem(`lib-progress-${book.id}`) || "{}");
    progress = Number(saved.percent) || 0;
  } catch {}
  $("#details-progress").textContent = progress > 0 ? `تقدّمك في القراءة: ${formatNumber(progress)}%` : "";
  $("#details-progress-page").textContent = $("#details-progress").textContent;
  const related = state.books
    .filter((item) => item.id !== book.id && (item.grade === book.grade || item.subject === book.subject))
    .sort((a, b) => Number(b.subject === book.subject) - Number(a.subject === book.subject) || Number(b.grade === book.grade) - Number(a.grade === book.grade))
    .slice(0, 6);
  $("#related-books").innerHTML = related.length
    ? `<strong>كتب ذات صلة</strong>` + related.map((item) =>
      `<button type="button" data-related="${escapeHTML(item.id)}">${escapeHTML(item.title)}</button>`
    ).join("")
    : "";
  $("#related-books-page").innerHTML = related.length
    ? related.map((item) => `<button type="button" data-related="${escapeHTML(item.id)}">${escapeHTML(item.title)}</button>`).join("")
    : '<p class="details-status">لا توجد كتب ذات صلة متاحة في الفهرس.</p>';
  $("#related-books").onclick = (event) => {
    const button = event.target.closest("[data-related]");
    if (!button) return;
    const item = state.books.find((candidate) => candidate.id === button.dataset.related);
    if (item) openDetails(item);
  };
  $("#related-books-page").onclick = (event) => {
    const button = event.target.closest("[data-related]");
    if (!button) return;
    const item = state.books.find((candidate) => candidate.id === button.dataset.related);
    if (item) openDetails(item);
  };
}

function openBook(book, page = 1, navigate = true) {
  if (!canOpenBook(book)) { toast(fileStatusMessage(book)); return; }
  if (navigate) {
    location.hash = `/book/${encodeURIComponent(book.id)}/read${page > 1 ? `?page=${page}` : ""}`;
    return;
  }
  trackRecent(book);
  if (!page || page < 1) {
    try {
      const saved = JSON.parse(localStorage.getItem(`lib-progress-${book.id}`) || "{}");
      page = Number(saved.page) || 1;
    } catch { page = 1; }
  }
  state.reader?.destroy();
  $("#reader-title").textContent = book.title;
  $("#reader-title-page").textContent = book.title;
  $("#reader-back-details").href = `#/book/${encodeURIComponent(book.id)}/details`;
  const driveBacked = book.fileSource === "drive";
  const pdfUrl = driveBacked ? driveFileURL(book.driveFileId, "preview") : assetURL(book.pdf);
  const download = $("#download-book");
  const pageDownload = $("#download-book-page");
  download.href = driveBacked ? driveDownloadURL(book.driveFileId) : pdfUrl;
  pageDownload.href = download.href;
  download.textContent = "تحميل PDF";
  if (driveBacked) {
    download.removeAttribute("download");
    download.target = "_blank";
    download.rel = "noopener noreferrer";
    pageDownload.removeAttribute("download");
    pageDownload.target = "_blank";
    pageDownload.rel = "noopener noreferrer";
  } else {
    download.download = book.filename || `${book.title}.pdf`;
    download.removeAttribute("target");
    download.removeAttribute("rel");
    pageDownload.download = download.download;
    pageDownload.removeAttribute("target");
    pageDownload.removeAttribute("rel");
  }
  $("#reader-toolbar").hidden = driveBacked;
  state.reader = new Reader({
    pdfUrl,
    page,
    externalPreview: driveBacked,
    onStatus: (message) => {
      $("#reader-status").textContent = message;
      $("#reader-status-page").textContent = message;
    },
    onPage: (value, total) => {
      $("#reader-page").value = String(value);
      $("#reader-total").textContent = total ? `/ ${formatNumber(total)}` : "";
      $("#reader-page-input").value = String(value);
      $("#reader-total-page").textContent = total ? `/ ${formatNumber(total)}` : "";
      if (total) {
        try {
          localStorage.setItem(`lib-progress-${book.id}`, JSON.stringify({
            page: value,
            percent: Math.min(100, Math.round((value / total) * 100)),
          }));
        } catch {}
      } else {
        try { localStorage.setItem(`lib-progress-${book.id}`, JSON.stringify({ page: value, percent: 0 })); } catch {}
      }
    },
    stage: $("#reader-stage-page"),
    frame: $("#pdf-frame-page"),
    flip: $("#flip-view-page"),
    canvas: $("#flip-canvas-page"),
    nextCanvas: $("#flip-canvas-next-page"),
  });
  state.reader.mount();
  $("#reader-page-input").onchange = () => state.reader.goTo(Number($("#reader-page-input").value));
  $("#reader-prev-page").onclick = () => state.reader.turn(-1);
  $("#reader-next-page").onclick = () => state.reader.turn(1);
  $("#reader-zoom-out-page").onclick = () => state.reader.zoomBy(-0.15);
  $("#reader-zoom-in-page").onclick = () => state.reader.zoomBy(0.15);
  $("#reader-fit-page").onclick = () => state.reader.zoomBy(1 - state.reader.zoom);
  $("#reader-fullscreen-page").onclick = async () => {
    try { await $("#reader-stage-page").requestFullscreen(); } catch { toast("ملء الشاشة غير متاح."); }
  };
  $("#reader-open-page").onclick = () => {
    const opened = window.open(driveBacked ? driveFileURL(book.driveFileId, "preview") : pdfUrl, "_blank", "noopener,noreferrer");
    if (!opened) toast("يرجى السماح بالنوافذ المنبثقة لفتح الملف.");
  };
  $("#share-book-page").onclick = () => shareBook(book);
  $("#offline-book-page").onclick = () => toggleOffline(book);
  $("#reader-stage-page").onkeydown = (event) => {
    if (event.key === "ArrowLeft") state.reader.turn(1);
    if (event.key === "ArrowRight") state.reader.turn(-1);
    if (event.key === "+" || event.key === "=") state.reader.zoomBy(0.15);
    if (event.key === "-") state.reader.zoomBy(-0.15);
  };
  updateOfflineButton(book);
  $("#reader-page").onchange = () => state.reader.goTo(Number($("#reader-page").value));
  $("#reader-prev").onclick = () => state.reader.turn(-1);
  $("#reader-next").onclick = () => state.reader.turn(1);
  $("#reader-mode").onclick = () => state.reader.toggleMode();
  $("#reader-zoom-out").onclick = () => state.reader.zoomBy(-0.15);
  $("#reader-zoom-in").onclick = () => state.reader.zoomBy(0.15);
  $("#reader-fullscreen").onclick = async () => {
    try { await $("#reader-stage").requestFullscreen(); } catch { toast("ملء الشاشة غير متاح."); }
  };
  $("#reader-fit").onclick = () => {
    if (state.reader) state.reader.zoomBy(1 - state.reader.zoom);
  };
  $("#reader-open").onclick = () => {
    const externalUrl = driveBacked ? driveFileURL(book.driveFileId, "preview") : pdfUrl;
    const opened = window.open(externalUrl, "_blank", "noopener,noreferrer");
    if (!opened) toast("يرجى السماح بالنوافذ المنبثقة لفتح الملف.");
  };
  $("#reader-dialog").onkeydown = (event) => {
    if (event.key === "ArrowLeft") state.reader.turn(1);
    if (event.key === "ArrowRight") state.reader.turn(-1);
    if (event.key === "+" || event.key === "=") state.reader.zoomBy(0.15);
    if (event.key === "-") state.reader.zoomBy(-0.15);
  };
  $("#share-book").onclick = () => shareBook(book);
  $("#offline-book").onclick = () => toggleOffline(book);
}

async function updateOfflineButton(book) {
  const button = $("#offline-book");
  const pageButton = $("#offline-book-page");
  if (book.fileSource === "drive") {
    button.textContent = "غير متاح دون اتصال لملفات Drive";
    button.disabled = true;
    pageButton.textContent = "غير متاح دون اتصال";
    pageButton.disabled = true;
    return;
  }
  if (!("caches" in window)) {
    button.textContent = "التخزين دون اتصال غير مدعوم";
    button.disabled = true;
    pageButton.textContent = "التخزين دون اتصال غير مدعوم";
    pageButton.disabled = true;
    return;
  }
  button.disabled = true;
  try {
    const cache = await caches.open("school-library-books-v1");
    const saved = await cache.match(assetURL(book.pdf));
    button.textContent = saved ? "إزالة من التخزين دون اتصال" : "إتاحة للقراءة دون إنترنت";
    pageButton.textContent = saved ? "إزالة من التخزين دون اتصال" : "إتاحة دون اتصال";
  } finally { button.disabled = false; pageButton.disabled = false; }
}

async function toggleOffline(book) {
  if (book.fileSource === "drive") { toast("لا يتاح التخزين دون اتصال لملفات Google Drive."); return; }
  const url = assetURL(book.pdf);
  const button = $("#offline-book");
  button.disabled = true;
  try {
    const cache = await caches.open("school-library-books-v1");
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
  } catch (error) { toast(error.message || "تعذر حفظ الكتاب."); }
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
    if (!manifestResponse.ok) throw new Error("الفهرس النصي غير منشأ بعد.");
    const manifest = await manifestResponse.json();
    const shards = await Promise.all([...new Set(terms.map((term) => term[0]))].map(async (letter) => {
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
    output.innerHTML = hits.length
      ? hits.slice(0, 30).map(({ book, page, text }) => `<article class="fulltext-result"><strong>${escapeHTML(book.title)} — صفحة ${formatNumber(page)}</strong><p>${escapeHTML(text.slice(0, 260))}</p><button type="button" data-open-page="${book.id}" data-page="${page}">افتح عند هذه الصفحة</button></article>`).join("")
      : '<div class="empty-state">لا توجد نتائج في النص المفهرس.</div>';
  } catch (error) { output.innerHTML = `<div class="empty-state">${escapeHTML(error.message)}</div>`; }
}

function once(selector, className, threshold) {
  const elements = document.querySelectorAll(selector);
  if (!("IntersectionObserver" in window)) {
    elements.forEach((element) => element.classList.add(className));
    return;
  }
  const observer = new IntersectionObserver((entries) => entries.forEach((entry) => {
    if (entry.isIntersecting) {
      entry.target.classList.add(className);
      observer.unobserve(entry.target);
    }
  }), { threshold });
  elements.forEach((element) => observer.observe(element));
}

function buildReferenceSections() {
  const NS = "http://www.w3.org/2000/svg";
  const scene = $("#scene");
  const palette = ["#e9a23b","#3d9a96","#d9769a","#c8452f","#7c2c52","#2f7f88","#d4771f","#5b7fc7","#6a2e4a","#5bb3a8","#8a6bbf","#a8842f"];
  let seed = 7;
  const random = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  const el = (name, attrs) => {
    const element = document.createElementNS(NS, name);
    Object.entries(attrs).forEach(([key, value]) => element.setAttribute(key, value));
    scene.append(element);
    return element;
  };
  [100,195,295,400].forEach((y) => {
    for (let x = 185; x < 760;) {
      const width = 10 + random() * 14;
      const height = 45 + random() * 40;
      const color = palette[Math.floor(random() * palette.length)];
      el("rect", { x, y: y - height, width, height, rx: 1.5, fill: color });
      el("rect", { x, y: y - height + 8, width, height: 3, fill: "rgba(255,255,255,.35)" });
      el("rect", { x, y: y - 14, width, height: 3, fill: "rgba(255,255,255,.35)" });
      x += width + 1 + (random() > .9 ? 6 : 0);
    }
    el("rect", { x: 150, y, width: 700, height: 11, fill: "var(--wood)" });
    el("rect", { x: 150, y: y + 11, width: 700, height: 5, fill: "var(--wood2)" });
  });

  const dust = $("#dust");
  for (let i = 0; i < 14; i++) {
    const mote = document.createElement("i");
    mote.className = "mote";
    mote.style.cssText = `--x:${Math.random()*100}%;--dx:${Math.random()*120-60}px;--d:${9+Math.random()*10}s;animation-delay:-${Math.random()*14}s`;
    dust.append(mote);
  }
  $("#hsv").addEventListener("pointermove", (event) => {
    $("#hsv").style.setProperty("--px", ((event.clientX / innerWidth) - .5).toFixed(2));
    $("#hsv").style.setProperty("--py", ((event.clientY / innerHeight) - .5).toFixed(2));
  });

  const fl = $("#fl");
  [40,46,54,64,76].forEach((height, ri) => {
    const row = document.createElement("div");
    row.className = "fr";
    row.style.cssText = `flex:${height} 1 0;--ri:${ri};--d:${ri % 2 ? "70px" : "-70px"};margin-inline-start:${-Math.random()*220 | 0}px`;
    for (let x = 0; x < 2600;) {
      const width = (200 + Math.random() * 240) * (1 + ri * .1);
      const plank = document.createElement("i");
      plank.className = "pk";
      plank.style.cssText = `--w:${width}px;--h:${22+Math.random()*10|0};--l:${24+Math.random()*13|0}%;--g:${4+Math.random()*5|0}px;--kx:${Math.random()>.7 ? (15+Math.random()*70|0)+"%" : "-99%"}`;
      row.append(plank);
      x += width;
    }
    fl.append(row);
  });
  once("footer", "in", .2);
  once(".rv", "on", .15);

  $("#mq").innerHTML =
    `<div class="mqi">${(["القراءة سفرٌ بلا حقائب","كتابٌ واحد قد يغيّر مساءً كاملاً","في كل رفٍّ حكاية تنتظرك","الصفحة التالية دائماً أجمل"].join("") + "").replaceAll("", "")}</div>`;
  const marquee = (items, reverse = false) => {
    let html = items.map((item) => `<span>${item}</span>`).join("");
    html += html;
    return `<div class="mqi${reverse ? " rev" : ""}">${html}</div>`;
  };
  $("#mq").innerHTML = marquee(["القراءة سفرٌ بلا حقائب","كتابٌ واحد قد يغيّر مساءً كاملاً","في كل رفٍّ حكاية تنتظرك","الصفحة التالية دائماً أجمل"]) +
    marquee(["اقرأ لتسمع صوتاً غير صوتك","المكتبة بيتٌ بنوافذ كثيرة","خذ نفَساً، وافتح كتاباً","لا شيء يشبه رائحة الورق"], true);

  const cta = $("#cta");
  const ctaBooks = state.books.filter((book) => book.cover).slice(0, 3);
  ctaBooks.forEach((book, index) => {
    const cover = document.createElement("button");
    cover.type = "button";
    cover.className = "fc";
    cover.dataset.details = book.id;
    cover.style.cssText = `left:${[5,19,33][index]}%;top:${[12,46,10][index]}%;animation-delay:${-index * 2}s`;
    cover.setAttribute("aria-label", book.title);
    cover.innerHTML = `<span class="cv"><img src="${assetURL(book.cover)}" alt="غلاف ${escapeHTML(book.title)}"></span>`;
    cta.append(cover);
  });

  const available = state.books.filter((book) => canOpenBook(book)).length;
  const grades = new Set(state.books.map((book) => book.grade).filter(Boolean)).size;
  const subjects = new Set(state.books.map((book) => book.subject).filter(Boolean)).size;
  const values = [state.books.length, grades, subjects, available];
  const statElements = [...document.querySelectorAll("#stats b")];
  statElements.forEach((element, index) => element.dataset.n = String(values[index]));
  const statsObserver = new IntersectionObserver((entries) => {
    if (!entries[0].isIntersecting) return;
    statsObserver.disconnect();
    statElements.forEach((element) => {
      const target = Number(element.dataset.n);
      const start = performance.now();
      const animate = (time) => {
        const progress = Math.min(1, (time - start) / 1600);
        element.textContent = formatNumber(Math.round(target * (1 - Math.pow(1 - progress, 3))));
        if (progress < 1) requestAnimationFrame(animate);
      };
      requestAnimationFrame(animate);
    });
  }, { threshold: .4 });
  const stats = $("#stats");
  if ("IntersectionObserver" in window) statsObserver.observe(stats);

  const first = state.books.find((book) => book.cover) || state.books[0];
  if (first) {
    $("#spot").innerHTML = `
      <button class="spc" type="button" data-details="${escapeHTML(first.id)}" aria-label="${escapeHTML(first.title)}">
        <span class="cv"><img src="${assetURL(first.cover)}" alt="غلاف ${escapeHTML(first.title)}"></span>
      </button>
      <div><small>كتاب من المكتبة</small><h2>${escapeHTML(first.title)}</h2>
      <p>${escapeHTML([first.grade ? `الصف ${gradeNames[first.grade - 1]}` : "", first.subject || "", first.type ? typeNames[first.type] : ""].filter(Boolean).join(" · "))}</p>
      <button class="btn" type="button" data-details="${escapeHTML(first.id)}">افتح التفاصيل</button></div>`;
  }
  $("#gn").textContent = `${formatNumber(0)}/${formatNumber(12)}`;
  let goal = 0;
  try { goal = Number(localStorage.getItem("lib-goal")) || 0; } catch {}
  const renderGoal = () => {
    $(".ring .pr").style.strokeDashoffset = 327 * (1 - Math.min(goal, 12) / 12);
    $("#gn").textContent = `${formatNumber(goal)}/${formatNumber(12)}`;
    $("#gm").textContent = goal === 0 ? "هدفك 12 كتاباً هذا العام، ابدأ بأول كتاب اليوم" : goal < 6 ? "بداية رائعة، واصل!" : goal < 12 ? "تجاوزت المنتصف، اقتربت من هدفك" : "أنجزت هدفك السنوي";
  };
  $("#gadd").onclick = () => { if (goal < 12) { goal++; try { localStorage.setItem("lib-goal", String(goal)); } catch {} renderGoal(); } };
  $("#gres").onclick = () => { goal = 0; try { localStorage.setItem("lib-goal", "0"); } catch {} renderGoal(); };
  renderGoal();
}

function showMissingBook(book = null) {
  $("#v-home").hidden = true;
  $("#v-shelves").hidden = true;
  $("#v-book-details").hidden = false;
  $("#v-reader").hidden = true;
  $("#book-details-title-page").textContent = book?.title || "الكتاب غير موجود";
  $("#details-status-page").textContent = book
    ? fileStatusMessage(book)
    : "تعذر العثور على هذا الكتاب في فهرس المكتبة. عُد إلى رفوف المكتبة واختر كتابًا متاحًا.";
  $("#details-meta-page").innerHTML = "";
  $("#details-cover-page").innerHTML = "";
  $("#related-books-page").innerHTML = "";
  document.title = "الكتاب غير موجود";
}

function routeFromHash() {
  const hash = location.hash.slice(1);
  const detailsMatch = hash.match(/^\/book\/([^/]+)\/details$/);
  if (detailsMatch) {
    const book = state.books.find((item) => item.id === decodeURIComponent(detailsMatch[1]));
    if (book) {
      $("#v-home").hidden = true;
      $("#v-shelves").hidden = true;
      $("#about").hidden = true;
      $("#v-book-details").hidden = false;
      $("#v-reader").hidden = true;
      openDetails(book, false);
      document.title = `${book.title} — تفاصيل الكتاب`;
    } else showMissingBook(book);
    return;
  }
  const readerMatch = hash.match(/^\/book\/([^/]+)\/read(?:\?page=(\d+))?$/);
  if (readerMatch) {
    const book = state.books.find((item) => item.id === decodeURIComponent(readerMatch[1]));
    if (book && canOpenBook(book)) {
      $("#v-home").hidden = true;
      $("#v-shelves").hidden = true;
      $("#about").hidden = true;
      $("#v-book-details").hidden = true;
      $("#v-reader").hidden = false;
      openBook(book, Number(readerMatch[2]) || 1, false);
      document.title = `${book.title} — قارئ PDF`;
    } else showMissingBook(book);
    return;
  }

  const view = hash === "shelves" ? "shelves" : hash === "about" ? "about" : "home";
  $("#v-home").hidden = view !== "home";
  $("#v-shelves").hidden = view !== "shelves";
  $("#about").hidden = view !== "about";
  $("#v-book-details").hidden = true;
  $("#v-reader").hidden = true;
  document.querySelectorAll("header nav a").forEach((link) => link.classList.toggle("on", link.getAttribute("href") === `#${view}`));
  if (view === "home") document.title = "المكتبة الرقمية لمناهج مدرسة رواد العلم";
  else if (view === "shelves") document.title = "رفوف المكتبة";
  else document.title = "عن المكتبة";
  scrollTo({ top: 0, behavior: "instant" });
}

async function init() {
  $("#year").textContent = formatNumber(new Date().getFullYear());
  try {
    const response = await fetch(new URL("data/library.json", baseURL));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    state.books = Array.isArray(data.books) ? data.books : [];
  } catch (error) {
    $("#case").innerHTML = `<div class="empty-state">تعذّر تحميل فهرس الكتب. ${escapeHTML(error.message)}</div>`;
    return;
  }
  renderFilterOptions();
  renderShelves();
  buildReferenceSections();
  const hcase = $("#hcase");
  const featured = state.books.filter((book) => book.cover).slice(0, 10);
  if (featured.length) renderShelf(hcase, "اختيارات من رفوف المكتبة", featured);

  controls.addEventListener("change", () => { state.visibleCount = 24; renderShelves(); });
  controls.addEventListener("reset", () => setTimeout(() => { state.query = ""; state.visibleCount = 24; $("#search-input").value = ""; renderShelves(); }, 0));
  $("#load-more").addEventListener("click", () => {
    state.visibleCount += 24;
    renderShelves();
  });
  document.querySelectorAll("[data-library-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      state.libraryTab = button.dataset.libraryTab;
      state.visibleCount = 24;
      document.querySelectorAll("[data-library-tab]").forEach((item) => item.classList.toggle("on", item === button));
      renderShelves();
    });
  });
  document.querySelectorAll("[data-view-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      state.viewMode = button.dataset.viewMode;
      document.querySelectorAll("[data-view-mode]").forEach((item) => item.classList.toggle("on", item === button));
      $("#case").classList.toggle("list-view", state.viewMode === "list");
    });
  });
  $("#search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    state.query = $("#search-input").value.trim();
    state.visibleCount = 24;
    location.hash = "shelves";
    setTimeout(() => { renderShelves(); $("#v-shelves").scrollIntoView({ behavior: "smooth" }); }, 0);
  });
  $("#search-input").addEventListener("input", () => {
    if (location.hash !== "#shelves") return;
    state.query = $("#search-input").value.trim();
    state.visibleCount = 24;
    renderShelves();
  });
  $("#fulltext-form").addEventListener("submit", (event) => {
    event.preventDefault();
    runFullTextSearch($("#fulltext-input").value);
  });
  $("#case").addEventListener("click", (event) => {
    const card = event.target.closest("[data-details]");
    if (card) {
      const book = state.books.find((item) => item.id === card.dataset.details);
      if (book) openDetails(book);
    }
  });
  $("#hcase").addEventListener("click", (event) => {
    const card = event.target.closest("[data-details]");
    if (card) {
      const book = state.books.find((item) => item.id === card.dataset.details);
      if (book) openDetails(book);
    }
  });
  $("#spot").addEventListener("click", (event) => {
    const card = event.target.closest("[data-details]");
    if (card) {
      const book = state.books.find((item) => item.id === card.dataset.details);
      if (book) openDetails(book);
    }
  });
  $("#cta").addEventListener("click", (event) => {
    const card = event.target.closest("[data-details]");
    if (card) {
      const book = state.books.find((item) => item.id === card.dataset.details);
      if (book) openDetails(book);
    }
  });
  $("#fulltext-results").addEventListener("click", (event) => {
    const button = event.target.closest("[data-open-page]");
    if (!button) return;
    const book = state.books.find((item) => item.id === button.dataset.openPage);
    if (book) canOpenBook(book) ? openBook(book, Number(button.dataset.page) || 1) : toast(fileStatusMessage(book));
  });
  $("#close-book-details").addEventListener("click", () => detailsDialog.close());
  detailsDialog.addEventListener("close", () => {
    if (location.hash.startsWith("#/book/")) history.replaceState(null, "", `${location.pathname}${location.search}#shelves`);
  });
  $("#close-reader").addEventListener("click", () => readerDialog.close());
  readerDialog.addEventListener("close", () => {
    state.reader?.destroy();
    state.reader = null;
    if (location.hash.startsWith("#/book/")) history.replaceState(null, "", `${location.pathname}${location.search}#shelves`);
  });
  const backToTop = $("#back-to-top");
  window.addEventListener("scroll", () => backToTop.classList.toggle("show", scrollY > 700), { passive: true });
  backToTop.addEventListener("click", () => scrollTo({ top: 0, behavior: "smooth" }));
  window.addEventListener("hashchange", routeFromHash);
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register(new URL("sw.js", baseURL)).catch((error) => console.warn("Service worker registration failed:", error));
  }
  routeFromHash();
}

init();
