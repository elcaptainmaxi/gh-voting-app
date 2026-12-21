// Estado del motor (archivo importado en memoria + último conteo).
// Se ejecuta dentro del Web Worker; si el navegador no admite workers de módulo,
// la interfaz lo usa directamente en el hilo principal. La API es la misma.
import { readDelimitedFile, ImportError, LIMITS } from "./parse-csv.js";
import { describeTable, runCount } from "./engine.js";
import { detectHeaderRow } from "./columns.js";
import { normalizeHeader } from "./normalize.js";

export class EngineHost {
  constructor() {
    this.table = null;
    this.bytes = null;
  }

  reset() {
    this.table = null;
    this.bytes = null;
    return { ok: true };
  }

  /** Carga un CSV/TSV desde bytes. Conserva los bytes para poder releer con otro separador. */
  loadDelimited({ bytes, delimiter = null, voteCode, name = "Archivo 1" }) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.bytes = view;
    const parsed = readDelimitedFile(view, { delimiter });
    this.table = { kind: "delimited", ...parsed, sources: [{ name, kind: "delimited", rows: parsed.records.length }] };
    return this.describe({ voteCode });
  }

  /** Recarga el CSV en memoria con otro separador. */
  reparseDelimited({ delimiter, voteCode }) {
    if (!this.bytes) throw new ImportError("NO_FILE", "No hay un archivo CSV cargado (o se unieron varias exportaciones).");
    return this.loadDelimited({ bytes: this.bytes, delimiter, voteCode, name: this.table?.sources?.[0]?.name });
  }

  /** Carga registros ya leídos de una planilla (Excel). */
  loadRecords({ records, sheetName, sheets, warnings = [], voteCode, name = "Archivo 1" }) {
    if (!Array.isArray(records) || !records.some((r) => !r.empty)) throw new ImportError("EMPTY_SHEET", `La hoja "${sheetName}" está vacía.`);
    if (records.length > LIMITS.maxRecords) throw new ImportError("TOO_MANY_ROWS", `La hoja supera el máximo de ${LIMITS.maxRecords.toLocaleString("es-AR")} filas.`);
    this.bytes = null;
    this.table = { kind: "spreadsheet", sheetName, sheets, records, warnings, sources: [{ name, kind: "spreadsheet", rows: records.length }] };
    return this.describe({ voteCode });
  }

  /** Agrega otra exportación CSV del mismo video al conteo actual. */
  appendDelimited({ bytes, name, voteCode }) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const parsed = readDelimitedFile(view);
    return this.appendTable({ records: parsed.records, name, kind: "delimited", warnings: parsed.warnings, voteCode });
  }

  /** Agrega otra exportación (Excel ya leído) del mismo video al conteo actual. */
  appendRecords({ records, name, warnings = [], voteCode }) {
    return this.appendTable({ records, name, kind: "spreadsheet", warnings, voteCode });
  }

  /**
   * Une una exportación más: alinea sus columnas por nombre con las del primer archivo
   * y agrega sus filas marcadas con el número de archivo. Los comentarios repetidos
   * entre exportaciones se descartan después, al contar (por ID de comentario o fila idéntica).
   */
  appendTable({ records, name, kind, warnings = [], voteCode }) {
    if (!this.table) throw new ImportError("NO_FILE", "Primero importá un archivo.");
    if (!Array.isArray(records) || !records.some((r) => !r.empty)) throw new ImportError("EMPTY_FILE", `"${name}" está vacío.`);
    const sources = this.table.sources || [{ name: "Archivo 1", rows: this.table.records.length }];
    const baseHeaderRow = this.table.mergeHeaderRow ?? detectHeaderRow(this.table.records).index;
    const baseHeaders = (this.table.records[baseHeaderRow]?.cells || []).map((h) => normalizeHeader(h));
    const newHeaderRow = detectHeaderRow(records).index;
    const newHeaders = (records[newHeaderRow]?.cells || []).map((h) => normalizeHeader(h));
    const used = new Set();
    const map = baseHeaders.map((header) => {
      if (!header) return -1;
      const index = newHeaders.findIndex((h, i) => h === header && !used.has(i));
      if (index >= 0) used.add(index);
      return index;
    });
    const missing = baseHeaders.filter((h, i) => h && map[i] < 0);
    if (missing.length) {
      throw new ImportError("COLUMNS_MISMATCH", `"${name}" no tiene las mismas columnas que el primer archivo (faltan: ${missing.slice(0, 6).join(", ")}). ¿Es una exportación del mismo video y de la misma herramienta?`);
    }
    const total = this.table.records.length + records.length;
    if (total > LIMITS.maxRecords) throw new ImportError("TOO_MANY_ROWS", `Entre todas las exportaciones se supera el máximo de ${LIMITS.maxRecords.toLocaleString("es-AR")} filas.`);
    const index = sources.length;
    if (sources.length === 1) for (const record of this.table.records) record.source = 0;
    for (const record of records.slice(newHeaderRow + 1)) {
      const cells = map.map((i) => (i >= 0 ? record.cells[i] ?? "" : ""));
      this.table.records.push({ cells, line: record.line, empty: record.empty, source: index });
    }
    const extra = newHeaders.filter((h, i) => h && !used.has(i));
    const sourceWarnings = [...warnings];
    if (extra.length) sourceWarnings.push({ code: "EXTRA_COLUMNS", message: `"${name}" tiene columnas que el primer archivo no tiene (${extra.slice(0, 4).join(", ")}); se ignoran.` });
    this.table.mergeHeaderRow = baseHeaderRow;
    this.table.sources = [...sources, { name, kind, rows: records.length }];
    this.table.kind = "merged";
    this.table.warnings = [...(this.table.warnings || []), ...sourceWarnings.map((w) => ({ ...w, message: `${name}: ${w.message}` }))];
    this.bytes = null;
    return this.describe({ headerRow: baseHeaderRow, voteCode });
  }

  describe({ headerRow = null, voteCode = "9009" } = {}) {
    if (!this.table) throw new ImportError("NO_FILE", "No hay un archivo cargado.");
    const info = describeTable(this.table, { headerRow, voteCode });
    return {
      kind: this.table.kind,
      encoding: this.table.encoding || null,
      delimiter: this.table.delimiter || null,
      sheetName: this.table.sheetName || null,
      sheets: this.table.sheets || null,
      importWarnings: this.table.warnings || [],
      recordCount: this.table.records.length,
      sources: this.table.sources || null,
      ...info,
    };
  }

  /** Índice del registro que empieza en (o antes de) una línea del archivo. */
  indexForLine({ line }) {
    if (!this.table) throw new ImportError("NO_FILE", "No hay un archivo cargado.");
    let best = 0;
    for (let i = 0; i < this.table.records.length; i++) {
      if (this.table.records[i].line <= line) best = i;
      else break;
    }
    return best;
  }

  count(options) {
    if (!this.table) throw new ImportError("NO_FILE", "No hay un archivo cargado.");
    return runCount(this.table, options);
  }
}

/** Serializa errores para enviarlos entre el worker y la interfaz. */
export function serializeError(error) {
  return {
    message: error?.message || String(error),
    code: error?.code || "ERROR",
    detection: error?.detection || null,
  };
}
