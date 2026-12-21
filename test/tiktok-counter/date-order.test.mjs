// Orden por fecha: cuando hay límites o duplicados, cuentan los comentarios hechos antes.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseCommentDate, detectDayFirst } from "../../public/js/tiktok-counter/core/dates.js";
import { parseDelimited } from "../../public/js/tiktok-counter/core/parse-csv.js";
import { runCount } from "../../public/js/tiktok-counter/core/engine.js";
import { RECOMMENDED_RULES, ORIGINAL_RULES, sanitizeRules } from "../../public/js/tiktok-counter/core/rules.js";

const PARTICIPANTS = "Emily: emi\nIddy: idi\nCassie: cassie\nEva: eva";
const run = (csv, rules = {}) => runCount(parseDelimited(csv), { participantsText: PARTICIPANTS, rules: { ...RECOMMENDED_RULES, ...rules } });
const tally = (out) => Object.fromEntries(out.results.map((r) => [r.name, r.votes]));
const at = (out, line) => out.records.find((r) => r.line === line);
const utc = (...a) => Date.UTC(...a);

test("formatos de fecha", () => {
  assert.equal(parseCommentDate("2026-11-03 21:15:02"), utc(2026, 10, 3, 21, 15, 2));
  assert.equal(parseCommentDate("2026-11-03T21:15:02Z"), utc(2026, 10, 3, 21, 15, 2));
  assert.equal(parseCommentDate("2026-11-03T21:15:02-03:00"), utc(2026, 11 - 1, 4, 0, 15, 2));
  assert.equal(parseCommentDate("2026-11-03"), utc(2026, 10, 3));
  assert.equal(parseCommentDate("2026/11/03 21:15"), utc(2026, 10, 3, 21, 15));
  assert.equal(parseCommentDate("1793758502"), 1793758502000, "unix en segundos (create_time)");
  assert.equal(parseCommentDate("1793758502123"), 1793758502123, "unix en milisegundos");
  assert.equal(parseCommentDate("03/11/2026 21:15", { dayFirst: true }), utc(2026, 10, 3, 21, 15));
  assert.equal(parseCommentDate("03/11/2026 21:15", { dayFirst: false }), utc(2026, 2, 11, 21, 15));
  assert.equal(parseCommentDate("3/11/26 9:15 PM", { dayFirst: true }), utc(2026, 10, 3, 21, 15));
  assert.equal(parseCommentDate("3-11-2026 12:05 a.m.", { dayFirst: true }), utc(2026, 10, 3, 0, 5));
  assert.equal(parseCommentDate("31/02/2026"), null, "fecha inexistente");
  assert.equal(parseCommentDate("ayer"), null);
  assert.equal(parseCommentDate(""), null);
  assert.equal(parseCommentDate("Nov 3, 2026 9:15 PM"), utc(2026, 10, 3, 21, 15));
});

test("detección día/mes por columna", () => {
  assert.deepEqual(detectDayFirst(["03/11/2026", "13/11/2026"]).dayFirst, true);
  assert.deepEqual(detectDayFirst(["11/03/2026", "11/13/2026"]).dayFirst, false);
  const ambiguous = detectDayFirst(["03/11/2026", "04/11/2026"]);
  assert.equal(ambiguous.ambiguous, true);
  assert.equal(ambiguous.dayFirst, true, "por defecto día/mes");
  assert.equal(detectDayFirst(["03/11/2026"], "mdy").dayFirst, false);
  assert.equal(detectDayFirst(["2026-11-03"]).ambiguous, false);
});

test("por defecto se cuenta por fecha; se puede volver al orden del archivo", () => {
  assert.equal(RECOMMENDED_RULES.countOrder, "date");
  assert.equal(sanitizeRules({ countOrder: "file" }).countOrder, "file");
  assert.equal(sanitizeRules({ countOrder: "otro" }).countOrder, "date");
  assert.equal(sanitizeRules({ ambiguousDates: "mdy" }).ambiguousDates, "mdy");
});

