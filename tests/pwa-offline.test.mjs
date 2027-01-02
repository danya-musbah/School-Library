import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import {
  deleteOfflineBook,
  getOfflineBook,
  listOfflineBooks,
  saveOfflineBook
} from "../js/offline-books.js";
import { blobToArrayBuffer, blobToText, blobToUint8Array, validatePDFBlob } from "../js/pdf-validation.js";
import { isStandaloneMode, supportsIOSInstallGuide } from "../js/pwa-state.js";
import { isIOSLike, startPDFDownload } from "../js/pdf-actions.js";

class MemoryDatabase {
  constructor() {
    this.records = new Map();
    this.objectStoreNames = { contains:() => true };
  }
  close() {}
  transaction() {
    const database=this;
    const transaction={};
    transaction.objectStore=()=>({
      put(value,key) { return database.request(transaction,()=>database.records.set(key,value),key); },
      get(key) { return database.request(transaction,()=>database.records.get(key)); },
      getAll() { return database.request(transaction,()=>[...database.records.values()]); },
      delete(key) { return database.request(transaction,()=>database.records.delete(key)); }
    });
    return transaction;
  }
  request(transaction, operation, result) {
    const request={};
    queueMicrotask(()=>{
      try {
        request.result=operation();
        if (result !== undefined) request.result=result;
        request.onsuccess?.();
        transaction.oncomplete?.();
      } catch(error) {
        transaction.error=error;
        transaction.onerror?.();
      }
    });
    return request;
  }
}

class MemoryIndexedDB {
  constructor() {
    this.database=new MemoryDatabase();
  }
  open() {
    const request={ result:this.database };
    queueMicrotask(()=>request.onsuccess?.());
    return request;
  }
}

test("offline PDF validation accepts complete PDFs and rejects non-PDF or incomplete bytes", async () => {
  const valid=new Blob(["%PDF-1.7\nsample document\n%%EOF"]);
  assert.equal(await validatePDFBlob(valid),valid);
  const fixture=await readFile(new URL("../test-real.pdf",import.meta.url));
  assert.equal((await validatePDFBlob(new Blob([fixture]))).size,fixture.byteLength);
  await assert.rejects(validatePDFBlob(new Blob(["<html>login required</html>"])),/valid PDF/);
  await assert.rejects(validatePDFBlob(new Blob(["%PDF-1.7\ntruncated"])),/valid PDF/);
});

test("PDF Blob conversion supports arrayBuffer and FileReader fallback", async () => {
  const bytes=new Uint8Array([37,80,68,70,45,37,37,69,79,70]);
  const blob=new Blob([bytes]);
  assert.deepEqual(new Uint8Array(await blobToArrayBuffer(blob)),bytes);
  assert.deepEqual(await blobToUint8Array(blob),bytes);
  assert.equal(await blobToText(blob),"%PDF-%%EOF");
});

test("IndexedDB offline book save, list, duplicate replacement, read, and delete work", async (context) => {
  const original=globalThis.indexedDB;
  Object.defineProperty(globalThis,"indexedDB",{ configurable:true, value:new MemoryIndexedDB() });
  context.after(()=>{
    if (original === undefined) delete globalThis.indexedDB;
    else Object.defineProperty(globalThis,"indexedDB",{ configurable:true, value:original });
  });

  const book={ id:"test-book", title:"اختبار PDF", fileId:"test-drive-id" };
  const pdf=new Blob(["%PDF-1.7\nfirst copy\n%%EOF"]);
  await saveOfflineBook(book,pdf);
  assert.equal((await getOfflineBook(book.id)).blob.size,pdf.size);
  assert.ok((await getOfflineBook(book.id)).bytes instanceof ArrayBuffer);
  assert.deepEqual(await listOfflineBooks(),[{
    id:book.id,
    title:book.title,
    size:pdf.size,
    savedAt:(await getOfflineBook(book.id)).savedAt
  }]);

  await saveOfflineBook(book,new Blob(["%PDF-1.7\nreplacement\n%%EOF"]));
  assert.equal((await listOfflineBooks()).length,1);
  await assert.rejects(saveOfflineBook({ id:"bad-book" },new Blob(["not a PDF"])),/PDF/);
  await deleteOfflineBook(book.id);
  assert.deepEqual(await listOfflineBooks(),[]);
});

