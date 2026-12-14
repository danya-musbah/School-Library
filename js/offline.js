const DB_NAME = "pioneers-library";
const DB_VERSION = 1;
const STORE = "offline-books";

function openDB() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) return reject(new Error("IndexedDB غير متاح في هذا المتصفح."));
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function tx(mode, operation) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, mode);
    const store = transaction.objectStore(STORE);
    let result;
    try { result = operation(store); } catch (error) { reject(error); return; }
    transaction.oncomplete = () => { db.close(); resolve(result?.result ?? result); };
    transaction.onerror = () => { db.close(); reject(transaction.error); };
  });
}

export async function getOfflineBooks() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, "readonly").objectStore(STORE).getAll();
    request.onsuccess = () => { db.close(); resolve(request.result); };
    request.onerror = () => { db.close(); reject(request.error); };
  });
}

export async function getOfflineBook(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, "readonly").objectStore(STORE).get(id);
    request.onsuccess = () => { db.close(); resolve(request.result); };
    request.onerror = () => { db.close(); reject(request.error); };
  });
}

export async function deleteOfflineBook(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

function resolveBlobText(blob) {
  return blob.text();
}

export async function downloadOfflineBook(book, onProgress = () => {}) {
  if (!book.fileId) throw new Error("لا يوجد معرّف Google Drive متاح لهذا الكتاب.");
  const urls = [
    `https://drive.google.com/uc?export=download&id=${encodeURIComponent(book.fileId)}`,
    `https://drive.google.com/uc?export=download&confirm=t&id=${encodeURIComponent(book.fileId)}`,
    `https://drive.google.com/uc?id=${encodeURIComponent(book.fileId)}&export=download`,
    `https://drive.usercontent.google.com/download?id=${encodeURIComponent(book.fileId)}&export=download&confirm=t`
  ];
  let lastError;
  for (const url of urls) {
    try {
      const response = await fetch(url, { mode:"cors", credentials:"omit" });
      if (!response.ok) throw new Error(`تعذر الوصول إلى الملف (${response.status}).`);
      if (!response.body) throw new Error("المتصفح لا يدعم قياس تقدم التنزيل.");
      const total = Number(response.headers.get("content-length")) || 0;
      const reader = response.body.getReader();
      const chunks = [];
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.byteLength;
        onProgress(total ? Math.min(99, Math.round(received / total * 100)) : 0, received);
      }
      let blob = new Blob(chunks, { type:"application/pdf" });
      if (blob.size < 100) throw new Error("استجابة الملف غير صالحة أو تتطلب تأكيدًا.");
      const prefix = new Uint8Array(await blob.slice(0, 5).arrayBuffer());
      const signature = String.fromCharCode(...prefix);
      if (signature !== "%PDF-") throw new Error("الخادم أعاد صفحة أو رسالة خطأ بدل ملف PDF، وليس ملفًا يمكن حفظه.");
      blob = new Blob([blob], { type:"application/pdf" });
      await saveOfflineBlob(book, blob, "drive");
      onProgress(100, blob.size);
      return blob;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`${lastError?.message || "تعذر التنزيل"} قد تمنع Google Drive التنزيل المباشر بسبب CORS أو صفحة التأكيد.`);
}

export async function saveOfflineBlob(book, blob, source="drive") {
  if (!(blob instanceof Blob)) throw new Error("بيانات الملف غير صالحة.");
  if (blob.type && blob.type !== "application/pdf") {
    blob = new Blob([blob], { type:"application/pdf" });
  }
  const record = { ...book, blob, size:blob.size, downloadedAt:new Date().toISOString(), source };
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(record);
    tx.oncomplete = () => { db.close(); resolve(record); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export async function importOfflineFile(book, file, onProgress = () => {}) {
  if (!file || (file.type && file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf"))) {
    throw new Error("يرجى اختيار ملف PDF صالح.");
  }
  onProgress(100, file.size);
  return saveOfflineBlob(book, file, "manual");
}

export async function storageUsage() {
  if (navigator.storage?.estimate) {
    const estimate = await navigator.storage.estimate();
    return { usage:estimate.usage || 0, quota:estimate.quota || 0 };
  }
  const books = await getOfflineBooks();
  return { usage:books.reduce((sum, book) => sum + (book.size || book.blob?.size || 0),0), quota:0 };
}
