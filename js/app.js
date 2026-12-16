import { validateBooks, validateDriveFiles, reconcileDriveBooks, escapeHTML, normalize, gradeNames, coverMarkup } from "./library.js";

const main = document.querySelector("#main");
const state = { books:[], catalogView:"shelves", readerCleanup:null };

function toast(message, type="") {
  const region = document.querySelector("#toast-region");
  const item = document.createElement("div");
  item.className = `toast ${type}`;
  item.textContent = message;
  region.append(item);
  setTimeout(() => item.remove(), 4200);
}

async function loadBooks() {
  const [booksResponse, filesResponse] = await Promise.all([
    fetch(new URL("../books.json", import.meta.url)),
    fetch(new URL("../drive-files.json", import.meta.url))
  ]);
  if (!booksResponse.ok) throw new Error(`تعذر تحميل فهرس المكتبة (${booksResponse.status}).`);
  if (!filesResponse.ok) throw new Error(`تعذر تحميل جرد ملفات الكتب (${filesResponse.status}).`);
  const [books, driveFiles] = await Promise.all([booksResponse.json(), filesResponse.json()]);
  return reconcileDriveBooks(validateBooks(books), validateDriveFiles(driveFiles));
}

function pdfURL(bookId) {
  return new URL(`../api/pdf/${encodeURIComponent(bookId)}`, import.meta.url).href;
}