test("standalone and iOS install-state detection use platform capabilities", () => {
  assert.equal(isStandaloneMode({ matchMedia:()=>({ matches:true }), navigator:{} }),true);
  assert.equal(isStandaloneMode({ matchMedia:()=>({ matches:false }), navigator:{ standalone:true } }),true);
  assert.equal(isStandaloneMode({ matchMedia:()=>({ matches:false }), navigator:{ standalone:false } }),false);
  assert.equal(supportsIOSInstallGuide({ navigator:{ userAgent:"Mozilla/5.0 (iPhone)", platform:"iPhone" } }),true);
  assert.equal(supportsIOSInstallGuide({ navigator:{ userAgent:"Mozilla/5.0 (Macintosh)", platform:"MacIntel", maxTouchPoints:5 } }),true);
  assert.equal(supportsIOSInstallGuide({ navigator:{ userAgent:"Mozilla/5.0 (Windows)", platform:"Win32" } }),false);
});

test("PDF actions use browser navigation on iOS and direct download anchors elsewhere", () => {
  assert.equal(isIOSLike({ navigator:{ userAgent:"Mozilla/5.0 (iPhone)", platform:"iPhone" } }),true);
  assert.equal(isIOSLike({ navigator:{ userAgent:"Mozilla/5.0 (Windows)", platform:"Win32" } }),false);
  let assigned="";
  let opened="";
  const browserEnvironment={
    navigator:{ userAgent:"Mozilla/5.0 (iPhone)", platform:"iPhone" },
    open:(url)=>{ opened=url; return { opener:null }; },
    location:{ assign:(url)=>{ assigned=url; } }
  };
  assert.equal(startPDFDownload({
    url:"https://library.example/api/pdf/book?download=1",
    filename:"book.pdf",
    isIOS:true,
    environment:browserEnvironment
  }),"browser");
  assert.equal(opened,"https://library.example/api/pdf/book?download=1");
  assert.equal(assigned,"");

  let clicked=false;
  const anchor={
    download:"",
    href:"",
    rel:"",
    hidden:false,
    click:()=>{ clicked=true; },
    remove:()=>{}
  };
  const document={
    createElement:()=>anchor,
    body:{ append:()=>{} }
  };
  assert.equal(startPDFDownload({
    url:"https://library.example/api/pdf/book?download=1",
    filename:"book.pdf",
    isIOS:false,
    environment:{ document }
  }),"download");
  assert.equal(clicked,true);
  assert.equal(anchor.download,"book.pdf");
});

test("catalog URL candidates cover module, PWA location, and root paths", async () => {
  const source=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
  assert.ok(source.includes('new URL(`../${filename}`,import.meta.url)'));
  assert.ok(source.includes('new URL(`./${filename}`,location.href)'));
  assert.ok(source.includes('new URL(`/${filename}`,location.origin)'));
  assert.ok(source.includes('readJSONWithFallback(catalogURLCandidates("books.json"), "فهرس الكتب")'));
});

test("actual download URL bypasses the catalog-dependent PDF proxy for Drive books", async () => {
  const source=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
  assert.ok(source.includes('new URL("https://drive.usercontent.google.com/download")'));
  assert.ok(source.includes('url.searchParams.set("id",fileId)'));
  assert.ok(source.includes('url.searchParams.set("export","download")'));
  assert.ok(source.includes('url.searchParams.set("confirm","t")'));
});

