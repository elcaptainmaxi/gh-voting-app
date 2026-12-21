// Historial de conteos en IndexedDB (local al navegador y a la dirección del sitio).
// Cada entrada guarda resultados, totales, metadatos del archivo y reglas.
// NO guarda usuarios, comentarios ni el contenido del archivo.

const DB_NAME = "ghny-tiktok-counter";
const STORE = "counts";
const MAX_ENTRIES = 300;
export const HISTORY_SCHEMA = 1;

function promisify(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

class MemoryStore {
  constructor() { this.items = new Map(); this.persistent = false; }
  async list() { return [...this.items.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
  async get(id) { return this.items.get(id) || null; }
  async put(entry) { this.items.set(entry.id, entry); return entry; }
  async delete(id) { this.items.delete(id); }
  async clear() { this.items.clear(); }
}

class IndexedStore {
  constructor(db) { this.db = db; this.persistent = true; }
  tx(mode) { return this.db.transaction(STORE, mode).objectStore(STORE); }
  async list() {
    const all = await promisify(this.tx("readonly").getAll());
    return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async get(id) { return (await promisify(this.tx("readonly").get(id))) || null; }
  async put(entry) { await promisify(this.tx("readwrite").put(entry)); return entry; }
  async delete(id) { await promisify(this.tx("readwrite").delete(id)); }
  async clear() { await promisify(this.tx("readwrite").clear()); }
}

export async function openHistoryStore() {
  if (!("indexedDB" in window)) return new MemoryStore();
  try {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("createdAt", "createdAt");
        store.createIndex("fileHash", "file.sha256");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("IndexedDB bloqueado"));
    });
    return new IndexedStore(db);
  } catch {
    return new MemoryStore();
  }
}

export async function addEntry(store, entry) {
  await store.put(entry);
  const all = await store.list();
  for (const old of all.slice(MAX_ENTRIES)) await store.delete(old.id);
  return entry;
}

export function newId() {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Valida una entrada importada desde JSON (estructura mínima, sin datos personales extra). */
export function sanitizeImportedEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.id !== "string" || typeof raw.createdAt !== "string" || !Array.isArray(raw.results)) return null;
  const text = (v, max = 300) => (typeof v === "string" ? v.slice(0, max) : "");
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    schema: HISTORY_SCHEMA,
    id: text(raw.id, 80),
    createdAt: text(raw.createdAt, 40),
    kind: raw.kind === "reprocesamiento" ? "reprocesamiento" : "nuevo",
    reason: text(raw.reason),
    parentId: text(raw.parentId, 80) || null,
    file: { name: text(raw.file?.name), format: text(raw.file?.format, 60), size: num(raw.file?.size), sha256: text(raw.file?.sha256, 64), sheet: text(raw.file?.sheet, 120) || null },
    mapping: raw.mapping && typeof raw.mapping === "object" ? Object.fromEntries(Object.entries(raw.mapping).map(([k, v]) => [text(k, 40), text(v, 200)])) : {},
    counts: Object.fromEntries(Object.entries(raw.counts || {}).map(([k, v]) => [text(k, 40), num(v)])),
    results: raw.results.slice(0, 500).map((r) => ({ name: text(r.name, 200), votes: num(r.votes), pct: num(r.pct), rank: num(r.rank) })),
    rules: raw.rules && typeof raw.rules === "object" ? raw.rules : {},
    preset: text(raw.preset, 30),
    rulesSummary: Array.isArray(raw.rulesSummary) ? raw.rulesSummary.slice(0, 20).map((x) => text(x)) : [],
    participantsText: text(raw.participantsText, 20000),
    engineVersion: text(raw.engineVersion, 40),
    mode: text(raw.mode, 20),
  };
}
