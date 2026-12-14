import { validateBooks, escapeHTML, normalize, gradeNames, previewURL, downloadURL, openURL, formatBytes, bookCard } from "./library.js";
import { getOfflineBooks, getOfflineBook, downloadOfflineBook, deleteOfflineBook, importOfflineFile, storageUsage } from "./offline.js";

const main = document.querySelector("#main");
const state = { books:[], offline:[], pendingImport:null };

function toast(message, type="") {
  const region = document.querySelector("#toast-region");
  const item = document.createElement("div");
  item.className = `toast ${type}`;
  item.textContent = message;
  region.append(item);
  setTimeout(() => item.remove(), 4200);
}

async function loadBooks() {
  const response = await fetch("books.json");
  if (!response.ok) throw new Error(`تعذر تحميل فهرس المكتبة (${response.status}).`);
  const data = await response.json();
  return validateBooks(data);
}

function bookById(id) {
  return state.books.find((book) => book.id === id);
}

function getHashRoute() {
  const hash = location.hash.replace(/^#/, "") || "/";
  const parts = hash.split("/").filter(Boolean);
  return { name:parts[0] || "home", id:parts[1] ? decodeURIComponent(parts[1]) : "" };
}

async function refreshOffline() {
  state.offline = await getOfflineBooks();
}

function skeletons(count=8) {
  return `<div class="book-grid">${Array.from({length:count},() => `<div class="book-card"><div class="cover"><span class="cover-fallback">جارٍ التحميل</span></div><div class="book-card-body"><h3>جارٍ تحميل الكتاب</h3></div></div>`).join("")}</div>`;
}

function subjects() {
  return [...new Set(state.books.map((book) => book.subject).filter(Boolean))].sort((a,b) => a.localeCompare(b,"ar"));
}

function renderHome() {
  const grades = gradeNames.map((name,index) => {
    const count = state.books.filter((book) => book.gradeNumber === index + 1).length;
    return `<a class="grade-card" href="#/catalog?grade=${index+1}"><strong>${index+1}</strong><span>${name.replace("الصف ","")}</span><span>${count} كتابًا</span></a>`;
  }).join("");
  const subjectCards = subjects().slice(0,10).map((subject) => {
    const count = state.books.filter((book) => book.subject === subject).length;
    return `<a class="subject-card" href="#/catalog?subject=${encodeURIComponent(subject)}"><strong>${escapeHTML(subject)}</strong><span>${count} كتابًا</span></a>`;
  }).join("");
  const recent = [...state.books].slice(0,8);
  main.innerHTML = `
    <div class="container">
      <section class="hero">
        <div class="hero-copy">
          <p class="eyebrow">مرحبًا بكم في مكتبة المدرسة</p>
          <h1>القراءة باب المعرفة</h1>
          <p>تصفح مناهج الصفوف الأول إلى التاسع واقرأ الكتب والمواد الدراسية من أي جهاز.</p>
          <form class="search-box" id="home-search">
            <input name="query" type="search" placeholder="ابحث باسم الكتاب أو المادة..." aria-label="البحث في المكتبة">
            <button class="button" type="submit">بحث</button>
          </form>
        </div>
        <div class="hero-art"><img src="assets/images/hero.svg" alt="" onerror="this.src='assets/logo.png'"></div>
      </section>
      <section class="section"><div class="section-head"><h2>اختر الصف الدراسي</h2><a href="#/catalog">عرض جميع الكتب</a></div><div class="grade-grid">${grades}</div></section>
      <section class="section"><div class="section-head"><h2>المواد الدراسية</h2></div><div class="subject-grid">${subjectCards}</div></section>
      <section class="section"><div class="section-head"><h2>الكتب المضافة حديثًا</h2><a href="#/catalog">المكتبة كاملة</a></div><div class="book-grid">${recent.length ? recent.map((book) => bookCard(book,false)).join("") : skeletons(8)}</div></section>
      <section class="offline-banner"><div><strong>مكتبتي دون اتصال</strong><p>احفظ الكتب واقرأها حتى بدون إنترنت.</p></div><a class="button secondary" href="#/offline">فتح المكتبة دون اتصال</a></section>
    </div>`;
  document.querySelector("#home-search").addEventListener("submit",(event) => {
    event.preventDefault();
    const query = new FormData(event.currentTarget).get("query");
    location.hash = `/catalog?q=${encodeURIComponent(query || "")}`;
  });
  bindCardActions(main);
}

function queryParams() {
  const route = getHashRoute();
  const queryIndex = location.hash.indexOf("?");
  return new URLSearchParams(queryIndex >= 0 ? location.hash.slice(queryIndex+1) : "");
}

function renderCatalog() {
  const params = queryParams();
  main.innerHTML = `
    <div class="container catalog-layout">
      <aside class="filters" aria-label="تصفية الكتب">
        <div class="field"><label for="q">البحث</label><input id="q" type="search" value="${escapeHTML(params.get("q") || "")}" placeholder="اسم الكتاب"></div>
        <div class="field"><label for="grade-filter">الصف</label><select id="grade-filter"><option value="">كل الصفوف</option>${gradeNames.map((grade,index)=>`<option value="${index+1}" ${params.get("grade")==String(index+1)?"selected":""}>${grade}</option>`).join("")}</select></div>
        <div class="field"><label for="subject-filter">المادة</label><select id="subject-filter"><option value="">كل المواد</option>${subjects().map((subject)=>`<option ${params.get("subject")==subject?"selected":""}>${escapeHTML(subject)}</option>`).join("")}</select></div>
        <div class="field"><label for="term-filter">الفصل</label><select id="term-filter"><option value="">كل الفصول</option><option>الفصل الأول</option><option>الفصل الثاني</option><option>الفصلان</option><option>غير محدد</option></select></div>
        <div class="field"><label for="type-filter">نوع الكتاب</label><select id="type-filter"><option value="">كل الأنواع</option>${[...new Set(state.books.map((book)=>book.type))].filter(Boolean).sort((a,b)=>a.localeCompare(b,"ar")).map((type)=>`<option>${escapeHTML(type)}</option>`).join("")}</select></div>
        <div class="field"><label for="sort-filter">ترتيب</label><select id="sort-filter"><option value="title">حسب العنوان</option><option value="grade">حسب الصف</option></select></div>
        <button class="button secondary" id="clear-filters" type="button">مسح التصفية</button>
      </aside>
      <section class="catalog"><div class="results-toolbar"><strong id="results-count"></strong><span id="active-summary"></span></div><div id="catalog-grid" class="book-grid"></div></section>
    </div>`;
  const controls = main.querySelectorAll("input,select");
  controls.forEach((control) => control.addEventListener(control.tagName==="SELECT"?"change":"input", applyCatalogFilters));
  main.querySelector("#clear-filters").addEventListener("click", () => {
    controls.forEach((control) => control.value = "");
    applyCatalogFilters();
  });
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
  document.querySelector("#results-count").textContent = `${results.length} من ${state.books.length} كتاب`;
  document.querySelector("#active-summary").textContent = [q?"نتائج البحث":"",grade?`الصف ${grade}`:"",subject||"",term||"",type||""].filter(Boolean).join(" · ");
  const grid = document.querySelector("#catalog-grid");
  grid.innerHTML = results.length ? results.map((book)=>bookCard(book,false)).join("") : `<div class="empty-state"><strong>لا توجد كتب مطابقة</strong><p>جرّب تغيير كلمات البحث أو مسح التصفية.</p></div>`;
  bindCardActions(grid);
}

async function shareBook(book) {
  const url = new URL(`#/book/${encodeURIComponent(book.id)}`, location.href).href;
  if (navigator.share) {
    try { await navigator.share({ title:book.title, text:book.title, url }); return; } catch (error) { if (error?.name==="AbortError") return; }
  }
  try { await navigator.clipboard.writeText(url); toast("تم نسخ رابط الكتاب."); }
  catch {
    const area = document.createElement("textarea"); area.value=url; document.body.append(area); area.select(); document.execCommand("copy"); area.remove(); toast("تم نسخ رابط الكتاب.");
  }
}

function bindCardActions(root=document) {
  root.querySelectorAll("[data-share]").forEach((button) => button.addEventListener("click", () => {
    const book=bookById(button.dataset.share); if(book) shareBook(book);
  }));
  root.querySelectorAll("[data-book].offline-action").forEach((button) => button.addEventListener("click", () => startOfflineDownload(bookById(button.dataset.book),button)));
}

async function startOfflineDownload(book,button) {
  if (!book) return;
  if (!book.fileId) {
    state.pendingImport = book;
    toast("لا يتوفر ربط Google Drive لهذا الكتاب بعد. يمكنك استيراد ملف PDF يدويًا.");
    document.querySelector("#manual-import-input").click();
    return;
  }
  const existing = state.offline.find((item)=>item.id===book.id);
  if (existing) { toast("هذا الكتاب محفوظ بالفعل في مكتبتك دون اتصال."); return; }
  if (button) { button.disabled=true; button.textContent="…"; }
  try {
    await downloadOfflineBook(book,(percent) => { if(button) button.textContent=percent ? `${percent}%` : "↓"; });
    await refreshOffline(); toast("تم حفظ الكتاب للقراءة دون اتصال.");
  } catch (error) {
    toast(`${error.message} يمكن استيراد الملف يدويًا.`, "error");
  } finally {
    if(button) { button.disabled=false; button.textContent="↓"; }
  }
}

async function renderDetails(id) {
  const book=bookById(id);
  if (!book) { renderNotFound("تعذر العثور على الكتاب"); return; }
  const downloaded=state.offline.find((item)=>item.id===id);
  main.innerHTML=`
    <div class="container detail-layout">
      <div class="detail-cover"><div class="cover" style="height:100%;border-radius:20px">${book.cover ? `<img src="${escapeHTML(book.cover)}" alt="غلاف ${escapeHTML(book.title)}">` : `<span class="cover-fallback">${escapeHTML(book.subject)}</span>`}</div></div>
      <section class="detail-info">
        <p class="eyebrow">${escapeHTML(book.subject)}</p><h1>${escapeHTML(book.title)}</h1>
        <div class="info-grid">
          <div class="info-item"><span>الصف</span><strong>${escapeHTML(book.grade)}</strong></div>
          <div class="info-item"><span>الفصل</span><strong>${escapeHTML(book.term)}</strong></div>
          <div class="info-item"><span>النوع</span><strong>${escapeHTML(book.type)}</strong></div>
          <div class="info-item"><span>الحالة</span><strong>${downloaded?"محفوظ دون اتصال":(book.fileId?"متاح عبر Google Drive":"ملف غير مرتبط")}</strong></div>
        </div>
        <div class="detail-actions">
          <a class="button" href="#/read/${encodeURIComponent(book.id)}">قراءة داخل المكتبة</a>
          ${book.fileId?`<a class="button secondary" href="${openURL(book.fileId)}" target="_blank" rel="noopener">فتح في علامة تبويب جديدة</a><a class="button orange" href="${downloadURL(book.fileId)}" target="_blank" rel="noopener">تنزيل الأصل</a>`:""}
          <button class="button secondary" id="detail-offline" type="button">${downloaded?"متاح دون اتصال":"تنزيل للقراءة دون اتصال"}</button>
          <button class="button secondary" id="detail-share" type="button">مشاركة</button>
        </div>
      </section>
    </div>`;
  main.querySelector("#detail-share").addEventListener("click",()=>shareBook(book));
  main.querySelector("#detail-offline").addEventListener("click",(event)=>startOfflineDownload(book,event.currentTarget));
}

async function renderReader(id) {
  const book=bookById(id);
  if (!book) { renderNotFound("تعذر العثور على الكتاب"); return; }
  main.innerHTML=`
    <div class="container reader-shell">
      <div class="reader-header"><h1 class="reader-title">${escapeHTML(book.title)}</h1><div class="reader-controls">
        <button class="icon-button" id="zoom-out" type="button" aria-label="تصغير">−</button>
        <button class="icon-button" id="zoom-in" type="button" aria-label="تكبير">＋</button>
        <button class="icon-button" id="prev-page" type="button" aria-label="الصفحة السابقة">‹</button>
        <input id="page-number" type="number" min="1" value="1" aria-label="رقم الصفحة"><span id="page-total"></span>
        <button class="icon-button" id="next-page" type="button" aria-label="الصفحة التالية">›</button>
        <button class="icon-button" id="fullscreen" type="button" aria-label="ملء الشاشة">⛶</button>
      </div></div>
      <div class="reader-status" id="reader-status" role="status">جارٍ تجهيز القارئ…</div>
      <div class="pdf-stage" id="pdf-stage"></div>
    </div>`;
  const stage=document.querySelector("#pdf-stage");
  const offline=await getOfflineBook(id);
  let url="";
  if (offline?.blob) url=URL.createObjectURL(offline.blob);
  else if (book.fileId) url=previewURL(book.fileId);

  if (url && offline?.blob) await initPDFJS(url,stage,book);
  else if (url) {
    stage.innerHTML=`<iframe src="${escapeHTML(url)}" title="${escapeHTML(book.title)}" allowfullscreen></iframe>`;
    document.querySelector("#reader-status").textContent="يعرض الملف في معاينة Google Drive.";
  } else {
    stage.innerHTML=`<div class="error-state"><strong>لا يوجد ملف مرتبط بهذا الكتاب</strong><p>لا يمكن عرض الكتاب حتى يتم توفير معرّف ملف صالح.</p><button class="button" id="manual-reader-import" type="button">استيراد PDF يدويًا</button></div>`;
    document.querySelector("#manual-reader-import").addEventListener("click",()=>{state.pendingImport=book;document.querySelector("#manual-import-input").click();});
  }
  stage.addEventListener("click",()=>{});
  document.querySelector("#fullscreen").addEventListener("click",()=>{const target=stage; if(target.requestFullscreen) target.requestFullscreen();});
}

async function initPDFJS(url,stage,book) {
  const status=document.querySelector("#reader-status");
  try {
    const pdfjs=await import("../assets/vendor/pdfjs/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc=new URL("../assets/vendor/pdfjs/pdf.worker.min.mjs",location.href).href;
    const task=pdfjs.getDocument(url);
    const pdf=await task.promise;
    let pageNumber=1, scale=1.15;
    stage.innerHTML=`<canvas id="pdf-canvas"></canvas>`;
    const canvas=stage.querySelector("canvas");
    document.querySelector("#page-total").textContent=`/ ${pdf.numPages}`;
    async function renderPage() {
      status.textContent=`جارٍ عرض الصفحة ${pageNumber} من ${pdf.numPages}…`;
      const page=await pdf.getPage(pageNumber);
      const viewport=page.getViewport({scale:1});
      const stageWidth=stage.clientWidth-32;
      const fit=Math.min(stageWidth/viewport.width,(stage.clientHeight-32)/viewport.height);
      const renderViewport=page.getViewport({scale:fit*scale});
      canvas.width=renderViewport.width; canvas.height=renderViewport.height;
      await page.render({canvasContext:canvas.getContext("2d"),viewport:renderViewport}).promise;
      status.textContent=`صفحة ${pageNumber} من ${pdf.numPages}`;
      document.querySelector("#page-number").value=pageNumber;
    }
    document.querySelector("#prev-page").onclick=()=>{if(pageNumber>1){pageNumber--;renderPage();}};
    document.querySelector("#next-page").onclick=()=>{if(pageNumber<pdf.numPages){pageNumber++;renderPage();}};
    document.querySelector("#page-number").onchange=(event)=>{const value=Math.max(1,Math.min(pdf.numPages,Number(event.target.value)||1));pageNumber=value;renderPage();};
    document.querySelector("#zoom-in").onclick=()=>{scale=Math.min(2.5,scale+.15);renderPage();};
    document.querySelector("#zoom-out").onclick=()=>{scale=Math.max(.55,scale-.15);renderPage();};
    await renderPage();
  } catch (error) {
    status.textContent="تعذر عرض الملف داخل القارئ المدمج.";
    stage.innerHTML=`<div class="error-state"><strong>تعذر تحميل ملف PDF</strong><p>${escapeHTML(error.message)}</p>${book.fileId?`<a class="button" href="${openURL(book.fileId)}" target="_blank" rel="noopener">فتح الملف في Google Drive</a>`:""}</div>`;
  }
}

async function renderOffline() {
  await refreshOffline();
  const usage=await storageUsage();
  main.innerHTML=`
    <div class="container">
      <section class="offline-banner"><div><strong>مكتبتي دون اتصال</strong><p>${state.offline.length} كتاب محفوظ · ${formatBytes(usage.usage)} مستخدم${usage.quota?` من ${formatBytes(usage.quota)}`:""}</p></div><div class="storage-bar" style="width:min(240px,40vw)"><span style="width:${usage.quota?Math.min(100,usage.usage/usage.quota*100):0}%"></span></div></section>
      <div class="results-toolbar"><strong>الكتب المحفوظة</strong><button class="button secondary" id="offline-import" type="button">استيراد PDF يدويًا</button></div>
      <div class="offline-list" id="offline-grid"></div>
    </div>`;
  const grid=document.querySelector("#offline-grid");
  if (!state.offline.length) grid.innerHTML=`<div class="empty-state"><strong>لا توجد كتب محفوظة بعد</strong><p>اختر «تنزيل للقراءة دون اتصال» من أي كتاب.</p></div>`;
  else grid.innerHTML=`<div class="book-grid">${state.offline.map((book)=>`
    <article class="book-card"><div class="cover">${book.cover?`<img src="${escapeHTML(book.cover)}" alt="${escapeHTML(book.title)}">`:`<span class="cover-fallback">${escapeHTML(book.subject)}</span>`}</div><div class="book-card-body"><h3>${escapeHTML(book.title)}</h3><div class="book-meta">${escapeHTML(book.grade)} · ${formatBytes(book.size||book.blob?.size)}</div><div class="card-actions"><a class="button" href="#/read/${encodeURIComponent(book.id)}">فتح</a><button class="icon-button delete-offline" data-delete="${escapeHTML(book.id)}" type="button" aria-label="حذف الكتاب" title="حذف">×</button></div></div></article>`).join("")}</div>`;
  grid.querySelectorAll("[data-delete]").forEach((button)=>button.addEventListener("click",async()=>{
    if (!confirm("هل تريد حذف هذا الكتاب من المكتبة دون اتصال؟")) return;
    await deleteOfflineBook(button.dataset.delete); await renderOffline(); toast("تم حذف الكتاب.");
  }));
  document.querySelector("#offline-import").addEventListener("click",()=>{location.hash="/catalog";toast("اختر الكتاب، ثم استخدم زر التنزيل أو الاستيراد من صفحته.");});
}

function renderNotFound(message="الصفحة غير موجودة") {
  main.innerHTML=`<div class="container" style="padding:5rem 0"><div class="error-state"><strong>${escapeHTML(message)}</strong><p>تأكد من الرابط أو ارجع إلى الرئيسية.</p><a class="button" href="#/">العودة للرئيسية</a></div></div>`;
}

async function route() {
  const route=getHashRoute();
  document.querySelectorAll(".main-nav a").forEach((link)=>link.classList.toggle("active",link.getAttribute("href")==="#" || link.getAttribute("href")===`#/${route.name}`));
  if(route.name==="home") renderHome();
  else if(route.name==="catalog") renderCatalog();
  else if(route.name==="book") await renderDetails(route.id);
  else if(route.name==="read") await renderReader(route.id);
  else if(route.name==="offline") await renderOffline();
  else renderNotFound();
  window.scrollTo({top:0,behavior:"instant"});
}

async function init() {
  main.innerHTML=`<div class="container" style="padding:3rem 0">${skeletons()}</div>`;
  try { state.books=await loadBooks(); await refreshOffline(); await route(); }
  catch(error) { main.innerHTML=`<div class="container" style="padding:3rem 0"><div class="error-state"><strong>تعذر تحميل المكتبة</strong><p>${escapeHTML(error.message)}</p></div></div>`; }

  document.querySelector("#theme-toggle").addEventListener("click",()=>{
    const next=document.documentElement.dataset.theme==="dark"?"light":"dark";
    document.documentElement.dataset.theme=next==="dark"?"dark":"";
    localStorage.setItem("theme",next);
  });
  const savedTheme=localStorage.getItem("theme");
  if(savedTheme==="dark") document.documentElement.dataset.theme="dark";

  document.querySelector("#manual-import-input").addEventListener("change",async(event)=>{
    const file=event.target.files?.[0]; if(!file) return;
    if(!state.pendingImport) { toast("اختر كتابًا أولًا، ثم عد إلى «مكتبتي» لاستيراد الكتاب.", "error"); event.target.value=""; return; }
    try { await importOfflineFile(state.pendingImport,file); await refreshOffline(); toast("تم استيراد ملف PDF وحفظه دون اتصال."); if(location.hash.startsWith("#/offline")) await renderOffline(); }
    catch(error){toast(error.message,"error");}
    event.target.value="";
  });

  if("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(()=>{});
  let deferredPrompt;
  window.addEventListener("beforeinstallprompt",(event)=>{event.preventDefault();deferredPrompt=event;document.querySelector("#install-button").hidden=false;});
  document.querySelector("#install-button").addEventListener("click",async()=>{if(deferredPrompt){deferredPrompt.prompt();await deferredPrompt.userChoice;deferredPrompt=null;document.querySelector("#install-button").hidden=true;}});
}

window.addEventListener("hashchange",route);
init();
