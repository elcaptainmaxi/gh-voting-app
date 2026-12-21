/* Web Worker clásico para leer planillas Excel (.xlsx, .xls, .xlsm, .xlsb, .ods)
 * con SheetJS Community Edition (copia oficial en /vendor/sheetjs/).
 * Se usa un worker clásico porque SheetJS se distribuye como script (importScripts).
 * Solo devuelve texto de celdas: no evalúa fórmulas, no lee estilos ni macros.
 */
"use strict";

var SHEETJS_URL = "/vendor/sheetjs/xlsx.full.min.js";
var MAX_RECORDS = 500000;
var MAX_COLUMNS = 500;
var workbook = null;

function fail(code, message) {
  var error = new Error(message);
  error.code = code;
  throw error;
}

function ensureLibrary() {
  if (self.XLSX) return;
  try {
    importScripts(SHEETJS_URL);
  } catch (error) {
    fail("SHEETJS_MISSING", "La lectura de Excel no está disponible: falta la librería oficial SheetJS en public/vendor/sheetjs/. Ejecutá \"npm run contador:sheetjs\" (ver README).");
  }
  if (!self.XLSX || typeof self.XLSX.read !== "function") fail("SHEETJS_MISSING", "La librería SheetJS no se cargó correctamente.");
}

function friendlyReadError(error) {
  var text = String((error && error.message) || error);
  if (/password|encrypt/i.test(text)) return "El archivo está protegido con contraseña. Quitá la protección en Excel y volvé a exportarlo.";
  if (/unsupported|not supported/i.test(text)) return "Formato de archivo no compatible. Usá .csv, .xlsx o .xls.";
  return "No se pudo leer el archivo Excel: parece dañado o no es una planilla válida.";
}

function sheetInfo(XLSX, wb) {
  var meta = (wb.Workbook && wb.Workbook.Sheets) || [];
  return wb.SheetNames.map(function (name, index) {
    var ws = wb.Sheets[name];
    var rows = 0;
    var cols = 0;
    if (ws && ws["!ref"]) {
      var range = XLSX.utils.decode_range(ws["!ref"]);
      rows = range.e.r - range.s.r + 1;
      cols = range.e.c - range.s.c + 1;
    }
    var hidden = meta[index] && meta[index].Hidden ? true : false;
    return { name: name, rows: rows, cols: cols, hidden: hidden };
  });
}

function readWorkbook(XLSX, bytes) {
  var wb;
  try {
    wb = XLSX.read(bytes, {
      type: "array",
      dense: true,
      cellFormula: false,
      cellHTML: false,
      cellStyles: false,
      cellNF: true,
      bookVBA: false,
      sheetRows: MAX_RECORDS + 1,
    });
  } catch (error) {
    fail("EXCEL_UNREADABLE", friendlyReadError(error));
  }
  if (!wb || !wb.SheetNames || !wb.SheetNames.length) fail("EXCEL_EMPTY", "El archivo no tiene hojas.");
  return wb;
}

function sheetRecords(XLSX, wb, sheetName) {
  var ws = wb.Sheets[sheetName];
  if (!ws) fail("SHEET_NOT_FOUND", "No existe la hoja \"" + sheetName + "\".");
  if (!ws["!ref"]) return { records: [], warnings: [] };
  var range = XLSX.utils.decode_range(ws["!ref"]);
  var warnings = [];
  if (range.e.c - range.s.c + 1 > MAX_COLUMNS) fail("TOO_MANY_COLUMNS", "La hoja tiene más de " + MAX_COLUMNS + " columnas.");
  var lastRow = range.e.r;
  if (lastRow - range.s.r + 1 > MAX_RECORDS) {
    lastRow = range.s.r + MAX_RECORDS - 1;
    warnings.push({ code: "TRUNCATED", message: "La hoja tiene más de " + MAX_RECORDS + " filas; se leyeron solo las primeras." });
  }
  // Se arma cada fila a mano (en lugar de sheet_to_json) para conservar el texto de las
  // celdas con error de Excel (#N/A, #VALUE!, …): sheet_to_json las devuelve vacías y
  // el contador no podría informar el motivo real del rechazo.
  var dense = ws["!data"];
  var records = [];
  for (var r = range.s.r; r <= lastRow; r++) {
    var cells = [];
    var rowData = dense ? dense[r] : null;
    for (var c = range.s.c; c <= range.e.c; c++) {
      var cell = dense ? (rowData ? rowData[c] : null) : ws[XLSX.utils.encode_cell({ r: r, c: c })];
      cells.push(cellText(cell));
    }
    var empty = !cells.some(function (value) { return value !== ""; });
    records.push({ cells: cells, line: r + 1, empty: empty });
  }
  if (ws["!merges"] && ws["!merges"].length) warnings.push({ code: "MERGED_CELLS", message: "La hoja tiene celdas combinadas; solo la primera celda de cada grupo tiene valor." });
  return { records: records, warnings: warnings };
}