function bindCoverErrors(root) {
  root.querySelectorAll("img[alt^='غلاف']").forEach((image) => {
    image.addEventListener("error", () => {
      const fallback = document.createElement("span");
      fallback.className = "cover-fallback";
      fallback.textContent = image.alt.replace(/^غلاف\s*/, "");
      image.replaceWith(fallback);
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

async function refreshOffline() {
  state.offline = await getOfflineBooks();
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

function buildShelf(container,title,books,shelfIndex=0) {
  if(!container) return;
  const shelf=document.createElement("div");
  shelf.className="shelf";
  shelf.innerHTML=`<div class="shead"><h3>${escapeHTML(title)}<span>${books.length} كتاب</span></h3><div class="nav"><button type="button" aria-label="السابق" class="prev">›</button><button type="button" aria-label="التالي" class="next">‹</button></div></div><div class="row"></div><div class="board"></div>`;
  const row=shelf.querySelector(".row");
  const colors=["#e9a23b","#3d9a96","#d9769a","#c8452f","#7c2c52","#2f7f88","#d4771f","#5b7fc7"];
  books.forEach((book,index)=>{
    const link=document.createElement("a");
    link.className="book";
    link.style.setProperty("--i",index);
    link.href=`#/book/${encodeURIComponent(book.id)}`;
    link.title=book.title;
    link.setAttribute("aria-label",`${book.title}، عرض تفاصيل الكتاب`);
    link.innerHTML=`<span class="cv p${(index+shelfIndex*2)%6}" style="--c1:${colors[(index+shelfIndex*3)%colors.length]}">${book.cover?`<img loading="lazy" src="${escapeHTML(book.cover)}" alt="غلاف ${escapeHTML(book.title)}" onerror="this.hidden=true;this.parentElement.classList.add('cover-error')">`:`<span class="ci"><i class="em">${["✦","❖","☾","✺","❋","◈"][(index+shelfIndex)%6]}</i><b class="tt">${escapeHTML(book.title)}</b><span class="au">${escapeHTML(book.subject)}</span></span>`}</span>`;
    row.append(link);
    const coverImage=link.querySelector("img");
    if(coverImage){
      coverImage.addEventListener("error",()=>{
        const ci=document.createElement("span");
        ci.className="ci";
        const em=document.createElement("i");em.className="em";em.textContent=["✦","❖","☾","✺","❋","◈"][(index+shelfIndex)%6];
        const title=document.createElement("b");title.className="tt";title.textContent=book.title;
        const subject=document.createElement("span");subject.className="au";subject.textContent=`${book.grade} · ${book.subject}`;
        ci.append(em,title,subject);coverImage.replaceWith(ci);
      });
    }
  });
  shelf.querySelector(".prev").onclick=()=>row.scrollBy({left:row.clientWidth*.7,behavior:"smooth"});
  shelf.querySelector(".next").onclick=()=>row.scrollBy({left:-row.clientWidth*.7,behavior:"smooth"});
  container.append(shelf);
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
  const nf=(n)=>n.toLocaleString("ar-EG");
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
    spot.innerHTML=`<a class="spc" href="#/book/${encodeURIComponent(featured.id)}" aria-label="${escapeHTML(featured.title)}"><span class="cv" style="--c1:#d9769a">${featured.cover?`<img src="${escapeHTML(featured.cover)}" alt="${escapeHTML(featured.title)}">`:`<span class="ci"><i class="em">❖</i><b class="tt">${escapeHTML(featured.title)}</b><span class="au">${escapeHTML(featured.subject)}</span></span>`}</span></a><div><small>كتاب اليوم</small><h2>${escapeHTML(featured.title)}</h2><p>${escapeHTML(featured.grade)} · ${escapeHTML(featured.subject)} — ${escapeHTML(featured.type)} مرتب في مكتبة المدرسة الرقمية.</p><a class="btn" href="#/book/${encodeURIComponent(featured.id)}">اقرأ التفاصيل</a></div>`;
  }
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
    document.querySelector("#gm").textContent=goalCount===0?"هدفك ١٢ كتاباً هذا العام، ابدأ بأول كتاب اليوم":goalCount<6?"بداية رائعة، واصل!":goalCount<12?"تجاوزت المنتصف، اقتربت من هدفك":"أنجزت هدفك السنوي";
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
      span.innerHTML=`<span class="cv p${item.index%6}" style="--c1:#d9769a">${item.book.cover?`<img src="${escapeHTML(item.book.cover)}" alt="">`:""}</span>`;
      cta.append(span);
    });
  }
}

function renderHome() {
  const recent = [...state.books].slice(0,10);
  main.innerHTML = `
    <section class="hero">
      <div class="dust" id="dust"></div>
      <div class="copy">
        <h1><span>المكتبة</span> <span>الإلكترونية</span></h1>
        <p>اقرأ في أي وقت ومن أي مكان. مناهج الصفوف الأول إلى التاسع مرتبة على رفوف رقمية، تتصفحها بسهولة وتبدأ القراءة بنقرة واحدة.</p>
        <a class="btn" href="#/catalog">تصفّح الرفوف</a>
      </div>
      <div class="art">
        <svg id="hsv" viewBox="190 0 560 414" preserveAspectRatio="xMaxYMid slice" role="img" aria-label="رفوف كتب ملونة">
          <defs><clipPath id="blob"><rect x="300" y="52" width="520" height="140" rx="62"/><rect x="332" y="186" width="480" height="108" rx="50"/><rect x="188" y="288" width="640" height="150" rx="62"/><rect x="560" y="-40" width="260" height="480"/><rect x="420" y="100" width="200" height="250"/></clipPath></defs>
          <g clip-path="url(#blob)" id="scene"><rect x="150" y="-50" width="700" height="520" fill="var(--wall)"/></g>
          <circle cx="388" cy="100" r="13" fill="var(--dot)"/><circle cx="253" cy="328" r="19" fill="var(--dot)"/>
        </svg>
      </div>
    </section>
    <section class="stats" id="stats">
      <div><b data-n="${state.books.length}">٠</b><span>كتاب</span></div>
      <div><b data-n="9">٠</b><span>صفوف دراسية</span></div>
      <div><b data-n="${subjects().length}">٠</b><span>مادة دراسية</span></div>
      <div><b data-n="24">٠</b><span>ساعة متاحة يومياً</span></div>
    </section>
    <section class="sec rv"><div class="sh"><h2>من رفوفنا</h2><a href="#/catalog">عرض كل الرفوف ←</a></div><div class="case" id="hcase"></div></section>
    <section class="sec spot rv" id="spot"></section>
    <section class="sec"><h2 class="rv">كيف تعمل المكتبة؟</h2><div class="steps">
      <div class="step rv"><em>١</em><i>📚</i><h3>تصفّح الرفوف</h3><p>اختر غلافاً يشدّك من رفوف مرتبة بالصف والمادة.</p></div>
      <div class="step rv" style="transition-delay:.15s"><em>٢</em><i>↗</i><h3>افتح تفاصيل الكتاب</h3><p>لكل كتاب صفحته الخاصة بالمعلومات وأزرار القراءة والتنزيل.</p></div>
      <div class="step rv" style="transition-delay:.3s"><em>٣</em><i>♥</i><h3>اقرأ وشارك واحفظ</h3><p>اقرأ PDF، وشاركه، واحفظه للقراءة دون اتصال عند توفره.</p></div>
    </div></section>
    <section class="mq" id="mq" aria-hidden="true"></section>
    <section class="sec goal rv" id="goal">
      <div class="ring"><svg viewBox="0 0 120 120"><circle class="tr" cx="60" cy="60" r="52"/><circle class="pr" cx="60" cy="60" r="52"/></svg><b id="gn">٠/١٢</b></div>
      <div><h2>تحدّي القراءة السنوي</h2><p id="gm"></p><button class="btn" id="gadd">+ أنهيت كتاباً</button><button class="gres" id="gres">إعادة</button></div>
    </section>
    <section class="cta rv" id="cta"><h2>رفّك الأول ينتظرك</h2><p>ابدأ كتابك التالي الآن، واترك الباقي للصفحات.</p><a class="btn" href="#/catalog">ابدأ القراءة</a></section>`;
  buildHeroScene();
  buildShelf(document.querySelector("#hcase"), "كتب مختارة", recent.slice(0,10), 0);
  buildHomeExtras(recent);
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
    <section class="lib">
      <h2>رفوف المكتبة</h2>
      <p>اختر كتاباً من الرفوف لتشاهد التفاصيل وتقرا PDF أو تستورده للقراءة دون اتصال.</p>
      <div class="catalog-tools">
        <div class="field"><label for="q">البحث</label><input id="q" type="search" value="${escapeHTML(params.get("q") || "")}" placeholder="اسم الكتاب"></div>
        <div class="field"><label for="grade-filter">الصف</label><select id="grade-filter"><option value="">كل الصفوف</option>${gradeNames.map((grade,index)=>`<option value="${index+1}" ${params.get("grade")==String(index+1)?"selected":""}>${grade}</option>`).join("")}</select></div>
        <div class="field"><label for="subject-filter">المادة</label><select id="subject-filter"><option value="">كل المواد</option>${subjects().map((subject)=>`<option ${params.get("subject")==subject?"selected":""}>${escapeHTML(subject)}</option>`).join("")}</select></div>
        <div class="field"><label for="term-filter">الفصل</label><select id="term-filter"><option value="">كل الفصول</option><option>الفصل الأول</option><option>الفصل الثاني</option><option>الفصلان</option><option>غير محدد</option></select></div>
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
        <a class="catalog-grid-cover" href="#/book/${encodeURIComponent(book.id)}" aria-label="تفاصيل ${escapeHTML(book.title)}">
          ${book.cover?`<img loading="lazy" src="${escapeHTML(book.cover)}" alt="غلاف ${escapeHTML(book.title)}">`:`<span class="cover-fallback">${escapeHTML(book.title)}</span>`}
        </a>
        <div class="catalog-grid-info"><h3><a href="#/book/${encodeURIComponent(book.id)}">${escapeHTML(book.title)}</a></h3><p>${escapeHTML(book.grade)} · ${escapeHTML(book.subject)}</p><span class="availability ${book.fileId?"available":"unavailable"}">${book.fileId?"معاينة PDF متاحة":"لا يوجد ملف مرتبطة حاليًا"}</span><div class="card-actions"><a class="button" href="#/book/${encodeURIComponent(book.id)}">تفاصيل الكتاب</a></div></div>
      </article>`;
    }).join("");
    caseEl.querySelectorAll("img").forEach((image)=>{
      image.addEventListener("error",()=>{
        const fallback=document.createElement("span");
        fallback.className="cover-fallback";
        fallback.textContent=image.alt.replace("غلاف ","");
        image.replaceWith(fallback);
      });
    });
    return;
  }
  caseEl.className="case";
  const groups=new Map();
  results.forEach((book)=>{
    const key=book.grade || "غير مصنف";
    if(!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(book);
  });
  let index=0;
  groups.forEach((items,title)=>{
    buildShelf(caseEl,title,items,index++);
  });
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

  function exportCatalog() {
    const associations=readAssociations();
    const exported=state.books.map((book)=>{
      const copy={...book};
      if(associations[book.id]){
        copy.fileId=associations[book.id];
        copy.fileSource="drive";
        copy.fileStatus="unverified";
      }
      return copy;
    });
    const blob=new Blob([JSON.stringify(exported,null,2)+"\n"],{type:"application/json"});
    const url=URL.createObjectURL(blob);
    const link=document.createElement("a");
    link.href=url;
    link.download="books.json";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    toast("تم تنزيل نسخة books.json. استبدل بها الملف في المستودع بعد التحقق.");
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
          <div class="info-item"><span>الحالة</span><strong>${downloaded?"محفوظ دون اتصال":(book.fileStatus==="public"?"متاح كمعاينة Google Drive":(book.fileStatus==="requires-login"?"مشاركته لم تُثبت كعامّة بعد":(book.fileId?"ملف مرتبط بGoogle Drive":"ملف غير مرتبط")))}</strong></div>
        </div>
        <div class="detail-actions">
          ${book.fileId||downloaded?`<a class="button" href="#/read/${encodeURIComponent(book.id)}">${downloaded?"قراءة النسخة دون اتصال":"قراءة داخل المكتبة"}</a>`:`<button class="button" id="detail-manual-import" type="button">استيراد PDF يدويًا</button>`}
          ${book.fileId?`<a class="button secondary" href="${openURL(book.fileId)}" target="_blank" rel="noopener">فتح في علامة تبويب جديدة</a><a class="button orange" href="${downloadURL(book.fileId)}" target="_blank" rel="noopener">تنزيل الأصل</a>`:""}
          <button class="button secondary" id="detail-offline" type="button">${downloaded?"متاح دون اتصال":"تنزيل للقراءة دون اتصال"}</button>
          <button class="button secondary" id="detail-share" type="button">مشاركة</button>
        </div>
        <section class="association-panel">
          <h2>ربط ملف Google Drive</h2>
          <p>الصق معرّف الملف أو رابط المشاركة العام للكتاب. يتم التحقق من صيغة الرابط دون اختلاق أي معرّف.</p>
          <div class="association-row">
            <input id="drive-association" type="text" value="${book.fileId||""}" placeholder="ملف Drive أو رابط المشاركة">
            <button class="button" id="save-association" type="button">حفظ الربط</button>
            ${book.fileId?'<button class="button secondary" id="clear-association" type="button">مسح الربط</button>':''}
          </div>
          <button class="button secondary" id="export-catalog" type="button">تنزيل books.json محدثًا</button>
        </section>
      </section>
    </div>`;
  main.querySelector("#detail-share").addEventListener("click",()=>shareBook(book));
  main.querySelector("#detail-offline").addEventListener("click",(event)=>startOfflineDownload(book,event.currentTarget));
  main.querySelector("#detail-manual-import")?.addEventListener("click",()=>{
    state.pendingImport=book;
    document.querySelector("#manual-import-input").click();
  });
  main.querySelector("#save-association").addEventListener("click",()=>{
    const input=main.querySelector("#drive-association");
    const fileId=parseGoogleDriveFileId(input.value);
    if(!fileId){
      toast("أدخل معرّفًا صالحًا أو رابط مشاركة Google Drive.", "error");
      input.focus();
      return;
    }
    const associations=readAssociations();
    associations[book.id]=fileId;
    localStorage.setItem(ASSOCIATIONS_KEY,JSON.stringify(associations));
    book.fileId=fileId;
    book.fileSource="drive";
    book.fileStatus="unverified";
    toast("تم حفظ الربط على هذا الجهاز. نزّل النسخة المحدثة لإضافتها إلى GitHub.");
    renderDetails(book.id);
  });
  main.querySelector("#clear-association")?.addEventListener("click",()=>{
    if(!confirm("هل تريد مسح ربط Google Drive لهذا الكتاب؟")) return;
    const associations=readAssociations();
    delete associations[book.id];
    localStorage.setItem(ASSOCIATIONS_KEY,JSON.stringify(associations));
    delete book.fileId;
    book.fileSource=null;
    book.fileStatus="unavailable";
    toast("تم مسح ربط Google Drive لهذا الكتاب.");
    renderDetails(book.id);
  });
  main.querySelector("#export-catalog").addEventListener("click",()=>exportCatalog());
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
    stage.innerHTML=`<iframe src="${escapeHTML(url)}" title="${escapeHTML(book.title)}" allow="fullscreen" referrerpolicy="no-referrer-when-downgrade"></iframe>`;
    document.querySelector("#reader-status").innerHTML=`معاينة Google Drive. استخدم أدوات المعاينة للتنقل والتكبير. <a href="${openURL(book.fileId)}" target="_blank" rel="noopener">فتح خارج الموقع</a> · <button type="button" id="reader-import">استيراد PDF يدويًا</button>`;
    document.querySelector("#reader-import").addEventListener("click",()=>{state.pendingImport=book;document.querySelector("#manual-import-input").click();});
    ["zoom-out","zoom-in","prev-page","page-number","page-total","next-page"].forEach((controlId)=>{
      const control=document.querySelector(controlId==="page-total"?`#${controlId}`:`#${controlId}`);
      if(control) control.hidden=true;
    });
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
  const route=getHashRoute();
  document.body.classList.toggle("v-read",route.name==="read");
  document.querySelectorAll(".main-nav a").forEach((link)=>link.classList.toggle("on",link.dataset.view===route.name));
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
  buildFooterFloor();
  try { state.books=await loadBooks(); await refreshOffline(); await route(); }
  catch(error) { main.innerHTML=`<div class="container" style="padding:3rem 0"><div class="error-state"><strong>تعذر تحميل المكتبة</strong><p>${escapeHTML(error.message)}</p></div></div>`; }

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

  document.querySelector("#manual-import-input").addEventListener("change",async(event)=>{
    const file=event.target.files?.[0]; if(!file) return;
    if(!state.pendingImport) { toast("اختر كتابًا أولًا، ثم عد إلى «مكتبتي» لاستيراد الكتاب.", "error"); event.target.value=""; return; }
    try { await importOfflineFile(state.pendingImport,file); await refreshOffline(); toast("تم استيراد ملف PDF وحفظه دون اتصال."); if(location.hash.startsWith("#/offline")) await renderOffline(); }
    catch(error){toast(error.message,"error");}
    event.target.value="";
  });

  if("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(()=>{});
}

window.addEventListener("hashchange",route);
init();