test("límite por participante: cuenta el comentario más antiguo aunque esté más abajo en el archivo", () => {
  const csv = "Username,Comment,Date\nana,Emily 9009,2026-11-03 22:00\nana,emily al 9009,2026-11-03 21:00";
  const byDate = run(csv);
  assert.equal(at(byDate, 3).status, "valid", "el de las 21:00 es el más antiguo");
  assert.equal(at(byDate, 2).reasonCode, "USER_LIMIT");
  assert.equal(at(byDate, 2).keptLine, 3);
  assert.equal(byDate.order.mode, "date");
  const byFile = run(csv, { countOrder: "file" });
  assert.equal(at(byFile, 2).status, "valid");
  assert.equal(at(byFile, 3).reasonCode, "USER_LIMIT");
});

test("máximo total por usuario: cuentan los primeros por fecha", () => {
  const csv = "Username,Comment,Date\nu,Emily 9009,2026-11-03 21:03\nu,Iddy 9009,2026-11-03 21:01\nu,Cassie 9009,2026-11-03 21:02\nu,Eva 9009,2026-11-03 21:00";
  const out = run(csv, { limitTotalPerUser: true, maxTotalPerUser: 2 });
  assert.deepEqual(tally(out), { Emily: 0, Iddy: 1, Cassie: 0, Eva: 1 });
  assert.equal(at(out, 2).reasonCode, "USER_TOTAL_LIMIT");
  assert.equal(at(out, 4).reasonCode, "USER_TOTAL_LIMIT");
});

test("comentario parcialmente válido según la fecha", () => {
  const csv = "Username,Comment,Date\nu,emily y eva 9009,04/11/2026 10:00\nu,Emily 9009,03/11/2026 23:59";
  const out = run(csv);
  assert.equal(at(out, 3).category, "valid");
  assert.equal(at(out, 2).category, "partial");
  assert.deepEqual(at(out, 2).acceptedVotes, ["Eva"]);
});

test("ID de comentario repetido: se conserva el más antiguo", () => {
  const out = run("Comment ID,Username,Comment,Date\n7,ana,Emily 9009,2026-11-03 22:00\n7,beto,Iddy 9009,2026-11-03 20:00");
  assert.equal(at(out, 3).status, "valid");
  assert.equal(at(out, 2).reasonCode, "DUP_ID");
});

test("filas sin fecha legible van después de las fechadas, con aviso", () => {
  const out = run("Username,Comment,Date\nu,Emily 9009,\nu,emily al 9009,2026-11-03 21:00\nu,emi 9009,sin fecha");
  assert.equal(at(out, 3).status, "valid");
  assert.equal(at(out, 2).reasonCode, "USER_LIMIT");
  assert.ok(out.warnings.some((w) => w.code === "DATE_PARTIAL" && /2 filas/.test(w.message)));
});

test("sin columna de fecha: orden del archivo con aviso", () => {
  const out = run("Username,Comment\nu,Emily 9009\nu,emily al 9009");
  assert.equal(at(out, 2).status, "valid");
  assert.equal(out.order.mode, "file");
  assert.ok(out.warnings.some((w) => w.code === "DATE_MISSING"));
});

test("fechas ambiguas: la preferencia día/mes o mes/día cambia el orden", () => {
  const csv = "Username,Comment,Date\nu,Emily 9009,04/03/2026 10:00\nu,emily al 9009,03/04/2026 10:00";
  const dmy = run(csv);
  assert.equal(at(dmy, 2).status, "valid", "día/mes: 04/03 = 4 de marzo, anterior a 03/04 = 3 de abril");
  assert.ok(dmy.warnings.some((w) => w.code === "DATE_AMBIGUOUS"));
  const mdy = run(csv, { ambiguousDates: "mdy" });
  assert.equal(at(mdy, 3).status, "valid", "mes/día: 03/04 = 4 de marzo, anterior a 04/03 = 3 de abril");
});

