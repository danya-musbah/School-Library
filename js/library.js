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
    return {...book,fileId:fileId||null};
  }).filter((book) => {
    if (!book || typeof book !== "object") return false;
    if (!["id","title","grade","subject","term","type","format"].every((key) => typeof book[key] === "string" && book[key].trim())) return false;
    if (!/^[a-zA-Z0-9_-]+$/.test(book.id) || seen.has(book.id)) return false;
    seen.add(book.id);
    if (book.fileId && !/^[A-Za-z0-9_-]+$/.test(book.fileId)) return false;
    return true;
  });
}

export function validateDriveFiles(value) {
  if (!value || typeof value !== "object" || !Array.isArray(value.files)) {
    throw new Error("بيانات ملفات Google Drive غير صالحة.");
  }
  const fileIds = new Set();
  return value.files.map((file) => {
    if (!file || typeof file !== "object"
      || typeof file.grade !== "string"
      || typeof file.name !== "string"
      || !file.name.toLowerCase().endsWith(".pdf")
      || typeof file.fileId !== "string"
      || !/^[A-Za-z0-9_-]{20,}$/.test(file.fileId)
      || fileIds.has(file.fileId)) {
      throw new Error("يحتوي جرد Google Drive على سجل PDF غير صالح أو مكرر.");
    }
    fileIds.add(file.fileId);
    return file;
  });
}

export function reconcileDriveBooks(books, driveFiles) {
  const byKey = new Map();
  books.forEach((book) => {
    const key = `${normalize(book.grade)}|${normalize(book.title)}`;
    if (byKey.has(key)) throw new Error(`يوجد أكثر من سجل للفهرسة بعنوان "${book.title}".`);
    byKey.set(key, book);
  });
  const usedBookIds = new Set();
  return driveFiles.map((file) => {
    const title = file.name.replace(/\.pdf$/i, "");
    const key = `${normalize(file.grade)}|${normalize(title)}`;
    const book = byKey.get(key);
    if (!book) throw new Error(`لا يوجد سجل مطابق لملف المصدر: ${file.name}`);
    if (usedBookIds.has(book.id)) throw new Error(`يرتبط سجل الكتاب "${book.title}" بأكثر من ملف مصدر.`);
    usedBookIds.add(book.id);
    return {
      ...book,
      fileId: file.fileId,
      fileSource: "drive",
      fileStatus: "source-listed",
      sourceName: file.name
    };
  });
}

export function coverMarkup(book) {
  const fallback = escapeHTML(book.title || "كتاب مدرسي");
  return book.cover
    ? `<img loading="lazy" decoding="async" src="${escapeHTML(book.cover)}" alt="غلاف ${escapeHTML(book.title)}">`
    : `<span class="cover-fallback">${fallback}</span>`;
}
