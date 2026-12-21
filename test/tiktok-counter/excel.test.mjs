// Etapa 2 — Lectura de Excel (.xlsx / .xls) con SheetJS oficial.
// Se ejecuta solo si la librería está instalada: npm run contador:sheetjs
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runCount } from "../../public/js/tiktok-counter/core/engine.js";
import { parseDelimited } from "../../public/js/tiktok-counter/core/parse-csv.js";
import { RECOMMENDED_RULES, ORIGINAL_RULES } from "../../public/js/tiktok-counter/core/rules.js";
import { DEFAULT_PARTICIPANTS, makeCsv } from "./helpers/corpus.mjs";

const vendor = fileURLToPath(new URL("../../public/vendor/sheetjs/xlsx.full.min.js", import.meta.url));
const workerFile = fileURLToPath(new URL("../../public/js/tiktok-counter/excel-worker.js", import.meta.url));
const available = existsSync(vendor);
const skip = available ? false : "SheetJS no instalado (npm run contador:sheetjs)";

// Los objetos creados dentro de vm pertenecen a otro "realm": se copian a objetos comunes para compararlos.
const plain = (value) => JSON.parse(JSON.stringify(value));

function loadWorker({ withLibrary = true } = {}) {
  const context = { console, Uint8Array, ArrayBuffer, Date, Math, JSON };
  context.self = context;
  context.addEventListener = () => {};
  context.postMessage = () => {};
  context.importScripts = () => {
    if (!withLibrary) throw new Error("404");
    vm.runInContext(readFileSync(vendor, "utf8"), context);
  };
  vm.createContext(context);
  vm.runInContext(readFileSync(workerFile, "utf8"), context);
  // Las pruebas generan planillas con la misma librería; el worker la carga igual con importScripts.
  if (withLibrary) context.importScripts();
  return context;
}

function workbookBytes(ctx, sheets, bookType, hidden = []) {
  const X = ctx.XLSX;
  const wb = X.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(rows), name);
  if (hidden.length) wb.Workbook = { Sheets: wb.SheetNames.map((n) => ({ Hidden: hidden.includes(n) ? 1 : 0 })) };
  return new Uint8Array(X.write(wb, { bookType, type: "array" }));
}

const ROWS = [["Username", "Nickname", "Comment", "Comment ID"], ["ana", "Ana", "Tomás 9009", "1"], ["beto", "Beto", "ROMA al 9 0 0 9", "2"], ["ana", "Ana", "xeli 9009", "3"], ["", "", "", ""], ["carla", "Carla", "ñandú 9009 hugo", "4"]];

for (const bookType of ["xlsx", "xls"]) {
  test(`${bookType}: lee hojas, filas, tildes y cuenta igual que el CSV equivalente`, { skip }, () => {
    const ctx = loadWorker();
    const bytes = workbookBytes(ctx, { Portada: [["Exportación TikTok"]], Comentarios: ROWS, Oculta: [["x"]] }, bookType, ["Oculta"]);
    const book = ctx.__excelReader.api.open({ bytes });
    assert.deepEqual(plain(book.sheets.map((s) => s.name)), ["Portada", "Comentarios", "Oculta"]);
    assert.equal(book.sheets[2].hidden, true);
    const second = ctx.__excelReader.api.sheet({ sheetName: "Comentarios" });
    assert.equal(second.records[1].cells[2], "Tomás 9009");
    assert.equal(second.records[4].empty, true);
    assert.equal(second.records[5].line, 6);
    const fromExcel = runCount({ kind: "spreadsheet", records: plain(second.records) }, { participantsText: DEFAULT_PARTICIPANTS, rules: RECOMMENDED_RULES });
    const csv = ROWS.map((r) => r.map((c) => `"${c}"`).join(",")).join("\n");
    const fromCsv = runCount(parseDelimited(csv), { participantsText: DEFAULT_PARTICIPANTS, rules: RECOMMENDED_RULES });
    assert.deepEqual(fromExcel.results, fromCsv.results);
    assert.deepEqual(Object.fromEntries(fromExcel.results.map((r) => [r.name, r.votes])), { Hugo: 1, Tomás: 1, Roma: 1, Xeli: 1 });
  });
}

test("Excel con varias hojas: por defecto se elige la hoja visible con más filas", { skip }, () => {
  const ctx = loadWorker();
  const bytes = workbookBytes(ctx, { Vacia: [], Portada: [["Reporte"]], Datos: ROWS, Oculta: [...ROWS, ...ROWS] }, "xlsx", ["Oculta"]);
  const book = ctx.__excelReader.api.open({ bytes });
  assert.equal(book.sheetName, "Datos");
});

test("Excel: celdas con error de Excel se rechazan con motivo", { skip }, () => {
  const ctx = loadWorker();
  const X = ctx.XLSX;
  const ws = X.utils.aoa_to_sheet([["Username", "Comment"], ["ana", "Hugo 9009"], ["beto", "x"]]);
  ws.B3 = { t: "e", v: 0x2a, w: "#N/A" };
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, ws, "Hoja1");
  const book = ctx.__excelReader.api.open({ bytes: new Uint8Array(X.write(wb, { bookType: "xlsx", type: "array" })) });
  const out = runCount({ kind: "spreadsheet", records: plain(book.records) }, { participantsText: DEFAULT_PARTICIPANTS, rules: RECOMMENDED_RULES });
  assert.equal(out.records.find((r) => r.line === 3).reasonCode, "UNPARSEABLE");
});

test("Excel dañado o vacío: error controlado", { skip }, () => {
  const ctx = loadWorker();
  assert.throws(() => ctx.__excelReader.api.open({ bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5]) }), (e) => e.code === "EXCEL_UNREADABLE");
});

test("reglas originales con Excel = reglas originales con el CSV equivalente", { skip }, () => {
  const ctx = loadWorker();
  const csvText = makeCsv(77, { rows: 60 });
  const table = parseDelimited(csvText);
  const rows = table.records.filter((r) => !r.empty).map((r) => r.cells);
  const bytes = workbookBytes(ctx, { Hoja1: rows }, "xlsx");
  const book = ctx.__excelReader.api.open({ bytes });
  const a = runCount({ kind: "spreadsheet", records: plain(book.records) }, { participantsText: DEFAULT_PARTICIPANTS, rules: ORIGINAL_RULES });
  const b = runCount(table, { participantsText: DEFAULT_PARTICIPANTS, rules: ORIGINAL_RULES });
  assert.deepEqual(a.results, b.results);
});

test("sin SheetJS instalado, el lector de Excel da un error claro (no rompe la página)", () => {
  const ctx = loadWorker({ withLibrary: false });
  assert.throws(() => ctx.__excelReader.api.open({ bytes: new Uint8Array([1, 2, 3]) }), (e) => e.code === "SHEETJS_MISSING" && /contador:sheetjs/.test(e.message));
});
