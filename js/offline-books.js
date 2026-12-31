import { blobToArrayBuffer, validatePDFBlob } from "./pdf-validation.js";

const DATABASE_NAME = "pioneers-library-offline-books";
const STORE_NAME = "books";

function openDatabase() {
  if (!globalThis.indexedDB) {
    return Promise.reject(new Error("IndexedDB is unavailable in this browser."));
  }

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open offline book storage."));
    request.onblocked = () => reject(new Error("Offline book storage upgrade is blocked."));
  });
}

function transact(mode, action) {
  return openDatabase().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, mode);
    let result;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      database.close();
      reject(error);
    };

    transaction.oncomplete = () => {
      if (settled) return;
      settled = true;
      database.close();
      resolve(result);
    };
    transaction.onerror = () => fail(transaction.error || new Error("Offline book storage failed."));
    transaction.onabort = () => fail(transaction.error || new Error("Offline book storage transaction was aborted."));

    try {
      const request = action(transaction.objectStore(STORE_NAME));
      if (request) {
        request.onsuccess = () => { result = request.result; };
        request.onerror = () => fail(request.error || new Error("Offline book storage request failed."));
      }
    } catch (error) {
      fail(error);
    }
  }));
}

export function getOfflineBook(bookId) {
  return transact("readonly", (store) => store.get(bookId)).then((record) => {
    if (!record) return record;
    if (record.bytes instanceof ArrayBuffer) {
      return { ...record, blob:new Blob([record.bytes], { type:"application/pdf" }) };
    }
    return record;
  });
}

export function saveOfflineBook(book, blob) {
  if (!book?.id || !(blob instanceof Blob) || blob.size === 0) {
    return Promise.reject(new Error("A book ID and non-empty PDF are required."));
  }

  const validation = validatePDFBlob(blob);
  return validation.then(() => blobToArrayBuffer(blob)).then((bytes) => transact("readwrite", (store) => store.put({
    id:book.id,
    title:book.title,
    fileId:book.fileId || null,
    size:blob.size,
    savedAt:new Date().toISOString(),
    bytes
  }, book.id))).then(async () => {
    const saved = await getOfflineBook(book.id);
    if (!saved || !(saved.blob instanceof Blob) || saved.blob.size !== blob.size) {
      throw new Error("The saved PDF could not be verified in offline storage.");
    }
    try {
      await validatePDFBlob(saved.blob);
    } catch (error) {
      try {
        await deleteOfflineBook(book.id);
      } catch (cleanupError) {
        console.error("Could not remove a corrupted PDF from offline storage.", { bookId:book.id, cleanupError });
      }
      throw error;
    }
    return saved;
  });
}

export function deleteOfflineBook(bookId) {
  return transact("readwrite", (store) => store.delete(bookId));
}

export function listOfflineBooks() {
  return transact("readonly", (store) => store.getAll()).then((books) => books.map((book) => ({
    id:book.id,
    title:book.title,
    size:book.size,
    savedAt:book.savedAt
  })));
}