test("la auditoría se sigue mostrando en el orden del archivo", () => {
  const out = run("Username,Comment,Date\na,Emily 9009,2026-11-05\nb,Iddy 9009,2026-11-01\nc,Eva 9009,2026-11-03");
  assert.deepEqual(out.records.map((r) => r.line), [2, 3, 4]);
  assert.deepEqual(out.records.map((r) => r.n), [1, 2, 3]);
});

test("Reglas originales no cambian", () => {
  const csv = "Username,Comment,Date\nu,Emily 9009,2026-11-03 22:00\nu,emily al 9009,2026-11-03 21:00";
  const out = runCount(parseDelimited(csv), { participantsText: PARTICIPANTS, rules: ORIGINAL_RULES });
  assert.equal(out.engine, "original");
  assert.equal(out.records.find((r) => r.status === "valid").line, 2, "el original conserva el más reciente");
});

const vendor = fileURLToPath(new URL("../../public/vendor/sheetjs/xlsx.full.min.js", import.meta.url));
const workerFile = fileURLToPath(new URL("../../public/js/tiktok-counter/excel-worker.js", import.meta.url));
test("Excel: las celdas de fecha se leen sin ambigüedad y ordenan el conteo", { skip: existsSync(vendor) ? false : "SheetJS no instalado" }, () => {
  const ctx = { console, Uint8Array, ArrayBuffer, Date, Math, JSON };
  ctx.self = ctx;
  ctx.addEventListener = () => {};
  ctx.postMessage = () => {};
  ctx.importScripts = () => vm.runInContext(readFileSync(vendor, "utf8"), ctx);
  vm.createContext(ctx);
  vm.runInContext(readFileSync(workerFile, "utf8"), ctx);
  ctx.importScripts();
  const X = ctx.XLSX;
  const ws = X.utils.aoa_to_sheet([["Username", "Comment", "Date"], ["u", "Emily 9009", ""], ["u", "emily al 9009", ""]]);
  // Fechas reales de Excel (número de serie con formato de fecha d/m/yy, como en Excel en español).
  ws.C2 = { t: "n", v: 46329.9166666667, z: "d/m/yy h:mm" }; // 3/11/2026 22:00
  ws.C3 = { t: "n", v: 46329.875, z: "d/m/yy h:mm" }; // 3/11/2026 21:00
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, ws, "Hoja1");
  const book = ctx.__excelReader.api.open({ bytes: new Uint8Array(X.write(wb, { bookType: "xlsx", type: "array" })) });
  const records = JSON.parse(JSON.stringify(book.records));
  assert.equal(records[1].cells[2], "2026-11-03 22:00:00");
  assert.equal(records[2].cells[2], "2026-11-03 21:00:00");
  const out = runCount({ kind: "spreadsheet", records }, { participantsText: PARTICIPANTS, rules: RECOMMENDED_RULES });
  assert.equal(at(out, 3).status, "valid");
  assert.equal(at(out, 2).reasonCode, "USER_LIMIT");
});

test("formato de ExportTok: fechas y IDs envueltos como =\"…\"", () => {
  assert.equal(parseCommentDate('="12/18/2026 19:36:17"', { dayFirst: false }), utc(2026, 11, 18, 19, 36, 17));
  assert.equal(detectDayFirst(['="12/18/2026 19:36:17"']).dayFirst, false, "18 > 12: mes/día");
  const csv = 'Comment ID,Comment,Username,Comment Date\n1,Emily al 9009,u,"=""12/18/2026 20:00:00"""\n2,emily 9009!!,u,"=""12/18/2026 19:00:00"""\n"=""2""",Iddy al 9009,v,"=""12/18/2026 19:30:00"""';
  const out = run(csv);
  assert.equal(out.order.mode, "date");
  assert.equal(out.warnings.some((w) => w.code.startsWith("DATE_")), false);
  assert.equal(at(out, 3).status, "valid", "la de las 19:00 es la más antigua");
  assert.equal(at(out, 2).reasonCode, "USER_LIMIT");
  assert.equal(at(out, 4).reasonCode, "DUP_ID", "=\"2\" es el mismo ID que 2");
});
