// Clientes de los Web Workers con tiempo límite. Si el navegador no admite
// workers de módulo, el motor corre en el hilo principal (misma lógica).

const ENGINE_URL = new URL("../engine-worker.js", import.meta.url);
const EXCEL_URL = new URL("../excel-worker.js", import.meta.url);

class WorkerClient {
  constructor(url, options, label) {
    this.url = url;
    this.options = options;
    this.label = label;
    this.seq = 0;
    this.pending = new Map();
    this.worker = null;
  }

  start() {
    this.worker = new Worker(this.url, this.options);
    this.worker.addEventListener("message", (event) => {
      const { id, ok, result, error } = event.data || {};
      const entry = this.pending.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(id);
      if (ok) entry.resolve(result);
      else entry.reject(Object.assign(new Error(error?.message || "Error"), error || {}));
    });
    this.worker.addEventListener("error", (event) => {
      event.preventDefault?.();
      this.failAll(Object.assign(new Error(`No se pudo iniciar el procesamiento (${this.label}).`), { code: "WORKER_FAILED" }));
    });
    return this;
  }

  failAll(error) {
    for (const [, entry] of this.pending) { clearTimeout(entry.timer); entry.reject(error); }
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
  }

  call(method, args = {}, { timeout = 60000, transfer = [] } = {}) {
    if (!this.worker) this.start();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.failAll(Object.assign(new Error("El procesamiento tardó demasiado y se canceló. Probá con un archivo más chico."), { code: "TIMEOUT" }));
        reject(Object.assign(new Error("El procesamiento tardó demasiado y se canceló. Probá con un archivo más chico."), { code: "TIMEOUT" }));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.worker.postMessage({ id, method, args }, transfer);
    });
  }

  terminate() {
    this.failAll(Object.assign(new Error("Cancelado."), { code: "CANCELLED" }));
  }
}

/** Motor de conteo: worker de módulo con respaldo en el hilo principal. */
export class EngineClient {
  constructor() {
    this.client = null;
    this.local = null;
    this.mode = "worker";
  }

  async useLocal() {
    if (!this.local) {
      const { EngineHost } = await import("../core/engine-host.js");
      this.local = new EngineHost();
    }
    this.mode = "main-thread";
    return this.local;
  }

  async call(method, args, options) {
    if (this.mode === "worker") {
      try {
        if (!this.client) this.client = new WorkerClient(ENGINE_URL, { type: "module" }, "motor de conteo").start();
        return await this.client.call(method, args, options);
      } catch (error) {
        if (error.code !== "WORKER_FAILED") throw error;
        this.client = null;
        await this.useLocal();
        if (method !== "loadDelimited" && method !== "loadRecords" && method !== "reset") throw Object.assign(new Error("Se reinició el procesamiento: volvé a importar el archivo."), { code: "NO_FILE" });
      }
    }
    const host = await this.useLocal();
    try {
      return host[method](args);
    } catch (error) {
      throw Object.assign(error, { code: error.code || "ERROR" });
    }
  }
}

/** Lector de Excel (worker clásico con SheetJS). */
export class ExcelClient {
  constructor() { this.client = null; }
  call(method, args, options) {
    if (!this.client) this.client = new WorkerClient(EXCEL_URL, undefined, "lector de Excel").start();
    return this.client.call(method, args, options);
  }
  reset() {
    this.client?.terminate();
    this.client = null;
  }
}

/** ¿Está la librería SheetJS en el servidor? */
export async function sheetJsAvailable() {
  try {
    const response = await fetch("/vendor/sheetjs/xlsx.full.min.js", { method: "HEAD", cache: "no-store" });
    const type = response.headers.get("content-type") || "";
    return response.ok && /javascript/.test(type);
  } catch {
    return false;
  }
}
