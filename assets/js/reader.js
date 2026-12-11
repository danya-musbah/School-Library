const PDFJS_MODULE = new URL("../vendor/pdfjs/pdf.min.mjs", import.meta.url).href;
const PDFJS_WORKER = new URL("../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;

export class Reader {
  constructor({ pdfUrl, page = 1, externalPreview = false, onStatus = () => {}, onPage = () => {},
    stage = null, frame = null, flip = null, canvas = null, nextCanvas = null, modeButton = null } = {}) {
    this.pdfUrl = pdfUrl;
    this.externalPreview = externalPreview;
    this.page = Math.max(1, Number(page) || 1);
    this.onStatus = onStatus;
    this.onPage = onPage;
    this.mode = "standard";
    this.zoom = 1;
    this.pdf = null;
    this.loading = null;
    this.destroyed = false;
    this.renderToken = 0;
    this.renderPromise = null;
    this.renderTasks = [];
    this.pointerStart = null;
    this.stage = stage || document.querySelector("#reader-stage");
    this.frame = frame || document.querySelector("#pdf-frame");
    this.flip = flip || document.querySelector("#flip-view");
    this.canvas = canvas || document.querySelector("#flip-canvas");
    this.nextCanvas = nextCanvas || document.querySelector("#flip-canvas-next");
    this.modeButton = modeButton;
  }

  mount() {
    this.frame.hidden = false;
    this.flip.hidden = true;
    if (this.externalPreview) {
      this.onStatus("إذا طلب Google تسجيل الدخول، فتأكد من مشاركة الملف مع أي شخص لديه الرابط بصفة مشاهد.");
      this.frame.src = this.pdfUrl;
      return;
    }
    this.frame.src = `${this.pdfUrl}#page=${this.page}&toolbar=1&navpanes=0`;
    this.onStatus("يعرض الملف باستخدام قارئ PDF في المتصفح.");
    this.onPage(this.page, null);
    this.frame.addEventListener("load", () => {
      if (!this.destroyed) this.onStatus("إذا لم يظهر الملف، استخدم زر التنزيل أو افتحه في قارئ PDF.");
    }, { once: true });
  }

  async loadPDF() {
    if (this.externalPreview) throw new Error("وضع الكتاب غير متاح لمعاينة Google Drive.");
    if (this.pdf) return this.pdf;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      this.onStatus("جارٍ تحميل محرك وضع الكتاب…");
      try {
        const pdfjs = await import(PDFJS_MODULE);
        pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
        const task = pdfjs.getDocument(this.pdfUrl);
        this.pdf = await task.promise;
        this.onPage(this.page, this.pdf.numPages);
        return this.pdf;
      } catch (error) {
        this.onStatus("تعذر تحميل وضع الكتاب؛ يمكنك متابعة القراءة في وضع PDF العادي.");
        throw error;
      } finally { this.loading = null; }
    })();
    return this.loading;
  }

  async toggleMode() {
    if (this.externalPreview) {
      this.onStatus("استخدم أدوات المعاينة المضمنة في Google Drive.");
      return;
    }
    if (this.mode === "flip") {
      this.mode = "standard";
      this.flip.hidden = true;
      this.frame.hidden = false;
      if (this.modeButton) this.modeButton.textContent = "وضع الكتاب";
      this.frame.src = `${this.pdfUrl}#page=${this.page}&toolbar=1&navpanes=0`;
      this.onStatus("يعرض الملف باستخدام قارئ PDF في المتصفح.");
      return;
    }
    try {
      await this.loadPDF();
      this.mode = "flip";
      this.frame.hidden = true;
      this.flip.hidden = false;
      if (this.modeButton) this.modeButton.textContent = "قارئ PDF";
      this.stage.onpointerdown = (event) => { this.pointerStart = event.clientX; };
      this.stage.onpointerup = (event) => {
        if (this.pointerStart === null) return;
        const delta = event.clientX - this.pointerStart;
        this.pointerStart = null;
        if (Math.abs(delta) > 45) this.goTo(this.page + (delta < 0 ? 1 : -1));
      };
      await this.renderPage();
    } catch { this.switchToStandard("تعذر تحميل وضع الكتاب أو عرض الصفحة؛ يمكنك متابعة القراءة في وضع PDF العادي."); }
  }

  switchToStandard(message) {
    this.mode = "standard";
    this.renderToken += 1;
    this.renderTasks.forEach((task) => task.cancel());
    this.renderTasks = [];
    this.flip.hidden = true;
    this.frame.hidden = false;
    this.stage.onpointerdown = null;
    this.stage.onpointerup = null;
    if (this.modeButton) this.modeButton.textContent = "وضع الكتاب";
    this.frame.src = `${this.pdfUrl}#page=${this.page}&toolbar=1&navpanes=0`;
    this.onStatus(message);
  }

  async renderPage(direction = "") {
    if (!this.pdf || this.destroyed) return;
    const token = ++this.renderToken;
    const previous = this.renderPromise;
    this.renderTasks.forEach((task) => task.cancel());
    this.renderTasks = [];
    this.onStatus(`جارٍ عرض الصفحة ${this.page} من ${this.pdf.numPages}…`);
    const job = (async () => {
      if (previous) await previous.catch(() => {});
      if (token !== this.renderToken || this.destroyed) return;
      const spread = this.page > 1 && this.page < this.pdf.numPages && this.stage.clientWidth >= 760;
      this.flip.classList.toggle("single-page", !spread);
      this.nextCanvas.hidden = !spread;
      this.flip.classList.remove("turn-next", "turn-prev");
      if (direction) this.flip.classList.add(direction === "next" ? "turn-next" : "turn-prev");
      const pages = [this.page, ...(spread ? [this.page + 1] : [])];
      try {
        await Promise.all(pages.map(async (pageNumber, index) => {
          const page = await this.pdf.getPage(pageNumber);
          if (token !== this.renderToken || this.destroyed) return;
          const initial = page.getViewport({ scale: 1 });
          const availableWidth = Math.max(280, (this.stage.clientWidth - (spread ? 58 : 36)) / (spread ? 2 : 1));
          const availableHeight = Math.max(260, this.stage.clientHeight - 28);
          const scale = Math.min(availableWidth / initial.width, availableHeight / initial.height, 1.6) * this.zoom;
          const viewport = page.getViewport({ scale });
          const canvas = index === 0 ? this.canvas : this.nextCanvas;
          const context = canvas.getContext("2d", { alpha: false });
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          const task = page.render({ canvasContext: context, viewport });
          this.renderTasks.push(task);
          try { await task.promise; }
          finally {
            page.cleanup();
            this.renderTasks = this.renderTasks.filter((candidate) => candidate !== task);
          }
        }));
      } catch (error) {
        if (token !== this.renderToken || error?.name === "RenderingCancelledException") return;
        throw error;
      }
      if (token !== this.renderToken || this.destroyed) return;
      this.onStatus(`صفحة ${this.page} من ${this.pdf.numPages}`);
      this.onPage(this.page, this.pdf.numPages);
    })();
    this.renderPromise = job;
    await job;
  }

  turn(direction) {
    const step = this.page === 1 || this.stage.clientWidth < 760 ? 1 : 2;
    this.goTo(this.page + direction * step);
  }

  zoomBy(delta) {
    if (this.externalPreview) return;
    this.zoom = Math.max(0.7, Math.min(2, this.zoom + delta));
    if (this.mode === "flip" && this.pdf) this.renderPage().catch(() => this.switchToStandard("تعذر تكبير الصفحة؛ تمت العودة إلى قارئ PDF."));
    else this.frame.src = `${this.pdfUrl}#page=${this.page}&zoom=${Math.round(this.zoom * 100)}&toolbar=1&navpanes=0`;
  }

  async goTo(page) {
    if (this.externalPreview) return;
    const next = Math.max(1, Math.min(Number(page) || 1, this.pdf?.numPages || Number.MAX_SAFE_INTEGER));
    if (next === this.page && this.mode !== "flip") return;
    const direction = next > this.page ? "next" : "prev";
    this.page = next;
    if (this.mode === "flip" && this.pdf) {
      this.onPage(this.page, this.pdf.numPages);
      try { await this.renderPage(direction); }
      catch { this.switchToStandard("تعذر عرض الصفحة؛ تمت العودة إلى قارئ PDF."); }
    }
    else {
      this.frame.src = `${this.pdfUrl}#page=${this.page}&toolbar=1&navpanes=0`;
      this.onPage(this.page, this.pdf?.numPages ?? null);
    }
    const bookId = location.hash.match(/^#\/book\/([^?]+)/)?.[1];
    if (bookId) history.replaceState(null, "", `${location.pathname}${location.search}#/book/${bookId}?page=${this.page}`);
  }

  destroy() {
    this.destroyed = true;
    this.renderToken += 1;
    this.renderTasks.forEach((task) => task.cancel());
    this.frame.src = "about:blank";
    this.pdf?.destroy();
    this.pdf = null;
    this.stage.onpointerdown = null;
    this.stage.onpointerup = null;
    const context = this.canvas.getContext("2d");
    context?.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.nextCanvas.getContext("2d")?.clearRect(0, 0, this.nextCanvas.width, this.nextCanvas.height);
  }
}
