import { validateBooks, validateDriveFiles, reconcileDriveBooks, escapeHTML, normalize, gradeNames, coverMarkup } from "./library.js";
import { getCachedCover, storeCachedCover } from "./cover-cache.js";

const main = document.querySelector("#main");
const state = { books:[], catalogView:"shelves", readerCleanup:null, catalogWarning:null, failedBooks:new Set() };
const coverTasks = new Map();
const coverQueue = [];
let activeCoverJobs = 0;
let coverObserver;
let pdfjsPromise;

function toast(message, type="") {
  const region = document.querySelector("#toast-region");
  const item = document.createElement("div");
  item.className = `toast ${type}`;
  item.textContent = message;
  region.append(item);
  setTimeout(() => item.remove(), 4200);
}

function catalogWarningMarkup() {
  return state.catalogWarning
    ? `<p class="source-warning" role="status">${escapeHTML(state.catalogWarning)}</p>`
    : "";
}

async function readJSON(url, label) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${label}: HTTP ${response.status}`);
  return response.json();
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
    readJSON(new URL("../books.json", import.meta.url), "فهرس الكتب"),
    readJSON(new URL("../drive-files.json", import.meta.url), "جرد ملفات الكتب")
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

function pdfURL(bookId) {
  return new URL(`../api/pdf/${encodeURIComponent(bookId)}`, import.meta.url).href;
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

async function renderCoverFromPDF(book) {
  const pdfjs = await getPDFJS();
  const loadingTask = pdfjs.getDocument({
    url:pdfURL(book.id),
    rangeChunkSize:65536,
    disableStream:true,
    disableAutoFetch:true
  });
  let pdf;
  let dataURL;
  try {
    pdf = await loadingTask.promise;
    const page = await pdf.getPage(1);
    const pageViewport = page.getViewport({ scale:1 });
    const scale = Math.min(1, 320 / pageViewport.width, 440 / pageViewport.height);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext("2d", { alpha:false });
    if (!context) throw new Error("Canvas 2D context is unavailable.");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext:context, viewport }).promise;
    dataURL = canvas.toDataURL("image/webp", 0.78);
    if (!dataURL.startsWith("data:image/webp")) dataURL = canvas.toDataURL("image/jpeg", 0.78);
  } finally {
    try {
      await (pdf ? pdf.destroy() : loadingTask.destroy());
    } catch (error) {
      console.warn("Could not release the PDF.js cover-render task.", { bookId:book.id, error });
    }
  }
  return dataURL;
}

async function getOrCreateCover(book, key) {
  try {
    const cached = await getCachedCover(key);
    if (cached) return cached;
  } catch (error) {
    console.warn("Could not read the generated-cover cache.", { bookId:book.id, error });
  }

  const dataURL = await renderCoverFromPDF(book);
  try {
    await storeCachedCover(key, dataURL);
  } catch (error) {
    console.warn("Could not save the generated-cover cache.", { bookId:book.id, error });
  }
  return dataURL;
}

function pumpCoverQueue() {
  while (activeCoverJobs < 2 && coverQueue.length) {
    const job = coverQueue.shift();
    activeCoverJobs++;
    getOrCreateCover(job.book, job.key).then(job.resolve, job.reject).finally(() => {
      activeCoverJobs--;
      pumpCoverQueue();
    });
  }
}

function displayGeneratedCover(target, book, dataURL) {
  if (!target.isConnected) return;
  const image = document.createElement("img");
  image.loading = "lazy";
  image.decoding = "async";
  image.dataset.coverBookId = book.id;
  image.dataset.coverGenerated = "true";
  image.alt = `غلاف ${book.title}`;
  image.src = dataURL;
  image.addEventListener("error", () => {
    const fallback = document.createElement("template");
    fallback.innerHTML = coverMarkup({ ...book, cover:null });
    const node = fallback.content.firstElementChild;
    if (node) {
      node.dataset.coverRetry = "false";
      image.replaceWith(node);
    }
  }, { once:true });
  target.replaceWith(image);
  image.parentElement?.classList.add("has-cover");
}

function scheduleCoverExtraction(book, target) {
  if (!book.fileId || !["source-listed","source-unverified"].includes(book.fileStatus)) return;
  const key = `${book.id}:${book.fileId}`;
  let task = coverTasks.get(key);
  if (!task) {
    task = new Promise((resolve, reject) => {
      coverQueue.push({ book, key, resolve, reject });
      pumpCoverQueue();
    });
    coverTasks.set(key, task);
  }
  task.then((dataURL) => displayGeneratedCover(target, book, dataURL)).catch((error) => {
    console.warn("Could not extract the first-page cover; keeping the text fallback.", {
      bookId:book.id,
      fileId:book.fileId,
      error
    });
  });
}

function observeBookCover(element) {
  if (!element.dataset.coverBookId || element.dataset.coverRetry === "false") return;
  const book = bookById(element.dataset.coverBookId);
  if (!book || (book.cover && element.dataset.coverOriginalFailed !== "true")) return;
  if (!("IntersectionObserver" in window)) {
    const bounds = element.getBoundingClientRect();
    if (bounds.bottom >= 0 && bounds.top <= innerHeight) scheduleCoverExtraction(book, element);
    return;
  }
  if (!coverObserver) {
    coverObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        coverObserver.unobserve(entry.target);
        const visibleBook = bookById(entry.target.dataset.coverBookId);
        if (visibleBook) scheduleCoverExtraction(visibleBook, entry.target);
      });
    }, { rootMargin:"160px 0px" });
  }
  coverObserver.observe(element);
}

function bindCoverErrors(root) {
  root.querySelectorAll("img[data-cover-book-id]").forEach((image) => {
    image.addEventListener("error", () => {
      const book = bookById(image.dataset.coverBookId);
      if (!book) return;
      if (image.dataset.coverGenerated === "true") {
        const fallback = document.createElement("template");
        fallback.innerHTML = coverMarkup({ ...book, cover:null });
        const node = fallback.content.firstElementChild;
        if (node) {
          node.dataset.coverRetry = "false";
          image.replaceWith(node);
        }
        return;
      }
      const fallback = document.createElement("template");
      fallback.innerHTML = coverMarkup({ ...book, cover:null });
      const node = fallback.content.firstElementChild;
      if (!node) return;
      node.dataset.coverOriginalFailed = "true";
      image.parentElement?.classList.remove("has-cover");
      image.replaceWith(node);
      observeBookCover(node);
    }, { once:true });
  });
  root.querySelectorAll(".cover-fallback[data-cover-book-id]").forEach(observeBookCover);
}

function bookById(id) {
  return state.books.find((book) => book.id === id);
}

function getHashRoute() {
  const hash = (location.hash.replace(/^#/, "") || "/").split("?")[0];
  const parts = hash.split("/").filter(Boolean);
  return { name:parts[0] && parts[0] !== "/" ? parts[0] : "home", id:parts[1] ? decodeURIComponent(parts[1]) : "" };
}

function skeletons(count=8) {
  return `<div class="book-grid">${Array.from({length:count},() => `<div class="book-card"><div class="cover"><span class="cover-fallback">جارٍ التحميل</span></div><div class="book-card-body"><h3>جارٍ تحميل الكتاب</h3></div></div>`).join("")}</div>`;
}

function subjects() {
  return [...new Set(state.books.map((book) => book.subject).filter(Boolean))].sort((a,b) => a.localeCompare(b,"ar"));
}

function buildHeroScene() {
  const scene=document.querySelector("#scene");
  if(!scene) return;
  const NS="http://www.w3.org/2000/svg";
  const pal=["#e9a23b","#3d9a96","#d9769a","#c8452f","#7c2c52","#2f7f88","#d4771f","#5b7fc7","#6a2e4a","#5bb3a8","#8a6bbf","#a8842f"];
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
  [["#d9769a",283],["#e8a23a",270],["#e8a9a0",257]].forEach(([fill,y])=>{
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
  shelf.innerHTML=`<div class="shead"><h3>${escapeHTML(title)}<span><bdi dir="ltr">${books.length}</bdi> كتاب</span></h3><div class="nav"><button type="button" class="prev">السابق</button><button type="button" class="next">التالي</button></div></div><div class="row"></div><div class="board"></div>`;
  const row=shelf.querySelector(".row");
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
  const nf=(n)=>n.toLocaleString("en-US");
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
  const featured=books.find((book)=>book.fileId) || books[0];
  if(featured && spot){
    spot.innerHTML=`<a class="spc" href="#/book/${encodeURIComponent(featured.id)}" aria-label="${escapeHTML(featured.title)}"><span class="cv ${featured.cover?"has-cover":""}">${coverMarkup(featured)}</span></a><div><small>كتاب اليوم</small><h2>${escapeHTML(featured.title)}</h2><p>${escapeHTML(featured.grade)} · ${escapeHTML(featured.subject)} — ${escapeHTML(featured.type)} مرتب في مكتبة المدرسة الرقمية.</p><a class="btn" href="#/book/${encodeURIComponent(featured.id)}">اقرأ التفاصيل</a></div>`;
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
  let goalCount=0;
  try{goalCount=Number(localStorage.getItem("lib-goal"))||0}catch{}
  const renderGoal=()=>{
    document.querySelector(".ring .pr").style.strokeDashoffset=327*(1-Math.min(goalCount,12)/12);
    document.querySelector("#gn").textContent=nf(goalCount)+"/"+nf(12);
    document.querySelector("#gm").textContent=goalCount===0?"هدفك 12 كتاباً هذا العام، ابدأ بأول كتاب اليوم":goalCount<6?"بداية رائعة، واصل!":goalCount<12?"تجاوزت المنتصف، اقتربت من هدفك":"أنجزت هدفك السنوي";
  };
  document.querySelector("#gadd").onclick=()=>{if(goalCount<12){goalCount++;localStorage.setItem("lib-goal",goalCount);renderGoal();}};
  document.querySelector("#gres").onclick=()=>{goalCount=0;localStorage.setItem("lib-goal","0");renderGoal();};
  observe(document.querySelector("#goal"),renderGoal);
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
      <div class="step rv" style="transition-delay:.15s"><h3>افتح تفاصيل الكتاب</h3><p>لكل كتاب صفحة تعريف وزر لفتحه مباشرة داخل القارئ.</p></div>
      <div class="step rv" style="transition-delay:.3s"><h3>اقرأ وشارك</h3><p>اقرأ صفحات الكتاب داخل الموقع وشارك رابط صفحته.</p></div>
    </div></section>
    <section class="mq" id="mq" aria-hidden="true"></section>
    <section class="sec goal rv" id="goal">
      <div class="ring"><svg viewBox="0 0 120 120"><circle class="tr" cx="60" cy="60" r="52"/><circle class="pr" cx="60" cy="60" r="52"/></svg><b id="gn"><bdi dir="ltr">0/12</bdi></b></div>
      <div><h2>تحدّي القراءة السنوي</h2><p id="gm"></p><button class="btn" id="gadd">+ أنهيت كتاباً</button><button class="gres" id="gres">إعادة</button></div>
    </section>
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
      <p>اختر كتاباً من الرفوف لتشاهد بياناته وتقرأ ملف PDF داخل المكتبة.</p>
      <div class="catalog-tools">
        <div class="field"><label for="q">البحث</label><input id="q" type="search" value="${escapeHTML(params.get("q") || "")}" placeholder="اسم الكتاب"></div>
        <div class="field"><label for="grade-filter">الصف</label><select id="grade-filter"><option value="">كل الصفوف</option>${gradeNames.map((grade,index)=>`<option value="${index+1}" ${params.get("grade")==String(index+1)?"selected":""}>${grade}</option>`).join("")}</select></div>
        <div class="field"><label for="subject-filter">المادة</label><select id="subject-filter"><option value="">كل المواد</option>${subjects().map((subject)=>`<option ${params.get("subject")==subject?"selected":""}>${escapeHTML(subject)}</option>`).join("")}</select></div>
        <div class="field"><label for="term-filter">الفصل</label><select id="term-filter"><option value="">كل الفصول</option><option>الفصل الأول</option><option>الفصل الثاني</option><option>الفصلان</option><option>غير محدد</option></select></div>
        <div class="field"><label for="type-filter">نوع الكتاب</label><select id="type-filter"><option value="">كل الأنواع</option>${[...new Set(state.books.map((book)=>book.type).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"ar")).map((type)=>`<option ${params.get("type")==type?"selected":""}>${escapeHTML(type)}</option>`).join("")}</select></div>
        <div class="field"><label for="sort-filter">ترتيب</label><select id="sort-filter"><option value="title">حسب العنوان</option><option value="grade">حسب الصف</option></select></div>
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
  if(!results.length){
    caseEl.innerHTML=`<div class="empty-state"><strong>لا توجد كتب مطابقة</strong><p>جرّب تغيير كلمات البحث أو مسح التصفية.</p></div>`;
    return;
  }
  if(state.catalogView==="grid"){
    caseEl.className="catalog-grid";
    caseEl.innerHTML=results.map((book,index)=>{
      return `<article class="catalog-grid-card">
        <a class="catalog-grid-cover ${book.cover?"has-cover":""}" href="#/book/${encodeURIComponent(book.id)}" aria-label="تفاصيل ${escapeHTML(book.title)}">
          ${coverMarkup(book)}
        </a>
        <div class="catalog-grid-info"><h3><a href="#/book/${encodeURIComponent(book.id)}">${escapeHTML(book.title)}</a></h3><p>${escapeHTML(book.grade)} · ${escapeHTML(book.subject)} · ${escapeHTML(book.term)}</p><span class="availability ${state.failedBooks.has(book.id)||book.fileStatus!=="source-listed"?"unavailable":""}">${state.failedBooks.has(book.id)?"تعذّر فتح الكتاب سابقاً":book.fileStatus==="source-listed"?"ملف PDF مسجل بالمصدر":"مصدر الكتاب غير مؤكد"}</span><div class="card-actions"><a class="button" href="#/book/${encodeURIComponent(book.id)}">تفاصيل الكتاب</a></div></div>
      </article>`;
    }).join("");
    bindCoverErrors(caseEl);
    return;
  }
  caseEl.className="case";
  const groups=new Map();
  results.forEach((book)=>{
    const key=book.grade || "غير مصنف";
    if(!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(book);
  });
  groups.forEach((items,title)=>buildShelf(caseEl,title,items));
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
  main.innerHTML=`
    <div class="container detail-layout">
      <div class="detail-cover ${book.cover?"has-cover":""}">${coverMarkup(book)}</div>
      <section class="detail-info">
        <p class="eyebrow">${escapeHTML(book.subject)}</p><h1>${escapeHTML(book.title)}</h1>
        <div class="info-grid">
          <div class="info-item"><span>الصف</span><strong>${escapeHTML(book.grade)}</strong></div>
          <div class="info-item"><span>الفصل</span><strong>${escapeHTML(book.term)}</strong></div>
          <div class="info-item"><span>النوع</span><strong>${escapeHTML(book.type)}</strong></div>
          <div class="info-item"><span>المصدر</span><strong>مجلد الكتب المدرسية</strong></div>
        </div>
        <div class="detail-actions">
          <a class="button" href="#/read/${encodeURIComponent(book.id)}">قراءة داخل المكتبة</a>
          <button class="button secondary" id="detail-share" type="button">مشاركة</button>
        </div>
      </section>
    </div>`;
  bindCoverErrors(main);
  main.querySelector("#detail-share").addEventListener("click",()=>shareBook(book));
}

async function renderReader(id) {
  const book=bookById(id);
  if (!book) { renderNotFound("تعذر العثور على الكتاب"); return; }
  main.innerHTML=`
    <div class="container reader-shell">
      <div class="reader-header"><a class="reader-back" href="#/catalog">العودة إلى المكتبة</a><h1 class="reader-title">${escapeHTML(book.title)}</h1><div class="reader-controls">
        <button class="button secondary" id="zoom-out" type="button">تصغير</button>
        <button class="button secondary" id="zoom-in" type="button">تكبير</button>
        <button class="button secondary" id="prev-page" type="button">السابقة</button>
        <label class="page-control">الصفحة <input id="page-number" type="number" min="1" value="1" dir="ltr" aria-label="رقم الصفحة"> <span id="page-total" dir="ltr"></span></label>
        <button class="button secondary" id="next-page" type="button">التالية</button>
        <button class="button secondary" id="fullscreen" type="button">ملء الشاشة</button>
      </div></div>
      <div class="reader-status" id="reader-status" role="status" aria-live="polite">جارٍ الاتصال بمصدر الكتاب…</div>
      <div class="pdf-stage" id="pdf-stage"></div>
    </div>`;
  const stage=document.querySelector("#pdf-stage");
  await initPDFJS(pdfURL(book.id),stage,book);
  document.querySelector("#fullscreen").addEventListener("click",()=>{const target=stage; if(target.requestFullscreen) target.requestFullscreen();});
}

async function initPDFJS(url,stage,book) {
  const status=document.querySelector("#reader-status");
  let loadingTask;
  let pdf;
  let renderTask;
  let resizeTimer;
  let pageNumber=1;
  let scale=1;
  let resizeHandler;
  const cleanup=()=>{
    clearTimeout(resizeTimer);
    if(resizeHandler) window.removeEventListener("resize",resizeHandler);
    renderTask?.cancel();
    loadingTask?.destroy();
    pdf?.destroy();
  };
  state.readerCleanup=cleanup;
  const setStatusError=(error)=>{
    if(!stage.isConnected) return;
    state.failedBooks.add(book.id);
    console.error("PDF reader failed.", {
      bookId:book.id,
      fileId:book.fileId,
      sourceName:book.sourceName,
      httpStatus:error?.httpStatus,
      error
    });
    const message=typeof error?.userMessage==="string"
      ? error.userMessage
      : "تعذّر تحميل هذا الكتاب حالياً. بقي ظاهراً في المكتبة ويمكنك إعادة المحاولة.";
    status.textContent="تعذّر تحميل الكتاب.";
    stage.innerHTML=`<div class="error-state"><strong>تعذّر فتح ملف PDF</strong><p>${escapeHTML(message)}</p><p>لم يُحذف الكتاب من الفهرس.</p><a class="button" href="#/catalog">العودة إلى المكتبة</a></div>`;
  };
  try {
    const pdfjs=await getPDFJS();
    const probe=await fetch(url,{headers:{Range:"bytes=0-4"}});
    if(!probe.ok){
      let payload=null;
      try { payload=await probe.json(); } catch(parseError) {
        console.error("The PDF proxy returned a non-JSON error response.", parseError);
      }
      const detail=typeof payload?.error==="string"?payload.error:"";
      const error=new Error(`PDF proxy HTTP ${probe.status}${detail?`: ${detail}`:""}`);
      error.httpStatus=probe.status;
      error.userMessage=detail||"تعذّر الوصول إلى مصدر هذا الكتاب حالياً. أعد المحاولة لاحقاً.";
      throw error;
    }
    const probeType=probe.headers.get("content-type")?.toLowerCase()||"";
    if(!probeType.includes("application/pdf")&&!probeType.includes("application/octet-stream")){
      await probe.body?.cancel();
      const error=new Error(`Unexpected PDF response content type: ${probeType||"(empty)"}`);
      error.userMessage="لم يُرجع المصدر ملف PDF صالحاً. بقي الكتاب في الفهرس ويمكن إعادة المحاولة.";
      throw error;
    }
    const reader=probe.body?.getReader();
    if(!reader) throw new Error("The PDF response body is not readable.");
    const firstChunk=await reader.read();
    await reader.cancel();
    if(!firstChunk.value||new TextDecoder().decode(firstChunk.value.subarray(0,5))!=="%PDF-"){
      const error=new Error("The PDF response did not contain the %PDF- signature.");
      error.userMessage="الملف المتاح ليس PDF صالحاً. بقي الكتاب ظاهراً في المكتبة.";
      throw error;
    }
    loadingTask=pdfjs.getDocument({url,rangeChunkSize:65536,disableStream:true,disableAutoFetch:true});
    pdf=await loadingTask.promise;
    stage.innerHTML=`<canvas id="pdf-canvas"></canvas>`;
    const canvas=stage.querySelector("canvas");
    document.querySelector("#page-total").textContent=`/ ${pdf.numPages}`;
    const pageInput=document.querySelector("#page-number");
    const previous=document.querySelector("#prev-page");
    const next=document.querySelector("#next-page");
    const updateControls=()=>{
      previous.disabled=pageNumber<=1;
      next.disabled=pageNumber>=pdf.numPages;
      pageInput.value=String(pageNumber);
    };
    async function renderPage() {
      if(!stage.isConnected) return;
      renderTask?.cancel();
      const page=await pdf.getPage(pageNumber);
      const viewport=page.getViewport({scale:1});
      const fit=Math.min((stage.clientWidth-32)/viewport.width,(stage.clientHeight-32)/viewport.height);
      const renderViewport=page.getViewport({scale:Math.max(.1,fit)*scale});
      canvas.width=renderViewport.width; canvas.height=renderViewport.height;
      const currentTask=page.render({canvasContext:canvas.getContext("2d"),viewport:renderViewport});
      renderTask=currentTask;
      try {
        await currentTask.promise;
      } catch(error) {
        if(error.name==="RenderingCancelledException") return;
        throw error;
      }
      if(!stage.isConnected) return;
      state.failedBooks.delete(book.id);
      status.textContent=`صفحة ${pageNumber} من ${pdf.numPages}`;
      updateControls();
    }
    const rerender=()=>renderPage().catch(setStatusError);
    previous.onclick=()=>{if(pageNumber>1){pageNumber--;rerender();}};
    next.onclick=()=>{if(pageNumber<pdf.numPages){pageNumber++;rerender();}};
    pageInput.onchange=()=>{pageNumber=Math.max(1,Math.min(pdf.numPages,Number(pageInput.value)||1));rerender();};
    document.querySelector("#zoom-in").onclick=()=>{scale=Math.min(3,scale+.2);rerender();};
    document.querySelector("#zoom-out").onclick=()=>{scale=Math.max(.5,scale-.2);rerender();};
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

function buildFooterFloor() {
  const floor=document.querySelector("#fl");
  if(!floor) return;
  [40,46,54,64,76].forEach((height,ri)=>{
    const row=document.createElement("div");
    row.className="fr";
    row.style.cssText=`flex:${height} 1 0;--ri:${ri};--d:${ri%2?"70px":"-70px"};margin-inline-start:${-Math.random()*220|0}px`;
    for(let x=0;x<2600;){
      const width=(200+Math.random()*240)*(1+ri*.1);
      const plank=document.createElement("i");
      plank.className="pk";
      plank.style.cssText=`--w:${width}px;--h:${22+Math.random()*10|0};--l:${24+Math.random()*13|0}%;--g:${4+Math.random()*5|0}px;--kx:${Math.random()>.7?(15+Math.random()*70|0)+"%":"-99%"}`;
      row.append(plank);
      x+=width;
    }
    floor.append(row);
  });
  const footer=document.querySelector("footer");
  if(!("IntersectionObserver" in window)){footer?.classList.add("in");return;}
  const observer=new IntersectionObserver((entries)=>{
    if(entries[0].isIntersecting){footer.classList.add("in");observer.disconnect();}
  },{threshold:.2});
  if(footer) observer.observe(footer);
}

async function route() {
  state.readerCleanup?.();
  state.readerCleanup=null;
  const route=getHashRoute();
  document.body.classList.toggle("v-read",route.name==="read");
  document.querySelectorAll(".main-nav a").forEach((link)=>link.classList.toggle("on",link.dataset.view===route.name));
  if(route.name==="home") renderHome();
  else if(route.name==="catalog") renderCatalog();
  else if(route.name==="book") await renderDetails(route.id);
  else if(route.name==="read") await renderReader(route.id);
  else renderNotFound();
  window.scrollTo({top:0,behavior:"instant"});
}

async function init() {
  main.innerHTML=`<div class="container" style="padding:3rem 0">${skeletons()}</div>`;
  buildFooterFloor();
  try { state.books=await loadBooks(); await route(); }
  catch(error) {
    console.error("Library initialization failed.", error);
    main.innerHTML=`<div class="container" style="padding:3rem 0"><div class="error-state"><strong>تعذّر تحميل المكتبة</strong><p>تعذّر جلب بيانات الكتب ومصدرها. تحقق من الاتصال ثم أعد المحاولة.</p></div></div>`;
  }

  const savedTheme=localStorage.getItem("theme");
  if(savedTheme==="dark") document.documentElement.dataset.theme="dark";
  document.querySelector("#theme-toggle")?.addEventListener("click",()=>{
    const dark=document.documentElement.dataset.theme==="dark";
    if(dark) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme="dark";
    localStorage.setItem("theme",dark?"light":"dark");
  });

  let installPrompt=null;
  window.addEventListener("beforeinstallprompt",(event)=>{
    event.preventDefault();
    installPrompt=event;
    const install=document.querySelector("#install-button");
    if(install) install.hidden=false;
  });
  document.querySelector("#install-button")?.addEventListener("click",async()=>{
    if(!installPrompt){toast("التثبيت غير متاح حاليًا في هذا المتصفح.", "error");return;}
    installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt=null;
  });

  if("serviceWorker" in navigator) navigator.serviceWorker.register(new URL("../sw.js",import.meta.url)).catch((error)=>{
    console.error("تعذر تسجيل Service Worker.",error);
  });
}

window.addEventListener("hashchange",route);
init();
