// Lectura de archivos CSV/TSV con detección de codificación.
// El tokenizador es el MISMO del contador original (comillas, comillas dobles
// escapadas, saltos de línea dentro de celdas, CRLF/LF/CR), con dos agregados:
//  - registra la línea del archivo donde empieza cada registro;
//  - conserva las filas vacías marcadas como "empty" para poder informarlas.
// Filtrando las filas vacías se obtiene exactamente lo que devolvía el original.
import { legacyDetectDelimiter } from "./legacy.js";

export const LIMITS = Object.freeze({
  maxFileBytes: 30 * 1024 * 1024,
  maxRecords: 500000,
  maxColumns: 500,
});

export class ImportError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

/** Decodifica bytes detectando BOM, UTF-8 válido o Windows-1252 (CSV "ANSI" de Excel). */
export function decodeText(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const warnings = [];
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(bytes), encoding: "UTF-16 LE", warnings };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder("utf-16be").decode(bytes), encoding: "UTF-16 BE", warnings };
  }
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { text, encoding: hasBom ? "UTF-8 con BOM" : "UTF-8", warnings };
  } catch {
    const text = new TextDecoder("windows-1252").decode(bytes);
    warnings.push({
      code: "ENCODING_FALLBACK",
      message: "El archivo no es UTF-8 válido. Se leyó como Windows-1252 (CSV \"ANSI\" de Excel). Revisá que tildes y ñ se vean bien en la vista previa; si no, exportá como \"CSV UTF-8\".",
    });
    return { text, encoding: "Windows-1252", warnings };
  }
}

export const DELIMITERS = Object.freeze({ ",": "Coma (,)", ";": "Punto y coma (;)", "\t": "Tabulación", "|": "Barra vertical (|)" });

/** Tokeniza texto delimitado. Lanza ImportError si hay comillas sin cerrar o demasiados registros. */
export function tokenize(text, delimiter) {
  const records = [];
  let row = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let recordLine = 1;
  const pushRecord = () => {
    row.push(cell);
    records.push({ cells: row, line: recordLine, empty: !row.some((x) => x !== "") });
    if (records.length > LIMITS.maxRecords) {
      throw new ImportError("TOO_MANY_ROWS", `El archivo supera el máximo de ${LIMITS.maxRecords.toLocaleString("es-AR")} filas.`);
    }
    if (row.length > LIMITS.maxColumns) {
      throw new ImportError("TOO_MANY_COLUMNS", `Una fila supera el máximo de ${LIMITS.maxColumns} columnas.`);
    }
    row = [];
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted;
    } else if (!quoted && c === delimiter) {
      row.push(cell); cell = "";
    } else if (!quoted && (c === "\n" || c === "\r")) {
      if (c === "\r" && text[i + 1] === "\n") i++;
      pushRecord();
      line++;
      recordLine = line;
    } else {
      if (c === "\n" || (c === "\r" && text[i + 1] !== "\n")) line++;
      cell += c;
    }
  }
  if (quoted) throw new ImportError("UNCLOSED_QUOTE", "El archivo contiene comillas CSV sin cerrar.");
  // Último registro (sin salto de línea final). Igual que el original: solo si tiene contenido.
  row.push(cell);
  if (row.some((x) => x !== "")) records.push({ cells: row, line: recordLine, empty: false });
  return records;
}

/**
 * Parsea texto CSV/TSV. Si no se indica separador, usa la misma detección
 * que el contador original (el más frecuente en la primera línea: , ; o tab).
 */
export function parseDelimited(text, { delimiter } = {}) {
  const clean = String(text ?? "").replace(/^﻿/, "");
  const chosen = delimiter && DELIMITERS[delimiter] ? delimiter : legacyDetectDelimiter(clean);
  const records = tokenize(clean, chosen);
  const warnings = [];
  if (!records.some((r) => !r.empty)) throw new ImportError("EMPTY_FILE", "El archivo está vacío.");
  return { kind: "delimited", delimiter: chosen, records, warnings };
}

/** Bytes → tabla lista para el motor. */
export function readDelimitedFile(bytes, { delimiter } = {}) {
  if (bytes.byteLength === 0) throw new ImportError("EMPTY_FILE", "El archivo está vacío.");
  if (bytes.byteLength > LIMITS.maxFileBytes) throw new ImportError("FILE_TOO_LARGE", "El archivo supera el límite de 30 MB.");
  const decoded = decodeText(bytes);
  if (decoded.text.includes("\u0000")) {
    throw new ImportError("BINARY_FILE", "El archivo no parece ser un CSV de texto (contiene datos binarios). Si es un Excel, guardalo con extensión .xlsx o .xls.");
  }
  const table = parseDelimited(decoded.text, { delimiter });
  return { ...table, encoding: decoded.encoding, warnings: [...decoded.warnings, ...table.warnings] };
}
