export const gradeNames = ["الصف الأول","الصف الثاني","الصف الثالث","الصف الرابع","الصف الخامس","الصف السادس","الصف السابع","الصف الثامن","الصف التاسع"];

export function displayGrade(grade) {
  return gradeNames.includes(grade) ? grade : "كتب عامة";
}

export function availableMetadataValue(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  const normalized = normalize(value);
  return ["غير محدد", "غير معروف", "غير مصنف"].some((placeholder) => normalized === normalize(placeholder))
    ? ""
    : value.trim();
}

export function bookMetadataParts(book) {
  const parts = [];
  const grade = availableMetadataValue(book.grade);
  const subject = availableMetadataValue(book.subject);
  const term = availableMetadataValue(book.term);

  if (grade) parts.push(displayGrade(grade));
  if (subject) parts.push(subject);
  if (term && !normalize(book.title).includes(normalize(term))) parts.push(term);
  return parts.filter((value, index) => parts.findIndex((candidate) => normalize(candidate) === normalize(value)) === index);
}

export function localPDFPath(book) {
  const path = typeof book?.localPDF === "string" ? book.localPDF.trim() : "";
  return /^assets\/pdfs\/[A-Za-z0-9_-]+\.pdf$/i.test(path) ? path : "";
}

export function groupBooksByGrade(books) {
  const grouped = gradeNames.map((title) => ({
    title,
    books:books.filter((book) => normalize(book.grade) === normalize(title))
  }));
  const generalBooks = books.filter((book) => !gradeNames.some((grade) => normalize(book.grade) === normalize(grade)));
  if (generalBooks.length) grouped.push({ title:"كتب عامة", books:generalBooks });
  return grouped;
}

export function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]);
}

export function normalize(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u064B-\u065F\u0670\u0640]/g,"").replace(/[أإآٱ]/g,"ا").replace(/ى/g,"ي").replace(/ة/g,"ه").replace(/[^\p{L}\p{N}]+/gu," ").trim().toLocaleLowerCase("ar");
}

export function canonicalDriveFileId(book) {
  const candidates=[book.fileId,book.driveFileId,book.file_id,book.googleDriveFileId,book.google_drive_file_id];
  for(const candidate of candidates){
    if(typeof candidate==="string"){
      const text=candidate.trim();
      if(/^[A-Za-z0-9_-]{20,}$/.test(text)) return text;
      const parsed=parseGoogleDriveFileId(text);
      if(parsed) return parsed;
    }
  }
  return "";
}

export function parseGoogleDriveFileId(value) {
  const text=String(value || "").trim();
  if (/^[A-Za-z0-9_-]{20,}$/.test(text)) return text;
  const patterns=[
    /\/file\/d\/([A-Za-z0-9_-]{20,})/,
    /\/(?:document|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]{20,})/,
    /[?&]id=([A-Za-z0-9_-]{20,})/,
    /\/d\/([A-Za-z0-9_-]{20,})/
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
  const byFileId = new Map();
  books.forEach((book) => {
    const key = `${normalize(book.grade)}|${normalize(book.title)}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(book);
    if (book.fileId) {
      if (!byFileId.has(book.fileId)) byFileId.set(book.fileId, []);
      byFileId.get(book.fileId).push(book);
    }
  });
  const usedBookIds = new Set();
  const reconciled = driveFiles.map((file) => {
    const title = file.name.replace(/\.pdf$/i, "");
    const key = `${normalize(file.grade)}|${normalize(title)}`;
    const recordsForFile = byFileId.get(file.fileId) || [];
    const book = recordsForFile.find((candidate) => !usedBookIds.has(candidate.id))
      || byKey.get(key)?.find((candidate) => !usedBookIds.has(candidate.id));
    if (book) {
      usedBookIds.add(book.id);
      recordsForFile.forEach((candidate) => usedBookIds.add(candidate.id));
    }
    const grade = book?.grade || file.grade;
    return {
      ...book,
      id: book?.id || `drive-${file.fileId}`,
      title: book?.title || title,
      grade,
      gradeNumber: gradeNames.findIndex((gradeName) => normalize(gradeName) === normalize(grade)) + 1,
      subject: book?.subject || "غير مصنف",
      term: book?.term || "غير محدد",
      type: book?.type || "غير محدد",
      format: book?.format || "pdf",
      cover: book?.cover || recordsForFile.find((candidate) => candidate.cover)?.cover || null,
      fileId: file.fileId,
      fileSource: "drive",
      fileStatus: "source-listed",
      metadataStatus: book ? "matched" : "missing",
      sourceName: file.name
    };
  });
  return [
    ...reconciled,
    ...books.filter((book) => !usedBookIds.has(book.id)).map((book) => ({
      ...book,
      gradeNumber:book.gradeNumber || gradeNames.findIndex((gradeName) => normalize(gradeName) === normalize(book.grade)) + 1,
      fileSource:book.fileSource || "drive",
      fileStatus:book.fileStatus || "source-unverified",
      metadataStatus:"catalog-only",
      sourceName:book.sourceName || `${book.title}.pdf`
    }))
  ];
}

export function coverMarkup(book) {
  const title = escapeHTML(book.title || "كتاب مدرسي");
  const bookId = escapeHTML(book.id || "");
  const subject = availableMetadataValue(book.subject);
  const grade = availableMetadataValue(book.grade);
  return book.cover
    ? `<img loading="lazy" decoding="async" data-cover-book-id="${bookId}" src="${escapeHTML(book.cover)}" alt="غلاف ${title}">`
    : `<div class="cover-fallback" data-cover-book-id="${bookId}" role="img" aria-label="غلاف ${title}"><span class="cover-title">${title}</span>${subject?`<span class="cover-subject">${escapeHTML(subject)}</span>`:""}${grade?`<span class="cover-grade">${escapeHTML(displayGrade(grade))}</span>`:""}</div>`;
}
