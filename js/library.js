export const gradeNames = ["الصف الأول","الصف الثاني","الصف الثالث","الصف الرابع","الصف الخامس","الصف السادس","الصف السابع","الصف الثامن","الصف التاسع"];

export function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]);
}

export function normalize(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u064B-\u065F\u0670\u0640]/g,"").replace(/[أإآٱ]/g,"ا").replace(/ى/g,"ي").replace(/ة/g,"ه").replace(/[^\p{L}\p{N}]+/gu," ").trim().toLocaleLowerCase("ar");
}

export function previewURL(fileId) {
  return /^[A-Za-z0-9_-]+$/.test(fileId || "") ? `https://drive.google.com/file/d/${fileId}/preview` : "";
}

export function canonicalDriveFileId(book) {
  const candidates=[book.fileId,book.driveFileId,book.file_id,book.googleDriveFileId,book.google_drive_file_id];
  for(const candidate of candidates){
    if(typeof candidate==="string"){
      const text=candidate.trim();
      if(/^[A-Za-z0-9_-]+$/.test(text)) return text;
      const parsed=parseGoogleDriveFileId(text);
      if(parsed) return parsed;
    }
  }
  return "";
}

export function downloadURL(fileId) {
  return /^[A-Za-z0-9_-]+$/.test(fileId || "") ? `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}` : "";
}

export function downloadConfirmationURL(fileId) {
  return /^[A-Za-z0-9_-]+$/.test(fileId || "") ? `https://drive.google.com/uc?export=download&confirm=t&id=${encodeURIComponent(fileId)}` : "";
}

export function openURL(fileId) {
  return /^[A-Za-z0-9_-]+$/.test(fileId || "") ? `https://drive.google.com/file/d/${fileId}/view?usp=sharing` : "";
}

export function parseGoogleDriveFileId(value) {
  const text=String(value || "").trim();
  if (/^[A-Za-z0-9_-]{20,}$/.test(text)) return text;
  const patterns=[
    /\/file\/d\/([A-Za-z0-9_-]+)/,
    /[?&]id=([A-Za-z0-9_-]+)/,
    /\/d\/([A-Za-z0-9_-]+)/
  ];
  for(const pattern of patterns){
    const match=text.match(pattern);
    if(match) return match[1];
  }
  return "";
}

export function validateBooks(value) {
  if (!Array.isArray(value)) throw new Error("يجب أن يكون محتوى books.json مصفوفة كتب.");
  const seen = new Set();
  return value.map((book)=>{
    if(!book || typeof book !== "object") return null;
    const fileId=canonicalDriveFileId(book);
    return {...book,fileId:fileId||null,fileSource:fileId?"drive":null,fileStatus:fileId?(book.fileStatus==="public"?"public":"requires-login"):"unavailable"};
  }).filter((book) => {
    if (!book || typeof book !== "object") return false;
    if (!["id","title","grade","subject","term","type","format"].every((key) => typeof book[key] === "string" && book[key].trim())) return false;
    if (!/^[a-zA-Z0-9_-]+$/.test(book.id) || seen.has(book.id)) return false;
    seen.add(book.id);
    if (book.fileId && !/^[A-Za-z0-9_-]+$/.test(book.fileId)) return false;
    return true;
  });
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "الحجم غير متاح";
  if (bytes === 0) return "0 بايت";
  const units = ["بايت","ك.ب","م.ب","ج.ب"];
  const index = Math.min(Math.floor(Math.log(bytes)/Math.log(1024)), units.length-1);
  const value = bytes / Math.pow(1024,index);
  return `${value.toFixed(index ? 1 : 0)} ${units[index]}`;
}

export function coverMarkup(book) {
  const fallback = escapeHTML(book.subject || "كتاب مدرسي");
  return book.cover
    ? `<img loading="lazy" decoding="async" src="${escapeHTML(book.cover)}" alt="غلاف ${escapeHTML(book.title)}">`
    : `<span class="cover-fallback">${fallback}</span>`;
}

export function bookCard(book, offline) {
  const offlineStatus = offline ? `<span class="status-dot offline"></span>محفوظ دون اتصال` : `<span class="status-dot online"></span>${book.fileId ? "ملف مرتبط - يحتاج تحقق المشاركة" : "يحتاج ربط ملف أو استيراد PDF"}`;
  return `
    <article class="book-card" data-book-id="${escapeHTML(book.id)}">
      <a class="cover" href="#/book/${encodeURIComponent(book.id)}" aria-label="تفاصيل ${escapeHTML(book.title)}">${coverMarkup(book)}</a>
      <div class="book-card-body">
        <h3><a href="#/book/${encodeURIComponent(book.id)}" style="color:inherit;text-decoration:none">${escapeHTML(book.title)}</a></h3>
        <div class="book-meta">${escapeHTML(book.grade)} · ${escapeHTML(book.subject)}</div>
        <div class="book-meta">${offlineStatus}</div>
        <div class="card-actions">
          <a class="button" href="#/read/${encodeURIComponent(book.id)}">قراءة</a>
          <button class="icon-button offline-action" type="button" data-book="${escapeHTML(book.id)}" aria-label="تنزيل للاستخدام دون اتصال" title="تنزيل للقراءة دون اتصال">↓</button>
          <button class="icon-button share-action" type="button" data-share="${escapeHTML(book.id)}" aria-label="مشاركة الكتاب" title="مشاركة">↗</button>
        </div>
      </div>
    </article>`;
}