var ERROR_NAMES = { 0: "#NULL!", 7: "#DIV/0!", 15: "#VALUE!", 23: "#REF!", 29: "#NAME?", 36: "#NUM!", 42: "#N/A", 43: "#GETTING_DATA" };

function pad(value) {
  return (value < 10 ? "0" : "") + value;
}

/**
 * Fecha de Excel → "AAAA-MM-DD HH:MM:SS" (sin ambigüedad día/mes y sin zona horaria),
 * para que el contador pueda ordenar los comentarios por fecha.
 */
function excelDateText(cell) {
  var X = self.XLSX;
  if (!X || !X.SSF || cell.t !== "n" || !cell.z || !X.SSF.is_date(cell.z)) return null;
  var d = X.SSF.parse_date_code(cell.v);
  if (!d || !d.y) return null;
  return d.y + "-" + pad(d.m) + "-" + pad(d.d) + " " + pad(d.H) + ":" + pad(d.M) + ":" + pad(Math.floor(d.S));
}

/** Texto visible de una celda: el valor formateado (como lo muestra Excel); fechas en formato ISO; errores como "#N/A". */
function cellText(cell) {
  if (!cell) return "";
  if (cell.t === "e") return cell.w || ERROR_NAMES[cell.v] || "#ERROR";
  var date = excelDateText(cell);
  if (date) return date;
  if (cell.t === "z") return "";
  if (cell.w !== undefined && cell.w !== null) return String(cell.w);
  if (cell.v === undefined || cell.v === null) return "";
  if (cell.v instanceof Date) return cell.v.toISOString();
  return String(cell.v);
}

/** Hoja por defecto: la hoja visible con más filas (en empate, la primera). Se puede cambiar en la interfaz. */
function pickDefaultSheet(info) {
  var best = null;
  info.forEach(function (s) {
    if (s.hidden || s.rows <= 0) return;
    if (!best || s.rows > best.rows) best = s;
  });
  return (best || info[0]).name;
}

var api = {
  open: function (args) {
    ensureLibrary();
    workbook = readWorkbook(self.XLSX, new Uint8Array(args.bytes));
    var sheets = sheetInfo(self.XLSX, workbook);
    var sheetName = args.sheetName && workbook.Sheets[args.sheetName] ? args.sheetName : pickDefaultSheet(sheets);
    var data = sheetRecords(self.XLSX, workbook, sheetName);
    return { sheets: sheets, sheetName: sheetName, records: data.records, warnings: data.warnings, version: self.XLSX.version };
  },
  sheet: function (args) {
    if (!workbook) fail("NO_FILE", "No hay un Excel abierto.");
    var sheets = sheetInfo(self.XLSX, workbook);
    var data = sheetRecords(self.XLSX, workbook, args.sheetName);
    return { sheets: sheets, sheetName: args.sheetName, records: data.records, warnings: data.warnings, version: self.XLSX.version };
  },
  close: function () {
    workbook = null;
    return { ok: true };
  },
};

// Exposición para pruebas en Node (vm). No afecta al navegador.
self.__excelReader = { api: api, readWorkbook: readWorkbook, sheetRecords: sheetRecords, sheetInfo: sheetInfo };

self.addEventListener("message", function (event) {
  var data = event.data || {};
  try {
    if (!Object.prototype.hasOwnProperty.call(api, data.method)) fail("BAD_METHOD", "Método desconocido.");
    var result = api[data.method](data.args || {});
    self.postMessage({ id: data.id, ok: true, result: result });
  } catch (error) {
    self.postMessage({ id: data.id, ok: false, error: { message: error.message || String(error), code: error.code || "ERROR" } });
  }
});
