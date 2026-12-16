const DATABASE_NAME = "pioneers-library-cover-cache";
const STORE_NAME = "page-one-covers";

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
    request.onerror = () => reject(request.error || new Error("Could not open the cover cache."));
    request.onblocked = () => reject(new Error("The cover cache upgrade is blocked."));
  });
}

export async function getCachedCover(key) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).get(key);
    let value = null;

    request.onsuccess = () => {
      if (typeof request.result === "string") value = request.result;
    };
    request.onerror = () => {
      database.close();
      reject(request.error || new Error("Could not read the cover cache."));
    };
    transaction.oncomplete = () => {
      database.close();
      resolve(value);
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error || new Error("Could not read the cover cache."));
    };
    transaction.onabort = () => {
      database.close();
      reject(transaction.error || new Error("The cover cache read was aborted."));
    };
  });
}

export async function storeCachedCover(key, dataURL) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put(dataURL, key);
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error || new Error("Could not save the cover cache."));
    };
    transaction.onabort = () => {
      database.close();
      reject(transaction.error || new Error("The cover cache write was aborted."));
    };
  });
}