test("manifest has the requested identity, standalone scope, and existing icon files", async () => {
  const manifest=JSON.parse(await readFile(new URL("../manifest.json",import.meta.url),"utf8"));
  const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
  assert.equal(manifest.name,"مكتبة رواد العلم");
  assert.equal(manifest.short_name,"مكتبة رواد العلم");
  assert.equal(manifest.lang,"ar");
  assert.equal(manifest.dir,"rtl");
  assert.equal(manifest.display,"standalone");
  assert.equal(manifest.orientation,"portrait");
  assert.equal(manifest.start_url,"./");
  assert.equal(manifest.scope,"./");
  assert.match(html,/apple-mobile-web-app-capable" content="yes"/);
  assert.match(html,/apple-mobile-web-app-title" content="مكتبة رواد العلم"/);
  assert.match(html,/apple-mobile-web-app-status-bar-style" content="black-translucent"/);
  const appleIcon=await readFile(new URL("../assets/icons/icon-180.png",import.meta.url));
  assert.equal(appleIcon.readUInt32BE(16),180);
  assert.equal(appleIcon.readUInt32BE(20),180);

  for (const [size,purpose] of [[192,"any"],[512,"any maskable"]]) {
    const icon=manifest.icons.find((entry)=>entry.sizes===`${size}x${size}`);
    assert.ok(icon);
    assert.equal(icon.purpose,purpose);
    const bytes=await readFile(new URL(`../${icon.src}`,import.meta.url));
    assert.deepEqual([...bytes.subarray(0,8)],[137,80,78,71,13,10,26,10]);
    assert.equal(bytes.readUInt32BE(16),size);
    assert.equal(bytes.readUInt32BE(20),size);
  }
});

test("service worker waits for explicit activation and only removes its own old caches", async () => {
  const source=await readFile(new URL("../sw.js",import.meta.url),"utf8");
  const listeners=new Map();
  const initialCaches=["pioneers-library-v24","unrelated-app-v3","pioneers-library-v26"];
  const deleted=[];
  let skipWaitingCalls=0;
  let claimed=false;
  let precached=[];
  const self={
    location:{ origin:"https://library.example" },
    clients:{ claim:async()=>{claimed=true;} },
    addEventListener:(type,listener)=>listeners.set(type,listener),
    skipWaiting:()=>{skipWaitingCalls++;}
  };
  const caches={
    open:async()=>({ addAll:async(assets)=>{precached=assets;} }),
    keys:async()=>[...initialCaches,"pioneers-library-v25","pioneers-library-v27","pioneers-library-v28"],
    delete:async(key)=>{deleted.push(key);}
  };
  vm.runInNewContext(source,{ self,caches,URL,Promise,Response,console,fetch:globalThis.fetch });

  let installed;
  listeners.get("install")({ waitUntil:(promise)=>{installed=promise;} });
  await installed;
  assert.equal(skipWaitingCalls,0);
  assert.ok(precached.includes("./js/pdf-validation.js"));
  assert.ok(precached.includes("./css/style.css?v=14"));
  assert.ok(!precached.some((asset)=>asset.toLowerCase().endsWith(".pdf")));
  const books=JSON.parse(await readFile(new URL("../books.json",import.meta.url),"utf8"));
  for(const book of books.filter((record)=>record.subject==="القرآن الكريم")){
    assert.ok(precached.includes(`./${book.cover}`),`service worker must precache ${book.cover}`);
  }

  let pdfRequestHandled=false;
  listeners.get("fetch")({
    request:{ method:"GET", url:"https://library.example/assets/pdfs/quran-grade-8.pdf" },
    respondWith:()=>{pdfRequestHandled=true;}
  });
  assert.equal(pdfRequestHandled,false,"PDFs must not be cached automatically by the service worker");
  listeners.get("fetch")({
    request:{ method:"GET", url:"https://library.example/api/pdf/test-book?download=1" },
    respondWith:()=>{pdfRequestHandled=true;}
  });
  assert.equal(pdfRequestHandled,false,"PDF proxy requests must bypass the service worker");

  listeners.get("message")({ data:{ type:"SKIP_WAITING" } });
  assert.equal(skipWaitingCalls,1);

  let activated;
  listeners.get("activate")({ waitUntil:(promise)=>{activated=promise;} });
  await activated;
  assert.deepEqual(deleted,["pioneers-library-v24","pioneers-library-v26","pioneers-library-v25","pioneers-library-v27","pioneers-library-v28"]);
  assert.equal(claimed,true);
});

test("dark theme uses the restrained nighttime palette with warm lamp glows", async () => {
  const stylesheet=await readFile(new URL("../css/style.css",import.meta.url),"utf8");
  for (const token of ["#111A18","#202E29","#F0F2ED","#B4C0B8","#93B69C","#A18AB8","#B9A36B","#34453D"]) {
    assert.ok(stylesheet.includes(token),`missing dark theme color ${token}`);
  }
  assert.ok(stylesheet.includes('--input-bg:#1B2924'));
  assert.ok(stylesheet.includes('--footer-background:#192522'));
  assert.ok(stylesheet.includes("rgba(255,193,76,.09)"));
  assert.ok(stylesheet.includes("body::before"));
  assert.ok(!stylesheet.includes("rgba(242,201,109"));
  assert.ok(!stylesheet.includes("rgba(214,166,76"));
});

test("the site defaults to light and preserves an explicit saved theme", async () => {
  const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
  const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
  assert.match(html,/localStorage\.getItem\("theme"\)/);
  assert.match(html,/savedTheme==="dark"\|\|savedTheme==="light"\?savedTheme:"light"/);
  assert.ok(app.includes('const isDarkTheme=()=>document.documentElement.dataset.theme==="dark"'));
  assert.ok(!app.includes("document.documentElement.dataset.theme!==\"light\"&&systemTheme.matches"));
});

test("number and date formatting explicitly uses Latin digits", async () => {
  const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
  assert.ok(app.includes('toLocaleString("en-US-u-nu-latn")'));
  assert.ok(app.includes('toLocaleDateString("en-US-u-nu-latn")'));
  assert.ok(!app.includes('toLocaleDateString("ar")'));
});
